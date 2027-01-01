/**
 * 주기 작업 스케줄러 — 서버 시작 후 실행되는 모든 setInterval 작업 관리
 *
 * 작성자: 최진호
 * 작성일: 2026-03-12
 */

import { LOG_DIR, auditDbEnabled, VECTOR_PREWARM_MINUTES } from "./config.js";
import { MEMORY_CONFIG } from "../config/memory.js";
import { logInfo, logWarn, logError, logDebug } from "./logger.js";
import { saveAccessStats } from "./tools/index.js";
import { recordConsolidateRun } from "./handlers/_common.js";
import { cleanupExpiredSessions, getSessionCounts } from "./sessions.js";
import { cleanupExpiredOAuthData } from "./oauth.js";
import { updateSessionCounts, recordBatchPoolStats, recordBackgroundGateStats } from "./metrics.js";
import { MemoryManager } from "./memory/MemoryManager.js";
import { getMemoryEvaluator } from "./memory/signals/MemoryEvaluator.js";
import { getBatchRememberWorker } from "./memory/write/BatchRememberWorker.js";
import { refreshUtilityBaseline } from "./memory/consolidate/UtilityBaseline.js";
import { getFragmentIndex } from "./memory/FragmentIndex.js";
import { getPrimaryPool, getBatchPool, getPoolStats } from "./tools/db.js";
import { runInBackground } from "./tools/pool-gate.js";
import { getSchedulerRegistry } from "./scheduler-registry.js";
import { processMorphemeBackfill } from "./memory/consolidate/MorphemeBackfill.js";
import { getOutboxWorker } from "./outbox/OutboxWorker.js";
import { registerHookReflectConsumer } from "./hooks/hook-reflect-consumer.js";
import { registerEgressAuditHandler } from "./llm/egress-audit-handler.js";
import { registerAuditConsumer, runAuditRetention } from "./logging/audit-consumer.js";
import { NOT_WM_ROW } from "./memory/WorkingMemorySql.js";
import { scheduleReviewExpiry } from "./admin/ReviewStore.js";
import { purgeExpired as purgeExpiredIdempotency } from "./memory/write/IdempotencyStore.js";
import { scheduleVectorPrewarm } from "./memory/embedding/VectorPrewarm.js";
import { queryScoped, ROW_SUBJECT } from "./tools/row-scope.js";

/** 마지막 컨솔리데이션 결과 (admin /stats에서 노출) */
let lastConsolidation = null;

/**
 * schema-fit gate 평가 — DB 상태 3개 지표를 COUNT로 조회하여 실행 여부를 반환한다.
 *
 * 작성자: 최진호
 * 수정일: 2026-05-19
 *
 * @param {import("pg").Pool} pool
 * @param {{ pendingCaseFragmentsMin: number, recentRelatedLinksMin: number, fragmentsSinceLastRunMin: number, mode: string }} cfg
 * @param {string|null} lastRunTimestamp — 마지막 consolidation 완료 시각 (ISO 8601). null이면 epoch 사용.
 * @returns {Promise<boolean>} true면 실행, false면 다음 tick으로 deferred
 */
export async function evaluateSchemaFitGate(pool, cfg, lastRunTimestamp) {
  if (cfg.mode === "off") return true;

  const epoch = lastRunTimestamp ?? "1970-01-01T00:00:00Z";

  /** (a) 같은 caseId 미해결 fragment 중 가장 누적이 많은 caseId의 건수 */
  const caseRes = await queryScoped(pool,
    `SELECT MAX(cnt) AS max_cnt FROM (
       SELECT COUNT(*) AS cnt
       FROM   fragments
       WHERE  case_id IS NOT NULL
         AND  (resolution_status IS NULL OR resolution_status = 'open')
         AND  ${NOT_WM_ROW}
       GROUP  BY case_id
     ) sub`, undefined, ROW_SUBJECT.SYSTEM
  );
  const pendingCaseMax = parseInt(caseRes.rows[0]?.max_cnt ?? 0, 10);

  /** (b) 최근 6h 내 생성된 related 링크 수 */
  const linkRes = await queryScoped(pool,
    `SELECT COUNT(*) AS cnt
     FROM   fragment_links
     WHERE  created_at > NOW() - INTERVAL '6 hours'
       AND  relation_type = 'related'`, undefined, ROW_SUBJECT.SYSTEM
  );
  const recentRelated = parseInt(linkRes.rows[0]?.cnt ?? 0, 10);

  /** (c) 마지막 consolidation 이후 INSERT된 fragment 수 */
  const fragRes = await queryScoped(pool,
    `SELECT COUNT(*) AS cnt FROM fragments WHERE created_at > $1 AND ${NOT_WM_ROW}`,
    [epoch], ROW_SUBJECT.SYSTEM
  );
  const fragsSinceRun = parseInt(fragRes.rows[0]?.cnt ?? 0, 10);

  const condA = pendingCaseMax >= cfg.pendingCaseFragmentsMin;
  const condB = recentRelated  >= cfg.recentRelatedLinksMin;
  const condC = fragsSinceRun  >= cfg.fragmentsSinceLastRunMin;

  if (cfg.mode === "all") {
    return condA && condB && condC;
  }
  /** mode === "any" */
  return condA || condB || condC;
}

