/**
 * Prometheus 메트릭
 *
 * 작성자: 최진호
 * 작성일: 2026-02-13
 */

import prometheus        from "prom-client";

import { SUPPORTED_PROTOCOL_VERSIONS } from "./protocol-versions.js";
import { metricsDefaultMode } from "../config/metrics.js";
import { ignoredErrorCounts } from "./ignored-errors.js";

/** 레지스트리 */
export const register    = new prometheus.Registry();

/** 응답을 막지 않으려고 의도해서 버린 오류. 위치별 누적 건수를 수집 시점에 옮긴다(lib/ignored-errors.js). */
const _ignoredReported = new Map();
export const ignoredErrorsTotal = new prometheus.Counter({
  name      : "memento_ignored_errors_total",
  help      : "Errors deliberately ignored so that a request or job can continue, by site",
  labelNames: ["site"],
  registers : [register],
  collect() {
    for (const [site, count] of ignoredErrorCounts()) {
      const delta = count - (_ignoredReported.get(site) ?? 0);
      if (delta > 0) {
        this.inc({ site }, delta);
        _ignoredReported.set(site, count);
      }
    }
  }
});

export const legacyUnboundAgentScopeTotal = new prometheus.Counter({
  name: "mcp_legacy_unbound_agent_scope_total",
  help: "Requests using the temporary unbound agent identity compatibility path",
  registers: [register]
});

/** 기본 메트릭 활성화 (CPU, 메모리 등) — 단위 테스트 환경에서 MEMENTO_METRICS_DEFAULT=off 로 비활성화 */
if (metricsDefaultMode() === "on") {
  prometheus.collectDefaultMetrics({
    register,
    prefix: "mcp_"
  });
}

/** HTTP 요청 카운터 */
export const httpRequestsTotal = new prometheus.Counter({
  name      : "mcp_http_requests_total",
  help      : "Total number of HTTP requests",
  labelNames: ["method", "endpoint", "status"],
  registers : [register]
});

/** HTTP 요청 지속 시간 */
export const httpRequestDuration = new prometheus.Histogram({
  name      : "mcp_http_request_duration_seconds",
  help      : "HTTP request duration in seconds",
  labelNames: ["method", "endpoint", "status"],
  buckets   : [0.01, 0.05, 0.1, 0.5, 1, 2, 5],
  registers : [register]
});

export const adminFragmentListDuration = new prometheus.Histogram({
  name: "memento_admin_fragment_list_stage_seconds",
  help: "Database latency for the admin fragment list and exact total",
  labelNames: ["stage", "mode"],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  registers: [register]
});

/**
 * 검색 결과 접근 기록의 단계별 시간. access는 결과 파편의 접근 횟수·EMA 갱신(incrementAccess),
 * linked는 연결 파편의 접근 시각 갱신(touchLinked)이다. 둘은 응답 뒤에 따로 돈다.
 */
export const searchAccessEffectDuration = new prometheus.Histogram({
  name: "memento_search_access_effect_seconds",
  help: "Background access bookkeeping latency after a search, by stage",
  labelNames: ["stage", "outcome"],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  registers: [register]
});

export const searchEventGcRuns = new prometheus.Counter({
  name: "memento_search_event_gc_runs_total",
  help: "Search event retention cleanup runs by outcome",
  labelNames: ["outcome"],
  registers: [register]
});

export const searchEventGcRows = new prometheus.Counter({
  name: "memento_search_event_gc_rows_total",
  help: "Search event rows deleted by retention cleanup",
  registers: [register]
});

/** JSON-RPC 메서드 호출 카운터 */
export const rpcMethodCalls = new prometheus.Counter({
  name      : "mcp_rpc_method_calls_total",
  help      : "Total number of JSON-RPC method calls",
  labelNames: ["method", "success"],
  registers : [register]
});

/** JSON-RPC 메서드 지속 시간 */
export const rpcMethodDuration = new prometheus.Histogram({
  name      : "mcp_rpc_method_duration_seconds",
  help      : "JSON-RPC method duration in seconds",
  labelNames: ["method"],
  buckets   : [0.01, 0.05, 0.1, 0.5, 1, 2, 5],
  registers : [register]
});

