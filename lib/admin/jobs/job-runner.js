/**
 * 작업 실행기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 항목을 BATCH_SIZE건씩 한 트랜잭션으로 처리하고 결과를 같은 트랜잭션에 적는다. 서버가 멈췄다가 다시 떠도 처리하지 않은
 * 항목부터 이어진다. 작업마다 세션 advisory lock을 잡으므로 같은 작업을 두 프로세스가 함께 돌리지 않는다.
 *
 * Redis 색인과 캐시는 묶음을 커밋한 뒤 정리하고, 끝난 항목에 cleaned를 적는다. 정리가 실패하면 DB 처리는 계속하고
 * 작업을 cleanup_pending으로 남겨 정리만 다시 한다.
 */

import { getPrimaryPool }               from "../../tools/db.js";
import { withOwnerClient }              from "../../tools/db-owner.js";
import { beginScoped, queryScoped, ROW_SUBJECT } from "../../tools/row-scope.js";
import { logInfo, logWarn }             from "../../logger.js";
import { trashRetentionDays }           from "../../config.js";
import { SCHEMA, DEINDEX_COLUMNS }      from "../../memory/schema.js";
import { getFragmentIndex, deindexRows, reindexRows } from "../../memory/FragmentIndex.js";
import { cleanupDeletedRows }           from "../../memory/write/DeleteCleanup.js";
import { invalidateKeyCachesLocally, broadcastKeyInvalidation } from "../../keys/invalidation.js";
import { EXTRA_ACTIONS, JobError, readJob, moveStatus, patchSummary, purgeStalePreviews } from "./job-store.js";
import { jobKind }                      from "./job-kinds.js";
import { applyBatch, undoBatch }        from "./job-batch.js";
import { finalizeJob, undoFinalize }    from "./job-finalize.js";
import { transactionTime, utcText }     from "./job-rows.js";

/** 한 트랜잭션이 처리하는 항목 수 */
export const BATCH_SIZE = 200;

/** 이 수를 넘는 작업은 실행할 때 건수를 확인받는다 */
export const CONFIRM_OVER = 100;

/** 묶음 하나를 시도하는 횟수와 다시 시도할 오류(유일 색인 충돌, 직렬화 실패, 교착, 잠금 대기 초과) */
const BATCH_ATTEMPTS = 3;
const RETRYABLE      = new Set(["23505", "40001", "40P01", "55P03"]);

/** 작업 잠금의 해시 시드. 가져오기 작업의 시드와 겹치지 않는다. */
const LOCK_SEED = 9612018;

const ADMIN_ACTOR = "admin";

/** 이 프로세스가 돌리고 있는 작업. 끝나면 스스로 빠진다. */
const running = new Map();

/** 트랜잭션 안에서 work를 실행한다. */
async function inTransaction(pool, client, work) {
  await beginScoped(pool, client, { subject: ROW_SUBJECT.ADMIN });
  try {
    const out = await work();
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch((rollbackErr) => logWarn(`[AdminJobs] rollback failed: ${rollbackErr.message}`));
    throw err;
  }
}

/** 항목 결과를 적는다. action이 바뀐 항목(옮기려던 파편을 닫은 경우)은 새 동작을 남긴다. */
async function saveResults(client, jobId, results) {
  await client.query(
    `UPDATE ${SCHEMA}.admin_job_items i
        SET state = x.state, reason = x.reason, after = COALESCE(x.after, i.after), action = COALESCE(x.action, i.action),
            cleaned = (x.state NOT IN ('done', 'undone'))
       FROM jsonb_to_recordset($2::jsonb) AS x(seq int, state text, reason text, after jsonb, action text)
      WHERE i.job_id = $1 AND i.seq = x.seq`, [jobId, JSON.stringify(results)]);
}

/** 다음 묶음을 처리한다. 처리할 항목이 없으면 false다. */
async function runBatch(pool, client, jobId, expected) {
  return inTransaction(pool, client, async () => {
    const job = await readJob(client, jobId);
    if (job.status !== expected) return null;
    const undo = expected === "rolling_back";
    const { rows: items } = await client.query(
      `SELECT seq, target_id, action, before, after FROM ${SCHEMA}.admin_job_items
        WHERE job_id = $1 AND state = $2 AND NOT (action = ANY($3::text[]))
        ORDER BY seq ${undo ? "DESC" : "ASC"} LIMIT ${BATCH_SIZE} FOR UPDATE`,
      [jobId, undo ? "done" : "planned", EXTRA_ACTIONS]);
    if (items.length === 0) return false;
    const now = await transactionTime(client);
    const { rows: [{ purge_after: purgeAfter }] } = await client.query(
      `SELECT ${utcText("now() + make_interval(days => $1)")} AS purge_after`, [trashRetentionDays()]);
    const results = undo
      ? await undoBatch(client, job, items)
      : await applyBatch(client, job, items, { now, purgeAfter, actor: job.started_by ?? ADMIN_ACTOR });
    await saveResults(client, jobId, results);
    return true;
  });
}

