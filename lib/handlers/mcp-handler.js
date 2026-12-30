/**
 * POST /mcp + GET /mcp + DELETE /mcp 핸들러 (Streamable HTTP)
 *
 * 작성자: 최진호
 * 작성일: 2026-04-04
 * 수정일: 2026-10-03
 */

import { resolveClientIp, authStoreUnavailableStatus, AUTH_STORE_RETRY_AFTER_SEC, resourceMetadataChallenge } from "../http/helpers.js";
import { AUTH_STORE_UNAVAILABLE_STATUS, RATE_LIMIT_WINDOW_MS, REDIS_ENABLED, SESSION_TTL_MS, SUPPORTED_PROTOCOL_VERSIONS, sessionIdPolicy } from "../config.js";
import { getRateLimitUsageCached } from "./_ratelimit-cache.js";
import { recordHttpRequest, recordTenantIsolationBlocked, recordSessionRecovery, recordSession404, recordOriginRejected, recordProtocolVersionRejected, recordProtocolVersionReanchored, recordInitializeIpRateLimited, recordModernProtocolAttempt } from "../metrics.js";
import { PROTOCOL_VERSION_META_KEY } from "../protocol-versions.js";
import { readJsonBody } from "../utils.js";
import { sendJSON } from "../compression.js";
import {
  createStreamableSession,
  createStreamableSessionWithId,
  validateStreamableSession,
  closeStreamableSession,
  streamableSessions,
  peekCurrentSegmentId,
  persistStreamableSession
} from "../sessions.js";
import { getSession as getSessionFromRedis } from "../redis.js";
import { bindTokenToSession, getSessionIdByToken } from "../redis.js";
import crypto from "crypto";
import { isInitializeRequest, requireAuthentication, validateAuthentication, extractBearerToken } from "../auth.js";
import { getGroupKeyIds } from "../admin/ApiKeyStore.js";
import { getCachedKeyState, isKeyStateRevoked, sessionKeyContext } from "../keys/key-state-cache.js";
import { identityFromKeyState } from "../keys/key-identity.js";
import { logDebug, logInfo, logWarn } from "../logger.js";
import { jsonRpcError, dispatchJsonRpc } from "../jsonrpc.js";
import { applyCorsOrigin, isOriginAllowed } from "./_common.js";
import { getPreset } from "../memory/ModeRegistry.js";
import { authorizeModePreset } from "../memory/read/WorkspaceReadAuthz.js";
import { readSessionId, isServerIssuedSessionId } from "../session-id.js";
import { sessionRef } from "../logging/session-ref.js";
import { refuseSessionCredential } from "../session-credential.js";
import { clientNameFromInitialize } from "../memory/provenance.js";
import { noteIgnoredError } from "../ignored-errors.js";
import { USAGE, countCall, countUsage } from "../usage/daily-counts.js";
import {
  acceptRootsResponse, announcesRoots, bindSessionWorkspace, deviceHeader, isRootsResponse, rootsRequestFor, sessionWorkspaceContext, workspaceHeader
} from "../session-workspace.js";

/**
 * 인증된 요청에서 토큰-세션 재사용용 캐시 키를 파생한다.
 * 우선순위: Authorization Bearer → memento-access-key → initialize.params.accessKey.
 * 토큰 원문은 저장하지 않고 sha256 단축 해시만 키로 사용한다. master 여부는
 * keyId=null로 추론하지 않고 인증 결과의 명시적 isMaster를 사용한다.
 *
 * 같은 토큰을 여러 에이전트가 쓰면 세션이 합쳐져 한쪽의 workspace가 다른 쪽에 적용된다. 그래서 X-Memento-Workspace
 * 헤더가 있으면 그 값마다 세션을 따로 두고, 작업 폴더를 알려 주는(roots) 클라이언트는 세션을 재사용하지 않는다.
 *
 * @returns {string|null} `<네임스페이스>:<hash16>` 또는 null (토큰을 식별할 수 없거나 세션을 재사용하지 않는 경우)
 */
export function deriveTokenKey(req, msg, authCheck) {
  const workspace = workspaceHeader(req);
  if (!workspace && announcesRoots(msg)) return null;
  const raw = (() => {
    const authHeader = req.headers.authorization;
    if (authHeader) {
      const m = extractBearerToken(authHeader);
      if (m) return m;
    }
    if (req.headers["memento-access-key"]) return req.headers["memento-access-key"];
    if (msg?.method === "initialize" && msg.params?.accessKey) return msg.params.accessKey;
    return null;
  })();

  if (!raw) return null;

  const hash = crypto.createHash("sha256").update(workspace ? `${raw}\u0000${workspace}` : String(raw)).digest("hex").slice(0, 16);
  /** keyId 네임스페이스까지 포함해 cross-tenant 오인식을 차단 */
  const ns = authCheck?.isMaster === true
    ? "master"
    : (authCheck?.keyId ?? "oauth");
  return `${ns}:${hash}`;
}

export function hasSessionIdentityMismatch(existingSession, authResult) {
  if (!existingSession) return false;
  return (existingSession.keyId ?? null) !== (authResult?.keyId ?? null)
    || (existingSession.isMaster === true) !== (authResult?.isMaster === true);
}

export async function reanchorReusedSession(session, identity, persist = null) {
  Object.assign(session, {
    authenticated: true,
    keyId: identity.keyId ?? null,
    groupKeyIds: identity.groupKeyIds ?? null,
    permissions: identity.permissions ?? null,
    defaultWorkspace: identity.defaultWorkspace ?? null,
    mode: identity.mode ?? null,
    isMaster: identity.isMaster === true
  });
  if (persist) {
    const persisted = await persist(session);
    if (persisted !== true) throw new Error("Reused session persistence failed");
  }
  return session;
}

/**
 * JSON 파싱 실패 응답 message 조립.
 * V8 SyntaxError의 위치 정보("... at position N")를 보존해
 * 대용량 배열 요청에서 손상 지점을 특정할 수 있게 한다.
 * body 원문은 포함하지 않는다.
 */
export function buildParseErrorMessage(err) {
  const detail = err instanceof SyntaxError && err.message ? `: ${err.message}` : "";
  return `Parse error${detail}`;
}

/**
 * 메시지 하나의 params._meta에 프로토콜 버전 키가 있는지 본다.
 *
 * @param {unknown} message
 * @returns {boolean}
 */
function _hasMetaProtocolVersion(message) {
  const meta = message?.params?._meta;
  return meta !== null && typeof meta === "object" && Object.hasOwn(meta, PROTOCOL_VERSION_META_KEY);
}

