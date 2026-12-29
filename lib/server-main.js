/**
 * Memento MCP Server (HTTP) 본체. Streamable HTTP / SSE / OAuth 2.0 엔드포인트.
 *
 * server.js가 저장한 설정을 환경에 얹은 뒤 이 모듈을 불러온다. 불러오는 순간 서버가 뜬다.
 *
 * 작성자: 최진호
 * 작성일: 2026-01-30
 * 수정일: 2026-05-26
 *
 * 엔드포인트:
 *   - POST /mcp                  : Streamable HTTP JSON-RPC (MCP 표준)
 *   - GET  /mcp                  : SSE 채널 (서버→클라 알림)
 *   - DELETE /mcp                : 세션 종료
 *   - GET  /sse, POST /message   : 레거시 SSE 호환 채널
 *   - POST /hooks/{client}/{event}: 하네스 훅(Claude Code, Codex)
 *   - GET  /health, /health/live, /health/ready, /metrics, /openapi.json
 *   - GET  /.well-known/oauth-* : OAuth 2.0 메타데이터 / 동적 클라이언트 등록
 *
 * 인증:
 *   - Authorization: Bearer <MEMENTO_ACCESS_KEY> 헤더
 *   - 또는 initialize 시 환경 변수 ACCESS_KEY 일치
 */

import http from "http";
import { resolveClientIp, applyBaseResponseHeaders, recommendedSettingsGap } from "./http/helpers.js";

/** 설정 */
import { PORT, BIND_HOST, ACCESS_KEY, AUTH_DISABLED, REDIS_ENABLED, wmPgFallbackEnabled, SESSION_TTL_MS, LOG_DIR, RATE_LIMIT_WINDOW_MS, RATE_LIMIT_PER_IP, RATE_LIMIT_PER_KEY, detectPgvectorSchema, PGVECTOR_SCHEMA, ENABLE_OPENAPI, SHUTDOWN_DEADLINE_MS, envInt, CONFIG_STRICT, DB_REQUIRE_RLS, getConfigIssues, EMBEDDING_PROVIDER, TRANSFORMERS_INSTALLED, PUBLIC_URLS } from "./config.js";
import { MEMORY_CONFIG }          from "../config/memory.js";
import { validateMemoryConfig }   from "../config/validate-memory-config.js";
import { currentSwitchLine }      from "../config/switches.js";
import { describeWorkingMemoryBackend } from "./memory/WorkingMemoryRows.js";

/** Rate Limiting */
import { DualRateLimiter } from "./rate-limiter.js";

/** 유틸리티 */
import { validateOrigin } from "./utils.js";

/** 세션 관리 */
import {
  closeStreamableSession,
  closeLegacySseSession,
  getAllSessionIds
} from "./sessions.js";

/** 도구 (통계 저장용) */
import { saveAccessStats } from "./tools/index.js";
import { shutdownPool, getPrimaryPool, getBatchPool } from "./tools/db.js";
import { drainAllWorkers } from "./memory/workers/registry.js";

/** 메트릭 */
import { recordHttpRequest, setAnchorAutoPromotionEnabled } from "./metrics.js";

/** 스케줄러 */
import { startSchedulers } from "./scheduler.js";
import { startKeyInvalidationSubscriber, stopKeyInvalidationSubscriber } from "./keys/invalidation.js";

/** Reranker 사전 로드 */
import { preloadReranker } from "./memory/read/Reranker.js";

/** 형태소 분석기 워밍업 */
import { warmup as warmupMorpheme } from "./memory/embedding/MorphemeTokenizer.js";
import { logInfo, logWarn, logError } from "./logger.js";
import { installProcessGuards, createShutdownGuard, createRequestTracker } from "./process-guards.js";

/** 임베딩 차원 일관성 검증 */
import { checkEmbeddingConsistency } from "../scripts/check-embedding-consistency.js";

/** 미적용 migration 검사 */
import { warnPendingMigrations } from "./memory/admin/PendingMigrations.js";
import { inspectRuntimeRls } from "./memory/admin/RuntimeRls.js";
import { isRateLimitedAdminRequest } from "./admin/admin-route-table.js";