/**
 * 마지막 컨솔리데이션 결과를 반환한다.
 * @returns {{ timestamp: string, stages: Array, ...}|null}
 */
export function getLastConsolidation() { return lastConsolidation; }

/**
 * 감사 승격 처리기를 등록하고(MEMENTO_AUDIT_DB=off이면 등록하지 않는다) 6시간 간격의 보존 정리를 건다.
 * outbox 작업자를 시작하기 전에 부른다.
 */
function startAuditPromotion() {
  registerAuditConsumer();
  setInterval(() => runInBackground("auditRetention", async () => {
    if (!auditDbEnabled()) return;
    const reg = getSchedulerRegistry();
    try {
      const deleted = await runAuditRetention();
      if (deleted > 0) logInfo(`[AuditRetention] deleted ${deleted} audit row(s)`);
      reg.recordSuccess("auditRetention", { deleted });
    } catch (err) {
      logWarn(`[AuditRetention] failed: ${err.message}`);
      reg.recordFailure("auditRetention", err);
    }
  }), 6 * 3_600_000).unref();
}

/**
 * 폴링 워커를 시작한다. 워커는 기동하면 레지스트리에 등록되어 종료 경로가 일괄 배수한다.
 * 설정이 꺼진 워커는 start()가 즉시 반환한다.
 */
function startPollingWorkers() {
  /** 비동기 지식 품질 평가 워커 시작 */
  getMemoryEvaluator().start().catch(err => {
    logError("[Startup] Failed to start MemoryEvaluator:", err);
  });

  /** batch_remember 비동기 큐 워커 시작 (async=true 모드 처리) */
  getBatchRememberWorker(MemoryManager.getInstance().batchRememberProcessor)
    .start()
    .catch(err => logError("[Startup] Failed to start BatchRememberWorker:", err));

  /** 합성 역질의 워커 시작. 설정이 꺼져 있으면 start()가 즉시 반환한다. */
  import("./memory/embedding/SyntheticQueryWorker.js")
    .then(({ getSyntheticQueryWorker }) => getSyntheticQueryWorker().start())
    .catch(err => logWarn(`[SyntheticQueryWorker] 기동 실패: ${err.message}`));

  /**
   * outbox 소비자 등록. 작업자를 돌리는 모든 프로세스가 같은 처리기를 등록한다. 훅 회고 소비자는
   * MEMENTO_HOOK_ENDPOINTS와 관계없이 등록해 이미 기록된 이벤트를 처리한다.
   */
  registerHookReflectConsumer();
  registerEgressAuditHandler();
  startAuditPromotion();

  /** outbox 작업자 시작. MEMENTO_OUTBOX 또는 MEMENTO_OUTBOX_WORKER가 off이면 start()가 즉시 반환한다. */
  getOutboxWorker().start()
    .catch(err => logError("[Startup] Failed to start OutboxWorker:", err));

  /** 검토 대기열 30일 미결정 자동 거절(6시간). MEMENTO_REVIEW_QUEUE=off이면 주기마다 아무것도 하지 않는다. */
  scheduleReviewExpiry();

  /** 여러 파편 작업: 서버가 멈춰 남은 작업을 잇고 오래된 미리보기를 지운다(1분). 휴지통의 만료 파편을 지운다(10분). */
  setInterval(() => runInBackground("adminJobs", async () => {
    const [{ sweepJobs }, { jobFinishRecorder }] = await Promise.all([
      import("./admin/jobs/job-runner.js"), import("./admin/admin-jobs.js")
    ]);
    await sweepJobs({ onFinish: jobFinishRecorder() });
  }), 60 * 1000).unref();
  setInterval(() => runInBackground("trashPurge", async () => {
    const { purgeExpiredTrash } = await import("./admin/jobs/trash-expiry.js");
    await purgeExpiredTrash();
  }), 10 * 60 * 1000).unref();

  /** 만료된 멱등 기록 정리(5분) */
  setInterval(() => runInBackground("idempotencyPurge", purgeExpiredIdempotency), 5 * 60 * 1000).unref();
}

