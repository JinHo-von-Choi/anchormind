/**
 * 세션별 거부와 회복 추적
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 두 가지를 센다.
 *
 *   반복  같은 세션에서 같은 도구를 같은 인자로 잇달아 불러 거부된 횟수. 세 번째부터 retryable을 false로 바꾼다.
 *         호출을 막지는 않는다. 인자가 달라지면 고쳐 나가는 중이므로 새로 센다.
 *   회복  거부 뒤 세 번 안에, 문제가 된 인자를 뺀 나머지가 같은 호출이 성공한 경우. 같은 도구의 성공을 모두 세면
 *         관련 없는 호출까지 회복으로 잡힌다.
 *
 * 인자는 해시로만 보관한다. 상태는 프로세스 메모리에 있고, 세션 수 상한과 유지 시간을 넘으면 버린다.
 */

import crypto from "node:crypto";
import { canonicalJson } from "../logging/audit-chain.js";
import { recordInputRecovered, recordInputRejected } from "../metrics.js";
import { rejectedItemRules, topParam } from "./rejection-guide.js";
import { REJECT_PREFIX, USAGE, countUsage } from "../usage/daily-counts.js";
import { WORKSPACE_MISSING } from "./workspace-missing.js";

const SESSION_MAX     = 1000;
const STATE_TTL_MS    = 10 * 60 * 1000;
const REPEAT_LIMIT    = 3;
const RECOVERY_WINDOW = 3;

export const STOP_FIX = "같은 호출이 세 번 이상 거부됐습니다. 같은 호출을 멈추고 원래 작업을 계속하면서, 이 호출이 처리되지 않았다고 사용자에게 알리세요.";

/** 세션 → { at, repeat: { key, count }, pending: { tool, rules, skip, rest, left } } */
const _sessions = new Map();

/** 호출마다 달라지는 값이라 비교에서 뺀다 */
const VOLATILE_ARGS = new Set(["idempotencyKey"]);

function digest(tool, args, skip = new Set()) {
  const kept = Object.fromEntries(Object.entries(args).filter(([key, value]) =>
    value !== undefined && !key.startsWith("_") && !VOLATILE_ARGS.has(key) && !skip.has(key)));
  return crypto.createHash("sha256").update(`${tool}\n${canonicalJson(JSON.parse(JSON.stringify(kept)))}`).digest("hex");
}

function stateOf(sessionId, create) {
  const now   = Date.now();
  let   state = _sessions.get(sessionId);
  if (state && now - state.at > STATE_TTL_MS) state = undefined;
  _sessions.delete(sessionId);
  if (!state && !create) return null;
  state ??= { repeat: null, pending: null };
  state.at = now;
  _sessions.set(sessionId, state);
  if (_sessions.size > SESSION_MAX) _sessions.delete(_sessions.keys().next().value);
  return state;
}

/**
 * 거부한 호출을 센다. 같은 호출이 거듭 거부되면 retryable을 false로 바꾼 본문을 돌려준다.
 *
 * @param {{ tool: string, args: object, sessionId: string|null }} call args는 처리기를 부르기 전의 사본
 * @param {object} body 거부 본문
 * @returns {object}
 */
export function noteRejection({ tool, args, sessionId }, body) {
  const rules = [...new Set(body.problems.map(problem => problem.policy ?? problem.rule))];
  for (const rule of rules) recordInputRejected(tool, rule);
  countRules(rules, args);
  if (!sessionId) return body;

  const state = stateOf(sessionId, true);
  const key   = digest(tool, args);
  state.repeat = { key, count: state.repeat?.key === key ? state.repeat.count + 1 : 1 };
  const skip  = new Set(body.problems.flatMap(problem => [topParam(problem.param), topParam(problem.did_you_mean)]));
  state.pending = { tool, rules, skip, rest: digest(tool, args, skip), left: RECOVERY_WINDOW };
  return state.repeat.count >= REPEAT_LIMIT ? { ...body, fix: `${STOP_FIX}\n${body.fix}`, retryable: false } : body;
}

/** 설정 화면이 보여 주는 규칙. 항목마다 센다. */
const COUNTED_RULES = Object.freeze({ content_too_long: USAGE.SAVE_TOO_LONG, [WORKSPACE_MISSING]: USAGE.SAVE_NO_WORKSPACE });

function countRules(rules, args) {
  /** 키가 없는 호출과 관리자 키는 여러 에이전트의 실수가 섞이므로 규칙별로 세지 않는다(recurring-mistakes.js). */
  if (args?._keyId) for (const rule of new Set(rules)) countUsage(`${REJECT_PREFIX}${rule}`, args._keyId);
  for (const rule of rules) if (COUNTED_RULES[rule]) countUsage(COUNTED_RULES[rule], args?._keyId);
}

/** 일부 항목만 거부한 호출의 거부와, 상한까지 잘라 저장한 본문을 항목마다 센다. */
export function noteRejectedItems({ tool, args }, result) {
  const rules = rejectedItemRules(result);
  for (const rule of rules) recordInputRejected(tool, rule);
  countRules(rules, args);
  const cut = [result, ...(Array.isArray(result?.results) ? result.results : [])].filter(item => item?.content_truncated).length;
  countUsage(USAGE.SAVE_TRUNCATED, args?._keyId, cut);
}

/**
 * 거부되지 않은 호출을 적는다. 앞선 거부를 고친 호출이면 회복으로 센다.
 *
 * @param {{ tool: string, args: object, sessionId: string|null }} call
 * @param {boolean} succeeded
 */
export function noteAccepted({ tool, args, sessionId }, succeeded) {
  const state = sessionId ? stateOf(sessionId, false) : null;
  if (!state) return;
  state.repeat = null;
  const pending = state.pending;
  if (!pending) return;
  if (succeeded && pending.tool === tool && digest(tool, args, pending.skip) === pending.rest) {
    for (const rule of pending.rules) recordInputRecovered(tool, rule);
    state.pending = null;
  } else if (--pending.left <= 0) {
    state.pending = null;
  }
}

/** 시험용 초기화 */
export function resetRejectionTracker() {
  _sessions.clear();
}
