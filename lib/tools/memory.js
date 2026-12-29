/**
 * 도구: 에이전트 기억 관리 (Fragment-Based Memory)
 *
 * 작성자: 최진호
 * 작성일: 2026-02-23
 * 수정일: 2026-06-15
 *
 * MCP 도구 핸들러 17종:
 *   remember, batch_remember, recall, forget, link, amend, reflect, context,
 *   tool_feedback, memory_stats, memory_consolidate, graph_explore,
 *   fragment_history, get_skill_guide, session_rotate
 * 추가로 reconstruct.js 가 reconstruct_history, search_traces 를 제공한다.
 *
 * 공통 규약:
 *   - 모든 핸들러는 `{ success: boolean, ... }` 형태의 JSON 직렬화 가능 객체를 반환한다.
 *   - 호출자가 주입한 `_sessionId`, `_keyId`, `_clientIp`, `_userAgent`,
 *     `_defaultWorkspace`, `_mode` 메타 키는 핸들러 내부에서만 사용하고
 *     사용자 args 로는 노출하지 않는다.
 *   - 검색·저장 응답은 `_meta.searchEventId`, `_meta.hints`, `_meta.suggestion`,
 *     `_meta.serverTime` 4개 키를 갖는 `_meta` 블록으로 통일된다.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryManager }    from "../memory/MemoryManager.js";
import { getSkillGuideOverride } from "../memory/ModeRegistry.js";
import * as toolAudit       from "./memory-audit.js";
import { auditTool }        from "./memory-audit.js";
import { logWarn }          from "../logger.js";
import { rejectedInput, toolErrorMessage, toolErrorResponse } from "./tool-error.js";
import { SKILL_SECTIONS }   from "./skill-sections.js";
import { SessionActivityTracker } from "../memory/processors/SessionActivityTracker.js";
import { getSearchMetrics } from "../memory/signals/SearchMetrics.js";
import { getSearchObservability } from "../memory/signals/SearchEventAnalyzer.js";
import { reconsolidate }         from "../memory/link/ReconsolidationEngine.js";
import { getPrimaryPool }        from "./db.js";
import { computeConfidence } from "../memory/consolidate/UtilityBaseline.js";
import { toPackResponse, withRecallAnnotations } from "../memory/read/AnswerPackLoader.js";
import { recallPageState } from "../memory/read/DeterministicRanking.js";
import { retentionModeFor } from "../memory/consolidate/RetentionGuard.js";

/** 요청이 쓰는 workspace. 명시값, 키 기본값 순이다. */
function requestWorkspace(args, item = null) {
  return item?.workspace ?? args.workspace ?? args._defaultWorkspace ?? null;
}

/**
 * 할당량 초과 항목에 보존 모드를 싣는다. 자동 정리가 꺼진 범위(RetentionGuard)에서는 정리 도구가 파편을 줄이지
 * 않으므로 에이전트가 forget이나 할당량 상향을 택하도록 retention_mode를 준다. auto 범위는 그대로 둔다.
 *
 * @param {Object} target 응답 또는 항목 결과
 * @param {Object} args
 * @param {Object|null} [item] batch_remember 입력 항목
 */
async function annotateQuotaRetention(target, args, item = null) {
  const mode = await retentionModeFor(args._keyId ?? null, requestWorkspace(args, item), { onError: null });
  if (mode) target.retention_mode = mode.mode;
}
import { worldTimeStateFields } from "../memory/read/FragmentStateLoader.js";
import { applyIntentDefaults } from "../memory/read/EvidenceBundle.js";
import { assertMasterPeerScope } from "../memory/read/AgentScope.js";
import { rotateSession, currentSegmentId } from "../sessions.js";
import { logSessionRotate }     from "../session-audit.js";
import { serverTimeMeta }       from "./serverTime.js";
import { contextResponse }      from "./context-response.js";
import { findRecordedResponse, recordResponse } from "../memory/write/IdempotencyStore.js";
import { SCHEMA } from "../memory/schema.js";
import {
  assertAllWorkspacesAuthorized,
  resolveWorkspaceScope
} from "../memory/read/WorkspaceScope.js";
import { keyScopeClause } from "../memory/keyScope.js";
import { recallStageDuration, timeStage } from "../memory/stage-metrics.js";
import { recallOtherWorkspaces, withOtherWorkspaces } from "../memory/read/OtherWorkspaceRecall.js";
import { withOutsideTopic } from "../memory/read/OutsideTopic.js";
import { markOtherDeviceFacts } from "../memory/read/DeviceBoundary.js";
import { assembleRecallExtras, hasPendingContradictions } from "../memory/read/RecallResponseAssembler.js";
import { recordUseEvents, USE_KINDS } from "../memory/signals/UseEvents.js";
import { applySlotQuery } from "../memory/write/Slot.js";
import { validateApiKeyById } from "../admin/ApiKeyStore.js";
import { checkMissingWorkspace, withWorkspaceWarning } from "./workspace-missing.js";
import { savedItems, withFixes } from "./policy-suggestions.js";
import { invalidDryRun, invalidDryRunResponse, noDryRunResponse, requestsDryRun } from "./dry-run.js";
import { normalizeFeedbackToolName } from "./tool-name.js";
import { storedWarningFields } from "../memory/write/WriteGate.js";
import { recallWarningFields } from "../memory/read/RecallWarnings.js";
import { normalizeIrrelevanceReason, NOT_NEEDED_REASON } from "../memory/signals/FeedbackReason.js";
import { listSlots } from "../memory/read/SlotList.js";
import { queryScoped } from "./row-scope.js";
import { reconsolidationEnabled } from "../config.js";
import { ignoreError, noteIgnoredError } from "../ignored-errors.js";

/** 스키마 re-export (기존 import 호환) */
export {
  rememberDefinition,
  batchRememberDefinition,
  recallDefinition,
  forgetDefinition,
  amendDefinition,
  reflectDefinition,
  contextDefinition,
  toolFeedbackDefinition,
  memoryStatsDefinition,
  memoryConsolidateDefinition,
  graphExploreDefinition,
  getSkillGuideDefinition,
  sessionRotateDefinition,
  batchStatusDefinition
} from "./memory-schemas.js";
export { fragmentHistoryDefinition } from "./fragment-history-schema.js";
export { slotListDefinition } from "./slot-list-schema.js";
export { linkDefinition } from "./link-schema.js";
export { unlinkDefinition } from "./unlink-schema.js";

/**
 * 세션 활동 기록에 남기는 소유 키와 기본 workspace. AutoReflect가 세션 레코드 없이도 외부 전송 정책의 키를 찾는다.
 *
 * @param {{ _keyId?: string|null, _defaultWorkspace?: string|null }} args
 * @returns {{ keyId: string|null, workspace: string|null }}
 */
function activityOwner(args) {
  return { keyId: args._keyId ?? null, workspace: args._defaultWorkspace ?? null, requestWorkspace: args.workspace ?? null };
}

/** ==================== 공통 래퍼 ==================== */

/**
 * `_sessionId`(전송계층 세션 ID)를 제거하고 유휴·수명 기준으로 회전하는 파생
 * 세그먼트 ID(`currentSegmentId`)를 계산한다. 클라이언트가 sessionId를 직접
 * 전달한 경우에는 args.sessionId를 덮어쓰지 않는다(세그먼트는 `_sessionId`
 * 폴백 경로에만 적용).
 *
 * @param {Object} args - in-place mutation (args.sessionId 는 폴백 시에만 갱신)
 * @returns {Promise<string|undefined>} 세션 활동 추적에 쓸 파생 세그먼트 ID
 */