/**
 * 임베딩 백필과 형태소 인덱싱 백필 주기(각 5분, 배치 500개)를 건다.
 *
 * @param {{ current: object|null }|undefined} globalEmbeddingWorkerRef
 */
function startBackfillSchedulers(globalEmbeddingWorkerRef) {
  /** 임베딩 백필 (5분, 배치 500개) — EmbeddingWorker.processOrphanFragments 사용 */
  setInterval(() => runInBackground("embeddingBackfill", async () => {
    const reg = getSchedulerRegistry();
    try {
      const worker = globalEmbeddingWorkerRef?.current;
      if (!worker) return;
      const count = await worker.processOrphanFragments(500);
      if (count > 0) logInfo(`[EmbeddingBackfill] Generated ${count} embeddings`);
      const queries = await worker.refillQueryVectors(500);
      if (queries > 0) logInfo(`[EmbeddingBackfill] Refilled ${queries} synthetic query embeddings`);
      reg.recordSuccess("embeddingBackfill", { processed: count + queries });
    } catch (err) {
      logError(`[EmbeddingBackfill] failed: ${err.message}`, err);
      reg.recordFailure("embeddingBackfill", err);
    }
  }), 5 * 60_000).unref();
  logInfo("EmbeddingBackfill: Running every 5min (batch 500)");

  /** 형태소 인덱싱 백필 (5분, 배치 500개) — MorphemeBackfill 사용 */
  setInterval(() => runInBackground("morphemeBackfill", async () => {
    const reg = getSchedulerRegistry();
    try {
      const count = await processMorphemeBackfill({ batchSize: 500 });
      if (count > 0) logInfo(`[MorphemeBackfill] Indexed ${count} fragments`);
      reg.recordSuccess("morphemeBackfill", { processed: count });
    } catch (err) {
      logError(`[MorphemeBackfill] failed: ${err.message}`, err);
      reg.recordFailure("morphemeBackfill", err);
    }
  }), 5 * 60_000).unref();
  logInfo("MorphemeBackfill: Running every 5min (batch 500)");
}

/**
 * 모든 주기 작업을 시작한다.
 * @param {object} opts
 * @param {object|null} opts.globalEmbeddingWorkerRef - { current: EmbeddingWorker|null } 참조 객체
 */