/** OpenAPI */
import { validateAuthentication } from "./auth.js";
import { buildSpec }              from "./openapi.js";

/** HTTP 핸들러 */
import {
  handleHealth,
  handleLive,
  handleReady,
  handleMetrics,
  handleMcpPost,
  handleMcpGet,
  handleMcpDelete,
  handleLegacySseGet,
  handleLegacySsePost,
  handleOAuthServerMetadata,
  handleOAuthResourceMetadata,
  handleOAuthAuthorize,
  handleOAuthToken,
  handleOAuthRegister,
  handleSessionRotate,
  handleHookPost,
  handleAdminUi,
  handleAdminCspReport,
  handleAdminStatic,
  handleAdminApi,
  applyCorsOrigin,
  setWorkerRefs
} from "./http-handlers.js";
import { noteIgnoredError } from "./ignored-errors.js";
import { startingWithNewSettings, startupFailed, startupReady } from "./settings/startup.js";
import { reexec, registerRestart } from "./settings/restart.js";
import { startSettingsSync, stopSettingsSync } from "./settings/sync.js";
import { startUsageCounts, stopUsageCounts } from "./usage/daily-counts.js";
import { alignVectorColumns, resumeInterruptedRebuild, stopRebuild } from "./memory/embedding/rebuild.js";

/** Rate Limiter 인스턴스 (IP/API 키 이중 제한) */
const rateLimiter = new DualRateLimiter({
  windowMs: RATE_LIMIT_WINDOW_MS,
  perIp:    RATE_LIMIT_PER_IP,
  perKey:   RATE_LIMIT_PER_KEY
});
setInterval(() => rateLimiter.cleanup(), 5 * 60_000).unref();


const ADMIN_BASE = "/v1/internal/model/nothing";

/** 상태 확인 경로별 처리기 */
const HEALTH_ROUTES = new Map([
  ["/health",       handleHealth],
  ["/health/live",  handleLive],
  ["/health/ready", handleReady]
]);

/** IP 요청 한도를 먼저 적용하는 인증 없는 POST 경로별 처리기(OAuth 토큰·등록, 관리 화면 CSP 위반 보고) */
const IP_LIMITED_POSTS = new Map([
  ["/token",    handleOAuthToken],
  ["/register", handleOAuthRegister],
  [`${ADMIN_BASE}/csp-report`, handleAdminCspReport]
]);

/**
 * HTTP 서버
 */
/** 종료 절차가 DB 풀을 닫기 전에 처리 중인 요청이 끝나기를 기다린다. */
const requestTracker = createRequestTracker();

function applyAdminAssetResponseHeaders(pathname, res) {
  if (pathname.startsWith(`${ADMIN_BASE}/assets/`)) {
    res.setHeader("Vary", "Origin");
    res.setHeader("Cache-Control", "no-store");
  }
}

