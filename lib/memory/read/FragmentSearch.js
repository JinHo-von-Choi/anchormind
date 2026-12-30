/**
 * FragmentSearch - 3단 검색 엔진 (L1 Redis -> L2 PostgreSQL -> L3 pgvector)
 *
 * 작성자: 최진호
 * 작성일: 2026-02-23
 * 수정일: 2026-03-03 (RRF l1WeightFactor 설정 연결, L1 전용 파편 필터, _rrfScore 응답 노출 제거)
 * 수정일: 2026-03-03 (API 키 격리 - keyId를 L2/L3 검색 필터로 전파)
 * 수정일: 2026-03-12 (API 키 격리 - keyId를 L1/HotCache까지 전파)
 * 수정일: 2026-03-28 (어시스턴트 발화 쿼리 확장 - L3 시맨틱 검색 정확도 향상)
 * 수정일: 2026-03-29 (search() 분해 - _buildSearchQuery / _executeSearch 추출)
 * 수정일: 2026-06-15 (_executeSearch 분해 — _buildTextRRF / _buildFallbackCombined 추출)
 * 수정일: 2026-10-03 (recall 예산 선택용 searchCandidates, 절단 규칙은 BudgetSelector)
 * 수정일: 2026-10-03 (본문 어휘 채널 L2b: RRF lexical 계층, 임베딩 꺼짐 경로 병합)
 *
 * 토큰 예산 기반 검색 결과 절삭으로 컨텍스트 오염 방지
 * 복합 필터: INTERSECTION(교집합) 적용. topic/type 인덱스가 0건이면 L1은 공집합을 반환하고,
 * getRecent fallback은 명시 조건(keywords/topic/type/text)이 전무한 조회에만 발동
 * text 쿼리 시 L2+L3 병렬 실행 후 Reciprocal Rank Fusion 병합
 */

import { FragmentStore }             from "../write/FragmentStore.js";
import { recallL3StageDuration }     from "../stage-metrics.js";
import { getFragmentIndex }          from "../FragmentIndex.js";
import { generateEmbedding, prepareTextForEmbedding, EMBEDDING_ENABLED } from "../embedding/embedding.js";
import { MEMORY_CONFIG }             from "../../../config/memory.js";
import { computeEmaRankBoost }       from "../consolidate/decay.js";
import { getSearchMetrics }          from "../signals/SearchMetrics.js";
import { logWarn }                   from "../../logger.js";
import { classifyQueryType }          from "../signals/SearchEventRecorder.js";
import { resolveQueryProfile, applySimilarityDelta, applyProfileToConfig, resolveMorphemeThreshold } from "./QueryProfile.js";
import { searchSyntheticQueries, isSyntheticSearchEnabled } from "./SyntheticQuerySearch.js";
import { getSearchParamAdaptor }      from "../signals/SearchParamAdaptor.js";
import { semanticThresholds, withModelRanking } from "./SemanticThresholds.js";
import { sharedRankFactor } from "../provenance.js";
import { attachRankSimilarity, keywordSynthText, rankBandOf, rankSimilarityTerm } from "./RankSimilarity.js";
import { commitSearchSideEffects }    from "./SearchSideEffects.js";
import { applyAccessEffects, hotCacheOwner, searchSideEffects } from "./SearchAccessEffects.js";
import { parseTimeRange }             from "./TimeRangeParse.js";
export { hotCacheOwner, searchSideEffects } from "./SearchAccessEffects.js";
export { parseTimeRange, parseTemporalExpression } from "./TimeRangeParse.js";
import { expandAssistantQuery, boostAssistantFragments } from "./assistant-query.js";
import { fetchGraphNeighbors }       from "./GraphNeighborSearch.js";
import { layerScope }                from "./SearchLayerScope.js";
import { searchFieldFilters }        from "./FragmentFieldFilter.js";
import {
  fragmentTokens, keywordOverlap, trimInSearchOrder, exceedsBudget, attachStoredTokens, partitionCandidates, SELECTION_POOL_MAX
} from "./BudgetSelector.js";
import { enrichWithKeyNames }        from "./KeyNameEnricher.js";
import { rerank, isRerankerAvailable } from "./Reranker.js";
import { SearchScope, normalizeIsAnchor } from "./SearchScope.js";
import { EmbeddingCache, coalesceQueryEmbedding }            from "../embedding/EmbeddingCache.js";
import { redisClient }               from "../../redis.js";
import { SYMBOLIC_CONFIG }           from "../../../config/symbolic.js";
import { symbolicMetrics }           from "../../symbolic/SymbolicMetrics.js";
import { explanationBuilder }        from "../../symbolic/ExplanationBuilder.js";
import { cbrEligibility }            from "../../symbolic/CbrEligibility.js";
import { MorphemeIndex }             from "../embedding/MorphemeIndex.js";
import { byDescendingScore, compareRankedFragments } from "./DeterministicRanking.js";
import { mergeRRF, mergeHydratedCandidates, mergeReranked, interleaveSeedIds, tagChannel, rankChannels, rankChannelsById } from "./RankFusion.js";
import { validateHotCacheFragments } from "./HotCacheValidator.js";
import { rerankerWindow, rerankerTopK, rerankerMinScore } from "../../config.js";
import { startSegmentProbe, applySegmentHits } from "./SegmentProbe.js";
import { mergeSegmentHits }                    from "./SegmentMerge.js";
import { statedAtMs, filterByTimeRange } from "../WorldTime.js";
import {
  searchLexicalCandidates, lexicalLayer, appendLexicalCandidates, markLexicalOnly, lexicalOnlyLast, lexicalOnlyMeta
} from "./LexicalSearch.js";
import { ignoreError } from "../../ignored-errors.js";

export { mergeRRF, mergeHydratedCandidates };

/**
 * implicit keyword 추출에서 제거할 노이즈 토큰.
 * 자연어 질의가 lexical 보정을 과하게 트리거하지 않도록 흔한 일반어를 차단한다.
 */
const IMPLICIT_KEYWORD_STOPWORDS = new Set([
  "about", "health", "issue", "service", "status", "update", "check", "problem",
  "with", "from", "that", "this", "what", "when", "where", "why", "how", "the",
  "and", "for", "are", "was", "were", "has", "have", "had", "can", "will",
  "would", "should", "could", "into", "over", "more", "most", "some", "any", "all",
  "관련", "문제", "상태", "확인", "서비스", "업데이트", "회상", "기능", "버전",
  "최근", "작업", "내용", "정보", "그것", "이것", "저것", "해줘", "알려", "무엇",
  "어떻게", "그리고", "하지만"
]);

function uniqueStrings(values) {
  return [...new Set(values.filter(Boolean))];
}

/**
 * text-only 짧은 질의에서 L1/L2 및 lexical 보정이 활용할 보조 키워드를 추출한다.
 * keywords 또는 topic이 명시된 경우 명시 신호를 우선하여 빈 배열을 반환한다.
 *
 * @param {Object} query
 * @returns {string[]}
 */
export function deriveImplicitKeywords(query = {}) {
  if (!query.text || query.topic || query.keywords?.length) return [];

  const tokens = String(query.text)
    .match(/[A-Za-z0-9가-힣][A-Za-z0-9가-힣._-]{2,}/g) ?? [];

  return uniqueStrings(tokens.map(t => t.toLowerCase()))
    .filter(t => !IMPLICIT_KEYWORD_STOPWORDS.has(t))
    .slice(0, 5);
}

/**
 * workspace 스코프 랭킹 감쇠 배율을 계산한다.
 *
 * 검색 scope에 workspace가 지정된 경우, fragment.workspace가 scope와
 * 불일치하거나 NULL(전역)이면 penalty 배율을 반환한다. 반환 자체는
 * 유지하되(SearchScope 필터 의미론은 그대로) 랭킹 점수만 하향한다.
 * recall 최종 정렬(MemoryRecaller)과 context 주입 정렬(ContextBuilder)이
 * 이 단일 구현을 공유하여 이중 감쇠를 피한다.
 *
 * @param {Object|null} fragment
 * @param {string|null} workspace - 검색 scope workspace (미지정이면 감쇠 없음)
 * @returns {number} 1(감쇠 없음) 또는 penalty 배율
 */