export function startSchedulers({ globalEmbeddingWorkerRef }) {
  /** 세션 정리 (5분) */
  setInterval(() => runInBackground("sessionCleanup", cleanupExpiredSessions), 5 * 60 * 1000);
  setInterval(() => runInBackground("oauthCleanup", cleanupExpiredOAuthData), 5 * 60 * 1000);
  logInfo("Session cleanup: Running every 5 minutes");

  /** 세션 수 메트릭 업데이트 (1분) */
  setInterval(() => {
    const { streamable: _ss, legacy: _ls } = getSessionCounts();
    updateSessionCounts(_ss, _ls);
  }, 60 * 1000);
  logInfo("Metrics: Session counts updated every minute");

  /** 배치 풀 메트릭 수집 (1분) */
  setInterval(() => {
    try {
      const bp = getBatchPool();
      recordBatchPoolStats({
        totalCount  : bp.totalCount,
        idleCount   : bp.idleCount,
        waitingCount: bp.waitingCount,
      });
      recordBackgroundGateStats(getPoolStats().background);
    } catch (err) {
      logWarn(`[BatchPoolMetrics] stats collection failed: ${err.message}`);
    }
  }, 60 * 1000);
  logInfo("Metrics: Batch pool stats updated every minute");

  /** 접근 통계 저장 (10분) */
  setInterval(() => saveAccessStats(LOG_DIR), 10 * 60 * 1000);
  logInfo("Access stats: Saving every 10 minutes");

  /** 기억 시스템 컨솔리데이션 (기본 8시간). ENV 처리는 config/memory.js로 단일화. */
  const CONSOLIDATE_MS = MEMORY_CONFIG.consolidateIntervalMs;
  let consolidateTickActive = false;
  setInterval(() => runInBackground("consolidate", async () => {
    if (consolidateTickActive) {
      logWarn("[Consolidate] previous scheduled run still active; skipping tick");
      return;
    }

    consolidateTickActive = true;
    const reg = getSchedulerRegistry();
    try {
      /** schema-fit gate: 조건 미충족 시 이번 tick 건너뜀 */
      const gateCfg = MEMORY_CONFIG.consolidate?.schemaFit;
      if (gateCfg) {
        const pass = await evaluateSchemaFitGate(
          getPrimaryPool(),
          gateCfg,
          lastConsolidation?.timestamp ?? null
        ).catch(err => {
          logWarn(`[Consolidate] schema-fit gate evaluation failed (pass through): ${err.message}`);
          return true; // gate 오류 시 안전하게 통과
        });
        if (!pass) {
          logInfo("[Consolidate] schema-fit gate not met; deferring to next tick");
          consolidateTickActive = false;
          return;
        }
      }

      const mm     = MemoryManager.getInstance();
      const result = await mm.consolidate();
      lastConsolidation = { timestamp: new Date().toISOString(), ...result };
      logInfo(`[Consolidate] done: expired=${result.expiredDeleted}, decay=${result.importanceDecay}, merged=${result.duplicatesMerged}`);
      recordConsolidateRun();
      reg.recordSuccess("consolidate", {
        expiredDeleted:   result.expiredDeleted,
        importanceDecay:  result.importanceDecay,
        duplicatesMerged: result.duplicatesMerged,
      });
      await refreshUtilityBaseline().catch(e => logWarn(`[Consolidate] utility baseline refresh failed: ${e.message}`));
    } catch (err) {
      logError(`[Consolidate] failed: ${err.message}`, err);
      reg.recordFailure("consolidate", err);
    } finally {
      consolidateTickActive = false;
    }
  }), CONSOLIDATE_MS).unref();
  logInfo(`Consolidate: Running every ${CONSOLIDATE_MS / 3600000}h`);

  /** HNSW 벡터 색인 미리 적재(기본 10분). 공유 DB에서 색인이 버퍼에서 밀려 첫 의미 검색이 수 초 걸리는 것을 막는다. */
  scheduleVectorPrewarm({ minutes: VECTOR_PREWARM_MINUTES, run: runInBackground, registry: getSchedulerRegistry() });

  startBackfillSchedulers(globalEmbeddingWorkerRef);

  /** Phase C: utility baseline 초기화 (confidence 계산용) */
  runInBackground("utilityBaseline", () => refreshUtilityBaseline()).catch(err => {
    logWarn(`[Startup] utility baseline refresh failed: ${err.message}`);
  });

  /** Redis 인덱스 웜업 — cold start L1 miss 감소 (비차단) */
  runInBackground("redisWarmup", () => getFragmentIndex().warmup(getPrimaryPool()))
    .then(count => logInfo(`[Startup] Redis warmup: ${count} fragments indexed`))
    .catch(err  => logWarn(`[Startup] Redis warmup failed: ${err.message}`));

  startPollingWorkers();

  /** 임베딩 비동기 워커 + GraphLinker 시작 */
  import("./memory/embedding/EmbeddingWorker.js")
    .then(({ EmbeddingWorker }) => {
      const worker = new EmbeddingWorker();
      if (globalEmbeddingWorkerRef) globalEmbeddingWorkerRef.current = worker;
      return worker.start().then(() => worker);
    })
    .then(async (worker) => {
      const { GraphLinker } = await import("./memory/link/GraphLinker.js");
      const graphLinker     = new GraphLinker();

      import("./memory/embedding/SegmentEmbeddingWorker.js")      // 구간 임베딩 워커: 설정이 꺼져 있으면 아무 일도 하지 않는다
        .then(({ startSegmentEmbedding }) => startSegmentEmbedding(worker))
        .catch(err => logWarn(`[SegmentEmbeddingWorker] 기동 실패: ${err.message}`));

      const { checkOpenQuestions } = await import("./memory/signals/QuestionCheck.js");
      worker.on("embedding_ready", ({ fragmentId, sessionId }) => {
        if (!sessionId) return;
        runInBackground("openQuestions", () => checkOpenQuestions({ fragmentId, sessionId }, MemoryManager.getInstance().recaller))
          .catch(err => logWarn(`[QuestionCheck] ${fragmentId}: ${err.message}`));
      });

      worker.on("embedding_ready", ({ fragmentId }) => runInBackground("graphLinker", async () => {
        const reg = getSchedulerRegistry();
        try {
          const count = await graphLinker.linkFragment(fragmentId, "system", null, []);
          if (count > 0) logDebug(`[GraphLinker] Linked ${count} for ${fragmentId}`);
          reg.recordSuccess("graphLinker", { fragmentId, linked: count });
        } catch (err) {
          logWarn(`[GraphLinker] Error: ${err.message}`);
          reg.recordFailure("graphLinker", err);
        }
      }));
    })
    .catch(err => {
      logError("[Startup] Failed to start EmbeddingWorker:", err);
    });

  /** NLI 모델 사전 로드 (cold start 방지, 비차단) */
  import("./memory/signals/NLIClassifier.js")
    .then(m => m.preloadNLI())
    .catch(err => {
      logWarn("[Startup] NLI preload skipped:", err.message);
    });
}
