/**
 * FeedbackReason - tool_feedback의 판정 이유
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * relevant=false에는 irrelevance_reason을, relevant=true이면서 sufficient=false에는 insufficiency_reason을 받는다. 이유가
 * 없어도 피드백은 저장하고, 무엇을 골라 다시 보내면 되는지 응답에 싣는다. 이유가 없다고 거부하면 부정 평가 자체가
 * 오지 않아 검색 품질이 실제보다 좋게 보인다.
 */

import { queryScoped } from "../../tools/row-scope.js";
import { DROP, placeholder } from "../../tools/placeholder.js";
import { keyScopeScalar } from "../keyScope.js";
import { SCHEMA } from "../schema.js";

/**
 * 무관 판정 이유. not_needed는 검색 결과가 아니라 작업에 기억이 필요 없었다는 뜻이라
 * 파편·링크 점수를 내리지 않고 검색 품질 집계의 분모에서 뺀다.
 */
const IRRELEVANCE_MEANINGS = Object.freeze({
  not_stored    : "저장된 적 없음",
  search_miss   : "저장했는데 검색되지 않음",
  scope_leak    : "다른 프로젝트나 키의 기억이 섞임",
  topic_mismatch: "주제가 다름",
  not_needed    : "이번 작업에 기억이 필요 없었음",
  other         : "그 외"
});

/** 관련은 있었지만 충분하지 않았던 이유 */
const INSUFFICIENCY_MEANINGS = Object.freeze({
  missing_detail: "필요한 내용이 없음",
  outdated      : "지금과 다름",
  truncated     : "본문이 잘림",
  too_few       : "일부만 나옴",
  other         : "그 외"
});

export const IRRELEVANCE_REASONS   = Object.freeze(Object.keys(IRRELEVANCE_MEANINGS));
export const INSUFFICIENCY_REASONS = Object.freeze(Object.keys(INSUFFICIENCY_MEANINGS));

/** 검색 품질 판정에서 빼는 무관 사유 */
export const NOT_NEEDED_REASON = "not_needed";

/**
 * 무관 판정 이유. relevant=false인 피드백에서만 뜻이 있으므로 그 외에는 값이 와도 버리고, 허용 목록 밖의 값도 버린다.
 *
 * @param {Object} params tool_feedback 인자
 * @returns {string|null}
 */
export function normalizeIrrelevanceReason(params) {
  if (!params || params.relevant !== false) return null;
  return IRRELEVANCE_REASONS.includes(params.irrelevance_reason) ? params.irrelevance_reason : null;
}

/**
 * 충분하지 않았던 이유. relevant=true이고 sufficient=false인 피드백에서만 뜻이 있다.
 *
 * @param {Object} params tool_feedback 인자
 * @returns {string|null}
 */
export function normalizeInsufficiencyReason(params) {
  if (!params || params.relevant !== true || params.sufficient !== false) return null;
  return INSUFFICIENCY_REASONS.includes(params.insufficiency_reason) ? params.insufficiency_reason : null;
}

/** 이 피드백에 필요한데 오지 않은 이유. 없으면 null */
function missingReason(params) {
  if (params.relevant === false) {
    return normalizeIrrelevanceReason(params) ? null : { param: "irrelevance_reason", meanings: IRRELEVANCE_MEANINGS };
  }
  if (params.relevant === true && params.sufficient === false) {
    return normalizeInsufficiencyReason(params) ? null : { param: "insufficiency_reason", meanings: INSUFFICIENCY_MEANINGS };
  }
  return null;
}

/** 이유만 채우는 호출에 다시 넣지 않아도 되는 인자. 처음 보낸 값이 이미 저장돼 있다. */
const NOT_RESENT = Object.freeze({ suggestion: DROP, context: DROP, fragment_ids: DROP, fragment_judgments: DROP, trigger_type: DROP });

/**
 * 이유가 빠졌을 때 응답에 싣는 안내. 검색 이벤트 번호가 있으면 이유만 더한 호출을 예시로 준다. 번호가 없으면 다시 보내도
 * 어느 피드백인지 찾을 수 없으므로 다음 호출에 넣어 달라고만 한다.
 *
 * @param {Object} params tool_feedback 인자
 * @returns {Object|null} 안내 후보(guidance.js)
 */
export function missingReasonHint(params) {
  const missing = missingReason(params);
  if (!missing) return null;
  const { param, meanings } = missing;
  const values = Object.entries(meanings).map(([value, meaning]) => `${value}(${meaning})`).join(", ");
  const resend = params.search_event_id != null;
  return {
    signal    : `${param}_missing`,
    suggestion: `피드백은 저장했습니다. ${param}이 없어 무엇을 고쳐야 하는지 알 수 없습니다. ${values} 가운데 맞는 하나를 ` +
                (resend ? "넣어 다시 보내면 방금 저장한 피드백에 채워집니다." : "다음 피드백부터 함께 보내 주세요."),
    ...(resend ? { resend: { ...NOT_RESENT, [param]: placeholder(`${Object.keys(meanings).join(", ")} 가운데 맞는 하나`) } } : {})
  };
}

/**
 * 같은 검색 이벤트에 이유 없이 저장된 피드백이 있으면 그 행에 이유를 채운다. 판정(relevant, sufficient)이 다르면 새
 * 판정이므로 채우지 않는다. API 키는 자기 검색 이벤트의 피드백만 채울 수 있다.
 *
 * restoreIds는 처음 저장할 때 무관 판정으로 점수를 낮춘 파편이다. 이유가 not_needed면 파편 탓이 아니므로 호출자가 점수를
 * 되돌린다.
 *
 * @param {{query: Function}} pool
 * @param {Object} params tool_feedback 인자
 * @param {string|null} keyId
 * @returns {Promise<{id: number|string, restoreIds: string[]}|null>} 채울 행이 없으면 null
 */
export async function fillFeedbackReason(pool, params, keyId) {
  const irrelevance   = normalizeIrrelevanceReason(params);
  const insufficiency = normalizeInsufficiencyReason(params);
  if (params.search_event_id == null || (!irrelevance && !insufficiency)) return null;

  const sqlParams = [params.search_event_id, params.tool_name, params.relevant, params.sufficient, irrelevance, insufficiency];
  const ownEvent  = keyScopeScalar(sqlParams, "e.key_id", keyId);
  const { rows }  = await queryScoped(pool,
    `UPDATE ${SCHEMA}.tool_feedback t
        SET irrelevance_reason = $5, insufficiency_reason = $6
      WHERE id = (
        SELECT tf.id FROM ${SCHEMA}.tool_feedback tf
          JOIN ${SCHEMA}.search_events e ON e.id = tf.search_event_id
         WHERE tf.search_event_id = $1::bigint AND tf.tool_name = $2 AND tf.relevant = $3 AND tf.sufficient = $4
           AND tf.irrelevance_reason IS NULL AND tf.insufficiency_reason IS NULL${ownEvent}
         ORDER BY tf.id DESC
         LIMIT 1
      )
      RETURNING t.id, ARRAY(
        SELECT j.fragment_id FROM ${SCHEMA}.tool_feedback_fragments j WHERE j.feedback_id = t.id AND j.relevant = false
      ) AS judged_irrelevant`,
    sqlParams
  );
  if (!rows[0]) return null;
  return { id: rows[0].id, restoreIds: irrelevance === NOT_NEEDED_REASON ? rows[0].judged_irrelevant ?? [] : [] };
}
