/**
 * 새 파편의 importance 상한
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 저장할 때 유형별 상한을 넘는 importance는 상한으로 낮춘다. 오래 쓰이는 파편은 사용 기록으로 importance가 올라가므로
 * 처음부터 높게 적은 값이 순위를 차지하지 않게 한다.
 */

/** 타입별 최대 초기 importance */
const MAX_INITIAL_IMPORTANCE = {
  error    : 0.6,
  procedure: 0.6,
  fact     : 0.7,
  decision : 0.7,
  relation : 0.7,
  preference: 0.9,
  default  : 0.7
};

/**
 * 삽입 시 importance 상한 적용
 *
 * - is_anchor=TRUE: 제한 없음
 * - content 20자 미만: 최대 0.2
 * - 타입별 상한 초과: clamp
 *
 * @param {string}  content
 * @param {string}  type
 * @param {number}  requestedImportance
 * @param {boolean} [isAnchor=false]
 * @returns {number}
 */
export function sanitizeInsertImportance(content, type, requestedImportance, isAnchor = false) {
  if (isAnchor) return requestedImportance;
  const max = MAX_INITIAL_IMPORTANCE[type] ?? MAX_INITIAL_IMPORTANCE.default;
  const imp = Math.min(requestedImportance, max);
  if ((content || "").length < 20) {
    return Math.min(imp, 0.2);
  }
  return imp;
}

/**
 * 요청한 importance보다 낮게 저장했으면 응답에 두 값을 싣는다. importance를 주지 않았거나 이미 있던 파편이면 싣지
 * 않는다. 보존 계층(ttl_tier)은 요청한 값으로 정하므로 낮아지지 않는다.
 *
 * @param {{content: string, type: string, is_anchor?: boolean}} fragment
 * @param {number|undefined} requested
 * @param {Object|null} hit 중복 적중
 * @returns {{importance_capped?: {requested: number, stored: number, reason: "type_limit"|"short_content"}}}
 */
export function importanceCapField(fragment, requested, hit = null) {
  if (hit || typeof requested !== "number") return {};
  const stored = sanitizeInsertImportance(fragment.content, fragment.type, requested, fragment.is_anchor === true);
  if (stored >= requested) return {};
  return { importance_capped: { requested, stored, reason: stored <= 0.2 ? "short_content" : "type_limit" } };
}
