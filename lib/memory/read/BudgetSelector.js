/**
 * BudgetSelector - recall 토큰 예산 선택
 *
 * 작성자: 최진호
 * 작성일: 2026-10-03
 *
 * 두 가지 절단 규칙을 순수 함수로 둔다.
 *
 * 1. trimInSearchOrder: 검색 순서(RRF 또는 리랭커 순서)대로 예산을 채우는 절단.
 *    정확 일치(_kwExact)와 keywords 보조(_kwSupplement) 태그가 있으면 슬롯 몫을 먼저 확보한다.
 *    recall 밖의 검색 호출이 쓰며, recall 예산 선택의 기준해이기도 하다.
 *
 * 2. selectForRecall: 최종 점수(computeRecallScore)를 매긴 뒤의 예산 선택.
 *    후보 전체의 토큰 합이 예산 이하이면 전부 고른다. 넘으면 최종 점수가 높은 순서로 예산을 채운다(selectWithinBudget).
 *      구획 단계: 구획(exact, supplement, linked, search) 순서로, 구획마다 남은 예산에 들어가고 최종 점수가 0보다 큰
 *        항목 가운데 점수가 가장 높은 것 하나를 고른다.
 *      채움 단계: 최종 점수 순서로 훑으며 남은 예산에 들어가는 항목을 고른다. 들어가지 않는 항목은 건너뛰고, 이어서
 *        FILL_MISS_LIMIT건이 들어가지 않으면 멈춘다.
 *    순서는 계층(tierOf) 오름차순, 최종 점수 내림차순, id 오름차순이므로 입력 순서와 무관하다.
 *
 *    점수를 토큰 수로 나눈 값이나 점수 합을 기준으로 고르지 않는다. 관련이 적은 파편도 중요도 때문에 점수가 0보다 훨씬
 *    크므로, 그렇게 고르면 짧고 관련 없는 파편 여러 건이 순위가 높은 긴 파편을 밀어낸다.
 *
 * 비용: 정렬 한 번과 후보를 한 번 훑는 비용이다. 토큰 수는 고른 파편과 하한(사전 분할 조각 수)이 남은 예산에 드는
 * 파편만 정확히 센다. 토큰 수는 파편 객체마다 한 번, 같은 본문은 요청을 넘어 최근 CONTENT_TOKEN_CACHE_LIMIT개까지 한 번만 센다.
 */

import { MEMORY_CONFIG } from "../../../config/memory.js";
import { countTokens, countTokenPieces } from "../write/FragmentFactory.js";

/** recall 예산 선택에 넣는 검색 후보의 상한 */
export const RANK_CANDIDATE_LIMIT = 200;

/** 구획 단계의 순서 */
export const SECTION_ORDER = Object.freeze(["exact", "supplement", "linked", "search"]);

/** 채움 단계에서 연달아 이만큼 예산에 들어가지 않으면 멈춘다. 순위가 낮은 짧은 파편으로 남은 자리를 메우지 않는다. */
const FILL_MISS_LIMIT = 20;

/** 저장된 토큰 수를 붙이는 후보 수의 상한 */
export const SELECTION_POOL_MAX = 600;

/**
 * 정확한 토큰 수의 기억. 값은 countTokens(본문)이며 본문만의 함수이므로, 기억이 있든 없든 fragmentTokens의
 * 결과는 같다. 객체별 기억은 센 본문 문자열을 함께 두고 같을 때만 쓰며, 본문별 기억은 본문 문자열 자체를
 * 키로 쓴다(해시가 아니므로 충돌이 없다). 추정값(estimateTokens)은 이 기억을 읽지 않는다.
 */
let countedTokens = new WeakMap();

/** 본문 문자열별 토큰 수의 상한 크기. 넘으면 가장 오래 쓰지 않은 항목을 버린다. */
export const CONTENT_TOKEN_CACHE_LIMIT = 4096;
const contentTokens = new Map();

