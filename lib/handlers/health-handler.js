/**
 * GET /health, /health/live, /health/ready + GET /metrics 핸들러
 *
 * 작성자: 최진호
 * 작성일: 2026-04-04
 */

import { ACCESS_KEY, REDIS_ENABLED, HEALTH_READY_DB_TIMEOUT_MS, workerId } from "../config.js";
import { register as metricsRegister, recordHttpRequest } from "../metrics.js";
import { sendJSON } from "../compression.js";
import { getSessionCounts } from "../sessions.js";
import { validateMasterKey, validateMetricsToken } from "../auth.js";
import { logError, logWarn } from "../logger.js";
import { proxyHealthFlags } from "../http/helpers.js";
import { getPrimaryPool, getPoolStats } from "../tools/db.js";
import { redisClient } from "../redis.js";
import { getMemoryEvaluator } from "../memory/signals/MemoryEvaluator.js";
import { workerRefs } from "./_common.js";
import { noteIgnoredError } from "../ignored-errors.js";

/**
 * 비동기 확인을 상한 시간 안에 판정한다. 확인이 늦게 끝나거나 실패해도 예외를 던지지 않는다.
 *
 * @param {() => Promise<unknown>} probe
 * @param {number} timeoutMs
 * @returns {Promise<{ ok: boolean, reason: "ok"|"timeout"|"error", latencyMs: number, code: string|null }>}
 */
export async function probeWithDeadline(probe, timeoutMs) {
  const t0 = Date.now();
  let timer;
  const deadline = new Promise(resolve => { timer = setTimeout(() => resolve("timeout"), timeoutMs); });
  try {
    const outcome = await Promise.race([Promise.resolve().then(probe).then(() => "ok"), deadline]);
    return { ok: outcome === "ok", reason: outcome, latencyMs: Date.now() - t0, code: null };
  } catch (err) {
    return { ok: false, reason: "error", latencyMs: Date.now() - t0, code: err?.code ?? null };
  } finally {
    clearTimeout(timer);
  }
}

/** 기본 준비 확인: 주 풀에서 SELECT 1 */
async function probePrimaryDb() {
  await getPrimaryPool().query("SELECT 1");
}

/**
 * GET /health/live
 * 이벤트 루프가 요청을 처리하는지만 본다. DB, Redis를 보지 않는다.
 */
export async function handleLive(req, res, startTime) {
  await sendJSON(res, 200, { status: "alive", uptime: Math.round(process.uptime()) }, req);
  const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
  recordHttpRequest(req.method, "/health/live", 200, duration);
}

/**
 * GET /health/ready
 * 주 DB가 HEALTH_READY_DB_TIMEOUT_MS 안에 응답하면 200, 아니면 503이다.
 *
 * @param {object} [options]
 * @param {() => Promise<unknown>} [options.probe]
 * @param {number} [options.timeoutMs]
 */
export async function handleReady(req, res, startTime, { probe = probePrimaryDb, timeoutMs = HEALTH_READY_DB_TIMEOUT_MS } = {}) {
  const result     = await probeWithDeadline(probe, timeoutMs);
  const statusCode = result.ok ? 200 : 503;
  const body       = result.ok
    ? { status: "ready" }
    : { status: "not_ready", reason: result.reason === "timeout" ? "db_timeout" : "db_error" };
  if (!result.ok) {
    logWarn(`[Health] readiness check failed: reason=${body.reason} code=${result.code} latencyMs=${result.latencyMs}`);
  }
  await sendJSON(res, statusCode, body, req);
  const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
  recordHttpRequest(req.method, "/health/ready", statusCode, duration);
}

/**
 * GET /health
 * 비인증 요청 시 상태만 반환, 인증 시 상세 정보 포함
 *
 * 응답 구조 (인증 시):
 * - status: "healthy" | "degraded" | "unhealthy"
 * - services.database: DB 연결 + 응답 시간
 * - services.redis: Redis PING 또는 disabled
 * - services.pgvector: pg_extension 조회
 * - workers: embedding, evaluator, consolidator 상태
 */