export function computeWorkspaceDecayFactor(fragment, workspace) {
  if (!MEMORY_CONFIG.workspaceDecay?.enabled) return 1;
  if (workspace == null) return 1;
  if (fragment?.workspace === workspace) return 1;
  return MEMORY_CONFIG.workspaceDecay.penalty ?? 0.7;
}

/**
 * 파편이 질의의 topic/keyword와 직접(lexical) 일치하는 정도를 점수화한다.
 * 의미 유사도와 별개로 "사용자가 찾은 주제에 직접 맞는가"를 측정한다.
 *
 *   topic 완전 일치           : +4
 *   keyword가 topic substring : +2
 *   keyword가 keywords 필드   : +1.5
 *   keyword가 content 포함    : +1
 *   다중 keyword 결합 일치     : +2
 *
 * @param {Object} fragment
 * @param {Object} query - keywords 또는 _implicitKeywords, topic 사용
 * @returns {number} 0 이상
 */
export function lexicalMatchScore(fragment = {}, query = {}) {
  let score = 0;

  if (query.topic && fragment.topic === query.topic) {
    score += 4;
  }

  const keywords = query.keywords?.length ? query.keywords : query._implicitKeywords;
  if (keywords?.length) {
    const topicHaystack   = String(fragment.topic ?? "").toLowerCase();
    const keywordHaystack = (fragment.keywords ?? []).map(k => String(k).toLowerCase());
    const contentHaystack = String(fragment.content ?? "").toLowerCase();
    const normalized      = uniqueStrings(keywords.map(k => String(k).toLowerCase()));

    for (const keyword of normalized) {
      if (topicHaystack.includes(keyword)) {
        score += 2;
      } else if (keywordHaystack.some(k => k.includes(keyword))) {
        score += 1.5;
      } else if (contentHaystack.includes(keyword)) {
        score += 1;
      }
    }

    if (normalized.length > 1 && topicHaystack.includes(normalized.join("-"))) {
      score += 2;
    }
  }

  return score;
}

/**
 * H2 Sparse Fieldsets: 허용된 응답 필드 화이트리스트.
 * query.fields 배열이 제공되면 이 중 요청된 키만 포함하여 반환한다.
 * 알 수 없는 키는 무시(silently ignore). 미지정 시 전체 필드 반환(기존 동작).
 * @deprecated v2.12.0부터 ALLOWED_FIELDS 외 키 요청 시 경고 로그 예정
 */
const ALLOWED_FIELDS = new Set([
  "id", "content", "type", "topic", "keywords", "importance", "created_at",
  "access_count", "confidence", "linked", "explanations", "workspace",
  "context_summary", "case_id", "valid_to", "affect", "ema_activation",
  "key_id", "key_name", "mention_time", "event_time", "event_time_end", "event_time_precision"
]);

/**
 * 파편 객체에서 지정된 필드만 추출하여 반환한다.
 *
 * @param {Object}   fragment - 원본 파편 객체
 * @param {string[]} fields   - 포함할 필드 목록
 * @returns {Object} 필드가 제한된 파편 객체
 */
function pickFields(fragment, fields) {
  const result = {};
  for (const key of fields) {
    if (ALLOWED_FIELDS.has(key) && key in fragment) {
      result[key] = fragment[key];
    }
  }
  return result;
}

/** 예산 선택을 거치지 않은 검색의 통계 */
const NO_BUDGET_STATS = Object.freeze({ candidateCount: null, budgetKept: null, page: null });

export class FragmentSearch {
  constructor() {
    this.store          = new FragmentStore();
    this.index          = getFragmentIndex();
    this.embeddingCache = new EmbeddingCache({ redis: redisClient });
    this.pendingQueryEmbeddings = new Map();
    /** morpheme 임베딩 보조 검색에 사용. lazy 싱글톤. */
    this._morphemeIndex = new MorphemeIndex();
  }

  /**
     * 통합 검색 - 3단 폴백
     *
     * @param {Object} query
     *   - keywords    {string[]}    키워드 목록
     *   - topic       {string}      토픽
     *   - type        {string}      파편 유형
     *   - text        {string}      자연어 쿼리 (시맨틱 검색용)
     *   - tokenBudget {number}      최대 토큰 (기본 1000)
     *   - keyId       {string|null} API 키 ID (null: 마스터, string: 격리 조회)
     *   - timeRange   {Object}      시간 범위 필터 { from?: string, to?: string } (ISO 8601)
     * @returns {Object} { fragments, totalTokens, searchPath }
     */
  async search(query) {
    const state  = await this._collectCandidates(query);
    state.unique = await this._rerankTop(state.sq, state.unique, state.searchPath);

    /** 토큰 예산 절삭 */
    const trimmed = this._trimToTokenBudget(this._orderForCut(state.unique), state.sq.tokenBudget);
    return this._finalizeSearch(query, state, trimmed);
  }

  /**
   * recall 예산 선택용 후보. 토큰 예산으로 자르지 않는다. 후보와 기준 집합(baselineIds)은
   * BudgetSelector.partitionCandidates를 따르고, 예산이 묶이면 앞 SELECTION_POOL_MAX건에 저장된 토큰 수
   * (_storedTokens, 선택 전용, 응답에서 제거)를 붙여 추정에 쓴다. 내부 신호(_kwExact 등)를 유지한다.
   * finalize(selected, budgetStats)는 고른 검색 후보에 search()와 같은 마무리(접근 기록, 캐시, 설명,
   * CBR 필터, 검색 이벤트, 키 이름, 필드 선택)를 적용하고 search()와 같은 모양의 결과를 돌려준다.
   *
   * @param {Object} query search()와 같은 질의
   * exactCounts는 이 요청에서 정확히 센 토큰 수(요청 안에서만 쓰는 Map)이며 예산 선택에 그대로 넘긴다.
   *
   * @returns {Promise<{candidates: Object[], baselineIds: Set<string>, exactCounts: Map<Object, number>, tokenBudget: number,
   *   finalize: (selected: Object[], budgetStats: {candidateCount: number, budgetKept: number, page?: Object[]}) => Promise<Object>}>}
   */
  async searchCandidates(query) {
    const state   = await this._collectCandidates(query);
    const { sq }  = state;
    const ordered = state.unique;
    const loader  = this.store.getStoredTokenCounts
      ? ids => this.store.getStoredTokenCounts(ids, sq.keyId, sq.agentId)
      : null;

    const exactCounts = new Map();
    if (exceedsBudget(ordered.filter(f => sq.includeSuperseded || !f.valid_to), sq.tokenBudget, exactCounts)) {
      await attachStoredTokens(ordered.slice(0, SELECTION_POOL_MAX), loader)
        .catch(err => logWarn(`[FragmentSearch] 저장 토큰 수 조회 실패, 본문 길이로 추정한다: ${err.message}`));
    }

    return {
      ...partitionCandidates(ordered, { budget: sq.tokenBudget, includeSuperseded: sq.includeSuperseded, exactCounts }),
      exactCounts,
      tokenBudget: sq.tokenBudget,
      finalize   : (selected, budgetStats) => this._finalizeSearch(query, state, selected, budgetStats),
      rankBand   : rankBandOf(sq),
      rerankTop  : ranked => this._rerankTop(sq, ranked, state.searchPath),
      attachRankSimilarity: fragments => attachRankSimilarity(this.embeddingCache, sq, fragments)
    };
  }

