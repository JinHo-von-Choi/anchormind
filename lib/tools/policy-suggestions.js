/**
 * 저장한 파편의 경고에 고치는 법 붙이기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 * 수정일: 2026-12-30 (_meta.fixes 대신 _meta.hints 후보로 돌려줌)
 *
 * 저장 품질 규칙은 거부하지 않는다. 대신 이미 저장한 파편을 amend로 고치는 방법을 응답의 _meta.hints에 싣는다.
 * 새로 저장하면 같은 내용이 두 건이 되므로 고칠 파편의 id를 함께 알린다.
 */

import { RESOLUTION_STATUSES } from "../memory/resolutionStatus.js";
import { placeholder }         from "./placeholder.js";

/** amend로 고칠 수 있는 규칙. workspace, 앵커, 민감 정보 경고는 amend로 풀리지 않는다. */
const CASE_STATUS_RULE = "caseIdHasResolutionStatus";

/**
 * @param {Array<{ id?: string, warnings?: string[] }>} saved 저장한 파편
 * @returns {object[]} 안내 후보(guidance.js)
 */
export function savedHints(saved) {
  const ids = saved.filter(({ id, warnings }) => id && warnings?.includes(CASE_STATUS_RULE)).map(({ id }) => id);
  if (ids.length === 0) return [];
  const id = ids.length === 1 ? ids[0] : placeholder(`${ids.join(", ")} 가운데 고칠 id`);
  return [{
    signal    : CASE_STATUS_RULE,
    suggestion: "caseId가 있는 기억에 해결 상태가 없어 끝난 일인지 알 수 없습니다. 새로 저장하지 말고 amend로 상태를 넣으세요. " +
                "진행 중이면 open, 끝났으면 resolved, 그만뒀으면 abandoned입니다.",
    example   : { tool: "amend", arguments: { id, resolutionStatus: placeholder(`${RESOLUTION_STATUSES.join(", ")} 가운데 맞는 하나`) } },
    targets   : ids,
    basis     : { case_id: true, resolution_status: null }
  }];
}

/**
 * 응답의 _meta.hints에 안내 후보를 더한다. 더할 것이 없으면 응답을 그대로 돌려준다.
 *
 * @param {object} response
 * @param {object[]} hints
 * @returns {object}
 */
export function withHints(response, hints) {
  if (hints.length === 0) return response;
  return { ...response, _meta: { ...response._meta, hints: [...(response._meta?.hints ?? []), ...hints] } };
}

/** 일괄 저장 결과에서 저장한 항목을 고른다. */
export function savedItems(result) {
  return (Array.isArray(result?.results) ? result.results : [])
    .filter(item => item.success)
    .map(item => ({ id: item.id, warnings: item.validation_warnings }));
}