/**
 * 세션 없는 비initialize 요청이 2026-07-28 이후 개정 방식으로 보이는지 판정하는 순수 함수다.
 * MCP-Protocol-Version 헤더가 있고 지원 목록 밖이면 header, params._meta에 프로토콜
 * 버전이 있으면 meta, 둘 다면 header_and_meta, 어느 쪽도 아니거나 initialize면 null이다.
 * 배열 본문은 원소 중 하나라도 _meta 버전을 가지면 meta 신호로 본다.
 *
 * @param {string|undefined} protoHeader - MCP-Protocol-Version 헤더 값
 * @param {unknown}          msg         - 파싱된 요청 본문
 * @returns {"header"|"meta"|"header_and_meta"|null}
 */
export function classifyModernProtocolAttempt(protoHeader, msg) {
  if (isInitializeRequest(msg)) return null;
  const messages = Array.isArray(msg) ? msg : [msg];
  const byHeader = Boolean(protoHeader) && !SUPPORTED_PROTOCOL_VERSIONS.includes(protoHeader);
  const byMeta   = messages.some(_hasMetaProtocolVersion);
  if (byHeader && byMeta) return "header_and_meta";
  if (byHeader)           return "header";
  return byMeta ? "meta" : null;
}

/**
 * 세션 없는 요청의 현대식 시도 여부를 지표에 남긴다. 응답은 바꾸지 않는다.
 */
function _observeModernProtocolAttempt(req, msg) {
  const signal = classifyModernProtocolAttempt(req.headers["mcp-protocol-version"], msg);
  if (signal) recordModernProtocolAttempt(signal);
}

/**
 * tools/call arguments에 서버 인증 컨텍스트를 주입한다 — 순수 함수 (테스트 가능)
 *
 * (1) arguments가 falsy해도 빈 객체를 생성하여 _keyId 주입을 보장한다.
 * (2) 클라이언트가 직접 전송한 _keyId/_groupKeyIds/_sessionId/_permissions/_defaultWorkspace/_isMaster를
 *     무조건 delete 후 서버 인증 결과로 재주입하여 cross-tenant 위조를 차단한다.
 * (3) 감사 로그 목적의 _clientIp/_userAgent도 서버에서만 주입한다 (클라이언트 위조 차단).
 *
 * @param {object} msg - JSON-RPC 메시지 (변형하여 반환)
 * @param {{ sessionId, sessionKeyId, sessionGroupKeyIds, sessionPermissions, sessionDefaultWorkspace, clientIp?, userAgent? }} ctx
 * @returns {object} 동일 msg 참조 (arguments 필드 갱신됨)
 */
export function injectSessionContext(msg, ctx) {
  if (!msg || msg.method !== "tools/call") return msg;

  if (!msg.params) msg.params = {};

  /** arguments가 falsy한 경우 빈 객체 생성 */
  if (!msg.params.arguments) {
    msg.params.arguments = {};
  }

  /** 클라이언트 위조 차단: 클라이언트가 직접 전송한 내부 필드 제거 */
  delete msg.params.arguments._keyId;
  delete msg.params.arguments._groupKeyIds;
  delete msg.params.arguments._groupGrants;
  delete msg.params.arguments._sessionId;
  delete msg.params.arguments._permissions;
  delete msg.params.arguments._defaultWorkspace;
  delete msg.params.arguments._isMaster;
  delete msg.params.arguments._mode;
  delete msg.params.arguments._clientIp;
  delete msg.params.arguments._userAgent;
  delete msg.params.arguments._clientName;
  delete msg.params.arguments._provenance;

  /** 서버 인증 결과로 재주입 */
  msg.params.arguments._sessionId         = ctx.sessionId;
  msg.params.arguments._keyId             = ctx.sessionKeyId;
  msg.params.arguments._groupKeyIds       = ctx.sessionGroupKeyIds;
  msg.params.arguments._permissions       = ctx.sessionPermissions;
  msg.params.arguments._defaultWorkspace  = ctx.sessionDefaultWorkspace;
  msg.params.arguments._isMaster          = ctx.sessionIsMaster === true;
  msg.params.arguments._mode              = ctx.sessionMode;
  msg.params.arguments._clientIp          = ctx.clientIp  ?? "unknown";
  msg.params.arguments._userAgent         = ctx.userAgent ?? "unknown";

  return msg;
}

/**
 * 새로 만들거나 복구한 세션에 인증 결과의 공유 workspace 제한을 적어 둔다. 키 상태 재확인을 끈 설치에서는 이 값을
 * 계속 쓴다(identityFromKeyState).
 *
 * @param {string} sessionId
 * @param {{ groupShareScopes?: object|null }} auth
 * @returns {object}
 */
function rememberShareScopes(sessionId, auth) {
  const scopes  = auth?.groupShareScopes ?? {};
  const session = streamableSessions.get(sessionId);
  if (session) session.groupShareScopes = scopes;
  return scopes;
}

/**
 * 서버가 발급한 형식(UUID)이 아닌 ID의 복구 요청을 처리한다.
 * warn은 기록 후 통과(false 반환), enforce는 404로 응답하고 true를 반환한다.
 *
 * @returns {Promise<boolean>} 응답을 보냈으면 true
 */
/**
 * 429 JSON-RPC 응답을 보낸다.
 *
 * @param {import('http').ServerResponse} res
 * @param {string|number|null} msgId
 */
function _sendTooManyRequests(res, msgId) {
  res.writeHead(429, { "Retry-After": String(Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)) });
  res.end(JSON.stringify(jsonRpcError(msgId, -32000, "Too many requests")));
}

/**
 * 인증 전 키 조회를 IP당 동시 진행 수 안에서 실행한다. 자리가 없으면 429를 보내고 { done: true }를 돌려준다.
 *
 * @param {import('http').ServerResponse} res
 * @param {object} msg
 * @param {{ limiter: import("../rate-limiter.js").DualRateLimiter, clientIp: string }} preAuth
 * @param {() => Promise<object>} run  { done, ... } 형태의 결과를 돌려주는 함수
 * @returns {Promise<object>}
 */
async function _withPreAuthSlot(res, msg, preAuth, run) {
  const release = preAuth.limiter.acquirePreAuth(preAuth.clientIp);
  if (!release) {
    _sendTooManyRequests(res, msg?.id ?? null);
    return { done: true };
  }
  try {
    return await run();
  } finally {
    release();
  }
}

/**
 * 서버에 없는(만료되었거나 재시작으로 사라진) 세션 id의 복구. 인증 전 IP 제한과 동시 조회 제한 안에서
 * 현재 자격 증명을 다시 확인하고 같은 id로 세션을 다시 만든다.
 */
