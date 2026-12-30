/**
 * 세션 관리
 *
 * 작성자: 최진호
 * 작성일: 2026-01-30
 * 수정일: 2026-04-20 (rotateSession 추가)
 */

import crypto            from "crypto";
import { SESSION_TTL_MS, REDIS_ENABLED, REDIS_SESSION_FAIL_CLOSED, CACHE_SESSION_TTL, SSE_HEARTBEAT_INTERVAL_MS, SSE_MAX_HEARTBEAT_FAILURES, IDLE_REFLECT_HOURS, SUPPORTED_PROTOCOL_VERSIONS } from "./config.js";
import { MEMORY_CONFIG } from "../config/memory.js";
import {
  saveSession as saveSessionToRedis,
  getSession as getSessionFromRedis,
  deleteSession as deleteSessionFromRedis
} from "./redis.js";
import { autoReflect } from "./memory/processors/AutoReflect.js";
import { runInBackground } from "./tools/pool-gate.js";
import { logInfo, logWarn } from "./logger.js";
import { recordSessionIdleReflect, recordProtocolVersionReanchored, recordSessionMemoryFallback } from "./metrics.js";
import { trackBackgroundWork } from "./background-work.js";
import { ignoreError, noteIgnoredError } from "./ignored-errors.js";
import { clearQuestions } from "./memory/signals/OpenQuestions.js";
import { sessionWorkspaceName } from "./session-workspace-name.js";

/** Streamable HTTP 세션 저장소 */
export const streamableSessions = new Map();

/**
 * Redis에서 지우지 못한 채 닫은 세션 id와 막아 둘 시각. Redis가 돌아온 뒤 남은 기록으로 같은 세션이
 * 다시 복원되지 않게 세션 TTL 동안 이 프로세스에서 복원을 막는다.
 */
const closedSessionTombstones = new Map();
const MAX_SESSION_TOMBSTONES  = 10_000;

/** @param {string} sessionId */
function rememberClosedSession(sessionId) {
  closedSessionTombstones.set(sessionId, Date.now() + CACHE_SESSION_TTL * 1000);
  if (closedSessionTombstones.size > MAX_SESSION_TOMBSTONES) {
    closedSessionTombstones.delete(closedSessionTombstones.keys().next().value);
  }
}

/**
 * Redis 기록으로 복원해도 되는 세션 id인가. 닫았는데 Redis에서 지우지 못한 세션은 막는다.
 *
 * @param {string} sessionId
 * @returns {boolean}
 */
function restorableFromRedis(sessionId) {
  const until = closedSessionTombstones.get(sessionId);
  if (until === undefined) return true;
  if (Date.now() < until) return false;
  closedSessionTombstones.delete(sessionId);
  return true;
}

/**
 * 메모리에 없는 세션의 Redis 기록. Redis를 쓰지 않거나 복원을 막은 세션이면 null이다.
 *
 * @param {string} sessionId
 * @returns {Promise<Object|null>}
 */
async function redisSessionRecord(sessionId) {
  if (!REDIS_ENABLED || !restorableFromRedis(sessionId)) return null;
  return (await getSessionFromRedis(sessionId)) ?? null;
}

/** Legacy SSE 세션 저장소 */
export const legacySseSessions  = new Map();

/**
 * Streamable HTTP 세션 생성 (지정 sessionId로)
 *
 * @param {string}      sessionId         사용할 세션 ID
 * @param {boolean}     authenticated
 * @param {string|null} keyId             DB API 키 ID (마스터 키 세션은 null)
 * @param {string[]|null} groupKeyIds
 * @param {string[]|null} permissions
 * @param {string|null} defaultWorkspace
 * @param {string|null} mode
 * @param {string|null} negotiatedVersion 자동복구 경로에서 즉시 재앵커링할 프로토콜 버전
 *                                        일반 신규 세션(initialize 전)은
 *                                        협상 전이므로 null을 유지한다.
 * @param {boolean}     isMaster          인증 계층이 확정한 명시적 master 여부
 */