const server = http.createServer(requestTracker.wrap(async (req, res) => {
  const startTime = process.hrtime.bigint();

  applyBaseResponseHeaders(res);

  const url = new URL(req.url || "/", "http://localhost");
  applyAdminAssetResponseHeaders(url.pathname, res);
  if (!validateOrigin(req, res)) {
    return;
  }

  /* GET /health, /health/live, /health/ready */
  if (req.method === "GET" && HEALTH_ROUTES.has(url.pathname)) {
    await HEALTH_ROUTES.get(url.pathname)(req, res, startTime);
    return;
  }

  /* GET /openapi.json */
  if (req.method === "GET" && url.pathname === "/openapi.json") {
    if (!ENABLE_OPENAPI) {
      res.statusCode = 404;
      res.end("Not Found");
      return;
    }
    const auth = await validateAuthentication(req, null);
    if (!auth.valid) {
      res.statusCode = 401;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: auth.error || "Unauthorized" }));
      return;
    }
    const isMaster = auth.isMaster === true;
    const spec     = buildSpec(isMaster, isMaster ? null : (auth.permissions ?? []));
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.end(JSON.stringify(spec));
    return;
  }

  /* GET /metrics */
  if (req.method === "GET" && url.pathname === "/metrics") {
    await handleMetrics(req, res, startTime);
    return;
  }

  /* POST /mcp */
  if (req.method === "POST" && url.pathname === "/mcp") {
    await handleMcpPost(req, res, startTime, rateLimiter);
    return;
  }

  /* GET /mcp */
  if (req.method === "GET" && url.pathname === "/mcp") {
    await handleMcpGet(req, res);
    return;
  }

  /* DELETE /mcp */
  if (req.method === "DELETE" && url.pathname === "/mcp") {
    await handleMcpDelete(req, res);
    return;
  }

  /* GET /sse */
  if (req.method === "GET" && url.pathname === "/sse") {
    handleLegacySseGet(req, res, rateLimiter);
    return;
  }

  /* POST /message */
  if (req.method === "POST" && url.pathname === "/message") {
    await handleLegacySsePost(req, res, rateLimiter);
    return;
  }

  /* OAuth 2.0 */
  if ((req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith("/.well-known/oauth-authorization-server")) {
    await handleOAuthServerMetadata(req, res);
    return;
  }

  if ((req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
    await handleOAuthResourceMetadata(req, res);
    return;
  }

  if ((req.method === "GET" || req.method === "POST") && url.pathname === "/authorize") {
    if (!rateLimiter.allow(resolveClientIp(req))) {
      res.writeHead(429, { "Retry-After": String(Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)) });
      res.end(JSON.stringify({ error: "too_many_requests" }));
      return;
    }
    await handleOAuthAuthorize(req, res);
    return;
  }

  /* POST /token, /register, 관리 CSP 보고: IP 요청 한도 뒤 처리기 */
  if (req.method === "POST" && IP_LIMITED_POSTS.has(url.pathname)) {
    const clientIp = resolveClientIp(req);
    if (!rateLimiter.allow(clientIp)) {
      res.writeHead(429, { "Retry-After": String(Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)) });
      res.end(JSON.stringify({ error: "too_many_requests" }));
      return;
    }
    await IP_LIMITED_POSTS.get(url.pathname)(req, res);
    return;
  }

  /* POST /session/rotate — 세션 교체 */
  if (req.method === "POST" && url.pathname === "/session/rotate") {
    await handleSessionRotate(req, res);
    return;
  }

  /* POST /hooks/{client}/{event}: 하네스 훅(SessionStart context, Stop과 SessionEnd 회고 접수) */
  if (req.method === "POST" && url.pathname.startsWith("/hooks/")) {
    await handleHookPost(req, res, startTime, url.pathname);
    return;
  }

  /* Admin UI */
  if (req.method === "GET" && (url.pathname === ADMIN_BASE || url.pathname === `${ADMIN_BASE}/`)) {
    await handleAdminUi(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith(`${ADMIN_BASE}/assets/`)) {
    return handleAdminStatic(req, res);
  }

  /* Admin API (라우트 표의 ipLimit 항목: 인증, 키 생성, 가져오기, 자기 정보에 IP별 rate limit 적용) */
  if (url.pathname.startsWith(`${ADMIN_BASE}/`)) {
    const isRateLimitedAdminPath = isRateLimitedAdminRequest(req.method, url.pathname.slice(ADMIN_BASE.length));

    if (isRateLimitedAdminPath) {
      const clientIp = resolveClientIp(req);
      if (!rateLimiter.allow(clientIp)) {
        res.writeHead(429, { "Content-Type": "application/json", "Retry-After": String(Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)) });
        res.end(JSON.stringify({ error: "Too Many Requests" }));
        return;
      }
    }
    await handleAdminApi(req, res);
    return;
  }

  /* CORS Preflight */
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    applyCorsOrigin(req, res);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, MCP-Session-Id, memento-access-key, X-Memento-Workspace, X-Memento-Device");
    res.setHeader("Access-Control-Expose-Headers", "MCP-Session-Id");
    res.setHeader("Access-Control-Max-Age", "86400");
    res.end();
    return;
  }

  res.statusCode = 404;
  res.end("Not Found");

  const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
  recordHttpRequest(req.method, "__not_found__", 404, duration);
}, (message, err) => logError(message, err)));

