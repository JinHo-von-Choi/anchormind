/**
 * OpenQuestions - 세션에서 답을 못 찾은 질문
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 검색 이벤트에는 질문 원문이 없다. recall이 응답할 때 검색 조건을 Redis의 세션 키에 적어 두고, tool_feedback이 부족했다고
 * 답한 질문에 표시한다. 저장한 기억이 그 질문으로 나오는지는 QuestionCheck가 확인하고, 나오지 않으면 알림을 여기 넣는다.
 *
 *   frag:questions:{세션}          해시. 검색 이벤트 번호마다 질문 하나. 최근 MAX_QUESTIONS개
 *   frag:questions:{세션}:notices  목록. 다음 기억 호출의 응답에 실을 알림
 *   frag:questions:{세션}:checks   다시 검색한 횟수
 *
 * 질문 원문은 DB에 남기지 않는다. Redis가 없으면 아무 일도 하지 않는다.
 */

import { redisClient } from "../../redis.js";
import { ignoreError } from "../../ignored-errors.js";
import { requestSession } from "../../request-session.js";
import { trackBackgroundWork } from "../../background-work.js";

const PREFIX        = "frag:questions:";
const TTL_S         = 86_400;
const MAX_QUESTIONS = 10;
const MAX_NOTICES   = 10;

/** 다시 검색하는 데 필요 없는 인자. 응답 모양과 쪽수는 순위를 바꾸지 않는다. */
const NOT_KEPT = new Set(["cursor", "ids", "sessionId", "fields", "format", "excludeSeen", "idempotencyKey"]);

/** 같은 범위로 다시 검색하는 데 필요한 내부 인자 */
const SCOPE_ARGS = Object.freeze([
  "_keyId", "_groupKeyIds", "_groupShareScopes", "_workspaceReadRange", "_defaultWorkspace", "_isMaster"
]);

const readyRedis = () => (redisClient?.status === "ready" ? redisClient : null);

const hashKey   = sessionId => `${PREFIX}${sessionId}`;
const noticeKey = sessionId => `${PREFIX}${sessionId}:notices`;
const checkKey  = sessionId => `${PREFIX}${sessionId}:checks`;

const plainText = value => String(value).toLowerCase().replace(/\s+/g, " ").trim();

const keptArgs = args => Object.fromEntries(Object.entries(args).filter(([key, value]) =>
  value !== undefined && (key.startsWith("_") ? SCOPE_ARGS.includes(key) : !NOT_KEPT.has(key))));

/** 공백, 대소문자, 키워드 순서만 다른 질문은 같은 값이 된다. */
function questionMark(args) {
  const plain = {
    ...args,
    ...(args.text ? { text: plainText(args.text) } : {}),
    ...(Array.isArray(args.keywords) ? { keywords: args.keywords.map(plainText).sort() } : {})
  };
  return JSON.stringify(Object.entries(plain).sort(([a], [b]) => (a < b ? -1 : 1)));
}

const newestFirst = (a, b) => Number(b.eventId) - Number(a.eventId);

async function readAll(redis, sessionId) {
  const fields = await redis.hgetall(hashKey(sessionId));
  return Object.values(fields ?? {}).map(value => JSON.parse(value)).sort(newestFirst);
}

/** 자리가 모자라면 답을 찾은 질문의 오래된 것부터 지운다. */
function overflow(questions) {
  const [, ...older] = questions;
  return older.sort((a, b) => Number(b.open) - Number(a.open) || newestFirst(a, b)).slice(MAX_QUESTIONS - 1);
}

/**
 * recall의 검색 조건을 적는다. 이미 있는 질문이면 새 검색 이벤트 번호로 옮기고 표시를 유지한다.
 *
 * @param {string|null} sessionId
 * @param {Object} args 정규화한 recall 인자
 * @param {{ _searchEventId?: string|number|null, nextCursor?: string|null }} result
 * @returns {Promise<void>}
 */
export async function rememberQuestion(sessionId, args, result) {
  const redis   = readyRedis();
  const eventId = result?._searchEventId;
  const asks    = Boolean(args.text) || args.keywords?.length > 0;
  if (!redis || !sessionId || eventId == null || !asks || args.caseMode) return;

  const kept  = keptArgs(args);
  const mark  = questionMark(kept);
  const all   = await readAll(redis, sessionId);
  const same  = all.filter(question => question.mark === mark);
  const entry = {
    eventId   : String(eventId), mark, args: kept, nextCursor: result.nextCursor ?? null,
    open      : same.some(question => question.open), related: same.some(question => question.related)
  };
  const drop  = [...same, ...overflow([entry, ...all.filter(question => question.mark !== mark)])].map(question => question.eventId);
  const key   = hashKey(sessionId);
  const write = redis.pipeline();
  if (drop.length > 0) write.hdel(key, ...drop);
  await write.hset(key, entry.eventId, JSON.stringify(entry)).expire(key, TTL_S).exec();
}