/** 도구 실행 카운터 */
export const toolExecutionsTotal = new prometheus.Counter({
  name      : "mcp_tool_executions_total",
  help      : "Total number of tool executions",
  labelNames: ["tool", "success"],
  registers : [register]
});

/** 도구 실행 지속 시간 */
export const toolExecutionDuration = new prometheus.Histogram({
  name      : "mcp_tool_execution_duration_seconds",
  help      : "Tool execution duration in seconds",
  labelNames: ["tool"],
  buckets   : [0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10, 30],
  registers : [register]
});

/** 도구 응답 전체의 글자 수. 본문만 세는 memento_injection_tokens와 달리 필드 이름, 메타, 연결 미리보기까지 센다 */
export const toolResponseChars = new prometheus.Histogram({
  name      : "memento_tool_response_chars",
  help      : "도구 응답 본문(JSON 텍스트)의 글자 수",
  labelNames: ["tool"],
  buckets   : [500, 1000, 2000, 4000, 8000, 12000, 16000, 24000, 32000, 64000],
  registers : [register]
});

/** 응답에 실은 안내와, 그 안내대로 부른 호출 */
export const guidanceTotal = new prometheus.Counter({
  name      : "memento_guidance_total",
  help      : "응답에 실은 안내 수(outcome: shown)와 안내한 파편에 같은 도구를 불러 성공한 수(followed)",
  labelNames: ["code", "outcome"],
  registers : [register]
});

/** 활성 세션 수 (Streamable) */
export const activeSessionsStreamable = new prometheus.Gauge({
  name     : "mcp_active_sessions_streamable",
  help     : "Number of active Streamable HTTP sessions",
  registers: [register]
});

/** 활성 세션 수 (Legacy SSE) */
export const activeSessionsLegacy = new prometheus.Gauge({
  name     : "mcp_active_sessions_legacy",
  help     : "Number of active Legacy SSE sessions",
  registers: [register]
});

/** 자동 앵커 승격 설정 상태 (1=enabled, 0=disabled). */
export const anchorAutoPromotionEnabled = new prometheus.Gauge({
  name     : "mcp_anchor_auto_promotion_enabled",
  help     : "Whether automatic anchor promotion is enabled by configuration",
  registers: [register]
});

/** 서버 기동 시 자동 앵커 승격 설정을 Gauge에 반영한다. */
export function setAnchorAutoPromotionEnabled(enabled) {
  anchorAutoPromotionEnabled.set(enabled === true ? 1 : 0);
}

/** OAuth 토큰 발급 카운터 */
export const oauthTokensIssued = new prometheus.Counter({
  name      : "mcp_oauth_tokens_issued_total",
  help      : "Total number of OAuth tokens issued",
  labelNames: ["grant_type"],
  registers : [register]
});

/** OAuth 토큰 검증 카운터 */
export const oauthTokenValidations = new prometheus.Counter({
  name      : "mcp_oauth_token_validations_total",
  help      : "Total number of OAuth token validations",
  labelNames: ["result"],
  registers : [register]
});

/** 에러 카운터 */
export const errorsTotal = new prometheus.Counter({
  name      : "mcp_errors_total",
  help      : "Total number of errors",
  labelNames: ["type", "code"],
  registers : [register]
});

/** 프로토콜 버전 협상 카운터 */
export const protocolVersionNegotiations = new prometheus.Counter({
  name      : "mcp_protocol_version_negotiations_total",
  help      : "Total number of protocol version negotiations",
  labelNames: ["requested_version", "negotiated_version"],
  registers : [register]
});

/** 인증 시도 카운터 */
export const authenticationAttempts = new prometheus.Counter({
  name      : "mcp_authentication_attempts_total",
  help      : "Total number of authentication attempts",
  labelNames: ["method", "success"],
  registers : [register]
});

/**
 * 세션 수 업데이트
 */
export function updateSessionCounts(streamableCount, legacyCount) {
  activeSessionsStreamable.set(streamableCount);
  activeSessionsLegacy.set(legacyCount);
}

/**
 * HTTP 요청 기록
 */