/** 다른 저장과 부딪힌 묶음을 다시 처리한다. 다시 할 때 그사이 생긴 같은 본문을 찾아 충돌로 남긴다. */
async function runBatchWithRetry(pool, client, jobId, expected) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await runBatch(pool, client, jobId, expected);
    } catch (err) {
      if (attempt >= BATCH_ATTEMPTS || !RETRYABLE.has(err.code)) throw err;
      logWarn(`[AdminJobs] job ${jobId} batch retry ${attempt}: ${err.message}`);
    }
  }
}

/** 항목 하나의 앞뒤 상태로 색인에 할 일을 정한다. */
function indexWork(item) {
  const from = item.state === "undone" ? item.after : item.before;
  const to   = item.state === "undone" ? item.before : item.after;
  return { from, to };
}

/**
 * 커밋된 항목의 색인과 캐시를 정리한다. 실패하면 던진다. 여러 번 불러도 결과가 같다.
 *
 * @param {import("pg").Pool} pool
 * @param {object} job
 * @param {object[]} items
 */
async function cleanItems(pool, job, items) {
  if (job.kind === "unlink") return;
  if (job.kind === "purge") {
    const { failures } = await cleanupDeletedRows(items.map((i) => ({ id: i.target_id })), "system", { copies: false });
    if (failures > 0) throw new Error("reference cleanup failed");
    return;
  }
  const works = items.map((item) => ({ item, ...indexWork(item) }));
  const ids   = works.map(({ item }) => (item.action === "copy" ? item.after.id : item.target_id));
  const { rows } = await queryScoped(pool,
    `SELECT ${DEINDEX_COLUMNS} FROM ${SCHEMA}.fragments WHERE id = ANY($1::text[])`, [ids], ROW_SUBJECT.ADMIN);
  const byId   = new Map(rows.map((r) => [r.id, r]));
  const index  = getFragmentIndex();
  const remove = [], add = [];
  for (const { item, from, to } of works) {
    if (item.action === "copy") {
      const row = byId.get(item.after.id);
      if (item.state === "done" && row && item.after.valid_to === null) add.push(row);
      continue;
    }
    const row = byId.get(item.target_id);
    if (!row) continue;
    const rekeyed = (from.key_id ?? null) !== (to.key_id ?? null);
    if (rekeyed) remove.push({ ...row, key_id: from.key_id });
    if (to.valid_to !== null) remove.push({ ...row, key_id: to.key_id });
    else if (rekeyed || from.valid_to !== null) add.push({ ...row, key_id: to.key_id });
    else await index.evictCachedFragment(row.id, to.key_id ?? null, { strict: true });
  }
  await deindexRows(remove, { strict: true });
  await reindexRows(add, { strict: true });
}

/** 정리가 남은 항목을 모두 정리한다. 실패하면 이유를 돌려준다. */
async function cleanPending(pool, client, job) {
  for (;;) {
    const { rows: items } = await client.query(
      `SELECT seq, target_id, action, state, before, after FROM ${SCHEMA}.admin_job_items
        WHERE job_id = $1 AND NOT cleaned AND state IN ('done', 'undone') ORDER BY seq LIMIT ${BATCH_SIZE}`, [job.id]);
    if (items.length === 0) return null;
    try {
      await cleanItems(pool, job, items);
    } catch (err) {
      return err.message;
    }
    await client.query(
      `UPDATE ${SCHEMA}.admin_job_items SET cleaned = TRUE WHERE job_id = $1 AND seq = ANY($2::int[])`, [job.id, items.map((i) => i.seq)]);
  }
}

/** 마지막 처리(정책, 링크, 사례)를 한 번만 한다. */
async function finalizeOnce(pool, client, jobId, undo) {
  await inTransaction(pool, client, async () => {
    const job  = await readJob(client, jobId, { lock: true });
    const flag = undo ? "undoFinalized" : "finalized";
    if (job.summary[flag]) return;
    await (undo ? undoFinalize(client, job) : finalizeJob(client, job));
    await patchSummary(client, jobId, { [flag]: true });
  });
}

/**
 * 없는 키를 가리키는 파편이 더 없으면 fragments.key_id 외래 키를 VALIDATE한다. 이미 검증됐거나 남은 파편이 있으면
 * 아무것도 하지 않는다. 표 소유자의 연결로 하고, 소유자 연결이 없으면 실패를 기록만 한다.
 */
