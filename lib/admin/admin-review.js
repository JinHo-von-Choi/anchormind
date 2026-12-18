/**
 * Admin 검토 대기열 핸들러
 *
 * 작성자: 최진호
 * 작성일: 2026-10-03
 *
 *   GET  /review                 검토 대기 목록(key_id, workspace_mode, workspace, limit, cursor)
 *   POST /review/batch           여러 건을 같은 결정으로 처리(body: decision, ids 최대 100건, note. 질의 key_ids는 아래와 같다).
 *                                권한 없는 앵커 요청은 처리하지 않고 skipped에 싣는다
 *   POST /review/:id/approve     승인(body: note, idempotencyKey. 헤더 Idempotency-Key도 받는다.
 *                                질의 key_ids=a,b,master를 주면 그 키의 파편만 결정하고 범위 밖은 404다)
 *   POST /review/:id/reject      거절(같은 본문과 질의)
 *
 * 결정은 ReviewStore가 파편 상태 변경과 결정 기록을 한 트랜잭션으로 남기고 감사 기록(admin review_decision)
 * 한 줄을 남긴다. 결정자는 서버가 확인한 관리 행위자 표기다.
 */

import { readJsonBody }                          from "../utils.js";
import { logError }                              from "../logger.js";
import { safeErrorMessage, adminAuditActor, ADMIN_BASE } from "./admin-auth.js";
import {
  decideReview,
  decideReviewBatch,
  listReviewQueue,
  parseReviewCursor,
  ReviewNotFoundError,
  ReviewStateError,
  ReviewIdempotencyConflictError,
  REVIEW_NOTE_MAX,
  REVIEW_IDEMPOTENCY_KEY_MAX,
  REVIEW_LIST_MAX,
  REVIEW_DECISIONS
} from "./ReviewStore.js";
import { noteAdminAudit }                        from "./admin-audit-actions.js";
import { FragmentFilterError }                   from "./fragment-filters.js";

/** 멱등 키에 쓸 수 있는 문자 */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]+$/;

/** 키 id로 받을 수 있는 문자 */
const KEY_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/** 요청 값이 규칙에 맞지 않을 때의 오류. field는 문제가 된 필드 이름이다. */
export class ReviewInputError extends Error {
  /**
   * @param {string} field
   * @param {string} message
   */
  constructor(field, message) {
    super(message);
    this.name  = "ReviewInputError";
    this.field = field;
  }
}

/**
 * 결정 요청 본문과 헤더를 검증한다. 본문의 idempotencyKey가 헤더 Idempotency-Key보다 앞선다.
 *
 * @param {unknown} body
 * @param {Record<string, string|string[]|undefined>} [headers]
 * applyAnchor(불리언)는 보류한 앵커 요청의 적용 여부를 관리자가 명시한다(무권한 앵커 요청은 true일 때만 적용).
 *
 * @returns {{note: string|null, idempotencyKey: string|null, applyAnchor?: boolean}}
 * @throws {ReviewInputError}
 */
export function parseDecisionBody(body, headers = {}) {
  const input = body ?? {};
  if (typeof input !== "object" || Array.isArray(input)) throw new ReviewInputError("body", "body must be a JSON object");
  for (const field of Object.keys(input)) {
    if (!["note", "idempotencyKey", "applyAnchor"].includes(field)) throw new ReviewInputError(field, `unknown field: ${field}`);
  }
  const note = input.note ?? null;
  if (note !== null && (typeof note !== "string" || Array.from(note).length > REVIEW_NOTE_MAX)) {
    throw new ReviewInputError("note", `note must be a string of at most ${REVIEW_NOTE_MAX} characters`);
  }
  const header = headers["idempotency-key"];
  const key    = input.idempotencyKey ?? (typeof header === "string" ? header : null);
  if (key !== null && (typeof key !== "string" || key.length > REVIEW_IDEMPOTENCY_KEY_MAX || !IDEMPOTENCY_KEY_PATTERN.test(key))) {
    throw new ReviewInputError("idempotencyKey", `idempotencyKey must be 1 to ${REVIEW_IDEMPOTENCY_KEY_MAX} characters of [A-Za-z0-9._:-]`);
  }
  if (input.applyAnchor !== undefined && typeof input.applyAnchor !== "boolean") {
    throw new ReviewInputError("applyAnchor", "applyAnchor must be a boolean");
  }
  return { note, idempotencyKey: key, ...(input.applyAnchor !== undefined ? { applyAnchor: input.applyAnchor } : {}) };
}