export function recordHttpRequest(method, endpoint, statusCode, durationSeconds) {
  httpRequestsTotal.inc({
    method,
    endpoint,
    status: statusCode
  });

  httpRequestDuration.observe({
    method,
    endpoint,
    status: statusCode
  }, durationSeconds);
}

/**
 * RPC 메서드 호출 기록
 */
export function recordRpcMethod(method, success, durationSeconds) {
  rpcMethodCalls.inc({
    method,
    success: success ? "true" : "false"
  });

  rpcMethodDuration.observe({ method }, durationSeconds);
}

/**
 * 도구 실행 기록
 */
export function recordToolExecution(toolName, success, durationSeconds) {
  toolExecutionsTotal.inc({
    tool: toolName,
    success: success ? "true" : "false"
  });

  toolExecutionDuration.observe({ tool: toolName }, durationSeconds);
}

/** 도구 응답 본문의 글자 수를 기록한다. */
export function recordToolResponseChars(toolName, chars) {
  toolResponseChars.observe({ tool: toolName }, chars);
}

/**
 * @param {string} code 안내 신호 이름
 * @param {"shown"|"followed"} outcome
 */
export function recordGuidance(code, outcome) {
  guidanceTotal.inc({ code, outcome });
}

/** 오류 종류마다 마지막으로 난 시각(ms) */
const _errorLastSeen = new Map();

/**
 * 에러 기록
 */
export function recordError(errorType, errorCode) {
  const labels = { type: errorType, code: String(errorCode) };
  errorsTotal.inc(labels);
  _errorLastSeen.set(`${labels.type}:${labels.code}`, Date.now());
}

/**
 * 오류가 마지막으로 난 시각. 이 서버가 시작된 뒤 나지 않았으면 null이다.
 *
 * @param {string} errorType
 * @param {string|number} errorCode
 * @returns {number|null} epoch ms
 */
export function errorLastSeenAt(errorType, errorCode) {
  return _errorLastSeen.get(`${errorType}:${errorCode}`) ?? null;
}

/**
 * 프로토콜 버전 값을 라벨 값으로 바꾼다.
 * 지원 목록에 있는 값은 그대로, 비어 있으면 "none", 그 밖은 "other"다.
 *
 * @param {unknown} version
 * @returns {string}
 */
export function protocolVersionLabel(version) {
  if (version === undefined || version === null || version === "") return "none";
  if (typeof version === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(version)) return version;
  return "other";
}

/**
 * 프로토콜 버전 협상 기록
 */
export function recordProtocolNegotiation(requestedVersion, negotiatedVersion) {
  protocolVersionNegotiations.inc({
    requested_version : protocolVersionLabel(requestedVersion),
    negotiated_version: protocolVersionLabel(negotiatedVersion)
  });
}

/**
 * 인증 시도 기록
 */
export function recordAuthenticationAttempt(method, success) {
  authenticationAttempts.inc({
    method,
    success: success ? "true" : "false"
  });
}

/** 인증 거부 카운터 */
export const authDeniedTotal = new prometheus.Counter({
  name      : "memento_auth_denied_total",
  help      : "Total number of authentication denials",
  labelNames: ["reason"],
  registers : [register]
});

/** CORS 거부 카운터 */
export const corsDeniedTotal = new prometheus.Counter({
  name      : "memento_cors_denied_total",
  help      : "Total number of CORS origin denials",
  labelNames: ["reason"],
  registers : [register]
});

/** RBAC 거부 카운터 */
export const rbacDeniedTotal = new prometheus.Counter({
  name      : "memento_rbac_denied_total",
  help      : "Total number of RBAC permission denials",
  labelNames: ["tool", "reason"],
  registers : [register]
});

/** 테넌트 격리 차단 카운터 */
export const tenantIsolationBlockedTotal = new prometheus.Counter({
  name      : "memento_tenant_isolation_blocked_total",
  help      : "Total number of tenant isolation blocks",
  labelNames: ["component"],
  registers : [register]
});

/**
 * 인증 거부 기록
 */
export function recordAuthDenied(reason) {
  authDeniedTotal.inc({ reason });
}