async function validateKeyForeignKey(pool) {
  try {
    await withOwnerClient((client) => inTransaction(pool, client, async () => {
      const { rows: [fk] } = await client.query(
        `SELECT c.conname FROM pg_constraint c
          WHERE c.contype = 'f' AND NOT c.convalidated
            AND c.conrelid = '${SCHEMA}.fragments'::regclass AND c.confrelid = '${SCHEMA}.api_keys'::regclass LIMIT 1`);
      if (!fk) return;
      const { rows } = await client.query(
        `SELECT 1 FROM ${SCHEMA}.fragments f WHERE f.key_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM ${SCHEMA}.api_keys k WHERE k.id = f.key_id) LIMIT 1`);
      if (rows.length > 0) return;
      await client.query("SET LOCAL lock_timeout = '3s'");
      await client.query(`ALTER TABLE ${SCHEMA}.fragments VALIDATE CONSTRAINT "${fk.conname.replace(/"/g, '""')}"`);
      logInfo(`[AdminJobs] ${fk.conname} validated`);
    }));
  } catch (err) {
    logWarn(`[AdminJobs] fragments.key_id foreign key was not validated: ${err.message}`);
  }
}

/**
 * 작업을 끝까지 처리한다. 다른 프로세스가 같은 작업을 돌리고 있으면 바로 돌아온다.
 *
 * @param {string} jobId
 * @param {{ pool?: import("pg").Pool }} [deps]
 * @returns {Promise<object>} 마지막에 읽은 작업. 이 호출이 끝낸 작업이면 finishedHere가 참이다
 */
export async function runJob(jobId, { pool = getPrimaryPool() } = {}) {
  const client = await pool.connect();
  let   locked = false;
  try {
    locked = (await client.query("SELECT pg_try_advisory_lock(hashtextextended($1, $2)) AS ok", [jobId, LOCK_SEED])).rows[0].ok;
    const job = await readJob(client, jobId);
    if (!locked || !job) return job;
    const undo = job.status === "rolling_back" || (job.status === "cleanup_pending" && job.rolled_back_by !== null);

    if (job.status !== "cleanup_pending") {
      if (job.status !== "running" && job.status !== "rolling_back") return job;
      for (;;) {
        const more = await runBatchWithRetry(pool, client, jobId, job.status);
        if (more === null) return await readJob(client, jobId);
        /** 정리 실패는 처리를 막지 않는다. 남은 정리는 끝에서 다시 한다. */
        await cleanPending(pool, client, job);
        if (!more) break;
      }
      await finalizeOnce(pool, client, jobId, undo);
    }

    const failure = await cleanPending(pool, client, job);
    invalidateKeyCachesLocally(job.key_ids);
    await broadcastKeyInvalidation(job.key_ids);
    if (failure) {
      logWarn(`[AdminJobs] job ${jobId} index cleanup is pending: ${failure}`);
      return await moveStatus(client, jobId, [job.status], "cleanup_pending", { error: failure }) ?? await readJob(client, jobId);
    }
    if (!undo) await validateKeyForeignKey(pool);
    const finished = await moveStatus(client, jobId, [job.status], undo ? "rolled_back" : "completed");
    return finished ? { ...finished, finishedHere: true } : await readJob(client, jobId);
  } catch (err) {
    logWarn(`[AdminJobs] job ${jobId} stopped: ${err.message}`);
    await client.query(
      `UPDATE ${SCHEMA}.admin_jobs SET status = 'failed', error = $2 WHERE id = $1 AND status IN ('running', 'rolling_back')`,
      [jobId, err.message]).catch((statusErr) => logWarn(`[AdminJobs] job ${jobId} status update failed: ${statusErr.message}`));
    throw err;
  } finally {
    let broken = false;
    if (locked) {
      await client.query("SELECT pg_advisory_unlock(hashtextextended($1, $2))", [jobId, LOCK_SEED]).catch(() => { broken = true; });
    }
    client.release(broken);
  }
}

/**
 * 작업을 이 프로세스의 백그라운드에서 돌린다. 같은 작업이 돌고 있으면 끝난 뒤 한 번 더 본다. 그래서 멈추자마자 이어서
 * 실행하거나 되돌려도 요청을 놓치지 않는다.
 *
 * @param {string} jobId
 * @param {{ pool?: import("pg").Pool, onFinish?: (job: object) => unknown }} [deps]
 * @returns {Promise<void>}
 */
export function runInBackground(jobId, { pool, onFinish } = {}) {
  const work = async () => {
    try {
      const job = await runJob(jobId, pool ? { pool } : {});
      if (job?.finishedHere) await onFinish?.(job);
    } catch (err) {
      logWarn(`[AdminJobs] background job ${jobId} failed: ${err.message}`);
    }
  };
  const done = (running.get(jobId) ?? Promise.resolve()).then(work).finally(() => {
    if (running.get(jobId) === done) running.delete(jobId);
  });
  running.set(jobId, done);
  return done;
}

