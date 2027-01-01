/**
 * Admin 세션 관리 핸들러
 *
 * 작성자: 최진호
 * 작성일: 2026-03-27
 */

import {
  getSessionCounts,
  closeStreamableSession,
  closeLegacySseSession,
  cleanupExpiredSessions,
  streamableSessions,
  legacySseSessions,
  peekCurrentSegmentId,
  reflectContextFor
} from "../sessions.js";
import { getPrimaryPool }           from "../tools/db.js";
import { runInBackground }          from "../tools/pool-gate.js";
import { SessionActivityTracker }   from "../memory/processors/SessionActivityTracker.js";
import { autoReflect }              from "../memory/processors/AutoReflect.js";
import { logError }                 from "../logger.js";
import { safeErrorMessage, ADMIN_BASE } from "./admin-auth.js";
import { SCHEMA } from "../memory/schema.js";
import { adminScopeOf, requireFullScope } from "./AdminAuthz.js";
import { scopePredicate } from "./ScopeFilter.js";
import { sessionHandle } from "../logging/session-handle.js";
import { effectiveWorkspace } from "../session-workspace-name.js";

const SESSION_PREFIX = `${ADMIN_BASE}/sessions`;

/** LIKE 패턴 내 와일드카드 문자(%, _, \) 이스케이프 */
function escapeLike(str) {
  return str.replace(/[%_\\]/g, "\\$&");
}

/**
 * 참조값에 맞는 열린 세션을 찾는다. 응답과 요청에는 세션 ID 대신 참조값만 쓴다.
 *
 * @param {string} handle
 * @returns {{ sessionId: string, session: object, type: "streamable"|"legacy" }|null}
 */
function findSession(handle) {
  for (const [type, sessions] of [["streamable", streamableSessions], ["legacy", legacySseSessions]]) {
    for (const [sessionId, session] of sessions) {
      if (sessionHandle(sessionId) === handle) return { sessionId, session, type };
    }
  }
  return null;
}

/**
 * 목록과 상세 응답에 함께 나오는 세션 정보.
 *
 * @param {{ handle: string, type: string, session: object, workspace: string|null, activity: object|null }} entry
 * @returns {object}
 */
function sessionFields({ handle, type, session, workspace, activity }) {
  return {
    sessionId     : handle,
    type,
    authenticated : session.authenticated ?? false,
    keyId         : session.keyId ?? null,
    workspace,
    createdAt     : session.createdAt ?? null,
    expiresAt     : session.expiresAt ?? null,
    lastAccessedAt: session.lastAccessedAt ?? null,
    activity      : activity ?? null
  };
}

/** @returns {true} */
function replyNotFound(res) {
  res.statusCode = 404;
  res.end(JSON.stringify({ error: "Session not found" }));
  return true;
}

/**
 * /sessions/* 핸들러. 세션 라우트는 모두 전역 범위이며 질의 범위가 전체일 때만 처리한다.
 * @returns {boolean} 처리 여부
 */
export async function handleSessions(req, res, url) {
  if (!url.pathname.startsWith(SESSION_PREFIX)) return false;
  if (!requireFullScope(req, res)) return true;
  return routeSessions(req, res, url);
}

/**
 * /sessions/* 라우트 분기
 * @returns {boolean} 처리 여부
 */
