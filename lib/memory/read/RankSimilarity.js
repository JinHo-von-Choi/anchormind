/**
 * RankSimilarity - 순위 점수에 넣을 유사도 준비
 *
 * 작성자: 최진호
 * 작성일: 2026-11-02
 *
 * 키워드(L2), 그래프 이웃, 연결 파편은 similarity 없이 후보가 된다. 순위 점수는 similarity가 없으면 0으로 보므로 이
 * 후보들이 약한 의미 후보에도 밀린다. 형태소 보조 검색의 similarity는 질의 벡터가 아니라 형태소 평균 벡터와의 값이라
 * 다른 후보와 척도가 다르다. 그래서 이미 범위 필터를 통과한 두 종류의 후보에 질의 벡터와의 실제 코사인을
 * _rankSimilarity로 붙이고, 유사도를 0~1로 펼 이 질의의 구간(sq._rankBand)을 함께 구한다.
 *
 * _rankSimilarity는 순위 점수(_computeRankScore, computeRecallScore)만 읽고 응답에서 지운다. similarity 값과
 * threshold 필터, MMR, 중복 판정은 그대로다. 질의 벡터는 같은 요청의 L3 검색이 만든 것(sq._rankVec)을 쓰고, 없으면
 * 임베딩 캐시에 있을 때만 쓴다. 그래서 임베딩 호출을 늘리지 않는다. 둘 다 없거나 조회가 실패하면 붙이지 않는다.
 */

import { MEMORY_CONFIG }                              from "../../../config/memory.js";
import { prepareTextForEmbedding, vectorToSql, EMBEDDING_ENABLED } from "../embedding/embedding.js";
import { queryWithAgentVector }                       from "../../tools/db.js";
import { logWarn }                                    from "../../logger.js";
import { SCHEMA }                                     from "../schema.js";
import { keyScopeClause }                             from "../keyScope.js";
import { expandAssistantQuery }                       from "./assistant-query.js";
import { rankingSimilarity, semanticThresholds }      from "./SemanticThresholds.js";
import { queryRankBand }                              from "./SimilaritySample.js";

/**
 * keywords-only 질의의 L3 보조 검색 입력. 소문자·중복 제거·정렬로 결정적이라 임베딩 캐시 키가 된다.
 *
 * @param {string[]} keywords
 * @returns {string}
 */
export function keywordSynthText(keywords) {
  return [...new Set(keywords.map(k => String(k).toLowerCase().trim()))].sort().join(" ");
}

/**
 * L3 검색이 임베딩한 것과 같은 문자열. 임베딩이 꺼졌거나 L3가 돌지 않는 질의는 null이다.
 *
 * @param {{text?: string, keywords?: string[]}} sq
 * @returns {string|null}
 */
export function rankingQueryText(sq) {
  if (!EMBEDDING_ENABLED) return null;
  let raw = null;
  if (sq.text) raw = sq.text;
  else if ((MEMORY_CONFIG.semanticSearch?.keywordFallback ?? true) && Array.isArray(sq.keywords) && sq.keywords.length > 0) {
    raw = keywordSynthText(sq.keywords);
  }
  return raw ? prepareTextForEmbedding(expandAssistantQuery(raw).text, 500) : null;
}

/**
 * 후보 id의 질의 벡터 코사인. 임베딩이 없는 파편은 결과에 없다.
 *
 * @param {number[]} vec
 * @param {string[]} ids
 * @param {{keyId?: any, agentId?: string}} sq
 * @returns {Promise<Map<string, number>>}
 */
export async function loadRankSimilarities(vec, ids, sq) {
  const params    = [vectorToSql(vec), ids];
  const groupIds  = Array.isArray(sq.keyId) ? sq.keyId : [];
  const keyClause = keyScopeClause(params, "key_id", { keyId: Array.isArray(sq.keyId) ? sq.keyId[0] ?? null : sq.keyId ?? null, groupKeyIds: groupIds });
  const result    = await queryWithAgentVector(sq.agentId || "default",
    `SELECT id, 1 - (embedding <=> $1::vector) AS similarity
       FROM ${SCHEMA}.fragments
      WHERE id = ANY($2) AND embedding IS NOT NULL${keyClause}`,
    params
  );
  return new Map(result.rows.map(row => [row.id, Number(row.similarity)]));
}