server.keepAliveTimeout = envInt("KEEP_ALIVE_TIMEOUT_MS", 75000, { min: 0 });
server.headersTimeout   = envInt("HEADERS_TIMEOUT_MS", 76000, { min: 0 });
/**
 * 요청 수신 시간 상한.
 *
 * 0은 무제한이며 느린 연결이 커넥션을 무기한 점유한다. 이 값은 본문을 다 받는
 * 데 걸리는 시간을 제한할 뿐 처리 시간을 제한하지 않는다. 처리 시간은
 * 질의 계층의 statement_timeout이 따로 맡는다.
 *
 * 본문 상한이 2MiB이므로 60초면 정상 요청에 충분하다.
 */
server.requestTimeout   = envInt("REQUEST_TIMEOUT_MS", 60000, { min: 0 });

server.on("connection", (socket) => {
  socket.setKeepAlive(true, 60000);
  socket.setNoDelay(true);
});

/**
 * 인증 구성을 기동 시점에 검사한다.
 *
 * 키 없이 뜨는 서버는 모든 도구와 master 범위를 무인증으로 연다. 이 실수를
 * 첫 요청이 아니라 기동에서 드러낸다. 무인증 운용이 필요하면 그 의사를
 * 명시적으로 밝혀야 한다.
 */
if (!ACCESS_KEY && !AUTH_DISABLED) {
  console.error("[Startup] MEMENTO_ACCESS_KEY가 설정되지 않았습니다.");
  console.error("[Startup] 무인증으로 운용하려면 MEMENTO_AUTH_DISABLED=true를 명시하십시오.");
  process.exit(78);
}

/**
 * 무인증 서버는 바인드 주소를 명시하지 않으면 루프백에만 연다. 모든 인터페이스에 열려면
 * MEMENTO_BIND_HOST=0.0.0.0처럼 주소를 직접 적는다.
 */
const LISTEN_HOST = BIND_HOST || (!ACCESS_KEY && AUTH_DISABLED ? "127.0.0.1" : "");

if (ACCESS_KEY && PUBLIC_URLS.length === 0 && !["127.0.0.1", "localhost", "::1"].includes(LISTEN_HOST)) {
  logWarn("[Startup] MEMENTO_PUBLIC_URL is not set: OAuth metadata is served only to loopback hosts. " +
    "Set it to the public origin(s) clients use, separated by commas.");
}

validateMemoryConfig(MEMORY_CONFIG);

if (EMBEDDING_PROVIDER === "transformers" && !TRANSFORMERS_INSTALLED) {
  logWarn("[Startup] EMBEDDING_PROVIDER=transformers needs @huggingface/transformers, which is not installed. " +
    "Embedding and vector search are off. Run `npm install @huggingface/transformers` to turn them on.");
}

/**
 * 환경 변수 값 문제를 한 번에 기록한다. MEMENTO_CONFIG_STRICT=true면 기동을 멈춘다.
 * 이 시점 뒤에 처음 읽히는 변수(요청 경로)의 문제는 처음 읽힐 때 목록에 들어간다.
 */
const configIssues = getConfigIssues();
if (configIssues.length > 0) {
  const detail = configIssues
    .map(i => i.problem === "removed"
      ? `${i.name} is no longer read (remove it from .env)`
      : `${i.name}="${i.value}" ${i.problem}, using ${i.usedDefault ? "default " : ""}${i.used}`)
    .join("; ");
  logWarn(`[Startup] 환경 변수 값 ${configIssues.length}건이 기대와 다르다: ${detail}`);
  if (CONFIG_STRICT) {
    console.error("[Startup] MEMENTO_CONFIG_STRICT=true: 환경 변수 값을 고친 뒤 다시 기동한다.");
    if (startingWithNewSettings()) await startupFailed(78, `값이 기대와 다르다: ${detail}`);
    process.exit(78);
  }
}
logInfo(currentSwitchLine());
logInfo(describeWorkingMemoryBackend({ redisEnabled: REDIS_ENABLED, fallbackEnabled: wmPgFallbackEnabled() }));
setAnchorAutoPromotionEnabled(MEMORY_CONFIG.consolidate?.autoPromoteAnchors !== false);

