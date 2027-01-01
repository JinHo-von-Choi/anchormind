/**
 * Admin HTTP 라우트 핸들러 — UI, 이미지, REST API
 *
 * 작성자: 최진호
 * 작성일: 2026-03-15
 * 수정일: 2026-03-27 (5개 모듈 분할, 디스패처 축소)
 */

import fs     from "node:fs";
import path   from "node:path";
import os     from "node:os";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import zlib   from "node:zlib";
import { promisify } from "node:util";

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

import { validateAdminAccess, validateAdminOrigin, sendAdminDenied, safeErrorMessage, adminAuditActor, ADMIN_BASE, ADMIN_LOGIN_PAGE, ADMIN_LOGIN_PAGE_ERROR } from "./admin-auth.js";
import { handleAuthEntry, handleTotpEnroll, handleAuthLogout, enforceUserCsrf, adminUsersActive } from "./admin-user-auth.js";
import { resolveAdminPrincipal } from "./admin-principal.js";
import { authorizeAdminRoute, adminScopeOf, requireFullScope } from "./AdminAuthz.js";
import { scopedQuery, F_WORKSPACE_COLUMN } from "./ScopeFilter.js";
import { logAudit, maskAuditPath } from "../logging/audit.js";
import { recordAudit } from "../logging/audit-outbox.js";
import { outcomeForStatus } from "../logging/audit-event.js";
import { findAdminAuditAction, adminAuditEvent, takeAdminAuditNote } from "./admin-audit-actions.js";
import { ADMIN_ALLOWED_ORIGINS, ALLOWED_ORIGINS, frameOptionsMode } from "../config.js";
import { proxyHealthFlags, readRawBody } from "../http/helpers.js";
import { currentSwitchSummary } from "../../config/switches.js";
import { retentionSummary } from "../memory/consolidate/RetentionGuard.js";

import { dispatchAdminModuleHandlers } from "./admin-handler-registry.js";
import { buildMetricsSummary }        from "./admin-metrics.js";
/* validateMasterKey: 인증 로직은 admin-auth.js 미들웨어에서 처리 */
import { getSessionCounts }   from "../sessions.js";
import { getPrimaryPool, getPoolStats } from "../tools/db.js";
import { redisClient }        from "../redis.js";
import { getSearchMetrics }   from "../memory/signals/SearchMetrics.js";
import { loadStatsAggregates } from "./stats-aggregates.js";
import { logError, logWarn }  from "../logger.js";
import { recordAdminCspViolation } from "../metrics.js";
import { getSchedulerRegistry } from "../scheduler-registry.js";
import { getLastConsolidation } from "../scheduler.js";
import { deterministicOrderBy } from "../memory/read/DeterministicRanking.js";
import { SCHEMA } from "../memory/schema.js";
import { notWorkingMemoryRow } from "../memory/WorkingMemorySql.js";
import { queryScoped, ROW_SUBJECT } from "../tools/row-scope.js";
import { prepareAdminResponse } from "./admin-response.js";
import { noteIgnoredError } from "../ignored-errors.js";

/** 관리자 화면 CSP. 인라인 스크립트를 허용하지 않는다 */
const ADMIN_CSP_BASE = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'";

/**
 * 관리자 화면 CSP를 붙인다. 위반은 csp-report로 받아 memento_admin_csp_violation_total로 센다.
 * MEMENTO_FRAME_OPTIONS=deny면 frame-ancestors 'none'을 단다.
 *
 * @param {import("http").ServerResponse} res
 */
function setAdminCsp(res) {
  const frame = frameOptionsMode() === "deny" ? "; frame-ancestors 'none'" : "";
  res.setHeader("Content-Security-Policy", `${ADMIN_CSP_BASE}${frame}; report-uri ${ADMIN_BASE}/csp-report`);
}


/**
 * /stats의 healthFlags 조건을 평가한다.
 *
 * @param {{ redisStat: string, observability: object|null, poolStats: object|null }} sources
 * @returns {string[]}
 */
