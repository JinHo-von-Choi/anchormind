/**
 * 유효 세션 요청에 함께 온 자격 증명 확인
 *
 * 유효한 세션의 요청은 세션에 저장된 주체로 처리된다. 그래서 요청마다 자격 증명이 함께 왔는지, 지금도
 * 유효한지, 세션의 주체와 같은지를 본다. 세션 ID만 아는 사람은 그 세션을 쓸 수 없다.
 *
 * MEMENTO_SESSION_CREDENTIAL_CHECK
 *   off      판정하지 않는다.
 *   warn     결과를 지표와 경고 로그로 남기고 요청을 그대로 처리한다.
 *   enforce  자격 증명이 없거나 무효이거나 만료됐으면 401, 유효하지만 세션과 다른 주체면 403으로 거부한다(기본).
 *
 * 마스터 키 없이 인증을 끄고 쓰는 서버(MEMENTO_AUTH_DISABLED=true)는 판정하지 않는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-11-12
 */

import crypto from "node:crypto";

import { ACCESS_KEY, sessionCredentialCheckMode } from "./config.js";
import { resourceMetadataChallenge } from "./http/helpers.js";
import { peekCredential, extractBearerToken } from "./auth.js";
import { recordSessionCredential }  from "./metrics.js";
import { logWarn }                  from "./logger.js";
import { USAGE, countUsage }        from "./usage/daily-counts.js";
import { sessionRef }               from "./logging/session-ref.js";

/** 자격 증명 없이 온 요청의 경고 간격. 같은 클라이언트가 요청마다 남기지 않게 한다. */
const ABSENT_LOG_MS = 60_000;
let   absentLoggedAt = 0;

const MISSING_MESSAGE = "Credential required: send Authorization: Bearer <API key> on every request, not only on initialize";

const CACHE_TTL_MS = 30_000;
const CACHE_MAX    = 2_000;

/** 자격 증명 해시 -> { at, verdict }. 같은 자격 증명을 요청마다 저장소에서 다시 조회하지 않는다. */
const cache = new Map();

function cacheKeyOf(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/**
 * 자격 증명 판정을 캐시에서 찾거나 새로 구한다. 저장소 조회 실패는 캐시하지 않는다.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {number} now
 * @returns {Promise<{ present: boolean, fresh?: boolean, valid?: boolean, unavailable?: boolean, keyId?: string|null, isMaster?: boolean }>}
 */
async function credentialOf(req, now) {
  const legacy = req.headers["memento-access-key"];
  const bearer = extractBearerToken(req.headers.authorization);
  const token  = (typeof legacy === "string" && legacy) || bearer;
  if (!token) return { present: false };

  const key = cacheKeyOf(token);
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.verdict;

  const verdict = await peekCredential(token);
  if (verdict.unavailable) return verdict;
  cache.delete(key);
  cache.set(key, { at: now, verdict });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return { ...verdict, fresh: true };
}

/**
 * 유효 세션 요청의 자격 증명을 세션 주체와 대조한다.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {{ sessionId: string, keyId: string|null, isMaster: boolean|undefined }} session
 * @param {number} [now]
 * @returns {Promise<{ result: "skipped"|"absent"|"match"|"invalid"|"mismatch", reject: 401|403|null }>}
 */
export async function checkSessionCredential(req, session, now = Date.now()) {
  const mode = sessionCredentialCheckMode();
  if (mode === "off" || !ACCESS_KEY) return { result: "skipped", reject: null };

  const credential = await credentialOf(req, now);
  if (!credential.present) {
    recordSessionCredential("absent");
    countUsage(USAGE.NO_CREDENTIAL, session.keyId);
    if (now - absentLoggedAt >= ABSENT_LOG_MS) {
      absentLoggedAt = now;
      logWarn(`[SessionCredential] no credential on a valid session: session=${sessionRef(session.sessionId)} mode=${mode}`);
    }
    return { result: "absent", reject: mode === "enforce" ? 401 : null };
  }
  if (credential.unavailable || typeof session.isMaster !== "boolean") return { result: "skipped", reject: null };

  const result = credential.valid !== true ? "invalid"
    : (credential.keyId ?? null) === (session.keyId ?? null) && credential.isMaster === session.isMaster ? "match"
    : "mismatch";
  recordSessionCredential(result);
  if (result === "match") return { result, reject: null };

  if (credential.fresh) {
    logWarn(`[SessionCredential] ${result} credential on a valid session: session=${sessionRef(session.sessionId)} mode=${mode}`);
  }
  if (mode !== "enforce") return { result, reject: null };
  return { result, reject: result === "invalid" ? 401 : 403 };
}

/**
 * checkSessionCredential이 거부로 판정한 요청에 응답한다.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res
 * @param {{ result?: string, reject: 401|403|null }} verdict
 * @param {string|number|null} [msgId]
 * @returns {boolean} 응답을 보냈으면 true
 */
export function rejectSessionCredential(req, res, verdict, msgId = null) {
  if (verdict.reject === null) return false;
  res.statusCode = verdict.reject;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (verdict.reject === 401) {
    res.setHeader("WWW-Authenticate", resourceMetadataChallenge(req));
  }
  const message = verdict.result === "absent" ? MISSING_MESSAGE
    : verdict.reject === 401 ? "Invalid or expired credential"
    : "Credential does not match the session";
  res.end(JSON.stringify({ jsonrpc: "2.0", id: msgId, error: { code: -32000, message } }));
  return true;
}

/**
 * 유효 세션 요청의 자격 증명을 확인하고, 거부할 요청이면 응답까지 보낸다.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res
 * @param {{ sessionId: string, keyId: string|null, isMaster: boolean|undefined }} session
 * @param {string|number|null} [msgId]
 * @returns {Promise<boolean>} 응답을 보냈으면 true
 */
export async function refuseSessionCredential(req, res, session, msgId = null) {
  return rejectSessionCredential(req, res, await checkSessionCredential(req, session), msgId);
}

/** 시험 전용 초기화 */
export function _resetSessionCredentialCacheForTest() {
  cache.clear();
}
