/**
 * Admin 메모리 운영 핸들러
 *
 * 작성자: 최진호
 * 작성일: 2026-03-27
 */

import { getPrimaryPool }       from "../tools/db.js";
import { getSearchMetrics }     from "../memory/signals/SearchMetrics.js";
import { logError }             from "../logger.js";
import { readJsonBody }         from "../utils.js";
import { ADMIN_BASE }           from "./admin-auth.js";
import { SCHEMA } from "../memory/schema.js";
import { reviveAssignments } from "../memory/link/LinkVisibility.js";
import { deterministicOrderBy } from "../memory/read/DeterministicRanking.js";
import { NOT_WM_ROW } from "../memory/WorkingMemorySql.js";
import { noteAdminAudit }       from "./admin-audit-actions.js";
import { rejectFragmentWrite } from "./fragment-write-rejection.js";
import { findTargetFragment, FRAGMENT_NOT_FOUND, getManager, respondWriteError } from "./fragment-target.js";
import { handleFragmentPatch } from "./fragment-edit.js";
import { revisionSql } from "../memory/write/Revision.js";
import { notInTrashSql } from "../memory/TrashSql.js";
import { workspaceConditions, FragmentFilterError, WORKSPACE_MODES } from "./fragment-filters.js";
import { contentFingerprint }   from "../logging/audit-event.js";
import { adminScopeOf, requireFullScope } from "./AdminAuthz.js";
import { scopePredicate, scopedQuery, linkScopePredicate, WORKSPACE_COLUMN } from "./ScopeFilter.js";
import { selectedKeyConditions, selectedKeyIds, selectedKeySql } from "./admin-key-filter.js";
import { handleRecentSearchEvents, querySearchEventSummary, searchEventSummaryBody } from "./search-event-queries.js";
import { countFragmentHealth, countOpenConflicts, OPEN_CONFLICT_WHERE, STALE_ACCESS_DAYS, FAILED_SEARCH_DAYS } from "./FragmentHealth.js";
import { beginScoped, queryScoped, ROW_SUBJECT } from "../tools/row-scope.js";
import { handleFragmentList } from "./fragment-list.js";
import { sessionHandle } from "../logging/session-handle.js";
import { SEARCH_SIDE_EFFECTS } from "../memory/read/SearchAccessEffects.js";

export { fetchGroupKeyIds } from "./admin-key-filter.js";
export { escapeLike } from "./fragment-filters.js";
export { fragmentPatchAuditDetail } from "./fragment-edit.js";

const MEMORY_PREFIX = `${ADMIN_BASE}/memory`;
const MAX_GRAPH_EDGES = 60000;

/** /memory/graph 노드 상한. 관리 콘솔 슬라이더 최대값(assets/admin/modules/graph.js GRAPH_LIMIT_MAX)과 같다. */
const GRAPH_NODE_LIMIT = 1000;

/** 그래프 노드에 싣는 본문 길이. DB에서 잘라 읽어 긴 본문을 전송하지 않는다 */
const GRAPH_CONTENT_CHARS = 300;

/**
 * /memory/* 핸들러
 * @returns {boolean} 처리 여부
 */
export async function handleMemory(req, res, url) {
  if (!url.pathname.startsWith(MEMORY_PREFIX)) {
    return false;
  }

  const subPath = url.pathname.slice(MEMORY_PREFIX.length);
  const write   = routeMemoryWrite(req, res, url, subPath);
  if (write) return write;

  /** 이하 라우트는 모두 GET 전용 */
  if (req.method !== "GET") {
    return false;
  }
  if (subPath === "/overview")            return handleOverview(req, res, url);
  if (subPath === "/search-events")       return handleMemorySearchEvents(req, res, url);
  if (subPath === "/conflicts")           return handleConflicts(req, res, url);
  if (subPath === "/as-of")               return handleAsOf(req, res, url);
  if (subPath.startsWith("/fragments/"))  return handleFragmentDetail(req, res, url, subPath);
  if (subPath === "/fragments")           return handleFragmentList(req, res, url);
  if (subPath === "/anomalies")           return handleAnomalies(req, res, url);
  if (subPath === "/graph")               return handleGraph(req, res, url);

  return false;
}

/**
 * 충돌 해소와 파편 쓰기·이력 라우트(POST, PATCH, DELETE, GET :id/history). 해당하지 않으면 null이다.
 * @returns {Promise<boolean>|null}
 */
function routeMemoryWrite(req, res, url, subPath) {
  const conflictResolveMatch = subPath.match(/^\/conflicts\/(\d+)\/resolve$/);
  if (conflictResolveMatch && req.method === "POST") {
    return handleConflictResolve(req, res, url, conflictResolveMatch[1]);
  }
  if (subPath === "/fragments" && req.method === "POST") {
    return handleFragmentCreate(req, res);
  }
  const fragPathMatch = subPath.match(/^\/fragments\/([^/]+)(\/history)?$/);
  if (!fragPathMatch) return null;
  const fragId = decodeURIComponent(fragPathMatch[1]);
  if (fragPathMatch[2]) {
    return req.method === "GET" ? handleFragmentHistory(req, res, url, fragId) : null;
  }
  if (req.method === "PATCH")  return handleFragmentPatch(req, res, url, fragId);
  if (req.method === "DELETE") return handleFragmentDelete(req, res, url, fragId);
  return null;
}