/** 정확한 토큰 수의 기억을 비운다(시험에서 새 프로세스와 같은 상태를 만들 때 쓴다). */
export function clearTokenCaches() {
  countedTokens = new WeakMap();
  contentTokens.clear();
}

/**
 * 파편 목록의 본문 토큰 합.
 *
 * @param {Array<{content?: string}>} fragments
 * @returns {number}
 */
export function estimateFragmentTokens(fragments) {
  return fragments.reduce((sum, fragment) => sum + countContentTokens(fragment?.content || ""), 0);
}

/**
 * 본문의 토큰 수(countTokens와 같은 값). 같은 본문은 요청을 넘어 최근 CONTENT_TOKEN_CACHE_LIMIT개까지 기억한다.
 *
 * @param {string} content
 * @returns {number}
 */
export function countContentTokens(content) {
  const hit = contentTokens.get(content);
  if (hit !== undefined) {
    contentTokens.delete(content);
    contentTokens.set(content, hit);
    return hit;
  }
  const tokens = countTokens(content);
  contentTokens.set(content, tokens);
  if (contentTokens.size > CONTENT_TOKEN_CACHE_LIMIT) contentTokens.delete(contentTokens.keys().next().value);
  return tokens;
}

/**
 * 파편의 정확한 토큰 수. estimated_tokens가 있으면 그 값을, 없으면 countTokens(본문)이다.
 *
 * @param {Object} fragment
 * @returns {number}
 */
export function fragmentTokens(fragment) {
  if (fragment.estimated_tokens) return fragment.estimated_tokens;
  const content = fragment.content || "";
  const cached  = countedTokens.get(fragment);
  if (cached !== undefined && cached.content === content) return cached.tokens;
  const tokens = countContentTokens(content);
  countedTokens.set(fragment, { content, tokens });
  return tokens;
}

/**
 * fragmentTokens의 하한(세지 않음). 이미 센 수가 있으면 그 값이고, 없으면 사전 분할 조각 수(countTokenPieces)다.
 *
 * @param {Object} fragment
 * @returns {number}
 */
function fragmentTokenLowerBound(fragment) {
  if (fragment.estimated_tokens) return fragment.estimated_tokens;
  const content = fragment.content || "";
  const cached  = countedTokens.get(fragment);
  if (cached !== undefined && cached.content === content) return cached.tokens;
  return contentTokens.get(content) ?? countTokenPieces(content);
}

/**
 * used에 더해 limit 안에 들면 파편의 토큰 수, 아니면 null. 정확한 수(fragmentTokens)로 셀 때는 하한이 넘는
 * 파편을 세지 않는다.
 *
 * @param {Object} fragment
 * @param {number} used
 * @param {number} limit
 * @param {(fragment: Object) => number} tokensOf
 * @returns {number|null}
 */
function fitTokens(fragment, used, limit, tokensOf) {
  if (tokensOf === fragmentTokens && used + fragmentTokenLowerBound(fragment) > limit) return null;
  const tokens = tokensOf(fragment);
  return used + tokens > limit ? null : tokens;
}

/**
 * 예산 선택용 토큰 추정값. 요청의 입력만으로 정해진다: estimated_tokens 속성, 이 요청에서 정확히 센 수
 * (exactCounts), 저장된 토큰 수(_storedTokens, 양의 정수), 본문 길이 / 4(올림) 순이다. 프로세스 전체의 토큰
 * 기억은 읽지 않으므로 앞선 요청이 결과를 바꾸지 않는다. 응답의 totalTokens와 예산 확인에는 쓰지 않는다.
 *
 * @param {Object} fragment
 * @param {Map<Object, number>} [exactCounts] 이 요청에서 exceedsBudget이 센 정확한 수
 * @returns {number}
 */
export function estimateTokens(fragment, exactCounts = null) {
  if (fragment.estimated_tokens) return fragment.estimated_tokens;
  const counted = exactCounts?.get(fragment);
  if (counted !== undefined) return counted;
  if (Number.isInteger(fragment._storedTokens) && fragment._storedTokens > 0) return fragment._storedTokens;
  return Math.ceil((fragment.content || "").length / 4);
}

