/**
 * SearchEventAnalyzer — 검색 이벤트 관측성 분석
 *
 * L1 miss rate, 필터 분포, 경로별 관련성 집계를 제공하는
 * 순수 함수 + DB 집계 쿼리 모듈.
 *
 * 작성자: 최진호
 * 작성일: 2026-03-25
 */

import { getPrimaryPool } from "../../tools/db.js";
import { SCHEMA } from "../schema.js";
import { QUALITY_EXCLUDE_KEY_IDS } from "../../config.js";

/**
 * 품질 집계에서 뺄 키 조건. 목록이 비어 있으면 빈 문자열이다. key_id가 없는 검색(마스터)은 언제나 센다.
 *
 * @param {string} column search_events의 key_id 열 이름(별칭 포함)
 * @param {number} position 키 목록을 바인딩할 자리표시자 번호
 * @param {string[]} excluded
 * @returns {string}
 */
function excludedKeysClause(column, position, excluded) {
  return excluded.length === 0 ? "" : `AND (${column} IS NULL OR ${column} <> ALL($${position}::text[]))`;
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Pure functions                                                              */
/* ─────────────────────────────────────────────────────────────────────────── */

/**
 * L1 캐시 miss rate를 계산한다.
 *
 * @param {Array<{ l1_is_fallback: boolean }>} rows
 * @returns {number|null} 0~1 사이의 miss rate, 빈 배열이면 null
 */
export function computeL1MissRate(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null;

  const fallbackCount = rows.filter(r => r.l1_is_fallback === true).length;
  const rate          = fallbackCount / rows.length;

  return parseFloat(rate.toFixed(4));
}

/**
 * filter_keys 배열에 등장하는 각 키의 사용 빈도를 집계한다.
 *
 * @param {Array<{ filter_keys: string[]|null|undefined }>} rows
 * @returns {Object<string, number>} 키별 카운트 맵
 */
export function computeFilterDistribution(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return {};

  /** @type {Object<string, number>} */
  const dist = {};

  for (const row of rows) {
    const keys = row?.filter_keys;
    if (!Array.isArray(keys) || keys.length === 0) continue;

    for (const key of keys) {
      if (key == null || key === "") continue;
      dist[key] = (dist[key] ?? 0) + 1;
    }
  }

  return dist;
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  DB analytics                                                                */
/* ─────────────────────────────────────────────────────────────────────────── */

/**
 * 지정 기간의 검색 이벤트 관측성 데이터를 집계하여 반환한다.
 *
 * 내부적으로 3개의 병렬 쿼리를 실행한다:
 *  - overview       : 전체 집계 (총 검색 수, avg latency, RRF/L3 비율 등)
 *  - path_relevance : query_type × used_rrf 별 관련성 피드백 집계
 *  - filter_distribution : unnest(filter_keys) 별 사용 빈도
 *
 * @param {number} [windowDays=30] 집계 기간 (일 단위)
 * @returns {Promise<object|null>}
 */
export async function getSearchObservability(windowDays = 30, excluded = QUALITY_EXCLUDE_KEY_IDS) {
  const pool = getPrimaryPool();
  if (!pool) return null;
  const params = excluded.length === 0 ? [windowDays] : [windowDays, [...excluded]];

  const SQL_OVERVIEW = `
    SELECT
      count(*)::int                                        AS total_searches,
      count(*) FILTER (WHERE l1_is_fallback)::int         AS l1_fallback_count,
      avg(result_count)::real                             AS avg_result_count,
      avg(latency_ms)::real                               AS avg_latency_ms,
      count(*) FILTER (WHERE used_rrf)::int               AS rrf_count,
      count(*) FILTER (WHERE l3_count > 0)::int           AS l3_used_count
    FROM ${SCHEMA}.search_events
    WHERE created_at > NOW() - ($1 || ' days')::INTERVAL
      ${excludedKeysClause("key_id", 2, excluded)}
  `;

  const SQL_PATH_RELEVANCE = `
    SELECT
      se.query_type, se.used_rrf,
      count(*)::int                                           AS search_count,
      count(tf.id) FILTER (WHERE tf.irrelevance_reason IS DISTINCT FROM 'not_needed')::int AS feedback_count,
      count(*) FILTER (WHERE tf.relevant = true)::int        AS relevant_count,
      count(*) FILTER (WHERE tf.sufficient = true AND tf.irrelevance_reason IS DISTINCT FROM 'not_needed')::int AS sufficient_count
    FROM ${SCHEMA}.search_events se
    LEFT JOIN ${SCHEMA}.tool_feedback tf ON tf.search_event_id = se.id
    WHERE se.created_at > NOW() - ($1 || ' days')::INTERVAL
      ${excludedKeysClause("se.key_id", 2, excluded)}
    GROUP BY se.query_type, se.used_rrf
    ORDER BY search_count DESC
  `;

  const SQL_FILTER_DIST = `
    SELECT
      unnest(filter_keys) AS filter_key,
      count(*)::int       AS usage_count
    FROM ${SCHEMA}.search_events
    WHERE created_at > NOW() - ($1 || ' days')::INTERVAL
      AND filter_keys IS NOT NULL
      AND array_length(filter_keys, 1) > 0
      ${excludedKeysClause("key_id", 2, excluded)}
    GROUP BY filter_key
    ORDER BY usage_count DESC
  `;

  try {
    const [overview, pathRelevance, filterDist] = await Promise.all([
      pool.query(SQL_OVERVIEW,       params),
      pool.query(SQL_PATH_RELEVANCE, params),
      pool.query(SQL_FILTER_DIST,    params),
    ]);

    const row            = overview.rows[0] ?? {};
    const totalSearches  = row.total_searches   ?? 0;
    const l1FallbackCnt  = row.l1_fallback_count ?? 0;
    const l3UsedCnt      = row.l3_used_count     ?? 0;
    const rrfCnt         = row.rrf_count         ?? 0;

    const l1MissRate   = totalSearches > 0 ? parseFloat((l1FallbackCnt / totalSearches).toFixed(4)) : null;
    const l3UsageRate  = totalSearches > 0 ? parseFloat((l3UsedCnt     / totalSearches).toFixed(4)) : null;
    const rrfUsageRate = totalSearches > 0 ? parseFloat((rrfCnt        / totalSearches).toFixed(4)) : null;

    const avgResultCount  = row.avg_result_count != null ? parseFloat(parseFloat(row.avg_result_count).toFixed(1))  : null;
    const avgLatencyMs    = row.avg_latency_ms   != null ? parseFloat(parseFloat(row.avg_latency_ms).toFixed(1))    : null;

    return {
      window_days       : windowDays,
      total_searches    : totalSearches,
      l1_miss_rate      : l1MissRate,
      l3_usage_rate     : l3UsageRate,
      rrf_usage_rate    : rrfUsageRate,
      avg_result_count  : avgResultCount,
      avg_latency_ms    : avgLatencyMs,
      path_relevance    : pathRelevance.rows,
      filter_distribution: filterDist.rows
    };
  // 측정 불가를 null 값으로 응답에 드러낸다
  } catch {
    return null;
  }
}

/** getPathPerformance가 돌려주는 경로 조합 수 상한 */
const PATH_PERFORMANCE_LIMIT = 20;

/**
 * 검색 경로별 레이어 레이턴시 성능을 집계하여 반환한다.
 *
 * 계층 경로 × used_rrf 조합별로 총 검색 횟수, 평균 전체/레이어별 레이턴시,
 * 평균 결과 수를 집계한다. search_path의 계층별 결과 건수(`L2:167`의 `:167`)는 지우고 묶는다.
 * 건수까지 묶으면 조합이 검색마다 달라져 수만 행이 된다. 검색 수 상위 PATH_PERFORMANCE_LIMIT개만 돌려준다.
 * migration-020 이후 수집된 데이터만 유효하다.
 *
 * @param {number} [days=7] 집계 기간 (일 단위)
 * @returns {Promise<Array<object>|null>}
 */
export async function getPathPerformance(days = 7, excluded = QUALITY_EXCLUDE_KEY_IDS) {
  const pool = getPrimaryPool();
  if (!pool) return null;

  const SQL = `
    SELECT
      regexp_replace(search_path, ':[0-9]+', '', 'g') AS search_path,
      used_rrf,
      COUNT(*)::int                             AS search_count,
      ROUND(AVG(latency_ms)::numeric, 1)        AS avg_latency_ms,
      ROUND(AVG(result_count)::numeric, 1)      AS avg_result_count,
      ROUND(AVG(l1_latency_ms)::numeric, 1)     AS avg_l1_ms,
      ROUND(AVG(l2_latency_ms)::numeric, 1)     AS avg_l2_ms,
      ROUND(AVG(l3_latency_ms)::numeric, 1)     AS avg_l3_ms
    FROM ${SCHEMA}.search_events
    WHERE created_at > NOW() - INTERVAL '1 day' * $1
      ${excludedKeysClause("key_id", 3, excluded)}
    GROUP BY 1, used_rrf
    ORDER BY search_count DESC
    LIMIT $2
  `;

  try {
    const params = excluded.length === 0 ? [days, PATH_PERFORMANCE_LIMIT] : [days, PATH_PERFORMANCE_LIMIT, [...excluded]];
    const { rows } = await pool.query(SQL, params);
    return rows;
  // 측정 불가를 null 값으로 응답에 드러낸다
  } catch {
    return null;
  }
}
