/**
 * FeedbackNextStep - 피드백 이유에 맞는 다음 할 일
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 부족했다는 답을 기억을 고치는 호출로 잇는다. 기존 본문을 바꾸게 하지 않고 새 사실을 따로 저장해 잇게 한다. 예시에 파편
 * id를 넣는 것은 받아들인 판정이 한 건이고 그 파편이 호출 키의 것일 때뿐이다. 저장 도구는 다른 키의 파편에 잇거나 그것을
 * 대체하지 않는다. 고칠 것이 없는 이유(topic_mismatch, scope_leak, not_needed)에는 안내하지 않는다.
 */

import { queryScoped }                                              from "../../tools/row-scope.js";
import { placeholder }                                              from "../../tools/placeholder.js";
import { TYPE_BLANK }                                               from "../../symbolic/policy-fixes.js";
import { CONTENT_TRUNCATED_RULE }                                   from "../contentGuard.js";
import { SCHEMA }                                                   from "../schema.js";
import { normalizeInsufficiencyReason, normalizeIrrelevanceReason } from "./FeedbackReason.js";
import { keepsQuestions }                                           from "./OpenQuestions.js";

const REPLACES_WHOLE = "amend의 keywords는 전체를 바꾸므로 기존 키워드를 함께 보내야 합니다.";

/** 관련 있다고 답한 파편 가운데 호출 키의 것 */
async function relevantFragments(pool, feedbackId, keyId) {
  const { rows } = await queryScoped(pool,
    `SELECT f.id, f.key_id, f.topic, f.workspace, f.validation_warnings
       FROM ${SCHEMA}.tool_feedback_fragments j
       JOIN ${SCHEMA}.fragments f ON f.id = j.fragment_id
      WHERE j.feedback_id = $1 AND j.relevant AND f.valid_to IS NULL
      ORDER BY f.id`,
    [feedbackId]
  );
  return { judged: rows.length, own: rows.filter(row => keyId === null || row.key_id === keyId) };
}

/** 새 사실을 저장하는 호출. 파편이 하나로 정해지면 그 파편의 topic과 workspace를 쓴다. */
function rememberCall(content, fragments, param) {
  const [only] = fragments;
  if (fragments.length === 1) {
    return {
      tool     : "remember",
      arguments: { content: placeholder(content), topic: only.topic, type: TYPE_BLANK, workspace: only.workspace ?? "", [param]: [only.id] }
    };
  }
  const which = fragments.length > 1 ? { [param]: [placeholder(`${fragments.map(({ id }) => id).join(", ")} 가운데 해당하는 기억의 id`)] } : {};
  return { tool: "remember", arguments: { content: placeholder(content), topic: placeholder("프로젝트 이름"), type: TYPE_BLANK, ...which } };
}

const step = (signal, suggestion, example, fragments = []) =>
  ({ signal, suggestion, example, targets: fragments.map(({ id }) => id), basis: { judged: fragments.length } });

function missingDetail(fragments) {
  return step("missing_detail",
    (fragments.length > 0 ? "필요한 세부를 확인하면 따로 저장해 이 기억에 이으세요. 기존 본문은 그대로 둡니다." : "필요한 세부를 확인하면 저장하세요.") +
    " 확인하지 못했으면 저장하지 않습니다.",
    rememberCall("확인한 세부", fragments, "linkedTo"), fragments);
}

/** 어느 기억이 바뀌었는지 모르면 대체를 권하지 않는다. */
function outdated(fragments) {
  if (fragments.length === 0) return null;
  return step("outdated",
    "지금 값을 직접 확인했으면 새로 저장해 옛 기억을 대체하세요. 확인하지 못했으면 옛 기억을 그대로 둡니다.",
    rememberCall("확인한 지금 값", fragments, "supersedes"), fragments);
}

function truncated(fragments) {
  if (fragments.length === 0) return null;
  const cut = fragments.filter(({ validation_warnings: warnings }) => Array.isArray(warnings) && warnings.includes(CONTENT_TRUNCATED_RULE));
  if (cut.length > 0) {
    return step("truncated",
      "저장할 때 상한을 넘어 잘린 기억이라 뒷부분이 서버에 없습니다. 빠진 사실을 알고 있으면 따로 저장해 이으세요.",
      rememberCall("잘려 나간 사실", cut, "linkedTo"), cut);
  }
  return step("truncated", "저장된 본문은 잘리지 않았습니다. id로 부르면 본문 전체가 옵니다.",
    { tool: "recall", arguments: { ids: fragments.map(({ id }) => id) } }, fragments);
}

/** 파편을 보고 정하는 이유 */
const BY_FRAGMENT = Object.freeze({ missing_detail: missingDetail, outdated, truncated });

/** 파편과 무관한 이유 */
const BY_REASON = Object.freeze({
  not_stored: ({ kept }) => step("not_stored",
    "답을 알아내면 저장하세요." + (kept ? " 서버가 이 세션 동안 질문을 기억해 두었다가 저장한 기억이 그 질문으로 나오는지 확인합니다." : ""),
    rememberCall("알아낸 사실", [], "linkedTo")),
  search_miss: () => step("search_miss",
    `찾던 기억의 id를 알면 질문에서 쓴 낱말을 키워드에 더하세요. ${REPLACES_WHOLE} id를 모르면 고치지 않습니다.`,
    { tool: "amend", arguments: { id: placeholder("찾던 기억의 id"), keywords: [placeholder("기존 키워드 전부"), placeholder("질문에서 쓴 낱말")] } })
});

/**
 * @param {{query: Function}} pool
 * @param {Object} params tool_feedback 인자
 * @param {number|string} feedbackId 저장한 피드백
 * @param {string|null} keyId
 * @returns {Promise<Object|null>} 안내 후보(guidance.js). 권할 일이 없으면 null
 */
export async function nextStepHint(pool, params, feedbackId, keyId) {
  const reason = normalizeInsufficiencyReason(params) ?? normalizeIrrelevanceReason(params);
  if (BY_REASON[reason]) return BY_REASON[reason]({ kept: keepsQuestions() && (params.search_event_id ?? params.searchEventId) != null });
  if (!BY_FRAGMENT[reason]) return null;
  const { judged, own } = await relevantFragments(pool, feedbackId, keyId);
  /** 부족했던 기억이 모두 다른 키의 것이면 이을 수 없으므로 파편 없이 안내한다. */
  return BY_FRAGMENT[reason](judged > own.length && own.length > 0 ? [] : own);
}