  /**
   * 검색 계층 실행, 최종 정합 필터, 중복 제거까지의 공통 단계.
   *
   * @param {Object} query
   * @returns {Promise<Object>} { t0, metricsP, sq, unique, searchPath, l1IsFallback, layerLatency }
   */
  async _collectCandidates(query) {
    const [t0, metricsP] = [Date.now(), getSearchMetrics()];
    const sq       = this._buildSearchQuery(query);

    const { combined, searchPath, l1IsFallback, layerLatency } = await this._executeSearch(sq, metricsP);

    /** 모든 후보 경로의 최종 공통 정합 필터. SQL/Redis 사전 필터는 성능용이며,
     *  hydration·graph·보조 검색이 필터를 우회하지 못하도록 반환 후보를 다시 검증한다. */
    const finalScope     = SearchScope.fromQuery(sq);
    const scopedCombined = finalScope.isNoop()
      ? combined
      : combined.filter(fragment => finalScope.applyTo(fragment));

    await attachRankSimilarity(this.embeddingCache, sq, scopedCombined);   // 순위용 구간과 코사인
    /** 중복 제거 */
    const unique = this._deduplicate(scopedCombined, sq.fragmentCount, sq.anchorTime, sq._profile, sq.requesterKeyId ?? null, rankBandOf(sq));
    return { t0, metricsP, sq, unique, searchPath, l1IsFallback, layerLatency };
  }

  /**
   * L4: 순위 상위 RERANKER_WINDOW건을 cross-encoder로 재정렬하고 나머지는 원래 순서로 그 뒤에 둔다. 창은 응답에 쓰는
   * 순위에서 고른다. 채널 병합 점수만으로 고르면 한 채널에서만 1위인 정답이 창 밖으로 밀린다.
   *
   * @param {Object}   sq
   * @param {Object[]} ranked     점수 순으로 정렬한 후보
   * @param {string[]} searchPath in-place 수정
   * @returns {Promise<Object[]>} 리랭커가 없거나 실패하면 받은 순서 그대로
   */
  async _rerankTop(sq, ranked, searchPath) {
    if (!isRerankerAvailable() || !sq.text || ranked.length === 0) return ranked;
    const rerankerInput = ranked.slice(0, rerankerWindow());
    /** topic/keywords 정확 매칭 신호를 prefix로 결합하여 cross-encoder에 전달 */
    const rerankQuery = [
      sq.topic                          ? `topic: ${sq.topic}`                 : null,
      sq.keywords && sq.keywords.length ? `keywords: ${sq.keywords.join(",")}` : null,
      sq.text                           ? `text: ${sq.text}`                   : null
    ].filter(Boolean).join(" ");
    const reranked = await rerank(rerankQuery, rerankerInput, rerankerInput.length, sq.anchorTime).catch((err) => {
      logWarn("[FragmentSearch] rerank failed, keeping original order", { error: err?.message });
      return null;
    });
    if (reranked?.[0]?.rerankerScore === undefined) return ranked;
    searchPath.push(`Rerank:${reranked.length}`);
    return mergeReranked(ranked, reranked, { topK: rerankerTopK(), minScore: rerankerMinScore() }, searchPath);
  }

  /** MMR 다양성 선택 (리랭커 활성 시에만) */
  _orderForCut(unique) {
    return unique[0]?.rerankerScore !== undefined
      ? this._applyMMR(unique, 0.7)
      : unique;
  }

  /**
   * 고른 검색 결과의 마무리: 내부 필드 제거, superseded 제외, 접근 기록과 캐시, 설명, CBR 필터,
   * 검색 이벤트, 키 이름, 필드 선택.
   *
   * @param {Object}   query
   * @param {Object}   state       _collectCandidates 결과
   * @param {Object[]} trimmed     고른 검색 결과
   * @param {{candidateCount: number, budgetKept: number, page?: Object[]}|null} [budgetStats] recall 예산 선택 통계와
   *   응답에 실을 파편 전체(연결 파편 포함, 순위 순서)
   * @returns {Promise<Object>} { fragments, totalTokens, searchPath, count, _searchEventId }
   */
  async _finalizeSearch(query, state, trimmed, budgetStats = null) {
    const { sq, searchPath, l1IsFallback, layerLatency, t0: _t0, metricsP: _metricsP } = state;
    const totalTokens = this._estimateTokens(trimmed);

    /** I-1: _rrfScore 내부 필드를 MCP 응답에서 제거. _kwExact·_kwSupplement는 절단 전 랭킹·슬롯 전용 내부 신호. */
    const lexicalOnly = lexicalOnlyMeta(trimmed);
    const cacheable = trimmed.map(({ _rrfScore, _rankEvidence, _kwExact, _kwSupplement, _l1Hydrated, _storedTokens, _lexicalScore, _lexicalOnly, _rankSimilarity, _morphemeMatch, _segmentMatch, _segmentSimilarity, _wholeSimilarity, ...rest }) => rest);
    let clean = cacheable.map(({ content_hash: _contentHash, ...rest }) => rest);

    /** valid_to 필터: L1/HotCache/getByIds 경로를 포함한 모든 결과에 적용 */
    if (!sq.includeSuperseded) {
      clean = clean.filter(f => !f.valid_to);
    }

    /** 부수 효과 범위. all: 접근 기록·캐시·검색 이벤트, access: 검색 이벤트만 뺌(주입 조회),
     *  none: 아무것도 남기지 않음(remember의 충돌 탐지·자동 링크 같은 내부 조회). */
    const sideEffects = searchSideEffects(query);

    /** 접근 횟수 증가 + Hot Cache 갱신 (비동기, none이면 하지 않는다) */
    applyAccessEffects({ store: this.store, cache: (rows, keyId) => this._cacheFragments(rows, keyId) },
      sq, clean, cacheable, l1IsFallback, sideEffects, query._accessCollector);

    // 지표 기록 실패가 요청 처리를 막지 않는다
    _metricsP.then(m => m.record("total", Date.now() - _t0)).catch(ignoreError("search.latency_metric"));

    /**
     * Shadow hook: symbolic observe-only 경로.
     * 기본 플래그가 false이므로 영향이 없다.
     * 현재는 latency 관측만 fire-and-forget.
     */
    if (SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.shadow) {
      symbolicMetrics.observeLatency("shadow_recall", Date.now() - _t0);
    }

    /**
     * Explainability: 각 fragment 에 explanations[] 필드 주입.
     * SYMBOLIC_CONFIG.explain=false 이면 no-op. rules/v1/explain.js 의 reason code 빌더 사용.
     */
    if (SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.explain) {
      const _tExp = Date.now();
      clean = explanationBuilder.annotate(clean, {
        searchPath,
        layerLatency,
        query       : sq,
        caseContext : sq.caseId,
        channelsById: rankChannelsById(trimmed)   // 내부 필드를 지우기 전 후보(trimmed)의 파편별 출처 계층
      });
      symbolicMetrics.observeLatency("explain", Date.now() - _tExp);
    }

    /**
     * CBR Constraint Filtering: case_mode 경로(sq.caseId 존재) 에서만 적용.
     * SearchParamAdaptor 학습 신호 보호를 위해 pre-filter count 는 별도 보존하여
     * recordOutcome 에 전달한다. 차단 건수는 symbolicMetrics.recordGateBlock 에서 집계.
     */
    const rawResultCount = clean.length;
    if (SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.cbrFilter && sq.caseId) {
      const _tCbr = Date.now();
      clean = await cbrEligibility.filter(clean, sq);
      symbolicMetrics.observeLatency("cbr_filter", Date.now() - _tCbr);
    }

    /** 검색 결과 직후의 부작용(검색 이벤트 영속화, adaptor 학습)을 SearchSideEffects 모듈로 위임한다.
     *  searchEventId는 tool_feedback FK 연결을 위해 동기 await로 반환된다. 검색 이벤트는 sideEffects가 all일 때만 남긴다. */
    const searchEventId = sideEffects !== "all" ? null : await commitSearchSideEffects(query, sq, clean, {
      searchPath,
      sessionId      : query.sessionId || null,
      latencyMs      : Date.now() - _t0,
      l1IsFallback   : l1IsFallback,
      layerLatency,
      rawResultCount,
      ...NO_BUDGET_STATS, ...budgetStats
    });

    /** includeKeyName: 파편 생성 키의 key_id/key_name을 덧붙인다 (opt-in) */
    if (query.includeKeyName === true && clean.length > 0) {
      clean = await enrichWithKeyNames(clean);
    }

    /** H2 Sparse Fieldsets: query.fields 배열이 있으면 허용된 키만 pick */
    if (Array.isArray(query.fields) && query.fields.length > 0) {
      clean = clean.map(f => pickFields(f, query.fields));
    }

    return {
      fragments      : clean,
      totalTokens,
      searchPath     : searchPath.join(" → "),
      count          : clean.length,
      _searchEventId : searchEventId,
      ...lexicalOnly
    };
  }