export async function createStreamableSessionWithId(sessionId, authenticated = false, keyId = null, groupKeyIds = null, permissions = null, defaultWorkspace = null, mode = null, negotiatedVersion = null, isMaster = false) {
  let sseResponse         = null;
  let heartbeat           = null;
  const now                 = Date.now();

  const sessionData       = {
    sessionId,
    authenticated,
    isMaster           : isMaster === true,
    keyId              : keyId ?? null,
    groupKeyIds        : groupKeyIds ?? null,
    permissions        : permissions ?? null,
    defaultWorkspace   : defaultWorkspace ?? null,
    mode               : mode ?? null,
    createdAt          : now,
    expiresAt          : now + SESSION_TTL_MS,
    lastAccessedAt     : now,
    lastReflectedAt    : null,
    negotiatedVersion  : negotiatedVersion ?? null,
    segmentSeq         : 1,
    segmentStartedAt   : now,
    lastToolActivityAt : now
  };

  const session = {
    ...sessionData,
    getSseResponse  : () => sseResponse,
    setSseResponse  : (res) => {
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }

      sseResponse         = res;

      if (res) {
        let hbFailures    = 0;
        let gracePeriod   = false;

        try {
          if (typeof res.flushHeaders === "function") {
            res.flushHeaders();
          }
          res.write(": connected\n\n");
        } catch (err) {
          noteIgnoredError("sessions.stream_open", err);
          // 연결이 이미 끊겼으면 첫 줄을 쓰지 못한다. 세션 정리는 close 이벤트가 맡는다
        }

        heartbeat         = setInterval(() => {
          try {
            const ok      = res.write(": ping\n\n");
            if (ok) {
              hbFailures  = 0;
              gracePeriod = false;
            } else {
              hbFailures++;
            }
          // 실패 횟수를 세어 하트비트 끊김을 판정한다
          } catch {
            hbFailures++;
          }

          if (hbFailures > 0 && hbFailures <= 3) {
            if (!gracePeriod) {
              gracePeriod = true;
            }
          }

          if (hbFailures >= SSE_MAX_HEARTBEAT_FAILURES) {
            clearInterval(heartbeat);
            heartbeat     = null;
            // 종료·정리 단계의 실패라 결과에 영향이 없다
            closeStreamableSession(sessionId).catch(ignoreError("sessions.close"));
          }
        }, SSE_HEARTBEAT_INTERVAL_MS);
        /**
         * interval이 event loop을 혼자 붙잡지 않도록 unref.
         * 실제 SSE 세션에서는 res 소켓이 active handle로 process를 유지하므로
         * heartbeat unref는 프로덕션 동작에 영향 없다. 테스트에서는 res가
         * 즉시 close되면 이 interval이 유일한 ref가 되어 event loop hang을
         * 유발한다.
         */
        heartbeat.unref?.();
      }
    },
    close: async ({ preserveRedis = false } = {}) => {
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat         = null;
      }

      if (sseResponse) {
        try {
          sseResponse.end();
        } catch (err) {
          noteIgnoredError("sessions.stream_end", err);
          // 이미 닫힌 스트림이다
        }
        sseResponse       = null;
      }

      streamableSessions.delete(sessionId);

      if (!REDIS_ENABLED || preserveRedis) return;
      await clearQuestions(sessionId);
      if (await deleteSessionFromRedis(sessionId) !== true) rememberClosedSession(sessionId);
    }
  };

  streamableSessions.set(sessionId, session);

  if (REDIS_ENABLED) {
    const saved = await saveSessionToRedis(sessionId, sessionData, CACHE_SESSION_TTL);
    if (saved !== true && REDIS_SESSION_FAIL_CLOSED) {
      await session.close({ preserveRedis: true });
      const err = new Error("Session persistence failed");
      err.statusCode = 503;
      throw err;
    }
    if (saved !== true) {
      /** 이 세션은 다른 프로세스와 재기동 뒤에 이어지지 않는다. 키 폐기는 요청마다 DB로 다시 확인하므로 반영된다 */
      recordSessionMemoryFallback();
      logWarn("[Session] Redis persistence failed; continuing with in-memory session");
    }
  }

  return sessionId;
}

/**
 * Streamable HTTP 세션 생성
 *
 * @param {boolean} authenticated
 * @param {string|null} keyId  DB API 키 ID (마스터 키 세션은 null)
 */
export async function createStreamableSession(authenticated = false, keyId = null, groupKeyIds = null, permissions = null, defaultWorkspace = null, mode = null, isMaster = false) {
  const sessionId           = crypto.randomUUID();
  return createStreamableSessionWithId(
    sessionId, authenticated, keyId, groupKeyIds, permissions,
    defaultWorkspace, mode, null, isMaster
  );
}

/**
 * 세션 레코드의 세그먼트 상태를 현재 시각 기준으로 갱신한다 (in-place mutation).
 * 유휴(idleMs) 초과 또는 세그먼트 절대 수명(maxAgeMs) 초과 시 segmentSeq를 증가시킨다.
 *
 * @param {Object} session
 * @param {number} now
 * @returns {number} 직전 segmentSeq (회전이 일어났으면), 아니면 null
 */