export async function handleHealth(req, res, startTime) {
  const isAuthenticated = !ACCESS_KEY || validateMasterKey(req);

  /** DB 상태 확인 + 응답 시간 측정 */
  let dbHealthy    = true;
  let dbLatencyMs  = 0;
  let poolStats    = null;
  try {
    const pool  = getPrimaryPool();
    const t0    = Date.now();
    await pool.query("SELECT 1");
    dbLatencyMs = Date.now() - t0;
    if (isAuthenticated) poolStats = getPoolStats();
  // 실패를 dbHealthy=false로 헬스 응답에 반영한다
  } catch {
    dbHealthy = false;
  }

  /** Redis 상태 확인 + 응답 시간 측정 */
  let redisStatus    = "disabled";
  let redisLatencyMs = null;
  let redisError     = null;
  if (REDIS_ENABLED) {
    try {
      if (redisClient && redisClient.status !== "stub") {
        const t0 = Date.now();
        await redisClient.ping();
        redisLatencyMs = Date.now() - t0;
        redisStatus    = "up";
      } else {
        redisStatus = "down";
        redisError  = "Not connected";
      }
    } catch (err) {
      redisStatus = "down";
      redisError  = err.message;
    }
  }

  /** pgvector 확인 */
  let pgvectorStatus  = "unknown";
  let pgvectorVersion = null;
  if (dbHealthy) {
    try {
      const pool   = getPrimaryPool();
      const result = await pool.query("SELECT extversion FROM pg_extension WHERE extname = 'vector'");
      if (result.rows.length > 0) {
        pgvectorStatus  = "up";
        pgvectorVersion = result.rows[0].extversion;
      } else {
        pgvectorStatus = "not_installed";
      }
    // 실패를 unknown 상태로 헬스 응답에 반영한다
    } catch {
      pgvectorStatus = "unknown";
    }
  }

  /** 전체 상태 판정 */
  let status;
  if (!dbHealthy)              status = "unhealthy";
  else if (redisStatus === "down") status = "degraded";
  else                         status = "healthy";

  const statusCode = status === "unhealthy" ? 503 : 200;

  /** 비인증 — 최소 응답 */
  if (!isAuthenticated) {
    await sendJSON(res, statusCode, { status, timestamp: new Date().toISOString() }, req);
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordHttpRequest(req.method, "/health", statusCode, duration);
    return;
  }

  /** 워커 상태 수집 */
  let embeddingRunning  = "unknown";
  let evaluatorRunning  = "unknown";

  try {
    const ew = workerRefs.embeddingWorkerRef?.current;
    if (ew) embeddingRunning = !!ew.running;
  } catch (err) { noteIgnoredError("health.embedding_worker_state", err); /* 접근 불가 시 unknown 유지 */ }

  try {
    const ev = getMemoryEvaluator();
    if (ev) evaluatorRunning = !!ev.running;
  } catch (err) { noteIgnoredError("health.evaluator_state", err); /* 접근 불가 시 unknown 유지 */ }

  /** 인증된 요청 — 상세 정보 포함 */
  const health = {
    status,
    timestamp: new Date().toISOString(),
    uptime:    process.uptime(),
    pid:       process.pid,
    workerId:  workerId(),
    memory:    process.memoryUsage(),
    services:  {
      database: dbHealthy
        ? { status: "up", latency_ms: dbLatencyMs, pool: poolStats }
        : { status: "down", error: "Connection failed" },
      redis: redisStatus === "disabled"
        ? { status: "disabled" }
        : redisStatus === "up"
          ? { status: "up", latency_ms: redisLatencyMs }
          : { status: "down", error: redisError },
      pgvector: pgvectorVersion
        ? { status: pgvectorStatus, version: pgvectorVersion }
        : { status: pgvectorStatus }
    },
    workers: {
      embedding:    { running: embeddingRunning },
      evaluator:    { running: evaluatorRunning },
      consolidator: { last_run: workerRefs.lastConsolidateRun || null }
    },
    /** 설정 점검 표식. TRUST_PROXY_HOPS 없이 X-Forwarded-For를 받았으면 trust_proxy_hops_unset이 들어간다. */
    flags : proxyHealthFlags(),
    checks: {}
  };

  /** 하위 호환: checks 필드 유지 */
  health.checks.database = health.services.database;
  health.checks.redis    = health.services.redis;

  if (redisStatus === "down") {
    health.warnings = health.warnings || [];
    health.warnings.push("Redis unavailable — L1 cache and working memory disabled");
  }

  const _sc = getSessionCounts();
  health.checks.sessions = {
    streamable: _sc.streamable,
    legacy:     _sc.legacy,
    total:      _sc.total
  };

  await sendJSON(res, statusCode, health, req);

  const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
  recordHttpRequest(req.method, "/health", statusCode, duration);
}

/**
 * GET /metrics
 * ACCESS_KEY 설정 시 마스터 키 인증 필수
 */
export async function handleMetrics(req, res, startTime) {
  if (ACCESS_KEY && !validateMasterKey(req) && !validateMetricsToken(req)) {
    res.statusCode = 401;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "Unauthorized" }));
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordHttpRequest(req.method, "/metrics", 401, duration);
    return;
  }

  try {
    res.statusCode = 200;
    res.setHeader("Content-Type", metricsRegister.contentType);
    res.end(await metricsRegister.metrics());

    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordHttpRequest(req.method, "/metrics", 200, duration);
  } catch (err) {
    logError("[Metrics] Error generating metrics:", err);
    res.statusCode = 500;
    res.end("Internal Server Error");
  }
}