async function resolveSegmentedSessionId(args) {
  const rawSessionId = args._sessionId;
  delete args._sessionId;

  if (!rawSessionId) return rawSessionId;

  const segmentId = await currentSegmentId(rawSessionId);

  if (!args.sessionId) args.sessionId = segmentId;

  return segmentId;
}

/**
 * _sessionId 추출, try/catch, logAudit(성공/실패)를 캡슐화하는 고차 함수.
 *
 * @param {string}   toolName  - logAudit 에 전달할 도구 이름.
 * @param {Object}   args      - 원본 핸들러 args (변이됨: _sessionId 삭제, sessionId 주입).
 * @param {Function} handler   - async (args, sessionId) => { response, auditOnSuccess }
 *   - response: 최종 반환 객체 (success 필드 포함).
 *   - auditOnSuccess: logAudit 성공 호출에 추가할 필드 객체. falsy 면 logAudit 성공 생략.
 *   - auditEvents: 감사 이벤트(recordToolAudit 형식). falsy 면 남기지 않는다.
 * @param {Object}   [failAuditExtra] - 실패 audit에 추가할 고정 필드 (fragmentId 등).
 * @param {Object}   [failEvent] - 실패 시 남길 감사 이벤트({ action, target }). outcome은 failure다.
 * @returns {Promise<Object>}
 */
async function withAudit(toolName, args, handler, failAuditExtra = {}, failEvent = null) {
  const sessionId = await resolveSegmentedSessionId(args);
  try {
    const { response, auditOnSuccess, auditEvents } = await handler(args, sessionId);
    if (auditOnSuccess) {
      await auditTool(args, toolName, { success: true, ...auditOnSuccess });
    }
    if (auditEvents) toolAudit.recordToolAudit(args, auditEvents);
    return response;
  } catch (err) {
    await auditTool(args, toolName, {
      ...failAuditExtra,
      success: false,
      details: err.message
    });
    if (failEvent) toolAudit.recordToolAudit(args, toolAudit.failureEvent(failEvent, err));
    return toolErrorResponse(err, toolName);
  }
}

/**
 * 쓰기 계열 도구 응답에 tool_feedback 요청 힌트를 확률적으로 동봉한다.
 *
 * 표집되지 않으면 응답을 그대로 반환하여 기존 응답 형태를 건드리지 않는다.
 * 표집된 경우에만 recall/context 와 동일한 `_meta` 블록을 덧붙인다.
 *
 * @param {string} toolName
 * @param {string} sessionId
 * @param {Object} response
 * @returns {Promise<Object>}
 */
async function withFeedbackMeta(toolName, sessionId, response) {
  try {
    const { maybeFeedbackHint } = await import("../memory/signals/FeedbackSampler.js");
    const hint = await maybeFeedbackHint(toolName, sessionId);
    if (!hint) return response;

    return {
      ...response,
      _meta: {
        ...(response._meta ?? {}),
        hints     : [...(response._meta?.hints ?? []), hint],
        serverTime: serverTimeMeta()
      }
    };
  } catch {
    /** fail-open: 힌트 부착 실패가 도구 결과를 가려서는 안 된다. */
    return response;
  }
}

/** ==================== 도구 핸들러 ==================== */

/**
 * 자기완결적 사실 한 건을 fragment로 저장한다.
 *
 * symbolic_hard_gate 위반은 `SymbolicPolicyViolationError`로 전파되며
 * handleToolsCall이 고치는 법을 붙인 결과로 바꾼다. 그 외 예외는
 * `{ success: false, error }` 형태로 흡수된다.
 *
 * @param {Object} args - `rememberDefinition.inputSchema` 의 properties.
 *   주요 키: `content`, `topic`, `type`, `keywords`, `importance`, `caseId`,
 *   `phase`, `affect`, `assertionStatus`, `resolutionStatus`, `isAnchor`,
 *   `supersedes`, `linkedTo`, `idempotencyKey`, `workspace`, `episode`,
 *   `contextSummary`, `dryRun`.
 * @returns {Promise<Object>} `{ success, id?, validation_warnings?, error?, code? }`.
 * @throws {SymbolicPolicyViolationError} symbolic 정책 차단 시 상위로 전파.
 */
export async function tool_remember(args) {
  if (invalidDryRun(args)) return invalidDryRunResponse();
  const wsWarning = checkMissingWorkspace("remember", args);
  const mgr       = MemoryManager.getInstance();
  const sessionId = await resolveSegmentedSessionId(args);
  try {
    const result = await mgr.remember(args);
    await auditTool(args, "remember", {
      topic     : args.topic,
      type      : args.type,
      fragmentId: result.id,
      success   : true
    });
    if (args.dryRun !== true) toolAudit.recordToolAudit(args, toolAudit.rememberAuditEvents(args, result));
    // 호출 대상이 실패를 직접 로그로 남긴다
    SessionActivityTracker.record(sessionId, { ...activityOwner(args),
      tool: "remember", keywords: args.keywords, fragmentId: result.id
    }).catch(ignoreError("memory.session_activity"));
    /** dryRun은 실제 저장이 아니므로 피드백을 요청하지 않는다. */
    if (args.dryRun === true) return withWorkspaceWarning({ success: true, ...result }, wsWarning);
    const saved = withFixes({ success: true, ...result }, [{ id: result.id, warnings: result.validation_warnings, type: args.type, content: args.content }]);
    return withWorkspaceWarning(await withFeedbackMeta("remember", sessionId, saved), wsWarning);
  } catch (err) {
    if (err && err.name === "SymbolicPolicyViolationError") {
      throw err;
    }
    await auditTool(args, "remember", {
      topic  : args.topic,
      type   : args.type,
      success: false,
      details: err.message
    });
    toolAudit.recordToolAudit(args, toolAudit.rememberFailureEvent(args, err));
    const resp    = toolErrorResponse(err, "remember");
    if (resp.error === err.message) {
      if (err.code && !resp.code) resp.code = err.code;
      if (err.current) resp.current = err.current;
      if (err.limit)   resp.limit   = err.limit;
    }
    if (err?.code === "fragment_limit_exceeded") await annotateQuotaRetention(resp, args);
    return resp;
  }
}

/**
 * 여러 fragment 를 한 호출에 일괄 저장한다. 최대 200건.
 *
 * remember 의 부가 필드(episode, contextSummary, isAnchor, supersedes,
 * linkedTo, scope)는 지원하지 않는다. 각 항목 처리 중 발생한 오류는
 * `result.skipped` 로 집계된다.
 *
 * @param {Object} args - `{ fragments: Array<rememberArgs>, workspace?: string }` 형태.
 *   dryRun=true는 거부한다.
 * @param {Object} [options]
 * @param {Function} [options.onProgress] - `(index, total) => void` 진행 콜백.
 * @returns {Promise<Object>} `{ success, inserted, skipped, errors? }`.
 */