function advanceSegment(session, now) {
  const { idleMs, maxAgeMs } = MEMORY_CONFIG.sessionSegment;

  if (session.segmentSeq == null)         session.segmentSeq         = 1;
  if (session.segmentStartedAt == null)   session.segmentStartedAt   = session.createdAt ?? now;
  if (session.lastToolActivityAt == null) session.lastToolActivityAt = session.segmentStartedAt;

  const idleExpired = (now - session.lastToolActivityAt) > idleMs;
  const ageExpired   = (now - session.segmentStartedAt)  > maxAgeMs;

  let previousSeq = null;

  if (idleExpired || ageExpired) {
    previousSeq               = session.segmentSeq;
    session.segmentSeq        = session.segmentSeq + 1;
    session.segmentStartedAt  = now;
  }

  session.lastToolActivityAt = now;

  return previousSeq;
}

/**
 * 세션의 현재(회전 반영 후) 파생 세그먼트 ID의 segmentSeq만 읽어 조합한다.
 * 회전 판정 없이 순수 조합만 수행 — close/idle-reflect 등 "지금 이 순간의
 * 세그먼트를 대상으로 삼되 더 회전시키지는 않는" 호출부용.
 *
 * @param {Object} session
 * @param {string} sessionId
 * @returns {string}
 */
function reflectTargetId(session, sessionId) {
  if (!MEMORY_CONFIG.sessionSegment.enabled) return sessionId;
  const seq = session?.segmentSeq ?? 1;
  return `${sessionId}#${seq}`;
}

/**
 * AutoReflect의 저장 범위와 외부 전송 정책 문맥(세션의 키와 workspace). 세션 workspace가 키 기본값보다 먼저다.
 *
 * @param {Object|undefined} session
 * @returns {{ keyId: string|null, workspace: string|null }}
 */
function reflectContextOf(session) {
  return {
    keyId    : session?.keyId ?? session?._keyId ?? null,
    workspace: sessionWorkspaceName(session) ?? session?.defaultWorkspace ?? session?._defaultWorkspace ?? null
  };
}

/**
 * 세션 ID(세그먼트 ID `원본#seq` 포함)로 AutoReflect 문맥을 찾는다. 세션 레코드가 없으면 빈 문맥이다.
 *
 * @param {string} sessionId
 * @returns {Promise<{ keyId?: string|null, workspace?: string|null }>}
 */
export async function reflectContextFor(sessionId) {
  const baseId  = String(sessionId ?? "").split("#")[0];
  const session = legacySseSessions.get(baseId) ?? await resolveSessionRecord(baseId);
  return session ? reflectContextOf(session) : {};
}

/**
 * 세션 레코드를 메모리(streamableSessions) 우선, 없으면 Redis에서 조회한다.
 * 세그먼트 조회 전용 — TTL 갱신 등 부작용 없는 순수 조회.
 *
 * @param {string} sessionId
 * @returns {Promise<Object|undefined>}
 */
async function resolveSessionRecord(sessionId) {
  let session = streamableSessions.get(sessionId);

  if (!session) session = (await redisSessionRecord(sessionId)) ?? undefined;

  return session;
}

/** 요청마다 하는 세션 갱신을 Redis에 다시 쓰기까지의 최소 간격 */
const ROUTINE_PERSIST_MS = 60_000;

/**
 * Streamable 세션 레코드를 Redis에 저장한다. 함수와 복원 표시처럼 직렬화하지 않는 필드는 뺀다.
 * Redis 보존 시간은 세션의 남은 수명(최소 60초)이다. REDIS_ENABLED가 아니면 아무것도 하지 않는다.
 *
 * @param {string} sessionId
 * @param {Object} session
 * @param {number|null} [ttlSec] 남은 수명 대신 쓸 보존 시간(초)
 * @returns {Promise<boolean>} Redis에 저장했으면 true. REDIS_ENABLED가 아니면 false
 */