  /**
   * 검색 파라미터를 정규화된 쿼리 객체로 변환
   *
   * @param {Object} query - 원본 검색 쿼리
   * @returns {Object} 정규화된 쿼리 (tokenBudget, agentId, keyId, anchorTime, timeRange 등)
   */
  _buildSearchQuery(query) {
    const sq = {
      ...query,
      tokenBudget       : query.tokenBudget || 1000,
      agentId           : query.agentId || "default",
      keyId             : query.keyId ?? null,
      workspace         : query.workspace ?? null,
      allWorkspaces     : query.allWorkspaces === true,
      anchorTime        : query.anchorTime || Date.now(),
      timeRange         : parseTimeRange(query.timeRange),
      fragmentCount     : query.fragmentCount || 0,
      includeSuperseded : query.includeSuperseded || false,
      isAnchor          : normalizeIsAnchor(query.isAnchor),
      /** topic 앞뒤 공백 정규화 — 공백만이면 필터 미지정으로 강등(대소문자는 보존). */
      topic             : typeof query.topic === "string"
        ? (query.topic.trim() || undefined)
        : query.topic,
      caseId            : query.caseId || undefined,
      resolutionStatus  : query.resolutionStatus || undefined,
      phase             : query.phase || undefined,
      affect            : query.affect || undefined,
      ...(query._isMaster === true ? { _isMaster: true } : {}),
      includePeerAgents: query.includePeerAgents === true
    };

    /** 질의 의도 프로파일 해석. applied=false이면 이하 모든 적용부가 항등으로 동작한다. */
    sq._profile = resolveQueryProfile(query);
    sq._rankVec = { value: null };   // L3가 만든 질의 벡터. 펼친 사본({...sq})도 같은 객체를 가리켜 순위용 코사인이 재사용한다

    // SearchParamAdaptor: 학습된 minSimilarity 주입 (비동기 -> Promise로 저장, _searchL3에서 await)
    // 학습된 임계값을 읽지 못하면 기본 임계값을 쓴다
    sq._adaptedSimPromise = getSearchParamAdaptor()
      .getMinSimilarity(sq.keyId, classifyQueryType(query), new Date().getHours())
      .catch(ignoreError("search.adapted_threshold", null));

    return sq;
  }

  /**
   * L1/L2/L3 검색 실행 + RRF 병합
   *
   * @param {Object}  sq        - _buildSearchQuery()가 반환한 정규화된 쿼리
   * @param {Promise} _metricsP - getSearchMetrics() Promise (레이턴시 기록용)
   * @returns {Promise<{ combined: Object[], searchPath: string[], l1IsFallback: boolean, layerLatency: Object }>}
   */
  async _executeSearch(sq, _metricsP) {
    const { agentId, keyId, timeRange } = sq;
    const searchPath  = [];
    const layerLatency = { l1Ms: null, l2Ms: null, l3Ms: null, temporalMs: null, graphUsed: false };

    /** SearchScope: 레이어별 fragment 정합 필터 계약 */
    const scope = SearchScope.fromQuery(sq);

    /** L1: Redis 역인덱스 (현재 agentId 미지원, 향후 확장 고려) */
    const _t1L1                              = Date.now();
    const { ids: l1Ids, isFallback: l1IsFallback } = await this._searchL1(sq, keyId);
    layerLatency.l1Ms = Date.now() - _t1L1;
    // 지표 기록 실패가 요청 처리를 막지 않는다
    _metricsP.then(m => m.record("L1", layerLatency.l1Ms)).catch(ignoreError("search.latency_metric"));
    let   cached = [];

    if (l1Ids.length > 0) {
      searchPath.push(`L1:${l1Ids.length}`);
      cached = await this._tryHotCache(l1Ids, keyId, scope, sq);
      if (cached.length > 0) {
        searchPath.push(`HotCache:${cached.length}`);
      }
    }

    /** HotCache hit ID 집합 — L2 DB 중복 조회 방지
     *  l1IsFallback 시 l1Ids는 getRecent() 결과이므로 L2 추가 조회 대상에서 제외 */
    const cacheHitIds = new Set(cached.map(f => f.id));
    const l1MissIds   = l1IsFallback
      ? []
      : l1Ids.filter(id => !cacheHitIds.has(id));

    let combined;

    /** Temporal + L2 + L3 병렬 실행 후 RRF 병합 */
    if (sq.text && EMBEDDING_ENABLED) {
      combined = await this._buildTextRRF(sq, l1Ids, l1MissIds, l1IsFallback, cached, agentId, keyId, timeRange, searchPath, layerLatency);
      // 지표 기록 실패가 요청 처리를 막지 않는다
      _metricsP.then(m => Promise.all([
        m.record("L2", layerLatency.l2Ms),
        m.record("L3", layerLatency.l3Ms)
      ])).catch(ignoreError("search.latency_metric"));
    } else {
      combined = await this._buildFallbackCombined(sq, l1MissIds, cached, agentId, keyId, timeRange, searchPath, layerLatency);
      // 지표 기록 실패가 요청 처리를 막지 않는다
      _metricsP.then(m => m.record("L2", layerLatency.l2Ms)).catch(ignoreError("search.latency_metric"));
    }

    return { combined, searchPath, l1IsFallback, layerLatency };
  }

  /**
   * text 쿼리 갈래: L2+L3 병렬 실행, Temporal 조건부, Graph 1-hop, RRF 병합, L4 Reranker
   *
   * @param {Object}   sq            - 정규화된 검색 쿼리
   * @param {string[]} l1Ids         - L1 결과 ID 목록 (RRF l1 레이어 입력용)
   * @param {string[]} l1MissIds     - HotCache 미스 ID 목록 (L2 조회 대상)
   * @param {boolean}  l1IsFallback  - L1이 getRecent fallback 여부
   * @param {Object[]} cached        - HotCache 파편 목록
   * @param {string}   agentId
   * @param {string}   keyId
   * @param {Object}   timeRange
   * @param {string[]} searchPath    - in-place 수정
   * @param {Object}   layerLatency  - in-place 수정
   * @returns {Promise<Object[]>}
   */
  async _buildTextRRF(sq, l1Ids, l1MissIds, l1IsFallback, cached, agentId, keyId, timeRange, searchPath, layerLatency) {
    const scope       = SearchScope.fromQuery(sq);
    const lexicalTask = searchLexicalCandidates(this.store, sq);

    const searchTasks = [
      (async () => {
        const start   = Date.now();
        const results = await this._searchL2(sq, l1MissIds, agentId, keyId, timeRange);
        layerLatency.l2Ms = Date.now() - start;
        return results;
      })(),
      (async () => {
        const start   = Date.now();
        const results = await this._searchL3(sq, agentId, keyId, timeRange, scope);
        layerLatency.l3Ms = Date.now() - start;
        return results;
      })(),
    ];
    if (timeRange) {
      searchTasks.push((async () => {
        const start   = Date.now();
        const results = await this._searchTemporal(sq);
        layerLatency.temporalMs = Date.now() - start;
        return results;
      })());
    }
    const [[l2Results, l3Results, temporalResults = []], lexicalResults] = await Promise.all([Promise.all(searchTasks), lexicalTask]);
    if (temporalResults.length > 0) {
      searchPath.push(`Temporal:${temporalResults.length}`);
    }
    searchPath.push(`L2:${l2Results.length}`);

    /** L2.5 Graph: L2와 L3 상위 파편(번갈아 고른 seedCount개)의 1-hop 이웃 수집 */
    const graphSeedIds = interleaveSeedIds([l2Results, l3Results], MEMORY_CONFIG.graph?.seedCount || 10);
    // 그래프 이웃 조회 실패 시 L2·L3 결과만 쓴다
    const rawGraphResults = await fetchGraphNeighbors(
      graphSeedIds,
      10,
      agentId,
      keyId,
      { ...layerScope(sq), ...(sq.includeSuperseded === true ? { includeSuperseded: true } : {}),
        filters: searchFieldFilters(sq), timeRange: sq.timeRange ?? null }
    ).catch(ignoreError("search.optional_layer", () => []));
    /** Graph 결과를 scope로 다시 정합 필터링하여 SQL 필터를 방어적으로 보강한다. */
    const graphResults = scope.isNoop() ? rawGraphResults : rawGraphResults.filter(f => scope.applyTo(f));
    if (graphResults.length > 0) {
      searchPath.push(`L2.5Graph:${graphResults.length}`);
      layerLatency.graphUsed = true;
    }

    searchPath.push(`L3:${l3Results.length}`);
    if (l3Results.some(f => f._segmentMatch)) searchPath.push("Seg");
    searchPath.push("RRF");

    // HotCache 파편을 DB 결과와 같은 hydration tail로 정규화해 cold/warm 순서를 일치시킨다.
    const hydratedL2 = mergeHydratedCandidates(l2Results, cached);
    // HotCache 파편을 l2Results에 병합하여 RRF 입력으로 포함
    // C-1: content 없는 L1 전용 파편 제거 / C-2: l1WeightFactor 설정값 전달
    // L1 결과가 fallback(getRecent)인 경우 가중치를 0.5로 강등하여 무관 파편의 RRF 점령 방지
    const rrfLayers = [
      { name: "l1",    results: l1Ids,                    weightFactor: l1IsFallback ? 0.5 : MEMORY_CONFIG.rrfSearch.l1WeightFactor, unranked: !l1IsFallback },
      { name: "l2",    results: hydratedL2,                weightFactor: sq._profile?.l2WeightFactor ?? 1.0 },
      { name: "graph", results: graphResults,              weightFactor: MEMORY_CONFIG.rrfSearch.graphWeightFactor },
      { name: "l3",    results: l3Results,                 weightFactor: sq._profile?.l3WeightFactor ?? 1.0 },
      lexicalLayer(lexicalResults, sq._profile, searchPath),
    ];
    if (temporalResults.length > 0) {
      rrfLayers.push({ name: "temporal", results: temporalResults, weightFactor: timeRange ? 2.0 : 1.0 });
    }
    const merged = markLexicalOnly(
      mergeRRF(rrfLayers, MEMORY_CONFIG.rrfSearch.k),
      lexicalResults,
      rrfLayers.filter(layer => layer.name !== "lexical").map(layer => layer.results)
    );
    const combined = applyImportanceCutoff(
      merged.filter(f => f.content !== undefined),
      MEMORY_CONFIG.rrfSearch.candidateMinImportance,
      sq.minImportance
    );

    return combined;
  }

