/**
 * JSON-RPC 핸들러
 *
 * 작성자: 최진호
 * 작성일: 2026-01-30
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SUPPORTED_PROTOCOL_VERSIONS, DEFAULT_PROTOCOL_VERSION, inputErrorFormat } from "./config.js";
import { buildServerInstructions } from "./server-instructions.js";
import { SymbolicPolicyViolationError } from "./symbolic/errors.js";
import { filterTools } from "./memory/ModeRegistry.js";

const __filename = fileURLToPath(import.meta.url);
const PKG_VERSION = JSON.parse(fs.readFileSync(path.resolve(path.dirname(__filename), "..", "package.json"), "utf8")).version;
import { getToolsDefinition } from "./tools/index.js";
import { TOOL_REGISTRY }     from "./tool-registry.js";
import { PROMPTS, getPrompt as getPromptContent } from "./tools/prompts.js";
import { RESOURCES, readResource as readResourceContent } from "./tools/resources.js";
import {
  recordRpcMethod,
  recordToolExecution,
  recordToolResponseChars,
  recordProtocolNegotiation,
  recordError,
  recordRbacDenied,
  recordInputCorrected
} from "./metrics.js";
import { logInfo, logWarn, logError } from "./logger.js";
import { buildAuditActor }  from "./logging/audit.js";
import { checkPermission }   from "./rbac.js";
import { sanitizeClientName } from "./memory/provenance.js";
import { assertAuthenticatedAgentScope, assertMasterPeerScope } from "./memory/read/AgentScope.js";
import { authorizeWorkspaceRead } from "./memory/read/WorkspaceReadAuthz.js";
import { RESOURCE_READ_SURFACE } from "./memory/read/workspace-read-policy.js";
import { recordToolCall } from "./admin/ToolCallUsage.js";
import { sanitizeGroupGrants, sanitizeShareScopes, requestGroupKeyIds } from "./memory/groupGrants.js";
import { resolveRequestWorkspaceAliases } from "./keys/workspace-alias.js";
import { withSessionRowAuthorization } from "./tools/row-authorization.js";
import { rejectNotProject, withWorkspaceWarning, workspaceAdvice } from "./tools/workspace-missing.js";
import {
  attachArgNotes, dropIgnoredArgs, dropIgnoredContextArgs, ignoredToolArgs, toolSchemas, validateToolArgs
} from "./tools/tool-args.js";
import { correctToolArgs }               from "./tools/arg-corrections.js";
import { guideResult, rejectionFromError, rejectPlaceholders } from "./tools/rejection-guide.js";
import { finishGuidance, logRejection } from "./tools/guidance.js";
import { withQuestionHints } from "./tools/question-hints.js";
import { questionSessionId, withRequestSession } from "./request-session.js";
import { noteAccepted, noteRejectedItems, noteRejection } from "./tools/rejection-tracker.js";
import {
  checkWorkspaceSwitch, countWorkspaceSource, notProjectWarning, rememberSessionWorkspace, renameSessionWorkspace,
  sessionWorkspaceName
} from "./session-workspace.js";

export { validateToolArgs };

/**
 * JSON-RPC 에러 응답 생성
 */
export function jsonRpcError(id, code, message, data) {
  const err                = { code, message };

  if (data !== undefined) {
    err.data             = data;
  }

  return {
    jsonrpc: "2.0",
    id,
    error : err
  };
}

/**
 * JSON-RPC 성공 응답 생성
 */
export function jsonRpcResult(id, result) {
  return {
    jsonrpc: "2.0",
    id,
    result
  };
}

