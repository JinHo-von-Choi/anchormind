/**
 * 도구 핸들러: reconstruct_history, search_traces
 *
 * 작성자: 최진호
 * 작성일: 2026-04-03
 * 수정일: 2026-05-26
 *
 * - reconstruct_history: case_id/entity 기반 서사 재구성 (timeline, causal chains,
 *   unresolved branches, supporting fragments, event DAG, summary).
 * - search_traces:       fragments 테이블 grep-like 탐색 (event_type, entity_key,
 *   keyword, case_id, session_id, time_range, limit).
 */

import { MemoryManager }    from "../memory/MemoryManager.js";
import { getPrimaryPool }   from "./db.js";
import { logAudit }         from "../utils.js";
import { logWarn }          from "../logger.js";
import { rejectedInput, toolErrorResponse } from "./tool-error.js";
import { reviewVisibilityParts } from "../memory/read/ReviewVisibility.js";
import { keyScopeClause }   from "../memory/keyScope.js";
import { SCHEMA } from "../memory/schema.js";
import { assertMasterPeerScope, resolveAgentScope, agentScopeCondition } from "../memory/read/AgentScope.js";
import { resolveWorkspaceScope, workspaceCondition } from "../memory/read/WorkspaceScope.js";
import { queryScoped } from "./row-scope.js";

export {
  reconstructHistoryDefinition,
  searchTracesDefinition
} from "./memory-schemas.js";

/**
 * 도구 감사 기록. 서버가 주입한 행위자(args._auditActor)를 붙인다.
 *
 * @param {Object} args
 * @param {string} operation
 * @param {Object} fields
 * @returns {Promise<void>}
 */
function auditTool(args, operation, fields) {
  return logAudit(operation, { ...fields, actor: args._auditActor });
}

/** LIKE 패턴 내 와일드카드 문자(%, _, \) 이스케이프 */
function escapeLike(str) {
  return str.replace(/[%_\\]/g, "\\$&");
}

/** ==================== reconstruct_history ==================== */

/**
 * case_id 또는 entity 기반으로 작업 히스토리를 시간순 재구성한다.
 *
 * @param {Object} args
 * @param {string}      [args.caseId]
 * @param {string}      [args.entity]
 * @param {Object}      [args.timeRange]
 * @param {string}      [args.query]
 * @param {number}      [args.limit]
 * @param {number|null} [args._keyId]
 * @param {string|null} [args._defaultWorkspace]
 */
export async function tool_reconstructHistory(args) {
  const keyId       = args._keyId             ?? null;
  const groupKeyIds = args._groupKeyIds        ?? (keyId != null ? [keyId] : []);
  const agentScope  = assertMasterPeerScope(args);
  const workspaceScope = resolveWorkspaceScope(args);
  delete args._sessionId;

  if (!args.caseId && !args.entity) {
    return rejectedInput("caseId 또는 entity 중 하나는 필수입니다.", "caseId", "one_required", { allowed: ["caseId", "entity"] });
  }

  const mgr = MemoryManager.getInstance();

  try {
    const result = await mgr.reconstructHistory({
      caseId      : args.caseId    ?? null,
      entity      : args.entity    ?? null,
      timeRange   : args.timeRange ?? null,
      query       : args.query     ?? null,
      limit       : args.limit     ?? 100,
      keyId,
      groupKeyIds,
      ...workspaceScope,
      agentId: agentScope.agentId,
      ...(agentScope._isMaster === true ? { _isMaster: true } : {}),
      includePeerAgents: agentScope.includePeerAgents
    });

    await auditTool(args, "reconstruct_history", {
      caseId   : args.caseId,
      entity   : args.entity,
      total    : result.ordered_timeline.length,
      success  : true
    });

    return {
      success             : true,
      ordered_timeline    : result.ordered_timeline,
      causal_chains       : result.causal_chains,
      unresolved_branches : result.unresolved_branches,
      supporting_fragments: result.supporting_fragments,
      case_events         : result.case_events,
      event_dag           : result.event_dag,
      summary             : result.summary
    };
  } catch (err) {
    await auditTool(args, "reconstruct_history", {
      caseId : args.caseId,
      entity : args.entity,
      success: false,
      details: err.message
    });
    return toolErrorResponse(err, "reconstruct_history");
  }
}

/** ==================== search_traces ==================== */

/**
 * fragments 테이블을 grep하듯 선택적으로 탐색한다.
 *
 * @param {Object}      args
 * @param {string}      [args.event_type]
 * @param {string}      [args.entity_key]  - topic ILIKE 필터로 매핑
 * @param {string}      [args.keyword]     - content ILIKE 필터
 * @param {string}      [args.case_id]
 * @param {string}      [args.session_id]
 * @param {Object}      [args.time_range]  - { from: ISO8601, to: ISO8601 }
 * @param {number}      [args.limit]       - 기본 20, 최대 100
 * @param {number|null} [args._keyId]
 * @param {string|null} [args._defaultWorkspace]
 */
