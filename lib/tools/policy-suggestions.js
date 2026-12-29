/**
 * 저장한 파편의 경고에 고치는 법 붙이기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 저장 품질 규칙은 거부하지 않는다. 대신 이미 저장한 파편을 amend로 고치는 방법을 응답의 _meta.fixes에 싣는다. 규칙마다
 * 한 항목이고 ids가 고칠 파편이다. 새로 저장하면 같은 내용이 두 건이 되므로 id를 함께 알린다.
 */

import { policyFix } from "../symbolic/policy-fixes.js";

/** amend로 고칠 수 있는 규칙. workspace, 앵커, 민감 정보 경고는 amend로 풀리지 않거나 고칠 필요가 없다. */
const AMENDABLE_RULES = new Set([
  "decisionHasRationale", "errorHasResolutionPath", "procedureHasStepMarkers", "caseIdHasResolutionStatus"
]);

/** fact로 저장했지만 사용자가 정한 내용으로 보이는 본문 */
const USER_DECISION = /사용자(가|의)?\s*(결정|지시|승인)/;
const TYPE_RULE     = "factLooksLikeDecision";
const TYPE_FIX      = "사용자가 정한 내용이면 type=\"decision\"으로 바꾸세요.";

/**
 * @param {Array<{ id?: string, warnings?: string[], type?: string, content?: string }>} saved 저장한 파편
 * @returns {Array<{ rule: string, ids: string[], fix: string }>}
 */
export function savedFixes(saved) {
  const byRule = new Map();
  const add    = (rule, id, fix) => {
    if (!byRule.has(rule)) byRule.set(rule, { rule, ids: [], fix: `새로 저장하지 말고 amend로 이 파편을 고치세요. ${fix}` });
    byRule.get(rule).ids.push(id);
  };
  for (const { id, warnings = [], type, content } of saved) {
    if (!id) continue;
    for (const rule of warnings) {
      if (AMENDABLE_RULES.has(rule)) add(rule, id, policyFix(rule));
    }
    if (type === "fact" && typeof content === "string" && USER_DECISION.test(content)) add(TYPE_RULE, id, TYPE_FIX);
  }
  return [...byRule.values()];
}

/**
 * 응답의 _meta.fixes에 고치는 법을 싣는다. 고칠 것이 없으면 응답을 그대로 돌려준다.
 *
 * @param {object} response
 * @param {Parameters<typeof savedFixes>[0]} saved
 * @returns {object}
 */
export function withFixes(response, saved) {
  const fixes = savedFixes(saved);
  return fixes.length === 0 ? response : { ...response, _meta: { ...response._meta, fixes } };
}

/** 일괄 저장 결과에서 저장한 항목을 고른다. 항목의 유형과 본문은 보낸 배열에서 읽는다. */
export function savedItems(result, fragments = []) {
  return (Array.isArray(result?.results) ? result.results : [])
    .filter(item => item.success)
    .map(item => ({
      id: item.id, warnings: item.validation_warnings, type: fragments[item.index]?.type, content: fragments[item.index]?.content
    }));
}