export async function tool_batchRemember(args, { onProgress = null } = {}) {
  const wsWarning = checkMissingWorkspace("batch_remember", args);
  const mgr   = MemoryManager.getInstance();
  const total = args.fragments?.length || 0;
  /** 미리보기가 없다. 스키마 밖 인자를 허용하는 서버에서는 dryRun의 타입도 검사하지 않으므로 false가 아닌 값은 모두 거부한다. */
  if (requestsDryRun(args)) return noDryRunResponse("batch_remember");
  return withAudit("batch_remember", args, async (a, sessionId) => {
    const result = await mgr.batchRemember(a, onProgress);
    if (Array.isArray(result.results)) {
      for (const [i, r] of result.results.entries()) {
        if (r?.error === "fragment_limit_exceeded") await annotateQuotaRetention(r, a, a.fragments?.[i] ?? null);
      }
    }
    // 호출 대상이 실패를 직접 로그로 남긴다
    SessionActivityTracker.record(sessionId, { ...activityOwner(args),
      tool: "batch_remember", inserted: result.inserted
    }).catch(ignoreError("memory.session_activity"));
    return {
      response      : withWorkspaceWarning(withFixes({ success: true, ...result }, savedItems(result, a.fragments)), wsWarning),
      auditOnSuccess: { total, inserted: result.inserted, skipped: result.skipped },
      auditEvents   : toolAudit.batchAuditEvent(a, result)
    };
  }, { total }, { action: "memory.batch_remember" });
}

export async function tool_recall(args) {
  const mgr = MemoryManager.getInstance();
  try {
    if (args.pageSize === undefined && args.limit !== undefined) args.pageSize = args.limit;
    if (args.text === undefined && args.query !== undefined) args.text = args.query;
    delete args.query;
    const agentScope = assertMasterPeerScope(args);
    assertAllWorkspacesAuthorized(args);
    /** slot은 의도 기본값(state면 includeHistory)보다 먼저 검색어와 의도로 바꾼다. */
    applySlotQuery(args);
    Object.assign(args, applyIntentDefaults(args));
    const sessionId = await normalizeRecallParams(args);

    const result = await timeStage(recallStageDuration, { stage: "search" }, () => mgr.recall(args));
    const workspaceScope = resolveWorkspaceScope(args);
    // 호출 대상이 실패를 직접 로그로 남긴다
    SessionActivityTracker.record(sessionId, { ...activityOwner(args),
      tool: "recall", keywords: args.keywords || [args.text?.substring(0, 30)],
      searchPath: result.searchPath
    }).catch(ignoreError("memory.session_activity"));

    const linkedScope = {
      agentId          : agentScope.agentId,
      ...(agentScope._isMaster === true ? { _isMaster: true } : {}),
      includePeerAgents: agentScope.includePeerAgents,
      keyId            : args._keyId ?? null,
      groupKeyIds      : args._groupKeyIds,
      ...workspaceScope,
      ...(args.includeSuperseded === true ? { includeSuperseded: true } : {}),
      ...(args.isAnchor != null ? { isAnchor: args.isAnchor } : {})
    };

    /** 연결 미리보기, 문맥, 상태·근거, 모순 대기를 조립한다. */
    const { linkedMap, contradictionPending } = await assembleRecallExtras(result, args, linkedScope);
    const others = await recallOtherWorkspaces(mgr, args, result);
    await markOtherDeviceFacts([...(result.fragments ?? []), ...(others?.fragments ?? [])], args._deviceName);

    await auditTool(args, "recall", {
      success          : true,
      agentScope       : agentScope.auditLabel,
      ...(agentScope._isMaster === true ? { _isMaster: true } : {}),
      includePeerAgents: agentScope.includePeerAgents
    });

    const response = await recallResponse(result, { args, linkedMap, contradictionPending, packScope: linkedScope });
    return withOtherWorkspaces(withOutsideTopic(response, result._outsideTopic, args.topic), others, args);
  } catch (err) {
    logWarn(`recall failed: ${err.message}`, { code: err.code ?? null });
    return toolErrorResponse(err, "recall");
  }
}

/**
 * tool_recall args를 정규화한다: _sessionId를 파생 세그먼트 ID로 승격시키고
 * asOf를 anchorTime(epoch ms)으로 변환한다.
 *
 * @param {Object} args - tool_recall args (in-place mutation)
 * @returns {Promise<string|undefined>} sessionId
 * @throws {Error} asOf가 유효하지 않은 날짜 문자열일 때
 */
async function normalizeRecallParams(args) {
  const sessionId = await resolveSegmentedSessionId(args);

  /**
   * asOf → anchorTime 변환: 일반 recall 경로로 통합.
   * 과거 시점 기준 복합 랭킹이 해당 시점 근접 파편을 우선 배치한다.
   */
  if (args.asOf) {
    const asOfDate = new Date(args.asOf);
    if (isNaN(asOfDate.getTime())) {
      throw new Error(`Invalid asOf: "${args.asOf}"`);
    }
    args.anchorTime = asOfDate.getTime();
    delete args.asOf;
  }

  return sessionId;
}


/**
 * 연결 파편 표지. fields 지정과 무관하게 붙여 검색 결과와 구분하게 한다.
 *
 * @param {Object} f recall 결과 파편
 * @returns {Object} 연결 파편이면 { source: "linked", linked_from? }, 아니면 {}
 */
function linkedOrigin(f) {
  if (f.recall_source !== "linked") return {};
  return f.linked_from ? { source: "linked", linked_from: f.linked_from } : { source: "linked" };
}

/**
 * mgr.recall() 결과를 tool_recall 응답 payload로 조립한다.
 * caseMode 결과는 fragments 가공 로직을 우회하고 cases를 그대로 반환한다.
 *
 * @param {Object} result          - mgr.recall() 반환값
 * @param {Object} meta
 * @param {Object} meta.args       - tool_recall args (buildRecallHint/includeKeywords 참조)
 * @param {Map}    meta.linkedMap  - fragment id → 1-hop 링크 파편 맵
 * @returns {Object} tool_recall 응답 payload
 */
