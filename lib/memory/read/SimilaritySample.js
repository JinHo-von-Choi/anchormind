/**
 * SimilaritySample - 저장된 파편 표본으로 유사도의 기준을 잡는다
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 코사인 값이 몰리는 대역은 임베딩 모델과 글의 종류에 따라 다르다. multilingual-e5-small은 무관한 글끼리도 0.8을 넘고
 * bge-m3는 0.3 부근이다. 값을 그대로 순위 점수에 넣으면 대역이 좁은 모델에서는 유사도 차이가 중요도와 최근성에 묻힌다.
 * 그래서 검색하는 범위(키)의 파편을 무작위로 골라 두고, 거기서 기준을 구한다.
 *
 * - queryRankBand: 질의와 표본의 유사도에서 중앙값 m과 상위 1% 값 p99를 구해 [m, m + 2 × (p99 − m)]을 돌려준다. 이 구간이
 *   순위 점수에서 0~1이 된다(SemanticThresholds.rankingSimilarity). 무관한 글은 0 부근, 상위 1%는 0.5다. 후보의 최고
 *   유사도가 위쪽 끝보다 높으면 그 값까지 넓힌다(RankSimilarity.widenToTop).
 * - pairSimilarityFloor: 표본끼리의 유사도 상위 1% 값과 정해 둔 기준 가운데 큰 쪽. 파편끼리 비교하는 곳(충돌 경고, 자동
 *   링크)이 무관한 파편을 비슷하다고 보지 않게 한다.
 *
 * 질의와 파편의 유사도는 파편끼리의 유사도와 대역이 달라 두 기준을 따로 구한다. 표본은 범위마다 SAMPLE_SIZE개를 메모리에
 * 두고 한 시간마다 새로 뽑는다. 파편이 아직 적은 범위는 저장할수록 표본이 달라지므로 더 자주 읽는다.
 */

import { randomBytes }          from "node:crypto";
import { queryWithAgentVector } from "../../tools/db.js";
import { logWarn }              from "../../logger.js";
import { EMBEDDING_ENABLED }    from "../../config.js";
import { SCHEMA }               from "../schema.js";
import { keyScopeClause }       from "../keyScope.js";
import { semanticThresholds }   from "./SemanticThresholds.js";

/** 범위마다 메모리에 두는 파편 수. 골드셋과 대화 기록에서 30개와 200개의 순위가 1%p 안팎으로 같았다. */
export const SAMPLE_SIZE = 100;
/** 이보다 적으면 기준을 구하지 않는다 */
export const SAMPLE_MIN = 30;
/** p99와 중앙값의 차이로 인정하는 최솟값. 거의 같은 글만 있는 범위에서 구간이 0으로 줄지 않게 한다. */
const SPREAD_MIN    = 0.01;
/** 표본을 다시 읽는 간격: 다 찬 표본, 덜 찬 표본, 파편이 모자라 만들지 못한 표본 */
const TTL_FULL_MS    = 60 * 60 * 1000;
const TTL_PARTIAL_MS = 60 * 1000;
const TTL_EMPTY_MS   = 5 * 1000;
/** 메모리에 두는 범위 수. 1024차원이면 범위 하나가 약 0.4MB다. */
const MAX_SCOPES    = 64;

/** 범위 이름 → { sample, loadedAt, loading } (오래 쓰지 않은 것부터 지운다) */
const scopes = new Map();

/** 시험용: 저장해 둔 표본을 모두 지운다 */
export function resetSimilaritySamples() {
  scopes.clear();
}

/** 단위 길이로 맞춘 사본. 길이가 0이면 null */
function unitVector(values) {
  let norm = 0;
  for (const v of values) norm += v * v;
  if (!(norm > 0)) return null;
  const scale = 1 / Math.sqrt(norm);
  return Float32Array.from(values, v => v * scale);
}