export const toolArgsUnknownTotal = new prometheus.Counter({
  name      : "memento_tool_args_unknown_total",
  help      : "Tool call arguments that are not in the tool inputSchema (counted even when MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN=true)",
  labelNames: ["tool", "field"],
  registers : [register]
});

const inputCounter = (outcome, help) => new prometheus.Counter({
  name: `memento_input_${outcome}_total`, help, labelNames: ["tool", "rule"], registers: [register]
});
export const inputRejectedTotal  = inputCounter("rejected",  "Tool calls that were not processed because of an input or storage-policy rule");
export const inputCorrectedTotal = inputCounter("corrected", "Tool call arguments the server corrected and accepted");
export const inputRecoveredTotal = inputCounter("recovered", "Rejected tool calls followed by a successful corrected call in the same session");

/** 거부한 호출, 고쳐서 받은 인자, 거부 뒤 고쳐서 성공한 호출을 규칙마다 센다. 규칙 이름은 서버가 정한 값이다. */
export const recordInputRejected  = (tool, rule) => inputRejectedTotal.inc({ tool, rule });
export const recordInputCorrected = (tool, rule) => inputCorrectedTotal.inc({ tool, rule });
export const recordInputRecovered = (tool, rule) => inputRecoveredTotal.inc({ tool, rule });

/** 스키마 밖 인자 지표의 필드 라벨 종류 상한. 클라이언트가 정하는 값이라 넘으면 "other"로 센다. */
const UNKNOWN_FIELD_LABEL_MAX = 200;
const unknownFieldLabels      = new Set();

/**
 * 스키마 밖 도구 인자를 센다. 필드 이름이 식별자 형식이 아니거나 라벨 종류가 상한을 넘으면 "other"다.
 *
 * @param {string} tool
 * @param {string} field
 * @returns {boolean} 이 (도구, 필드)를 처음 센 경우 true
 */
export function recordUnknownToolArg(tool, field) {
  const label = `${tool}\u0000${field}`;
  const known = unknownFieldLabels.has(label);
  const usable = /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(field) && (known || unknownFieldLabels.size < UNKNOWN_FIELD_LABEL_MAX);
  if (usable && !known) unknownFieldLabels.add(label);
  toolArgsUnknownTotal.inc({ tool, field: usable ? field : "other" });
  return usable && !known;
}

/**
 * CORS 거부 기록
 */
export function recordCorsDenied(reason) {
  corsDeniedTotal.inc({ reason });
}

/**
 * RBAC 거부 기록
 */
export function recordRbacDenied(tool, reason) {
  rbacDeniedTotal.inc({ tool, reason });
}

/**
 * 테넌트 격리 차단 기록
 */
export function recordTenantIsolationBlocked(component) {
  tenantIsolationBlockedTotal.inc({ component });
}

/** Redis 세션 저장 실패 카운터 */
export const redisSessionSaveFailureTotal = new prometheus.Counter({
  name      : "mcp_redis_session_save_failure_total",
  help      : "Total number of Redis session save failures",
  labelNames: ["operation"],
  registers : [register]
});

/** 세션 복구 결과 카운터 */
export const sessionRecoveryTotal = new prometheus.Counter({
  name      : "mcp_session_recovery_total",
  help      : "Total number of session recovery attempts",
  labelNames: ["result"],
  registers : [register]
});

/** 세션 회전 결과 카운터. outcome은 고정 6종이다. */
export const sessionRotationTotal = new prometheus.Counter({
  name      : "mcp_session_rotation_total",
  help      : "Total number of session rotation requests by outcome",
  labelNames: ["outcome"],
  registers : [register]
});

/** 세션 회전 요청의 rate limit 거부 카운터 */
export const rotateRateLimitedTotal = new prometheus.Counter({
  name      : "mcp_rotate_rate_limited_total",
  help      : "Total number of session rotation requests rejected by the rate limit",
  registers : [register]
});

/** 세션 idle reflect 카운터 */
export const sessionIdleReflectTotal = new prometheus.Counter({
  name      : "mcp_session_idle_reflect_total",
  help      : "Total number of session idle reflect executions",
  registers : [register]
});

/**
 * Redis 세션 저장 실패 기록
 */