async function routeSessions(req, res, url) {
  /** POST /sessions/cleanup (cleanup을 UUID 매칭보다 먼저 검사) */
  if (req.method === "POST" && url.pathname === `${SESSION_PREFIX}/cleanup`) {
    try {
      await runInBackground("adminSessionCleanup", cleanupExpiredSessions);
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, message: "Cleanup completed" }));
    } catch (err) {
      logError("[Admin] /sessions/cleanup error:", err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: safeErrorMessage(err) }));
    }
    return true;
  }

  /** POST /sessions/reflect-all (미반영 세션 일괄 reflect) */
  if (req.method === "POST" && url.pathname === `${SESSION_PREFIX}/reflect-all`) {
    try {
      const allUnreflected = await SessionActivityTracker.getUnreflectedSessions(100);
      const activeIds      = new Set([...streamableSessions.keys(), ...legacySseSessions.keys()]);
      /** allUnreflected 항목은 세그먼트 ID(`원본#seq`)이므로 원본 ID로 환원해 활성 세션과 대조한다 */
      const unreflected    = allUnreflected.filter(sid => !activeIds.has(sid.split("#")[0]));
      let reflected = 0;
      let failed    = 0;
      for (const sid of unreflected) {
        try {
          await autoReflect(sid, "default", await reflectContextFor(sid));
          await SessionActivityTracker.markReflected(sid);
          reflected++;
        // 실패 건수를 세어 응답으로 돌려준다
        } catch {
          failed++;
        }
      }
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, reflected, failed, total: unreflected.length }));
    } catch (err) {
      logError("[Admin] /sessions/reflect-all error:", err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: safeErrorMessage(err) }));
    }
    return true;
  }

  /** POST /sessions/:id/reflect */
  const reflectMatch = url.pathname.match(
    /^\/v1\/internal\/model\/nothing\/sessions\/([0-9a-f]{16})\/reflect$/
  );
  if (req.method === "POST" && reflectMatch) {
    try {
      const found = findSession(reflectMatch[1]);
      if (!found) return replyNotFound(res);
      const { sessionId } = found;
      const targetId  = await peekCurrentSegmentId(sessionId);
      await autoReflect(targetId, "default", await reflectContextFor(sessionId));
      await SessionActivityTracker.markReflected(targetId);
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      logError("[Admin] /sessions/:id/reflect error:", err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: safeErrorMessage(err) }));
    }
    return true;
  }

  /** GET /sessions/:id (세션 상세) */
  const sessionDetailMatch = url.pathname.match(
    /^\/v1\/internal\/model\/nothing\/sessions\/([0-9a-f]{16})$/
  );
  if (req.method === "GET" && sessionDetailMatch) {
    try {
      const found = findSession(sessionDetailMatch[1]);
      if (!found) return replyNotFound(res);
      const { sessionId, session, type } = found;

      const pool         = getPrimaryPool();
      const sessionFamily = `${escapeLike(sessionId)}#%`;

      const [activity, searchEventsR, toolFeedbackR] = await Promise.all([
        SessionActivityTracker.getActivity(await peekCurrentSegmentId(sessionId)),
        pool.query(
          `SELECT id, query_type, result_count, latency_ms, created_at
             FROM ${SCHEMA}.search_events
            WHERE (session_id = $1 OR session_id LIKE $2) AND ${scopePredicate([], null, adminScopeOf(req))}
            ORDER BY created_at DESC LIMIT 20`,
          [sessionId, sessionFamily]
        ),
        pool.query(
          `SELECT tool_name, relevant, sufficient, suggestion, created_at
             FROM ${SCHEMA}.tool_feedback
            WHERE (session_id = $1 OR session_id LIKE $2) AND ${scopePredicate([], null, adminScopeOf(req))}
            ORDER BY created_at DESC LIMIT 20`,
          [sessionId, sessionFamily]
        )
      ]);

      res.statusCode = 200;
      res.end(JSON.stringify({
        ...sessionFields({ handle: sessionDetailMatch[1], type, session, workspace: effectiveWorkspace(session), activity }),
        mode:           session.mode ?? null,
        searchEvents:   searchEventsR.rows,
        toolFeedback:   toolFeedbackR.rows
      }));
    } catch (err) {
      logError("[Admin] /sessions/:id error:", err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: safeErrorMessage(err) }));
    }
    return true;
  }

  /** DELETE /sessions/:id (세션 종료) */
  const sessionDeleteMatch = url.pathname.match(
    /^\/v1\/internal\/model\/nothing\/sessions\/([0-9a-f]{16})$/
  );
  if (req.method === "DELETE" && sessionDeleteMatch) {
    try {
      const found = findSession(sessionDeleteMatch[1]);
      if (!found) return replyNotFound(res);
      const { sessionId, type } = found;
      const targetId  = await peekCurrentSegmentId(sessionId);

      if (type === "streamable") await closeStreamableSession(sessionId);
      else await closeLegacySseSession(sessionId);

      await SessionActivityTracker.delete(targetId);
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      logError("[Admin] DELETE /sessions/:id error:", err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: safeErrorMessage(err) }));
    }
    return true;
  }

  /** GET /sessions (세션 목록) */
  if (req.method === "GET" && url.pathname === SESSION_PREFIX) {
    try {
      const open = [
        ...[...streamableSessions].map(([id, session]) => ({ id, session, type: "streamable" })),
        ...[...legacySseSessions].map(([id, session]) => ({ id, session, type: "legacy" }))
      ];

      /** 각 세션의 활동 로그를 현재 세그먼트 ID 기준으로 병렬 조회하여 enrichment */
      const activities = await Promise.all(
        open.map(async ({ id }) => SessionActivityTracker.getActivity(await peekCurrentSegmentId(id)))
      );
      const sessions = open.map(({ id, session, type }, i) =>
        sessionFields({ handle: sessionHandle(id), type, session, workspace: effectiveWorkspace(session), activity: activities[i] }));

      /** unreflected 항목은 세그먼트 ID(`원본#seq`)이므로 원본 ID로 환원해 활성 세션과 대조한다 */
      const unreflected  = await SessionActivityTracker.getUnreflectedSessions(1000);
      const activeIds    = new Set(open.map(({ id }) => id));
      const orphanUnreflected = unreflected.filter(sid => !activeIds.has(sid.split("#")[0]));
      const counts       = getSessionCounts();

      res.statusCode = 200;
      res.end(JSON.stringify({
        sessions,
        counts: {
          streamable:   counts.streamable,
          legacy:       counts.legacy,
          total:        counts.total,
          unreflected:  orphanUnreflected.length
        }
      }));
    } catch (err) {
      logError("[Admin] GET /sessions error:", err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: safeErrorMessage(err) }));
    }
    return true;
  }

  return false;
}
