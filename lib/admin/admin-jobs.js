/**
 * Admin: 여러 파편 작업, workspace 정리, workspace가 다른 링크
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 *   POST /memory/jobs/preview         대상을 확정해 미리보기를 만든다. 파편은 바꾸지 않는다
 *   GET  /memory/jobs                 작업 목록(status, key_id, limit)
 *   GET  /memory/jobs/:id             작업 하나와 진행 수
 *   GET  /memory/jobs/:id/items       대상 파편(state, limit, offset). 본문은 앞부분만 싣는다
 *   POST /memory/jobs/:id/apply       실행한다. confirmCount, confirmName으로 확인한다. 처리는 뒤에서 이어진다(202)
 *   POST /memory/jobs/:id/pause       지금 묶음까지 처리하고 멈춘다
 *   POST /memory/jobs/:id/resume      멈췄거나 실패한 작업을 잇는다
 *   POST /memory/jobs/:id/rollback    되돌린다
 *   GET  /memory/cross-links          workspace나 소유자가 다른 파편을 잇는 링크(between=workspace|owner, key_id, workspace, limit, offset)
 *   GET  /memory/orphaned-keys        없는 키를 가리키는 파편의 키별 수
 *   GET  /keys/:id/workspaces         키의 workspace별 파편 수와 상태. :id가 master면 마스터 파편이다
 *   GET  /keys/:id/workspace-moves    세션으로 추정한 옮길 workspace(from, 없으면 전역)
 *   GET  /keys/:id/memory-usage       키에 남은 기억의 수와 최근에 읽은 다른 키
 *
 * 작업은 여러 키와 workspace의 파편을 함께 다루므로 모든 라우트가 전체 범위를 요구한다. 라우트 표의 능력 말고도 작업
 * 종류마다 필요한 능력(job-kinds.js의 caps)을 미리보기, 실행, 재개, 되돌리기 때마다 검사한다.
 */

import { readJsonBody }                          from "../utils.js";
import { logError }                              from "../logger.js";
import { getPrimaryPool }                        from "../tools/db.js";
import { recordAudit }                           from "../logging/audit-outbox.js";
import { adminAuditActor, safeErrorMessage, ADMIN_BASE } from "./admin-auth.js";
import { adminPrincipalOf, decide, requireFullScope } from "./AdminAuthz.js";
import { noteAdminAudit }                        from "./admin-audit-actions.js";
import { workspaceOverview, suggestMoves, keyMemoryUsage, orphanedKeys } from "./workspace-overview.js";
import { JobError, listJobs, listJobItems, progressOf, readJob, JOB_LIST_MAX } from "./jobs/job-store.js";
import { jobKind }                               from "./jobs/job-kinds.js";
import { listCrossWorkspaceLinks }               from "./jobs/job-links.js";
import { previewJob }                            from "./jobs/job-plan.js";
import { startJob, pauseJob, resumeJob, rollbackJob, runInBackground } from "./jobs/job-runner.js";

const UUID_RE        = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ITEM_STATES    = Object.freeze(["planned", "excluded", "conflict", "done", "undone", "undo_conflict", "related"]);
const ITEMS_MAX      = 200;

function send(res, status, body) {
  res.statusCode = status;
  res.end(JSON.stringify(body));
}

/** 처리기 오류를 응답으로 쓴다. */
function sendError(res, err, context) {
  if (err instanceof JobError) return send(res, err.status, { error: err.message, code: err.code, ...err.detail });
  if (err.statusCode === 413)  return send(res, 413, { error: "Payload too large" });
  logError(`[Admin] ${context} error:`, err);
  return send(res, 500, { error: safeErrorMessage(err) });
}

/** 작업 종류가 요구하는 능력을 모두 가졌는지 본다. 없으면 던진다. */
function requireKindCaps(req, kindName) {
  const principal = adminPrincipalOf(req);
  for (const cap of ["mem.bulk", ...jobKind(kindName).caps]) {
    if (!decide(principal, cap).allowed) throw new JobError("forbidden", `capability required: ${cap}`, 403, { capability: cap });
  }
}