/** 확인 값(건수, 이름)이 맞는지 본다. */
function checkConfirmation(job, { confirmCount, confirmName }, expectedName) {
  if ((job.planned > CONFIRM_OVER || job.kind === "purge") && Number(confirmCount) !== job.planned) {
    throw new JobError("confirm_count", `confirmCount must be ${job.planned}`, 400, { planned: job.planned });
  }
  if (expectedName !== null && confirmName !== expectedName) {
    throw new JobError("confirm_name", "confirmName must match the key name", 400, {});
  }
}

/** 이름까지 확인해야 하는 작업의 키 이름. 키 이전은 대상 키, 키 비우기는 비울 키다. */
async function nameToConfirm(pool, job) {
  const keyId = job.kind === "transfer" ? job.params.toKey : job.params.historyOfKey;
  if (!keyId) return null;
  const { rows } = await pool.query(`SELECT name FROM ${SCHEMA}.api_keys WHERE id = $1`, [keyId]);
  return rows[0]?.name ?? null;
}

/**
 * 미리보기를 실행 상태로 바꾼다. 실제 처리는 runInBackground나 runJob이 한다.
 *
 * @param {string} jobId
 * @param {{ confirmCount?: unknown, confirmName?: unknown }} confirmation
 * @param {{ actor: string, pool?: import("pg").Pool }} ctx
 * @returns {Promise<object>}
 */
export async function startJob(jobId, confirmation, { actor, pool = getPrimaryPool() }) {
  const job = await readJob(pool, jobId);
  if (!job) throw new JobError("job_not_found", "job not found", 404);
  if (job.status !== "previewed") throw new JobError("job_state", `job is already ${job.status}`, 409, { status: job.status });
  if (job.summary.blockers?.length > 0) throw new JobError("job_blocked", "job cannot run", 409, { blockers: job.summary.blockers });
  if (job.planned === 0 && !(job.params.historyOfKey && job.summary.effects?.reconsolidations > 0)) {
    throw new JobError("nothing_to_do", "no fragment to process", 409);
  }
  checkConfirmation(job, confirmation, await nameToConfirm(pool, job));
  const started = await moveStatus(pool, jobId, ["previewed"], "running", { actor });
  if (!started) throw new JobError("job_state", "job has already started", 409);
  return started;
}

/** 실행을 멈춘다. 처리하던 묶음까지는 끝난다. */
export async function pauseJob(jobId, { pool = getPrimaryPool() } = {}) {
  return requireMoved(await moveStatus(pool, jobId, ["running"], "paused"), pool, jobId);
}

/** 멈췄거나 실패했거나 정리가 남은 작업을 이어서 처리할 상태로 바꾼다. */
export async function resumeJob(jobId, { actor, pool = getPrimaryPool() }) {
  const job = await readJob(pool, jobId);
  if (!job) throw new JobError("job_not_found", "job not found", 404);
  if (job.status === "cleanup_pending") return job;
  const next = job.rolled_back_by !== null ? "rolling_back" : "running";
  return requireMoved(await moveStatus(pool, jobId, ["paused", "failed"], next, { actor }), pool, jobId);
}

/** 끝났거나 멈춘 작업을 되돌리기 상태로 바꾼다. 멈춘 작업은 처리한 파편만 되돌린다. */
export async function rollbackJob(jobId, { actor, pool = getPrimaryPool() }) {
  const job = await readJob(pool, jobId);
  if (!job) throw new JobError("job_not_found", "job not found", 404);
  if (!jobKind(job.kind).undoable) throw new JobError("not_undoable", "this job cannot be rolled back", 409);
  return requireMoved(
    await moveStatus(pool, jobId, ["completed", "paused", "failed"], "rolling_back", { actor, rollback: true }), pool, jobId);
}

async function requireMoved(job, pool, jobId) {
  if (job) return job;
  const current = await readJob(pool, jobId);
  if (!current) throw new JobError("job_not_found", "job not found", 404);
  throw new JobError("job_state", `job is ${current.status}`, 409, { status: current.status });
}

/**
 * 스케줄러가 부른다. 돌리는 프로세스 없이 남은 작업을 이어서 처리하고, 오래된 미리보기를 지운다.
 *
 * @param {{ pool?: import("pg").Pool, onFinish?: (job: object) => unknown }} [deps]
 * @returns {Promise<{ resumed: number, previews: number }>}
 */
export async function sweepJobs({ pool = getPrimaryPool(), onFinish } = {}) {
  const { rows } = await pool.query(
    `SELECT id FROM ${SCHEMA}.admin_jobs WHERE status IN ('running', 'rolling_back', 'cleanup_pending') ORDER BY created_at LIMIT 10`);
  for (const { id } of rows) if (!running.has(id)) await runInBackground(id, { pool, onFinish });
  return { resumed: rows.length, previews: await purgeStalePreviews(pool) };
}