export function recordRedisSessionSaveFailure(operation = "save") {
  redisSessionSaveFailureTotal.inc({ operation });
}

/**
 * 세션 복구 결과 기록
 *
 * @param {"same_id_success"|"keyid_mismatch"|"not_found"|"new_session"} result
 */
export function recordSessionRecovery(result) {
  sessionRecoveryTotal.inc({ result });
}

/**
 * 세션 회전 결과 기록
 *
 * @param {"rotated"|"not_found"|"expired"|"forbidden"|"unavailable"|"error"} outcome
 */
export function recordSessionRotation(outcome) {
  sessionRotationTotal.inc({ outcome });
}

/**
 * 세션 회전 rate limit 거부 기록
 */
export function recordRotateRateLimited() {
  rotateRateLimitedTotal.inc();
}

/** Redis에 세션을 저장하지 못해 이 프로세스 메모리에만 둔 세션 수. MEMENTO_REDIS_SESSION_FAIL_CLOSED=true면 대신 503으로 거부한다 */
export const sessionMemoryFallbackTotal = new prometheus.Counter({
  name     : "memento_session_memory_fallback_total",
  help     : "Sessions kept only in process memory because saving them to Redis failed",
  registers: [register]
});

export function recordSessionMemoryFallback() {
  sessionMemoryFallbackTotal.inc();
}

/**
 * 세션 idle reflect 실행 기록
 */
export function recordSessionIdleReflect() {
  sessionIdleReflectTotal.inc();
}

/**
 * OAuth 토큰 발급 기록
 */
export function recordOAuthTokenIssued(grantType) {
  oauthTokensIssued.inc({ grant_type: grantType });
}

/**
 * OAuth 토큰 검증 기록
 */
export function recordOAuthTokenValidation(isValid) {
  oauthTokenValidations.inc({
    result: isValid ? "valid" : "invalid"
  });
}

/** non-API-key OAuth 거부 카운터 */
export const oauthNonApiKeyRejectedTotal = new prometheus.Counter({
  name      : "mcp_oauth_nonapikey_rejected_total",
  help      : "Total number of non-API-key OAuth authentication rejections",
  registers : [register]
});

/** name 기반 client_id 바인딩 등록 카운터 (v2.8.4) */
export const oauthBoundClientRegisteredTotal = new prometheus.Counter({
  name    : "mcp_oauth_bound_client_registered_total",
  help    : "Total number of OAuth clients registered with name-based client_id binding",
  registers: [register]
});

/** name 기반 client_id 바인딩 authorize 진입 카운터 (v2.8.4) */
export const oauthBoundClientAuthorizedTotal = new prometheus.Counter({
  name    : "mcp_oauth_bound_client_authorized_total",
  help    : "Total number of OAuth authorize requests that resolved via bound_key_id path",
  registers: [register]
});

/** name 기반 client_id 바인딩 인증 성공 카운터 (v2.8.4) */
export const oauthBoundClientAuthenticatedTotal = new prometheus.Counter({
  name    : "mcp_oauth_bound_client_authenticated_total",
  help    : "Total number of authentication successes via bound_key_id path",
  registers: [register]
});

/** OAuth auto-registration 차단 카운터 */
export const oauthAutoRegisterBlockedTotal = new prometheus.Counter({
  name      : "mcp_oauth_auto_register_blocked_total",
  help      : "Total number of blocked OAuth auto-registration attempts",
  registers : [register]
});

/**
 * non-API-key OAuth 거부 기록
 */
export function recordOAuthNonApiKeyRejected() {
  oauthNonApiKeyRejectedTotal.inc();
}

/**
 * name 기반 client_id 바인딩 등록 기록 (v2.8.4)
 */
export function recordOAuthBoundClientRegistered() {
  oauthBoundClientRegisteredTotal.inc();
}

/**
 * name 기반 client_id 바인딩 authorize 진입 기록 (v2.8.4)
 */
export function recordOAuthBoundClientAuthorized() {
  oauthBoundClientAuthorizedTotal.inc();
}

/** 관리자 화면 CSP 보고 정책의 위반 보고 수 */
export const adminCspViolationTotal = new prometheus.Counter({
  name      : "memento_admin_csp_violation_total",
  help      : "Total number of report-only CSP violations reported by the admin console",
  labelNames: ["directive"],
  registers : [register]
});