const PROTOCOL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * YYYY-MM-DD 형식이고 달력에 있는 날짜인지 판정한다.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isProtocolDateString(value) {
  if (typeof value !== "string" || !PROTOCOL_DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * 프로토콜 버전 협상
 *
 * 결과는 항상 SUPPORTED_PROTOCOL_VERSIONS 중 하나다.
 * - 값이 없으면 기본 버전
 * - 지원 목록에 있으면 그 값
 * - YYYY-MM-DD 날짜면 그 날짜 이하의 가장 새 지원 버전, 없으면 가장 오래된 지원 버전
 * - 그 밖의 값은 가장 오래된 지원 버전
 *
 * @param {unknown} clientVersion - 클라이언트가 요청한 프로토콜 버전
 * @returns {string} - 협상된 프로토콜 버전
 */
export function negotiateProtocolVersion(clientVersion) {
  const oldestVersion = SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];

  if (clientVersion === undefined || clientVersion === null || clientVersion === "") {
    logInfo(`[Protocol] Client did not specify version, using default: ${DEFAULT_PROTOCOL_VERSION}`);
    return DEFAULT_PROTOCOL_VERSION;
  }

  if (typeof clientVersion === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(clientVersion)) {
    logInfo(`[Protocol] Client requested ${clientVersion}, supported - using requested version`);
    return clientVersion;
  }

  const shown = JSON.stringify(clientVersion)?.slice(0, 40) ?? String(clientVersion);

  if (!isProtocolDateString(clientVersion)) {
    logWarn(`[Protocol] Client requested malformed version ${shown} - using oldest: ${oldestVersion}`);
    return oldestVersion;
  }

  /** 지원 목록은 최신순이므로 처음 만나는 이하 버전이 가장 가까운 하위 버전이다. */
  const fallbackVersion = SUPPORTED_PROTOCOL_VERSIONS.find(v => v <= clientVersion) ?? oldestVersion;
  logInfo(`[Protocol] Client requested ${shown}, not in supported list - using ${fallbackVersion}`);
  return fallbackVersion;
}

/**
 * initialize 핸들러
 */
export async function handleInitialize(params, sessionData = null) {
  const startTime        = process.hrtime.bigint();

  try {
    // 클라이언트가 요청한 프로토콜 버전 확인
    const clientVersion      = params?.protocolVersion;
    const negotiatedVersion  = negotiateProtocolVersion(clientVersion);

    // 프로토콜 버전 협상 메트릭 기록
    recordProtocolNegotiation(clientVersion, negotiatedVersion);

    const aiInstructions     = buildServerInstructions(negotiatedVersion, SUPPORTED_PROTOCOL_VERSIONS);

    const toolCount = getSessionTools(sessionData).length;
    const result = {
      protocolVersion: negotiatedVersion,
      serverInfo     : {
        name       : "anchormind-server",
        version    : PKG_VERSION,
        description: `Memento MCP - Fragment-Based Memory Server (도구 ${toolCount}개)

주요 기능:
- 파편 기반 기억 시스템 (Fragment-Based Memory)
- 3계층 검색 (Redis L1 → PostgreSQL L2 → pgvector L3) + RRF 하이브리드 병합
- 비동기 임베딩 + 자동 관계 생성 (EmbeddingWorker → GraphLinker 이벤트 체인)
- 시간-의미 복합 랭킹 (anchorTime 기준 시간 근접도, asOf로 기준 시각 지정)
- Core Memory / Working Memory 분리 (스마트 캡 + 유형별 슬롯 제한)
- recall 페이지네이션 (cursor 기반)
- 다차원 GC 정책 (utility_score + fact/decision 고립 파편 정리)
- TTL 기반 기억 계층 관리 + 지수 감쇠
- 에러 인과 관계 그래프 (RCA) + 소급 링킹
- batch_remember multi-row INSERT (24컬럼 × N행, 256KB/500행 chunk, ON CONFLICT 유지; async:true 시 Redis 큐 적재·즉시 반환)
- reflect 5카테고리 BatchRememberProcessor 단일 위임 (summary/decisions/errors_resolved/new_procedures/open_questions)
- MorphemeIndex Consistency Gate (fragments.morpheme_indexed 컬럼, L3 진입 보호, migration-035)
- batchPool 분리 (getBatchPool, application_name='memento-mcp:batch', BATCH_DATABASE_URL 옵션)

지원 프로토콜: ${SUPPORTED_PROTOCOL_VERSIONS.join(", ")}
협상 프로토콜: ${negotiatedVersion}`
      },
      capabilities   : {
        tools: { listChanged: false },
        prompts: { listChanged: false },
        resources: { listChanged: false, subscribe: false }
      },
      instructions   : aiInstructions
    };

    // RPC 메서드 호출 메트릭 기록
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("initialize", true, duration);

    return result;
  } catch (err) {
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("initialize", false, duration);
    throw err;
  }
}

/**
 * tools/list 핸들러
 */
function getSessionTools(sessionData) {
  const keyId = sessionData?.keyId ?? null;
  const mode = sessionData?.mode ?? null;
  const isMaster = sessionData?.isMaster === true;
  return filterTools(getToolsDefinition(keyId, isMaster), mode, isMaster).filter(tool =>
    isMaster || TOOL_REGISTRY.get(tool.name)?.meta?.requiresMaster !== true
  );
}

export function handleToolsList(_params, sessionData) {
  const startTime        = process.hrtime.bigint();

  try {
    const tools = getSessionTools(sessionData);

    const result = { tools };

    // RPC 메서드 호출 메트릭 기록
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("tools/list", true, duration);

    return result;
  } catch (err) {
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("tools/list", false, duration);
    throw err;
  }
}

/**
 * 이 요청의 workspace. 명시 인자, 세션 workspace, 키 기본 workspace 순서로 정한다.
 *
 * @param {object} args
 * @param {object} sessionData
 * @returns {string|null}
 */
function requestWorkspaceOf(args, sessionData) {
  if (typeof args.workspace === "string" && args.workspace !== "") return args.workspace;
  return sessionWorkspaceName(sessionData) ?? sessionData.defaultWorkspace ?? null;
}

/**
 * _ 접두 인자는 서버만 넣는다. 클라이언트가 보낸 것은 이름과 관계없이 지운다.
 *
 * @param {object} args
 */
function dropClientPrivateArgs(args) {
  for (const key of Object.keys(args)) {
    if (key.startsWith("_")) delete args[key];
  }
}

/** 호출의 workspace 출처를 세고, 성공한 호출이면 세션 workspace에 반영한다. */
async function noteSessionWorkspace(name, args, sessionData, toolResult) {
  if (toolSchemas().get(name)?.properties?.workspace) countWorkspaceSource(args, sessionData);
  if (toolResult?.success !== false) await rememberSessionWorkspace(name, args, sessionData);
}

/** 명시 인자가 없을 때 쓰는 workspace와, 공유 workspace 제한을 적용하기 전의 읽기 대상 키 */
function workspaceContextOf(sessionData) {
  const bound = sessionWorkspaceName(sessionData);
  return {
    /** 다른 workspace를 찾을 때 파편마다 공유 제한을 다시 본다 */
    _sharingKeyIds   : sessionData.groupKeyIds ?? null,
    /** 세션 workspace가 키 기본값보다 먼저다 */
    _defaultWorkspace: bound ?? sessionData.defaultWorkspace ?? null,
    _workspaceFrom   : bound !== null ? "session" : "key_default"
  };
}

/**
 * tools/call 핸들러
 */
export function applyTrustedToolContext(params, sessionData) {
  const requiredContext = [
    "keyId", "groupKeyIds", "permissions", "defaultWorkspace", "mode", "sessionId", "isMaster"
  ];
  const trusted = sessionData?.authenticated === true && requiredContext.every(key =>
    Object.prototype.hasOwnProperty.call(sessionData, key)
  );
  if (!trusted) {
    const error = new Error("Authenticated session context required");
    error.code = -32600;
    throw error;
  }

  const explicitMaster = sessionData.isMaster === true;
  const identityConsistent = explicitMaster
    ? sessionData.keyId == null && sessionData.permissions == null
    : sessionData.keyId != null && Array.isArray(sessionData.permissions);
  if (!identityConsistent) {
    const message = explicitMaster
      ? "Authenticated master session has inconsistent identity context"
      : sessionData.keyId == null
        ? "Authenticated non-master session requires an API-key binding; OAuth sessions must be bound to an API key"
        : "Authenticated non-master session requires an API-key permission context";
    const error = new Error(message);
    error.code = -32001;
    throw error;
  }

  if (params.arguments === undefined) params.arguments = {};
  const args = params.arguments;
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    const error = new Error("Tool arguments must be an object");
    error.code = -32602;
    throw error;
  }
  dropClientPrivateArgs(args);
  args._keyId             = sessionData.keyId ?? null;
  args._groupShareScopes  = sanitizeShareScopes(sessionData.groupShareScopes);
  /** 공유 workspace 제한이 있는 그룹 멤버는 이 요청의 workspace(명시 인자, 세션 값, 키 기본값 순서)가 목록 안일 때만 읽는다 */
  args._groupKeyIds       = requestGroupKeyIds(args._keyId, sessionData.groupKeyIds ?? null, args._groupShareScopes, requestWorkspaceOf(args, sessionData));
  args._groupGrants       = sanitizeGroupGrants(sessionData.groupGrants);
  args._permissions       = sessionData.permissions ?? null;
  Object.assign(args, workspaceContextOf(sessionData));
  args._mode              = sessionData.mode ?? null;
  args._sessionId         = sessionData.sessionId ?? null;
  args._clientIp          = sessionData.clientIp ?? "unknown";
  args._userAgent         = sessionData.userAgent ?? "unknown";
  args._isMaster          = sessionData.isMaster === true;
  args._auditActor        = buildAuditActor(sessionData);
  args._clientName        = sanitizeClientName(sessionData.clientName);
  args._deviceName        = sanitizeClientName(sessionData.deviceName);
  return args;
}