function evaluateHealthFlags({ redisStat, observability, poolStats }) {
  const flags = [];
  if (redisStat === "disconnected") flags.push("redis_disconnected");
  if (observability?.l1_miss_rate != null && observability.l1_miss_rate > 0.5) flags.push("high_l1_miss_rate");
  if (poolStats?.primary?.waitingCount > 0) flags.push("db_pool_pressure");
  return flags;
}

/**
 * 마스터 키가 아닌 요청이 콘솔 셸을 받는지 본다. 관리자 계정 경로가 켜져 있으면(스위치 on, 계정 1개 이상) 콘솔 셸을
 * 주고 로그인은 콘솔이 한다. 그 밖에는 마스터 키 로그인 페이지다. 판정에 실패하면 로그인 페이지다.
 *
 * @returns {Promise<boolean>}
 */
async function consoleShellForUsers() {
  try {
    return await adminUsersActive();
  } catch (err) {
    logError("[Admin] admin user state check failed:", err);
    return false;
  }
}

/**
 * GET /v1/internal/model/nothing (Admin UI)
 */
export async function handleAdminUi(req, res) {
  if (!validateAdminAccess(req) && !(await consoleShellForUsers())) {
    res.statusCode = 401;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    setAdminCsp(res);
    /** 로그인 폼 POST는 no-referrer 아래에서 Origin: null로 나가 Origin 허용 목록에 막히므로 같은 출처 한정으로 둔다 */
    res.setHeader("Referrer-Policy", "same-origin");
    const loginFailed = new URL(req.url || "/", "http://localhost").searchParams.get("error") === "1";
    res.end(loginFailed ? ADMIN_LOGIN_PAGE_ERROR : ADMIN_LOGIN_PAGE);
    return;
  }
  const shell = await optionalAsset(path.join(STATIC_BASE, "index.html"));
  if (!shell?.data.length) { res.statusCode = 404; res.end("Admin UI not found"); return; }
  const out = await renderAdminShell(shell.data.toString("utf8"));
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  setAdminCsp(res);
  res.setHeader("Cache-Control", "no-cache");
  res.end(out);
}

/** 관리 셸의 스타일시트 주소에 내용 해시를 붙여 배포 뒤 브라우저가 새 파일을 받게 한다 */
async function renderAdminShell(html) {
  const styles = ["admin-utilities.css", "admin.css", "settings.css"];
  const versions = await Promise.all(styles.map(readStyleVersion));
  let out = html;
  for (const [index, style] of styles.entries()) {
    const version = versions[index];
    if (version) out = out.replace(`/assets/${style}"`, `/assets/${style}?v=${version}"`);
  }
  return out;
}

/** 위반 보고에서 지표 라벨로 쓰는 지시문. 그 밖의 값은 other로 센다 */
const CSP_REPORT_DIRECTIVES = new Set([
  "script-src", "script-src-elem", "script-src-attr", "style-src", "style-src-elem", "style-src-attr",
  "img-src", "font-src", "connect-src", "default-src", "frame-ancestors", "form-action", "base-uri"
]);

/** 지시문별로 프로세스당 한 번만 경고한다 */
const cspReportWarned = new Set();

/**
 * 위반 보고 본문에서 지시문과 차단된 주소의 출처를 꺼낸다. report-uri 형식({"csp-report": {...}})과
 * Reporting API 배열 형식([{ body: {...} }])을 모두 읽는다.
 *
 * @param {string} raw
 * @returns {{ directive: string, blocked: string }[]}
 */
export function parseCspReport(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    if (!cspReportWarned.has("malformed")) {
      cspReportWarned.add("malformed");
      logWarn(`[Admin] CSP report body is not JSON (${err.name})`);
    }
    return [];
  }
  const bodies = Array.isArray(parsed) ? parsed.map(r => r?.body) : [parsed?.["csp-report"]];
  return bodies.filter(b => b && typeof b === "object").map((b) => {
    const directive = String(b["effective-directive"] ?? b.effectiveDirective ?? b["violated-directive"] ?? "").split(" ")[0];
    const blockedRaw = String(b["blocked-uri"] ?? b.blockedURL ?? "");
    const blocked    = URL.canParse(blockedRaw) ? new URL(blockedRaw).origin : blockedRaw.slice(0, 16);
    return { directive: CSP_REPORT_DIRECTIVES.has(directive) ? directive : "other", blocked };
  });
}