async function _recoverMissingSession(req, res, msg, sessionId, preAuth, reanchorProtoValue) {
  if (await _rejectNonIssuedRecovery(req, res, msg, sessionId)) return { done: true };
  if (!preAuth.limiter.allow(preAuth.clientIp, null)) {
    _sendTooManyRequests(res, msg?.id ?? null);
    return { done: true };
  }
  return _withPreAuthSlot(res, msg, preAuth, async () => {
    const authResult = await validateAuthentication(req, msg);
    if (!authResult.valid) return _rejectSessionRecovery(req, res, msg, authResult);
    return _recoverSessionWithSameId(req, res, msg, sessionId, authResult, reanchorProtoValue);
  });
}

async function _rejectNonIssuedRecovery(req, res, msg, sessionId) {
  if (isServerIssuedSessionId(sessionId)) return false;
  const policy = sessionIdPolicy();
  logWarn(`[Session] recovery requested for non-issued id format: ${sessionRef(sessionId)} policy=${policy}`);
  if (policy !== "enforce") return false;
  recordSessionRecovery("not_found");
  recordSession404();
  await sendJSON(res, 404, jsonRpcError(msg?.id ?? null, -32000, "Session not found"), req);
  return true;
}

/**
 * sessionId가 있는 요청의 세션 복구/검증을 처리한다.
 *
 * 반환값:
 *   { done: true }                                         — 응답 완료, 호출자는 즉시 return
 *   { done: false, sessionKeyId, sessionGroupKeyIds,
 *     sessionPermissions, sessionDefaultWorkspace,
 *     sessionMode }                                        — 세션 컨텍스트 채워짐
 *
 * @param {import('http').IncomingMessage}  req
 * @param {import('http').ServerResponse}   res
 * @param {string}  sessionId
 * @param {object}  msg
 * @returns {Promise<object>}
 */
async function _resolveExistingSession(req, res, sessionId, msg, preAuth) {
  const protoHeader        = req.headers["mcp-protocol-version"];
  const fallbackProtoValue = protoHeader || "2025-03-26";
  /**
   * 재앵커링에 쓰는 값은 반드시 지원 목록 통과 후여야 한다.
   * fallbackProtoValue는 아직 검증되지 않은 raw 헤더값이다 — 이 값을 그대로
   * validateStreamableSession/createStreamableSessionWithId에 넘기면, 실제
   * 지원 여부 검사(_validateProtocolVersion, 이 함수보다 나중에 실행됨)가
   * 400으로 거부하기 전에 이미 세션 상태·Redis·Prometheus label(무한 카디널리티
   * 위험)에 미검증 값이 새겨진다. 미지원이면 undefined를 넘겨 재앵커링 자체를
   * 건너뛰고, 요청은 기존 경로(아래 _validateProtocolVersion)에서 그대로 400
   * 거부되게 한다.
   */
  const reanchorProtoValue = SUPPORTED_PROTOCOL_VERSIONS.includes(fallbackProtoValue)
    ? fallbackProtoValue
    : undefined;
  const validation = await validateStreamableSession(sessionId, reanchorProtoValue);

  if (!validation.valid) {
    /** Session not found / expired 시 인증 유효 여부 확인 후 자동 복구 */
    const isRecoverable = validation.reason === "Session not found"
                       || validation.reason === "Session expired";
    if (isRecoverable) {
      return _recoverMissingSession(req, res, msg, sessionId, preAuth, reanchorProtoValue);
    } else {
      /** Session expired 상태 → 404 Not Found */
      recordSession404();
      await sendJSON(res, 404, jsonRpcError(msg?.id ?? null, -32000, "Session not found"), req);
      return { done: true };
    }
  } else {
    /**
     * 요청의 자격 증명이 세션 주체와 같은지 확인한 뒤(session-credential.js) 세션에 저장된 서버 측
     * identity로 처리한다. 세션 복구와 rotate는 별도로 현재 credential을 재검증하고 identity 일치를 확인한다.
     */
    const session               = validation.session;
    if (await refuseSessionCredential(req, res, { sessionId, keyId: session.keyId, isMaster: session.isMaster }, msg.id)) return { done: true };
    let sessionKeyId            = session.keyId ?? null;
    let sessionGroupKeyIds      = session.groupKeyIds ?? null;
    let sessionPermissions      = session.permissions ?? null;
    let sessionDefaultWorkspace = session.defaultWorkspace ?? null;
    const sessionMode           = session.mode ?? null;
    let sessionIsMaster         = session.isMaster === true;
    let sessionGroupGrants      = null;
    let sessionShareScopes      = session.groupShareScopes ?? null;

    /** 키 상태 재확인: 비활성 또는 삭제된 키의 세션은 닫고 404로 응답한다. 권한 변경은 현재 값으로 반영한다. */
    if (sessionKeyId) {
      const keyState = await getCachedKeyState(sessionKeyId);
      if (isKeyStateRevoked(keyState, sessionKeyContext(session, resolveClientIp(req)))) {
        await session.close();
        recordSession404();
        logInfo(`[Session] closed for inactive key: ${sessionId.slice(0, 8)}...`);
        await sendJSON(res, 404, jsonRpcError(msg?.id ?? null, -32000, "Session not found"), req);
        return { done: true };
      }
      /**
       * 권한, 그룹 멤버십과 멤버 권한, 키 기본 workspace를 현재 값으로 바꾼다. 세션은 수명(기본 30일) 동안 만들 때의
       * identity를 쓰므로, 여기서 바꾸지 않으면 그룹에서 뺀 키의 파편을 세션이 끝날 때까지 계속 읽는다.
       */
      const { groupGrants, ...current } = identityFromKeyState(keyState, {
        keyId: sessionKeyId, groupKeyIds: sessionGroupKeyIds, groupShareScopes: session.groupShareScopes
      });
      Object.assign(session, current);
      sessionGroupGrants      = groupGrants;
      sessionShareScopes      = current.groupShareScopes;
      sessionPermissions      = session.permissions;
      sessionGroupKeyIds      = session.groupKeyIds;
      sessionDefaultWorkspace = session.defaultWorkspace;
    }

    /**
     * 이 필드가 도입되기 전에 Redis에 저장된 세션은 master 여부가 없다.
     * keyId=null만으로는 master와 일부 OAuth 세션을 구분할 수 없으므로 추론하지
     * 않고, 현재 요청의 인증정보가 세션 key와 일치할 때만 권한을 재앵커링한다.
     * 인증정보가 없는 기존 세션은 일반 권한으로 유지해 fail-closed한다.
     */
    sessionIsMaster = await reanchorLegacyMaster(req, msg, sessionId, session, sessionIsMaster);

    /** Stale 세션 폴백: groupKeyIds 없고 keyId 있으면 DB에서 재조회 후 Redis 갱신 */
    if (!sessionGroupKeyIds?.length && sessionKeyId) {
      const refetched = await getGroupKeyIds(sessionKeyId);
      if (refetched) {
        sessionGroupKeyIds      = refetched;
        session.groupKeyIds     = refetched;
        await persistStreamableSession(sessionId, session);
        logInfo(`[Session] Refetched group membership for stale session ${sessionRef(sessionId)}`);
      }
    }

    if (!session.authenticated) {
      if (!await requireAuthentication(req, res, msg, null)) {
        return { done: true };
      }
      session.authenticated = true;
    }

    return { done: false, sessionKeyId, sessionGroupKeyIds, sessionGroupGrants, sessionShareScopes, sessionPermissions, sessionDefaultWorkspace, sessionMode, sessionIsMaster };
  }
}