/**
 * 호출자가 이 도구를 부를 수 있는지 본다. 없는 도구, 권한 부족, 허용하지 않는 에이전트 범위는 오류를 던진다.
 *
 * @param {string} name
 * @param {object} args 신뢰 맥락을 붙인 인자
 * @returns {object} 도구 등록 정보
 */
function authorizeToolCall(name, args) {
  const entry            = TOOL_REGISTRY.get(name);

  if (!entry) {
    const error          = new Error(`Unknown tool: ${name}`);
    error.code           = -32601;
    throw error;
  }

  /** 키별 도구 호출 수(접속, 목록 조회와 구분한 실제 사용량). 기다리지 않는다. */
  void recordToolCall(args._keyId, name);

  if (entry.meta?.requiresMaster === true && args._isMaster !== true) {
    recordRbacDenied(name, "requires_master");
    const error = new Error(`Permission denied: '${name}' requires master authentication`);
    error.code = -32001;
    throw error;
  }

  /** null permissions는 explicit master에서만 전체 허용한다. */
  if (args._isMaster !== true && !Array.isArray(args._permissions)) {
    const error = new Error("Permission context required for non-master session");
    error.code = -32001;
    throw error;
  }
  const permissionContext = args._isMaster === true ? null : args._permissions;
  const { allowed, required } = checkPermission(permissionContext, name, args._isMaster === true);
  if (!allowed) {
    recordRbacDenied(name, `requires_${required}`);
    const error          = new Error(`Permission denied: '${name}' requires '${required}' permission`);
    error.code           = -32001;
    throw error;
  }
  return entry;
}