function buildRecallResponse(result, { args, linkedMap, contradictionPending = false }) {
  /** caseMode 응답: cases 배열을 직접 반환 (fragments 가공 로직 우회) */
  if (result.caseMode) {
    /** 케이스가 반환됐는데 fragments 배열이 없다는 이유로 no_results를 내지 않는다. */
    const hint = result.caseCount === 0 ? buildRecallHint([], args) : null;
    const searchEventId = result._searchEventId ?? null;
    /** 응답 메타는 `_meta` 블록만 제공한다 (top-level mirror 없음). */
    return {
      success   : true,
      caseMode  : true,
      cases     : result.cases,
      caseCount : result.caseCount,
      searchPath: result.searchPath,
      _meta: {
        searchEventId,
        hints      : hint ? [hint] : [],
        suggestion : result._suggestion ?? undefined,
        serverTime : serverTimeMeta()
      }
    };
  }

  /** H2 Sparse Fieldsets: fields 지정 시 프로젝션 결과에서 요청 키만 남긴다.
   *  파생 키(confidence 등)도 지원해야 하므로 상류가 아닌 응답 계층에서 최종 적용한다. 연결 표지와 경고는 fields와 무관하게 붙인다. */
  const wantsFields = Array.isArray(args.fields) && args.fields.length > 0;
  const fragments = result.fragments.map(f => {
    const projected = {
      id          : f.id,
      content     : f.content,
      topic       : f.topic,
      type        : f.type,
      importance  : f.importance,
      created_at  : f.created_at,
      age_days    : Math.floor((Date.now() - new Date(f.created_at).getTime()) / 86400000),
      access_count: f.access_count || 0,
      confidence  : computeConfidence(f.utility_score),
      linked      : linkedMap.get(f.id) || [],
      ...(f.similarity !== undefined  ? { similarity: f.similarity }         : {}),
      ...recallWarningFields(f.metadata),
      ...(args.includeKeywords || (wantsFields && args.fields.includes("keywords")) ? { keywords: f.keywords ?? [] } : {}),
      ...(f.context_summary           ? { context_summary: f.context_summary } : {}),
      ...(f.nearby_context?.length    ? { nearby_context: f.nearby_context }   : {}),
      /** 시간 인접 파편과 인과 링크를 하나의 서사로 묶은 구조. includeContext=true에서만 생성된다. */
      ...(f.stitched_context          ? { stitched_context: f.stitched_context } : {}),
      ...(f.workspace !== undefined    ? { workspace: f.workspace }             : {}),
      ...(f.case_id                    ? { case_id: f.case_id }                 : {}),
      ...(f.goal                       ? { goal: f.goal }                       : {}),
      ...(f.outcome                    ? { outcome: f.outcome }                 : {}),
      ...(f.phase                      ? { phase: f.phase }                     : {}),
      ...(f.resolution_status          ? { resolution_status: f.resolution_status } : {}),
      ...(f.assertion_status && f.assertion_status !== "observed" ? { assertion_status: f.assertion_status } : {}),
      ...worldTimeStateFields(f),
      /** Explainability: MEMENTO_SYMBOLIC_EXPLAIN=true 시 FragmentSearch가 주입 */
      ...(Array.isArray(f.explanations) && f.explanations.length > 0 ? { explanations: f.explanations } : {}),
      /** Soft Gating: 파편 저장 시점에 기록된 경고를 조회 시에도 노출 */
      ...storedWarningFields(f.validation_warnings),
      ...(wantsFields && args.fields.includes("valid_to")       ? { valid_to: f.valid_to ?? null }             : {}),
      ...(wantsFields && args.fields.includes("affect")         ? { affect: f.affect ?? null }                 : {}),
      ...(wantsFields && args.fields.includes("ema_activation") ? { ema_activation: f.ema_activation ?? null } : {}),
      ...(args.includeKeyName === true && f.key_id   !== undefined ? { key_id:   f.key_id }   : {}),
      ...(args.includeKeyName === true && f.key_name !== undefined ? { key_name: f.key_name } : {})
    };
    const origin = linkedOrigin(f);
    if (!wantsFields) return { ...projected, ...origin };
    return { ...Object.fromEntries(Object.entries(projected).filter(([key]) => args.fields.includes(key))), ...recallWarningFields(f.metadata), ...origin };
  });

  const hint          = buildRecallHint(
    fragments,
    args,
    { contradictionPending },
    result._topicCandidates ?? []
  );
  const searchEventId = result._searchEventId ?? null;
  /** 응답 메타는 `_meta` 블록만 제공한다 (top-level mirror 없음). */
  return {
    success    : true,
    fragments,
    count      : fragments.length,
    ...recallPageState(result, fragments.length),
    totalTokens: result.totalTokens,
    searchPath : result.searchPath,
    /** context가 이미 주입해 본문을 뺀 파편. id로 다시 조회하면 본문이 온다. */
    ...(result.alreadySeen?.length ? { alreadySeen: result.alreadySeen } : {}),
    _meta: {
      searchEventId,
      hints      : hint ? [hint] : [],
      suggestion : result._suggestion ?? undefined,
      ...(result._evidence ? { evidence: result._evidence } : {}),
      serverTime : serverTimeMeta()
    }
  };
}

/**
 * format에 맞는 recall 응답을 만든다. format:"pack"은 caseMode가 아닌 결과에만 적용하며,
 * fragments 대신 답 꾸러미(pack)를 싣는다. 기본 형식은 buildRecallResponse 결과에 출처 열
 * (origin, trust_tier, MEMENTO_PROVENANCE=on)과 검토 대기 표지(pending_review, low_trust)를 더한다. caseMode는 buildRecallResponse 결과 그대로다.
 *
 * @param {Object} result - mgr.recall() 반환값
 * @param {Object} ctx    - buildRecallResponse 인자와 pack 조회 범위(packScope)
 * @returns {Promise<Object>}
 */
async function recallResponse(result, ctx) {
  const base = buildRecallResponse(result, ctx);
  if (result.caseMode) return base;
  const respond = ctx.args.format === "pack" ? toPackResponse : withRecallAnnotations;
  return respond(base, result.fragments, ctx.packScope, ctx.args);
}

/**
 * fragment 를 지운다(행 삭제). permanent 계층은 `force=true` 일 때만 지운다.
 *
 * `id` 또는 `topic` 이 필요하다. `topic` 은 한 번에 200건까지 지운다.
 * `dryRun=true` 면 지우지 않고 대상, 보호 수, 연결 링크 수, 연쇄 정리 예상 건수를 반환한다.
 *
 * @param {Object} args - `{ id?, topic?, force?, dryRun?, workspace?, agentId? }`.
 * @returns {Promise<Object>} `{ success, deleted, protected, purged? }` 또는 `{ success, dryRun, simulated }`.
 */
export async function tool_forget(args) {
  if (invalidDryRun(args)) return invalidDryRunResponse();
  const idAlias = args.fragment_id ?? args.fragmentId;
  if (args.id === undefined && idAlias !== undefined) args.id = idAlias;
  delete args.fragment_id;
  delete args.fragmentId;
  if (!args.id && !args.topic) return rejectedInput("id or topic is required", "id", "one_required", { allowed: ["id", "topic"] });
  const mgr = MemoryManager.getInstance();
  return withAudit("forget", args, async (a, sessionId) => {
    const result = await mgr.forget(a);
    // 호출 대상이 실패를 직접 로그로 남긴다
    SessionActivityTracker.record(sessionId, { ...activityOwner(args), tool: "forget" }).catch(ignoreError("memory.session_activity"));
    /**
     * 미리보기 여부는 처리기 응답으로 판정한다. 미리보기를 지원하지 않는 지정 방식에서 dryRun이 무시되고
     * 실제로 지웠다면 감사 이벤트를 남겨야 하기 때문이다. 미리보기는 실제 삭제가 아니므로 피드백을 요청하지 않는다.
     */
    const simulated = result?.dryRun === true;
    const response  = simulated
      ? { success: true, ...result }
      : await withFeedbackMeta("forget", sessionId, { success: true, ...result });
    return {
      response,
      auditOnSuccess: {
        fragmentId: a.id    || "-",
        topic     : a.topic || "-",
        details   : result.deleted ? `deleted ${result.deleted}` : undefined
      },
      auditEvents: simulated ? null : toolAudit.forgetAuditEvent(a, result)
    };
  }, { fragmentId: args.id || "-" }, { action: "memory.forget", target: toolAudit.forgetTarget(args) });
}

/**
 * 두 fragment 사이에 명시적 관계 링크를 생성한다.
 *
 * `relationType` 예: `resolved_by`, `caused_by`, `contradicts`, `part_of`,
 * `related_to`, `preceded_by`. 방향성 링크에 한해 `LinkIntegrityChecker` 가
 * 순환 advisory 를 기록한다 (fail-open, 차단하지 않음).
 *
 * @param {Object} args - `{ fromId, toId, relationType, weight?, evidence?,
 *   workspace?, dryRun? }`.
 * @returns {Promise<Object>} `{ success, linkId?, advisory?, error? }`.
 */