/**
 * 관리자 CSP 위반 기록
 *
 * @param {string} directive
 */
export function recordAdminCspViolation(directive) {
  adminCspViolationTotal.inc({ directive });
}

/** client_id 없이 와서 invalid_request로 거부한 authorization_code 교환 요청 수 */
export const oauthClientIdUncheckedTotal = new prometheus.Counter({
  name     : "mcp_oauth_token_client_id_missing_total",
  help     : "Total number of authorization_code token requests rejected for missing client_id",
  registers: [register]
});

/** client_id 없는 토큰 교환 기록 */
export function recordOAuthClientIdUnchecked() {
  oauthClientIdUncheckedTotal.inc();
}

/**
 * name 기반 client_id 바인딩 인증 성공 기록 (v2.8.4)
 */
export function recordOAuthBoundClientAuthenticated() {
  oauthBoundClientAuthenticatedTotal.inc();
}

/**
 * OAuth auto-registration 차단 기록
 */
export function recordOAuthAutoRegisterBlocked() {
  oauthAutoRegisterBlockedTotal.inc();
}

/** 세션 404 카운터 (sessionId 있으나 복구 불가, 또는 expired) */
export const sessionNotFoundTotal = new prometheus.Counter({
  name      : "mcp_session_404_total",
  help      : "Total number of session-not-found (404) responses",
  registers : [register]
});

/** 인증 저장소(api_keys) 조회 실패 카운터 */
export const authStoreErrorsTotal = new prometheus.Counter({
  name      : "mcp_auth_store_errors_total",
  help      : "Total number of API key store lookups that failed before a key decision",
  labelNames: ["operation"],
  registers : [register]
});

/**
 * 인증 저장소 조회 실패 기록
 *
 * @param {"validate_raw_key"|"validate_by_id"|"session_recheck"} operation
 */
export function recordAuthStoreError(operation) {
  authStoreErrorsTotal.inc({ operation });
}

/** 원시 키 조회가 키를 찾은 출처 카운터. secret=api_key_secrets, legacy=api_keys.key_hash */
export const apiKeyLookupTotal = new prometheus.Counter({
  name      : "memento_api_key_lookup_total",
  help      : "Total number of raw API key lookups that found a key, by credential source",
  labelNames: ["source"],
  registers : [register]
});

/**
 * 원시 키 조회 출처 기록.
 *
 * @param {"secret"|"legacy"} source
 */
export function recordApiKeyLookup(source) {
  apiKeyLookupTotal.inc({ source });
}

/** Origin 거부 카운터 (MCP_STRICT_ORIGIN=true 시 허용 목록 외 Origin 차단) */
export const originRejectedTotal = new prometheus.Counter({
  name      : "mcp_origin_rejected_total",
  help      : "Total number of requests rejected due to disallowed Origin header",
  labelNames: ["origin"],
  registers : [register]
});

/**
 * 프로토콜 버전 거부 카운터 (지원하지 않는 MCP-Protocol-Version 헤더).
 *
 * 세션 negotiatedVersion과의 불일치는 거부하지 않고 재앵커링하므로
 * 이 카운터는 SUPPORTED_PROTOCOL_VERSIONS 목록에 없는 값에만 증가한다.
 * 재앵커링 이벤트는 protocolVersionReanchoredTotal로 별도 집계한다.
 */
export const protocolVersionRejectedTotal = new prometheus.Counter({
  name      : "mcp_protocol_version_rejected_total",
  help      : "Total number of requests rejected due to unsupported MCP-Protocol-Version header",
  labelNames: ["version"],
  registers : [register]
});

/** 프로토콜 버전 재앵커링 카운터 (세션 negotiatedVersion을 헤더 값으로 자가치유) */
export const protocolVersionReanchoredTotal = new prometheus.Counter({
  name      : "mcp_protocol_version_reanchored_total",
  help      : "Total number of session negotiatedVersion self-heal reanchors",
  labelNames: ["from", "to"],
  registers : [register]
});

