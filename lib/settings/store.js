/**
 * 저장한 설정과 변경 기록
 *
 * server_settings는 지금 저장된 값이고, server_setting_revisions는 한 번에 저장한 변경 묶음이다. 묶음마다
 * 이전 값을 함께 적으므로 되돌릴 때 다른 기록을 찾지 않는다. 비밀값은 봉인한 문자열로만 오간다.
 *
 * 기동 전에도 쓰므로 lib/config.js와 로거를 가져오지 않는다. db는 query(text, params)를 가진 연결이다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { ignoreError } from "../ignored-errors.js";
import { SCHEMA } from "../memory/schema.js";

const T_SETTINGS  = `${SCHEMA}.server_settings`;
const T_REVISIONS = `${SCHEMA}.server_setting_revisions`;

/** 저장과 되돌리기가 서로 끼어들지 않게 거는 잠금 */
const LOCK_KEY = 731102;

/** 화면 접속에 영향을 주는 설정을 바꾼 뒤 "유지"를 기다리는 시간 */
export const CONFIRM_WINDOW_SEC = 120;

/** 다른 서버가 기동하다가 멈춘 묶음으로 보는 시간. 한 대의 기동 한도(60초)보다 넉넉히 길다. */
const ABANDONED_START = "5 minutes";

/**
 * 트랜잭션으로 묶어 실행한다.
 *
 * @param {import("pg").ClientBase} client
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 * @template T
 */
export async function inTransaction(client, work) {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
    const result = await work();
    await client.query("COMMIT");
    return result;
  } catch (err) {
    // 원래 오류를 다시 던지므로 ROLLBACK 실패는 덮는다
    await client.query("ROLLBACK").catch(ignoreError("settings.rollback"));
    throw err;
  }
}

/** @returns {Promise<Array<{ name: string, value: string, sealed: boolean, updated_by: string, updated_at: Date }>>} */
export async function readSettings(db) {
  const { rows } = await db.query(`SELECT name, value, sealed, updated_by, updated_at FROM ${T_SETTINGS} ORDER BY name`);
  return rows;
}

/** 가장 최근 변경 번호. 한 번도 저장하지 않았으면 0 */
export async function latestRevision(db) {
  const { rows } = await db.query(`SELECT COALESCE(max(id), 0)::bigint AS id FROM ${T_REVISIONS}`);
  return Number(rows[0].id);
}

/** 끝나지 않은 변경 묶음(재시작 대기, 기동 중, 확인 대기) */
export async function openRevisions(db) {
  const { rows } = await db.query(
    `SELECT * FROM ${T_REVISIONS} WHERE status IN ('waiting', 'applying', 'confirming') ORDER BY id`);
  return rows;
}

/** 최근 변경 묶음 */
export async function listRevisions(db, { limit = 50, before = null } = {}) {
  const { rows } = await db.query(
    `SELECT r.*, EXISTS (SELECT 1 FROM ${T_REVISIONS} n WHERE n.reverts = r.id) AS undone
       FROM ${T_REVISIONS} r
      WHERE ($2::bigint IS NULL OR r.id < $2)
      ORDER BY r.id DESC LIMIT $1`, [limit, before]);
  return rows;
}

export async function readRevision(db, id) {
  const { rows } = await db.query(`SELECT * FROM ${T_REVISIONS} WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

const sameEntry = (a, b) => (a === null || b === null ? a === b : a.value === b.value && a.sealed === b.sealed);

async function writeEntry(db, name, entry, actor) {
  if (entry === null) {
    await db.query(`DELETE FROM ${T_SETTINGS} WHERE name = $1`, [name]);
    return;
  }
  await db.query(
    `INSERT INTO ${T_SETTINGS} (name, value, sealed, updated_by, updated_at) VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (name) DO UPDATE
       SET value = EXCLUDED.value, sealed = EXCLUDED.sealed, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [name, entry.value, entry.sealed, actor]);
}

