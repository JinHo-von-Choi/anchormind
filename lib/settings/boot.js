/**
 * 기동 전에 저장한 설정 읽기
 *
 * 설정 모듈은 불러오는 순간 환경 변수를 읽는다. 그래서 서버 본체를 불러오기 전에 DB에 저장한 값을
 * process.env에 넣는다. DB에 닿지 못하면 저장한 값 없이 뜨지 않고 연결될 때까지 기다린다. 저장한 보안
 * 설정이 빠진 채로 열리지 않게 하기 위해서다. 기다리는 동안 /health/live만 200으로 답한다.
 *
 * MEMENTO_SETTINGS_SOURCE=env이면 저장한 값을 쓰지 않는다. 잘못 저장한 값 때문에 화면에 들어가지 못할 때 쓴다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import http from "node:http";

import { isEditable } from "../../config/settings.js";
import { applyValues, baseEnv, markRunning } from "./overlay.js";
import { databaseConfigured, instanceId, withSettingsClient } from "./connect.js";
import { claimForStart, readSettings } from "./store.js";
import { openSetting } from "./secrets.js";
import { beginStartup } from "./startup.js";

const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS   = 10_000;
const LOG_EVERY_MS   = 60_000;

/** 마이그레이션 102를 아직 적용하지 않은 DB */
const UNDEFINED_TABLE = "42P01";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 저장한 값을 쓰지 않도록 정했는지 */
export const storedSettingsDisabled = (env) => env.MEMENTO_SETTINGS_SOURCE === "env";

/**
 * 저장한 행을 평문 값으로 바꾼다. 화면에서 바꿀 수 없는 이름과 풀리지 않는 비밀값은 쓰지 않는다.
 *
 * @param {Array<{ name: string, value: string, sealed: boolean }>} rows
 * @param {Record<string, string|undefined>} env 봉인 키를 읽을 환경
 * @returns {{ values: Map<string, string>, problems: Array<{ name: string, message: string }> }}
 */
export function resolveStored(rows, env) {
  const values   = new Map();
  const problems = [];
  for (const { name, value, sealed } of rows) {
    if (!isEditable(name)) {
      problems.push({ name, message: "이 버전에서 화면으로 바꿀 수 없는 설정이라 쓰지 않는다" });
      continue;
    }
    try {
      values.set(name, sealed ? openSetting(env, name, value) : value);
    } catch (err) {
      problems.push({ name, message: `저장된 비밀값을 풀지 못했다: ${err.message}` });
    }
  }
  return { values, problems };
}

/** 저장한 값을 한 번 읽는다. 표가 없으면 빈 목록이다. claim이면 재시작을 기다리던 변경을 이번 기동에서 적용한다. */
async function readOnce(env, claim) {
  return withSettingsClient(env, async (db) => {
    try {
      const claimed = claim ? await claimForStart(db, instanceId(env)) : { applying: [], rolledBack: [] };
      return { rows: await readSettings(db), ...claimed };
    } catch (err) {
      if (err?.code === UNDEFINED_TABLE) return { rows: [], applying: [], rolledBack: [] };
      throw err;
    }
  });
}

/** 본체가 뜨기 전에 상태 확인 요청에 답하는 작은 서버 */
function openWaitingServer(env) {
  const server = http.createServer((req, res) => {
    const live = req.url?.split("?")[0] === "/health/live";
    res.writeHead(live ? 200 : 503, { "Content-Type": "application/json", "Retry-After": "5" });
    res.end(JSON.stringify(live ? { status: "live" } : { status: "not_ready", reason: "db_error" }));
  });
  server.on("error", (err) => console.error(`[Settings] 대기 중 상태 응답을 열지 못했다: ${err.message}`));
  server.listen(Number(env.PORT) || 57332, env.MEMENTO_BIND_HOST || undefined);
  return () => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

/** DB에 닿을 때까지 되풀이한다. */
async function readUntilReachable(env) {
  let close    = null;
  let retry    = FIRST_RETRY_MS;
  let loggedAt = 0;
  for (;;) {
    try {
      const result = await readOnce(env, true);
      if (close) await close();
      return result;
    } catch (err) {
      close ??= openWaitingServer(env);
      if (Date.now() - loggedAt >= LOG_EVERY_MS) {
        loggedAt = Date.now();
        const hint = err?.code === "42501"
          ? " 접속 계정에 agent_memory.server_settings, server_setting_revisions 권한이 없다."
          : "";
        console.error(`[Settings] DB에서 저장한 설정을 읽지 못해 기다린다: ${err.message}.${hint}`);
      }
      await sleep(retry);
      retry = Math.min(retry * 2, MAX_RETRY_MS);
    }
  }
}

function applyStored({ rows }, env) {
  const { values, problems } = resolveStored(rows, env);
  for (const { name, message } of problems) console.error(`[Settings] ${name}: ${message}`);
  applyValues(values);
  return values;
}

/** 인증을 정하지 않은 서버는 본체가 곧바로 종료 코드 78로 끝낸다. 그 판정을 DB 연결 뒤로 미루지 않는다. */
const authUndecided = (env) => !env.MEMENTO_ACCESS_KEY && env.MEMENTO_AUTH_DISABLED !== "true";

/** 서버 기동. 저장한 값을 읽어 환경에 얹고, 새로 적용하는 변경의 기동 판정을 시작한다. */
export async function loadSettingsForServer() {
  const env = baseEnv();
  if (storedSettingsDisabled(env)) {
    console.error("[Settings] MEMENTO_SETTINGS_SOURCE=env: 관리자 화면에서 저장한 설정을 쓰지 않는다.");
  } else if (databaseConfigured(env) && !authUndecided(env)) {
    const result = await readUntilReachable(env);
    const values = applyStored(result, env);
    if (result.rolledBack.length > 0) {
      console.error(`[Settings] 끝나지 않은 변경 ${result.rolledBack.join(", ")}번을 이전 값으로 되돌렸다.`);
    }
    if (values.size > 0) console.log(`[Settings] 관리자 화면에서 저장한 설정 ${values.size}개를 적용했다.`);
    beginStartup(result.applying);
  }
  markRunning();
}

/**
 * DB를 쓰는 CLI 명령. 서버와 같은 값을 쓰도록 저장한 설정을 얹는다. DB에 닿지 못하면 알리고 계속한다.
 * 뒤이은 DB 작업이 같은 원인으로 실패해 이유를 다시 알린다.
 */
export async function loadSettingsForCli() {
  const env = baseEnv();
  if (storedSettingsDisabled(env) || !databaseConfigured(env)) return;
  try {
    applyStored(await readOnce(env, false), env);
  } catch (err) {
    console.error(`[Settings] 저장한 설정을 읽지 못했다: ${err.message}`);
  }
}
