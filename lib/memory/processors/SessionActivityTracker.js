/**
 * SessionActivityTracker - 세션별 도구 호출 및 파편 활동 추적
 *
 * 작성자: 최진호
 * 작성일: 2026-02-28
 *
 * Redis Hash(frag:activity:{sessionId})에 세션 내 활동을 기록한다.
 * AutoReflect가 세션 종료 시 이 데이터를 기반으로 요약을 생성.
 *
 * 회고하지 않은 세션은 소유 키별 정렬 집합(frag:unreflected:{키 id|master})에도 넣는다. 점수는 활동 기록이 사라지는
 * 시각이다. 그래서 한 키의 미반영 세션을 셀 때 다른 키의 기록을 훑지 않는다.
 */

import { redisClient } from "../../redis.js";
import { logWarn }    from "../../logger.js";
import { noteIgnoredError } from "../../ignored-errors.js";

const KEY_PREFIX        = "frag:activity:";
const UNREFLECTED_PREFIX = "frag:unreflected:";

const ownerSet = (keyId) => `${UNREFLECTED_PREFIX}${keyId ?? "master"}`;

/**
 * 세션 소유 키(master는 null)와 기본 workspace를 기록에 남긴다. data에 없는 필드는 건드리지 않는다.
 *
 * @param {Object} log
 * @param {{ keyId?: string|null, workspace?: string|null }} data
 */
function recordOwner(log, data) {
  for (const field of ["keyId", "workspace"]) {
    if (Object.hasOwn(data, field)) log[field] = data[field] ?? null;
  }
}
const TTL        = 86400;

/**
 * 요청에서 명시한 workspace를 모은다. 자동 reflect가 저장 범위를 정할 때 쓴다(소유 키의 기본 workspace와 다르다).
 * 최근 20개만 둔다.
 *
 * @param {Object}      log
 * @param {string|null} workspace
 */
function recordRequestWorkspace(log, workspace) {
  if (!workspace) return;
  if (!log.workspaces) log.workspaces = [];
  if (!log.workspaces.includes(workspace)) log.workspaces.push(workspace);
  if (log.workspaces.length > 20) log.workspaces = log.workspaces.slice(-20);
}

/**
 * 소유 키의 미반영 목록을 활동 기록에 맞춘다. 소유 키를 모르는 기록은 목록에 넣지 않는다.
 *
 * @param {string} sessionId
 * @param {{ keyId?: string|null, reflected?: boolean }} log
 */
async function indexUnreflected(sessionId, log) {
  if (!Object.hasOwn(log, "keyId")) return;
  const key = ownerSet(log.keyId);
  if (log.reflected) {
    await redisClient.zrem(key, sessionId);
    return;
  }
  await redisClient.zadd(key, Date.now() + TTL * 1000, sessionId);
  await redisClient.expire(key, TTL);
}

export class SessionActivityTracker {
  /**
   * 세션 활동 기록
   *
   * @param {string} sessionId
   * @param {Object} data - { tool, keywords?, fragmentId?, action?, keyId?, workspace?, requestWorkspace? }
   *        keyId, workspace: 세션의 소유 키(master는 null)와 기본 workspace. 주면 기록에 남긴다(AutoReflect의 외부 전송 문맥)
   */
  static async record(sessionId, data) {
    if (!sessionId || !redisClient || redisClient.status !== "ready") return;

    const key = `${KEY_PREFIX}${sessionId}`;

    try {
      const now  = new Date().toISOString();
      const log  = await this._getLog(key);

      log.lastActivity = now;
      if (!log.startedAt) log.startedAt = now;

      recordOwner(log, data);

      recordRequestWorkspace(log, data.requestWorkspace);

      /** 도구 호출 카운트 */
      if (data.tool) {
        if (!log.toolCalls) log.toolCalls = {};
        log.toolCalls[data.tool] = (log.toolCalls[data.tool] || 0) + 1;
      }

      /** 키워드 수집 */
      if (data.keywords && Array.isArray(data.keywords)) {
        if (!log.keywords) log.keywords = [];
        for (const kw of data.keywords) {
          if (!log.keywords.includes(kw)) log.keywords.push(kw);
        }
        if (log.keywords.length > 50) log.keywords = log.keywords.slice(-50);
      }

      /** searchPath 추적 */
      if (data.searchPath) {
        if (!log.searchPaths) log.searchPaths = [];
        log.searchPaths.push(data.searchPath);
        if (log.searchPaths.length > 50) log.searchPaths = log.searchPaths.slice(-50);
      }

      /** 파편 ID 수집 */
      if (data.fragmentId) {
        if (!log.fragments) log.fragments = [];
        if (!log.fragments.includes(data.fragmentId)) {
          log.fragments.push(data.fragmentId);
        }
        if (log.fragments.length > 100) log.fragments = log.fragments.slice(-100);
      }

      /** reflected 상태 관리 */
      if (data.action === "reflected") {
        log.reflected = true;
      }

      await redisClient.setex(key, TTL, JSON.stringify(log));
      await indexUnreflected(sessionId, log).catch((err) => noteIgnoredError("session_activity.unreflected_index", err));
    } catch (err) {
      logWarn(`[SessionActivityTracker] record failed: ${err.message}`);
    }
  }

