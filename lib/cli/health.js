/**
 * CLI health 서브커맨드 - 연결 상태 진단
 *
 * 작성자: 최진호
 * 작성일: 2026-03-28
 * 수정일: 2026-04-20 (usage export, --format table|json|csv)
 */
import pg from 'pg';
import http from 'node:http';
import {
  DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD,
  DB_CONN_TIMEOUT_MS, HEALTH_READY_DB_TIMEOUT_MS,
  REDIS_ENABLED, REDIS_HOST, REDIS_PORT, REDIS_PASSWORD,
  EMBEDDING_ENABLED, EMBEDDING_PROVIDER, EMBEDDING_DIMENSIONS,
  PORT, getConfigIssues,
} from '../config.js';
import { resolveFormat, renderTable, renderJson, renderCsv } from './_format.js';
import { listMigrationFiles, readMigrationInventory } from '../memory/admin/PendingMigrations.js';
import { inspectRuntimeRls } from '../memory/admin/RuntimeRls.js';

export const usage = [
  "Usage: memento-mcp health [options]",
  "",
  "Check connectivity to DB, Redis, embedding provider, and the running server.",
  "",
  "Options:",
  "  --format table|json|csv   Output format (default: table if TTY, json otherwise)",
  "  --json                    Shorthand for --format json",
  "  --strict                  Exit nonzero for failed checks, pending migrations or an unready server",
  "  --check-rls               Check the configured database role and row-level security",
  "  --remote <URL>            Read the remote server's health or readiness status",
  "",
  "Examples:",
  "  memento-mcp health",
  "  memento-mcp health --json",
  "  memento-mcp health --format csv",
].join("\n");

const SCHEMA = 'agent_memory';
const DB_CHECK_TIMEOUT_MS = 5_000;
const LOCAL_HEALTH_DEADLINE_MS = 12_000;

/**
 * DB 연결 상태 확인 + 응답 시간 측정
 */
async function checkDatabase(pool) {
  const t0 = Date.now();
  try {
    await pool.query('SELECT 1');
    return { status: 'OK', ms: Date.now() - t0 };
  } catch (err) {
    return { status: 'FAIL', error: err.message, ms: Date.now() - t0 };
  }
}

/**
 * Redis 연결 상태 확인
 * REDIS_ENABLED=false이면 DISABLED 반환 (실제 연결 시도 없음)
 */
async function checkRedis() {
  if (!REDIS_ENABLED) {
    return { status: 'DISABLED' };
  }

  const t0 = Date.now();
  let client;
  let connectionError;
  try {
    const Redis = (await import('ioredis')).default;
    client = new Redis({
      host: REDIS_HOST, port: REDIS_PORT, password: REDIS_PASSWORD || undefined, db: 0,
      lazyConnect: true, connectTimeout: 3000, commandTimeout: 3000, retryStrategy: () => null
    });
    client.on('error', err => { connectionError = err; });
    await client.connect();
    await client.ping();
    return { status: 'OK', ms: Date.now() - t0 };
  } catch (err) {
    return { status: 'FAIL', error: (connectionError ?? err).message, ms: Date.now() - t0 };
  } finally {
    client?.disconnect();
  }
}

/**
 * 임베딩 프로바이더 상태 (API 호출 없이 설정값만 보고)
 */
function checkEmbedding() {
  if (!EMBEDDING_ENABLED) {
    return { status: 'DISABLED' };
  }
  return { status: 'OK', provider: EMBEDDING_PROVIDER, dimensions: EMBEDDING_DIMENSIONS };
}

/**
 * 마이그레이션 적용 현황 조회
 */