/**
 * 정확한 토큰 수의 상한(세지 않음). 토큰 하나는 UTF-8 1바이트 이상이므로 바이트 수 이하다.
 *
 * @param {Object} fragment
 * @returns {number}
 */
function tokenUpperBound(fragment) {
  return fragment.estimated_tokens || Buffer.byteLength(fragment.content || "", "utf8");
}

/**
 * 정확한 토큰 합이 예산을 넘는지. 상한 합이 예산 이하이면 세지 않고 false다. 아니면 주어진 순서대로
 * 정확히 세다가 합이 예산을 넘는 순간 true를 돌려주므로, 예산이 묶이면 대략 예산만큼의 파편만 센다.
 * 센 수는 exactCounts에 남긴다. 어느 파편을 세는지는 입력만으로 정해진다.
 *
 * @param {Object[]} fragments
 * @param {number}   budget
 * @param {Map<Object, number>} [exactCounts]
 * @returns {boolean}
 */
export function exceedsBudget(fragments, budget, exactCounts = null) {
  let upper = 0;
  for (const f of fragments) upper += tokenUpperBound(f);
  if (upper <= budget) return false;
  let exact = 0;
  for (const f of fragments) {
    const tokens = fragmentTokens(f);
    exactCounts?.set(f, tokens);
    exact += tokens;
    if (exact > budget) return true;
  }
  return false;
}

/**
 * 주어진 순서대로 정확히 세어 exactCounts에 남기고, 합이 예산을 넘는 파편까지 센 뒤 멈춘다.
 *
 * @param {Object[]} fragments
 * @param {number}   budget
 * @param {Map<Object, number>} exactCounts
 */
function countPrefixExactly(fragments, budget, exactCounts) {
  let exact = 0;
  for (const f of fragments) {
    const tokens = exactCounts.get(f) ?? fragmentTokens(f);
    exactCounts.set(f, tokens);
    exact += tokens;
    if (exact > budget) return;
  }
}

/**
 * recall의 예산 선택. 토큰 합이 예산 이하이면 전부, 넘으면 최종 점수 순서로 예산을 채운다.
 *
 * @param {Object[]} pool 검색 후보와 연결 파편(id 중복 없음)
 * @param {Object}   opts
 * @param {number}   opts.budget
 * @param {(fragment: Object) => number} opts.scoreOf 최종 점수
 * @param {(fragment: Object) => number} [opts.tierOf] 작을수록 먼저 고르는 계층
 * @param {Map<Object, number>} [opts.exactCounts] 이 요청에서 센 정확한 수(partitionCandidates와 같은 Map)
 * @returns {{selectedIds: Set<*>, tokens: number|null}} 전부 골랐으면 tokens는 null(세지 않았다)
 */
export function selectForRecall(pool, { budget, scoreOf, tierOf, exactCounts = new Map() }) {
  if (!exceedsBudget(pool, budget, exactCounts)) {
    return { selectedIds: new Set(pool.map(f => f.id)), tokens: null };
  }
  return selectWithinBudget(pool, { budget, scoreOf, tierOf });
}

/**
 * 저장된 토큰 수를 후보에 붙인다(_storedTokens). estimated_tokens 속성이 있는 파편은 묻지 않는다.
 * loader가 없으면 아무것도 하지 않는다. loader의 오류는 호출자에게 그대로 전한다.
 *
 * @param {Object[]} fragments
 * @param {((ids: string[]) => Promise<Map<string, number>>)|null} loader
 * @returns {Promise<void>}
 */
export async function attachStoredTokens(fragments, loader) {
  if (typeof loader !== "function") return;
  const ids = fragments.filter(f => !f.estimated_tokens).map(f => f.id);
  if (ids.length === 0) return;
  const counts = await loader(ids);
  for (const f of fragments) {
    if (counts.has(f.id)) f._storedTokens = counts.get(f.id);
  }
}

