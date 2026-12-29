/**
 * 실행 중인 서버에 저장한 설정 맞추기
 *
 * 10초마다 저장한 값을 읽어 재시작이 필요 없는 항목을 적용한다. 같은 DB를 쓰는 서버가 여러 대여도 한 화면에서
 * 바꾼 값이 모두에게 전해진다. 확인을 기다리는 변경의 시간이 지나면 되돌리고, 재시작 요청이 있으면
 * 앞 서버가 준비된 뒤 차례로 다시 시작한다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { isLive } from "../../config/settings.js";
import { logError, logInfo, logWarn } from "../logger.js";
import { SCHEMA } from "../memory/schema.js";
import { applyValues, baseEnv } from "./overlay.js";
import { instanceId } from "./connect.js";
import { latestRevision, readSettings, revertUnconfirmed } from "./store.js";
import { resolveStored, storedSettingsDisabled } from "./boot.js";
import { canReexec, restartServer } from "./restart.js";

export const SYNC_INTERVAL_MS = 10_000;

/** 이 시간 안에 소식이 없는 서버는 내려간 것으로 본다. 재시작하는 동안의 공백보다 길다. */
const INSTANCE_FRESH = "90 seconds";

const T_INSTANCES = `${SCHEMA}.server_instances`;

let timer     = null;
let inFlight  = null;
let tableless = false;

/** 이 서버의 상태를 적고, 재시작 요청이 남아 있는지 돌려준다. 시작 시각은 요청 시각과 비교하므로 DB 시계로 적는다. */
async function reportInstance(pool, id, revision) {
  const { rows } = await pool.query(
    `INSERT INTO ${T_INSTANCES} (id, started_at, seen_at, ready, revision, can_restart)
     VALUES ($1, NOW() - make_interval(secs => $2), NOW(), TRUE, $3, $4)
     ON CONFLICT (id) DO UPDATE
       SET started_at = EXCLUDED.started_at, seen_at = NOW(), ready = TRUE,
           revision = EXCLUDED.revision, can_restart = EXCLUDED.can_restart
     RETURNING COALESCE(restart_requested_at > started_at, FALSE) AS restart`,
    [id, process.uptime(), revision, canReexec]);
  return rows[0].restart;
}

/** 먼저 재시작할 서버가 남았거나 아직 준비되지 않은 서버가 있으면 기다린다. */
async function myTurn(pool, id) {
  const { rows } = await pool.query(
    `SELECT 1 FROM ${T_INSTANCES}
      WHERE id <> $1 AND seen_at > NOW() - $2::interval
        AND (NOT ready OR (restart_requested_at > started_at AND can_restart AND id < $1))
      LIMIT 1`, [id, INSTANCE_FRESH]);
  return rows.length === 0;
}

async function restartIfMyTurn(pool, id) {
  if (!await myTurn(pool, id)) return;
  await pool.query(`UPDATE ${T_INSTANCES} SET ready = FALSE, seen_at = NOW() WHERE id = $1`, [id]);
  logInfo("[Settings] 관리자 화면의 요청으로 서버를 다시 시작한다");
  restartServer();
}

async function pass(pool) {
  const id     = instanceId(baseEnv());
  const client = await pool.connect();
  let   undone;
  try {
    undone = await revertUnconfirmed(client);
  } finally {
    client.release();
  }
  const { values } = resolveStored(await readSettings(pool), baseEnv());
  const changed    = applyValues(values, isLive);
  if (changed.length > 0) logInfo(`[Settings] 설정 ${changed.length}개를 적용했다: ${changed.join(", ")}`);
  if (undone.length > 0) logWarn(`[Settings] 유지를 누르지 않은 변경 ${undone.map((r) => r.id).join(", ")}번을 되돌렸다`);

  const restart = await reportInstance(pool, id, await latestRevision(pool));
  if (undone.some((r) => r.needsRestart)) await requestRestart(pool);
  if (restart || undone.some((r) => r.needsRestart)) await restartIfMyTurn(pool, id);
}

/**
 * 저장한 값을 지금 맞춘다. 저장 직후에 부르면 주기를 기다리지 않는다. 이미 도는 작업은 저장하기 전의 값을
 * 읽었을 수 있으므로 끝나기를 기다렸다가 새로 읽는다.
 *
 * @param {import("pg").Pool} pool
 */
export async function syncSettingsNow(pool) {
  if (storedSettingsDisabled(baseEnv())) return;
  if (inFlight) await inFlight;
  inFlight ??= pass(pool)
    .then(() => { tableless = false; })
    .catch((err) => {
      if (err?.code === "42P01") {
        if (!tableless) logWarn("[Settings] 설정 표가 없다. npm run migrate를 실행하면 화면에서 설정을 바꿀 수 있다");
        tableless = true;
        return;
      }
      logError("[Settings] 저장한 설정을 맞추지 못했다", err);
    })
    .finally(() => { inFlight = null; });
  await inFlight;
}

/** @param {import("pg").Pool} pool */
export function startSettingsSync(pool) {
  if (timer || storedSettingsDisabled(baseEnv())) return;
  void syncSettingsNow(pool);
  timer = setInterval(() => { void syncSettingsNow(pool); }, SYNC_INTERVAL_MS);
  timer.unref();
}

export function stopSettingsSync() {
  clearInterval(timer);
  timer = null;
}

/** 살아 있는 서버 목록 */
export async function listInstances(pool) {
  const { rows } = await pool.query(
    `SELECT id, started_at, seen_at, ready, revision::int AS revision, can_restart,
            COALESCE(restart_requested_at > started_at, FALSE) AS restarting
       FROM ${T_INSTANCES} WHERE seen_at > NOW() - $1::interval ORDER BY id`, [INSTANCE_FRESH]);
  return rows.map((r) => ({ ...r, self: r.id === instanceId(baseEnv()) }));
}

/** 같은 DB를 쓰는 모든 서버에 재시작을 요청한다. 각 서버가 차례를 보고 다시 시작한다. */
export async function requestRestart(pool) {
  await pool.query(
    `UPDATE ${T_INSTANCES} SET restart_requested_at = NOW() WHERE can_restart AND seen_at > NOW() - $1::interval`,
    [INSTANCE_FRESH]);
}
