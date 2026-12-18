/**
 * CLI 공용: 여러 파편 작업의 미리보기, 실행, 출력
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 관리 콘솔과 같은 작업 엔진(lib/admin/jobs/)을 쓴다. --confirm이 없으면 미리보기만 하고, 실행한 작업은 관리 콘솔의
 * 작업 목록에 남아 거기서 되돌릴 수 있다.
 */

import { getPrimaryPool }               from "../tools/db.js";
import { SCHEMA }                       from "../memory/schema.js";
import { previewJob }                   from "../admin/jobs/job-plan.js";
import { startJob, runJob }             from "../admin/jobs/job-runner.js";
import { JobError, progressOf }         from "../admin/jobs/job-store.js";
import { AUDIT_TOPIC, buildAuditPayload } from "../logging/audit-event.js";
import { OUTBOX_INSERT_SQL }            from "../outbox/outbox-sql.js";
import { redisClient }                  from "../redis.js";
import { GroupCliError }                from "./group.js";

const ACTOR = "cli";

/**
 * 감사 이벤트를 outbox에 남긴다.
 *
 * @param {string} action
 * @param {string} keyId
 * @param {object} detail
 */
export async function recordCliAudit(action, keyId, detail) {
  const payload = buildAuditPayload({ action, actor: "system", target: { type: "api_key", id: keyId }, detail: { channel: "cli", ...detail } });
  await getPrimaryPool().query(OUTBOX_INSERT_SQL, [AUDIT_TOPIC, `api_key:${keyId}`, JSON.stringify(payload), 0]);
}

/** Redis 연결을 닫아 프로세스가 끝나게 한다. */
export async function closeRedisClient() {
  if (redisClient.status === "ready") await redisClient.quit().catch(() => redisClient.disconnect());
  else redisClient.disconnect?.();
}

const countLine = (label, counts) => {
  const parts = Object.entries(counts ?? {}).map(([name, n]) => `${name}=${n}`);
  return parts.length > 0 ? `${label}: ${parts.join(" ")}` : null;
};

const LIST_LABELS = Object.freeze({ gained: "newly readable by", lost: "no longer readable by" });

/** 미리보기 요약을 줄로 바꾼다. */
function previewLines({ summary }) {
  const { effects = {}, blockers = [] } = summary;
  return [
    `targets: ${summary.planned} of ${summary.total} selected (${summary.closed} already closed)`,
    countLine("actions", summary.actions),
    countLine("excluded", summary.excluded),
    countLine("conflicts", summary.conflicts),
    ...Object.entries(LIST_LABELS).map(([field, label]) =>
      (effects.readers?.[field]?.length ? `${label}: ${effects.readers[field].map((r) => r.name).join(", ")}` : null)),
    effects.linksCut       ? `links to cut: ${effects.linksCut}` : null,
    effects.linksNotCopied ? `links not copied: ${effects.linksNotCopied}` : null,
    effects.casesSplit     ? `cases split between the two keys: ${effects.casesSplit}` : null,
    effects.derived        ? `fragments derived from these that stay: ${effects.derived}` : null,
    effects.reconsolidations ? `reconsolidation history rows to delete: ${effects.reconsolidations}` : null,
    ...blockers.map((b) => `blocked: ${b.code} (${b.count})${b.workspaces ? ` ${b.workspaces.join(", ")}` : ""}`)
  ].filter(Boolean);
}

/**
 * 미리보기를 만들고 confirm이면 끝까지 실행한다.
 *
 * @param {{ kind: string, params: object, selection?: object }} input
 * @param {{ confirm: boolean, auditKey: string, auditAction?: string, auditDetail?: object, beforeStart?: () => Promise<void>,
 *           previewExtra?: (job: object) => string[] }} opts
 * @returns {Promise<{ text: string, data: object }>}
 */
export async function runCliJob(input, { confirm, auditKey, auditAction = "admin.memory.job_complete", auditDetail = {}, beforeStart, previewExtra }) {
  try {
    const job   = await previewJob(input, { actor: ACTOR });
    const lines = [...previewLines(job), ...(previewExtra?.(job) ?? [])];
    if (!confirm) {
      return { data: { applied: false, jobId: job.id, summary: job.summary }, text: [...lines, "Nothing changed. Run again with --confirm to apply."].join("\n") };
    }
    const nameOf = async (id) => (id
      ? (await getPrimaryPool().query(`SELECT name FROM ${SCHEMA}.api_keys WHERE id = $1`, [id])).rows[0]?.name : undefined);
    if (job.planned === 0 && !job.summary.effects?.reconsolidations) {
      return { data: { applied: false, jobId: job.id, summary: job.summary }, text: [...lines, "Nothing to do."].join("\n") };
    }
    if (job.summary.blockers?.length) throw new GroupCliError([...lines, "The job was not started."].join("\n"));
    await beforeStart?.();
    await startJob(job.id, { confirmCount: job.planned, confirmName: await nameOf(job.kind === "transfer" ? job.params.toKey : job.params.historyOfKey) }, { actor: ACTOR });
    const done     = await runJob(job.id);
    const progress = (await progressOf(getPrimaryPool(), [job.id])).get(job.id);
    await recordCliAudit(auditAction, auditKey, {
      jobId: job.id, kind: job.kind, planned: job.planned, done: progress.done, conflicts: progress.conflict, ...auditDetail
    });
    return {
      data: { applied: true, jobId: job.id, status: done.status, summary: job.summary, progress },
      text: [...lines, `job ${job.id}: ${done.status}, done=${progress.done} conflicts=${progress.conflict}`,
        done.status === "cleanup_pending" ? "Index cleanup is pending; a running server retries it every minute." : null].filter(Boolean).join("\n")
    };
  } catch (err) {
    if (err instanceof JobError) throw new GroupCliError(err.message);
    throw err;
  }
}