if (DB_REQUIRE_RLS) {
  try {
    const checks = await Promise.all([
      inspectRuntimeRls(getPrimaryPool()),
      inspectRuntimeRls(getBatchPool())
    ]);
    if (checks.some(check => !check.ok)) {
      console.error("[Startup] MEMENTO_DB_REQUIRE_RLS: runtime roles or table policies did not pass RLS preflight.");
      process.exit(78);
    }
  } catch (err) {
    console.error("[Startup] MEMENTO_DB_REQUIRE_RLS: RLS preflight could not be verified.", err?.code ?? "");
    process.exit(78);
  }
}

server.listen(PORT, LISTEN_HOST || undefined, () => {
  console.log(`Memento MCP HTTP server listening on ${LISTEN_HOST || "all interfaces"} port ${server.address().port}`);
  console.log("Streamable HTTP endpoints: POST/GET/DELETE /mcp");
  console.log("Legacy SSE endpoints: GET /sse, POST /message");

  if (ACCESS_KEY) {
    console.log("Authentication: ENABLED");
  } else {
    console.log("Authentication: DISABLED (MEMENTO_AUTH_DISABLED=true로 명시된 운용)");
  }

  console.log(`Session TTL: ${SESSION_TTL_MS / 60000} minutes`);

  const settingsGap = recommendedSettingsGap();
  if (settingsGap.length > 0) {
    console.log(`[Startup] Recommended settings not applied: ${settingsGap.join(", ")} (docs/configuration.md)`);
  }

  /** pgvector 스키마 자동 감지 (PGVECTOR_SCHEMA 미설정 시) */
  const pool = getPrimaryPool();
  if (pool) {
    detectPgvectorSchema(pool).then(async () => {
      if (PGVECTOR_SCHEMA) {
        console.log(`pgvector schema auto-detected: ${PGVECTOR_SCHEMA}`);
      }
      await alignVectorColumns(pool);
      if (!await checkEmbeddingConsistency()) {
        await startupFailed(1, "임베딩 설정이 DB의 벡터 열과 맞지 않는다");
        return;
      }
      await warnPendingMigrations(pool, { error: (msg, meta) => logError(msg, null, meta) });
      await startupReady();
      startSettingsSync(pool);
      await resumeInterruptedRebuild(pool);
    }).catch(err => {
      logError("[Startup] pgvector 스키마·임베딩 일관성·마이그레이션 점검 실패", err, { code: err?.code ?? null });
      if (!startingWithNewSettings()) startSettingsSync(pool);
    });
  }

  startUsageCounts(getPrimaryPool);
  const embeddingWorkerRef = { current: null };
  startSchedulers({ globalEmbeddingWorkerRef: embeddingWorkerRef });
  /** 다른 프로세스(서버, CLI)가 바꾼 키의 캐시를 바로 지운다. 실패해도 재확인 주기로 반영되므로 기동을 막지 않는다. */
  void startKeyInvalidationSubscriber();
  setWorkerRefs({ embeddingWorkerRef });

  /** Reranker 사전 로드 (비차단 — 실패해도 서버 시작 중단 없음) */
  preloadReranker().catch(err => logWarn(`[Reranker] preload failed (non-fatal): ${err?.message ?? err}`));

  /** 형태소 분석기 워밍업 (비차단 — garu-ko·PorterStemmer 선제 로드, jieba·kuromoji 제외) */
  const tokenizerMode = MEMORY_CONFIG?.morphemeIndex?.tokenizer ?? "local";
  if (tokenizerMode === "local") {
    warmupMorpheme()
      .then(() => logInfo("[MorphemeTokenizer] Warmup complete (garu-ko, PorterStemmer)"))
      .catch(err => logWarn("[MorphemeTokenizer] Warmup failed (non-fatal)", { error: err?.message }));
  }
});

/**
 * Graceful Shutdown
 */