/**
 * POST /v1/internal/model/nothing/csp-report (관리자 화면 CSP 보고 정책의 위반 보고)
 * 본문은 16KB까지 읽는다. 지시문별 건수를 지표로 남기고, 처음 보는 지시문은 출처만 경고한다.
 */
export async function handleAdminCspReport(req, res) {
  let raw;
  try {
    raw = await readRawBody(req, 16 * 1024);
  } catch (err) {
    res.statusCode = err.statusCode === 413 ? 413 : 400;
    res.end();
    return;
  }
  for (const { directive, blocked } of parseCspReport(raw)) {
    recordAdminCspViolation(directive);
    if (cspReportWarned.has(directive)) continue;
    cspReportWarned.add(directive);
    logWarn(`[Admin] CSP report-only violation: directive=${directive} blocked=${blocked}`);
  }
  res.statusCode = 204;
  res.end();
}

/** 정적 자산 MIME 타입 허용 목록 */
const STATIC_MIME = {
  ".html": "text/html",
  ".css":  "text/css",
  ".js":   "application/javascript",
  ".svg":  "image/svg+xml",
  ".png":  "image/png",
  ".woff2": "font/woff2",
};

/** 정적 자산 기준 디렉토리 (프로젝트 루트/assets/admin) */
const STATIC_BASE = path.resolve(__dirname, "..", "..", "assets", "admin");
const staticAssets = new Map();

async function readStaticAsset(filename) {
  const stat = await fs.promises.stat(filename);
  if (!stat.isFile()) throw new Error("Admin asset is not a file");
  const signature = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  const cached = staticAssets.get(filename);
  if (cached?.signature === signature) return cached.asset;

  const asset = fs.promises.readFile(filename).then(data => ({
    data,
    version: createHash("sha256").update(data).digest("hex").slice(0, 32)
  }));
  const entry = { signature, asset };
  staticAssets.set(filename, entry);
  try {
    return await asset;
  } catch (error) {
    if (staticAssets.get(filename) === entry) staticAssets.delete(filename);
    throw error;
  }
}

/** 압축할 자산 형식과 최소 크기. 이미지는 이미 압축돼 있고, 1KB 아래는 압축 이득보다 헤더가 크다. */
const COMPRESSIBLE_MIME = new Set(["text/html", "text/css", "application/javascript", "image/svg+xml"]);
const COMPRESS_MIN_BYTES = 1024;
const ENCODERS = {
  br  : { suffix: "br", compress: promisify(zlib.brotliCompress), options: { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } } },
  gzip: { suffix: "gz", compress: promisify(zlib.gzip),           options: { level: 9 } }
};

/**
 * Accept-Encoding에서 쓸 압축을 고른다. br을 gzip보다 먼저 고르고, q=0으로 거절한 형식은 고르지 않는다.
 *
 * @param {string|undefined} header
 * @returns {"br"|"gzip"|null}
 */
export function pickEncoding(header) {
  const accepted = new Map();
  for (const part of String(header ?? "").split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (!name) continue;
    const q = params.map(p => p.trim()).find(p => p.startsWith("q="));
    accepted.set(name, q ? Number(q.slice(2)) : 1);
  }
  for (const enc of ["br", "gzip"]) {
    const q = accepted.get(enc) ?? accepted.get("*");
    if (q > 0) return enc;
  }
  return null;
}

/**
 * 자산의 압축본. 처음 요청될 때 만들어 자산 캐시 항목에 붙여 둔다. 파일이 바뀌면 자산 항목이 새로 만들어지므로
 * 압축본도 함께 새로 만든다.
 *
 * @param {{data: Buffer, encoded?: Object}} asset
 * @param {"br"|"gzip"} encoding
 * @returns {Promise<Buffer>}
 */
function encodedAsset(asset, encoding) {
  asset.encoded ??= {};
  const { compress, options } = ENCODERS[encoding];
  asset.encoded[encoding] ??= compress(asset.data, options).catch((err) => {
    delete asset.encoded[encoding];
    throw err;
  });
  return asset.encoded[encoding];
}