/**
 * 목록 질의 문자열을 검증한다. key_id=master는 마스터 키가 쓴 대기 파편이다.
 *
 * @param {URLSearchParams} search
 * @returns {{keyId: string|null, master: boolean, limit: number, cursor: {createdAt: string, id: string}|null}}
 * @throws {ReviewInputError}
 */
export function parseListQuery(search) {
  const keyParam = search.get("key_id");
  if (keyParam !== null && !KEY_ID_PATTERN.test(keyParam)) throw new ReviewInputError("key_id", "key_id is invalid");
  const limitRaw = search.get("limit");
  const limit    = limitRaw === null ? 50 : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > REVIEW_LIST_MAX) {
    throw new ReviewInputError("limit", `limit must be an integer from 1 to ${REVIEW_LIST_MAX}`);
  }
  const cursorRaw = search.get("cursor");
  const cursor    = cursorRaw === null ? null : parseReviewCursor(cursorRaw);
  if (cursorRaw !== null && cursor === null) throw new ReviewInputError("cursor", "cursor is invalid");
  return { keyId: keyParam === "master" ? null : keyParam, master: keyParam === "master", limit, cursor, workspaceQuery: search };
}

/** 한 번에 결정할 수 있는 파편 수 */
const BATCH_MAX = 100;

/**
 * 일괄 결정 본문을 검증한다.
 *
 * @param {unknown} body
 * @returns {{ decision: string, fragmentIds: string[], note: string|null }}
 * @throws {ReviewInputError}
 */
export function parseBatchBody(body) {
  const { decision, ids, ...rest } = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  if (!REVIEW_DECISIONS.includes(decision)) throw new ReviewInputError("decision", `decision must be one of ${REVIEW_DECISIONS.join(", ")}`);
  const valid = Array.isArray(ids) && ids.every((id) => typeof id === "string" && id !== "" && id.length <= 128);
  const fragmentIds = valid ? [...new Set(ids)] : [];
  if (fragmentIds.length < 1 || fragmentIds.length > BATCH_MAX) {
    throw new ReviewInputError("ids", `ids must list 1 to ${BATCH_MAX} fragment ids`);
  }
  for (const field of Object.keys(rest)) {
    if (field !== "note") throw new ReviewInputError(field, `unknown field: ${field}`);
  }
  return { decision, fragmentIds, note: parseDecisionBody(rest).note };
}

/** 결정 범위로 한 번에 받는 키 id 최대 개수 */
const DECISION_KEY_IDS_MAX = 100;

/**
 * 결정 요청의 key_ids 질의 인자를 검증한다. 없으면 null(범위 제한 없음)이다. "master"는 마스터 키가 쓴 파편이다.
 *
 * @param {URLSearchParams} search
 * @returns {string[]|null}
 * @throws {ReviewInputError}
 */
export function parseDecisionScope(search) {
  const raw = search.get("key_ids");
  if (raw === null) return null;
  const ids = [...new Set(raw.split(",").map(value => value.trim()).filter(Boolean))];
  if (ids.length === 0 || ids.length > DECISION_KEY_IDS_MAX || !ids.every(id => KEY_ID_PATTERN.test(id))) {
    throw new ReviewInputError("key_ids", `key_ids must list 1 to ${DECISION_KEY_IDS_MAX} valid key ids`);
  }
  return ids;
}

/**
 * 결정자 표기. 서버가 확인한 관리 행위자에서 만든다.
 *
 * @param {{keyId: string, sessionId: string|null}} actor
 * @returns {string}
 */
export function reviewerLabel(actor) {
  return `${actor.keyId}:${actor.sessionId ?? "unknown"}`;
}

/**
 * 오류를 응답으로 쓴다.
 *
 * @param {import("node:http").ServerResponse} res
 * @param {Error} err
 * @param {string} context
 */
