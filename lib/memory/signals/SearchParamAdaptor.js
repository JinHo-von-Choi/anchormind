/**
 * SearchParamAdaptor -- key_id x query_type x hour x 임베딩 모델별 검색 파라미터 온라인 학습
 *
 * 작성자: 최진호
 * 작성일: 2026-04-07
 *
 * 적응 규칙 (DB-level 원자적 계산):
 *   avg_result_count < 1  -> min_similarity -= 0.01 (더 관대하게)
 *   avg_result_count > 8  -> min_similarity += 0.01 (더 엄격하게)
 *   1 <= avg <= 8         -> 변경 없음 (적정 범위)
 *   sample_count < MIN_SAMPLE(50) -> 기본값 사용 (학습 미적용)
 *   범위 제한: [하한, 0.60]. 기본값과 하한은 임베딩 모델별 보정(semanticThresholds)을 따르고,
 *   보정이 없는 모델은 기본값 semanticSearch.minSimilarity, 하한 0.10이다. 하한보다 낮게 학습된 행은
 *   읽을 때 하한으로 올린다. 유사도 값의 대역이 모델마다 달라 학습값은 모델별로 저장하고 현재 모델의 행만 쓴다.
 *
 * 동시성 안전: recordOutcome은 SELECT 없이 단일 UPSERT로 원자적 처리.
 */

import { getPrimaryPool } from "../../tools/db.js";
import { logWarn }        from "../../logger.js";
import { normalizeKeyId } from "../keyId.js";
import { EMBEDDING_MODEL, recallMinSimCeil, recallMinSimFloor } from "../../config.js";
import { semanticThresholds } from "../read/SemanticThresholds.js";
import { SCHEMA } from "../schema.js";

const MIN_SAMPLE  = 50;
const CLAMP_MAX   = 0.60;

/** 학습값을 나눠 담는 모델 이름 */
const modelName = () => EMBEDDING_MODEL ?? "";

const _normalizeKeyId = (keyId) => normalizeKeyId(keyId, { mode: 'search' });

export class SearchParamAdaptor {
  /**
   * 주어진 컨텍스트에 맞는 minSimilarity를 반환한다.
   * sample_count < MIN_SAMPLE이면 항상 모델 기본값(semanticThresholds)을 반환한다. 학습값과 기본값은 모델 하한 아래로 내려가지 않는다.
   */
  async getMinSimilarity(keyId, queryType, hour) {
    /** 옵트인 ENV: MEMENTO_RECALL_MIN_SIM_FLOOR가 설정되면 adaptor 학습값과 무관하게 하한을 강제한다. */
    const floorRaw  = recallMinSimFloor();
    const applyFloor = (v) => Number.isFinite(floorRaw) ? Math.max(floorRaw, v) : v;
    /** 옵트인 ENV: MEMENTO_RECALL_MIN_SIM_CEIL이 설정되면 학습값의 상한을 강제한다.
     *  recordOutcome이 받는 결과 건수는 L1/L2/L3/lexical 병합 건수라 평균이 8을 넘기 쉽고,
     *  학습값이 CLAMP_MAX(0.60)에 고착될 수 있다. 하한과 함께 있으면 하한이 우선한다. */
    const ceilRaw   = recallMinSimCeil();
    const applyCeil = (v) => ceilRaw !== null ? Math.min(ceilRaw, v) : v;
    const { minSimilarity: defaultSim, floor } = semanticThresholds();
    const applyBounds = (v) => applyFloor(applyCeil(Math.max(floor, v)));

    try {
      const pool = getPrimaryPool();
      if (!pool) return applyBounds(defaultSim);

      const { rows } = await pool.query(
        `SELECT min_similarity, sample_count
           FROM ${SCHEMA}.search_param_thresholds
          WHERE key_id = $1
            AND query_type = $2
            AND hour_bucket IN ($3, -1)
            AND embedding_model = $4
          ORDER BY hour_bucket DESC
          LIMIT 1`,
        [_normalizeKeyId(keyId), queryType, hour, modelName()]
      );

      if (rows.length === 0 || rows[0].sample_count < MIN_SAMPLE) {
        return applyBounds(defaultSim);
      }

      return applyBounds(rows[0].min_similarity);

    } catch (err) {
      logWarn(`[SearchParamAdaptor] getMinSimilarity failed: ${err.message}`);
      return applyBounds(defaultSim);
    }
  }

  /**
   * 검색 결과 건수를 기록하고 min_similarity를 원자적으로 갱신한다.
   * fire-and-forget -- SELECT 없이 단일 UPSERT로 원자적 처리.
   */
  async recordOutcome(keyId, queryType, hour, resultCount) {
    try {
      const pool = getPrimaryPool();
      if (!pool) return;

      const spt = `${SCHEMA}.search_param_thresholds`;
      const { minSimilarity: defaultSim, floor } = semanticThresholds();

      await pool.query(
        `INSERT INTO ${spt}
                (key_id, query_type, hour_bucket, min_similarity, sample_count, total_result_count, embedding_model)
         VALUES ($1, $2, $3, $4, 1, $5, $6)
         ON CONFLICT (key_id, query_type, hour_bucket, embedding_model) DO UPDATE SET
           sample_count       = ${spt}.sample_count + 1,
           total_result_count = ${spt}.total_result_count + EXCLUDED.total_result_count,
           min_similarity     = CASE
             WHEN ${spt}.sample_count + 1 >= ${MIN_SAMPLE} THEN
               CASE
                 WHEN (${spt}.total_result_count + EXCLUDED.total_result_count)::float
                      / (${spt}.sample_count + 1) < 1.0
                   THEN GREATEST(${Number(floor)}, ${spt}.min_similarity - 0.01)
                 WHEN (${spt}.total_result_count + EXCLUDED.total_result_count)::float
                      / (${spt}.sample_count + 1) > 8.0
                   THEN LEAST(${CLAMP_MAX}, ${spt}.min_similarity + 0.01)
                 ELSE ${spt}.min_similarity
               END
             ELSE ${spt}.min_similarity
           END,
           updated_at = NOW()`,
        [_normalizeKeyId(keyId), queryType, hour, defaultSim, resultCount, modelName()]
      );

    } catch (err) {
      logWarn(`[SearchParamAdaptor] recordOutcome failed: ${err.message}`);
    }
  }
}

/** 싱글톤 (서버 수명 동안 공유) */
let _instance = null;
export function getSearchParamAdaptor() {
  if (!_instance) _instance = new SearchParamAdaptor();
  return _instance;
}

/** 테스트 전용: 싱글톤 초기화 */
export function _resetForTesting() {
  _instance = null;
}
