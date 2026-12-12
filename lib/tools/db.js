/**
 * 도구: 데이터베이스 조회
 *
 * 작성자: 최진호
 * 작성일: 2026-01-30
 * 수정일: 2026-02-13 (연결 풀 최적화, Redis 캐싱)
 * 수정일: 2026-03-09 (DB 도구 핸들러/정의를 db-tools.js로 분리)
 * 수정일: 2026-04-27 (batch 전용 connection pool 분리)
 * 수정일: 2026-10-03 (잠금 문장을 앞세운 갱신 트랜잭션)
 */

import pg from "pg";
const { Pool } = pg;

import {
  DB_HOST,
  DB_PORT,
  DB_NAME,
  DB_USER,
  DB_PASSWORD,
  DB_MAX_CONNECTIONS,
  DB_MIN_CONNECTIONS,
  DB_IDLE_TIMEOUT_MS,
  DB_CONN_TIMEOUT_MS,
  DB_BACKGROUND_MAX_CONNECTIONS,
  DB_BACKGROUND_WAIT_MAX_MS,
  buildSearchPath,
  ensurePgvectorSchema,
  envInt,
  DEFAULT_DB_STATEMENT_TIMEOUT_MS, batchDatabaseUrl, vectorForceIndexMode
} from "../config.js";

import { logDebug, logInfo, logWarn, logError } from "../logger.js";
import { SCHEMA } from "../memory/schema.js";
import { BackgroundGate, gatePool } from "./pool-gate.js";
import { withLockRetry } from "./lock-retry.js";
import { globalRowScopeOf, keyScopeIdsOf, keyIdSetting } from "./key-scope-ids.js";
import { resolveRowAuthorization } from "./row-authorization.js";
import { ignoreError, noteIgnoredError } from "../ignored-errors.js";

/**
 * 새 연결에 search_path를 건다. 풀은 이 함수가 끝난 뒤에 연결을 넘기고, 실패하면 연결을 닫고 오류를 돌려준다.
 * 트랜잭션 밖에서 바로 보내는 질의(형태소 색인, 합성 질의 검색 등)도 `::vector`를 풀 수 있게 한다.
 * pgvector 스키마는 search_path에 넣어야 하므로 먼저 감지한다.
 *
 * @param {import("pg").Client} client
 */
async function setSessionSearchPath(client) {
  await ensurePgvectorSchema(client);
  await client.query(buildSearchPath(SCHEMA));
}

/** Primary DB 설정 */
const DB_CONFIG_PRIMARY = {
  host                   : DB_HOST,
  port                   : DB_PORT,
  database               : DB_NAME,
  user                   : DB_USER,
  password               : DB_PASSWORD,
  max                    : DB_MAX_CONNECTIONS,
  min                    : DB_MIN_CONNECTIONS,
  idleTimeoutMillis      : DB_IDLE_TIMEOUT_MS,
  connectionTimeoutMillis: DB_CONN_TIMEOUT_MS,
  /** min 만큼 남겨 둔 유휴 연결 때문에 pool을 닫지 않는 스크립트와 시험이 끝나지 않는 일을 막는다. 서버는 HTTP 리스너가 프로세스를 유지한다. */
  allowExitOnIdle        : true,
  onConnect              : setSessionSearchPath
};

/** 연결 풀 - Primary */
let poolPrimary = null;

/** 백그라운드 레인(스케줄러·워커)의 Primary 풀 점유 상한 게이트 */
const backgroundGate = new BackgroundGate({
  capacity : DB_BACKGROUND_MAX_CONNECTIONS,
  maxWaitMs: DB_BACKGROUND_WAIT_MAX_MS
});

function getPoolPrimary() {
  if (!poolPrimary) {
    backgroundGate.open();
    poolPrimary = gatePool(new Pool(DB_CONFIG_PRIMARY), backgroundGate);

    poolPrimary.on("error", (err) => {
      logError("[DB Pool Primary] Unexpected error: " + err.message, err);
    });

    poolPrimary.on("connect", (_client) => {
      logDebug(`[DB Pool Primary] Client connected (total: ${poolPrimary.totalCount}, idle: ${poolPrimary.idleCount})`);
    });

    logInfo(`[DB Pool Primary] Initialized with max ${DB_MAX_CONNECTIONS} connections (background cap ${DB_BACKGROUND_MAX_CONNECTIONS})`);
  }
  return poolPrimary;
}

/**
 * 외부 모듈에서 Primary 풀에 접근할 수 있도록 export
 */
export function getPrimaryPool() {
  return getPoolPrimary();
}

