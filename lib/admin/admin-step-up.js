/**
 * 중요한 설정을 저장하기 전 다시 인증
 *
 * 열어 둔 화면이나 빼앗긴 세션만으로 보안 설정을 바꾸지 못하게 한다. 관리자 계정은 TOTP(또는 복구 코드),
 * TOTP를 등록하지 않은 계정은 비밀번호, 마스터 키로 들어온 화면은 마스터 키를 다시 받는다. 요청 헤더로
 * 마스터 키를 직접 보낸 API 호출은 그 자체가 다시 인증한 것과 같다. 한 번 통과하면 같은 로그인에서는 5분 동안 다시
 * 묻지 않는다. TOTP 코드는 한 번만 쓸 수 있어 연결 시험과 저장을 이어서 할 때마다 새 코드를 기다리게 되기 때문이다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { createHash } from "node:crypto";
import { ACCESS_KEY } from "../config.js";
import { validateMasterKey } from "../auth.js";
import { safeCompare } from "../safe-compare.js";
import { adminUserStore, passwordMatches, secondFactor } from "./admin-user-auth.js";
import { createKeyedLoginGuard } from "./admin-login-guard.js";

const guard = createKeyedLoginGuard();

const GRACE_MS    = 5 * 60_000;
const MAX_GRACES  = 1_000;

/** 로그인(쿠키나 인증 헤더의 해시) -> 다시 묻지 않는 시각 */
const graces = new Map();

const loginOf = (req, principal) =>
  createHash("sha256").update(`${principal.kind}\n${principal.id ?? ""}\n${req.headers.cookie ?? ""}\n${req.headers.authorization ?? ""}`).digest("hex");

function startGrace(req, principal, now) {
  if (graces.size >= MAX_GRACES) graces.clear();
  graces.set(loginOf(req, principal), now + GRACE_MS);
}

const inGrace = (req, principal, now) => (graces.get(loginOf(req, principal)) ?? 0) > now;

/**
 * 이 주체에게 무엇을 다시 받아야 하는지.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {object} principal
 * @returns {Promise<"none"|"master_key"|"totp"|"password">}
 */
export async function stepUpMethod(req, principal, now = Date.now()) {
  if (inGrace(req, principal, now)) return "none";
  /** 관리자 화면은 모든 요청에 마스터 키를 붙이므로, 열어 둔 화면을 다른 사람이 쓰는 경우를 헤더로 구분해 다시 묻는다 */
  if (principal.kind === "master") return validateMasterKey(req) && req.headers["x-admin-console"] !== "1" ? "none" : "master_key";
  const user = await adminUserStore().findCredentials(principal.id);
  return user?.totp_enabled_at ? "totp" : "password";
}

const FAILED = {
  master_key: "마스터 키가 맞지 않는다",
  totp      : "TOTP 코드가 맞지 않는다. 방금 쓴 코드는 다시 쓸 수 없으니 다음 코드를 넣는다",
  password  : "비밀번호가 맞지 않는다"
};

async function verify(method, principal, proof, now) {
  if (method === "master_key") return typeof proof.masterKey === "string" && safeCompare(proof.masterKey, ACCESS_KEY) ? "ok" : "fail";
  const user = await adminUserStore().findCredentials(principal.id);
  if (!user) return "fail";
  if (method === "totp") return secondFactor(user, proof, now);
  return await passwordMatches(user, proof.password) ? "ok" : "fail";
}

/**
 * 다시 인증한다.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {object} principal
 * @param {{ masterKey?: string, totp?: string, recoveryCode?: string, password?: string }|undefined} proof
 * @returns {Promise<{ ok: true }|{ ok: false, status: number, body: object }>}
 */
export async function requireStepUp(req, principal, proof, now = Date.now()) {
  const method = await stepUpMethod(req, principal, now);
  if (method === "none") return { ok: true };
  if (!proof || typeof proof !== "object") return { ok: false, status: 403, body: { error: "step_up_required", method } };
  const key     = principal.kind === "master" ? "master" : principal.id;
  const attempt = guard.check(key, now);
  if (!attempt.allowed) {
    return { ok: false, status: 429, body: { error: "step_up_throttled", method, message: `${attempt.retryAfterSec}초 뒤에 다시 시도한다` } };
  }
  const result = await verify(method, principal, proof, now);
  if (result === "ok") {
    guard.recordSuccess(key);
    startGrace(req, principal, now);
    return { ok: true };
  }
  if (result === "unavailable") {
    return { ok: false, status: 503, body: { error: "step_up_unavailable", method, message: "봉인 키가 없어 TOTP를 확인할 수 없다" } };
  }
  guard.recordFailure(key, now);
  return { ok: false, status: 403, body: { error: "step_up_failed", method, message: FAILED[method] } };
}
