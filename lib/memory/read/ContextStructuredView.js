/**
 * ContextStructuredView - context(structured=true) 응답의 모양과 크기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 파편 본문은 구획별 목록(anchors, core, learning, working) 한 곳에만 싣는다. rankedInjection은 순위와 id만 가리키고,
 * injectionText에는 목록에 없는 시스템 힌트만 남긴다. 파편마다 붙는 필드도 응답을 키우므로 예산은 본문이 아니라
 * 응답에 실리는 JSON 전체의 토큰으로 센다.
 */

import { countContentTokens } from "./BudgetSelector.js";
import { recallWarningFields } from "./RecallWarnings.js";

/** 검색과 수명 관리에 쓰는 내부 열. 읽는 쪽이 판단에 쓰지 않으므로 싣지 않는다. */
const INTERNAL_FIELDS = new Set([
  "access_count", "accessed_at", "agent_id", "explanations", "is_anchor", "key_id", "key_name", "keywords", "linked_to",
  "metadata", "session_id", "source", "ttl_tier", "utility_score", "ema_activation", "valid_to", "verified_at"
]);

/** 대부분의 파편이 갖는 기본값. 다른 값일 때만 싣는다. */
const DEFAULT_VALUES = Object.freeze({ assertion_status: "observed", affect: "neutral" });

const isEmpty = value => value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

/**
 * 응답에 싣는 파편. 내부 열, 빈 값, 기본값을 빼고 경고는 필드로 올린다.
 *
 * @param {Object} fragment
 * @returns {Object}
 */
export function compactFragment(fragment) {
  const kept = Object.entries(fragment).filter(([key, value]) =>
    !INTERNAL_FIELDS.has(key) && !key.startsWith("_") && !isEmpty(value) && DEFAULT_VALUES[key] !== value);
  return { ...Object.fromEntries(kept), ...recallWarningFields(fragment.metadata) };
}

/** rankedInjection 한 줄. 본문과 유형은 구획별 목록에서 id로 찾는다. */
const rankedItem = ({ rank, score, id, anchor }) => ({ rank, id, ...(anchor ? { anchor } : { score }) });

/**
 * 파편 하나가 응답에서 본문 말고 더 쓰는 토큰(필드 이름과 값, 순위 줄).
 *
 * @param {Object} fragment
 * @returns {number}
 */
export function structuredOverheadTokens(fragment) {
  const shown = JSON.stringify(compactFragment(fragment)) + JSON.stringify(rankedItem({ rank: 10, score: 0.1234, id: fragment.id }));
  return Math.max(0, countContentTokens(shown) - countContentTokens(fragment.content || ""));
}

/**
 * 구획별 목록. core는 유형별로 나눈다.
 *
 * @param {{anchor: Object[], core: Object[], learning: Object[], working: Object[]}} sections
 * @returns {{core: Object, working: Object, anchors: Object, learning: Object}}
 */
export function structuredSections({ anchor, core, learning, working }) {
  const byType = { preference: [], error: [], decision: [], procedure: [] };
  for (const fragment of core) (byType[fragment.type || "general"] ??= []).push(compactFragment(fragment));
  const { preference, error, decision, procedure, ...others } = byType;
  return {
    core    : { preferences: preference, errors: error, decisions: decision, procedures: procedure, ...others },
    working : { current_session: working.map(compactFragment) },
    anchors : { permanent: anchor.map(compactFragment) },
    learning: { recent: learning.map(compactFragment) }
  };
}

/**
 * 순위 목록. 본문은 싣지 않고 예산 보고는 응답의 budget에만 둔다.
 *
 * @param {{items: Object[]}} ranked
 * @returns {{items: Object[]}}
 */
export function structuredRanking(ranked) {
  return { items: ranked.items.map(rankedItem) };
}

/**
 * 예산 보고. 본문만이 아니라 필드와 순위 줄까지 더한 값을 쓴 양으로 적는다.
 *
 * @param {{usedCost: number, budget: Object}} ranked
 * @returns {Object}
 */
export function structuredBudget({ usedCost, budget }) {
  return { ...budget, used: usedCost, exceededByGuaranteed: Math.max(0, usedCost - budget.requested) };
}

/**
 * 주입 줄 가운데 구획별 목록에 없는 시스템 힌트만 남긴다.
 *
 * @param {string[]} lines
 * @returns {string}
 */
export function structuredHintText(lines) {
  const at = lines.indexOf("[SYSTEM HINT]");
  return at < 0 ? "" : lines.slice(at).join("\n");
}