export async function persistStreamableSession(sessionId, session, ttlSec = null, { routine = false } = {}) {
  if (!REDIS_ENABLED) return false;

  /**
   * 요청마다 하는 갱신(접근 시각, 만료 시각 연장)은 마지막 저장 뒤 ROUTINE_PERSIST_MS가 지났거나 세그먼트가
   * 바뀌었을 때만 저장한다. Redis 쪽 만료가 그만큼 늦게 연장되지만 남은 수명에 견주면 작은 차이다.
   */
  const now = Date.now();
  if (routine && session._persistedSeq === session.segmentSeq
      && now - (session._persistedAt ?? 0) < ROUTINE_PERSIST_MS) {
    return false;
  }

  const persistable = { ...session };
  delete persistable.getSseResponse;
  delete persistable.setSseResponse;
  delete persistable.close;
  delete persistable._restoredFromRedis;
  delete persistable._persistedAt;
  delete persistable._persistedSeq;

  const remainingTtlSec = ttlSec ?? Math.max(
    Math.ceil(((session.expiresAt ?? now + SESSION_TTL_MS) - now) / 1000),
    60
  );
  const saved = await saveSessionToRedis(sessionId, persistable, remainingTtlSec);
  if (saved) {
    session._persistedAt  = now;
    session._persistedSeq = session.segmentSeq;
  }
  return saved;
}

/**
 * 전송계층 세션 ID로부터 현재 파생 논리 세션(세그먼트) ID를 계산한다.
 *
 * 도구 호출 시점마다 호출되어 유휴·수명 기준 회전 여부를 판정하고, 회전이
 * 일어나면 직전 세그먼트에 대해 autoReflect를 fire-and-forget으로 실행한다.
 * sessionSegment.enabled=false이거나 세션을 찾을 수 없으면 원본 ID를 그대로
 * 반환한다(현행 동작 유지).
 *
 * @param {string} sessionId 전송계층(MCP-Session-Id) 세션 ID
 * @returns {Promise<string>} 파생 세그먼트 ID (`${sessionId}#${seq}`) 또는 원본 ID
 */
export async function currentSegmentId(sessionId) {
  if (!sessionId) return sessionId;
  if (!MEMORY_CONFIG.sessionSegment.enabled) return sessionId;

  const session = await resolveSessionRecord(sessionId);

  if (!session) return sessionId;

  const now          = Date.now();
  const previousSeq   = advanceSegment(session, now);

  if (previousSeq != null) {
    // 호출 대상이 실패를 직접 로그로 남긴다
    trackBackgroundWork(runInBackground("autoReflect", () => autoReflect(`${sessionId}#${previousSeq}`, "default", reflectContextOf(session))).catch(ignoreError("sessions.background_reflect")));
  }

  await persistStreamableSession(sessionId, session, null, { routine: true });

  return `${sessionId}#${session.segmentSeq}`;
}

/**
 * 세션의 "현재" 파생 세그먼트 ID를 회전 없이 조회 전용으로 반환한다.
 * 관리자 도구 등 외부에서 특정 전송계층 세션의 최신 세그먼트를 대상으로
 * autoReflect를 재실행하거나 표시할 때 사용한다.
 *
 * @param {string} sessionId 전송계층 세션 ID
 * @returns {Promise<string>} 파생 세그먼트 ID 또는 원본 ID
 */
export async function peekCurrentSegmentId(sessionId) {
  if (!sessionId) return sessionId;
  if (!MEMORY_CONFIG.sessionSegment.enabled) return sessionId;

  const session = await resolveSessionRecord(sessionId);

  return reflectTargetId(session, sessionId);
}

/**
 * Streamable HTTP 세션 검증 (TTL 체크)
 *
 * @param {string} sessionId
 * @param {string} [requestedProtocolVersion] 호출자(POST 핸들러)가 현재 요청의
 *   MCP-Protocol-Version 헤더 값(없으면 "2025-03-26")을 전달하면, Redis에서 복원된
 *   세션의 negotiatedVersion을 즉시 그 값으로 재앵커링한다. 인자를 생략한
 *   호출자(GET/DELETE 등 프로토콜 버전 검증을 하지 않는 경로)는 기존 동작을 그대로 유지한다.
 *   호출자는 반드시 SUPPORTED_PROTOCOL_VERSIONS 통과 후의 값만 넘겨야 한다 —
 *   미지원 값이 세션·Redis·재앵커링 메트릭 label에 새겨지는 것을 막기 위해
 *   아래에서도 동일 검사를 한 번 더 방어적으로 수행한다.
 */