/**
 * master 여부 필드가 없는 옛 세션에 한해, 현재 요청의 인증정보가 세션 key와 일치하면 master 여부를 채워 저장한다.
 *
 * @returns {Promise<boolean>} 이 요청에 쓸 master 여부
 */
async function reanchorLegacyMaster(req, msg, sessionId, session, sessionIsMaster) {
  if (typeof session.isMaster === "boolean") return sessionIsMaster;
  const currentAuth = await validateAuthentication(req, msg);
  if (!currentAuth.valid || (currentAuth.keyId ?? null) !== (session.keyId ?? null)) return sessionIsMaster;
  session.isMaster = currentAuth.isMaster === true;
  await persistStreamableSession(sessionId, session);
  return session.isMaster;
}

/**
 * 인증된 자동 복구 요청의 세션을 같은 sessionId로 다시 만든다.
 *
 * 반환값은 _resolveExistingSession과 같다.
 *
 * @param {import('http').IncomingMessage}  req
 * @param {import('http').ServerResponse}   res
 * @param {object}  msg
 * @param {string}  sessionId
 * @param {object}  authResult         유효한 인증 결과
 * @param {string|undefined} reanchorProtoValue 지원 목록을 통과한 프로토콜 버전
 * @returns {Promise<object>}
 */
async function _recoverSessionWithSameId(req, res, msg, sessionId, authResult, reanchorProtoValue) {
  const incomingKeyId = authResult.keyId ?? null;

  /** keyId 교차 검증: Redis에 기존 세션이 있으면 keyId 일치 확인 */
  if (REDIS_ENABLED) {
    const existingRedis = await getSessionFromRedis(sessionId);
    if (hasSessionIdentityMismatch(existingRedis, authResult)) {
      recordTenantIsolationBlocked("session_recover_identity_mismatch");
      recordSessionRecovery("identity_mismatch");
      await sendJSON(res, 403, jsonRpcError(null, -32000, "Forbidden"), req);
      return { done: true };
    }
  }

  const modeResult = await _authorizeSessionMode(req, res, msg, authResult);
  if (modeResult.done) return { done: true };

  const sessionKeyId            = incomingKeyId;
  const sessionGroupKeyIds      = authResult.groupKeyIds ?? null;
  const sessionPermissions      = authResult.permissions ?? null;
  const sessionDefaultWorkspace = authResult.defaultWorkspace ?? null;
  const sessionMode             = modeResult.mode;
  const sessionIsMaster         = authResult.isMaster === true;

  /**
   * 동일 sessionId로 복구 (클라이언트 데이터 보존).
   * negotiatedVersion을 현재 요청의 헤더 값(없으면 "2025-03-26")으로 즉시
   * 채워 null 공백을 없앤다 (자동복구 경로). reanchorProtoValue는
   * 이미 지원 목록 검사를 통과한 값이거나 undefined(→ 함수 기본값 null)이므로
   * 미지원 값이 새 세션에 새겨질 수 없다.
   */
  await createStreamableSessionWithId(
    sessionId,
    true,
    sessionKeyId,
    sessionGroupKeyIds,
    sessionPermissions,
    sessionDefaultWorkspace,
    sessionMode,
    reanchorProtoValue,
    sessionIsMaster
  );
  recordSessionRecovery("same_id_success");
  logInfo(`[Streamable] Session recovered with same-id: ${sessionRef(sessionId)}`);

  return {
    done: false, sessionKeyId, sessionGroupKeyIds, sessionGroupGrants: authResult.groupGrants,
    sessionShareScopes: rememberShareScopes(sessionId, authResult),
    sessionPermissions, sessionDefaultWorkspace, sessionMode, sessionIsMaster
  };
}

/**
 * sessionId 없는 initialize 요청에서 인증 후 신규 세션을 생성(또는 토큰 기반 재사용)한다.
 *
 * 반환값:
 *   { done: true }                                         — 응답 완료, 호출자는 즉시 return
 *   { done: false, sessionId, sessionKeyId, sessionGroupKeyIds,
 *     sessionPermissions, sessionDefaultWorkspace,
 *     sessionMode }                                        — 세션 ID 및 컨텍스트 채워짐
 *
 * @param {import('http').IncomingMessage}  req
 * @param {import('http').ServerResponse}   res
 * @param {object}  msg
 * @returns {Promise<object>}
 */