/** 유효 세션 요청에 함께 온 자격 증명의 판정 결과 */
export const sessionCredentialTotal = new prometheus.Counter({
  name      : "memento_session_credential_total",
  help      : "Requests on a valid session by the credential sent with them (absent, match, invalid, mismatch)",
  labelNames: ["result"],
  registers : [register]
});

/**
 * 유효 세션 요청의 자격 증명 판정 기록
 *
 * @param {"absent"|"match"|"invalid"|"mismatch"} result
 */
export function recordSessionCredential(result) {
  sessionCredentialTotal.inc({ result });
}

/**
 * 세션 404 기록
 */
export function recordSession404() {
  sessionNotFoundTotal.inc();
}

/**
 * Origin 거부 기록
 *
 * @param {string} origin - 거부된 Origin 값
 */
export function recordOriginRejected(origin) {
  originRejectedTotal.inc({ origin: origin || "unknown" });
}

/**
 * 프로토콜 버전 거부 기록 (지원 목록에 없는 값)
 *
 * @param {string} version - 거부된 MCP-Protocol-Version 헤더 값
 */
export function recordProtocolVersionRejected(version) {
  protocolVersionRejectedTotal.inc({ version: version || "unknown" });
}

/**
 * 프로토콜 버전 재앵커링 기록 (세션 negotiatedVersion 불일치 자가치유)
 *
 * @param {string} from - 재앵커링 이전 negotiatedVersion ("null" 문자열 포함 가능)
 * @param {string} to   - 재앵커링 이후 negotiatedVersion (요청 헤더 값)
 */
export function recordProtocolVersionReanchored(from, to) {
  protocolVersionReanchoredTotal.inc({
    from: from === undefined || from === null || from === "null" ? "null" : protocolVersionLabel(from),
    to  : protocolVersionLabel(to)
  });
}

/**
 * 세션 없는 비initialize 요청 중 2026-07-28 이후 개정 방식으로 보이는 요청 카운터.
 * signal: header(MCP-Protocol-Version이 지원 목록 밖), meta(_meta에 프로토콜 버전),
 * header_and_meta(둘 다). 응답은 바꾸지 않는다.
 */
export const modernProtocolAttemptsTotal = new prometheus.Counter({
  name      : "memento_modern_protocol_attempts_total",
  help      : "Session-less non-initialize requests that carry an unsupported MCP-Protocol-Version header or a per-request _meta protocol version",
  labelNames: ["signal"],
  registers : [register]
});

const MODERN_ATTEMPT_SIGNALS = new Set(["header", "meta", "header_and_meta"]);

/**
 * 현대식 프로토콜 시도 기록. signal 값은 세 값 중 하나이고 그 밖의 값은 unknown으로 닫는다.
 *
 * @param {"header"|"meta"|"header_and_meta"} signal
 */
export function recordModernProtocolAttempt(signal) {
  modernProtocolAttemptsTotal.inc({ signal: MODERN_ATTEMPT_SIGNALS.has(signal) ? signal : "unknown" });
}

/**
 * Batch Pool 모니터링 지표
 *
 * BatchRememberProcessor 전용 분리 풀(application_name='memento-mcp:batch')의
 * active/idle 커넥션 수를 Prometheus에 노출한다.
 * pg_stat_activity 필터 조건: application_name = 'memento-mcp:batch'
 */

/** Batch pool 활성(체크아웃) 커넥션 수 */
export const batchPoolActiveConnections = new prometheus.Gauge({
  name     : "mcp_batch_pool_active_connections",
  help     : "Number of active (checked-out) connections in the batch pool",
  registers: [register]
});

/** Batch pool 유휴 커넥션 수 */
export const batchPoolIdleConnections = new prometheus.Gauge({
  name     : "mcp_batch_pool_idle_connections",
  help     : "Number of idle connections in the batch pool",
  registers: [register]
});

/** Batch pool 대기 중인 쿼리 수 */
export const batchPoolWaitingCount = new prometheus.Gauge({
  name     : "mcp_batch_pool_waiting_count",
  help     : "Number of queries waiting for a connection in the batch pool",
  registers: [register]
});

/**
 * Batch pool 지표 갱신
 *
 * @param {{totalCount: number, idleCount: number, waitingCount: number}} stats
 */