async function checkMigrations(pool) {
  try {
    const { rows: applied } = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM ${SCHEMA}.schema_migrations`
    );

    const fs   = await import('node:fs');
    const path = await import('node:path');
    const dir  = path.join(import.meta.dirname, '..', 'memory', 'migrations');
    const total = fs.readdirSync(dir)
      .filter(f => f.startsWith('migration-') && f.endsWith('.sql'))
      .length;

    return { applied: applied[0].cnt, total };
  // 마이그레이션 표가 없다는 상태를 결과로 돌려준다
  } catch {
    return { applied: 0, total: '?', error: 'schema_migrations table not found' };
  }
}

async function checkMigrationInventory(pool) {
  const files = listMigrationFiles();
  try {
    const inventory = await readMigrationInventory(pool, files);
    return inventory
      ? { status: inventory.pending.length === 0 ? "OK" : "PENDING", ...inventory }
      : { status: "FAIL", applied: 0, total: files.length, pending: files, databaseOnly: [], error: "schema_migrations table not found" };
  } catch (err) {
    return { status: "UNVERIFIABLE", applied: null, total: files.length, error: err.code ?? "database_error" };
  }
}

/**
 * 서버 프로세스 상태 확인 (localhost:PORT/health HTTP GET)
 */
function checkServer() {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${PORT}/health`, { timeout: 2000 }, (res) => {
      res.on('end', () => resolve({ status: 'RUNNING', port: PORT }));
      res.on('error', () => resolve({ status: 'NOT RUNNING' }));
      res.resume();
    });

    req.on('error', () => {
      resolve({ status: 'NOT RUNNING' });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ status: 'NOT RUNNING' });
    });
  });
}

async function readHealth(target, timeoutMs) {
  const response = await fetch(target, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
  try {
    const body = await response.json();
    return { status: body?.status, reason: body?.reason, httpStatus: response.status };
  } catch {
    return { status: "invalid_response", httpStatus: response.status };
  }
}

const isReady = ({ status, httpStatus }) => httpStatus === 200 && status === "ready";

async function checkLocalReadiness() {
  try {
    const result = await readHealth(`http://127.0.0.1:${PORT}/health/ready`, HEALTH_READY_DB_TIMEOUT_MS + 1000);
    return isReady(result)
      ? { status: "RUNNING", port: PORT }
      : { status: "NOT READY", port: PORT, httpStatus: result.httpStatus };
  } catch {
    return { status: "NOT RUNNING" };
  }
}

async function remoteHealth(opts, remote, strict) {
  if (opts["check-rls"]) throw new Error("--check-rls requires a local database connection.");
  const target = new URL(remote);
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) {
    throw new Error("--remote must be an HTTP or HTTPS URL without credentials.");
  }
  const basePath = target.pathname.replace(/\/?$/, "").replace(/\/mcp$/, "");
  target.pathname = `${basePath}/health${strict ? "/ready" : ""}`;
  target.search = "";
  target.hash = "";
  const timeoutMs = opts.timeout === undefined ? 5_000 : Number(opts.timeout);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) {
    throw new Error("--timeout must be an integer from 1 to 300000.");
  }
  const probe = await readHealth(target, timeoutMs);
  const { status, reason, httpStatus } = probe;
  const allowed = strict ? ["ready", "not_ready"] : ["healthy", "degraded", "unhealthy"];
  if (!allowed.includes(status)) throw new Error("Remote server did not return a health status.");
  const result = {
    status,
    httpStatus,
    ...(["db_timeout", "db_error"].includes(reason) ? { reason } : {})
  };
  const format = resolveFormat(opts);
  const rows = [result];
  if (format === "json") console.log(renderJson(result));
  else if (format === "csv") console.log(renderCsv(rows, ["status", "httpStatus", "reason"]));
  else console.log(renderTable(rows, ["status", "httpStatus", "reason"]));
  if (strict && !isReady(probe)) process.exitCode = 1;
}