  /**
   * non-text 갈래: L2만 실행, Temporal 조건부, 단순 배열 합치기
   *
   * @param {Object}   sq            - 정규화된 검색 쿼리
   * @param {string[]} l1MissIds     - L1 미스 ID 목록 (HotCache 제외)
   * @param {Object[]} cached        - HotCache 파편 목록
   * @param {string}   agentId
   * @param {string}   keyId
   * @param {Object}   timeRange
   * @param {string[]} searchPath    - in-place 수정
   * @param {Object}   layerLatency  - in-place 수정
   * @returns {Promise<Object[]>}
   */
  async _buildFallbackCombined(sq, l1MissIds, cached, agentId, keyId, timeRange, searchPath, layerLatency) {
    /** text 없는 경우: L2 폴백에 keywords 합성 L3 시맨틱 보조를 병렬 결합.
     *  L1/L2는 저장 keywords 배열만 매칭하므로 content 기반 회수는 이 보조 경로와 어휘 채널이 담당한다. */
    const lexicalTask   = searchLexicalCandidates(this.store, sq);
    const fallbackTasks = [
      (async () => {
        const start   = Date.now();
        const results = await this._searchL2(sq, l1MissIds, agentId, keyId, timeRange);
        layerLatency.l2Ms = Date.now() - start;
        return results;
      })(),
    ];
    if (timeRange) {
      fallbackTasks.push((async () => {
        const start   = Date.now();
        const results = await this._searchTemporal(sq);
        layerLatency.temporalMs = Date.now() - start;
        return results;
      })());
    }

    const kwFallbackOn = (MEMORY_CONFIG.semanticSearch?.keywordFallback ?? true) &&
                          EMBEDDING_ENABLED &&
                          Array.isArray(sq.keywords) && sq.keywords.length > 0;
    /** 결정적 캐시 키: 소문자·중복 제거·정렬. contextText는 임베딩 입력에서 제외해
     *  호출마다 달라지는 텍스트로 인한 캐시 미스를 없앤다(회수 유지는 실측 확인됨). */
    const synthText = kwFallbackOn ? keywordSynthText(sq.keywords) : null;

    /** 기존 L3 실행 클로저 — Promise.race의 승자/패자 어느 쪽이든 동일 참조로 재사용한다. */
    const runL3 = async () => {
      const start   = Date.now();
      const scope   = SearchScope.fromQuery(sq);
      const results = await this._searchL3(
        { ...sq, text: synthText, _skipMorpheme: true }, agentId, keyId, timeRange, scope
      );
      layerLatency.l3Ms = Date.now() - start;
      return results;
    };

    let l3TimedOut  = false;
    const timeoutMs = MEMORY_CONFIG.semanticSearch?.keywordFallbackTimeoutMs ?? 1500;
    const l3Task    = kwFallbackOn
      ? Promise.race([
          runL3(),
          new Promise(resolve => setTimeout(() => {
            l3TimedOut = true;
            resolve([]);
          }, timeoutMs).unref?.())
        ])
      : Promise.resolve([]);

    const [[l2Results, temporalResults = []], l3Results, lexicalResults] = await Promise.all([
      Promise.all(fallbackTasks),
      l3Task,
      lexicalTask
    ]);
    searchPath.push(`L2:${l2Results.length}`);

    /** keywords-only 정확 일치 태그: L2/HotCache 결과에 부여한다.
     *  L3 supplement는 정의상 semantic 보조이므로 태그 대상에서 제외한다. */
    const queryKw = (sq.keywords ?? []).map(k => String(k).toLowerCase());
    const tagExact = (rows) => {
      for (const f of rows) {
        const fragKw = (f.keywords ?? []).map(k => String(k).toLowerCase());
        f._kwExact   = queryKw.length > 0 && queryKw.every(k => fragKw.includes(k));
      }
      return rows;
    };

    const combined = tagChannel(tagExact(mergeHydratedCandidates(l2Results, cached)), "l2");
    if (temporalResults.length > 0) {
      searchPath.push(`Temporal:${temporalResults.length}`);
      combined.push(...tagChannel(temporalResults, "temporal"));
    }
    if (l3Results.length > 0) {
      const seen = new Set(combined.map(f => f.id));
      const supplement = l3Results.filter(f => !seen.has(f.id));
      if (supplement.length > 0) {
        for (const f of supplement) f._kwSupplement = true;
        tagChannel(supplement, "l3");
        searchPath.push(`L3kw:${supplement.length}`);
        combined.push(...supplement);
      }
    } else if (l3TimedOut) {
      searchPath.push("L3kw:timeout");
    }

    appendLexicalCandidates(combined, lexicalResults, searchPath);
    tagChannel(combined.filter(f => f._lexicalOnly && !rankChannels(f)), "lexical");
    return combined;
  }