export async function tool_link(args) {
  if (invalidDryRun(args)) return invalidDryRunResponse();
  const mgr = MemoryManager.getInstance();
  return withAudit("link", args, async (a, sessionId) => {
    /** LinkIntegrityChecker advisory: 방향성 링크 순환 사전 경고.
     * 차단하지 않음. hasCycle=true 시 checkCycle 내부에서 symbolicMetrics.recordWarning 처리.
     * fromId/toId/relationType 세 값이 모두 있어야 유의미한 체크 가능. */
    try {
      if (a.fromId && a.toId && a.relationType && mgr.linkChecker) {
        const cycleResult = await mgr.linkChecker.checkCycle(
          a.fromId,
          a.toId,
          a.relationType,
          a.agentId || "default",
          a._keyId ?? null
        );
        if (cycleResult.hasCycle) {
          logWarn("link advisory: cycle detected", {
            fromId      : a.fromId,
            toId        : a.toId,
            relationType: a.relationType,
            reason      : cycleResult.reason,
            ruleVersion : cycleResult.ruleVersion
          });
        }
      }
    } catch (err) {
      noteIgnoredError("memory.link_cycle_check", err);
      /** fail-open: checkCycle 내부 예외는 무시하고 기존 link 경로 진행 */
    }

    const result = await mgr.link(a);
    // 호출 대상이 실패를 직접 로그로 남긴다
    SessionActivityTracker.record(sessionId, { ...activityOwner(args), tool: "link" }).catch(ignoreError("memory.session_activity"));
    /** 에이전트가 두 파편을 지목해 이은 것이므로 양 끝을 사용 사건으로 센다. */
    if (result.linked === true) {
      recordUseEvents(USE_KINDS.LINK_EXPLICIT, [a.fromId, a.toId], {
        sourceRef: `link:${a.fromId}:${a.toId}:${a.relationType || "related"}`, sessionId: sessionId ?? null
      });
    }
    return {
      response      : { success: true, ...result },
      auditOnSuccess: { fragmentId: a.fromId || "-", details: `${a.fromId} -> ${a.toId}` },
      auditEvents   : a.dryRun === true ? null : toolAudit.linkAuditEvent(a)
    };
  }, {}, { action: "memory.link", target: toolAudit.fragmentTarget(args.fromId) });
}

/**
 * 파편 링크 한 건 해제. 파편과 다른 링크는 바꾸지 않는다.
 *
 * @param {Object} args - fromId, toId, relationType, dryRun
 * @returns {Promise<Object>}
 */
export async function tool_unlink(args) {
  if (invalidDryRun(args)) return invalidDryRunResponse();
  const mgr = MemoryManager.getInstance();
  return withAudit("unlink", args, async (a, sessionId) => {
    const result = await mgr.unlink(a);
    SessionActivityTracker.record(sessionId, { ...activityOwner(args), tool: "unlink" })
      .catch(err => logWarn("unlink activity record failed", { error: err.message }));
    const changed = result.unlinked === true;
    return {
      response      : { success: !result.error, ...result },
      auditOnSuccess: changed ? { fragmentId: a.fromId, details: `${a.fromId} -x-> ${a.toId}` } : null,
      auditEvents   : changed ? toolAudit.unlinkAuditEvent(a) : null
    };
  }, {}, { action: "memory.unlink", target: toolAudit.fragmentTarget(args.fromId) });
}

/**
 * 재시도 안전 실행기.
 *
 * `idempotencyKey`가 주어지면 첫 호출의 응답을 기록하고, 같은 키의 재호출에는
 * 본래 작업을 다시 수행하지 않고 그 응답을 그대로 돌려준다. 네트워크가 끊겨
 * 응답을 못 받은 클라이언트가 다시 부를 때 이력이 두 번 쌓이는 것을 막는다.
 *
 * 키가 없으면 아무것도 하지 않고 그대로 실행한다. 기존 호출 방식은 그대로다.
 *
 * @param {string}   tool
 * @param {Object}   args
 * @param {Function} run  실제 작업. 응답 객체를 반환한다.
 * @returns {Promise<Object>}
 */
async function withIdempotency(tool, args, run) {
  const key = args?.idempotencyKey;
  if (!key) return run();

  const keyId    = args._keyId ?? null;
  const agentId  = args.agentId ?? "default";
  const recorded = await findRecordedResponse(tool, key, keyId, agentId);
  if (recorded) return { ...recorded, idempotentReplay: true };

  const response = await run();
  /** 실패한 호출을 기록하면 고쳐서 같은 키로 다시 보낸 호출이 앞선 실패를 돌려받는다. */
  if (response?.success !== false) await recordResponse(tool, key, response, keyId, agentId);
  return response;
}

/**
 * 기존 fragment 의 속성을 수정한다.
 *
 * 바꾼 본문이 같은 범위의 다른 파편과 같으면 수정하지 않고 `code: "duplicate"`와
 * `existingId`를 돌려준다(두 파편은 그대로 둔다). 주요 갱신 필드: `content`, `importance`,
 * `keywords`, `assertionStatus`(observed/inferred/verified/rejected), `resolutionStatus`,
 * `phase`, `outcome`. dryRun은 멱등 기록을 남기지 않는다.
 *
 * @param {Object} args - `{ id, ...updateFields, dryRun?, workspace? }`.
 * @returns {Promise<Object>} `{ success, updated, code?, merged?, existingId? }`.
 */
export async function tool_amend(args) {
  try {
    assertMasterPeerScope(args);
  } catch (err) {
    return toolErrorResponse(err, "amend");
  }
  if (invalidDryRun(args)) return invalidDryRunResponse();
  const mgr = MemoryManager.getInstance();
  /** 미리보기 응답을 멱등 기록으로 남기면 같은 키의 실제 수정이 그 미리보기를 돌려받는다. */
  const idempotent = args.dryRun === true ? (_tool, _args, run) => run() : withIdempotency;
  return idempotent("amend", args, () => withAudit("amend", args, async (a, sessionId) => {
    const result = await mgr.amend(a);
    // 호출 대상이 실패를 직접 로그로 남긴다
    SessionActivityTracker.record(sessionId, { ...activityOwner(args), tool: "amend", fragmentId: a.id }).catch(ignoreError("memory.session_activity"));
    /** 검증 완료 표시는 파편을 지목한 사용이다. 같은 파편의 같은 날 검증은 한 번만 센다. */
    if (result.updated === true && a.dryRun !== true && a.assertionStatus === "verified") {
      recordUseEvents(USE_KINDS.VERIFIED, [a.id], {
        sourceRef: `verified:${new Date().toISOString().slice(0, 10)}`, sessionId: sessionId ?? null
      });
    }
    /** success 는 result.updated(boolean) — withAudit의 기본 success:true 를 덮어쓴다. */
    const amended  = withFixes({ success: result.updated, ...result }, result.updated === true
      ? [{ id: a.id, warnings: result.validation_warnings }] : []);
    /** 실제 갱신이 일어난 경우에만 피드백을 요청한다. */
    const response = result.updated === true
      ? await withFeedbackMeta("amend", sessionId, amended)
      : amended;
    return {
      response,
      auditOnSuccess: {
        fragmentId: a.id,
        success   : result.updated,
        details   : result.code === "duplicate" ? `duplicate of ${result.existingId}` : undefined
      },
      auditEvents: a.dryRun === true ? null : toolAudit.amendAuditEvents(a, result)
    };
  }, { fragmentId: args.id }, { action: "memory.amend", target: toolAudit.fragmentTarget(args.id) }));
}