async function optionalAsset(filename) {
  try {
    return await readStaticAsset(filename);
  } catch {
    return null;
  }
}

const readStyleVersion = async name => (await optionalAsset(path.join(STATIC_BASE, name)))?.version;

/**
 * GET /v1/internal/model/nothing/assets/:file (Admin 정적 자산)
 * 허용된 확장자만 서빙, path traversal 차단
 */
export async function handleAdminStatic(req, res) {
  /* 정적 자산(CSS/JS/이미지)은 인증 면제 — 브라우저 리소스 요청에 Auth 헤더 없음 */
  /* path traversal + 확장자 화이트리스트로 보안 확보 */

  const url      = new URL(req.url || "/", "http://localhost");
  const relative = url.pathname.replace(`${ADMIN_BASE}/assets/`, "");
  const resolved = path.resolve(STATIC_BASE, relative);

  /* path traversal 차단: resolved 경로가 STATIC_BASE 내부인지 검증 */
  if (!resolved.startsWith(STATIC_BASE + path.sep) && resolved !== STATIC_BASE) {
    res.statusCode = 403;
    res.end("Forbidden");
    return;
  }

  const ext  = path.extname(resolved).toLowerCase();
  const mime = STATIC_MIME[ext];

  if (!mime) {
    res.statusCode = 404;
    res.end("Not found");
    return;
  }

  const asset = await optionalAsset(resolved);
  if (!asset) { res.statusCode = 404; res.end("Not found"); return; }
  const { version } = asset;
  const encoding = COMPRESSIBLE_MIME.has(mime) && asset.data.length >= COMPRESS_MIN_BYTES
    ? pickEncoding(req.headers?.["accept-encoding"])
    : null;
  /** 압축본은 바이트가 다르므로 ETag도 따로 붙인다 */
  const tag = encoding ? `"${version}-${ENCODERS[encoding].suffix}"` : `"${version}"`;
  res.setHeader("Content-Type", mime);
  res.setHeader("Vary", "Origin, Accept-Encoding");
  res.setHeader("ETag", tag);
  const originRestricted = ALLOWED_ORIGINS.size > 0;
  res.setHeader("Cache-Control", url.searchParams.get("v") === version
    ? `${originRestricted ? "private" : "public"}, max-age=31536000, immutable`
    : originRestricted ? "private, no-cache" : "no-cache");
  const tags = String(req.headers?.["if-none-match"] ?? "").split(",").map(value => value.trim());
  if (tags.some(value => value === "*" || value === tag || value === `W/${tag}`)) {
    res.statusCode = 304;
    res.end();
    return;
  }
  let body = asset.data;
  if (encoding) {
    try {
      body = await encodedAsset(asset, encoding);
      res.setHeader("Content-Encoding", encoding);
    } catch (err) {
      /** 압축에 실패하면 원본을 보낸다. ETag도 원본 것으로 되돌린다. */
      logWarn(`[Admin] asset compression failed (${encoding}): ${err.message}`);
      res.setHeader("ETag", `"${version}"`);
    }
  }
  res.statusCode = 200;
  res.end(body);
}


/**
 * 상태를 바꾸는 관리 요청(GET 제외)과 감사 행위를 선언한 GET(내보내기)을 응답 종료 시점에 기록한다.
 * 파일 감사 로그에 한 줄을 쓰고, 선언된 행위 이름(admin-audit-actions.js)으로 감사 이벤트를 남긴다.
 * 경로는 질의 문자열 없이 UUID 조각을 앞 8자로 줄여 남기고, 행위자는 서버가 확인한 값만 쓴다.
 */
function auditAdminRequest(req, res, url, principal) {
  const subPath = url.pathname.slice(ADMIN_BASE.length);
  if (req.method === "GET" && !findAdminAuditAction("GET", subPath)) return;
  const actor = adminAuditActor(req, principal);
  res.on("finish", () => {
    const maskedPath = maskAuditPath(subPath) || "/";
    logAudit(`admin ${req.method} ${maskedPath}`, {
      success: res.statusCode < 400,
      details: `status=${res.statusCode}`,
      actor
    }).catch((err) => logError("[Admin] audit write failed:", err));
    recordAudit(adminAuditEvent({
      method : req.method,
      subPath,
      maskedPath,
      status : res.statusCode,
      outcome: outcomeForStatus(res.statusCode),
      actor,
      note   : takeAdminAuditNote(res)
    }));
  });
}