/** 동적 범위 권한: peer-agent 조회는 서버가 주입한 master key 컨텍스트만 허용한다. */
function assertAgentScope(name, args) {
  try {
    assertMasterPeerScope(args);
    assertAuthenticatedAgentScope(args);
  } catch (err) {
    if (err.code === "INVALID_PARAMS") {
      err.code = -32602;
      throw err;
    }
    recordRbacDenied(name, "requires_master_peer_scope");
    err.code = -32001;
    throw err;
  }
}

/**
 * 인자를 점검하고 도구를 실행한다. 받아들일 수 없는 인자는 -32602 오류를, 정책 거부는 SymbolicPolicyViolationError를 던진다.
 *
 * @returns {Promise<object>} 도구 처리기의 결과
 */
async function runTool(entry, name, args, { sessionData, resolved, corrections, ignoredContext }) {
  assertAgentScope(name, args);
  rejectPlaceholders(name, args);
  validateToolArgs(name, args, corrections.problems);
  rejectNotProject(name, resolved.kept);
  const workspaceWarnings = [
    notProjectWarning(resolved, sessionData), checkWorkspaceSwitch(name, args, sessionData), await workspaceAdvice(name, args)
  ];
  await authorizeWorkspaceRead(name, args);

  const unknownArgs      = ignoredToolArgs(name, args);
  dropIgnoredArgs(args, unknownArgs);
  const toolResult       = workspaceWarnings.reduce(withWorkspaceWarning, await entry.handler(args));
  await noteSessionWorkspace(name, args, sessionData, toolResult);
  attachArgNotes(toolResult, { ignored: [...ignoredContext, ...unknownArgs], corrected: corrections.corrected });

  // post-processing (예: get_doc → updateAccessStats)
  if (entry.post) {
    entry.post(args, toolResult);
  }

  // 로그 출력
  if (entry.log) {
    const message        = entry.log(args, toolResult);
    if (message) {
      logInfo(`[Tool] ${message}`);
    }
  }
  return toolResult;
}

/** 도구가 { success: false } 또는 { error } 를 돌려줬는지 본다. */
function isFailedResult(toolResult) {
  return toolResult?.isError === true
      || toolResult?.success  === false
      || (toolResult?.error !== undefined && toolResult?.error !== null);
}