/**
 * 세션 종료 시점에 요약·결정·해결된 에러·신규 절차·미해결 질문을 narrative 형태로
 * 영속화한다. recall/context 와 동일한 `_meta` 구조를 사용하며 추가로
 * `_meta.link_suggestions[]` 를 포함한다.
 *
 * @param {Object} args - `{ summary[], decisions[], errors_resolved[],
 *   new_procedures[], open_questions[], narrative_summary, sessionId,
 *   task_effectiveness?, workspace? }`.
 * @returns {Promise<Object>} `{ success, count, ..., _meta }`.
 */
export async function tool_reflect(args) {
  /** 미리보기가 없다. 멱등 기록보다 먼저 거부해야 거부 응답이 그 키의 기록으로 남지 않는다. */
  if (requestsDryRun(args)) return noDryRunResponse("reflect");
  const wsWarning = checkMissingWorkspace("reflect", args);
  const mgr = MemoryManager.getInstance();
  return withIdempotency("reflect", args, () => withAudit("reflect", args, async (a, sessionId) => {
    const result = await mgr.reflect(a);
    // 호출 대상이 실패를 직접 로그로 남긴다
    SessionActivityTracker.record(sessionId, { ...activityOwner(args), tool: "reflect" }).catch(ignoreError("memory.session_activity"));
    // 호출 대상이 실패를 직접 로그로 남긴다
    SessionActivityTracker.markReflected(sessionId).catch(ignoreError("memory.session_mark_reflected"));
    /** recall/context 와 동일한 `_meta` 블록 + `link_suggestions[]` 동봉. */
    const { _link_suggestions, _link_suggestions_omitted, _searchEventId, _memento_hint, _suggestion, ...restResult } = result;
    return {
      response: {
        success: true,
        ...restResult,
        _meta: {
          searchEventId    : _searchEventId ?? null,
          hints            : _memento_hint ? [_memento_hint] : [],
          suggestion       : _suggestion ?? undefined,
          link_suggestions : Array.isArray(_link_suggestions) ? _link_suggestions : [],
          ...(_link_suggestions_omitted > 0 ? { link_suggestions_omitted: _link_suggestions_omitted } : {}),
          ...(wsWarning ? { warnings: [wsWarning] } : {}),
          serverTime       : serverTimeMeta()
        }
      },
      auditOnSuccess: { sessionId: a.sessionId, count: result.count },
      auditEvents   : toolAudit.reflectAuditEvent(result)
    };
  }, {}, { action: "memory.reflect" }));
}

/**
 * 세션 시작 시 호출하는 Core/Working Memory 로더.
 *
 * preference/error/procedure/decision 등 지정된 type 의 앵커 파편과 최근
 * 활성 파편을 `tokenBudget` 한도 내에서 묶어 반환한다.
 *
 * @param {Object} args - `{ tokenBudget?, types?, structured?, workspace? }`.
 * @returns {Promise<Object>} `{ success, fragments, ..., _meta }`.
 */
export async function tool_context(args) {
  const mgr       = MemoryManager.getInstance();
  const sessionId = await resolveSegmentedSessionId(args);
  try {
    assertAllWorkspacesAuthorized(args);
    const agentScope = assertMasterPeerScope(args);
    const result = await mgr.context(args);
    // 호출 대상이 실패를 직접 로그로 남긴다
    SessionActivityTracker.record(sessionId, { ...activityOwner(args), tool: "context" }).catch(ignoreError("memory.session_activity"));
    await auditTool(args, "context", {
      success          : true,
      agentScope       : agentScope.auditLabel,
      ...(agentScope._isMaster === true ? { _isMaster: true } : {}),
      includePeerAgents: agentScope.includePeerAgents
    });
    /** 자동 정리가 꺼진 범위면 _meta.retention으로 알린다(RetentionGuard). auto 범위는 응답이 그대로다. */
    const retention = await retentionModeFor(args._keyId ?? null, requestWorkspace(args), { onError: null });
    /** 응답 메타는 `_meta` 블록만 제공한다. */
    return contextResponse(retention ? { ...result, _retention: { mode: retention.mode } } : result);
  } catch (err) {
    logWarn("context failed", { error: err.message });
    return toolErrorResponse(err, "context");
  }
}

/**
 * 직전 도구 호출 결과의 유용성을 피드백으로 기록한다.
 *
 * `relevant=true` 이면 fragment_ids 간 링크 weight 를 reinforce, false 면
 * decay 한다 (`ENABLE_RECONSOLIDATION=true` 환경 변수 활성 시).
 *
 * @param {Object} args - `{ tool_name, relevant, sufficient?, fragment_ids?,
 *   search_event_id?, reason? }`.
 * @returns {Promise<Object>} `{ success, recorded, ... }`.
 */
export async function tool_toolFeedback(args) {
  delete args._sessionId;
  if (args.search_event_id === undefined && args.searchEventId !== undefined) args.search_event_id = args.searchEventId;
  delete args.searchEventId;
  args.tool_name = normalizeFeedbackToolName(args.tool_name);
  const mgr = MemoryManager.getInstance();
  return withIdempotency("tool_feedback", args, async () => {
  try {
    const result = await mgr.toolFeedback(args);
    await auditTool(args, "tool_feedback", {
      tool_name : args.tool_name,
      relevant  : args.relevant,
      sufficient: args.sufficient,
      success   : true
    });
    /**
     * reconsolidation: fragment_ids 간 링크를 decay(relevant=false) 또는 reinforce(relevant=true).
     * not_needed는 작업에 기억이 필요 없었다는 뜻이라 링크를 decay하지 않는다. 이유만 채운 호출은 처음 저장할 때
     * 이미 링크를 바꿨으므로 다시 바꾸지 않는다.
     */
    const notNeeded = normalizeIrrelevanceReason(args) === NOT_NEEDED_REASON;
    if (reconsolidationEnabled() && args.fragment_ids?.length > 0 && !notNeeded && !result.reason_added) {
      const action = args.relevant === false ? "decay" : "reinforce";
      const pool   = getPrimaryPool();
      if (pool) {
        /** 양 끝 파편이 모두 호출 키 범위에 있는 링크만 재통합한다 */
        const scope      = { keyId: args._keyId ?? null, groupKeyIds: args._groupKeyIds ?? null };
        const linkParams = [args.fragment_ids];
        const fromFilter = keyScopeClause(linkParams, "f.key_id", scope);
        const toFilter   = keyScopeClause(linkParams, "t.key_id", scope);
        queryScoped(pool,
          `SELECT l.id FROM ${SCHEMA}.fragment_links l
             JOIN ${SCHEMA}.fragments f ON f.id = l.from_id
             JOIN ${SCHEMA}.fragments t ON t.id = l.to_id
           WHERE (l.from_id = ANY($1) OR l.to_id = ANY($1))
             AND l.deleted_at IS NULL ${fromFilter} ${toFilter}`,
          linkParams
        ).then(({ rows }) => {
          for (const row of rows) {
            reconsolidate(row.id, action, {
              triggeredBy: `tool_feedback:${args.tool_name}`,
              keyId      : args._keyId ?? null
            }).catch(err => logWarn(`[tool_feedback] reconsolidate failed: ${err.message}`));
          }
        }).catch(err => logWarn(`[tool_feedback] reconsolidation link lookup failed: ${err.message}`));
      }
    }
    return { success: true, ...result };
  } catch (err) {
    await auditTool(args, "tool_feedback", {
      tool_name: args.tool_name,
      success  : false,
      details  : err.message
    });
    return toolErrorResponse(err, "tool_feedback");
  }
  });
}