  /**
   * Temporal: 시간 범위 기반 검색 (임베딩 불필요)
   *
   * timeRange가 존재할 때만 호출된다.
   * created_at 인덱스를 활용하여 날짜 범위 후보를 추출한다.
   *
   * @param {Object} sq - 정규화된 검색 쿼리
   * @returns {Promise<Object[]>}
   */
  async _searchTemporal(sq) {
    if (!sq.timeRange) return [];

    return this.store.searchByTimeRange(
      sq.timeRange.from, sq.timeRange.to,
      {
        timeBasis: sq.timeRange.basis,
        agentId: sq.agentId, keyId: sq.keyId, viewerKeyId: sq.viewerKeyId, workspace: sq.workspace,
        allWorkspaces: sq.allWorkspaces, limit: 30,
        includeSuperseded: sq.includeSuperseded === true,
        ...(sq.includePeerAgents === true ? { includePeerAgents: true, _isMaster: sq._isMaster === true } : {}),
        ...(sq.caseId           ? { caseId: sq.caseId } : {}),
        ...(sq.resolutionStatus ? { resolutionStatus: sq.resolutionStatus } : {}),
        ...(sq.phase            ? { phase: sq.phase } : {}),
        ...(sq.affect           ? { affect: sq.affect } : {}),
        ...(typeof sq.minImportance === "number" ? { minImportance: sq.minImportance } : {}),
        ...(sq.isAnchor !== undefined ? { isAnchor: sq.isAnchor } : {}),
        /** type/topic 미전달 시 시간창 안의 모든 파편이 RRF에 2.0 가중으로 유입된다. */
        ...(sq.type             ? { type: sq.type } : {}),
        ...(sq.topic            ? { topic: sq.topic } : {})
      }
    );
  }

  /**
     * L1: Redis 역인덱스 검색
     *
     * 복합 필터 적용 시 INTERSECTION(교집합)으로 동작한다.
     * 단일 필터는 해당 조건의 결과를 그대로 반환한다.
     * 필터가 하나도 없으면 최근 접근 파편을 fallback으로 반환한다.
     */
  async _searchL1(query, keyId = null) {
    const sets = [];

    if (query.keywords && query.keywords.length > 0) {
      const kwIds = await this.index.searchByKeywords(query.keywords, 3, keyId);
      if (kwIds.length > 0) sets.push(new Set(kwIds));
    }

    /** topic/type은 정확일치 하드 필터 계약이다. 지정된 필터의 인덱스 결과가 0건이면
     *  교집합은 공집합이므로 다른 집합으로 후보를 만들지 않고 즉시 빈 결과를 반환한다.
     *  0건 집합을 누락시키면 keyword 집합 단독이 교집합 행세를 하며 필터가 소실된다. */
    if (query.topic) {
      const topicIds = await this.index.searchByTopic(query.topic, keyId);
      if (topicIds.length === 0) {
        return { ids: [], isFallback: false };
      }
      sets.push(new Set(topicIds));
    }

    if (query.type) {
      const typeIds = await this.index.searchByType(query.type, keyId);
      if (typeIds.length === 0) {
        return { ids: [], isFallback: false };
      }
      sets.push(new Set(typeIds));
    }

    if (sets.length === 0) {
      /** isAnchor 단독 조회는 recent ID를 캐시 후보로 쓰되 일반 fallback으로
       *  표시하지 않는다. 캐시 miss ID는 L2 hydration으로 이어지고, L2는 별도의
       *  DB 필터 조회도 수행하므로 cold/warm 여부가 결과 의미를 바꾸지 않는다. */
      if (
        query.isAnchor !== undefined &&
        !(query.keywords?.length > 0) &&
        !query.topic &&
        !query.type &&
        !query.text
      ) {
        const ids = await this.index.getRecent(30, keyId);
        return { ids, isFallback: false };
      }

      /** 명시 조건(keywords/topic/type/text/isAnchor)이 하나라도 있는 쿼리는 L1이 후보를
       *  지어내지 않는다. L2/L3가 SQL 필터로 담당한다. getRecent 폴백은 조건이
       *  전무한 최근 기억 조회 전용이다.
       *  isFallback: false — 조건부 miss가 폴백 메트릭을 오염시키지 않게 한다. */
      const hasExplicitPredicate = (query.keywords?.length > 0) || query.text || query.isAnchor !== undefined;
      if (hasExplicitPredicate) {
        return { ids: [], isFallback: false };
      }
      const ids = await this.index.getRecent(20, keyId);
      return { ids, isFallback: true };
    }

    if (sets.length === 1) {
      return { ids: [...sets[0]], isFallback: false };
    }

    return {
      ids       : [...sets[0]].filter(id => sets.slice(1).every(s => s.has(id))),
      isFallback: false
    };
  }

  /**
   * Hot Cache에서 파편 조회 시도
   *
   * scope가 지정된 경우 캐시 hit fragment를 scope.applyTo로 정합 필터링한다.
   * L1은 ID만 반환하므로 fragment 객체 단위 필터링은 여기서 수행한다.
   *
   * @param {string[]}        ids
   * @param {string|null}     keyId
   * @param {SearchScope|null} scope
   */
  async _tryHotCache(ids, keyId = null, scope = null, query = {}) {
    const fetched = await this.index.getCachedFragments(ids.slice(0, 30), keyId);
    return validateHotCacheFragments({ fetched, store: this.store, keyId, query, scope });
  }

  /**
     * L2: PostgreSQL 메타데이터 검색
     *
     * @param {Object}      query
     * @param {string[]}    excludeIds
     * @param {string}      agentId
     * @param {string|null} keyId - API 키 격리 필터
     */
  async _searchL2(query, excludeIds = [], agentId = "default", keyId = null, timeRange = null) {
    const options = {
      type              : query.type || undefined,
      topic             : query.topic || undefined,
      minImportance     : query.minImportance || 0.1,
      limit             : 30,
      agentId           : agentId,
      keyId             : keyId,
      viewerKeyId       : query.viewerKeyId,
      workspace         : query.workspace ?? null,
      allWorkspaces     : query.allWorkspaces === true,
      includeSuperseded : query.includeSuperseded || false,
      ...(query.isAnchor !== undefined ? { isAnchor: query.isAnchor } : {}),
      ...(timeRange ? { timeRange } : {}),
      ...(query.caseId           ? { caseId: query.caseId } : {}),
      ...(query.resolutionStatus ? { resolutionStatus: query.resolutionStatus } : {}),
      ...(query.phase            ? { phase: query.phase } : {}),
      ...(query.affect           ? { affect: query.affect } : {}),
      ...(query.includePeerAgents === true ? { includePeerAgents: true, _isMaster: query._isMaster === true } : {})
    };

    let results = [];

    if (query.keywords && query.keywords.length > 0) {
      results = await this.store.searchByKeywords(query.keywords, options);
    }

    /** topic-only PostgreSQL fallback: 키워드 결과가 없을 때 topic으로 재시도 */
    if (results.length === 0 && query.topic) {
      results = await this.store.searchByTopic(query.topic, options);
    }

    /** 조건 없는 최근 기억 조회와 isAnchor-only/type 조합은 시간 범위 reader를
     *  메타데이터 조회 경로로 재사용한다. L1 상위 ID가 다른 workspace로 가득 차도
     *  SQL workspace 조건으로 허용 범위의 최근 파편을 다시 채운다. */
    const hasKeywords = Array.isArray(query.keywords) && query.keywords.length > 0;
    if (
      results.length === 0 &&
      !hasKeywords &&
      !query.topic &&
      !query.text
    ) {
      results = await this.store.searchByTimeRange(
        timeRange?.from ?? null,
        timeRange?.to ?? null,
        {
          ...options,
          timeBasis: timeRange?.basis,
          ...(query.isAnchor !== undefined ? { orderByImportance: true } : {})
        }
      );
    }

    /** 추가 ID 기반 조회 (L1에서 찾은 것 중 캐시 미스분) */
    if (excludeIds.length > 0) {
      const cachedResultIds = new Set(results.map(r => r.id));
      const missingIds      = excludeIds.filter(id => !cachedResultIds.has(id));

      if (missingIds.length > 0) {
        let fetched = await this.store.getByIds(missingIds, agentId, keyId, [], {
          viewerKeyId: query.viewerKeyId,
          ...(query._isMaster === true ? { _isMaster: true } : {}),
          includePeerAgents: query.includePeerAgents === true,
          includeSuperseded: query.includeSuperseded === true
        });
        /** ID 보충 조회는 SQL 필터를 우회하므로 SearchScope로 전량 정합 필터링한다.
         *  topic/type/workspace/caseId/phase/affect가 여기서 소실되면 L1 유래 무관
         *  파편이 최종 결과에 유입된다. superseded 포함 여부는 getByIds에도 전달한다. */
        const hydrationScope = SearchScope.fromQuery(query);
        if (!hydrationScope.isNoop()) {
          fetched = fetched.filter(f => hydrationScope.applyTo(f));
        }
        fetched = filterByTimeRange(fetched, timeRange);
        results.push(...fetched.map(f => ({ ...f, _l1Hydrated: true })));
      }
    }

    return results;
  }