export async function validateStreamableSession(sessionId, requestedProtocolVersion) {
  let session             = streamableSessions.get(sessionId);

  // 메모리에 없으면 Redis에서 조회 시도
  if (!session && REDIS_ENABLED && restorableFromRedis(sessionId)) {
    const redisSession    = await getSessionFromRedis(sessionId);

    if (redisSession) {
      /**
       * Redis 복원 세션: `...redisSession` 스프레드로 저장돼 있던 전체 필드를 복원한다
       * — keyId·authenticated뿐 아니라 negotiatedVersion을 포함한 모든 필드가 대상이다.
       * (구 주석은 "인증 상태만 복원"이라 적었으나 사실이 아니었다)
       * SSE 연결은 TCP 소켓 기반이므로 프로세스 경계를 넘어 복구 불가.
       * POST /mcp (JSON-RPC)는 정상 처리, GET /mcp (SSE 스트림)은 재연결 필요.
       *
       * negotiatedVersion은 재기동 이전 값이 그대로 되살아나 stale할 수 있다
       * (구버전에서는 initialize 직후 즉시 영속되지 않아 null인 경우도 있었다).
       * requestedProtocolVersion이 주어지면 아래에서 현재 요청 기준으로 재앵커링한다.
       */
      const now           = Date.now();
      session             = {
        lastReflectedAt   : null,
        ...redisSession,
        lastAccessedAt    : now,
        expiresAt         : now + SESSION_TTL_MS,
        _restoredFromRedis: true,
        getSseResponse    : () => null,
        setSseResponse    : () => {},
        close             : async ({ preserveRedis = false } = {}) => {
          streamableSessions.delete(sessionId);
          if (REDIS_ENABLED && !preserveRedis) {
            await clearQuestions(sessionId);
            await deleteSessionFromRedis(sessionId);
          }
        }
      };

      if (requestedProtocolVersion !== undefined && SUPPORTED_PROTOCOL_VERSIONS.includes(requestedProtocolVersion)) {
        const fromVersion         = session.negotiatedVersion ?? "null";
        session.negotiatedVersion = requestedProtocolVersion;
        if (fromVersion !== session.negotiatedVersion) {
          recordProtocolVersionReanchored(fromVersion, session.negotiatedVersion);
          logInfo(`[Protocol] Reanchored restored session ${sessionId.slice(0, 8)}... negotiatedVersion ${fromVersion} → ${session.negotiatedVersion}`);
        }
      }

      streamableSessions.set(sessionId, session);

      // Redis 복원 직후 TTL 갱신 (슬라이딩 윈도우 연장)
      // session(재앵커링 반영본) 기준으로 저장 — redisSession을 그대로 쓰면 위에서
      // 재앵커링한 negotiatedVersion이 이 저장에서 유실된다.
      await persistStreamableSession(sessionId, session, Math.ceil(SESSION_TTL_MS / 1000));
    }
  }

  if (!session) {
    return { valid: false, reason: "Session not found" };
  }

  const now                 = Date.now();

  if (now > session.expiresAt) {
    await closeStreamableSession(sessionId);
    return { valid: false, reason: "Session expired" };
  }

  session.lastAccessedAt  = now;
  session.expiresAt       = now + SESSION_TTL_MS;

  // Redis에 갱신된 expiresAt/lastAccessedAt 저장 (TTL 연장 + JSON 값 동기화). 최대 1분 간격으로 쓴다.
  await persistStreamableSession(sessionId, session, null, { routine: true });

  return { valid: true, session };
}

/**
 * Streamable HTTP 세션 종료
 *
 * @param {string} sessionId
 * @param {{ preserveRedis?: boolean }} [opts]
 *   preserveRedis: true 시 Redis 세션을 삭제하지 않음 (graceful shutdown 전용).
 *                  TTL 기반 자연 만료에 의존하여 재시작 후 세션 복원 가능.
 */
export async function closeStreamableSession(sessionId, { preserveRedis = false } = {}) {
  const session             = streamableSessions.get(sessionId);

  if (!session) return;

  /** 세션 종료 전 자동 reflect (비차단: 실패해도 세션은 닫힘) — 현재 세그먼트 대상 */
  try { await autoReflect(reflectTargetId(session, sessionId), "default", reflectContextOf(session)); } catch (err) { noteIgnoredError("sessions.close_reflect", err); /* autoReflect가 실패를 직접 기록한다 */ }

  await session.close({ preserveRedis });
}

/**
 * 한 API 키에 속한 이 프로세스의 세션을 모두 닫는다.
 * 키 비활성화와 삭제 직후 호출한다. 자동 reflect는 하지 않는다(대상 키가 더 이상 유효하지 않다).
 * Redis에만 남은 세션은 다음 사용 시 키 상태 재확인으로 닫힌다.
 *
 * @param {string} keyId
 * @returns {Promise<number>} 닫은 세션 수
 */