async function _createInitializeSession(req, res, msg) {
  const authCheck = await validateAuthentication(req, msg);

  if (!authCheck.valid) {
    if (await _respondAuthStoreUnavailable(req, res, msg, authCheck)) return { done: true };
    res.statusCode = 401;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("WWW-Authenticate", resourceMetadataChallenge(req));
    res.end(JSON.stringify(jsonRpcError(msg.id ?? null, -32000, authCheck.error)));
    return { done: true };
  }

  const sessionKeyId            = authCheck.keyId ?? null;
  const sessionGroupKeyIds      = authCheck.groupKeyIds ?? null;
  const sessionPermissions      = authCheck.permissions ?? null;
  const sessionDefaultWorkspace = authCheck.defaultWorkspace ?? null;
  const sessionIsMaster         = authCheck.isMaster === true;

  const modeResult = await _authorizeSessionMode(req, res, msg, authCheck);
  if (modeResult.done) return { done: true };
  const sessionMode             = modeResult.mode;

  /**
   * 토큰-세션 재사용 (claude.ai 커넥터가 Mcp-Session-Id 헤더를 버리는 문제 대응).
   * 동일 Bearer/MEMENTO_ACCESS_KEY/initialize.accessKey 토큰으로 들어오면
   * 기존 활성 세션을 재사용하여 매 initialize마다 새 세션이 생성되는 것을 차단한다.
   */
  const tokenKey = deriveTokenKey(req, msg, authCheck);
  let sessionId      = null;
  let reusedExisting = false;

  if (tokenKey) {
    const existingSid = await getSessionIdByToken(tokenKey);
    if (existingSid) {
      const validation = await validateStreamableSession(existingSid);
      if (validation.valid) {
        sessionId = existingSid;
        reusedExisting = true;
        validation.session.reused = true;
        /** 같은 토큰의 다른 클라이언트일 수 있으므로 헤더로 정한 값이 아니면 세션 workspace를 비우고 다시 묶지 않는다 */
        if (validation.session.sessionWorkspace?.source !== "header") {
          validation.session.sessionWorkspace = null;
          validation.session.workspaceShared  = true;
        }
        await reanchorReusedSession(validation.session, {
          keyId: sessionKeyId,
          groupKeyIds: sessionGroupKeyIds,
          permissions: sessionPermissions,
          defaultWorkspace: sessionDefaultWorkspace,
          mode: sessionMode,
          isMaster: sessionIsMaster
        }, REDIS_ENABLED ? session => persistStreamableSession(sessionId, session) : null);
        recordSessionRecovery("token_matched");
        logInfo(`[Streamable] Session reused by token: ${sessionRef(sessionId)}`);
      }
    }
  }

  if (!reusedExisting) {
    sessionId = await createStreamableSession(
      true, sessionKeyId, sessionGroupKeyIds, sessionPermissions,
      sessionDefaultWorkspace, sessionMode, sessionIsMaster
    );
    recordSessionRecovery("new_session");
    logInfo(`[Streamable] Authenticated session created: ${sessionRef(sessionId)}`);

    if (tokenKey) {
      await bindTokenToSession(tokenKey, sessionId, Math.ceil(SESSION_TTL_MS / 1000));
    }
  }

  return {
    done: false, sessionId, sessionKeyId, sessionGroupKeyIds, sessionGroupGrants: authCheck.groupGrants,
    sessionShareScopes: rememberShareScopes(sessionId, authCheck),
    sessionPermissions, sessionDefaultWorkspace, sessionMode, sessionIsMaster
  };
}

/**
 * 세션 자동 복구의 인증이 실패한 요청에 응답한다.
 * 저장소 조회 실패가 원인이고 503 설정이면 503, 그 밖은 404 Not Found다.
 *
 * @returns {Promise<{ done: true }>}
 */
async function _rejectSessionRecovery(req, res, msg, authResult) {
  if (await _respondAuthStoreUnavailable(req, res, msg, authResult)) return { done: true };
  /** sessionId 있으나 Redis에 없고 인증 실패 → 404 Not Found */
  recordSessionRecovery("not_found");
  recordSession404();
  await sendJSON(res, 404, jsonRpcError(msg?.id ?? null, -32000, "Session not found"), req);
  return { done: true };
}

/**
 * 인증 저장소 조회 실패로 판정하지 못한 요청에 503을 보낸다.
 * AUTH_STORE_UNAVAILABLE_STATUS가 503이 아니면 아무것도 보내지 않고 false를 돌려준다.
 *
 * @returns {Promise<boolean>} 응답을 보냈으면 true
 */
async function _respondAuthStoreUnavailable(req, res, msg, authResult) {
  if (authStoreUnavailableStatus(authResult, AUTH_STORE_UNAVAILABLE_STATUS) !== 503) return false;
  res.setHeader("Retry-After", String(AUTH_STORE_RETRY_AFTER_SEC));
  await sendJSON(res, 503, jsonRpcError(msg?.id ?? null, -32000, "Authentication temporarily unavailable"), req);
  return true;
}

/** 프로토콜 헤더 누락을 이미 알린 세션 객체. 세션이 닫히면 함께 사라진다. */
const headerMissingNoted = new WeakSet();

/**
 * MCP-Protocol-Version 헤더를 검증한다.
 *
 * 반환값:
 *   { rejected: true }  — 검증 실패, 응답 완료, 호출자는 즉시 return
 *   { rejected: false } — 검증 통과
 *
 * @param {import('http').IncomingMessage}  req
 * @param {import('http').ServerResponse}   res
 * @param {object}  msg
 * @param {string}  sessionId
 * @returns {Promise<{ rejected: boolean }>}
 */
async function _validateProtocolVersion(req, res, msg, sessionId) {
  if (msg.method === "initialize") return { rejected: false };

  const protoHeader     = req.headers["mcp-protocol-version"];
  const effectiveVersion = protoHeader || "2025-03-26";

  if (!SUPPORTED_PROTOCOL_VERSIONS.includes(effectiveVersion)) {
    recordProtocolVersionRejected(protoHeader ? "unsupported" : "missing");
    logWarn(`[Protocol] Unsupported version header: ${String(protoHeader).slice(0, 32)}`);
    await sendJSON(res, 400, jsonRpcError(msg?.id ?? null, -32000, "Unsupported protocol version"), req);
    return { rejected: true };
  }

  if (!protoHeader) {
    /** 헤더를 보내지 않는 클라이언트는 요청마다 빠뜨리므로 세션마다 처음 한 번만 info로 남긴다. */
    const session = streamableSessions.get(sessionId);
    const first   = session ? !headerMissingNoted.has(session) : true;
    if (session) headerMissingNoted.add(session);
    (first ? logInfo : logDebug)(`[Protocol] MCP-Protocol-Version header missing, falling back to 2025-03-26 for session ${sessionId?.slice(0, 8)}...`);
  } else {
    const session = streamableSessions.get(sessionId);
    if (session && session.negotiatedVersion !== protoHeader) {
      /**
       * 자가치유: 세션 negotiatedVersion과 헤더가 달라도 거부하지 않고
       * 헤더 값으로 재앵커링한 뒤 통과시킨다. MCP 스펙상 협상값 재사용은 SHOULD이며
       * 서버가 이를 MUST로 승격해 거부할 근거가 없다. 공식 SDK의
       * validateProtocolVersion도 지원 목록 검사만 하고 협상값 대조는 하지 않는다.
       */
      const fromVersion = session.negotiatedVersion ?? "null";
      session.negotiatedVersion = protoHeader;
      recordProtocolVersionReanchored(fromVersion, protoHeader);
      logInfo(`[Protocol] Reanchored negotiatedVersion ${fromVersion} → ${protoHeader} for session ${sessionId?.slice(0, 8)}...`);
    }
  }

  return { rejected: false };
}

/**
 * 세션이 initialize에서 알린 클라이언트 이름(clientInfo.name). 없으면 null이다.
 *
 * @param {string} sessionId
 * @returns {string|null}
 */