/**
 * 저장소 사용량과 검색 품질 지표를 집계해 반환한다.
 *
 * `searchLatencyMs`, rolling Precision@5, task success rate, search
 * observability(최근 30일) 를 포함한다.
 *
 * @param {Object} args - 추가 인자 없음.
 * @returns {Promise<Object>} `{ success, stats: { ..., searchLatencyMs,
 *   evaluation, searchObservability } }`.
 */
export async function tool_memoryStats(args) {
  delete args._sessionId;
  const mgr = MemoryManager.getInstance();
  try {
    const result          = await mgr.stats();
    const searchMetrics   = await getSearchMetrics();
    const searchLatencyMs = await searchMetrics.getStats();

    const {
      computeRollingPrecision,
      computeTaskSuccessRate,
      computeIrrelevanceBreakdown
    } = await import("../memory/signals/EvaluationMetrics.js");
    const [evaluation, taskSuccess, irrelevance, searchObs] = await Promise.all([
      computeRollingPrecision(100).catch(() => ({ session_relevance_rate: null, precision_at_5: null, sample_sessions: 0, sufficient_rate: null })),
      computeTaskSuccessRate(30).catch(() => ({ success_rate: null, total_sessions: 0 })),
      // 부가 집계라 실패 시 null로 응답한다
      computeIrrelevanceBreakdown(30).catch(ignoreError("memory.stats_irrelevance", null)),
      // 부가 집계라 실패 시 null로 응답한다
      getSearchObservability(30).catch(ignoreError("memory.stats_search", null))
    ]);

    return {
      success: true,
      stats: {
        ...result,
        searchLatencyMs,
        evaluation: {
          rolling_session_relevance_rate: evaluation.session_relevance_rate ?? evaluation.precision_at_5,
          rolling_precision_at_5: evaluation.precision_at_5,
          deprecated_metrics     : { rolling_precision_at_5: "rolling_session_relevance_rate" },
          sufficient_rate       : evaluation.sufficient_rate,
          sample_sessions       : evaluation.sample_sessions,
          task_success_rate     : taskSuccess.success_rate,
          task_sessions         : taskSuccess.total_sessions,
          task_completed_rate   : taskSuccess.completed_rate ?? null,
          task_outcome_reported : taskSuccess.outcome_reported_sessions ?? 0,
          task_outcome_counts   : taskSuccess.outcome_counts ?? null,
          irrelevance_breakdown : irrelevance
        },
        searchObservability: searchObs
      }
    };
  } catch (err) {
    logWarn("memory_stats failed", { error: err.message });
    return { success: false, error: toolErrorMessage(err) };
  }
}

/**
 * 유사 파편을 묶어 대표 파편으로 통합하는 배치 작업.
 *
 * 마스터 키 전용. API 키 호출은 즉시 거절된다.
 *
 * 인자를 받지 않고 전체를 통합한다. 미리보기가 없어 dryRun=true는 거부한다.
 *
 * @param {Object} args
 * @param {Object} [options]
 * @param {Function} [options.onProgress] - 진행 콜백.
 * @returns {Promise<Object>} `{ success, merged?, summary?, error? }`.
 */
export async function tool_memoryConsolidate(args, { onProgress = null } = {}) {
  const keyId = args._keyId ?? null;
  delete args._sessionId;
  if (keyId != null) {
    return { success: false, error: "memory_consolidate is master-key only" };
  }
  if (requestsDryRun(args)) {
    return noDryRunResponse("memory_consolidate");
  }
  const mgr = MemoryManager.getInstance();
  try {
    const result = await mgr.consolidate(onProgress);
    await toolAudit.auditConsolidate(args, { result });
    return { success: true, ...result };
  } catch (err) {
    await toolAudit.auditConsolidate(args, { err });
    return { success: false, error: toolErrorMessage(err) };
  }
}

/**
 * 시작 fragment 에서 caused_by·resolved_by 관계를 1-hop 따라가 이웃 노드와 링크를 반환한다.
 *
 * @param {Object} args - `{ startId, agentId?, includePeerAgents?, workspace?, allWorkspaces? }`.
 * @returns {Promise<Object>} `{ success, startId, nodes, edges, count, error? }`.
 */
export async function tool_graphExplore(args) {
  delete args._sessionId;
  const mgr = MemoryManager.getInstance();
  try {
    assertAllWorkspacesAuthorized(args);
    assertMasterPeerScope(args);
    const result = await mgr.graphExplore(args);
    if (result.error) {
      return { success: false, ...result };
    }
    return { success: true, ...result };
  } catch (err) {
    logWarn("graph_explore failed", { error: err.message });
    return toolErrorResponse(err, "graph_explore");
  }
}

/**
 * 단일 fragment 의 현재 상태, 이전 버전(fragment_versions), 대체 관계 사슬을 반환한다.
 *
 * @param {Object} args - `{ id, agentId?, includePeerAgents?, workspace?, allWorkspaces? }`.
 * @returns {Promise<Object>} `{ success, current, versions, superseded_by_chain, error? }`.
 */
export async function tool_fragmentHistory(args) {
  delete args._sessionId;
  const mgr = MemoryManager.getInstance();
  try {
    assertAllWorkspacesAuthorized(args);
    assertMasterPeerScope(args);
    const result = await mgr.fragmentHistory(args);
    if (result.error) {
      return { success: false, ...result };
    }
    return { success: true, ...result };
  } catch (err) {
    logWarn("fragment_history failed", { error: err.message });
    return toolErrorResponse(err, "fragment_history");
  }
}

/**
 * 호출 범위의 slot 목록을 돌려준다.
 *
 * @param {Object} args - prefix, workspace, agentId, limit, cursor와 서버가 넣은 범위 값
 * @returns {Promise<Object>} `{ success, slots, nextCursor }`
 */
export async function tool_slotList(args) {
  delete args._sessionId;
  try {
    const result = await listSlots(args);
    return { success: true, ...result };
  } catch (err) {
    logWarn("slot_list failed", { error: err.message });
    return toolErrorResponse(err, "slot_list");
  }
}

/**
 * recall 응답에 포함할 힌트를 생성한다.
 * AI가 다음 행동을 능동적으로 결정할 수 있도록 signal + suggestion을 제공.
 *
 * @param {Object[]} fragments       - 응답 프로젝션이 끝난 파편 배열
 * @param {Object}   args            - tool_recall 인자
 * @param {Object}   [flags]         - { contradictionPending }
 * @param {Object[]} [topicCandidates] - topic 0건 시 제안된 근접 topic 후보
 */