/** Batch 전용 연결 풀 싱글톤
 *
 * BatchRememberProcessor의 대용량 multi-row INSERT 트랜잭션이
 * Primary 풀 연결을 장시간 점유하여 동시 recall 요청이 starvation 되는 문제를 해소.
 * - max: primaryMax의 30% (최소 2) — batch 작업이 전체 풀을 독점 방지
 * - BATCH_DATABASE_URL env가 설정된 경우 별도 DB 인스턴스로 라우팅
 * - application_name='memento-mcp:batch': pg_stat_activity 분리 모니터링
 *
 * 쓰는 곳은 BatchRememberProcessor 하나이고(_getPool), 트랜잭션마다 SET LOCAL search_path를 건다.
 * 그래서 이 풀은 연결할 때 search_path를 걸지 않는다.
 */
let poolBatch = null;

export function getBatchPool() {
  if (!poolBatch) {
    const primaryMax = DB_MAX_CONNECTIONS;
    const batchMax   = Math.max(2, Math.floor(primaryMax * 0.3));

    /** BATCH_DATABASE_URL이 있으면 별도 DB로 라우팅, 없으면 동일 DB 사용 */
    const batchUrl = batchDatabaseUrl();

    const batchConfig = batchUrl
      ? {
          connectionString       : batchUrl,
          max                    : batchMax,
          idleTimeoutMillis      : DB_IDLE_TIMEOUT_MS,
          connectionTimeoutMillis: DB_CONN_TIMEOUT_MS,
          application_name       : "memento-mcp:batch"
        }
      : {
          host                   : DB_HOST,
          port                   : DB_PORT,
          database               : DB_NAME,
          user                   : DB_USER,
          password               : DB_PASSWORD,
          max                    : batchMax,
          idleTimeoutMillis      : DB_IDLE_TIMEOUT_MS,
          connectionTimeoutMillis: DB_CONN_TIMEOUT_MS,
          application_name       : "memento-mcp:batch"
        };

    poolBatch = new Pool(batchConfig);

    poolBatch.on("error", (err) => {
      logError("[DB Pool Batch] Unexpected error: " + err.message, err);
    });

    poolBatch.on("connect", (_client) => {
      logDebug(`[DB Pool Batch] Client connected (total: ${poolBatch.totalCount}, idle: ${poolBatch.idleCount})`);
    });

    logInfo(`[DB Pool Batch] Initialized with max ${batchMax} connections (${batchUrl ? "BATCH_DATABASE_URL" : "primary DB"})`);
  }
  return poolBatch;
}

function getPool() {
  return getPoolPrimary();
}

/**
 * Graceful shutdown - 모든 연결 종료
 */
/** 종료 시 풀 하나가 빌려 간 연결의 반환을 기다리는 최대 시간 */
export const POOL_END_TIMEOUT_MS = 5_000;

/**
 * pool.end()를 시한 안에서 기다린다. pool.end()는 빌려 간 연결이 모두 반환될 때까지 끝나지 않으므로,
 * 반환되지 않는 연결이 있으면 시한 뒤 남은 연결 수를 남기고 넘어간다(프로세스 종료가 나머지를 닫는다).
 *
 * @param {{end: () => Promise<void>, totalCount?: number, idleCount?: number}} pool
 * @param {string} label
 * @param {number} [timeoutMs]
 * @returns {Promise<boolean>} 시한 안에 닫혔으면 true
 */
export async function endPoolWithin(pool, label, timeoutMs = POOL_END_TIMEOUT_MS) {
  let timer;
  const timedOut = new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); });
  const closed   = await Promise.race([pool.end().then(() => true), timedOut]);
  clearTimeout(timer);
  if (closed) {
    logInfo(`[DB Pool ${label}] All connections closed`);
  } else {
    const inUse = (pool.totalCount ?? 0) - (pool.idleCount ?? 0);
    logWarn(`[DB Pool ${label}] ${inUse} checked-out connection(s) not released within ${timeoutMs}ms; continuing shutdown`);
  }
  return closed;
}

export async function shutdownPool() {
  if (poolPrimary) {
    logInfo("[DB Pool Primary] Closing all connections...");
    backgroundGate.close();
    await endPoolWithin(poolPrimary, "Primary");
    poolPrimary = null;
  }
  if (poolBatch) {
    logInfo("[DB Pool Batch] Closing all connections...");
    await endPoolWithin(poolBatch, "Batch");
    poolBatch = null;
  }
}

/**
 * 연결 풀 상태 조회
 */
export function getPoolStats() {
  const stats = {
    primary   : { totalCount: 0, idleCount: 0, waitingCount: 0 },
    background: { active: backgroundGate.active, waiting: backgroundGate.waiting, capacity: backgroundGate.capacity },
    batch     : { totalCount: 0, idleCount: 0, waitingCount: 0 },
    totalCount: 0
  };

  if (poolPrimary) {
    stats.primary = {
      totalCount  : poolPrimary.totalCount,
      idleCount   : poolPrimary.idleCount,
      waitingCount: poolPrimary.waitingCount
    };
    stats.totalCount += poolPrimary.totalCount;
  }

  if (poolBatch) {
    stats.batch = {
      totalCount  : poolBatch.totalCount,
      idleCount   : poolBatch.idleCount,
      waitingCount: poolBatch.waitingCount
    };
    stats.totalCount += poolBatch.totalCount;
  }

  return stats;
}