  /**
   * 세션 활동 로그 전체 조회
   *
   * @param {string} sessionId
   * @returns {Promise<Object|null>}
   */
  static async getActivity(sessionId) {
    if (!sessionId || !redisClient || redisClient.status !== "ready") return null;

    try {
      return await this._getLog(`${KEY_PREFIX}${sessionId}`);
    // Redis 장애 시 활동 기록이 없는 것으로 본다
    } catch {
      return null;
    }
  }

  /**
   * 세션을 reflected 상태로 표시
   *
   * @param {string} sessionId
   */
  static async markReflected(sessionId) {
    await this.record(sessionId, { action: "reflected" });
  }

  /**
   * 한 소유 키의 미반영 세션 수
   *
   * @param {string|null} keyId master는 null
   * @returns {Promise<number>}
   */
  static async countUnreflected(keyId) {
    if (!redisClient || redisClient.status !== "ready") return 0;
    return redisClient.zcount(ownerSet(keyId), Date.now(), "+inf");
  }

  /**
   * 모든 키의 미반영(unreflected) 세션 목록 조회. 관리자 화면이 쓴다.
   * Redis SCAN으로 frag:activity:* 키를 순회하여 reflected=false인 세션 반환.
   *
   * @param {number} [limit=10]
   * @returns {Promise<string[]>} sessionId 목록
   */
  static async getUnreflectedSessions(limit = 10) {
    if (!redisClient || redisClient.status !== "ready") return [];

    const result    = [];
    let   cursor    = "0";
    let   scanRound = 0;
    const MAX_SCANS = 20; // 최대 20회(COUNT 50 × 20 = 1000키) 순회 후 중단

    try {
      do {
        const [nextCursor, keys] = await redisClient.scan(
          cursor, "MATCH", `${KEY_PREFIX}*`, "COUNT", 50
        );
        cursor = nextCursor;
        scanRound++;

        for (const key of keys) {
          if (result.length >= limit) break;

          const raw = await redisClient.get(key);
          if (!raw) continue;

          const log = JSON.parse(raw);
          if (!log.reflected) {
            const sid = key.replace(KEY_PREFIX, "");
            result.push(sid);
          }
        }
      } while (cursor !== "0" && result.length < limit && scanRound < MAX_SCANS);
    } catch (err) {
      logWarn(`[SessionActivityTracker] getUnreflectedSessions failed: ${err.message}`);
    }

    return result;
  }

  /**
   * 세션 활동 삭제
   *
   * @param {string} sessionId
   */
  static async delete(sessionId) {
    if (!redisClient || redisClient.status !== "ready") return;
    try {
      const log = await this._getLog(`${KEY_PREFIX}${sessionId}`);
      await redisClient.del(`${KEY_PREFIX}${sessionId}`);
      if (Object.hasOwn(log, "keyId")) await redisClient.zrem(ownerSet(log.keyId), sessionId);
    } catch (err) { noteIgnoredError("session_activity.redis_delete", err); /* 남은 키는 TTL로 사라진다 */ }
  }

  /** 내부: Redis에서 로그 객체 파싱 */
  static async _getLog(key) {
    const raw = await redisClient.get(key);
    if (raw) {
      try { return JSON.parse(raw); } catch (err) { noteIgnoredError("session_activity.parse", err); /* 깨진 기록은 활동 없음으로 본다 */ }
    }
    return {};
  }
}