function buildRecallHint(fragments, args, flags = {}, topicCandidates = []) {
  if (!fragments.length && Array.isArray(topicCandidates) && topicCandidates.length > 0) {
    const listed = topicCandidates.map(c => `${c.topic}(${c.count}건)`).join(", ");
    const workspaceNote = resolveWorkspaceScope(args).mode === "global_only"
      ? " 현재 조회는 전역(workspace 없음) 범위만 대상으로 합니다. workspace별 기억을 찾으려면 해당 workspace를 지정해 다시 recall 하세요."
      : "";
    return {
      signal    : "topic_mismatch",
      suggestion: `topic '${args?.topic ?? ""}' 파편이 없습니다. 유사 토픽: ${listed}. topic=${topicCandidates[0].topic}으로 재검색하세요.${workspaceNote}`,
      trigger   : "recall"
    };
  }
  if (!fragments.length && resolveWorkspaceScope(args).mode === "global_only") {
    return {
      signal    : "no_results",
      suggestion: "전역(workspace 없음) 범위에서만 검색했으며 결과가 없습니다. workspace별로 저장한 기억을 찾으려면 해당 workspace를 지정해 다시 recall 하세요. 전체 workspace 조회는 master의 관리 목적 호출에서만 allWorkspaces=true로 요청할 수 있습니다.",
      trigger   : "recall"
    };
  }
  if (!fragments.length) {
    return {
      signal    : "no_results",
      suggestion: "이 주제에 대한 기억이 없습니다. 중요한 내용이라면 remember로 저장하세요.",
      trigger   : "remember"
    };
  }
  if (flags.contradictionPending) {
    return {
      signal    : "contradiction_pending",
      suggestion: "반환 파편에 미해결 contradicts 링크가 있습니다. 상충 파편을 확인하고 amend로 정리하거나 잘못된 쪽을 forget 하세요.",
      trigger   : "amend"
    };
  }
  const stale = fragments.filter(f => f.age_days > 30);
  if (stale.length > 0) {
    return {
      signal    : "stale_results",
      suggestion: `${stale.length}개 파편이 30일 이상 경과했습니다. 내용이 여전히 유효한지 확인 후 amend로 갱신하거나 forget으로 정리하세요.`,
      trigger   : "amend"
    };
  }
  if (fragments.length >= 5 && !args.includeContext) {
    return {
      signal    : "consider_context",
      suggestion: "관련 파편이 많습니다. includeContext=true로 재검색하면 전후관계를 함께 볼 수 있습니다.",
      trigger   : "recall"
    };
  }
  return null;
}

/**
 * SKILL.md 의 운영 가이드를 통째로 또는 섹션 단위로 반환한다.
 *
 * Mode preset(`_mode`) 가 활성이고 `section` 인자가 없으면 모드별 override
 * 텍스트가 우선 반환된다. 지원 섹션: release, overview, lifecycle, keywords, search,
 * episode, multiplatform, codex, tools, importance, experiential, cbr, triggers,
 * antipatterns.
 *
 * @param {Object} args - `{ section?: string }`.
 * @returns {Promise<Object>} `{ success, content, section?, mode?, error? }`.
 */
export async function tool_getSkillGuide(args) {
  try {
    /** Mode preset override: 섹션 지정이 없을 때 override 우선 반환 */
    const mode     = args?._mode   ?? null;
    const override = getSkillGuideOverride(mode, args?._isMaster === true);
    if (override && !args?.section) {
      return { success: true, mode, content: override };
    }

    const __filename = fileURLToPath(import.meta.url);
    const skillPath  = path.resolve(path.dirname(__filename), "..", "..", "SKILL.md");
    const content    = fs.readFileSync(skillPath, "utf8");
    const section    = args?.section;

    if (section && SKILL_SECTIONS[section]) {
      const match = content.match(SKILL_SECTIONS[section]);
      if (match) return { success: true, section, content: match[0].trim() };
      return { success: false, error: `Section '${section}' not found in SKILL.md` };
    }

    return { success: true, content };
  } catch (err) {
    logWarn("get_skill_guide failed", { error: err.message });
    return { success: false, error: toolErrorMessage(err) };
  }
}

/**
 * session_rotate 도구 핸들러
 *
 * 현재 세션을 종료하고 동일 컨텍스트(keyId/workspace/permissions)를 이관한 새 세션을 발급한다.
 * rotate 이벤트는 session-audit.log에 NDJSON으로 기록된다 (sessionId 원문은 sha256 16자 해시로만 저장).
 *
 * @param {object} args  - { reason?: string, _sessionId, _keyId, _clientIp?, _userAgent? }
 * @returns {{ success: boolean, newSessionId?: string, expiresAt?: number, rotatedAt?: string, error?: string }}
 */
export async function tool_sessionRotate(args) {
  const sessionId  = args._sessionId  ?? null;
  const keyId      = args._keyId      ?? null;
  const clientIp   = args._clientIp   ?? "unknown";
  const userAgent  = args._userAgent  ?? "unknown";
  const reason     = typeof args.reason === "string" ? args.reason.slice(0, 256) : "user_request";

  if (!sessionId) {
    return { success: false, error: "No active session to rotate" };
  }

  try {
    let requesterIdentity;
    if (args._isMaster === true) {
      requesterIdentity = { keyId: null, isMaster: true };
    } else if (keyId != null) {
      const fresh = await validateApiKeyById(keyId);
      if (!fresh.valid) return { success: false, error: "Session identity is no longer valid" };
      requesterIdentity = {
        keyId: fresh.keyId,
        isMaster: false,
        groupKeyIds: fresh.groupKeyIds ?? null,
        permissions: fresh.permissions ?? null
      };
    } else {
      return { success: false, error: "Session identity cannot be rotated" };
    }
    const rotated = await rotateSession(sessionId, {
      reason,
      requesterIdentity
    });

    /** 감사 로그 기록 — 실패해도 rotate 결과에 영향 없음 */
    // 호출 대상이 실패를 직접 로그로 남긴다
    logSessionRotate({
      keyId,
      oldSessionId: rotated.oldSessionId,
      newSessionId: rotated.newSessionId,
      reason,
      clientIp,
      userAgent
    }).catch(ignoreError("memory.rotate_audit"));

    return {
      success      : true,
      newSessionId : rotated.newSessionId,
      expiresAt    : rotated.expiresAt,
      rotatedAt    : new Date().toISOString()
    };
  } catch (err) {
    logWarn("session_rotate failed", { error: err.message });
    return { success: false, error: toolErrorMessage(err) };
  }
}

/**
 * async batch_remember job 의 상태를 조회한다.
 * @param {{jobId: string}} args
 * @returns {Promise<{success: boolean, jobId: string, status: object|null}>}
 */
export async function tool_batchStatus(args) {
  const { getBatchJobStatus } = await import("../redis.js");
  const caller = { keyId: args._keyId ?? null, isMaster: args._isMaster === true };
  return { success: true, jobId: args.jobId, status: visibleBatchStatus(await getBatchJobStatus(args.jobId), caller) };
}

/**
 * 호출 주체가 볼 수 있는 작업 상태. 다른 키가 만든 작업은 없는 작업(null)으로 답한다.
 * master는 모든 작업을 본다. 소유 키 기록이 없는 옛 작업은 그대로 보여 준다.
 *
 * @param {Record<string, string>|null} status
 * @param {{ keyId: string|null, isMaster: boolean }} caller
 * @returns {Record<string, string>|null}
 */
export function visibleBatchStatus(status, { keyId, isMaster }) {
  if (!status) return null;
  const { owner_key_id: owner, ...rest } = status;
  if (owner === undefined || isMaster) return rest;
  return owner === (keyId ?? "") ? rest : null;
}

/* 단위 테스트용 export */
export { buildRecallHint, hasPendingContradictions };
