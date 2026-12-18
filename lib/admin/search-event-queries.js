/**
 * 관리 API의 검색 기록 조회
 *
 * 작성자: 최진호
 * 작성일: 2026-12-06
 *
 * GET /search-events의 기간 요약과 GET /search-events/recent의 최근 기록 목록을 읽는다.
 * 라우팅은 admin-memory.js의 handleSearchEvents가 맡는다.
 */

import { getPrimaryPool }   from "../tools/db.js";
import { logError }         from "../logger.js";
import { SCHEMA }           from "../memory/schema.js";
import { adminScopeOf, requireFullScope } from "./AdminAuthz.js";
import { scopePredicate }   from "./ScopeFilter.js";
import { selectedKeySql, selectedKeyConditions } from "./admin-key-filter.js";

/** 최근 검색 기록 목록의 기본·최대 조회 기간(일)과 쪽 크기 */
const RECENT_SEARCH_DAYS      = Object.freeze({ default: 7, max: 30 });
const RECENT_SEARCH_PAGE_SIZE = Object.freeze({ default: 50, max: 200 });

/** cursor에 싣는 created_at 형식. 마이크로초까지 남겨야 같은 밀리초 안의 행을 건너뛰지 않는다. */
const RECENT_CURSOR_AT = `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const RECENT_CURSOR_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/**
 * 최근 검색 기록 목록의 cursor를 푼다. 형식은 "<created_at UTC 마이크로초>|<id>"를 base64url로 감싼 값이다.
 *
 * @param {string|null} raw
 * @returns {{ createdAt: string, id: string }|null|undefined} 형식이 틀리면 undefined, 없으면 null
 */
function decodeRecentCursor(raw) {
  if (raw == null || raw === "") return null;
  const [createdAt, id] = Buffer.from(raw, "base64url").toString("utf8").split("|");
  if (!RECENT_CURSOR_AT_PATTERN.test(createdAt ?? "") || !/^\d+$/.test(id ?? "")) return undefined;
  return { createdAt, id };
}

/**
 * 범위 안의 정수 질의 인자. 없으면 기본값, 형식이 틀리거나 범위 밖이면 null이다.
 *
 * @param {string|null} raw
 * @param {{ default: number, max: number }} bounds
 * @returns {number|null}
 */
function boundedInt(raw, bounds) {
  if (raw == null || raw === "") return bounds.default;
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return value >= 1 && value <= bounds.max ? value : null;
}

/**
 * GET /search-events/recent?key_ids=&days=7&limit=50&cursor= — 최근 검색 기록을 시간 역순으로 돌려준다.
 * 키 검색은 idx_se_key_created(key_id, created_at DESC) 색인을 쓴다. 질의 본문은 돌려주지 않는다.
 * @returns {Promise<boolean>}
 */
export async function handleRecentSearchEvents(req, res, url) {
  if (!requireFullScope(req, res)) return true;
  const days   = boundedInt(url.searchParams.get("days"), RECENT_SEARCH_DAYS);
  const limit  = boundedInt(url.searchParams.get("limit"), RECENT_SEARCH_PAGE_SIZE);
  const cursor = decodeRecentCursor(url.searchParams.get("cursor"));
  if (days === null || limit === null || cursor === undefined) {
    res.statusCode = 400;
    res.end(JSON.stringify({
      error: `days must be 1-${RECENT_SEARCH_DAYS.max}, limit 1-${RECENT_SEARCH_PAGE_SIZE.max}, and cursor a value from nextCursor`
    }));
    return true;
  }
  try {
    const params    = [days];
    const keySql    = await selectedKeySql(getPrimaryPool(), url, params);
    let   cursorSql = "";
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      cursorSql = ` AND (created_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::bigint)`;
    }
    params.push(limit + 1);
    const { rows } = await getPrimaryPool().query(
      `SELECT id, key_id, created_at, result_count, search_path, latency_ms, query_type,
              ${RECENT_CURSOR_AT} AS cursor_at
         FROM ${SCHEMA}.search_events
        WHERE created_at > NOW() - ($1 || ' days')::INTERVAL${keySql}${cursorSql}
          AND ${scopePredicate(params, null, adminScopeOf(req))}
        ORDER BY created_at DESC, id DESC
        LIMIT $${params.length}`,
      params
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    res.statusCode = 200;
    res.end(JSON.stringify({
      events    : page.map(({ cursor_at: _cursorAt, ...event }) => event),
      nextCursor: rows.length > limit
        ? Buffer.from(`${last.cursor_at}|${last.id}`, "utf8").toString("base64url")
        : null
    }));
  } catch (err) {
    logError("[Admin] GET /search-events/recent error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}

/** 조건 목록을 WHERE 절 뒤에 바로 붙이는 문자열로 잇는다. */
function andAll(conditions) {
  return conditions.map((c) => ` AND ${c}`).join("");
}

/** 최근 days일 검색 수, 결과 수, 지연과 피드백 받은 검색 수를 읽는다. keyIds는 selectedKeyIds의 결과다. */
export async function querySearchEventSummary(req, days, keyIds) {
  const pool      = getPrimaryPool();
  const params    = [days];
  const keyFilter = andAll(selectedKeyConditions(params, "key_id", keyIds));
  const { rows: [summary] } = await pool.query(
    `SELECT COUNT(*)::int                                  AS total_searches,
            COALESCE(AVG(result_count), 0)::numeric(10,2)  AS avg_result_count,
            COUNT(*) FILTER (WHERE result_count = 0)::int  AS zero_hit_count,
            PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY latency_ms) AS p50_latency_ms,
            PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95_latency_ms
       FROM ${SCHEMA}.search_events
      WHERE created_at > NOW() - ($1 || ' days')::INTERVAL${keyFilter} AND ${scopePredicate(params, null, adminScopeOf(req))}`,
    params
  );

  const feedbackParams    = [days];
  const feedbackKeyFilter = andAll(selectedKeyConditions(feedbackParams, "event.key_id", keyIds));
  const { rows: [feedback] } = await pool.query(
    `SELECT COUNT(DISTINCT feedback.search_event_id)::int AS feedback_count
       FROM ${SCHEMA}.tool_feedback feedback
       JOIN ${SCHEMA}.search_events event ON event.id = feedback.search_event_id
      WHERE event.created_at > NOW() - ($1 || ' days')::INTERVAL${feedbackKeyFilter}
        AND ${scopePredicate(feedbackParams, null, adminScopeOf(req))}`,
    feedbackParams
  );
  return { summary, feedback };
}

/** 검색 이벤트 요약 응답. 검색이 0건이면 비율은 null이다. */
export function searchEventSummaryBody(days, summary, feedback) {
  const total = summary.total_searches ?? 0;
  const ratio = (count) => total > 0 ? parseFloat((count / total).toFixed(4)) : null;
  const ms    = (value) => value == null ? null : Math.round(Number(value));
  return {
    windowDays    : days,
    totalSearches : total,
    avgResultCount: parseFloat(summary.avg_result_count ?? 0),
    p50LatencyMs  : ms(summary.p50_latency_ms),
    p95LatencyMs  : ms(summary.p95_latency_ms),
    feedbackRate  : ratio(feedback.feedback_count ?? 0),
    zeroHitRate   : ratio(summary.zero_hit_count),
    keyScopeNote  : null
  };
}