/**
 * 에이전트 컨텍스트 + 벡터 타입 지원 쿼리 (agent_memory 전용)
 *
 * 트랜잭션 설정(에이전트, 키, 시간 상한, 벡터 탐색 폭)은 set_config 한 문장으로 바인딩해 건다
 * (transactionSettings). 에이전트·키 값은 정책이 비교하는 값과 같도록 [^a-zA-Z0-9_\-]를 지운 값을 쓴다.
 *
 * opts.lock 을 주면 같은 트랜잭션에서 잠금 문장을 먼저 실행한다. 잠금 문장은 id 열을
 * 돌려주는 `SELECT id ... ORDER BY id FOR NO KEY UPDATE`(삭제는 FOR UPDATE)이고, sql 은
 * 잠근 id 배열을 $1 로, params 를 $2 부터 받는다. 잠근 행이 없으면 sql 을 실행하지 않는다.
 * 갱신 문장은 잠금이 끝난 뒤의 스냅숏으로 실행되므로 이미 잠근 최신 행 버전만 다루고
 * 다른 트랜잭션을 기다리지 않는다. 트랜잭션 전체는 lock.operation 이름으로
 * withLockRetry 를 거친다. 결과의 lockedIds 는 잠근 id 목록(id 오름차순)이다.
 * lock.lockTimeoutMs 를 주면 잠금 문장 앞에서 그 트랜잭션의 lock_timeout 을 건다.
 *
 * @param {string} agentId
 * @param {string} sql
 * @param {Array}  [params]
 * @param {Object|string} [opts]
 * @param {{operation: string, sql: string, params?: Array, lockTimeoutMs?: number}} [opts.lock]
 * @param {number} [opts.statementTimeoutMs] 이 트랜잭션의 statement_timeout(ms, 양의 정수일 때만)
 * @returns {Promise<import("pg").QueryResult & {lockedIds?: string[]}>}
 */
export async function queryWithAgentVector(agentId, sql, params = [], opts = {}) {
  const lock = typeof opts === "object" && opts !== null ? opts.lock : undefined;
  /** 키 격리 절이 바인딩 배열에 적은 키 목록을 행 수준 보안 설정(app.current_key_ids)으로 넘긴다 */
  const keyIds = [...(keyScopeIdsOf(params) ?? []), ...(keyScopeIdsOf(lock?.params) ?? [])];
  const globalScope = globalRowScopeOf(params) || globalRowScopeOf(lock?.params);
  const txOpts = keyIds.length === 0 && !globalScope ? opts
    : { ...(typeof opts === "object" && opts !== null ? opts : {}), ...(keyIds.length ? { keyIds } : {}), globalScope };
  if (!lock) {
    return runAgentTransaction(agentId, txOpts, client => client.query(sql, params));
  }
  return withLockRetry(lock.operation, () => runAgentTransaction(agentId, txOpts, async (client) => {
    if (lock.lockTimeoutMs > 0) await client.query(`SET LOCAL lock_timeout = ${Math.floor(lock.lockTimeoutMs)}`);
    const locked = await client.query(lock.sql, lock.params ?? []);
    const ids    = locked.rows.map(r => r.id);
    if (ids.length === 0) return { rows: [], rowCount: 0, lockedIds: ids };
    const result     = await client.query(sql, [ids, ...params]);
    result.lockedIds = ids;
    return result;
  }));
}

/**
 * 에이전트 트랜잭션에 거는 설정 목록([이름, 값]). 값은 모두 문자열이다.
 *
 * - app.current_agent_id, app.current_key_id, app.current_key_ids: 행 수준 보안 정책이 읽는 에이전트와 키 범위.
 *   app.current_key_ids는 질의의 키 격리 절이 넣은 키 목록(opts.keyIds, 쉼표로 잇는다)이다. 키를 주지 않으면 빈
 *   문자열이고, 정책은 빈 값을 "키 범위 없음"으로 읽어 agent_id만 본다.
 * - statement_timeout: 사용자 요청 경로의 질의 시간 상한. 폭주하는 질의 하나가 커넥션을 무기한 점유하면
 *   풀이 마르고 실패가 번진다. 통합·정리·백필처럼 오래 도는 작업은 system 또는 admin 에이전트로 들어오며
 *   상한을 걸지 않는다(상한이 배치를 끊으면 부분 적용 상태가 남는다). 호출자가 opts.statementTimeoutMs를
 *   주면 그 값이 우선한다(본문 어휘 채널 등).
 * - hnsw.ef_search: 벡터 질의의 탐색 폭.
 * - 벡터 검색 전용 planner 힌트(opts.forceVectorIndex): seqscan과 bitmapscan을 끄고 HNSW 반복 탐색을 켠다.
 *   valid_to/agent_id 필터가 붙으면 planner가 HNSW 대신 b-tree bitmap scan으로 새기 때문이다(308ms→7ms).
 *   이 함수는 GC/CTE/DML 같은 비벡터 질의도 거치므로 호출자가 요청할 때만 건다.
 *
 * @param {string}        safeAgent
 * @param {Object|string} opts queryWithAgentVector 의 opts
 * @returns {Array<[string, string]>}
 */