function sessionClientName(sessionId) {
  return streamableSessions.get(sessionId)?.clientName ?? null;
}

/** 디스패치 문맥에 싣는 장비 이름, 세션 workspace와 저장 함수 */
function sessionOriginOf(req, sessionId) {
  const session = streamableSessions.get(sessionId);
  return {
    deviceName: (req ? deviceHeader(req) : null) ?? session?.deviceName ?? null,
    ...sessionWorkspaceContext(session, () => persistStreamableSession(sessionId, session))
  };
}

/**
 * 요청의 X-Memento-Workspace 헤더와, 서버가 보낸 roots/list의 응답으로 세션 workspace를 정한다.
 *
 * @returns {Promise<boolean>} roots/list 응답을 받아 202로 답했으면 true
 */
async function _bindWorkspaceFromRequest(req, res, msg, sessionId, keyId) {
  const session = streamableSessions.get(sessionId);
  if (!session) return false;
  const answered = isRootsResponse(msg);
  const bound    = answered
    ? await acceptRootsResponse(session, keyId, msg)
    : await bindSessionWorkspace(session, keyId, workspaceHeader(req), "header");
  if (bound) await persistStreamableSession(sessionId, session);
  if (!answered) return false;
  res.statusCode = 202;
  res.setHeader("MCP-Session-Id", sessionId);
  res.end();
  return true;
}

/**
 * JSON-RPC 디스패치 후 응답을 전송하고 메트릭을 기록한다.
 *
 * @param {import('http').IncomingMessage}  req
 * @param {import('http').ServerResponse}   res
 * @param {object}      msg
 * @param {string}      sessionId
 * @param {string|null} sessionKeyId
 * @param {string|null} sessionMode
 * @param {bigint}      startTime
 */
async function _dispatchAndRespond(
  req, res, msg, sessionId, sessionKeyId, sessionMode, startTime, authContext = {}
) {
  const trustedSessionId = msg.method === "resources/read"
    ? await peekCurrentSegmentId(sessionId)
    : sessionId;
  const { kind, response } = await dispatchJsonRpc(msg, {
    authenticated   : true,
    keyId           : sessionKeyId,
    groupKeyIds     : authContext.groupKeyIds ?? null,
    groupGrants     : authContext.groupGrants,
    groupShareScopes: authContext.groupShareScopes,
    permissions     : authContext.permissions ?? null,
    isMaster        : authContext.isMaster === true,
    defaultWorkspace: authContext.defaultWorkspace ?? null,
    mode            : sessionMode,
    sessionId: trustedSessionId,
    clientIp        : authContext.clientIp ?? (req ? resolveClientIp(req) : "unknown"),
    userAgent       : req?.headers?.["user-agent"] ?? "unknown",
    clientName      : sessionClientName(sessionId),
    ...sessionOriginOf(req, sessionId)
  });

  /**
   * initialize 응답에서 negotiatedVersion을 세션에 저장하고,
   * REDIS_ENABLED 시 즉시 영속한다. 이전에는 다음 요청의 TTL 갱신 저장까지
   * 지연되어 그 사이 재기동하면 Redis에 stale(null) 값이 남는 공백이 있었다.
   */
  if (msg.method === "initialize" && kind !== "accepted" && response?.result?.protocolVersion) {
    const session = streamableSessions.get(sessionId);
    if (session) {
      session.negotiatedVersion = response.result.protocolVersion;
      session.clientName        = clientNameFromInitialize(msg);
      session.rootsAnnounced    = announcesRoots(msg);
      session.deviceName        = deviceHeader(req);

      await persistStreamableSession(sessionId, session);
    }
  }

  if (kind === "accepted") {
    res.statusCode = 202;
    res.setHeader("MCP-Session-Id", sessionId);
    res.end();
    return;
  }

  res.setHeader("MCP-Session-Id", sessionId);

  /** Rate Limit 헤더 주입 (인증된 API 키 요청에만, master=null 제외) */
  if (sessionKeyId) {
    try {
      const usage = await getRateLimitUsageCached(sessionKeyId);
      if (usage && usage.limit !== null) {
        res.setHeader("X-RateLimit-Limit",     String(usage.limit));
        res.setHeader("X-RateLimit-Remaining", String(usage.remaining));
        res.setHeader("X-RateLimit-Resource",  "fragments");
      }
    } catch (err) {
      noteIgnoredError("mcp.ratelimit_headers", err);
      /** 헤더 주입 실패는 응답 자체를 막지 않는다 */
    }
  }

  await sendJSON(res, 200, response, req);

  const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
  recordHttpRequest(req.method, "/mcp", 200, duration);
}

/**
 * 쿼리스트링으로 받은 세션 ID를 처리한다.
 * warn은 기록 후 통과(false 반환), enforce는 400으로 응답하고 true를 반환한다.
 *
 * @returns {Promise<boolean>} 응답을 보냈으면 true
 */
async function rejectQuerySessionId(req, res) {
  const policy    = sessionIdPolicy();
  const userAgent = String(req.headers["user-agent"] || "unknown").slice(0, 64);
  logWarn(`[Session] session id received in query string: policy=${policy} ua=${userAgent}`);
  if (policy !== "enforce") return false;
  await sendJSON(res, 400, jsonRpcError(null, -32000, "Send the session id in the MCP-Session-Id header"), req);
  return true;
}

/** 호출 수를 하루 합계에 더하고 속도 제한을 확인한다. */
function admitCall(rateLimiter, clientIp, keyId) {
  countCall(keyId);
  if (rateLimiter.allow(clientIp, keyId)) return true;
  countUsage(USAGE.RATE_LIMITED, keyId);
  return false;
}

/**
 * POST /mcp (Streamable HTTP)
 */