/**
 * 도구를 실행하고 결과를 고른다. 입력이나 정책 때문에 처리하지 않은 호출은 고치는 법이 붙은 본문으로 바꾼다.
 * MEMENTO_INPUT_ERROR_FORMAT=protocol이면 바꾸지 않고 오류를 그대로 던져 JSON-RPC 오류로 응답한다.
 *
 * @param {{ tool: string, args: object, sessionId: string|null }} call 거부와 회복을 세는 데 쓰는 호출 정보
 * @param {() => Promise<object>} run
 * @returns {Promise<object>}
 */
async function resultOrRejection(call, run) {
  let toolResult;
  try {
    toolResult = guideResult(call.tool, await run(), call.args);
  } catch (err) {
    const rejection = rejectionFromError(call.tool, err, call.args);
    if (!rejection) throw err;
    toolResult = noteRejection(call, rejection);
    logRejection(call, rejection);
    if (inputErrorFormat() === "protocol") throw err;
    return toolResult;
  }
  const failed = isFailedResult(toolResult);
  if (failed && Array.isArray(toolResult.problems)) {
    logRejection(call, toolResult);
    return noteRejection(call, toolResult);
  }
  noteRejectedItems(call, toolResult);
  noteAccepted(call, !failed);
  return toolResult;
}

export async function handleToolsCall(params, sessionData = null) {
  const startTime        = process.hrtime.bigint();

  if (!params || typeof params.name !== "string") {
    throw new Error("Tool name is required");
  }

  const name             = params.name;
  const ignoredContext   = dropIgnoredContextArgs(name, params);
  /** 별칭과 문자열로 온 배열은 점검보다 먼저 고친다. 일괄 저장 항목의 workspace를 해석하려면 배열이어야 한다. */
  const corrections      = correctToolArgs(name, params.arguments);
  /** workspace 이름을 정규화하고 별칭을 정식 이름으로 바꾼 뒤 신뢰 맥락을 붙인다. 이후 판정은 모두 정식 이름을 쓴다. */
  await renameSessionWorkspace(sessionData);
  const resolved         = await resolveRequestWorkspaceAliases(params, sessionData);
  const args             = applyTrustedToolContext(params, sessionData);
  const entry            = authorizeToolCall(name, args);
  for (const { rule } of corrections.corrected) recordInputCorrected(name, rule);

  /** 처리기가 인자를 바꾸므로 비교용으로 사본을 둔다 */
  const call             = { tool: name, args: { ...args }, sessionId: args._sessionId };
  const questionSession  = questionSessionId(call.sessionId, sessionData);
  const elapsed          = () => Number(process.hrtime.bigint() - startTime) / 1e9;
  let toolResult;
  try {
    toolResult           = await withRequestSession(questionSession, () => resultOrRejection(call, () =>
      runTool(entry, name, args, { sessionData, resolved, corrections, ignoredContext })));
  } catch (err) {
    recordToolExecution(name, false, elapsed());
    throw err;
  }
  const failed           = isFailedResult(toolResult);
  toolResult             = await finishGuidance(call, await withQuestionHints({ ...call, sessionId: questionSession }, toolResult, failed), failed);
  recordToolExecution(name, !failed, elapsed());
  recordRpcMethod("tools/call", true, elapsed());

  // 커스텀 응답 포맷 (예: send_sms)
  if (entry.formatResponse && !failed) {
    return entry.formatResponse(args, toolResult);
  }

  /** MCP spec: 실패한 호출은 isError로 알린다. 텍스트 본문은 성공과 같은 JSON이다. */
  const text             = JSON.stringify(toolResult);
  recordToolResponseChars(name, text.length);
  return { content: [{ type: "text", text }], isError: failed };
}

/**
 * prompts/list 핸들러
 */
export function handlePromptsList(_params) {
  const startTime        = process.hrtime.bigint();

  try {
    const result = {
      prompts: PROMPTS
    };

    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("prompts/list", true, duration);

    return result;
  } catch (err) {
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("prompts/list", false, duration);
    throw err;
  }
}

/**
 * prompts/get 핸들러
 */
export async function handlePromptsGet(params) {
  const startTime        = process.hrtime.bigint();

  if (!params || typeof params.name !== "string") {
    throw new Error("Prompt name is required");
  }

  try {
    const result = await getPromptContent(params.name, params.arguments || {});

    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("prompts/get", true, duration);

    return result;
  } catch (err) {
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("prompts/get", false, duration);
    throw err;
  }
}

/**
 * resources/list 핸들러
 */