export async function closeSessionsByKeyId(keyId) {
  if (!keyId) return 0;
  let closed = 0;
  for (const session of [...streamableSessions.values()]) {
    if (session.keyId !== keyId) continue;
    await session.close();
    closed++;
  }
  for (const [sessionId, session] of [...legacySseSessions.entries()]) {
    if (session._keyId !== keyId) continue;
    clearInterval(session.heartbeat);
    legacySseSessions.delete(sessionId);
    try {
      session.res.end();
    } catch (err) {
      logWarn(`[Session] legacy stream end failed: ${err.message}`);
    }
    closed++;
  }
  return closed;
}

/**
 * Legacy SSE 세션 생성
 */
export function createLegacySseSession(res) {
  const sessionId           = crypto.randomUUID();
  const now                 = Date.now();
  let hbFailures            = 0;
  const heartbeat           = setInterval(() => {
    try {
      const ok              = res.write(": ping\n\n");
      if (ok) {
        hbFailures          = 0;
      } else {
        hbFailures++;
      }
    // 실패 횟수를 세어 하트비트 끊김을 판정한다
    } catch {
      hbFailures++;
    }
    if (hbFailures >= SSE_MAX_HEARTBEAT_FAILURES) {
      closeLegacySseSession(sessionId);
    }
  }, SSE_HEARTBEAT_INTERVAL_MS);
  /** 테스트 cleanup 호환 — res 소켓이 active handle이므로 unref 해도 프로덕션 무영향. */
  heartbeat.unref?.();

  legacySseSessions.set(sessionId, {
    res,
    heartbeat,
    authenticated : false,
    createdAt     : now,
    expiresAt     : now + SESSION_TTL_MS,
    lastAccessedAt: now
  });
  return sessionId;
}

/**
 * Legacy SSE 세션 검증 (TTL 체크)
 */
export function validateLegacySseSession(sessionId) {
  const session             = legacySseSessions.get(sessionId);

  if (!session) {
    return { valid: false, reason: "Session not found" };
  }

  const now                 = Date.now();

  if (now > session.expiresAt) {
    closeLegacySseSession(sessionId);
    return { valid: false, reason: "Session expired" };
  }

  session.lastAccessedAt  = now;
  session.expiresAt       = now + SESSION_TTL_MS;
  return { valid: true, session };
}

/**
 * Legacy SSE 세션 정리
 *
 * @param {string} sessionId
 * @param {{ preserveRedis?: boolean }} [opts]
 *   preserveRedis: 미래 호환용 — Legacy SSE는 현재 Redis 백업이 없으므로 동작 무영향.
 */
export async function closeLegacySseSession(sessionId, { _preserveRedis = false } = {}) {
  const session             = legacySseSessions.get(sessionId);

  if (!session) {
    return;
  }

  /** 세션 종료 전 자동 reflect */
  try { await autoReflect(sessionId, "default", reflectContextOf(session)); } catch (err) { noteIgnoredError("sessions.close_reflect", err); /* autoReflect가 실패를 직접 기록한다 */ }

  clearInterval(session.heartbeat);
  legacySseSessions.delete(sessionId);

  try {
    session.res.end();
  } catch (err) {
    noteIgnoredError("sessions.stream_end", err);
    // 이미 닫힌 스트림이다
  }
}

/**
 * 회전으로 만든 세션에 이전 세션의 workspace와, 여러 클라이언트가 이어 쓰는 세션이라는 표시를 넘긴다.
 *
 * @param {object} existing 이전 세션
 * @param {string} newSessionId
 * @returns {Promise<string|null>} 새 세션이 쓰는 workspace
 */
async function inheritSessionWorkspace(existing, newSessionId) {
  const rotated = streamableSessions.get(newSessionId);
  if (rotated && (existing.sessionWorkspace || existing.workspaceShared || existing.reused)) {
    rotated.sessionWorkspace = existing.sessionWorkspace ?? null;
    rotated.workspaceShared  = existing.workspaceShared === true;
    rotated.reused           = existing.reused === true;
    await persistStreamableSession(newSessionId, rotated);
  }
  return sessionWorkspaceName(existing) ?? existing.defaultWorkspace ?? null;
}

