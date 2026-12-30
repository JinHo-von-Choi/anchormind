/**
 * QuestionRank - 적어 둔 질문으로 다시 검색했을 때 한 파편이 몇 위인지
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 원래 검색 조건을 그대로 쓴다. 접근 기록, 검색 이벤트, 공동 회상 링크, 맥락 활성화는 남기지 않는다.
 */

import { generateEmbedding }                      from "../embedding/embedding.js";
import { EmbeddingCache }                         from "../embedding/EmbeddingCache.js";
import { redisClient }                            from "../../redis.js";
import { loadRankSimilarities, rankingQueryText } from "./RankSimilarity.js";
import { SearchScope }                            from "./SearchScope.js";
import { relatedFloor }                           from "./SimilaritySample.js";
import { parseTimeRange }                         from "./TimeRangeParse.js";

const embeddingCache = new EmbeddingCache({ redis: redisClient });

async function queryVector(text) {
  const cached = await embeddingCache.get(text);
  if (cached) return cached;
  const vector = await generateEmbedding(text);
  embeddingCache.set(text, vector);
  return vector;
}

/**
 * 파편이 이 질문의 검색 조건에 맞고, 질문과의 유사도가 그 키의 무작위 파편 상위 1%보다 높은가.
 *
 * @param {import("../processors/MemoryRecaller.js").MemoryRecaller} recaller
 * @param {Object} asked 적어 둔 recall 인자
 * @param {Object} fragment
 * @returns {Promise<boolean>}
 */
export async function isRelatedToQuestion(recaller, asked, fragment) {
  const { query } = recaller.replay(asked);
  const scope     = SearchScope.fromQuery({ ...query, readRange: asked._workspaceReadRange, timeRange: parseTimeRange(query.timeRange) });
  if (!scope.applyTo(fragment)) return false;
  const text = rankingQueryText(query);
  if (!text) return false;
  const vector     = await queryVector(text);
  const similarity = (await loadRankSimilarities(vector, [fragment.id], query)).get(fragment.id);
  return similarity !== undefined && similarity >= await relatedFloor(vector, query);
}

/**
 * 원래 질문으로 다시 검색했을 때 파편의 자리.
 *
 * @param {import("../processors/MemoryRecaller.js").MemoryRecaller} recaller
 * @param {Object} asked 적어 둔 recall 인자
 * @param {string} fragmentId
 * @param {number} top 앞에서 몇 건을 비교할지
 * @returns {Promise<{ rank: number|null, nearer: number }>} rank는 1부터 센 순위이고 결과와 후보에 모두 없으면 null이다.
 *   nearer는 이 파편을 뺀 앞의 top건 가운데 질문과의 유사도가 이 파편 이상인 수다
 */
export async function placeForQuestion(recaller, asked, fragmentId, top) {
  const { query, search } = recaller.replay(asked);
  const result = await search();
  const rankIn = list => list.findIndex(item => item.id === fragmentId) + 1;
  const ahead  = result.fragments.filter(item => item.id !== fragmentId).slice(0, top).map(item => item.id);
  const found  = await loadRankSimilarities(await queryVector(rankingQueryText(query)), [fragmentId, ...ahead], query);
  const own    = found.get(fragmentId) ?? 0;
  return {
    rank  : rankIn(result.fragments) || rankIn(result._rankedPool ?? []) || null,
    nearer: ahead.filter(id => (found.get(id) ?? 0) >= own).length
  };
}