function healthRows({ database, redis, embedding, migrations, server, rls, configIssues }, strict) {
  function label(check) {
    if (check.status === "OK" && check.ms !== undefined) return `OK (${check.ms}ms)`;
    if (check.status === "FAIL") return `FAIL (${check.error})`;
    if (check.status === "RUNNING") return `RUNNING (port ${check.port})`;
    return check.status;
  }
  const migrationsLabel = strict
    ? `${migrations.status} (${migrations.applied ?? "?"}/${migrations.total} applied, ${migrations.pending?.length ?? "?"} pending, ${migrations.databaseOnly?.length ?? "?"} database-only)`
    : `${migrations.applied}/${migrations.total} applied`;
  return [
    { service: "Database", status: label(database), latencyMs: database.ms ?? "" },
    { service: "Redis", status: label(redis), latencyMs: redis.ms ?? "" },
    {
      service: "Embedding",
      status: embedding.status === "OK"
        ? `OK (${embedding.provider}, dim=${embedding.dimensions})`
        : embedding.status,
      latencyMs: ""
    },
    { service: "Migrations", status: migrationsLabel, latencyMs: "" },
    { service: "Server", status: label(server), latencyMs: "" },
    ...(rls ? [{ service: "Row security", status: rls.ok ? "OK" : "FAIL", latencyMs: "" }] : []),
    ...(configIssues ?? []).map(({ name, problem, used }) => ({
      service: "Config", status: problem === "removed" ? `${name}: removed, no longer read` : `${name}: ${problem} (using ${String(used)})`, latencyMs: ""
    }))
  ];
}

async function localHealth(opts, strict, checkRls) {
  const timeouts = {
    connectionTimeoutMillis: Math.min(DB_CONN_TIMEOUT_MS || DB_CHECK_TIMEOUT_MS, DB_CHECK_TIMEOUT_MS),
    statement_timeout: DB_CHECK_TIMEOUT_MS,
    query_timeout: DB_CHECK_TIMEOUT_MS + 250
  };
  const pool = new pg.Pool({
    host:     DB_HOST,
    port:     DB_PORT,
    database: DB_NAME,
    user:     DB_USER,
    password: DB_PASSWORD,
    ...(strict || checkRls ? timeouts : {}),
    max:      2,
  });

  try {
    const [db, redis, migrations, server, rls] = await Promise.all([
      checkDatabase(pool),
      checkRedis(),
      strict ? checkMigrationInventory(pool) : checkMigrations(pool),
      strict ? checkLocalReadiness() : checkServer(),
      checkRls ? inspectRuntimeRls(pool).catch(err => ({ ok: false, error: err.code ?? "database_error" })) : null,
    ]);

    const embedding = checkEmbedding();

    const results = { database: db, redis, embedding, migrations, server };
    if (strict && (db.status !== "OK" || redis.status === "FAIL" ||
                   migrations.status !== "OK" || server.status !== "RUNNING" || rls?.ok === false)) {
      process.exitCode = 1;
    }
    if (rls) results.rls = rls;
    /** 환경 변수 문제가 있을 때만 싣는다. 원본 값은 비밀일 수 있어 이름, 문제, 적용 값만 보인다. */
    const configIssues = getConfigIssues().map(({ name, problem, used }) => ({ name, problem, used }));
    if (configIssues.length > 0) results.configIssues = configIssues;

    const fmt = resolveFormat(opts);

    if (fmt === "json") {
      console.log(renderJson(results));
      return;
    }

    const tableRows = healthRows(results, strict);

    if (fmt === "csv") {
      console.log(renderCsv(tableRows, ["service", "status", "latencyMs"]));
      return;
    }

    console.log("Memento MCP Health Check");
    console.log(renderTable(tableRows, ["service", "status", "latencyMs"]));
  } finally {
    await pool.end();
  }
}

export default async function health(opts, defaults = {}) {
  const strict = opts.strict === true;
  const remote = opts.remote || defaults.remote;
  if (remote) return remoteHealth(opts, remote, strict);
  const checkRls = opts["check-rls"] === true;
  const checks = localHealth(opts, strict, checkRls);
  if (!strict && !checkRls) return checks;

  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("Local health checks timed out.")), LOCAL_HEALTH_DEADLINE_MS);
  });
  return Promise.race([checks, deadline]).finally(() => clearTimeout(timer));
}