export function handleResourcesList(_params) {
  const startTime        = process.hrtime.bigint();

  try {
    const result = {
      resources: RESOURCES
    };

    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("resources/list", true, duration);

    return result;
  } catch (err) {
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("resources/list", false, duration);
    throw err;
  }
}

/**
 * resources/read 핸들러
 */
export async function handleResourcesRead(params, sessionData = null) {
  const startTime        = process.hrtime.bigint();

  if (!params || typeof params.uri !== "string") {
    throw new Error("Resource URI is required");
  }

  const trustedParams = applyTrustedToolContext({ arguments: params }, sessionData);
  const isMaster = trustedParams._isMaster === true;
  const permission = checkPermission(
    isMaster ? null : trustedParams._permissions, "recall", isMaster
  );
  if (!permission.allowed) {
    const error = new Error("Resource read permission denied");
    error.code = -32001;
    throw error;
  }
  try {
    assertMasterPeerScope(trustedParams);
    assertAuthenticatedAgentScope(trustedParams);
  } catch (err) {
    err.code = err.code === "INVALID_PARAMS" ? -32602 : -32001;
    throw err;
  }
  await authorizeWorkspaceRead(RESOURCE_READ_SURFACE, trustedParams);

  try {
    const result = await readResourceContent(trustedParams.uri, trustedParams);

    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("resources/read", true, duration);

    return result;
  } catch (err) {
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("resources/read", false, duration);
    throw err;
  }
}

/**
 * JSON-RPC 요청 디스패처
 */
export async function dispatchJsonRpc(msg, sessionData = null) {
  if (!msg || typeof msg !== "object") {
    return { kind: "error", response: jsonRpcError(null, -32600, "Invalid Request") };
  }

  const jsonrpc             = msg.jsonrpc || "2.0";
  const id                  = Object.prototype.hasOwnProperty.call(msg, "id") ? msg.id : undefined;
  const method              = msg.method;
  const params              = msg.params;

  if (jsonrpc !== "2.0") {
    return { kind: "error", response: jsonRpcError(id ?? null, -32600, "Invalid Request", "jsonrpc must be '2.0'") };
  }

  if (typeof method !== "string") {
    return { kind: "error", response: jsonRpcError(id ?? null, -32600, "Invalid Request", "method must be string") };
  }

  const isNotification       = id === undefined;

  /** method → handler 맵. 세션 범위가 필요한 핸들러에 인증 문맥을 전달한다. */
  const METHOD_MAP = {
    "initialize"      : () => handleInitialize(params, sessionData),
    "ping"            : () => { recordRpcMethod("ping", true, 0); return {}; },
    "tools/list"      : () => handleToolsList(params, sessionData),
    "tools/call"      : () => handleToolsCall(params, sessionData),
    "prompts/list"    : () => handlePromptsList(params),
    "prompts/get"     : () => handlePromptsGet(params),
    "resources/list"  : () => handleResourcesList(params),
    "resources/read"  : () => handleResourcesRead(params, sessionData),
  };

  try {
    if (method === "notifications/initialized") {
      return { kind: "accepted" };
    }

    const handler = METHOD_MAP[method];

    if (handler) {
      const result = await withSessionRowAuthorization(sessionData, handler);

      if (isNotification) {
        return { kind: "accepted" };
      }
      return { kind: "ok", response: jsonRpcResult(id, result) };
    }

    if (isNotification) {
      return { kind: "accepted" };
    }

    return { kind: "ok", response: jsonRpcError(id, -32601, `Method not found: ${method}`) };
  } catch (err) {
    if (isNotification) {
      return { kind: "accepted" };
    }

    /** Symbolic hard gate 위반 — 전용 코드 -32003 */
    if (err instanceof SymbolicPolicyViolationError) {
      recordError(method, -32003);
      return {
        kind    : "ok",
        response: {
          jsonrpc: "2.0",
          id,
          error  : {
            code   : -32003,
            message: err.message,
            data   : {
              violations  : err.violations,
              fragmentType: err.meta?.fragmentType ?? null
            }
          }
        }
      };
    }

    logError(`[ERROR] ${method}:`, err);
    const errorCode        = err.code || -32603;
    /** -32001은 인증/권한 전용 안전 메시지다. 내부 예외(-32603)는 계속 숨긴다. */
    const errorMessage     = [-32601, -32602, -32001].includes(errorCode)
      ? err.message
      : "Internal error";

    // 에러 메트릭 기록
    recordError(method, errorCode);

    return { kind: "ok", response: jsonRpcError(id, errorCode, errorMessage) };
  }
}
