/**
 * 응답에 싣는 안내 고르기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 도구 처리기는 안내 후보를 응답의 _meta.hints에 넣기만 한다. 실을 안내는 응답을 내보내기 직전에 여기서 고른다.
 *
 *   일어난 일     이번 호출의 결과를 알리는 신호(EVENT_SIGNALS). 고르지 않고 모두 싣는다
 *   권하는 행동   한 응답에 하나만 싣는다. ACTION_ORDER 순서로 고르고, 이 세션에서 같은 파편에 이미 준 안내는 건너뛴다
 *
 * 후보의 모양은 { signal, suggestion, example?, resend?, targets?, basis? }이다.
 *
 *   example  { tool, arguments } 그대로 부를 호출. 서버가 모르는 값은 <<…>> 빈자리로 둔다
 *   resend   받은 호출에서 고칠 인자({ 인자 경로: 값 }, 뺄 인자는 DROP). 받은 인자로 example을 만든다
 *   targets  안내가 가리키는 파편 id. 같은 안내를 되풀이하는지, 안내를 따랐는지 판단한다
 *   basis    판정에 쓴 값과 기준. 로그에만 남기며 본문과 질문은 넣지 않는다
 *   onShown  실제로 실었을 때 부를 함수
 *
 * 응답에는 signal, suggestion, example만 나간다. 준 안내는 Redis에 세션마다 적고, Redis가 없으면 되풀이를 허용한다.
 */

import { redisClient }    from "../redis.js";
import { ignoreError }    from "../ignored-errors.js";
import { logInfo }        from "../logger.js";
import { recordGuidance } from "../metrics.js";
import { echoArguments }  from "./echo-args.js";

/** 이번 호출에서 일어난 일을 알리는 신호 */
const EVENT_SIGNALS = new Set([
  "items_rejected", "working_memory_unavailable", "working_memory_fallback", "found_outside_topic", "found_in_other_workspace"
]);

/** 권하는 행동의 순서. 저장된 내용이 틀릴 수 있는 것, 지금 답을 찾는 데 필요한 것, 다음부터 나아지는 것 순이다. */
const ACTION_ORDER = Object.freeze([
  "contradiction_pending", "active_errors", "caseIdHasResolutionStatus", "stored_not_found",
  "topic_mismatch", "no_results", "empty_context", "page_cut_by_budget", "repeat_query",
  "missing_detail", "outdated", "truncated", "too_few", "not_stored", "search_miss",
  "irrelevance_reason_missing", "insufficiency_reason_missing",
  "unanswered_questions", "recurring_mistake", "feedback_sampled"
]);

const rankOf = ({ signal }) => (ACTION_ORDER.includes(signal) ? ACTION_ORDER.indexOf(signal) : ACTION_ORDER.length);

const SHOWN_PREFIX = "frag:guide:shown:";
const SHOWN_TTL_S  = 86_400;

/** 안내한 뒤 이만큼의 호출 안에 같은 파편을 고치면 따른 것으로 본다 */
const FOLLOW_WINDOW   = 5;
const FOLLOW_SESSIONS = 1000;

/** 세션 → [{ signal, tool, targets, left }] */
const _awaiting = new Map();

const readyRedis = () => (redisClient?.status === "ready" ? redisClient : null);

const shownKey = ({ args, sessionId }) => `${SHOWN_PREFIX}${args._keyId ?? "master"}:${sessionId}`;

const marksOf = ({ signal, targets = [] }) => (targets.length > 0 ? targets.map(id => `${signal}|${id}`) : [signal]);

/** 이 세션에서 이미 준 안내. 확인할 수 없으면 빈 집합이라 다시 싣는다. */
async function shownIn(call) {
  const redis = readyRedis();
  if (!redis || !call.sessionId) return new Set();
  return new Set(await redis.smembers(shownKey(call)).catch(ignoreError("guidance.shown_read", [])));
}

async function markShown(call, hint) {
  const redis = readyRedis();
  if (!redis || !call.sessionId) return;
  await redis.pipeline().sadd(shownKey(call), ...marksOf(hint)).expire(shownKey(call), SHOWN_TTL_S).exec()
    .catch(ignoreError("guidance.shown_write"));
}