/**
 * 세션 교체 (Session Rotation)
 *
 * 기존 세션을 원자적으로 종료하고 동일한 인증 컨텍스트를 이어받은
 * 신규 세션을 발급한다. 세션 고정 공격(Session Fixation) 방지에 사용된다.
 *
 * 원자성 보장 전략:
 * - 신규 세션을 먼저 생성(createStreamableSessionWithId)하여 등록한다.
 * - 기존 세션 close 시 preserveRedis=false 로 Redis를 즉시 삭제한다.
 * - 신규 세션 생성 후 기존 세션 close 중 예외가 발생해도 신규 세션이 활성
 *   상태이므로 클라이언트는 newSessionId로 계속 작업할 수 있다.
 * - 기존 세션이 존재하지 않거나 만료됐으면 즉시 에러를 반환해 고아 세션 방지.
 *
 * @param {string} oldSessionId
 * @param {{ reason?: string, requesterIdentity?: {keyId: string|null, isMaster: boolean, groupKeyIds?: string[]|null, permissions?: string[]|null}, trustedLocal?: boolean }} [opts]
 * @returns {Promise<{ oldSessionId: string, newSessionId: string, expiresAt: number, keyId: string|null, workspace: string|null }>}
 */
export async function rotateSession(oldSessionId, {
  reason = "explicit_rotate", requesterIdentity = null, trustedLocal = false
} = {}) {
  /** 기존 세션 존재 및 유효성 확인 (validateStreamableSession은 TTL 갱신 부작용이 있으므로 직접 조회) */
  let existing = streamableSessions.get(oldSessionId);

  if (!existing) existing = (await redisSessionRecord(oldSessionId)) ?? undefined;

  if (!existing) {
    const err       = new Error("Session not found");
    err.statusCode  = 404;
    throw err;
  }

  if (trustedLocal !== true) {
    const sameIdentity = requesterIdentity
      && (requesterIdentity.keyId ?? null) === (existing.keyId ?? null)
      && (requesterIdentity.isMaster === true) === (existing.isMaster === true)
      && (requesterIdentity.isMaster === true || requesterIdentity.keyId != null);
    if (!sameIdentity) {
      const err = new Error("Session identity mismatch");
      err.statusCode = 403;
      throw err;
    }
  }

  const now = Date.now();
  if (now > existing.expiresAt) {
    /** 만료된 세션 — 정리 후 에러 반환 */
    // 종료·정리 단계의 실패라 결과에 영향이 없다
    await closeStreamableSession(oldSessionId).catch(ignoreError("sessions.close"));
    const err       = new Error("Session expired");
    err.statusCode  = 401;
    throw err;
  }

  /** 이관할 컨텍스트 스냅샷 (close 전에 캡처) */
  const freshIdentity    = trustedLocal === true ? existing : requesterIdentity;
  const keyId            = freshIdentity.keyId ?? null;
  /** 권한은 현재 credential로 갱신하되 요청별 세션 컨텍스트는 그대로 승계한다. */
  const groupKeyIds      = freshIdentity.groupKeyIds ?? null;
  const permissions      = freshIdentity.permissions ?? null;
  const defaultWorkspace = existing.defaultWorkspace ?? null;
  const mode             = existing.mode             ?? null;
  const authenticated    = existing.authenticated    ?? false;
  const isMaster         = freshIdentity.isMaster === true;

  /** 신규 세션 발급 (동일 컨텍스트 이관) */
  const newSessionId = crypto.randomUUID();
  await createStreamableSessionWithId(
    newSessionId,
    authenticated,
    keyId,
    groupKeyIds,
    permissions,
    defaultWorkspace,
    mode,
    null,
    isMaster
  );

  const workspace = await inheritSessionWorkspace(existing, newSessionId);

  /** Redis 경계에서는 old 삭제 성공 후에만 local old를 닫는다. */
  const oldSession = streamableSessions.get(oldSessionId);
  if (REDIS_ENABLED) {
    const deletedOld = await deleteSessionFromRedis(oldSessionId);
    if (deletedOld !== true) {
      const newSession = streamableSessions.get(newSessionId);
      await newSession?.close({ preserveRedis: true });
      // 종료·정리 단계의 실패라 결과에 영향이 없다
      await deleteSessionFromRedis(newSessionId).catch(ignoreError("sessions.redis_delete", false));
      const err = new Error("Session rotation persistence failed");
      err.statusCode = 503;
      throw err;
    }
    await oldSession?.close({ preserveRedis: true });
  } else {
    await oldSession?.close({ preserveRedis: true });
  }

  const newSession = streamableSessions.get(newSessionId);
  const expiresAt  = newSession ? newSession.expiresAt : now + SESSION_TTL_MS;

  logInfo(`[Session] Rotated: ${oldSessionId.slice(0, 8)}... → ${newSessionId.slice(0, 8)}...`);

  return { oldSessionId, newSessionId, expiresAt, keyId, workspace, mode, reason };
}