/** 지금 처리하는 세션에서 질문을 적어 두고 있는가 */
export const keepsQuestions = () => readyRedis() !== null && requestSession() !== null;

/**
 * recall의 검색 조건을 지금 처리하는 세션에 적는다. 응답은 기다리지 않는다.
 *
 * @param {Object} args 정규화한 recall 인자
 * @param {Object} result recall 결과
 */
export function noteQuestion(args, result) {
  trackBackgroundWork(rememberQuestion(requestSession(), args, result).catch(ignoreError("questions.write")));
}

/**
 * 질문 하나를 고친다. 같은 키의 질문만 고친다.
 *
 * @param {string|null} sessionId
 * @param {string|null} keyId
 * @param {string|number} eventId
 * @param {{ open?: boolean, related?: boolean }} change
 * @returns {Promise<Object|null>} 고친 질문. 적어 둔 것이 없으면 null
 */
export async function updateQuestion(sessionId, keyId, eventId, change) {
  const redis = readyRedis();
  if (!redis || !sessionId || eventId == null) return null;
  const raw = await redis.hget(hashKey(sessionId), String(eventId));
  if (!raw) return null;
  const question = JSON.parse(raw);
  if ((question.args._keyId ?? null) !== (keyId ?? null)) return null;
  const updated = { ...question, ...change };
  await redis.hset(hashKey(sessionId), question.eventId, JSON.stringify(updated));
  return updated;
}

/**
 * 답을 못 찾은 것으로 표시된 질문. 새것부터 준다.
 *
 * @param {string|null} sessionId
 * @returns {Promise<Object[]>}
 */
export async function openQuestions(sessionId) {
  const redis = readyRedis();
  if (!redis || !sessionId) return [];
  return (await readAll(redis, sessionId)).filter(question => question.open);
}

/**
 * 다시 검색할 몫을 하나 쓴다.
 *
 * @param {string} sessionId
 * @param {number} limit 세션에서 다시 검색하는 상한
 * @returns {Promise<boolean>} 상한을 넘으면 false
 */
export async function claimCheck(sessionId, limit) {
  const redis = readyRedis();
  if (!redis) return false;
  const count = await redis.incr(checkKey(sessionId));
  if (count === 1) await redis.expire(checkKey(sessionId), TTL_S);
  return count <= limit;
}

/**
 * 다음 기억 호출의 응답에 실을 알림을 넣는다.
 *
 * @param {string} sessionId
 * @param {{ eventId: string, fragmentId: string, question: string, rank: number|null, words: string[], keywords: string[] }} notice
 * @returns {Promise<void>}
 */
export async function pushNotice(sessionId, notice) {
  const key = noticeKey(sessionId);
  await readyRedis()?.pipeline().lpush(key, JSON.stringify(notice)).ltrim(key, 0, MAX_NOTICES - 1).expire(key, TTL_S).exec();
}

/** @returns {Promise<Object[]>} 아직 알리지 않은 알림. 새것부터 준다 */
export async function pendingNotices(sessionId) {
  const redis = readyRedis();
  if (!redis || !sessionId) return [];
  return (await redis.lrange(noticeKey(sessionId), 0, -1)).map(value => JSON.parse(value));
}

/**
 * 알림을 지운다.
 *
 * @param {string} sessionId
 * @param {(notice: Object) => boolean} done
 * @returns {Promise<void>}
 */
export async function dropNotices(sessionId, done) {
  const redis = readyRedis();
  if (!redis || !sessionId) return;
  for (const value of await redis.lrange(noticeKey(sessionId), 0, -1)) {
    if (done(JSON.parse(value))) await redis.lrem(noticeKey(sessionId), 0, value);
  }
}

/** 세션이 끝나면 질문과 알림을 지운다. */
export async function clearQuestions(sessionId) {
  const redis = readyRedis();
  if (!redis || !sessionId) return;
  await redis.del(hashKey(sessionId), noticeKey(sessionId), checkKey(sessionId)).catch(ignoreError("questions.clear"));
}