async function gracefulShutdown(signal, { exitCode = 0, restart = false } = {}) {
  const DRAIN_TIMEOUT_MS = 30_000;
  stopSettingsSync();
  console.log(`\n[Shutdown] Received ${signal}, starting graceful shutdown...`);

  /** 1. 새 요청 수신 중단 */
  server.close(() => {
    console.log("[Shutdown] HTTP server closed");
  });

  /** 2. 진행 중 워커와 처리 중인 요청 완료 대기 (최대 30초) */
  const drainPromises = [];

  if (requestTracker.inFlight() > 0) {
    drainPromises.push(requestTracker.waitIdle(DRAIN_TIMEOUT_MS).then((idle) => {
      if (!idle) console.log(`[Shutdown] ${requestTracker.inFlight()} request(s) still running after drain timeout`);
    }));
  }

  /** 기동한 폴링 워커는 스스로 레지스트리에 등록되어 있다. 일괄 배수한다. */
  drainPromises.push(...drainAllWorkers());

  /** 요청이 응답 뒤에 남긴 형태소 등록, 자동 링크, 접근 기록 등의 완료 대기 */
  try {
    const { MemoryManager } = await import("./memory/MemoryManager.js");
    drainPromises.push(MemoryManager.getInstance().drainMorpheme());
  } catch (err) { noteIgnoredError("server.drain_morpheme", err); /* MemoryManager 미초기화 시 skip */ }

  if (drainPromises.length > 0) {
    console.log(`[Shutdown] Waiting for ${drainPromises.length} worker(s) to drain (timeout: ${DRAIN_TIMEOUT_MS}ms)...`);
    let drainTimer;
    const timeout = new Promise(resolve => {
      drainTimer = setTimeout(() => {
        console.log("[Shutdown] Worker drain timeout reached, proceeding with shutdown");
        resolve();
      }, DRAIN_TIMEOUT_MS);
    });
    await Promise.race([
      Promise.allSettled(drainPromises),
      timeout,
    ]);
    clearTimeout(drainTimer);
    console.log("[Shutdown] Workers drained");
  }

  /** 3. 활성 세션 auto-reflect (Redis 세션은 유지 — 재시작 후 복원 가능) */
  console.log("[Shutdown] Closing all sessions (with auto-reflect, preserving Redis)...");
  const { streamableIds, legacyIds } = getAllSessionIds();
  for (const sessionId of streamableIds) {
    await closeStreamableSession(sessionId, { preserveRedis: true });
  }
  for (const sessionId of legacyIds) {
    await closeLegacySseSession(sessionId, { preserveRedis: true });
  }

  /** 3-1. 처리 중이던 요청과 auto-reflect가 새로 남긴 응답 뒤 작업 대기 (최대 30초) */
  try {
    const { MemoryManager } = await import("./memory/MemoryManager.js");
    let lateDrainTimer;
    await Promise.race([
      MemoryManager.getInstance().drainMorpheme(),
      new Promise(resolve => { lateDrainTimer = setTimeout(resolve, DRAIN_TIMEOUT_MS); })
    ]);
    clearTimeout(lateDrainTimer);
  } catch (err) {
    console.log(`[Shutdown] late drain skipped: ${err?.message}`);
  }

  /** 4. DB/Redis 연결 종료 */
  await stopKeyInvalidationSubscriber();
  await stopRebuild();
  await stopUsageCounts(getPrimaryPool());
  await shutdownPool();

  await saveAccessStats(LOG_DIR);
  console.log("[Shutdown] Final stats saved");

  console.log("[Shutdown] Graceful shutdown complete");
  if (restart) reexec();
  process.exit(exitCode);
}

/** 화면에서 요청한 재시작인지. 종료 절차가 시한을 넘겨도 끝내지 않고 다시 실행한다. */
let restarting = false;

const shutdown = createShutdownGuard({
  deadlineMs: SHUTDOWN_DEADLINE_MS,
  run       : gracefulShutdown,
  exit      : (code) => {
    if (restarting) reexec();
    process.exit(code);
  },
  logError  : (msg, meta) => logError(msg, null, meta)
});

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
registerRestart(() => {
  restarting = true;
  void shutdown("restart", { restart: true });
});

installProcessGuards({
  logError: (msg, meta) => logError(msg, null, meta),
  onFatal:  (err) => {
    /** 새 설정으로 기동하다가 난 오류면 이전 설정으로 되돌려 다시 시작한다 */
    if (startingWithNewSettings()) {
      void startupFailed(1, String(err?.message ?? err));
      return;
    }
    /** drain 행 방지 — graceful 경로가 35초 내 못 끝나면 강제 종료 */
    setTimeout(() => process.exit(1), 35_000).unref();
    shutdown("uncaughtException", { exitCode: 1 });
  }
});