/**
 * recall 예산 선택의 후보와 기준 집합. ordered는 search()가 절단에 쓰는 순서다.
 * superseded(includeSuperseded가 아닐 때)를 뺀 후보의 정확한 토큰 합이 예산 이하이면 상한 없이 전부가 후보이고
 * 기준 집합도 전부다. 넘으면 기준 집합은 추정값(estimateTokens)으로 계산한 검색 순서 절단이고, 후보는 앞
 * limit건에 상한 밖 기준 파편을 검색 순서대로 더한 목록이다.
 *
 * @param {Object[]} ordered
 * @param {{budget: number, includeSuperseded?: boolean, limit?: number, exactCounts?: Map<Object, number>}} opts
 *   exactCounts: 이 요청에서 센 정확한 수를 담는 Map(selectForRecall에 그대로 넘긴다)
 * @returns {{candidates: Object[], baselineIds: Set<*>}}
 */
export function partitionCandidates(ordered, { budget, includeSuperseded = false, limit = RANK_CANDIDATE_LIMIT, exactCounts = new Map() }) {
  const isCurrent = f => includeSuperseded || !f.valid_to;
  const current   = ordered.filter(isCurrent);
  if (!exceedsBudget(current, budget, exactCounts)) {
    return { candidates: current, baselineIds: new Set(current.map(f => f.id)) };
  }
  /** 절단은 superseded를 포함한 순서로 하므로 그 앞부분도 예산을 넘을 때까지 정확히 센다 */
  countPrefixExactly(ordered, budget, exactCounts);
  const baseline  = trimInSearchOrder(ordered, budget, undefined, f => estimateTokens(f, exactCounts)).filter(isCurrent);
  const capped    = ordered.slice(0, limit);
  const cappedIds = new Set(capped.map(f => f.id));
  return {
    candidates : [...capped.filter(isCurrent), ...baseline.filter(f => !cappedIds.has(f.id))],
    baselineIds: new Set(baseline.map(f => f.id))
  };
}

/**
 * 파편의 구획.
 *
 * @param {Object} fragment
 * @returns {"exact"|"supplement"|"linked"|"search"}
 */
export function sectionOf(fragment) {
  if (fragment._kwExact === true)      return "exact";
  if (fragment._kwSupplement === true) return "supplement";
  if (fragment._source === "linked")   return "linked";
  return "search";
}

/**
 * 두 파편의 keywords 겹침 비율(교집합 수 / 큰 쪽의 keywords 수). 한쪽이라도 keywords가 없으면 0.
 *
 * @param {Object} a
 * @param {Object} b
 * @returns {number}
 */
export function keywordOverlap(a, b) {
  if (!a.keywords?.length || !b.keywords?.length) return 0;
  const setA      = new Set(a.keywords);
  const intersect = b.keywords.filter(k => setA.has(k)).length;
  return intersect / Math.max(a.keywords.length, b.keywords.length);
}

/**
 * 검색 순서 절단. 태그가 없으면 첫 초과에서 멈추는 앞부분 절단이고, 태그가 있으면 정확 일치는
 * 예산의 exactSlotShare까지, keywords 보조는 semanticSlotShare까지 먼저 확보한 뒤 남은 예산을
 * 순서대로 채운다. 반환은 입력 순서를 유지한다.
 *
 * @param {Object[]} fragments 검색 순서
 * @param {number}   tokenBudget
 * @param {{exactSlotShare?: number, semanticSlotShare?: number}} [ranking]
 * @param {(fragment: Object) => number} [tokensOf] 토큰 수(기본: 정확한 수 fragmentTokens)
 * @returns {Object[]}
 */