/** 작업을 시작하거나 되돌린 사람. 표시용이며 이름 대신 주체와 세션 앞자리를 남긴다. */
function actorLabel(req) {
  const actor = adminAuditActor(req, adminPrincipalOf(req));
  return [actor.keyId ?? actor.name ?? "admin", actor.sessionId].filter(Boolean).join(":");
}

const auditCounts = (job, progress) => ({
  jobId: job.id, kind: job.kind, planned: job.planned,
  ...(progress ? { done: progress.done, conflicts: progress.conflict, undone: progress.undone, undoConflicts: progress.undo_conflict } : {})
});

/**
 * 작업이 끝났을 때 감사 기록을 남긴다. 서버가 다시 떠서 이어 처리한 작업은 시작한 사람을 알 수 없어 system으로 남는다.
 *
 * @param {object} [actor]
 * @returns {(job: object) => Promise<void>}
 */
export function jobFinishRecorder(actor = "system") {
  return async (job) => {
    const progress = (await progressOf(getPrimaryPool(), [job.id])).get(job.id);
    recordAudit({
      action : job.status === "rolled_back" ? "admin.memory.job_rollback_complete" : "admin.memory.job_complete",
      outcome: "success", actor, target: { type: "admin_job", id: job.id }, detail: auditCounts(job, progress)
    });
  };
}

const withProgress = async (job) => ({ ...job, progress: (await progressOf(getPrimaryPool(), [job.id])).get(job.id) });

async function previewHandler(req, res) {
  const body = await readJsonBody(req);
  requireKindCaps(req, body?.kind);
  const job  = await previewJob({ kind: body.kind, params: body.params, selection: body.selection }, { actor: actorLabel(req) });
  noteAdminAudit(res, { targetId: job.id, detail: auditCounts(job) });
  send(res, 201, await withProgress(job));
}

async function listHandler(req, res, _m, url) {
  const limit  = Number(url.searchParams.get("limit") ?? 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > JOB_LIST_MAX) {
    throw new JobError("invalid_limit", `limit must be an integer from 1 to ${JOB_LIST_MAX}`, 400, { field: "limit" });
  }
  const status = url.searchParams.get("status");
  send(res, 200, { jobs: await listJobs(getPrimaryPool(), {
    limit, statuses: status ? status.split(",") : null, keyId: url.searchParams.get("key_id") || null
  }) });
}

/** 경로의 작업을 읽는다. 없으면 던진다. */
async function jobOf(id) {
  const job = UUID_RE.test(id) ? await readJob(getPrimaryPool(), id) : null;
  if (!job) throw new JobError("job_not_found", "job not found", 404);
  return job;
}

async function getHandler(req, res, m) {
  send(res, 200, await withProgress(await jobOf(m[1])));
}

async function itemsHandler(req, res, m, url) {
  const job    = await jobOf(m[1]);
  const state  = url.searchParams.get("state") ?? "planned";
  const limit  = Math.min(Math.max(1, Number(url.searchParams.get("limit")) || 50), ITEMS_MAX);
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
  if (!ITEM_STATES.includes(state)) {
    throw new JobError("invalid_state", `state must be one of ${ITEM_STATES.join(", ")}`, 400, { field: "state" });
  }
  const items = await listJobItems(getPrimaryPool(), job.id, { state, limit, offset });
  send(res, 200, { items, limit, offset });
}

/** 실행과 재개, 되돌리기의 공통 흐름: 능력 검사, 상태 변경, 백그라운드 처리, 202 응답 */
function runningHandler(change) {
  return async (req, res, m) => {
    const job   = await jobOf(m[1]);
    requireKindCaps(req, job.kind);
    const body  = await readJsonBody(req);
    const actor = actorLabel(req);
    const next  = await change(job.id, body ?? {}, actor);
    noteAdminAudit(res, { targetId: job.id, detail: auditCounts(next) });
    void runInBackground(job.id, { onFinish: jobFinishRecorder(adminAuditActor(req, adminPrincipalOf(req))) });
    send(res, 202, await withProgress(next));
  };
}