  /**
   * L3: pgvector 시맨틱 검색
   *
   * searchBySemantic은 workspace/affect는 SQL WHERE로 처리하고
   * caseId/resolutionStatus/phase는 SQL 파라미터가 없으므로
   * scope.applyTo로 fragment 단위 후처리 필터링한다.
   *
   * @param {Object}           query  - 검색 쿼리 객체 (text, includeSuperseded 등)
   * @param {string}           agentId
   * @param {string|null}      keyId  - API 키 격리 필터
   * @param {Object|null}      timeRange
   * @param {SearchScope|null} scope  - 정합 필터 계약
   */
  /**
   * 질의 임베딩. 캐시가 있으면 API 호출을 생략한다(200-500ms 절약). 걸린 시간을 캐시 적중 여부와 함께 잰다.
   *
   * @param {string} prepared - 임베딩용으로 다듬은 질의
   * @returns {Promise<number[]>}
   */
  async _queryEmbedding(prepared) {
    const end = recallL3StageDuration.startTimer({ stage: "embedding" });
    return coalesceQueryEmbedding(this.embeddingCache, this.pendingQueryEmbeddings, prepared, generateEmbedding, end);
  }

  /**
   * 질의 text와 의미가 가까운 파편을 유사도 내림차순으로 돌려준다. remember의 충돌 탐지처럼 유사도만 쓰는
   * 내부 조회용이다. search()와 같은 범위 조건(키, 워크스페이스, 에이전트, 검토 가시성, superseded 제외,
   * 파편 조건)을 쓰고, 접근 기록·캐시·검색 이벤트를 남기지 않는다. 임베딩이 꺼져 있으면 빈 배열이다.
   *
   * @param {Object} query - search()와 같은 질의(text 필수)
   * @param {{minSimilarity: number, limit: number}} opts
   * @returns {Promise<Object[]>}
   */
  async similarFragments(query, { minSimilarity, limit }) {
    if (!EMBEDDING_ENABLED || !query?.text) return [];
    const sq       = this._buildSearchQuery(query);
    const { text } = expandAssistantQuery(sq.text);
    const vec      = await this._queryEmbedding(prepareTextForEmbedding(text, 500));
    const rows     = await this.store.searchBySemantic(vec, {
      limit,
      minSimilarity,
      agentId          : sq.agentId,
      keyId            : sq.keyId,
      includeSuperseded: sq.includeSuperseded || false,
      timeRange        : sq.timeRange ?? null,
      ...layerScope(sq),
      ...searchFieldFilters(sq),
      morphemeOnly     : false
    });
    const scope = SearchScope.fromQuery(sq);
    return scope.isNoop() ? rows : rows.filter(f => scope.applyTo(f));
  }

  async _searchL3(query, agentId = "default", keyId = null, timeRange = null, scope = null) {
    try {
      /** 어시스턴트 발화 쿼리 확장: "Assistant:" 접두어로 시맨틱 갭 축소 */
      const { text: expandedText, isAssistantQuery: isAsstQ } = expandAssistantQuery(query.text);
      const prepared = prepareTextForEmbedding(expandedText, 500);

      const vec = await this._queryEmbedding(prepared);
      if (query._rankVec) query._rankVec.value = vec;
      const { limit }     = MEMORY_CONFIG.semanticSearch || {};
      /** 하한은 임베딩 모델별 보정을 따른다. 의도별 보정은 그 값을 측정한 모델에서만 적용한다. */
      const { minSimilarity: modelSim, profileDelta } = semanticThresholds();
      const baseSim       = (await (query._adaptedSimPromise ?? Promise.resolve(null))) ?? modelSim;
      const minSimilarity = profileDelta ? applySimilarityDelta(baseSim, query._profile) : baseSim;

      /** 형태소 보조 검색 전용 설정. 형태소 평균 벡터는 문장 임베딩보다 코사인이
       *  체계적으로 낮으므로 L3와 같은 임계값을 쓰면 사실상 전량 탈락한다. */
      const morphCfg      = MEMORY_CONFIG.morphemeIndex || {};
      const morphMinSim   = morphCfg.minSimilarity     ?? 0.15;
      const morphLimit    = morphCfg.fallbackLimit     ?? 5;
      const morphThresh   = resolveMorphemeThreshold(morphCfg.fallbackThreshold ?? 5, query._profile);

      /** 기본 시맨틱 검색과 morpheme 보강 검색을 병렬 실행한다.
       *  _skipMorpheme(keywords 합성 텍스트 등 형태소 분석 무의미한 입력)은 즉시 [] 반환. */
      const morphemeProbe = query._skipMorpheme === true ? Promise.resolve([]) : (async () => {
        try {
          const morphemeVec = await this._morphemeIndex.textToMorphemeVector(query.text, { keyId, workspace: query.workspace ?? null });
          if (!morphemeVec) return [];
          return await this.store.searchBySemantic(morphemeVec, {
            limit            : morphLimit,
            minSimilarity    : morphMinSim,
            agentId, keyId,
            includeSuperseded: query.includeSuperseded || false,
            timeRange,
            ...layerScope(query),
            ...searchFieldFilters(query),
            morphemeOnly     : true
          });
        } catch (morphErr) {
          logWarn(`[FragmentSearch] L3 morpheme sub-path failed: ${morphErr.message}`);
          return [];
        }
      })();

      /** 보조 역질의 프로브. 본 검색과 병렬로 띄워 채택 여부가 지연에 영향을 주지 않게 한다.
       *  순차 실행하면 매 검색에 벡터 조회가 하나 더 붙어 p95가 배가 된다. */
      const syntheticProbe = isSyntheticSearchEnabled()
        // 보조 역질의 실패 시 본 검색 결과만 쓴다
        ? searchSyntheticQueries(vec, {
            agentId,
            keyId,
            groupKeyIds: Array.isArray(keyId) ? keyId : undefined,
            ...layerScope(query),
            minSimilarity,
            includeSuperseded: query.includeSuperseded === true,
            filters          : searchFieldFilters(query),
            timeRange
          }).catch(ignoreError("search.optional_layer", () => []))
        : Promise.resolve([]);

      const segmentProbe = startSegmentProbe(this.store, vec, query, { agentId, keyId, timeRange, minSimilarity });
      const searchStart = recallL3StageDuration.startTimer({ stage: "search", cache: "n/a" });
      const [results, morphemeResults, syntheticResults, segmentResults] = await Promise.all([
        this.store.searchBySemantic(vec, {
          limit            : limit ?? 10,
          minSimilarity,
          agentId, keyId,
          includeSuperseded: query.includeSuperseded || false,
          timeRange,
          ...layerScope(query),
          ...searchFieldFilters(query),
          morphemeOnly     : false
        }),
        morphemeProbe,
        syntheticProbe,
        segmentProbe
      ]).finally(() => searchStart());

      /** 어시스턴트 쿼리일 때 "Assistant:" 포함 파편에 importance 부스트 */
      if (isAsstQ) {
        boostAssistantFragments(results);
      }

      applySegmentHits(results, segmentResults, limit);   // 구간 히트 합류(조각별 최대, 감쇠, 채택 상한)

      /** 기본 L3 결과 + morpheme 결과 병합 (중복 ID는 기본 결과 우선).
       *  fallbackThreshold 초과로 기본 결과가 충분하면 보조 결과를 채택하지 않는다.
       *  프로브 자체는 병렬로 이미 끝나 있으므로 채택 여부가 지연에 영향을 주지 않는다. */
      if (morphemeResults.length > 0 && results.length <= morphThresh) {
        const seen = new Set(results.map(f => f.id));
        let added  = 0;
        for (const f of morphemeResults) {
          if (added >= morphLimit) break;
          if (!seen.has(f.id)) {
            results.push({ ...f, _morphemeMatch: true });
            added++;
          }
        }
      }

      /** 보조 역질의(생성 역질의와 교훈 cue) 결과 병합.
       *  본문 경로가 놓친 파편을 회수하고, 본문 경로가 이미 찾은 파편은 보조 유사도가 더 높으면
       *  그 값으로 올린다(질의가 본문보다 상황 단서에 가까운 경우). 보조 유사도는 이미 감쇠된 값이다.
       *  순위를 바꾸는 보조 히트(상승 + 신규)는 채택 상한까지만이고, 본문 후보는 밀려나지 않는다. */
      if (syntheticResults.length > 0) {
        const adoptCap = MEMORY_CONFIG.syntheticQuery?.adoptLimit ?? 5;
        const merged   = mergeSegmentHits(results, syntheticResults, {
          limit: results.length + adoptCap, adoptLimit: adoptCap, decay: 1, mark: () => ({ _syntheticMatch: true })
        });
        results.splice(0, results.length, ...merged);
      }

      /** 조건은 SQL에서 이미 걸었다. 보조 결과까지 합친 뒤 scope로 다시 확인한다. */
      if (scope && !scope.isNoop()) {
        return results.filter(f => scope.applyTo(f));
      }
      return results;
    } catch (err) {
      logWarn(`[FragmentSearch] L3 search failed: ${err.message}`);
      return [];
    }
  }

