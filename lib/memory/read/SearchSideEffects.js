/**
 * SearchSideEffects — 검색 파이프라인 직후의 부작용을 단일 모듈로 격리한다.
 *
 * 책임:
 *  1. recordSearchEvent — 검색 이벤트 영속화. 동기 await으로 searchEventId를 반환하여
 *     호출자가 응답에 `_searchEventId`를 부착할 수 있게 한다(tool_feedback FK 계약).
 *  2. SearchParamAdaptor.recordOutcome — adaptor 학습 신호. fire-and-forget.
 *
 * FragmentSearch는 검색 파이프라인 결과 생성에만 집중하고, 본 모듈을 호출하여
 * 부작용 단계를 명시적으로 분리한다.
 *
 * 작성자: 최진호
 * 작성일: 2026-05-13
 */

import { buildSearchEvent, recordSearchEvent, classifyQueryType } from "../signals/SearchEventRecorder.js";
import { getSearchParamAdaptor }                                  from "../signals/SearchParamAdaptor.js";
import { ignoreError } from "../../ignored-errors.js";

/**
 * 검색 결과 확정 직후의 부작용을 처리하고 searchEventId를 반환한다.
 *
 * @param {Object} query           - 원본 검색 쿼리
 * @param {Object} sq              - 정규화된 쿼리(keyId 등 포함)
 * @param {Array}  cleanResult     - 검색 결과 fragment 배열(필드 pick 이전)
 * @param {Object} ctx
 * @param {string[]}    ctx.searchPath
 * @param {string|null} ctx.sessionId
 * @param {number}      ctx.latencyMs
 * @param {boolean}     ctx.l1IsFallback
 * @param {Object}      ctx.layerLatency
 * @param {number}      ctx.rawResultCount
 * @param {number|null} [ctx.candidateCount] recall 예산 선택에 들어간 후보 수(검색 후보와 연결 파편)
 * @param {number|null} [ctx.budgetKept]     recall 예산 선택이 고른 수
 * @param {Object[]|null} [ctx.page]         응답에 실을 파편 전체(연결 파편 포함, 순위 순서)
 * @returns {Promise<string|null>} searchEventId (실패 시 null)
 */
export async function commitSearchSideEffects(query, sq, cleanResult, ctx) {
  const keyIdForEvent = (Array.isArray(sq.keyId) ? sq.keyId[0] : sq.keyId) ?? null;

  const searchEvent = buildSearchEvent(
    query,
    cleanResult,
    {
      searchPath  : ctx.searchPath.join(" → "),
      sessionId   : ctx.sessionId,
      keyId       : keyIdForEvent,
      latencyMs   : ctx.latencyMs,
      l1IsFallback: ctx.l1IsFallback,
      l1LatencyMs : ctx.layerLatency.l1Ms  ?? null,
      l2LatencyMs : ctx.layerLatency.l2Ms  ?? null,
      l3LatencyMs : ctx.layerLatency.l3Ms  ?? null,
      graphUsed   : ctx.layerLatency.graphUsed ?? false,
      candidateCount: ctx.candidateCount ?? null,
      budgetKept    : ctx.budgetKept ?? null,
      page          : ctx.page ?? null
    }
  );
  // 호출 대상이 실패를 직접 로그로 남긴다
  const searchEventId = await recordSearchEvent(searchEvent).catch(ignoreError("search.event_record", null));

  /** topic 정확일치 필터의 0건은 임계값 학습 신호로 쓰지 않는다.
   *  오기 한 글자로도 전 계층이 동시에 0건이 되어 min_similarity 하향 압력만 남긴다.
   *  search_events 기록은 유지하고 adaptor 학습에서만 제외한다. */
  const topicFilterMiss = Boolean(String(query?.topic ?? "").trim()) && ctx.rawResultCount === 0;

  /** SearchParamAdaptor: 결과 건수 기록 (fire-and-forget).
   *  CBR filter가 적용되어도 pre-filter count를 전달하여 학습 신호를 보호한다. */
  if (!topicFilterMiss) {
    // 임계값 학습 기록 실패가 검색 응답을 막지 않는다
    getSearchParamAdaptor()
      .recordOutcome(
        keyIdForEvent,
        classifyQueryType(query),
        new Date().getHours(),
        ctx.rawResultCount
      )
      .catch(ignoreError("search.threshold_outcome"));
  }

  return searchEventId;
}