function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/** 정렬된 값의 분위수(선형 보간) */
function quantile(sorted, q) {
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/**
 * 벡터 배열로 표본을 만든다. 차원이 첫 벡터와 다른 것은 뺀다.
 *
 * @param {Array<ArrayLike<number>>} vectors
 * @returns {{vectors: Float32Array[], dims: number, pairP99?: number}|null} SAMPLE_MIN보다 적으면 null
 */
export function buildSample(vectors) {
  const units = vectors.map(unitVector).filter(Boolean);
  const dims  = units[0]?.length ?? 0;
  const same  = units.filter(v => v.length === dims);
  return same.length >= SAMPLE_MIN ? { vectors: same, dims } : null;
}

/**
 * 질의 벡터와 표본의 유사도로 구한 순위용 구간.
 *
 * @param {ArrayLike<number>} vec
 * @param {{vectors: Float32Array[], dims: number}|null} sample
 * @returns {[number, number]|null}
 */
export function bandFromSample(vec, sample) {
  if (!sample || vec?.length !== sample.dims) return null;
  const unit = unitVector(vec);
  if (!unit) return null;
  const sims   = Float64Array.from(sample.vectors, v => dot(unit, v)).sort();
  const median = quantile(sims, 0.5);
  return [median, median + 2 * Math.max(SPREAD_MIN, quantile(sims, 0.99) - median)];
}

/** 표본끼리의 유사도 상위 1% 값. 한 번 구하면 표본에 적어 둔다. */
export function pairP99(sample) {
  if (sample.pairP99 === undefined) {
    const sims = [];
    for (let i = 0; i < sample.vectors.length; i++) {
      for (let j = i + 1; j < sample.vectors.length; j++) sims.push(dot(sample.vectors[i], sample.vectors[j]));
    }
    sample.pairP99 = quantile(Float64Array.from(sims).sort(), 0.99);
  }
  return sample.pairP99;
}

/** 파편 id는 무작위 16진수라, 무작위 위치부터 id 순으로 읽으면 무작위 표본이 된다 */
async function readVectors(scope, comparison, start, limit) {
  const params    = [start, limit];
  const keyClause = keyScopeClause(params, "key_id", scope);
  const { rows }  = await queryWithAgentVector(scope.agentId,
    `SELECT embedding::text AS vector
       FROM ${SCHEMA}.fragments
      WHERE id ${comparison} $1 AND embedding IS NOT NULL AND valid_to IS NULL${keyClause}
      ORDER BY id
      LIMIT $2`,
    params
  );
  return rows.map(row => JSON.parse(row.vector));
}

async function loadSample(scope) {
  const start   = `frag-${randomBytes(8).toString("hex")}`;
  const vectors = await readVectors(scope, ">=", start, SAMPLE_SIZE);
  if (vectors.length < SAMPLE_SIZE) vectors.push(...await readVectors(scope, "<", start, SAMPLE_SIZE - vectors.length));
  return buildSample(vectors);
}

/** 검색 질의의 키(스칼라 또는 [키, ...그룹 키])를 표본 범위로 바꾼다 */
function scopeOf({ keyId = null, agentId } = {}) {
  const keys = Array.isArray(keyId) ? keyId : [];
  return { keyId: Array.isArray(keyId) ? keyId[0] ?? null : keyId, groupKeyIds: keys, agentId: agentId || "default" };
}

/** 표본을 다시 읽을 때까지 두는 시간(ms) */
function lifetimeOf(sample) {
  if (!sample) return TTL_EMPTY_MS;
  return sample.vectors.length < SAMPLE_SIZE ? TTL_PARTIAL_MS : TTL_FULL_MS;
}

/**
 * 범위의 표본. 표본이 없으면 읽을 때까지 기다리고, 시간이 지난 표본은 그대로 돌려주면서 뒤에서 새로 읽는다.
 *
 * @param {{keyId?: string|string[]|null, agentId?: string}} query
 * @param {(scope: Object) => Promise<Object|null>} [load] 시험용 대체 함수
 * @returns {Promise<{vectors: Float32Array[], dims: number}|null>}
 */
export async function similaritySample(query, load = loadSample) {
  if (!EMBEDDING_ENABLED && load === loadSample) return null;
  const scope = scopeOf(query);
  const name  = scope.groupKeyIds.length > 0 ? [...scope.groupKeyIds].sort().join(",") : scope.keyId ?? "";
  const entry = scopes.get(name) ?? { sample: null, loadedAt: 0, loading: null };
  scopes.delete(name);
  scopes.set(name, entry);
  if (scopes.size > MAX_SCOPES) scopes.delete(scopes.keys().next().value);

  if (Date.now() - entry.loadedAt < lifetimeOf(entry.sample)) return entry.sample;
  entry.loading ??= load(scope)
    .then(sample => { entry.sample = sample; entry.loadedAt = Date.now(); })
    .catch(err => { logWarn(`[SimilaritySample] 표본 조회 실패: ${err.message}`); })
    .finally(() => { entry.loading = null; });
  if (!entry.sample) await entry.loading;
  return entry.sample;
}

/**
 * 이 질의의 순위용 구간. 표본이 모자라면 모델 항목의 rankBand이고, 그것도 없으면 null(유사도를 펴지 않는다)이다.
 *
 * @param {ArrayLike<number>|null} vec 질의 벡터
 * @param {{keyId?: string|string[]|null, agentId?: string}} query
 * @returns {Promise<[number, number]|null>}
 */
export async function queryRankBand(vec, query) {
  const band = vec ? bandFromSample(vec, await similaritySample(query)) : null;
  return band ?? semanticThresholds().rankBand;
}

/**
 * 파편끼리 비교할 때 쓸 유사도 기준. 정해 둔 기준과, 이 범위의 파편을 무작위로 짝지은 유사도의 상위 1% 값 가운데 큰 쪽이다.
 * 파편이 모자라 표본이 없으면 상위 1% 값 대신 모델 항목의 pairFloor를 쓴다.
 *
 * @param {number} base 정해 둔 기준
 * @param {{keyId?: string|string[]|null, agentId?: string}} query
 * @returns {Promise<number>}
 */
export async function pairSimilarityFloor(base, query) {
  const sample = await similaritySample(query);
  return Math.max(base, sample ? pairP99(sample) : semanticThresholds().pairFloor);
}

/**
 * 질의와 관련 있다고 볼 유사도의 하한. 이 범위의 무작위 파편 상위 1% 값이며, 순위용 구간의 가운데와 같다. 표본도 모델
 * 항목의 구간도 없으면 의미 검색의 하한을 쓴다.
 *
 * @param {ArrayLike<number>} vec 질의 벡터
 * @param {{keyId?: string|string[]|null, agentId?: string}} query
 * @returns {Promise<number>}
 */
export async function relatedFloor(vec, query) {
  const band = await queryRankBand(vec, query);
  return band ? (band[0] + band[1]) / 2 : semanticThresholds().minSimilarity;
}
