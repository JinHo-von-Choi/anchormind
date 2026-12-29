/**
 * 여러 파편 작업의 저장소(admin_jobs, admin_job_items, migration-096)
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 작업 하나는 미리보기가 대상을 확정해 만들고(previewed), 실행기가 상태를 바꾼다.
 *
 *   previewed → running ⇄ paused → completed → rolling_back → rolled_back
 *
 * DB 변경은 끝났는데 Redis 색인 정리가 남으면 cleanup_pending이고, 정리가 끝나면 completed나 rolled_back이 된다.
 * 처리 중 오류로 멈추면 failed이며 이어서 실행할 수 있다.
 */

import { randomUUID }  from "node:crypto";
import { SCHEMA }      from "../../memory/schema.js";
import { queryScoped, ROW_SUBJECT } from "../../tools/row-scope.js";

/** 실행하지 않은 미리보기를 두는 시간 */
export const PREVIEW_TTL_HOURS = 24;

/** 항목을 한 문장에 넣는 수 */
const INSERT_CHUNK = 2000;

/** 작업 목록 조회 상한 */
export const JOB_LIST_MAX = 200;

/** 끝나지 않은 상태. 이 상태의 작업이 있는 키는 지우지 못한다. */
export const ACTIVE_JOB_STATUSES = Object.freeze(["running", "paused", "cleanup_pending", "rolling_back", "failed"]);

const JOB_COLUMNS = `id, kind, status, params, selection, summary, key_ids, planned, created_by, started_by, rolled_back_by,
  error, created_at, started_at, finished_at`;

/** 작업 요청이나 상태가 맞지 않을 때의 오류. status는 HTTP 상태, code는 화면이 문구를 고르는 값이다. */
export class JobError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} [status=400]
   * @param {object} [detail]
   */
  constructor(code, message, status = 400, detail = {}) {
    super(message);
    this.name   = "JobError";
    this.code   = code;
    this.status = status;
    this.detail = detail;
  }
}

/**
 * 작업과 항목을 넣는다. 호출자 트랜잭션 안에서 부른다.
 *
 * @param {{ query: Function }} client
 * @param {{ kind: string, params: object, selection: object, summary: object, keyIds: string[], createdBy: string,
 *           items: Array<{ target_id: string, action: string|null, state: string, reason: string|null, before: object }> }} job
 * @returns {Promise<string>} 작업 id
 */