const applyHandler    = runningHandler((id, body, actor) => startJob(id, body, { actor }));
const resumeHandler   = runningHandler((id, _body, actor) => resumeJob(id, { actor }));
const rollbackHandler = runningHandler((id, _body, actor) => rollbackJob(id, { actor }));

async function pauseHandler(req, res, m) {
  const job = await jobOf(m[1]);
  requireKindCaps(req, job.kind);
  const next = await pauseJob(job.id);
  noteAdminAudit(res, { targetId: job.id, detail: auditCounts(next) });
  send(res, 200, await withProgress(next));
}

async function crossLinksHandler(req, res, _m, url) {
  const limit  = Math.min(Math.max(1, Number(url.searchParams.get("limit")) || 50), ITEMS_MAX);
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
  send(res, 200, await listCrossWorkspaceLinks(getPrimaryPool(), {
    between: url.searchParams.get("between") || undefined,
    key_id: url.searchParams.get("key_id") || undefined, workspace: url.searchParams.get("workspace") || undefined, limit, offset
  }));
}

const orphansHandler = async (req, res) => send(res, 200, { keys: await orphanedKeys() });
const workspacesHandler = async (req, res, m) => send(res, 200, await workspaceOverview(m[1]));
const movesHandler   = async (req, res, m, url) => send(res, 200, await suggestMoves(m[1], url.searchParams.get("from") || null));
const usageHandler   = async (req, res, m) => send(res, 200, await keyMemoryUsage(m[1]));

const exact = (path) => (pathname) => (pathname === path ? [] : null);
const regex = (re)   => (pathname) => pathname.match(re);

export const JOB_ROUTES = Object.freeze([
  { method: "POST", match: exact(`${ADMIN_BASE}/memory/jobs/preview`),                        handler: previewHandler },
  { method: "GET",  match: exact(`${ADMIN_BASE}/memory/jobs`),                                handler: listHandler },
  { method: "GET",  match: regex(new RegExp(`^${ADMIN_BASE}/memory/jobs/([^/]+)$`)),          handler: getHandler },
  { method: "GET",  match: regex(new RegExp(`^${ADMIN_BASE}/memory/jobs/([^/]+)/items$`)),    handler: itemsHandler },
  { method: "POST", match: regex(new RegExp(`^${ADMIN_BASE}/memory/jobs/([^/]+)/apply$`)),    handler: applyHandler },
  { method: "POST", match: regex(new RegExp(`^${ADMIN_BASE}/memory/jobs/([^/]+)/pause$`)),    handler: pauseHandler },
  { method: "POST", match: regex(new RegExp(`^${ADMIN_BASE}/memory/jobs/([^/]+)/resume$`)),   handler: resumeHandler },
  { method: "POST", match: regex(new RegExp(`^${ADMIN_BASE}/memory/jobs/([^/]+)/rollback$`)), handler: rollbackHandler },
  { method: "GET",  match: exact(`${ADMIN_BASE}/memory/cross-links`),                         handler: crossLinksHandler },
  { method: "GET",  match: exact(`${ADMIN_BASE}/memory/orphaned-keys`),                       handler: orphansHandler },
  { method: "GET",  match: regex(new RegExp(`^${ADMIN_BASE}/keys/([^/]+)/workspaces$`)),      handler: workspacesHandler },
  { method: "GET",  match: regex(new RegExp(`^${ADMIN_BASE}/keys/([^/]+)/workspace-moves$`)), handler: movesHandler },
  { method: "GET",  match: regex(new RegExp(`^${ADMIN_BASE}/keys/([^/]+)/memory-usage$`)),    handler: usageHandler }
]);

/**
 * 이 모듈의 라우트를 찾아 처리한다.
 *
 * @returns {Promise<boolean>} 처리 여부
 */
export async function handleJobs(req, res, url) {
  for (const route of JOB_ROUTES) {
    if (req.method !== route.method) continue;
    const m = route.match(url.pathname);
    if (!m) continue;
    if (!requireFullScope(req, res)) return true;
    try {
      await route.handler(req, res, m, url);
    } catch (err) {
      sendError(res, err, url.pathname.slice(ADMIN_BASE.length));
    }
    return true;
  }
  return false;
}