async function currentEntries(db, names) {
  const { rows } = await db.query(`SELECT name, value, sealed FROM ${T_SETTINGS} WHERE name = ANY($1)`, [names]);
  return new Map(rows.map((r) => [r.name, { value: r.value, sealed: r.sealed }]));
}

/**
 * 변경 묶음을 저장한다. 지금 값과 같은 항목은 뺀다. inTransaction 안에서 부른다.
 *
 * @param {import("pg").ClientBase} db
 * @param {Object} input
 * @param {Array<{ name: string, entry: { value: string, sealed: boolean }|null }>} input.items entry가 null이면 저장한 값을 지운다
 * @param {string} input.actor
 * @param {string|null} [input.reason]
 * @param {(name: string) => boolean} input.isLive 재시작 없이 적용되는 이름인지
 * @param {(name: string) => boolean} input.needsConfirm 화면 접속에 영향을 주는 이름인지
 * @param {number|null} [input.reverts] 되돌리는 대상 번호
 * @returns {Promise<{ id: number, status: string, changes: Array<object> }|null>} 바뀐 것이 없으면 null
 */
export async function saveRevision(db, { items, actor, reason = null, isLive, needsConfirm, reverts = null }) {
  const now     = await currentEntries(db, items.map((i) => i.name));
  const changes = items
    .map(({ name, entry }) => ({ name, before: now.get(name) ?? null, after: entry }))
    .filter((c) => !sameEntry(c.before, c.after));
  if (changes.length === 0) return null;

  for (const change of changes) await writeEntry(db, change.name, change.after, actor);

  const needsRestart = changes.some((c) => !isLive(c.name));
  const confirm      = changes.some((c) => needsConfirm(c.name));
  let   status       = "ok";
  if (needsRestart) status = "waiting";
  else if (confirm) status = "confirming";
  const { rows } = await db.query(
    `INSERT INTO ${T_REVISIONS} (changes, reason, status, needs_restart, reverts, created_by, confirm_until, settled_at)
     VALUES ($1::jsonb, $2, $3, $4, $5, $6,
             CASE WHEN $3 = 'confirming' THEN NOW() + make_interval(secs => $7) END,
             CASE WHEN $3 = 'ok' THEN NOW() END)
     RETURNING id`,
    [JSON.stringify(changes), reason, status, needsRestart, reverts, actor, CONFIRM_WINDOW_SEC]);
  return { id: Number(rows[0].id), status, changes };
}

/**
 * 변경 묶음의 이전 값으로 돌아간다. 그 뒤에 다시 바뀐 항목은 건드리지 않는다. inTransaction 안에서 부른다.
 *
 * @param {import("pg").ClientBase} db
 * @param {{ id: string|number, changes: Array<object> }} revision
 * @param {"failed"|"reverted"} status
 * @param {string} error 화면에 보일 원인
 * @returns {Promise<string[]>} 되돌린 이름
 */
export async function rollbackRevision(db, revision, status, error) {
  const now      = await currentEntries(db, revision.changes.map((c) => c.name));
  const restored = [];
  for (const change of revision.changes) {
    if (!sameEntry(now.get(change.name) ?? null, change.after)) continue;
    await writeEntry(db, change.name, change.before, "system");
    restored.push(change.name);
  }
  await db.query(
    `UPDATE ${T_REVISIONS} SET status = $2, error = $3, settled_at = NOW(), confirm_until = NULL WHERE id = $1`,
    [revision.id, status, error]);
  return restored;
}

/**
 * 기동할 때 남아 있는 묶음을 정리한다. 이 서버가 기동하다가 죽은 묶음과 확인 시간이 지난 묶음은 되돌리고,
 * 재시작을 기다리던 묶음은 이번 기동에서 적용한다.
 *
 * @param {import("pg").ClientBase} db
 * @param {string} instance 이 서버의 이름
 * @returns {Promise<{ applying: number[], rolledBack: number[] }>}
 */