/**
 * 세션 수 조회 (health/stats용)
 *
 * @returns {{ streamable: number, legacy: number, total: number }}
 */
export function getSessionCounts() {
  return {
    streamable : streamableSessions.size,
    legacy     : legacySseSessions.size,
    total      : streamableSessions.size + legacySseSessions.size
  };
}

/**
 * 모든 활성 세션의 직렬화 가능한 메타데이터 반환
 * SSE response 객체 등 비직렬화 필드는 제외
 */
export function listAllSessions() {
  const result = [];
  for (const [id, s] of streamableSessions.entries()) {
    result.push({
      sessionId:      id,
      type:           "streamable",
      authenticated:  s.authenticated ?? false,
      keyId:          s.keyId ?? null,
      createdAt:      s.createdAt,
      expiresAt:      s.expiresAt,
      lastAccessedAt: s.lastAccessedAt
    });
  }
  for (const [id, s] of legacySseSessions.entries()) {
    result.push({
      sessionId:      id,
      type:           "legacy",
      authenticated:  s.authenticated ?? false,
      keyId:          null,
      createdAt:      s.createdAt,
      expiresAt:      s.expiresAt,
      lastAccessedAt: s.lastAccessedAt
    });
  }
  return result;
}

/**
 * Legacy SSE 세션 조회
 *
 * @param {string} sessionId
 * @returns {Object|undefined}
 */
export function getLegacySession(sessionId) {
  return legacySseSessions.get(sessionId);
}

/**
 * 모든 세션 ID 배열 반환 (graceful shutdown용)
 *
 * @returns {{ streamableIds: string[], legacyIds: string[] }}
 */
export function getAllSessionIds() {
  return {
    streamableIds : [...streamableSessions.keys()],
    legacyIds     : [...legacySseSessions.keys()]
  };
}

/**
 * 만료된 세션 정리 (주기적 실행)
 *
 * 만료 체크 전, IDLE_REFLECT_HOURS 이상 비활성 상태인 세션에 대해
 * 중간 autoReflect를 실행하여 기억 손실을 방지한다.
 */
export async function cleanupExpiredSessions() {
  const now                   = Date.now();
  const idleThresholdMs       = IDLE_REFLECT_HOURS * 3600 * 1000;
  let streamableExpired     = 0;
  let legacyExpired         = 0;

  for (const [sessionId, session] of streamableSessions.entries()) {
    if (now > session.expiresAt) {
      const ageMin  = Math.round((now - session.createdAt) / 60000);
      const idleMin = Math.round((now - (session.lastAccessedAt || session.createdAt)) / 60000);
      logInfo(`[Session] Expired: ${sessionId.slice(0, 8)}... age=${ageMin}min idle=${idleMin}min`);
      await closeStreamableSession(sessionId);
      streamableExpired++;
    } else {
      const lastAccess    = session.lastAccessedAt || session.createdAt;
      const lastReflected = session.lastReflectedAt;
      const isIdleEnough  = (now - lastAccess) > idleThresholdMs;
      const needsReflect  = !lastReflected || (now - lastReflected) > idleThresholdMs;

      if (isIdleEnough && needsReflect) {
        try {
          await autoReflect(reflectTargetId(session, sessionId), "default", reflectContextOf(session));
          session.lastReflectedAt = now;
          recordSessionIdleReflect();
          const idleH = (now - lastAccess) / 3600000;
          logInfo(`[Session] Idle reflect executed: ${sessionId.slice(0, 8)}... idle=${idleH.toFixed(1)}h`);
        } catch (err) {
          /** 세션 하나의 실패가 나머지 세션 정리를 막지 않는다 */
          logWarn(`[Session] Idle reflect failed: ${sessionId.slice(0, 8)}... ${err?.message ?? err}`);
        }
      }
    }
  }

  for (const [sessionId, session] of legacySseSessions.entries()) {
    if (now > session.expiresAt) {
      const ageMin  = Math.round((now - session.createdAt) / 60000);
      const idleMin = Math.round((now - (session.lastAccessedAt || session.createdAt)) / 60000);
      logInfo(`[Session] Expired: ${sessionId.slice(0, 8)}... age=${ageMin}min idle=${idleMin}min`);
      await closeLegacySseSession(sessionId);
      legacyExpired++;
    }
  }

  if (streamableExpired > 0 || legacyExpired > 0) {
    logInfo(`[Session Cleanup] Expired sessions removed - Streamable: ${streamableExpired}, Legacy: ${legacyExpired}`);
  }
}