export async function handleMcpPost(req, res, startTime, rateLimiter) {
  applyCorsOrigin(req, res);
  res.setHeader("Access-Control-Expose-Headers", "MCP-Session-Id");

  /** Origin 헤더 검증 (MCP_STRICT_ORIGIN=true 시 적용) */
  if (!isOriginAllowed(req)) {
    const originVal = req.headers.origin || "unknown";
    recordOriginRejected("rejected");
    logWarn(`[Origin] rejected origin: ${String(originVal).slice(0, 128)}`);
    await sendJSON(res, 403, jsonRpcError(null, -32000, "Origin not allowed"), req);
    return;
  }

  const clientIp = resolveClientIp(req);

  const received            = readSessionId(req);
  if (received.source === "query" && await rejectQuerySessionId(req, res)) return;
  let sessionId             = received.sessionId;
  let sessionKeyId          = null;
  let sessionGroupKeyIds    = null;
  let sessionGroupGrants    = null;
  let sessionShareScopes    = null;
  let sessionPermissions    = null;
  let sessionDefaultWorkspace = null;
  let sessionMode           = null;
  let sessionIsMaster       = false;
  let msg;

  try {
    msg = await readJsonBody(req);
  } catch (err) {
    if (err.statusCode === 413) {
      await sendJSON(res, 413, jsonRpcError(null, -32000, "Payload too large"), req);
      return;
    }
    await sendJSON(res, 400, jsonRpcError(null, -32700, buildParseErrorMessage(err)), req);
    return;
  }

  /** 빈 body → JSON.parse("null")이 null을 resolve. JSON-RPC 메시지는 객체여야 함. */
  if (!msg || typeof msg !== "object") {
    await sendJSON(res, 400, jsonRpcError(null, -32700, "Invalid Request"), req);
    return;
  }

  if (sessionId) {
    const result = await _resolveExistingSession(req, res, sessionId, msg, { limiter: rateLimiter, clientIp });
    if (result.done) return;
    sessionKeyId            = result.sessionKeyId;
    sessionGroupKeyIds      = result.sessionGroupKeyIds;
    sessionGroupGrants      = result.sessionGroupGrants;
    sessionShareScopes      = result.sessionShareScopes;
    sessionPermissions      = result.sessionPermissions;
    sessionDefaultWorkspace = result.sessionDefaultWorkspace;
    sessionMode             = result.sessionMode;
    sessionIsMaster         = result.sessionIsMaster === true;
  }

  /**
   * initialize(무세션) 요청은 인증·DB 조회 이전에 IP 기반 rate limit으로 선차단한다.
   * 미인증 폭주가 validateAuthentication → api_keys 조회로 직행하는 경로를 봉쇄한다.
   * keyId=null 전달로 IP 버킷을 사용하며, 인메모리 카운터 판정은 fail-closed(거절)로 처리된다.
   */
  /** 세션 없는 initialize만 아래 IP 버킷을 쓰고 공통 속도 제한에서 빠진다. 세션 ID를 보낸 initialize는 공통 제한을 받는다. */
  const preAuthCounted = !sessionId && isInitializeRequest(msg);
  if (preAuthCounted && !rateLimiter.allow(clientIp, null)) {
    recordInitializeIpRateLimited();
    _sendTooManyRequests(res, msg?.id ?? null);
    return;
  }

  if (preAuthCounted) {
    const result = await _withPreAuthSlot(res, msg, { limiter: rateLimiter, clientIp }, () => _createInitializeSession(req, res, msg));
    if (result.done) return;
    sessionId               = result.sessionId;
    sessionKeyId            = result.sessionKeyId;
    sessionGroupKeyIds      = result.sessionGroupKeyIds;
    sessionGroupGrants      = result.sessionGroupGrants;
    sessionShareScopes      = result.sessionShareScopes;
    sessionPermissions      = result.sessionPermissions;
    sessionDefaultWorkspace = result.sessionDefaultWorkspace;
    sessionMode             = result.sessionMode;
    sessionIsMaster         = result.sessionIsMaster === true;
  }

  if (!sessionId) {
    _observeModernProtocolAttempt(req, msg);
    await sendJSON(res, 400, jsonRpcError(
      msg?.id ?? null,
      -32000,
      "Session required. Send an 'initialize' request first to create a session, " +
      "then include the returned MCP-Session-Id header in subsequent requests."
    ), req);
    return;
  }

  /**
   * Rate Limit: keyId 있으면 키 기반, 없으면 IP 기반.
   * initialize 요청은 위 선차단에서 이미 IP 버킷을 1회 소비했으므로 여기서는 제외한다(이중 디핑 방지).
   */
  if (!preAuthCounted && !admitCall(rateLimiter, clientIp, sessionKeyId)) {
    res.writeHead(429, { "Retry-After": String(Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)) });
    res.end(JSON.stringify(jsonRpcError(null, -32000, "Too many requests")));
    return;
  }

  if (await _bindWorkspaceFromRequest(req, res, msg, sessionId, sessionKeyId)) return;

  injectSessionContext(msg, {
    sessionId,
    sessionKeyId,
    sessionGroupKeyIds,
    sessionPermissions,
    sessionDefaultWorkspace,
    sessionMode,
    sessionIsMaster,
    clientIp,
    userAgent: req.headers["user-agent"] || "unknown"
  });

  /** MCP-Protocol-Version 헤더 검증
   *
   *  - initialize 요청: 헤더 검증 생략 (협상 이전 단계)
   *  - 그 외: 헤더 없으면 2025-03-26 fallback (스펙 요구사항)
   *           헤더 있으면 지원 목록 확인 + 세션의 negotiatedVersion과 대조
   */
  const protoCheck = await _validateProtocolVersion(req, res, msg, sessionId);
  if (protoCheck.rejected) return;

  /** 모든 tools/call을 표준 단일 JSON 응답 경로로 처리한다.
   *
   * 커스텀 SSE progress 스트리밍 분기는 v4.6.0에서 제거됐다.
   * batch_remember / memory_consolidate 포함 모든 도구는 _dispatchAndRespond로 통일된다.
   * stream 파라미터는 하위 호환 유지 목적으로만 존재하며 동작에 영향을 주지 않는다.
   */
  await _dispatchAndRespond(
    req, res, msg, sessionId, sessionKeyId, sessionMode, startTime,
    {
      groupKeyIds: sessionGroupKeyIds,
      groupGrants: sessionGroupGrants,
      groupShareScopes: sessionShareScopes,
      permissions: sessionPermissions,
      defaultWorkspace: sessionDefaultWorkspace,
      isMaster: sessionIsMaster,
      clientIp
    }
  );
}

/**
 * GET /mcp (Streamable HTTP SSE)
 */
