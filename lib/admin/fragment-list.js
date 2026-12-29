import { getPrimaryPool } from "../tools/db.js";
import { queryScoped, ROW_SUBJECT } from "../tools/row-scope.js";
import { SCHEMA } from "../memory/schema.js";
import { deterministicOrderBy } from "../memory/read/DeterministicRanking.js";
import { adminFragmentListDuration } from "../metrics.js";
import { logError } from "../logger.js";
import { adminScopeOf } from "./AdminAuthz.js";
import { scopePredicate } from "./ScopeFilter.js";
import { buildFragmentFilters, FragmentFilterError } from "./fragment-filters.js";
import { sessionHandle } from "../logging/session-handle.js";
import {
  decodeFragmentListCursor, encodeFragmentListCursor, fragmentListAfter, fragmentListContext, fragmentListCursorEnabled
} from "./fragment-list-cursor.js";

/** 목록 detail=true 시 추가하는 파편 확장 컬럼 (기본 SELECT의 access_count 제외) */
const DETAIL_COLUMNS =
  "assertion_status, ttl_tier, is_anchor, case_id, accessed_at, valid_to, affect, workspace, workspace_source, " +
  "session_id, observed_client, review_state, " +
  `(SELECT tr.kind FROM ${SCHEMA}.fragment_trash tr WHERE tr.fragment_id = fragments.id) AS trash_kind, ` +
  `(SELECT jsonb_build_object('job_id', tr.job_id, 'trashed_by', tr.trashed_by, 'trashed_at', tr.trashed_at, 'purge_after', tr.purge_after)
      FROM ${SCHEMA}.fragment_trash tr WHERE tr.fragment_id = fragments.id) AS trash`;

function listOptions(query) {
  const page = Math.max(1, parseInt(query.get("page") || "1", 10) || 1);
  const rawLimit = parseInt(query.get("limit") || "20", 10);
  const limit = Math.min(100, Math.max(1, Number.isNaN(rawLimit) ? 20 : rawLimit));
  const cursor = query.get("cursor");
  const countOnly = query.get("count_only") === "true";
  const includeTotal = cursor === null && query.get("include_total") !== "false";
  return { page, limit, cursor, countOnly, includeTotal, detail: query.get("detail") === "true" };
}

function listQuery(pool, { cursor, countOnly, includeTotal }) {
  const mode = countOnly ? "count_only" : cursor !== null ? "cursor" : includeTotal ? "full" : "page_only";
  return (stage, sql, values) => {
    const end = adminFragmentListDuration.startTimer({ stage, mode });
    return queryScoped(pool, sql, values, ROW_SUBJECT.ADMIN).finally(end);
  };
}

async function countFragments(query, where, params, scope) {
  const values = [...params];
  const { rows } = await query("count",
    `SELECT COUNT(*)::int AS total FROM ${SCHEMA}.fragments ${where} AND ${scopePredicate(values, "workspace", scope)}`,
    values);
  return rows[0]?.total ?? 0;
}

function listItems(query, where, params, scope, { limit, includeTotal, cursor, position, page, detail }) {
  params.push(includeTotal ? limit : limit + 1);
  const limitParam = `$${params.length}`;
  const seekClause = fragmentListAfter(params, position);
  const offsetClause = cursor === null ? ` OFFSET $${params.push((page - 1) * limit)}` : "";
  const columns = detail ? `, ${DETAIL_COLUMNS}` : "";
  const cursorTime = cursor === null ? "" : ", created_at::text AS cursor_time";
  const pageSql = `
    SELECT id, topic, type, key_id, agent_id, LEFT(content, 200) AS content,
           keywords, access_count, importance, created_at${columns}${cursorTime}
      FROM ${SCHEMA}.fragments
     ${where} AND ${scopePredicate(params, "workspace", scope)}${seekClause}
     ${deterministicOrderBy()}
     LIMIT ${limitParam}${offsetClause}`;
  if (!includeTotal) return query("items", pageSql, params);
  // 두 하위 쿼리의 문장 스냅샷은 같다. 빈 페이지도 총계를 돌려준다.
  return query("items", `SELECT p.*, n.total AS total_count
    FROM (SELECT COUNT(*)::int AS total FROM ${SCHEMA}.fragments
           ${where} AND ${scopePredicate(params, "workspace", scope)}) n
    LEFT JOIN LATERAL (${pageSql}) p ON TRUE ${deterministicOrderBy("", "p")}`, params);
}

/** detail=true 응답의 세션 ID를 참조값으로 바꾼다 */
const maskSession = (item) => (item.session_id ? { ...item, session_id: sessionHandle(item.session_id) } : item);

function listBody(rows, options, context) {
  const { cursor, includeTotal, page, limit } = options;
  if (includeTotal) {
    const total = rows[0]?.total_count ?? 0;
    const items = rows.filter(row => row.id !== null).map(({ total_count: _total, ...item }) => maskSession(item));
    return { items, total, page, limit };
  }
  const items = rows.slice(0, limit).map(maskSession);
  const hasMore = rows.length > limit;
  if (cursor === null) return { items, hasMore, page, limit };
  const last = items.at(-1);
  return {
    items: items.map(({ cursor_time: _time, ...item }) => item), hasMore,
    nextCursor: hasMore ? encodeFragmentListCursor(last.cursor_time, last.id, context) : null, limit
  };
}

function reply(res, status, body) {
  res.statusCode = status;
  res.end(JSON.stringify(body));
  return true;
}

/** 관리자 목록의 기존 번호, 빠른 페이지, 총계 및 커서 응답. */
export async function handleFragmentList(req, res, url) {
  try {
    const options = listOptions(url.searchParams);
    const { cursor, countOnly } = options;
    if (cursor !== null && !fragmentListCursorEnabled) return reply(res, 503, { error: "cursor_unavailable" });
    const pool = getPrimaryPool();
    const params = [];
    const filters = await buildFragmentFilters(url, params, pool);
    const where = "WHERE " + filters.join(" AND ");
    const scope = adminScopeOf(req);
    const context = cursor === null ? null : fragmentListContext(filters, params, scope);
    const position = cursor ? decodeFragmentListCursor(cursor, context) : null;
    if ((cursor && !position) || (cursor !== null && countOnly)) return reply(res, 400, { error: "invalid_cursor" });
    const query = listQuery(pool, options);
    if (countOnly) return reply(res, 200, { total: await countFragments(query, where, params, scope) });
    const { rows } = await listItems(query, where, params, scope, { ...options, position });
    return reply(res, 200, listBody(rows, options, context));
  } catch (err) {
    if (err instanceof FragmentFilterError) return reply(res, 400, { error: err.message, field: err.field });
    logError("[Admin] /memory/fragments error:", err);
    return reply(res, 500, { error: "Internal error" });
  }
}