/**
 * 순위 점수의 유사도 항. 코사인이 있으면 구간에서 다시 편 값, 없으면 어휘 검색에서만 찾은 후보의 어휘 점수(없으면 0)다.
 * 검색 단계(_computeRankScore)와 최종 정렬(computeRecallScore)이 함께 쓴다.
 *
 * rankSims와 lexicalScores는 검색 마무리가 내부 필드를 지운 뒤에도 같은 값을 쓰도록 id로 보관한 것이다.
 *
 * @param {Object} fragment
 * @param {[number, number]|null} band
 * @param {{rankSims?: Map<string, number>, lexicalScores?: Map<string, number>}} [kept]
 * @returns {number}
 */
export function rankSimilarityTerm(fragment, band, { rankSims, lexicalScores } = {}) {
  const cosine = rankSims?.get(fragment.id) ?? fragment._rankSimilarity ?? fragment.similarity;
  if (cosine) return rankingSimilarity(cosine, band);
  if (lexicalScores?.has(fragment.id)) return lexicalScores.get(fragment.id);
  return fragment._lexicalOnly === true ? fragment._lexicalScore ?? 0 : 0;
}

/** 이 질의의 순위용 구간. 아직 구하지 않았으면 모델 항목의 값이다. */
export function rankBandOf(sq) {
  return sq._rankBand !== undefined ? sq._rankBand : semanticThresholds().rankBand;
}

/** 순위용 코사인을 따로 구해야 하는 후보. similarity가 없거나, 형태소 평균 벡터와의 값이다. */
const needsRankCosine = f => f && typeof f.id === "string" && (f.similarity == null || f._morphemeMatch === true);

async function attachCosines(vec, sq, fragments, load) {
  const targets = fragments.filter(needsRankCosine);
  if (targets.length === 0) return;
  const sims = await load(vec, [...new Set(targets.map(f => f.id))], sq);
  for (const f of targets) {
    if (sims.has(f.id)) f._rankSimilarity = sims.get(f.id);
  }
}

/**
 * 구간의 위쪽 끝을 후보 가운데 가장 높은 유사도까지 올린다. 파편이 많은 키에서는 질의와 관련된 파편 여러 건이 표본으로
 * 구한 위쪽 끝을 넘는다. 그대로 두면 모두 1이 되어 유사도가 더 높은 파편을 앞에 놓지 못한다.
 *
 * @param {[number, number]|null} band
 * @param {Object[]} fragments
 * @returns {[number, number]|null}
 */
export function widenToTop(band, fragments) {
  if (!band) return band;
  const top = fragments.reduce((max, f) => Math.max(max, f?._rankSimilarity ?? f?.similarity ?? 0), 0);
  return [band[0], Math.max(band[1], top)];
}

/**
 * 이 질의의 순위용 구간을 sq._rankBand에 두고, 질의 벡터와의 유사도가 없는 후보에 _rankSimilarity를 붙인다(변경).
 * 실패해도 던지지 않는다.
 *
 * @param {{get: (text: string) => Promise<number[]|null>}} embeddingCache
 * @param {Object}   sq
 * @param {Object[]} fragments
 * @param {Function} [load] 테스트 대체용 조회 함수
 */
export async function attachRankSimilarity(embeddingCache, sq, fragments, load = loadRankSimilarities) {
  const text = fragments.length > 0 ? rankingQueryText(sq) : null;
  if (!text) return;
  try {
    const vec = sq._rankVec?.value ?? await embeddingCache.get(text);
    if (!vec) return;
    const unset = sq._rankBand === undefined;
    if (unset) sq._rankBand = await queryRankBand(vec, sq);
    await attachCosines(vec, sq, fragments, load);
    if (unset) sq._rankBand = widenToTop(sq._rankBand, fragments);
  } catch (err) {
    logWarn(`[RankSimilarity] 순위용 유사도 조회 실패, 유사도 없이 정렬한다: ${err.message}`);
  }
}