export function trimInSearchOrder(fragments, tokenBudget, ranking = MEMORY_CONFIG.ranking ?? {}, tokensOf = fragmentTokens) {
  const { exactSlotShare = 0.5, semanticSlotShare = 0.25 } = ranking;
  /**
   * 정확한 수로 셀 때는 하한이 남은 몫을 넘는 파편을 세지 않고 정확한 수가 넘었을 때와 같이 처리한다. 결과는
   * 모두 센 경우와 같다. 3단계는 예산에 들지 않는 후보까지 훑으므로, 후보 수백 건을 모두 토큰화하면 이벤트
   * 루프가 수백 ms 멈춘다.
   */
  const fit = (f, used, limit) => fitTokens(f, used, limit, tokensOf);

  const hasTags = fragments.some(f => f._kwExact === true || f._kwSupplement === true);
  if (!hasTags) {
    const result   = [];
    let usedTokens = 0;
    for (const f of fragments) {
      const c = fit(f, usedTokens, tokenBudget);
      if (c === null) break;
      usedTokens += c;
      result.push(f);
    }
    return result;
  }

  /** 1단계: 정확 일치를 exactSlotShare 상한까지 */
  const picked = new Set();
  let used     = 0;
  for (const f of fragments) {
    if (f._kwExact !== true) continue;
    const c = fit(f, used, tokenBudget * exactSlotShare);
    if (c === null) break;
    used += c; picked.add(f.id);
  }
  /** 2단계: keywords 보조를 semanticSlotShare 몫까지 */
  let semUsed = 0;
  for (const f of fragments) {
    if (picked.has(f.id) || f._kwSupplement !== true) continue;
    const c = fit(f, semUsed, tokenBudget * semanticSlotShare);
    if (c === null || used + c > tokenBudget) break;
    used += c; semUsed += c; picked.add(f.id);
  }
  /** 3단계: 남은 예산을 순서대로 */
  for (const f of fragments) {
    if (picked.has(f.id)) continue;
    const c = fit(f, used, tokenBudget);
    if (c === null) continue;
    used += c; picked.add(f.id);
  }
  return fragments.filter(f => picked.has(f.id));
}

/**
 * 동점 순서: 최종 점수 내림차순, id 오름차순.
 *
 * @param {{score: number, key: string}} a
 * @param {{score: number, key: string}} b
 * @returns {number}
 */
function byScoreThenId(a, b) {
  if (a.tier !== b.tier) return a.tier - b.tier;
  if (a.score !== b.score) return b.score - a.score;
  if (a.key === b.key) return 0;
  return a.key < b.key ? -1 : 1;
}

/**
 * 최종 점수 순서로 예산을 채운다. 구획마다 한 건씩 먼저 고른 뒤, 남은 예산에 들어가는 항목을 점수가 높은 순서로 고른다.
 *
 * @param {Object[]} pool
 * @param {{budget: number, scoreOf: (fragment: Object) => number, tierOf?: (fragment: Object) => number}} opts
 * @returns {{selectedIds: Set<*>, tokens: number}}
 */
export function selectWithinBudget(pool, { budget, scoreOf, tierOf = () => 0 }) {
  if (typeof scoreOf !== "function") throw new TypeError("scoreOf is required");
  const ranked = pool.map(fragment => {
    const raw = Number(scoreOf(fragment));
    return {
      fragment,
      key    : String(fragment.id),
      score  : Number.isFinite(raw) && raw > 0 ? raw : 0,
      tier   : Number(tierOf(fragment)) || 0,
      section: sectionOf(fragment)
    };
  }).sort(byScoreThenId);

  const selectedIds = new Set();
  let   used        = 0;
  const take = ({ fragment }) => {
    if (selectedIds.has(fragment.id)) return false;
    const tokens = fitTokens(fragment, used, budget, fragmentTokens);
    if (tokens === null) return false;
    used += tokens;
    selectedIds.add(fragment.id);
    return true;
  };

  for (const section of SECTION_ORDER) {
    ranked.some(item => item.section === section && item.score > 0 && take(item));
  }
  let misses = 0;
  for (const item of ranked) {
    if (selectedIds.has(item.fragment.id)) continue;
    misses = take(item) ? 0 : misses + 1;
    if (misses >= FILL_MISS_LIMIT) break;
  }

  return { selectedIds, tokens: used };
}