  /**
   * 복합 랭킹 점수 계산
   *
   * score = importance * iw + temporalProximity * rw + similarity * sw
   *
   * temporalProximity: anchorTime 기준 시간 근접도 (지수 감쇠)
   *   - anchorTime이 현재면 최근 파편이 높은 점수
   *   - anchorTime이 과거면 그 시점에 가까운 파편이 높은 점수
   *
   * similarity는 최종 정렬(computeRecallScore)과 같은 값이다(RankSimilarity.rankSimilarityTerm).
   */
  _computeRankScore(fragment, config, anchorTime = Date.now(), rankBand = semanticThresholds().rankBand) {
    const { importanceWeight, recencyWeight, semanticWeight, recencyHalfLifeDays } = config.ranking;

    const importance   = fragment.importance || 0;
    const emaBoost     = computeEmaRankBoost(fragment.ema_activation);
    const effectiveImp = Math.min(1.0, importance + emaBoost * 0.5);

    const parsed    = statedAtMs(fragment);
    const statedAt  = Number.isFinite(parsed) ? parsed : anchorTime;
    const distDays  = Math.abs(anchorTime - statedAt) / 86400000;
    const proximity = Math.pow(2, -distDays / (recencyHalfLifeDays || 30));

    const similarity = rankSimilarityTerm(fragment, rankBand);

    /** keywords-only 정확 일치 가산: 절단 전 랭킹에서 정확 히트의 우위를 보장한다. */
    const exactBoost = fragment._kwExact === true
      ? (config.ranking.exactKeywordBoost ?? 0.70)
      : 0;

    return effectiveImp * (importanceWeight ?? 0.3)
         + proximity    * (recencyWeight    ?? 0.1)
         + similarity   * (semanticWeight   ?? 0.6)
         + exactBoost;
  }

  /**
   * 중복 제거 (id 기반) + 복합 랭킹 정렬
   *
   * activationThreshold=0 이므로 항상 복합 랭킹 적용.
   *
   * @param {Array}  fragments
   * @param {number} fragmentCount  (미사용, 하위 호환 유지)
   * @returns {Array}
   */
  _deduplicate(fragments, _fragmentCount = 0, anchorTime = Date.now(), profile = null, requesterKeyId = null, rankBand = semanticThresholds().rankBand) {
    const seen = new Map();

    for (const f of fragments) {
      if (!seen.has(f.id)) {
        seen.set(f.id, f);
      } else {
        const existing = seen.get(f.id);
        if (f.similarity && (!existing.similarity || f.similarity > existing.similarity)) {
          if (existing._kwExact === true) f._kwExact = true;
          seen.set(f.id, f);
        }
      }
    }

    const allFragments = Array.from(seen.values());

    const effectiveConfig = withModelRanking(applyProfileToConfig(MEMORY_CONFIG, profile));
    const sharedFactor    = effectiveConfig.ranking.sharedFragmentFactor ?? 1;
    const baseScore       = (f) => this._computeRankScore(f, effectiveConfig, anchorTime, rankBand);
    /** 다른 키가 쓴 공유 파편은 출처 배율을 곱한다(lib/memory/provenance.js sharedRankFactor) */
    const scoreOf = lexicalOnlyLast((f) => baseScore(f) * sharedRankFactor(f.key_id, requesterKeyId, sharedFactor));

    return allFragments.sort(byDescendingScore(scoreOf));
  }

  /**
   * Maximal Marginal Relevance: 임베딩 기반 다양성 선택.
   * 임베딩 있는 결과만 MMR 적용, 없는 결과는 별도 슬롯으로 보장.
   */
  _applyMMR(fragments, lambda = 0.7) {
    const withEmb  = fragments.filter(f => f.similarity !== undefined);
    const noEmb    = fragments.filter(f => f.similarity === undefined);

    if (withEmb.length <= 1) return fragments;

    const selected = [withEmb[0]];
    const remaining = withEmb.slice(1);

    while (remaining.length > 0 && selected.length < withEmb.length) {
      let bestIdx   = -1;
      let bestScore = -Infinity;

      for (let i = 0; i < remaining.length; i++) {
        const candidate  = remaining[i];
        const relevance  = candidate.rerankerScore || candidate._rrfScore || 0;
        const maxSimToSelected = selected.reduce((max, s) => {
          const overlap = this._keywordOverlap(candidate, s);
          return Math.max(max, overlap);
        }, 0);
        const mmrScore = lambda * relevance - (1 - lambda) * maxSimToSelected;
        if (mmrScore > bestScore || (
          mmrScore === bestScore && bestIdx >= 0 &&
          compareRankedFragments(candidate, remaining[bestIdx], () => mmrScore) < 0
        )) {
          bestScore = mmrScore;
          bestIdx   = i;
        }
      }

      if (bestIdx >= 0) {
        selected.push(remaining.splice(bestIdx, 1)[0]);
      } else {
        break;
      }
    }

    return [...selected, ...noEmb];
  }

  _keywordOverlap(a, b) {
    return keywordOverlap(a, b);
  }

  /**
     * 토큰 예산에 맞춰 검색 순서대로 절삭 (BudgetSelector.trimInSearchOrder)
     */
  _trimToTokenBudget(fragments, tokenBudget) {
    return trimInSearchOrder(fragments, tokenBudget);
  }

  /**
     * 토큰 수 추정
     */
  _estimateTokens(fragments) {
    return fragments.reduce((sum, f) => sum + fragmentTokens(f), 0);
  }

  /**
     * Hot Cache에 파편 전체 데이터 저장
     */
  async _cacheFragments(fragments, keyId = null) {
    await Promise.all(fragments.map((f) => {
      const owner = hotCacheOwner(f, keyId);
      if (owner === undefined) return null;
      return this.index.cacheFragment(f.id, f, owner).catch((err) => {
        logWarn(`[FragmentSearch] hot cache write failed id=${f.id}: ${err.message}`);
      });
    }));
  }
}


/**
 * RRF 후보에서 저중요도 비-앵커 파편을 제거한다.
 * 호출자가 minImportance를 명시하면 그 값이 우선한다.
 * importance가 undefined인 L1-only 파편(Redis 정확 키워드 매치)은 보존한다.
 *
 * @param {Array<Object>}    frags
 * @param {number}           defaultFloor   설정 기본 하한
 * @param {number|undefined} explicitMin    호출자 명시 하한
 * @returns {Array<Object>}
 */
export function applyImportanceCutoff(frags, defaultFloor, explicitMin) {
  const floor = explicitMin ?? defaultFloor;
  /** floor 미지정(null/undefined) 시 컷오프 비활성 — 정책값 부재로 인한 전량 필터링 방지 */
  if (floor === undefined || floor === null) return frags;
  return frags.filter(f => f.is_anchor || f.importance === undefined || f.importance >= floor);
}
