/**
 * 저장하기 전에 새 값으로 확인하기
 *
 * 설정 모듈이 새 값으로 오류 없이 뜨는지, 외부 서비스에 연결되는지를 별도 프로세스에서 확인한다. 지금 도는
 * 서버의 설정과 연결 상태에는 영향이 없다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

const CHILD             = fileURLToPath(new URL("./probe-child.js", import.meta.url));
const PREFLIGHT_LIMIT   = 20_000;
const CONNECTION_LIMIT  = 60_000;

/** .env를 다시 읽지 않게 하는 경로. 지운 값이 .env로 되살아나면 확인하는 값과 달라진다. 원래 .env의 값은 env에 이미 있다. */
const NO_ENV_FILE = "/nonexistent/.env";

function definedOnly(env) {
  return Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined));
}

/**
 * @param {"preflight"|"llm"|"embedding"} task
 * @param {Record<string, string|undefined>} env
 * @param {object} [input]
 * @returns {Promise<{ result?: object, error?: string, status?: number|null, code?: string|null }>}
 */
function runProbe(task, env, input, limitMs) {
  return new Promise((resolve) => {
    const child = fork(CHILD, [], {
      env     : { ...definedOnly(env), DOTENV_CONFIG_PATH: NO_ENV_FILE, REDIS_ENABLED: "false", CACHE_ENABLED: "false" },
      execArgv: [],
      stdio   : ["ignore", "ignore", "ignore", "ipc"]
    });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      resolve(value);
    };
    const timer = setTimeout(() => finish({ error: "timeout", code: "timeout" }), limitMs);
    child.once("message", finish);
    child.once("error", (err) => finish({ error: err.message }));
    child.once("exit", (code) => finish({ error: `확인 프로세스가 결과 없이 끝났다(종료 코드 ${code})` }));
    child.send({ task, input });
  });
}

/** 새 값으로 설정 모듈을 불러온다. */
export const probeStartup = (env) => runProbe("preflight", env, null, PREFLIGHT_LIMIT);

/** LLM 제공자 하나에 연결한다. */
export const probeLlm = (env, provider) => runProbe("llm", env, { provider }, CONNECTION_LIMIT);

/** 임베딩 서비스에 연결한다. */
export const probeEmbedding = (env) => runProbe("embedding", env, null, CONNECTION_LIMIT);

const STATUS_HINT = {
  401: "키가 틀렸거나 만료됐다",
  402: "잔액이 없다",
  403: "이 키로는 쓸 수 없다",
  404: "주소나 모델 이름이 틀렸다",
  429: "호출 한도를 넘었다. 잠시 뒤 다시 시험한다"
};

const CODE_HINT = {
  ECONNREFUSED                 : "그 주소에서 응답하는 서버가 없다",
  ENOTFOUND                    : "그 이름의 서버를 찾을 수 없다",
  EAI_AGAIN                    : "그 이름의 서버를 찾을 수 없다",
  EHOSTUNREACH                 : "이 서버에서 그 주소로 갈 수 없다",
  ETIMEDOUT                    : "그 주소가 응답하지 않는다",
  UND_ERR_CONNECT_TIMEOUT      : "그 주소가 응답하지 않는다",
  DEPTH_ZERO_SELF_SIGNED_CERT  : "그 서버의 인증서를 믿을 수 없다",
  SELF_SIGNED_CERT_IN_CHAIN    : "그 서버의 인증서를 믿을 수 없다",
  CERT_HAS_EXPIRED             : "그 서버의 인증서가 만료됐다"
};

/**
 * 연결 실패를 화면에 보일 말로 바꾼다. 원문에 키가 섞일 수 있으므로 알려진 비밀값은 가린다.
 *
 * @param {{ result?: object, error?: string, status?: number|null, code?: string|null }} outcome
 * @param {string[]} secrets
 * @returns {{ ok: boolean, ms?: number, dimensions?: number, model?: string, message?: string }}
 */
export function describeProbe(outcome, secrets = []) {
  if (outcome.result?.ok) return outcome.result;
  if (outcome.result?.reason === "not_available") return { ok: false, message: "키, 주소, 모델 가운데 빠진 것이 있거나 명령이 설치되어 있지 않다" };
  if (outcome.result) return { ok: false, message: "지원하지 않는 제공자다" };
  if (outcome.code === "timeout") return { ok: false, message: "60초 안에 답이 없다" };
  if (Object.hasOwn(CODE_HINT, outcome.code ?? "")) return { ok: false, message: CODE_HINT[outcome.code] };
  let detail = String(outcome.error ?? "").slice(0, 300);
  for (const secret of secrets.filter((s) => s && s.length >= 4)) detail = detail.replaceAll(secret, "***");
  const hint = STATUS_HINT[outcome.status] ?? Object.entries(STATUS_HINT).find(([code]) => new RegExp(`\\b${code}\\b`).test(detail))?.[1];
  return { ok: false, message: hint ? `${hint} (${detail})` : detail };
}