export function transactionSettings(safeAgent, opts) {
  const o         = typeof opts === "object" && opts !== null ? opts : {};
  const safeKeyId = cleanScopeKey(o.keyId);
  const safeIds   = keyIdSetting(o.keyIds);
  const scope = resolveRowAuthorization({
    subject: safeAgent, implicitSubject: true, keyId: safeKeyId, hasKeys: !!safeIds, global: o.globalScope === true
  });
  const settings = [
    ["app.current_agent_id", safeAgent],
    ["app.current_key_id", safeKeyId],
    ["app.current_key_ids", safeIds],
    ["app.row_scope_kind", scope.kind]
  ];
  if (scope.fallbackKeyId) settings.push(["app.row_scope_key", cleanScopeKey(scope.fallbackKeyId)]);

  if (safeAgent !== "system" && safeAgent !== "admin") {
    const stmtTimeout = envInt("DB_STATEMENT_TIMEOUT_MS", DEFAULT_DB_STATEMENT_TIMEOUT_MS, { min: 0 });
    if (stmtTimeout > 0) settings.push(["statement_timeout", String(Math.floor(stmtTimeout))]);
  }
  if (Number.isInteger(o.statementTimeoutMs) && o.statementTimeoutMs > 0) {
    settings.push(["statement_timeout", String(o.statementTimeoutMs)]);
  }
  settings.push(["hnsw.ef_search", "80"]);
  if (o.forceVectorIndex && vectorForceIndexMode() === "on") {
    settings.push(["enable_seqscan", "off"], ["enable_bitmapscan", "off"], ["hnsw.iterative_scan", "relaxed_order"]);
  }
  return settings;
}

const cleanScopeKey = key => key == null ? "" : String(key).replace(/[^a-zA-Z0-9_-]/g, "");

/**
 * 트랜잭션 설정을 문장 하나로 건다. set_config(..., true)는 SET LOCAL과 같이 트랜잭션이 끝나면 풀리고,
 * 값을 바인딩으로 받는다. 같은 이름이 두 번 오면 뒤의 값이 남는다.
 *
 * @param {import("pg").PoolClient} client
 * @param {Array<[string, string]>} settings
 */
async function applyLocalSettings(client, settings) {
  const params = [];
  const calls  = settings.map(([name, value]) => `set_config($${params.push(name)}, $${params.push(value)}, true)`);
  await client.query(`SELECT ${calls.join(", ")}`, params);
}

/**
 * 에이전트 컨텍스트를 설정한 트랜잭션 하나에서 body(client)를 실행하고 커밋한다.
 * 실패하면 되돌리고 오류를 그대로 던진다.
 *
 * @template T
 * @param {string} agentId
 * @param {Object|string} opts queryWithAgentVector 의 opts
 * @param {(client: import("pg").PoolClient) => Promise<T>} body
 * @returns {Promise<T>}
 */
async function runAgentTransaction(agentId, opts, body) {
  const pool      = getPool();
  const client    = await pool.connect();
  const safeAgent = String(agentId || "default").replace(/[^a-zA-Z0-9_-]/g, "");
  try {
    /** search_path는 연결을 만들 때 걸었다(setSessionSearchPath) */
    await client.query("BEGIN");
    await applyLocalSettings(client, transactionSettings(safeAgent, opts));
    const result = await body(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    // ROLLBACK 실패만 무시하고 원래 오류를 다시 던진다
    await client.query("ROLLBACK").catch(ignoreError("db.rollback"));
    throw err;
  } finally {
    client.release();
  }
}

/**
 * BEGIN/COMMIT/ROLLBACK/release 보일러플레이트를 캡슐화한 트랜잭션 실행기.
 *
 * @param {import("pg").Pool} pool
 * @param {(client: import("pg").PoolClient) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch (err) { noteIgnoredError("db.rollback", err); /* 원 에러 보존 */ }
    throw err;
  } finally {
    client.release();
  }
}