/** 조회 라우트 처리기. 응답을 직접 쓴다. */
async function handleOverview(req, res, _url) {
  try {
    const pool        = getPrimaryPool();
    const scope       = adminScopeOf(req);
    const linkParams  = [];

    const [totalR, typeR, topicR, pendingR, supersededR, recentR] = await Promise.all([
      queryScoped(pool, ...scopedQuery(WORKSPACE_COLUMN, scope, (ws) => `SELECT COUNT(*)::int AS total FROM ${SCHEMA}.fragments WHERE ${NOT_WM_ROW} AND ${ws}`), ROW_SUBJECT.ADMIN),
      queryScoped(pool, ...scopedQuery(WORKSPACE_COLUMN, scope, (ws) => `SELECT type, COUNT(*)::int AS count
                    FROM ${SCHEMA}.fragments
                   WHERE ${NOT_WM_ROW} AND ${ws}
                   GROUP BY type ORDER BY count DESC`), ROW_SUBJECT.ADMIN),
      queryScoped(pool, ...scopedQuery(WORKSPACE_COLUMN, scope, (ws) => `SELECT topic, COUNT(*)::int AS count
                    FROM ${SCHEMA}.fragments
                   WHERE topic IS NOT NULL AND ${NOT_WM_ROW} AND ${ws}
                   GROUP BY topic ORDER BY count DESC
                   LIMIT 50`), ROW_SUBJECT.ADMIN),
      queryScoped(pool, ...scopedQuery(WORKSPACE_COLUMN, scope, (ws) => `SELECT COUNT(*)::int AS count
                    FROM ${SCHEMA}.fragments
                   WHERE quality_verified IS NULL AND ${NOT_WM_ROW} AND ${ws}`), ROW_SUBJECT.ADMIN),
      queryScoped(pool, `SELECT COUNT(DISTINCT l.from_id)::int AS count
                    FROM ${SCHEMA}.fragment_links l
                   WHERE l.relation_type = 'superseded_by' AND l.deleted_at IS NULL
                     AND ${linkScopePredicate(linkParams, "l", scope)}`, linkParams, ROW_SUBJECT.ADMIN),
      queryScoped(pool, ...scopedQuery(WORKSPACE_COLUMN, scope, (ws) => `SELECT id, topic, type, agent_id, LEFT(content, 200) AS preview,
                         importance, created_at
                    FROM ${SCHEMA}.fragments
                   WHERE ${NOT_WM_ROW} AND ${ws}
                   ${deterministicOrderBy()}
                   LIMIT 10`), ROW_SUBJECT.ADMIN)
    ]);

    res.statusCode = 200;
    res.end(JSON.stringify({
      totalFragments:  totalR.rows[0]?.total ?? 0,
      byType:          Object.fromEntries(typeR.rows.map(r => [r.type, r.count])),
      byTopic:         topicR.rows.map(r => ({ topic: r.topic, count: r.count })),
      qualityPending:  pendingR.rows[0]?.count ?? 0,
      supersededCount: supersededR.rows[0]?.count ?? 0,
      recentActivity:  recentR.rows
    }));
  } catch (err) {
    logError("[Admin] /memory/overview error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}

/** 조회 라우트 처리기. 응답을 직접 쓴다. */
async function handleMemorySearchEvents(req, res, url) {
  if (!requireFullScope(req, res)) return true;
  try {
    const pool   = getPrimaryPool();
    const rawDay = parseInt(url.searchParams.get("days"), 10);
    const days   = Math.min(365, Math.max(1, Number.isNaN(rawDay) ? 7 : rawDay));
    const scope  = adminScopeOf(req);

    const [summaryR, failedR, feedbackR] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total_searches,
                         COUNT(*) FILTER (WHERE result_count = 0)::int AS zero_result_count
                    FROM ${SCHEMA}.search_events
                   WHERE created_at > NOW() - ($1 || ' days')::INTERVAL AND ${scopePredicate([], null, scope)}`, [days]),
      pool.query(`SELECT id, query_type, result_count, latency_ms, created_at
                    FROM ${SCHEMA}.search_events
                   WHERE result_count = 0
                     AND created_at > NOW() - ($1 || ' days')::INTERVAL AND ${scopePredicate([], null, scope)}
                   ORDER BY created_at DESC
                   LIMIT 10`, [days]),
      pool.query(`SELECT
                    COUNT(*) FILTER (WHERE relevant  = true)::int AS relevant_count,
                    COUNT(*) FILTER (WHERE sufficient = true)::int AS sufficient_count,
                    COUNT(*)::int AS total
                  FROM ${SCHEMA}.tool_feedback
                  WHERE created_at > NOW() - ($1 || ' days')::INTERVAL AND ${scopePredicate([], null, scope)}
                    /* 기억이 필요 없던 작업의 피드백은 검색 품질 판정이 아니다 */
                    AND irrelevance_reason IS DISTINCT FROM 'not_needed'`, [days])
    ]);

    const fb             = feedbackR.rows[0] ?? {};
    const fbTotal        = fb.total ?? 0;
    const avgRelevance   = fbTotal > 0 ? parseFloat(((fb.relevant_count ?? 0) / fbTotal).toFixed(4)) : null;
    const avgSufficiency = fbTotal > 0 ? parseFloat(((fb.sufficient_count ?? 0) / fbTotal).toFixed(4)) : null;

    const metrics       = await getSearchMetrics();
    const searchMetrics = await metrics.getStats();

    const totalSearches = summaryR.rows[0]?.total_searches ?? 0;
    /** 최근 0건 목록은 10건만 싣는다. 비율은 목록 길이가 아니라 전체 0건 수로 계산한다. */
    const failedCount   = summaryR.rows[0]?.zero_result_count ?? 0;

    /** 추가 집계 — 개별 쿼리 실패가 전체 응답을 크래시하지 않도록 allSettled 사용 */
    const [pathDistS, latencyS, topKwS] = await Promise.allSettled([
      pool.query(
        `SELECT search_path, COUNT(*)::int AS cnt
           FROM ${SCHEMA}.search_events
          WHERE created_at > NOW() - ($1 || ' days')::INTERVAL AND ${scopePredicate([], null, scope)}
          GROUP BY search_path
          ORDER BY cnt DESC
          LIMIT 20`,
        [days]
      ),
      pool.query(
        `SELECT
           PERCENTILE_CONT(0.5)  WITHIN GROUP (ORDER BY latency_ms) AS p50,
           PERCENTILE_CONT(0.9)  WITHIN GROUP (ORDER BY latency_ms) AS p90,
           PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY latency_ms) AS p99,
           AVG(latency_ms)::numeric(10,2) AS avg_ms
         FROM ${SCHEMA}.search_events
         WHERE created_at > NOW() - ($1 || ' days')::INTERVAL AND ${scopePredicate([], null, scope)}`,
        [days]
      ),
      pool.query(
        `SELECT kw, COUNT(*)::int AS cnt
           FROM ${SCHEMA}.search_events,
                LATERAL unnest(filter_keys) AS kw
          WHERE created_at > NOW() - ($1 || ' days')::INTERVAL AND ${scopePredicate([], null, scope)}
            AND filter_keys IS NOT NULL
          GROUP BY kw
          ORDER BY cnt DESC
          LIMIT 10`,
        [days]
      )
    ]);

    const pathDistribution = pathDistS.status === "fulfilled" ? pathDistS.value.rows : [];
    const latency          = latencyS.status  === "fulfilled" ? (latencyS.value.rows[0] ?? null) : null;
    const topKeywords      = topKwS.status     === "fulfilled" ? topKwS.value.rows : [];

    res.statusCode = 200;
    res.end(JSON.stringify({
      totalSearches,
      avgRelevance,
      avgSufficiency,
      failedQueries:  failedR.rows,
      searchMetrics,
      pathDistribution,
      latency,
      topKeywords,
      zeroResultRate: totalSearches > 0
        ? parseFloat((failedCount / totalSearches).toFixed(4))
        : null
    }));
  } catch (err) {
    logError("[Admin] /memory/search-events error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}

/** 조회 라우트 처리기. 응답을 직접 쓴다. */
async function handleFragmentDetail(req, res, url, subPath) {
  const fragId = decodeURIComponent(subPath.slice("/fragments/".length));
  if (!fragId || fragId.includes("/")) {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "Not found" }));
    return true;
  }
  try {
    const pool    = getPrimaryPool();
    /** 본체와 연결 파편에 같은 키 조건을 건다. 연결 미리보기에 다른 키의 파편이 섞이지 않게 한다. */
    const keyIds     = await selectedKeyIds(pool, url);
    const params     = [fragId];
    const conditions = ["id = $1", NOT_WM_ROW, ...selectedKeyConditions(params, "key_id", keyIds)];
    const scope      = adminScopeOf(req);
    const fragR = await queryScoped(pool,
      `SELECT id, content, type, topic, keywords, importance, agent_id, key_id,
              (SELECT k.name FROM ${SCHEMA}.api_keys k WHERE k.id = f.key_id) AS key_name,
              case_id, assertion_status, resolution_status, is_anchor,
              created_at, verified_at, valid_to, access_count,
              ttl_tier, accessed_at, affect, workspace, workspace_source, session_id,
              observed_client, observed_device, review_state, support_state,
              (SELECT tr.kind FROM ${SCHEMA}.fragment_trash tr WHERE tr.fragment_id = f.id) AS trash_kind,
              ${revisionSql("f")} AS revision
         FROM ${SCHEMA}.fragments f
        WHERE ${conditions.join(" AND ")} AND ${scopePredicate(params, "workspace", scope)}`,
      params, ROW_SUBJECT.ADMIN
    );
    if (fragR.rows.length === 0) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Not found" }));
      return true;
    }

    const linkParams     = [fragId];
    const linkConditions = ["(l.from_id = $1 OR l.to_id = $1)", ...selectedKeyConditions(linkParams, "f.key_id", keyIds)];
    const linkR      = await queryScoped(pool,
      `SELECT l.relation_type,
              CASE WHEN l.from_id = $1 THEN 'out' ELSE 'in' END AS direction,
              f.id, f.type, f.topic,
              LEFT(f.content, 200) AS preview
         FROM ${SCHEMA}.fragment_links l
         JOIN ${SCHEMA}.fragments f
           ON f.id = CASE WHEN l.from_id = $1 THEN l.to_id ELSE l.from_id END
        WHERE ${linkConditions.join(" AND ")} AND l.deleted_at IS NULL
          AND ${scopePredicate(linkParams, "f.workspace", scope)}
        ORDER BY l.weight DESC, f.id LIMIT 20`,
      linkParams, ROW_SUBJECT.ADMIN
    );

    res.statusCode = 200;
    res.end(JSON.stringify({ fragment: { ...fragR.rows[0], session_id: sessionHandle(fragR.rows[0].session_id) }, links: linkR.rows }));
  } catch (err) {
    logError("[Admin] /memory/fragments/:id error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}

/** 조회 라우트 처리기. 응답을 직접 쓴다. */
async function handleAnomalies(req, res, _url) {
  try {
    const pool  = getPrimaryPool();
    const scope = adminScopeOf(req);

    const [health, failedCountR, failedR, openConflicts] = await Promise.all([
      countFragmentHealth(pool, scope),
      pool.query(...scopedQuery(null, scope, (ws) => `SELECT COUNT(*)::int AS count
                    FROM ${SCHEMA}.search_events
                   WHERE result_count = 0 AND created_at > NOW() - INTERVAL '${FAILED_SEARCH_DAYS} days' AND ${ws}`)),
      pool.query(...scopedQuery(null, scope, (ws) => `SELECT id, query_type, result_count, latency_ms, filter_keys, created_at
                    FROM ${SCHEMA}.search_events
                   WHERE result_count = 0 AND ${ws}
                   ORDER BY created_at DESC
                   LIMIT 10`)),
      countOpenConflicts(pool, scope)
    ]);

    res.statusCode = 200;
    res.end(JSON.stringify({
      qualityUnverified: health.qualityPending,
      openConflicts,
      failedSearchCount: failedCountR.rows[0]?.count ?? 0,
      failedSearchDays : FAILED_SEARCH_DAYS,
      failedSearches   : failedR.rows,
      staleFragments   : health.stale,
      staleDays        : STALE_ACCESS_DAYS
    }));
  } catch (err) {
    logError("[Admin] /memory/anomalies error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}

/** 조회 라우트 처리기. 응답을 직접 쓴다. */
async function handleGraph(req, res, url) {
  try {
    const pool    = getPrimaryPool();
    const topic   = url.searchParams.get("topic")  || null;
    /** 노드 상한은 관리 콘솔 슬라이더와 같은 1000이다. 10000건 응답은 약 3초, 10MB였다. 적용한 값을 응답의 limit에 싣는다. */
    const limit   = Math.min(GRAPH_NODE_LIMIT, Math.max(10, parseInt(url.searchParams.get("limit") || "50", 10) || 50));

    const scope      = adminScopeOf(req);
    const fragParams = [];
    let fragQuery = `SELECT id, LEFT(content, ${GRAPH_CONTENT_CHARS}) AS content, topic, type, importance, created_at,
                            context_summary, session_id, is_anchor, agent_id,
                            ema_activation, access_count, accessed_at
                     FROM ${SCHEMA}.fragments
                     WHERE embedding IS NOT NULL AND ${NOT_WM_ROW} AND ${notInTrashSql()} AND ${scopePredicate(fragParams, "workspace", scope)}`;

    if (topic) {
      fragParams.push(topic);
      fragQuery += ` AND topic = $${fragParams.length}`;
    }

    for (const condition of [
      ...workspaceConditions(url.searchParams, fragParams),
      ...selectedKeyConditions(fragParams, "key_id", await selectedKeyIds(pool, url))
    ]) {
      fragQuery += ` AND ${condition}`;
    }

    fragQuery += ` ${deterministicOrderBy("importance DESC")} LIMIT $${fragParams.length + 1}`;
    fragParams.push(limit);

    const fragR = await queryScoped(pool, fragQuery, fragParams, ROW_SUBJECT.ADMIN);
    const ids   = fragR.rows.map(r => r.id);

    let edges = [];
    let edgesTruncated = false;
    if (ids.length > 0) {
      const edgeParams = [ids, MAX_GRAPH_EDGES + 1];
      const linkR      = await queryScoped(pool, `
        SELECT from_id, to_id, relation_type, weight
        FROM ${SCHEMA}.fragment_links l
        WHERE from_id = ANY($1) AND to_id = ANY($1) AND l.deleted_at IS NULL AND ${linkScopePredicate(edgeParams, "l", scope)}
        ORDER BY weight DESC NULLS LAST, from_id, to_id
        LIMIT $2
      `, edgeParams, ROW_SUBJECT.ADMIN);
      edgesTruncated = linkR.rows.length > MAX_GRAPH_EDGES;
      edges = edgesTruncated ? linkR.rows.slice(0, MAX_GRAPH_EDGES) : linkR.rows;
    }

    const nodes = fragR.rows.map(r => ({
      id:              r.id,
      label:           r.content.slice(0, 60),
      content:         r.content,
      topic:           r.topic,
      type:            r.type,
      importance:      parseFloat(r.importance),
      is_anchor:       r.is_anchor === true,
      agent_id:        r.agent_id ?? null,
      ema_activation:  r.ema_activation != null ? parseFloat(r.ema_activation) : null,
      access_count:    r.access_count   != null ? parseInt(r.access_count, 10)  : 0,
      accessed_at:     r.accessed_at    ?? null,
      created_at:      r.created_at     ?? null,
      context_summary: r.context_summary ?? null,
      session_id:      sessionHandle(r.session_id),
    }));

    res.statusCode = 200;
    res.end(JSON.stringify({ nodes, edges, edges_truncated: edgesTruncated, limit }));
  } catch (err) {
    if (err instanceof FragmentFilterError) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: err.message, field: err.field }));
      return true;
    }
    logError("[Admin] /memory/graph error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}


/**
 * POST /memory/fragments — 지정 key 명의로 파편 생성 (remember 처리기 재사용)
 * body: { key_id, content, topic, type, keywords?, importance? }
 * 해당 key의 fragment_limit 검사는 MemoryRememberer 내부 QuotaChecker가 수행한다.
 * @returns {Promise<boolean>}
 */
async function handleFragmentCreate(req, res) {
  if (!requireFullScope(req, res)) return true;
  try {
    const body = await readJsonBody(req);
    const { key_id, content, topic, type, keywords, importance } = body || {};
    if (!content || !topic || !type) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "content, topic, type are required" }));
      return true;
    }

    const mgr    = await getManager();
    const result = await mgr.remember({
      content,
      topic,
      type,
      keywords  : Array.isArray(keywords) ? keywords : undefined,
      importance: typeof importance === "number" ? importance : undefined,
      _keyId    : key_id ?? null
    });

    if (result && result.success === false) {
      /** QuotaChecker: fragment_limit 초과 등 */
      const isQuota = /limit/i.test(result.error || "");
      res.statusCode = isQuota ? 409 : 400;
      res.end(JSON.stringify({ error: result.error }));
      return true;
    }

    const fp = contentFingerprint(content);
    noteAdminAudit(res, {
      targetId: result?.id ?? null,
      detail  : { contentSha256: fp?.sha256, contentLength: fp?.length, type, keyId: key_id ?? null }
    });
    res.statusCode = 201;
    res.end(JSON.stringify(result));
  } catch (err) {
    logError("[Admin] POST /memory/fragments error:", err);
    respondWriteError(res, err);
  }
  return true;
}

/**
 * DELETE /memory/fragments/:id?dryRun=true&force=true — 파편 망각 (forget 처리기 재사용)
 * dryRun 시 삭제 없이 영향 요약만 반환. force=true면 permanent 파편도 지운다.
 * permanent 보호로 지우지 못하면 409(code=permanent_protected)로 응답한다.
 * @returns {Promise<boolean>}
 */
async function handleFragmentDelete(req, res, url, fragId) {
  if (!requireFullScope(req, res)) return true;
  try {
    const dryRun = url.searchParams.get("dryRun") === "true";
    const force  = url.searchParams.get("force") === "true";
    const target = await findTargetFragment(url, fragId);
    if (!target) return rejectFragmentWrite(res, 404, "DELETE", fragId, FRAGMENT_NOT_FOUND);

    const mgr    = await getManager();
    const result = await mgr.forget({
      id     : fragId,
      agentId: target.agent_id,
      dryRun,
      force
    });

    if (result && result.error) return rejectFragmentWrite(res, 404, "DELETE", fragId, result);
    if (!dryRun && result?.deleted === 0 && result?.protected > 0) {
      return rejectFragmentWrite(res, 409, "DELETE", fragId, { ...result, error: result.reason || "Fragment is protected", code: "permanent_protected" });
    }

    noteAdminAudit(res, { detail: { dryRun, force, deleted: Number.isInteger(result?.deleted) ? result.deleted : null } });
    res.statusCode = 200;
    res.end(JSON.stringify(result));
  } catch (err) {
    logError("[Admin] DELETE /memory/fragments/:id error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}

/**
 * GET /memory/fragments/:id/history — 파편 이력 (fragmentHistory 처리기 재사용)
 * @returns {Promise<boolean>}
 */
async function handleFragmentHistory(req, res, url, fragId) {
  if (!requireFullScope(req, res)) return true;
  try {
    const target = await findTargetFragment(url, fragId);
    if (!target) {
      res.statusCode = 404;
      res.end(JSON.stringify(FRAGMENT_NOT_FOUND));
      return true;
    }
    const mgr    = await getManager();
    /** 전체 범위 관리 요청이므로 목록, 상세와 같이 모든 workspace와 agent의 파편 이력을 읽는다 */
    const result = await mgr.fragmentHistory({
      id: fragId, allWorkspaces: true, _isMaster: true, includePeerAgents: true
    });

    if (!result || result.current === null || result.error) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: result?.error || "Not found" }));
      return true;
    }

    res.statusCode = 200;
    res.end(JSON.stringify(result));
  } catch (err) {
    logError("[Admin] GET /memory/fragments/:id/history error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}

/**
 * POST /search 본문의 key_ids를 키 범위로 바꾼다. 비어 있으면 마스터 전체 범위다.
 *
 * @param {object|null} body
 * @returns {{ keyId: string|null, groupKeyIds: string[]|null }}
 */
function searchKeyScope(body) {
  const keyIds = Array.isArray(body?.key_ids)
    ? body.key_ids.map(s => String(s).trim()).filter(Boolean)
    : [];
  return keyIds.length > 0 ? { keyId: keyIds[0], groupKeyIds: keyIds } : { keyId: null, groupKeyIds: null };
}

/**
 * POST /search — key 스코프 recall 프록시 (MemoryRecaller 재사용)
 * body: { key_ids:[], keywords?, text?, type?, topic?, pageSize?, sideEffects?, workspace_mode?, workspace? }
 *
 * workspace_mode는 all(기본) 모든 workspace, named 그 workspace와 전역 파편(그 이름으로 recall한 에이전트와 같은 범위),
 * global 전역 파편만(workspace를 보내지 않은 에이전트와 같은 범위)이다.
 *
 * sideEffects는 검색이 남기는 기록의 범위다. all(기본)은 검색 이벤트와 접근 기록을 모두 남기고, access는 접근 기록만,
 * none은 아무것도 남기지 않는다. none이면 searchEventId는 null이다. 화면 미리보기처럼 사용 통계에 섞이면 안 되는
 * 조회는 none을 쓴다.
 * @returns {Promise<boolean>}
 */
export async function handleSearch(req, res, url) {
  if (req.method !== "POST" || url.pathname !== `${ADMIN_BASE}/search`) {
    return false;
  }
  if (!requireFullScope(req, res)) return true;
  try {
    const body = (await readJsonBody(req)) ?? {};
    const { sideEffects, workspaceMode, error } = searchOptions(body);
    if (error) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error }));
      return true;
    }
    noteAdminAudit(res, { detail: { sideEffects, workspaceMode } });
    const mgr    = await getManager();
    const result = (await mgr.recall({ ...adminRecallArgs(body, searchKeyScope(body), workspaceMode), _searchSideEffects: sideEffects })) ?? {};
    const fragments = result.fragments ?? [];

    res.statusCode = 200;
    res.end(JSON.stringify({
      fragments, searchPath: result.searchPath ?? null,
      searchEventId: sideEffects === "none" ? null : (result._searchEventId ?? null),
      count: result.count ?? 0, totalCount: result.totalCount ?? fragments.length
    }));
  } catch (err) {
    logError("[Admin] POST /search error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}

/** 관리 검색 본문의 sideEffects와 workspace_mode를 검사한다. 잘못된 값이면 error를 돌려준다. */
function searchOptions(body) {
  const sideEffects = body.sideEffects ?? "all";
  if (!SEARCH_SIDE_EFFECTS.includes(sideEffects)) {
    return { error: `sideEffects must be one of ${SEARCH_SIDE_EFFECTS.join(", ")}` };
  }
  const workspaceMode = body.workspace_mode ?? (body.workspace ? "named" : "all");
  if (!WORKSPACE_MODES.includes(workspaceMode) || (workspaceMode === "named" && (typeof body.workspace !== "string" || body.workspace === ""))) {
    return { error: `workspace_mode must be one of ${WORKSPACE_MODES.join(", ")}, and named requires workspace` };
  }
  return { sideEffects, workspaceMode };
}

/** 관리 검색 본문을 마스터 recall 인자로 바꾼다. */
function adminRecallArgs(body, scope, workspaceMode) {
  const { text, type, topic, pageSize } = body;
  return {
    keywords: Array.isArray(body.keywords) ? body.keywords : undefined, text, type, topic, pageSize,
    ...(workspaceMode === "named" ? { workspace: body.workspace } : {}),
    allWorkspaces: workspaceMode === "all", _isMaster: true, includePeerAgents: body.include_peer_agents === true,
    _keyId: scope.keyId, _groupKeyIds: scope.groupKeyIds ?? undefined
  };
}

/**
 * GET /search-events?key_ids=&days=30 — search_events 텔레메트리 요약
 * 최근 N일(기본 30) 검색 수·평균 result_count·zero-hit 비율.
 *
 * search_events.key_id는 API 키 id와 같은 TEXT 열이고, 키 검색은 그 키 id로 기록된다. key_ids를 주면 그 키들의
 * 검색만 센다. keyScopeNote는 이전 응답과 모양을 맞추려고 남긴 필드이며 항상 null이다.
 * @returns {Promise<boolean>}
 */
export async function handleSearchEvents(req, res, url) {
  if (req.method === "GET" && url.pathname === `${ADMIN_BASE}/search-events/recent`) {
    return handleRecentSearchEvents(req, res, url);
  }
  const item = routeSearchEventItem(req, res, url);
  if (item) return item;
  if (req.method !== "GET" || url.pathname !== `${ADMIN_BASE}/search-events`) {
    return false;
  }
  if (!requireFullScope(req, res)) return true;
  try {
    const rawDay = parseInt(url.searchParams.get("days"), 10);
    const days   = Math.min(365, Math.max(1, Number.isNaN(rawDay) ? 30 : rawDay));
    const { summary, feedback } = await querySearchEventSummary(req, days, await selectedKeyIds(getPrimaryPool(), url));
    res.statusCode = 200;
    res.end(JSON.stringify(searchEventSummaryBody(days, summary ?? {}, feedback ?? {})));
  } catch (err) {
    logError("[Admin] GET /search-events error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}

/**
 * 검색 이벤트 하나에 대한 라우트(상세, 피드백, 재생). 해당하지 않으면 null이다.
 * @returns {Promise<boolean>|null}
 */
function routeSearchEventItem(req, res, url) {
  const detailMatch   = url.pathname.match(new RegExp(`^${ADMIN_BASE}/search-events/(\\d+)$`));
  const feedbackMatch = url.pathname.match(new RegExp(`^${ADMIN_BASE}/search-events/(\\d+)/feedback$`));
  const replayMatch   = url.pathname.match(new RegExp(`^${ADMIN_BASE}/search-events/(\\d+)/replay$`));
  if (replayMatch && req.method === "POST")   return handleSearchEventReplay(req, res, url, replayMatch[1]);
  if (feedbackMatch && req.method === "POST") return handleSearchEventFeedback(req, res, url, feedbackMatch[1]);
  if (detailMatch && req.method === "GET")    return handleSearchEventDetail(req, res, url, detailMatch[1]);
  return null;
}

async function handleSearchEventDetail(req, res, url, eventId) {
  if (!requireFullScope(req, res)) return true;
  try {
    const params = [eventId];
    const keySql = await selectedKeySql(getPrimaryPool(), url, params);
    const { rows } = await getPrimaryPool().query(
      `SELECT id, key_id, search_path, result_count, candidate_count, budget_kept,
              selected_fragment_ids, selection_reasons, latency_ms, query_type,
              filter_keys, created_at
         FROM ${SCHEMA}.search_events
        WHERE id = $1${keySql} AND ${scopePredicate(params, null, adminScopeOf(req))}`,
      params
    );
    if (rows.length === 0) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Not found" }));
      return true;
    }
    res.statusCode = 200;
    res.end(JSON.stringify({ event: rows[0] }));
  } catch (err) {
    logError("[Admin] GET /search-events/:id error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}

async function handleSearchEventFeedback(req, res, url, eventId) {
  if (!requireFullScope(req, res)) return true;
  try {
    const body   = await readJsonBody(req);
    const params = [eventId];
    const keySql = await selectedKeySql(getPrimaryPool(), url, params);
    const pool   = getPrimaryPool();
    const eventR = await pool.query(
      `SELECT id, key_id, selected_fragment_ids FROM ${SCHEMA}.search_events WHERE id = $1${keySql} AND ${scopePredicate(params, null, adminScopeOf(req))}`,
      params
    );
    if (eventR.rows.length === 0) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Not found" }));
      return true;
    }
    const feedbackParams = [eventId];
    const existing = await pool.query(
      `SELECT id, relevant, sufficient FROM ${SCHEMA}.tool_feedback WHERE search_event_id = $1 AND ${scopePredicate(feedbackParams, null, adminScopeOf(req))} ORDER BY id DESC LIMIT 1`,
      feedbackParams
    );
    if (existing.rows.length > 0) {
      res.statusCode = 200;
      res.end(JSON.stringify({ feedback: existing.rows[0], replayed: true }));
      return true;
    }
    const mgr = await getManager();
    const feedback = await mgr.toolFeedback({
      tool_name: "recall",
      relevant: body?.relevant === true,
      sufficient: body?.sufficient === true,
      suggestion: typeof body?.reason === "string" ? body.reason : undefined,
      search_event_id: Number(eventId),
      fragment_ids: eventR.rows[0].selected_fragment_ids ?? [],
      _keyId: eventR.rows[0].key_id
    });
    res.statusCode = 200;
    res.end(JSON.stringify({ feedback, replayed: false }));
  } catch (err) {
    logError("[Admin] POST /search-events/:id/feedback error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}

async function handleSearchEventReplay(req, res, url, eventId) {
  if (!requireFullScope(req, res)) return true;
  try {
    const body = await readJsonBody(req);
    const mode = body?.memory;
    if (!["off", "current"].includes(mode)) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "memory must be off or current" }));
      return true;
    }
    const params = [eventId];
    const keySql = await selectedKeySql(getPrimaryPool(), url, params, "event.key_id");
    const eventR = await queryScoped(getPrimaryPool(),
      `SELECT event.id, event.key_id, event.selected_fragment_ids, event.selection_reasons,
              event.search_path, event.created_at
         FROM ${SCHEMA}.search_events event
        WHERE event.id = $1${keySql} AND ${scopePredicate(params, null, adminScopeOf(req))}`,
      params, ROW_SUBJECT.ADMIN
    );
    if (eventR.rows.length === 0) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Not found" }));
      return true;
    }
    const event = eventR.rows[0];
    const original = event.selected_fragment_ids ?? [];
    let active = [];
    if (mode === "current" && original.length > 0) {
      const activeParams = [original];
      const activeKeySql = await selectedKeySql(getPrimaryPool(), url, activeParams);
      const activeR = await queryScoped(getPrimaryPool(),
        `SELECT id, origin, trust_tier, review_state
           FROM ${SCHEMA}.fragments
          WHERE id = ANY($1::text[]) AND valid_to IS NULL${activeKeySql}
            AND ${scopePredicate(activeParams, "workspace", adminScopeOf(req))}
          ORDER BY array_position($1::text[], id)`,
        activeParams, ROW_SUBJECT.ADMIN
      );
      active = activeR.rows;
    }
    const activeIds = new Set(active.map(item => item.id));
    res.statusCode = 200;
    res.end(JSON.stringify({
      replay: {
        eventId: Number(eventId), mode, sideEffects: false,
        replayKind: "privacy_safe_snapshot",
        originalSelectedCount: original.length,
        selected: mode === "off" ? [] : active.map(item => ({
          ...item, reasons: event.selection_reasons?.[item.id]?.codes ?? []
        })),
        unavailableIds: mode === "off" ? [] : original.filter(id => !activeIds.has(id)),
        searchPath: event.search_path,
        recordedAt: event.created_at
      }
    }));
  } catch (err) {
    logError("[Admin] POST /search-events/:id/replay error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}

async function handleConflicts(req, res, url) {
  if (!requireFullScope(req, res)) return true;
  try {
    const params   = [];
    const keySql   = await selectedKeySql(getPrimaryPool(), url, params, "left_fragment.key_id");
    const openOnly = url.searchParams.get("status") === "open";
    const sides    = ["left_fragment", "right_fragment"].map((side) => workspaceConditions(url.searchParams, params, `${side}.workspace`));
    const wsSql    = sides[0].length > 0 ? ` AND (${sides.flat().join(" OR ")})` : "";
    const { rows } = await queryScoped(getPrimaryPool(),
      `SELECT link.id, link.created_at,
              left_fragment.id AS left_id, LEFT(left_fragment.content, 320) AS left_preview,
              left_fragment.topic AS left_topic, left_fragment.valid_to AS left_valid_to,
              left_fragment.is_anchor AS left_anchor, left_fragment.workspace AS left_workspace,
              left_fragment.key_id, (SELECT k.name FROM ${SCHEMA}.api_keys k WHERE k.id = left_fragment.key_id) AS key_name,
              right_fragment.id AS right_id, LEFT(right_fragment.content, 320) AS right_preview,
              right_fragment.topic AS right_topic, right_fragment.valid_to AS right_valid_to,
              right_fragment.is_anchor AS right_anchor, right_fragment.workspace AS right_workspace,
              resolution.decision, resolution.reason, resolution.created_at AS resolved_at
         FROM ${SCHEMA}.fragment_links link
         JOIN ${SCHEMA}.fragments left_fragment ON left_fragment.id = link.from_id
         JOIN ${SCHEMA}.fragments right_fragment ON right_fragment.id = link.to_id
    LEFT JOIN ${SCHEMA}.conflict_resolutions resolution ON resolution.link_id = link.id
        WHERE ${openOnly ? OPEN_CONFLICT_WHERE : `link.relation_type = 'contradicts'
          AND COALESCE(left_fragment.key_id, '') = COALESCE(right_fragment.key_id, '')`}${keySql}${wsSql}
          AND ${scopePredicate(params, "left_fragment.workspace", adminScopeOf(req))}
        ORDER BY link.created_at DESC
        LIMIT 100`,
      params, ROW_SUBJECT.ADMIN
    );
    res.statusCode = 200;
    res.end(JSON.stringify({ conflicts: rows }));
  } catch (err) {
    if (err instanceof FragmentFilterError) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: err.message, field: err.field }));
      return true;
    }
    logError("[Admin] GET /memory/conflicts error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}

async function handleConflictResolve(req, res, url, linkId) {
  if (!requireFullScope(req, res)) return true;
  const pool = getPrimaryPool();
  const client = await pool.connect();
  try {
    const { decision, reason: rawReason } = (await readJsonBody(req)) ?? {};
    if (!["keep_left", "keep_right", "keep_both", "defer"].includes(decision)) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "Invalid decision" }));
      return true;
    }
    await beginScoped(pool, client, { subject: ROW_SUBJECT.ADMIN });
    const params = [linkId];
    const keySql = await selectedKeySql(getPrimaryPool(), url, params, "left_fragment.key_id");
    const linkR = await client.query(
      `SELECT link.id, link.from_id, link.to_id, left_fragment.key_id,
              left_fragment.is_anchor AS left_anchor, right_fragment.is_anchor AS right_anchor
         FROM ${SCHEMA}.fragment_links link
         JOIN ${SCHEMA}.fragments left_fragment ON left_fragment.id = link.from_id
         JOIN ${SCHEMA}.fragments right_fragment ON right_fragment.id = link.to_id
        WHERE link.id = $1 AND link.relation_type = 'contradicts' AND link.deleted_at IS NULL
          AND COALESCE(left_fragment.key_id, '') = COALESCE(right_fragment.key_id, '')${keySql}
          AND ${scopePredicate(params, "left_fragment.workspace", adminScopeOf(req))}
        FOR UPDATE OF link, left_fragment, right_fragment`,
      params
    );
    if (linkR.rows.length === 0) {
      await client.query("ROLLBACK");
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Not found" }));
      return true;
    }
    const link = linkR.rows[0];
    const priorParams = [link.id];
    const priorR = await client.query(
      `SELECT id, link_id, decision, reason, created_at
         FROM ${SCHEMA}.conflict_resolutions
        WHERE link_id = $1 AND ${scopePredicate(priorParams, null, adminScopeOf(req))}`,
      priorParams
    );
    if (priorR.rows.length > 0) {
      await client.query("COMMIT");
      res.statusCode = 200;
      res.end(JSON.stringify({ resolution: priorR.rows[0], replayed: true }));
      return true;
    }
    const winner = decision === "keep_left" ? link.from_id : decision === "keep_right" ? link.to_id : null;
    const loser  = decision === "keep_left" ? link.to_id   : decision === "keep_right" ? link.from_id : null;
    const loserIsAnchor = decision === "keep_left" ? link.right_anchor : decision === "keep_right" ? link.left_anchor : false;
    if (loser && loserIsAnchor) {
      await client.query("ROLLBACK");
      res.statusCode = 409;
      res.end(JSON.stringify({ error: "Anchored memory cannot be superseded" }));
      return true;
    }
    if (loser) {
      const expireParams = [loser];
      await client.query(`UPDATE ${SCHEMA}.fragments SET valid_to = COALESCE(valid_to, NOW()) WHERE id = $1 AND ${scopePredicate(expireParams, "workspace", adminScopeOf(req))}`, expireParams);
      const linkParams = [loser, winner];
      await client.query(
        `INSERT INTO ${SCHEMA}.fragment_links (from_id, to_id, relation_type, producer)
         SELECT $1, $2, 'superseded_by', 'conflict_resolution' FROM ${SCHEMA}.fragments link_source
          WHERE link_source.id = $1 AND ${scopePredicate(linkParams, "link_source.workspace", adminScopeOf(req))}
         ON CONFLICT (from_id, to_id) DO UPDATE SET relation_type = 'superseded_by'${reviveAssignments()}`,
        linkParams
      );
    }
    const reason = typeof rawReason === "string" ? rawReason.slice(0, 500) : null;
    const resolutionR = await client.query(
      `INSERT INTO ${SCHEMA}.conflict_resolutions (link_id, decision, reason, key_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (link_id) DO NOTHING
       RETURNING id, link_id, decision, reason, created_at`,
      [link.id, decision, reason, link.key_id]
    );
    await client.query("COMMIT");
    res.statusCode = 200;
    res.end(JSON.stringify({ resolution: resolutionR.rows[0] }));
  } catch (err) {
    await client.query("ROLLBACK").catch((rollbackErr) => {
      logError("[Admin] POST /memory/conflicts/:id/resolve rollback failed:", rollbackErr);
    });
    logError("[Admin] POST /memory/conflicts/:id/resolve error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  } finally {
    client.release();
  }
  return true;
}

async function handleAsOf(req, res, url) {
  if (!requireFullScope(req, res)) return true;
  try {
    const asOfRaw = url.searchParams.get("as_of");
    const asOf = new Date(asOfRaw ?? "");
    if (Number.isNaN(asOf.getTime())) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "Invalid as_of" }));
      return true;
    }
    const params = [asOf.toISOString()];
    const keySql = await selectedKeySql(getPrimaryPool(), url, params);
    const wsSql  = workspaceConditions(url.searchParams, params).map((c) => ` AND ${c}`).join("");
    const { rows } = await queryScoped(getPrimaryPool(),
      `SELECT id, content, type, topic, importance, origin, trust_tier, review_state,
              created_at, valid_to, workspace
         FROM ${SCHEMA}.fragments
        WHERE created_at <= $1
          AND (valid_to IS NULL OR valid_to > $1)${keySql}${wsSql}
          AND ${scopePredicate(params, "workspace", adminScopeOf(req))}
        ORDER BY importance DESC, created_at DESC
        LIMIT 200`,
      params, ROW_SUBJECT.ADMIN
    );
    res.statusCode = 200;
    res.end(JSON.stringify({ asOf: asOf.toISOString(), fragments: rows }));
  } catch (err) {
    if (err instanceof FragmentFilterError) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: err.message, field: err.field }));
      return true;
    }
    logError("[Admin] GET /memory/as-of error:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
  }
  return true;
}