export function recordBatchPoolStats(stats) {
  const active = (stats.totalCount || 0) - (stats.idleCount || 0);
  batchPoolActiveConnections.set(Math.max(0, active));
  batchPoolIdleConnections.set(stats.idleCount   || 0);
  batchPoolWaitingCount.set(stats.waitingCount || 0);
}

/** 백그라운드 게이트가 현재 점유 중인 Primary 풀 슬롯 수 */
export const backgroundGateActive = new prometheus.Gauge({
  name     : "mcp_background_gate_active_slots",
  help     : "Primary pool connections currently held by background jobs",
  registers: [register]
});

/** 백그라운드 게이트 슬롯을 기다리는 작업 수 */
export const backgroundGateWaiting = new prometheus.Gauge({
  name     : "mcp_background_gate_waiting",
  help     : "Background jobs queued for a primary pool slot",
  registers: [register]
});

/** 백그라운드 게이트 슬롯 상한 */
export const backgroundGateCapacity = new prometheus.Gauge({
  name     : "mcp_background_gate_capacity",
  help     : "Maximum primary pool connections background jobs may hold at once",
  registers: [register]
});

/**
 * 백그라운드 게이트 지표 갱신
 *
 * @param {{active: number, waiting: number, capacity: number}} stats
 */
export function recordBackgroundGateStats(stats) {
  backgroundGateActive.set(stats.active     || 0);
  backgroundGateWaiting.set(stats.waiting   || 0);
  backgroundGateCapacity.set(stats.capacity || 0);
}

/** 임베딩 세마포어 대기 타임아웃 초과 카운터 */
export const embeddingSemaphoreWaitExceededTotal = new prometheus.Counter({
  name      : "mcp_embedding_semaphore_wait_exceeded_total",
  help      : "Total number of embedding calls that exceeded the semaphore wait timeout",
  registers : [register]
});

/** initialize 요청 IP rate limit 선차단(429) 카운터 */
export const initializeIpRateLimitedTotal = new prometheus.Counter({
  name      : "mcp_initialize_ip_rate_limited_total",
  help      : "Total number of initialize requests rejected by pre-auth IP rate limit",
  registers : [register]
});

/** Legacy SSE(GET /sse) IP rate limit 거절(429) 카운터 */
export const sseRateLimitedTotal = new prometheus.Counter({
  name      : "mcp_sse_rate_limited_total",
  help      : "Total number of legacy SSE connection requests rejected by IP rate limit",
  registers : [register]
});

/** Quota check 캐시 패스(정밀 락 생략) 카운터 */
export const quotaCachePassTotal = new prometheus.Counter({
  name      : "mcp_quota_cache_pass_total",
  help      : "Total number of quota checks that passed via cache without the FOR UPDATE lock",
  registers : [register]
});

/** 임베딩 세마포어 대기 초과 기록 */
export function recordEmbeddingSemaphoreWaitExceeded() {
  embeddingSemaphoreWaitExceededTotal.inc();
}

/** initialize IP rate limit 선차단 기록 */
export function recordInitializeIpRateLimited() {
  initializeIpRateLimitedTotal.inc();
}

/** Legacy SSE IP rate limit 거절 기록 */
export function recordSseRateLimited() {
  sseRateLimitedTotal.inc();
}

/** Quota 캐시 패스 기록 */
export function recordQuotaCachePass() {
  quotaCachePassTotal.inc();
}

/** remember 중복 적중 분류 계수기. 라벨 값은 아래 네 가지로 한정한다. */
export const rememberDuplicateTotal = new prometheus.Counter({
  name      : "mcp_remember_duplicate_total",
  help      : "Total number of remember calls that resolved to an existing fragment, by relation to the request scope",
  labelNames: ["kind"],
  registers : [register]
});

const REMEMBER_DUPLICATE_KINDS = new Set(["same_scope", "other_workspace", "closed", "unknown"]);

/** remember 중복 적중 기록 */
export function recordRememberDuplicate(kind) {
  rememberDuplicateTotal.inc({ kind: REMEMBER_DUPLICATE_KINDS.has(kind) ? kind : "unknown" });
}