export async function insertJob(client, { kind, params, selection, summary, keyIds, createdBy, items }) {
  const id = randomUUID();
  await client.query(
    `INSERT INTO ${SCHEMA}.admin_jobs (id, kind, params, selection, summary, key_ids, planned, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, kind, JSON.stringify(params), JSON.stringify(selection), JSON.stringify(summary), keyIds,
      items.filter((i) => i.state === "planned").length, createdBy]
  );
  await insertItems(client, id, 1, items);
  return id;
}

/**
 * 항목을 firstSeq부터 차례로 넣는다.
 *
 * @param {{ query: Function }} client
 * @param {string} jobId
 * @param {number} firstSeq
 * @param {Array<{ target_id: string, action?: string|null, state: string, reason?: string|null, before?: object, after?: object|null }>} items
 */
export async function insertItems(client, jobId, firstSeq, items) {
  for (let i = 0; i < items.length; i += INSERT_CHUNK) {
    const chunk = items.slice(i, i + INSERT_CHUNK).map((item, n) => ({ seq: firstSeq + i + n, ...item }));
    await client.query(
      `INSERT INTO ${SCHEMA}.admin_job_items (job_id, seq, target_id, action, state, reason, before, after)
       SELECT $1, x.seq, x.target_id, x.action, x.state, x.reason, COALESCE(x.before, '{}'::jsonb), x.after
         FROM jsonb_to_recordset($2::jsonb)
           AS x(seq int, target_id text, action text, state text, reason text, before jsonb, after jsonb)`,
      [jobId, JSON.stringify(chunk)]
    );
  }
}

/**
 * @param {{ query: Function }} db
 * @param {string} id
 * @param {{ lock?: boolean }} [opts] lock이면 행을 FOR UPDATE로 잠근다
 * @returns {Promise<object|null>}
 */
export async function readJob(db, id, { lock = false } = {}) {
  const { rows } = await db.query(
    `SELECT ${JOB_COLUMNS} FROM ${SCHEMA}.admin_jobs WHERE id = $1${lock ? " FOR UPDATE" : ""}`, [id]);
  return rows[0] ?? null;
}

/**
 * 작업의 상태를 from 가운데 하나일 때만 to로 바꾼다. 이미 다른 상태면 null을 돌려준다.
 *
 * @param {{ query: Function }} db
 * @param {string} id
 * @param {string[]} from
 * @param {string} to
 * @param {{ actor?: string, rollback?: boolean, error?: string|null }} [opts]
 * @returns {Promise<object|null>}
 */
export async function moveStatus(db, id, from, to, { actor = null, rollback = false, error = null } = {}) {
  const { rows } = await db.query(
    `UPDATE ${SCHEMA}.admin_jobs
        SET status = $3, error = $4,
            started_at     = CASE WHEN $3 = 'running' THEN COALESCE(started_at, NOW()) ELSE started_at END,
            finished_at    = CASE WHEN $3 IN ('completed', 'rolled_back') THEN NOW() ELSE NULL END,
            started_by     = CASE WHEN $3 = 'running' AND $5::text IS NOT NULL THEN COALESCE(started_by, $5) ELSE started_by END,
            rolled_back_by = CASE WHEN $6 AND $5::text IS NOT NULL THEN $5 ELSE rolled_back_by END
      WHERE id = $1 AND status = ANY($2::text[])
      RETURNING ${JOB_COLUMNS}`,
    [id, from, to, error, actor, rollback]
  );
  return rows[0] ?? null;
}

/**
 * 작업 요약에 값을 합친다.
 *
 * @param {{ query: Function }} db
 * @param {string} id
 * @param {object} patch
 */
export async function patchSummary(db, id, patch) {
  await db.query(`UPDATE ${SCHEMA}.admin_jobs SET summary = summary || $2::jsonb WHERE id = $1`, [id, JSON.stringify(patch)]);
}

/** 고른 파편과 함께 바뀐 링크, 파생 관계, 사례 기록의 동작. 되돌리기와 건수 집계가 고른 항목과 나눠 다룬다. */
export const EXTRA_ACTIONS = Object.freeze(["cut_link", "cut_lineage", "move_case"]);

/**
 * 상태별 항목 수와 색인 정리가 남은 수. 상태별 수는 고른 항목만 세고, 함께 바뀐 것은 related로 센다.
 *
 * @param {{ query: Function }} db
 * @param {string[]} ids
 * @returns {Promise<Map<string, { planned: number, excluded: number, conflict: number, done: number, undone: number, undo_conflict: number, uncleaned: number, related: number }>>}
 */
export async function progressOf(db, ids) {
  const out = new Map(ids.map((id) => [id,
    { planned: 0, excluded: 0, conflict: 0, done: 0, undone: 0, undo_conflict: 0, uncleaned: 0, related: 0 }]));
  if (ids.length === 0) return out;
  const { rows } = await db.query(
    `SELECT job_id, state, count(*) FILTER (WHERE action <> ALL($2::text[]))::int AS n,
            count(*) FILTER (WHERE action = ANY($2::text[]))::int AS related,
            count(*) FILTER (WHERE NOT cleaned AND state IN ('done', 'undone'))::int AS uncleaned
       FROM ${SCHEMA}.admin_job_items WHERE job_id = ANY($1::uuid[]) GROUP BY job_id, state`,
    [ids, EXTRA_ACTIONS]
  );
  for (const r of rows) {
    const p = out.get(r.job_id);
    p[r.state]   = r.n;
    p.uncleaned += r.uncleaned;
    p.related   += r.related;
  }
  return out;
}

/**
 * 작업 목록. 최근 순이다. 실행하지 않은 미리보기는 빼고, statuses를 주면 그 상태만 고른다.
 *
 * @param {{ query: Function }} db
 * @param {{ limit?: number, statuses?: string[]|null, keyId?: string|null }} [opts]
 * @returns {Promise<object[]>}
 */
export async function listJobs(db, { limit = 50, statuses = null, keyId = null } = {}) {
  const params = [Math.min(Math.max(1, limit), JOB_LIST_MAX)];
  const where  = ["status <> 'previewed'"];
  if (statuses) { params.push(statuses); where.push(`status = ANY($${params.length}::text[])`); }
  if (keyId)    { params.push(keyId);    where.push(`$${params.length} = ANY(key_ids)`); }
  const { rows } = await db.query(
    `SELECT ${JOB_COLUMNS} FROM ${SCHEMA}.admin_jobs WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT $1`, params);
  const progress = await progressOf(db, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, progress: progress.get(r.id) }));
}

/** 항목 목록에 싣는 본문 앞부분의 길이 */
const ITEM_PREVIEW_CHARS = 200;

/**
 * 작업 항목 한 쪽. 파편이 남아 있으면 본문 앞부분을 함께 준다. state가 related면 함께 바뀐 링크, 파생 관계, 사례 기록을 준다.
 *
 * @param {import("pg").Pool} pool
 * @param {string} jobId
 * @param {{ state: string, limit: number, offset: number }} page
 * @returns {Promise<object[]>}
 */
export async function listJobItems(pool, jobId, { state, limit, offset }) {
  const { rows } = await queryScoped(pool,
    `SELECT i.seq, i.target_id, i.action, i.state, i.reason, i.before - 'session_id' AS before, i.after - 'session_id' AS after, left(f.content, ${ITEM_PREVIEW_CHARS}) AS preview
       FROM ${SCHEMA}.admin_job_items i
       LEFT JOIN ${SCHEMA}.fragments f ON f.id = i.target_id
      WHERE i.job_id = $1
        AND CASE WHEN $2 = 'related' THEN i.action = ANY($5::text[]) ELSE i.state = $2 AND i.action <> ALL($5::text[]) END
      ORDER BY i.seq LIMIT $3 OFFSET $4`, [jobId, state, limit, offset, EXTRA_ACTIONS], ROW_SUBJECT.ADMIN);
  return rows;
}

/**
 * 키에 걸린 끝나지 않은 작업 수.
 *
 * @param {{ query: Function }} db
 * @param {string} keyId
 * @returns {Promise<number>}
 */
export async function countActiveJobs(db, keyId) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM ${SCHEMA}.admin_jobs WHERE status = ANY($2::text[]) AND $1 = ANY(key_ids)`,
    [keyId, ACTIVE_JOB_STATUSES]
  );
  return rows[0].n;
}

/**
 * 실행하지 않고 PREVIEW_TTL_HOURS가 지난 미리보기를 지운다.
 *
 * @param {{ query: Function }} db
 * @returns {Promise<number>}
 */
export async function purgeStalePreviews(db) {
  const { rowCount } = await db.query(
    `DELETE FROM ${SCHEMA}.admin_jobs WHERE status = 'previewed' AND created_at < NOW() - make_interval(hours => $1)`,
    [PREVIEW_TTL_HOURS]
  );
  return rowCount ?? 0;
}