/**
 * 요청 주체를 정한다. POST /auth/totp(공개, TOTP 등록 완료)는 여기서 처리한다. 주체가 없으면 401 또는 429,
 * 관리자 계정 세션의 비GET 요청이 CSRF 판정에 걸리면 403을 쓰고 null이다.
 *
 * @returns {Promise<object|null>}
 */
async function admitAdminRequest(req, res, url, subPath) {
  try {
    if (req.method === "POST" && url.pathname === `${ADMIN_BASE}/auth/totp`) {
      await handleTotpEnroll(req, res);
      return null;
    }
    const principal = await resolveAdminPrincipal(req, subPath);
    if (!principal) {
      sendAdminDenied(req, res);
      return null;
    }
    return enforceUserCsrf(req, res, principal) ? principal : null;
  } catch (err) {
    logError("[Admin] request admission failed:", err);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: "Internal error" }));
    return null;
  }
}

/** /stats의 retention 필드. 자동 정리가 꺼진 범위가 있거나 전역이 manual일 때만 싣는다(RetentionGuard). */
async function retentionStatsField() {
  const summary = await retentionSummary();
  return summary ? { retention: summary } : {};
}

function reportAdminFailure(res, requestId, subPath) {
  res.once?.("finish", () => {
    if (res.statusCode >= 500) logError("[Admin] server response error", null, {
      requestId, status: res.statusCode, path: maskAuditPath(subPath)
    });
  });
}

function applyAdminCors(req, res) {
  const origin = req.headers.origin;
  if (!origin || !ADMIN_ALLOWED_ORIGINS.has(String(origin))) return;
  res.setHeader("Access-Control-Allow-Origin", origin);
  if (res.appendHeader) res.appendHeader("Vary", "Origin");
  else res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Expose-Headers", "X-Request-ID");
}

/**
 * Admin REST API 라우터
 * 주체를 해석하고(admin-principal.js) 라우트 표의 요구 능력으로 판정한 뒤(AdminAuthz.authorizeAdminRoute)
 * 각 모듈 핸들러로 위임한다.
 */