export async function tool_searchTraces(args) {
  const keyId       = args._keyId             ?? null;
  const groupKeyIds = args._groupKeyIds        ?? (keyId != null ? [keyId] : []);
  const agentScope  = assertMasterPeerScope(args);
  const workspaceScope = resolveWorkspaceScope(args);
  delete args._sessionId;

  const limit = Math.min(args.limit ?? 20, 100);

  try {
    const traces = await _queryFragmentTraces({
      event_type : args.eventType  ?? args.event_type  ?? null,
      entity_key : args.entityKey  ?? args.entity_key  ?? null,
      keyword    : args.keyword     ?? null,
      case_id    : args.caseId     ?? args.case_id     ?? null,
      session_id : args.sessionId  ?? args.session_id  ?? null,
      time_range : args.time_range  ?? null,
      limit,
      keyId,
      groupKeyIds,
      ...workspaceScope,
      agentId: agentScope.agentId,
      ...(agentScope._isMaster === true ? { _isMaster: true } : {}),
      includePeerAgents: agentScope.includePeerAgents
    });

    return {
      success: true,
      traces,
      count  : traces.length
    };
  } catch (err) {
    logWarn("search_traces failed", { error: err.message });
    return toolErrorResponse(err, "search_traces");
  }
}

/**
 * fragments 테이블 탐색 쿼리
 *
 * @private
 */
async function _queryFragmentTraces({
  event_type, entity_key, keyword, case_id, session_id, time_range, limit,
  keyId, groupKeyIds, workspace, allWorkspaces, agentId, includePeerAgents, _isMaster
}) {
  const pool   = getPrimaryPool();
  const params = [];
  const agentScope = resolveAgentScope({ agentId, includePeerAgents, _isMaster });
  params.push(agentScope.agentId);
  const agentIdx = params.length;

  /** case_id */
  params.push(case_id ?? null);
  const caseIdx = params.length;

  /** $2: session_id — 원본 전송 세션 ID 입력 시 파생 세그먼트(`id#seq`) 전체를 포함한다 */
  params.push(session_id ?? null);
  const sessIdx = params.length;
  params.push(session_id ? `${escapeLike(session_id)}#%` : null);
  const sessFamilyIdx = params.length;

  /** $3: content keyword */
  params.push(keyword ? `%${escapeLike(keyword)}%` : null);
  const kwIdx = params.length;

  /** $4: entity_key → topic ILIKE */
  params.push(entity_key ? `%${escapeLike(entity_key)}%` : null);
  const entityIdx = params.length;

  /** $5: event_type → fragment type 필터 */
  params.push(event_type ?? null);
  const typeIdx = params.length;

  /** $6, $7: 시간 범위 */
  params.push(time_range?.from ?? null);
  const fromIdx = params.length;
  params.push(time_range?.to ?? null);
  const toIdx = params.length;

  /** key_id 격리: master(null)는 조건 생략, API 키는 그룹 전체 매칭 */
  const keyFilter = keyScopeClause(params, "f.key_id", { keyId, groupKeyIds });

  /** workspace 격리 */
  const workspaceFilter = workspaceCondition(
    params, { workspace, allWorkspaces }, "f.workspace"
  );

  /** 다른 키의 검토 대기 파편은 검색 흔적에 나오지 않는다. */
  const reviewClause = reviewVisibilityParts(params, { viewerKeyId: keyId ?? null }).clause;

  /** limit */
  params.push(limit);
  const limitIdx = params.length;

  const sql = `
    SELECT f.id, f.content, f.type, f.topic, f.case_id, f.session_id,
           f.resolution_status, f.importance, f.created_at,
           'fragment' AS source
      FROM ${SCHEMA}.fragments f
     WHERE ($${caseIdx}::text  IS NULL OR f.case_id    = $${caseIdx})
       AND ${agentScopeCondition(`$${agentIdx}`, agentScope, "f.agent_id")}
       AND ($${sessIdx}::text  IS NULL OR f.session_id = $${sessIdx} OR f.session_id LIKE $${sessFamilyIdx})
       AND ($${kwIdx}::text    IS NULL OR f.content    ILIKE $${kwIdx})
       AND ($${entityIdx}::text IS NULL OR f.topic     ILIKE $${entityIdx})
       AND ($${typeIdx}::text  IS NULL OR f.type       = $${typeIdx})
       AND ($${fromIdx}::timestamptz IS NULL OR f.created_at >= $${fromIdx})
       AND ($${toIdx}::timestamptz   IS NULL OR f.created_at <= $${toIdx})
       ${keyFilter}${reviewClause}
       AND ${workspaceFilter || "TRUE"}
       AND f.valid_to IS NULL
     ORDER BY f.created_at DESC
     LIMIT $${limitIdx}`;

  const { rows } = await queryScoped(pool, sql, params);
  return rows;
}