function sendReviewError(res, err, context) {
  const known = [
    [ReviewInputError, 400, () => ({ error: err.message, field: err.field })],
    [FragmentFilterError, 400, () => ({ error: err.message, field: err.field })],
    [ReviewNotFoundError, 404, () => ({ error: "Fragment not found" })],
    [ReviewStateError, 409, () => ({ error: err.message, state: err.state })],
    [ReviewIdempotencyConflictError, 409, () => ({ error: err.message, field: "idempotencyKey" })]
  ].find(([type]) => err instanceof type);
  if (known) {
    res.statusCode = known[1];
    res.end(JSON.stringify(known[2]()));
    return;
  }
  if (err.statusCode === 413) {
    res.statusCode = 413;
    res.end(JSON.stringify({ error: "Payload too large" }));
    return;
  }
  if (err instanceof SyntaxError) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: "body must be valid JSON" }));
    return;
  }
  logError(`[Admin] ${context} error:`, err);
  res.statusCode = 500;
  res.end(JSON.stringify({ error: safeErrorMessage(err) }));
}

/** GET /review */
async function listReview(req, res) {
  try {
    const url    = new URL(req.url || "/", "http://localhost");
    const result = await listReviewQueue(parseListQuery(url.searchParams));
    res.statusCode = 200;
    res.end(JSON.stringify({ success: true, count: result.items.length, ...result }));
  } catch (err) {
    sendReviewError(res, err, "review list");
  }
}

/**
 * POST /review/:id/approve, /reject 처리기를 만든다.
 *
 * @param {"approve"|"reject"} decision
 * @returns {(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, m: string[]) => Promise<void>}
 */
function decideHandler(decision) {
  return async (req, res, m) => {
    const actor = adminAuditActor(req);
    try {
      const keyIds = parseDecisionScope(new URL(req.url || "/", "http://localhost").searchParams);
      const input  = parseDecisionBody(await readJsonBody(req), req.headers);
      const result = await decideReview({ fragmentId: m[1], decision, reviewer: reviewerLabel(actor), actor, keyIds, ...input });
      res.statusCode = 200;
      res.end(JSON.stringify({ success: true, ...result }));
    } catch (err) {
      sendReviewError(res, err, `review ${decision}`);
    }
  };
}

/** POST /review/batch */
async function decideBatch(req, res) {
  const actor = adminAuditActor(req);
  try {
    const keyIds = parseDecisionScope(new URL(req.url || "/", "http://localhost").searchParams);
    const input  = parseBatchBody(await readJsonBody(req));
    const result = await decideReviewBatch({ ...input, reviewer: reviewerLabel(actor), actor, keyIds });
    noteAdminAudit(res, { detail: { decision: input.decision, decided: result.decided.length, skipped: result.skipped.length } });
    res.statusCode = 200;
    res.end(JSON.stringify({ success: true, ...result }));
  } catch (err) {
    sendReviewError(res, err, "review batch");
  }
}

/** 경로 일치 판정기. admin-keys.js의 라우트 표와 같은 모양이다. */
const exact = (path) => (pathname) => (pathname === path ? [] : null);
const regex = (re)   => (pathname) => pathname.match(re);

/**
 * 라우트 표. 능력 기반 권한이 들어오면 모든 라우트가 review.decide 능력을 요구한다.
 */
export const REVIEW_ROUTES = Object.freeze([
  { method: "GET",  match: exact(`${ADMIN_BASE}/review`),                                  handler: listReview },
  { method: "POST", match: exact(`${ADMIN_BASE}/review/batch`),                            handler: decideBatch },
  { method: "POST", match: regex(new RegExp(`^${ADMIN_BASE}/review/([^/]+)/approve$`)),   handler: decideHandler("approve") },
  { method: "POST", match: regex(new RegExp(`^${ADMIN_BASE}/review/([^/]+)/reject$`)),    handler: decideHandler("reject") }
]);

/**
 * /review 라우트를 표에서 찾아 위임한다.
 *
 * @returns {Promise<boolean>} 처리 여부. false면 호출자가 다음 라우트를 탐색한다.
 */
export async function handleReview(req, res, url) {
  for (const route of REVIEW_ROUTES) {
    if (req.method !== route.method) continue;
    const m = route.match(url.pathname);
    if (!m) continue;
    await route.handler(req, res, m);
    return true;
  }
  return false;
}