export async function handleAdminApi(req, res) {
  const requestId = prepareAdminResponse(req, res);
  if (!validateAdminOrigin(req, res)) return;

  // 화이트리스트에 등록된 Origin만 반사한다. 미등록·서버 호출(Origin 없음)에는
  // ACAO를 설정하지 않아 브라우저 교차 출처 판독을 차단한다.
  applyAdminCors(req, res);
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  const url            = new URL(req.url || "/", "http://localhost");
  const subPath        = url.pathname.slice(ADMIN_BASE.length);
  reportAdminFailure(res, requestId, subPath);

  /** POST /auth */
  if (req.method === "POST" && url.pathname === `${ADMIN_BASE}/auth`) return handleAuthEntry(req, res);

  const principal = await admitAdminRequest(req, res, url, subPath);
  if (!principal) return;
  auditAdminRequest(req, res, url, principal);
  if (!authorizeAdminRoute(req, res, { principal, method: req.method, subPath, searchParams: url.searchParams })) return;

  /** GET /stats */
  if (req.method === "GET" && url.pathname === `${ADMIN_BASE}/stats`) {
    if (!requireFullScope(req, res)) return;
    try {
      const pool = getPrimaryPool();

      /** DB 집계는 범위별로 짧게 재사용한다(stats-aggregates.js). 검색 지표와 풀 상태는 매번 읽는다. */
      const [agg, smResult] = await Promise.all([
        loadStatsAggregates(pool, adminScopeOf(req)),
        getSearchMetrics().then(m => m?.getStats() ?? null).then((value) => ({ value }), () => ({ value: null }))
      ]);
      const { health, observability, pathPerformance, dbSizeBytes, schemaSizeBytes } = agg;
      const searchMetrics = smResult.value;
      const poolStats     = getPoolStats();
      const retention     = await retentionStatsField();

      const cpus   = os.cpus();
      const cpuPct = Math.min(100, Math.round((os.loadavg()[0] / cpus.length) * 100));
      const memPct = Math.round(((os.totalmem() - os.freemem()) / os.totalmem()) * 100);

      let diskPct = 0;
      try {
        const d = fs.statfsSync("/");
        diskPct = Math.round(((d.blocks - d.bfree) / d.blocks) * 100);
      } catch (err) { noteIgnoredError("admin.disk_usage", err); /* non-posix */ }

      const redisStat = (redisClient && redisClient.status === "ready")
        ? "connected" : "disconnected";

      const healthFlags = evaluateHealthFlags({ redisStat, observability, poolStats });

      res.statusCode = 200;
      res.end(JSON.stringify({
        fragments:      health.total,
        topTopics:      agg.topTopics,
        quality:        { verified: health.verified, total: health.live },
        sessions:       getSessionCounts().total,
        apiCallsToday:  agg.apiCallsToday,  toolCallsToday: agg.toolCallsToday,
        activeKeys:     agg.activeKeys,
        uptime:         Math.floor(process.uptime()),
        nodeVersion:    process.version,
        system:         { cpu: cpuPct, memory: memPct, disk: diskPct, dbSizeBytes, schemaSizeBytes },
        db:             "connected",
        redis:          redisStat,
        searchMetrics:   searchMetrics   ?? null,
        observability:   observability   ?? null,
        pathPerformance: pathPerformance ?? null,
        queues:          {
          embeddingBacklog: health.embeddingBacklog,
          qualityPending:   health.qualityPending
        },
        schedulerJobs:        getSchedulerRegistry().getAll(),
        lastConsolidation:    getLastConsolidation(),
        healthFlags:          [...healthFlags, ...proxyHealthFlags()],
        switches:             currentSwitchSummary(),
        ...retention
      }));
    } catch (err) {
      logError("[Admin] /stats error:", err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: safeErrorMessage(err) }));
    }
    return;
  }

  /** GET /activity */
  if (req.method === "GET" && url.pathname === `${ADMIN_BASE}/activity`) {
    try {
      const pool      = getPrimaryPool();
      const { rows }  = await queryScoped(pool, ...scopedQuery(F_WORKSPACE_COLUMN, adminScopeOf(req), (ws) => `
        SELECT f.id, f.topic, f.type, f.agent_id, f.key_id, f.created_at,
               LEFT(f.content, 80) AS preview,
               k.name              AS key_name,
               k.key_prefix
        FROM  ${SCHEMA}.fragments f
        LEFT JOIN ${SCHEMA}.api_keys k ON k.id = f.key_id WHERE ${notWorkingMemoryRow("f")} AND ${ws}
        ${deterministicOrderBy("", "f")}
        LIMIT 10
      `), ROW_SUBJECT.ADMIN);
      res.statusCode = 200;
      res.end(JSON.stringify(rows));
    } catch (err) {
      logError("[Admin] /activity error:", err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: safeErrorMessage(err) }));
    }
    return;
  }

  /** GET /metrics-summary */
  if (req.method === "GET" && url.pathname === `${ADMIN_BASE}/metrics-summary`) {
    try {
      const windowSec = parseInt(url.searchParams.get("windowSec") || "300", 10) || 300;
      const includeRaw = url.searchParams.get("include");
      const include    = includeRaw
        ? includeRaw.split(",").map(s => s.trim()).filter(Boolean)
        : ["cards", "tools", "errors"];

      const summary = await buildMetricsSummary({ windowSec, include });
      res.statusCode = 200;
      res.end(JSON.stringify(summary));
    } catch (err) {
      logError("[Admin] /metrics-summary error:", err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: safeErrorMessage(err) }));
    }
    return;
  }

  /** 인증 흐름 처리기는 라우트 레지스트리 밖에서 직접 처리한다. */
  if (await handleAuthLogout(req, res, url)) return;

  /** 모듈별 핸들러 위임 */
  if (await dispatchAdminModuleHandlers(req, res, url)) return;

  res.statusCode = 404;
  res.end(JSON.stringify({ error: "Not found" }));
}