/** 후보 가운데 실을 행동 하나. 가리키는 파편이 하나라도 새로우면 싣는다. */
async function pickAction(call, actions) {
  if (actions.length === 0) return null;
  const shown  = await shownIn(call);
  const sorted = [...actions].sort((a, b) => rankOf(a) - rankOf(b));
  return sorted.find(hint => marksOf(hint).some(mark => !shown.has(mark))) ?? null;
}

/** 응답에 나가는 모양 */
function publicHint({ signal, suggestion, example, resend }, call) {
  const shown = resend ? { tool: call.tool, arguments: echoArguments(call.tool, call.args, resend) } : example;
  return { signal, suggestion, ...(shown ? { example: shown } : {}) };
}

function awaitFollow({ sessionId }, { signal, targets = [] }, tool) {
  if (!sessionId || !tool || targets.length === 0) return;
  const list = _awaiting.get(sessionId) ?? [];
  _awaiting.delete(sessionId);
  _awaiting.set(sessionId, [...list, { signal, tool, targets, left: FOLLOW_WINDOW }]);
  if (_awaiting.size > FOLLOW_SESSIONS) _awaiting.delete(_awaiting.keys().next().value);
}

/**
 * 앞서 준 안내대로 부른 호출인지 본다. 안내한 도구를 안내한 파편에 불러 성공하면 따른 것으로 센다.
 *
 * @param {{ tool: string, args: object, sessionId: string|null }} call
 * @param {boolean} succeeded
 */
function noteFollowed({ tool, args, sessionId }, succeeded) {
  const list = _awaiting.get(sessionId);
  if (!list) return;
  const sent = JSON.stringify(Object.entries(args).filter(([key]) => !key.startsWith("_")));
  const left = [];
  for (const item of list) {
    if (succeeded && item.tool === tool && item.targets.some(id => sent.includes(`"${id}"`))) recordGuidance(item.signal, "followed");
    else if (item.left > 1) left.push({ ...item, left: item.left - 1 });
  }
  if (left.length > 0) _awaiting.set(sessionId, left);
  else _awaiting.delete(sessionId);
}

/** 안내가 왜 붙었는지 남긴다. 틀린 안내를 찾을 때 쓴다. */
function logShown(call, { signal, targets = [], basis }) {
  logInfo(`[Guidance] ${signal}`, { tool: call.tool, targets, basis: basis ?? null });
}

/**
 * 거부가 왜 났는지 남긴다. 스키마에 없는 인자 이름은 호출자가 쓴 글이라 적지 않는다.
 *
 * @param {{ tool: string }} call
 * @param {{ code: string, problems: object[] }} body
 */
export function logRejection(call, { code, problems }) {
  logInfo(`[Guidance] ${code}`, {
    tool : call.tool,
    basis: problems.map(({ param, rule, policy, limit, actual }) =>
      ({ rule: policy ?? rule, ...(rule === "unknown_field" ? {} : { param }), ...(limit === undefined ? {} : { limit }), ...(actual === undefined ? {} : { actual }) }))
  });
}

/**
 * 처리기가 넣은 안내 후보를 골라 응답에 싣는다. 실제로 실은 안내만 세고 적는다.
 *
 * @param {{ tool: string, args: object, sessionId: string|null }} call args는 처리기를 부르기 전의 사본
 * @param {object} result 도구 결과
 * @param {boolean} failed
 * @returns {Promise<object>}
 */
export async function finishGuidance(call, result, failed) {
  noteFollowed(call, !failed);
  const candidates = result?._meta?.hints;
  if (!Array.isArray(candidates) || candidates.length === 0) return result;

  const events = candidates.filter(hint => EVENT_SIGNALS.has(hint.signal));
  const action = await pickAction(call, candidates.filter(hint => !EVENT_SIGNALS.has(hint.signal)));
  const chosen = action ? [...events, action] : events;
  const hints  = chosen.map(hint => publicHint(hint, call));
  if (action) {
    await markShown(call, action);
    await action.onShown?.();
    awaitFollow(call, action, hints.at(-1).example?.tool);
  }
  for (const hint of chosen) {
    recordGuidance(hint.signal, "shown");
    logShown(call, hint);
  }
  return { ...result, _meta: { ...result._meta, hints } };
}

/** 시험용 초기화 */
export function resetGuidance() {
  _awaiting.clear();
}