export function claimForStart(db, instance) {
  return inTransaction(db, async () => {
    const { rows: broken } = await db.query(
      `SELECT * FROM ${T_REVISIONS}
        WHERE (status = 'applying' AND (applying_by = $1 OR applying_at < NOW() - $2::interval))
           OR (status = 'confirming' AND confirm_until < NOW())
        ORDER BY id DESC`, [instance, ABANDONED_START]);
    for (const revision of broken) {
      if (revision.status === "applying") {
        await rollbackRevision(db, revision, "failed", "이 설정으로 기동하던 서버가 준비를 마치지 못하고 끝났다");
      } else {
        await rollbackRevision(db, revision, "reverted", "2분 안에 유지를 누르지 않았다");
      }
    }
    const { rows } = await db.query(
      `UPDATE ${T_REVISIONS} SET status = 'applying', applying_by = $1, applying_at = NOW()
        WHERE status = 'waiting' RETURNING id`, [instance]);
    return { applying: rows.map((r) => Number(r.id)).sort((a, b) => a - b), rolledBack: broken.map((r) => Number(r.id)) };
  });
}

/**
 * 기동에 성공한 묶음을 끝낸다. 화면 접속에 영향을 주는 항목이 있으면 확인을 기다린다.
 *
 * @param {import("pg").ClientBase|import("pg").Pool} db
 * @param {number[]} ids
 * @param {(name: string) => boolean} needsConfirm
 */
export async function settleStarted(db, ids, needsConfirm) {
  const { rows } = await db.query(`SELECT id, changes FROM ${T_REVISIONS} WHERE id = ANY($1) AND status = 'applying'`, [ids]);
  for (const revision of rows) {
    const confirm = revision.changes.some((c) => needsConfirm(c.name));
    await db.query(
      `UPDATE ${T_REVISIONS}
          SET status = $2,
              confirm_until = CASE WHEN $2 = 'confirming' THEN NOW() + make_interval(secs => $3) END,
              settled_at    = CASE WHEN $2 = 'ok' THEN NOW() END
        WHERE id = $1 AND status = 'applying'`,
      [revision.id, confirm ? "confirming" : "ok", CONFIRM_WINDOW_SEC]);
  }
}

/** 화면에서 "유지"를 눌렀다. */
export async function confirmRevisions(db) {
  const { rows } = await db.query(
    `UPDATE ${T_REVISIONS} SET status = 'ok', confirm_until = NULL, settled_at = NOW()
      WHERE status = 'confirming' RETURNING id`);
  return rows.map((r) => Number(r.id));
}

/**
 * 기동에 실패한 묶음을 되돌린다.
 *
 * @param {import("pg").ClientBase} db
 * @param {number[]} ids
 * @param {string} error
 */
export function failStarted(db, ids, error) {
  return inTransaction(db, async () => {
    const { rows } = await db.query(
      `SELECT * FROM ${T_REVISIONS} WHERE id = ANY($1) AND status = 'applying' ORDER BY id DESC`, [ids]);
    for (const revision of rows) await rollbackRevision(db, revision, "failed", error);
    return rows.length;
  });
}

/**
 * 확인 시간이 지난 묶음을 되돌린다.
 *
 * @param {import("pg").ClientBase} db
 * @returns {Promise<Array<{ id: number, needsRestart: boolean }>>}
 */
export function revertUnconfirmed(db) {
  return inTransaction(db, async () => {
    const { rows } = await db.query(
      `SELECT * FROM ${T_REVISIONS} WHERE status = 'confirming' AND confirm_until < NOW() ORDER BY id DESC`);
    for (const revision of rows) await rollbackRevision(db, revision, "reverted", "2분 안에 유지를 누르지 않았다");
    return rows.map((r) => ({ id: Number(r.id), needsRestart: r.needs_restart }));
  });
}