export async function handleMcpGet(req, res) {
  applyCorsOrigin(req, res);
  res.setHeader("Access-Control-Expose-Headers", "MCP-Session-Id");

  /** Origin 헤더 검증 */
  if (!isOriginAllowed(req)) {
    const originVal = req.headers.origin || "unknown";
    recordOriginRejected("rejected");
    logWarn(`[Origin] rejected origin: ${String(originVal).slice(0, 128)}`);
    res.statusCode = 403;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "Origin not allowed" }));
    return;
  }

  const received = readSessionId(req);
  if (received.source === "query" && await rejectQuerySessionId(req, res)) return;
  const sessionId = received.sessionId;

  if (!sessionId) {
    res.statusCode = 400;
    res.end("Missing session ID");
    return;
  }

  const validation = await validateStreamableSession(sessionId);

  if (!validation.valid) {
    res.statusCode = 400;
    res.end(validation.reason);
    return;
  }

  const session = validation.session;

  if (!session.authenticated) {
    res.statusCode = 401;
    res.end("Unauthorized");
    return;
  }

  if (await refuseSessionCredential(req, res, { sessionId, keyId: session.keyId, isMaster: session.isMaster })) return;

  /** POST와 같은 키 상태 재확인. 폐기·만료·허용 대역 밖 키의 세션은 스트림을 열지 않고 닫는다. */
  if (session.keyId && isKeyStateRevoked(await getCachedKeyState(session.keyId), sessionKeyContext(session, resolveClientIp(req)))) {
    await session.close();
    recordSession404();
    logInfo(`[Session] closed for inactive key on GET: ${sessionId.slice(0, 8)}...`);
    res.statusCode = 404;
    res.end("Session not found");
    return;
  }

  res.statusCode = 200;
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("MCP-Session-Id", sessionId);

  session.setSseResponse(res);
  const rootsRequest = rootsRequestFor(session);
  if (rootsRequest) res.write(`event: message\ndata: ${JSON.stringify(rootsRequest)}\n\n`);

  req.on("close", () => {
    /** SSE 연결 종료 — 세션은 유지, SSE 응답 및 heartbeat만 해제 */
    session.setSseResponse(null);
    logInfo(`[Streamable] SSE closed, session preserved: ${sessionId?.slice(0, 8)}...`);
  });
}

/**
 * DELETE /mcp (Streamable HTTP)
 */
export async function handleMcpDelete(req, res) {
  applyCorsOrigin(req, res);
  res.setHeader("Access-Control-Expose-Headers", "MCP-Session-Id");

  /** Origin 헤더 검증 */
  if (!isOriginAllowed(req)) {
    const originVal = req.headers.origin || "unknown";
    recordOriginRejected("rejected");
    logWarn(`[Origin] rejected origin: ${String(originVal).slice(0, 128)}`);
    res.statusCode = 403;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "Origin not allowed" }));
    return;
  }

  const received = readSessionId(req);
  if (received.source === "query" && await rejectQuerySessionId(req, res)) return;
  const sessionId = received.sessionId;

  if (!sessionId) {
    res.statusCode = 400;
    res.end("Missing session ID");
    return;
  }

  /** 인증 검사를 세션 조회보다 먼저 한다. 세션 조회는 Redis 복원과 만료 연장을 하므로 미인증 요청이
   *  남의 세션을 살려 두거나 세션 존재 여부를 알아내지 못하게 한다. */
  const authResult = await validateAuthentication(req, null);
  if (!authResult.valid) {
    res.statusCode = 401;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "Unauthorized" }));
    return;
  }

  const validation = await validateStreamableSession(sessionId);

  if (!validation.valid) {
    res.statusCode = 400;
    res.end(validation.reason);
    return;
  }

  /** explicit master만 모든 세션 종료 허용. keyId=null OAuth는 master가 아니다. */
  const sessionKeyId   = validation.session.keyId ?? null;
  const requesterKeyId = authResult.keyId ?? null;
  if (authResult.isMaster !== true &&
      (requesterKeyId === null || requesterKeyId !== sessionKeyId)) {
    recordTenantIsolationBlocked("session_delete");
    res.statusCode = 403;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "Forbidden" }));
    return;
  }

  await closeStreamableSession(sessionId);
  logInfo(`[Streamable] Session deleted: ${sessionRef(sessionId)}`);

  res.statusCode = 200;
  res.end();
}

/**
 * Mode 결정 — 헤더 > initialize params.mode > DB default_mode 순서
 *
 * 알 수 없는 preset 이름이 지정되면 null로 폴백 (전체 도구 노출).
 *
 * @param {import('http').IncomingMessage} req
 * @param {object|null} msg
 * @param {string|null} dbDefaultMode
 * @returns {{ mode: string|null, source: "header"|"initialize_params"|"key_default"|"none" }}
 */
function _resolveMode(req, msg, dbDefaultMode) {
  /** 1. X-Memento-Mode 헤더 (최우선) */
  const headerMode = req.headers["x-memento-mode"] ?? null;
  if (headerMode) {
    return { mode: getPreset(headerMode) ? headerMode : null, source: "header" };
  }

  /** 2. initialize params.mode */
  if (msg && msg.method === "initialize" && msg.params?.mode) {
    const paramsMode = msg.params.mode;
    return { mode: getPreset(paramsMode) ? paramsMode : null, source: "initialize_params" };
  }

  /** 3. DB default_mode fallback */
  if (dbDefaultMode) {
    return { mode: getPreset(dbDefaultMode) ? dbDefaultMode : null, source: "key_default" };
  }

  return { mode: null, source: "none" };
}

/**
 * 세션 mode를 정하고 master 전용 preset 요청을 판정한다(MEMENTO_WORKSPACE_READ_AUTHZ).
 * enforce에서 master가 아닌 세션의 master 전용 preset 요청이면 403과 -32001로 응답한다.
 *
 * 반환값:
 *   { done: true }                  응답 완료, 호출자는 즉시 return
 *   { done: false, mode }           세션에 저장할 mode
 *
 * @param {import('http').IncomingMessage}  req
 * @param {import('http').ServerResponse}   res
 * @param {object}  msg
 * @param {object}  authResult  유효한 인증 결과(keyId, isMaster, defaultMode)
 * @returns {Promise<{ done: boolean, mode?: string|null }>}
 */
async function _authorizeSessionMode(req, res, msg, authResult) {
  const { mode, source } = _resolveMode(req, msg, authResult.defaultMode ?? null);
  const verdict          = authorizeModePreset({
    preset  : mode,
    source,
    isMaster: authResult.isMaster === true,
    keyId   : authResult.keyId ?? null
  });
  if (!verdict.rejected) return { done: false, mode };

  await sendJSON(res, 403, jsonRpcError(msg?.id ?? null, verdict.error.code, verdict.error.message), req);
  return { done: true };
}


/**
 * 테스트 전용: tools/call 메시지를 표준 응답 경로로 처리한다.
 * 운영 경로(handleMcpPost)와 동일하게 _dispatchAndRespond로 위임한다.
 */
export async function handleToolCallForTest(
  req, res, msg, sessionId, sessionKeyId, sessionMode, authContext = {}
) {
  const startTime = process.hrtime.bigint();
  await _dispatchAndRespond(
    req, res, msg, sessionId, sessionKeyId, sessionMode, startTime, authContext
  );
}
