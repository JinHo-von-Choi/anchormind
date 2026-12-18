/**
 * 작업 항목 한 묶음을 실행하거나 되돌린다
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 모든 함수는 호출자가 연 트랜잭션 안에서 부르고, 항목마다 { seq, state, reason, after }를 돌려준다. 미리보기 뒤에 바뀐
 * 파편은 건드리지 않고 conflict로, 작업 뒤에 바뀐 파편은 되돌리지 않고 undo_conflict로 남긴다.
 */

import { randomUUID }                              from "node:crypto";
import { SCHEMA, DEINDEX_COLUMNS }                 from "../../memory/schema.js";
import { deindexRows }                             from "../../memory/FragmentIndex.js";
import { cascadeDeleteLock, CASCADE_DELETE_SQL, DELETED_SUMMARY } from "../../memory/write/ForgetCascade.js";
import { cutLinks, restoreLinks }                  from "./job-links.js";
import { afterOf }                                 from "./job-kinds.js";
import {
  lockSnapshots, sameSnapshot, findOccupants, decideRelocation, hasKeyScopeIndex, growingKeys, writeSnapshots, Capacity
} from "./job-rows.js";

const result = (item, state, reason = null, after = null) => ({ seq: item.seq, state, reason, after });

/** 자리가 바뀌는 쌍만 골라, 그사이 대상에 생긴 같은 본문을 다시 찾는다. */
async function recheckOccupants(client, job, pairs) {
  const moved = pairs.filter(({ before, after }) =>
    before.key_id !== after.key_id || (before.workspace ?? "") !== (after.workspace ?? ""));
  if (moved.length === 0) return new Map();
  const ignoreWorkspace = job.kind === "transfer" && await hasKeyScopeIndex(client);
  return findOccupants(client, moved.map((p) => ({ ...p.after, id: p.before.id })), { ignoreWorkspace });
}

/** 대상 키에 같은 멱등 키를 쓰는 파편이 있으면 옮기는 파편의 멱등 키를 비운다. 키별 유일 색인 때문이다. */
async function clearIdempotencyCollisions(client, pairs) {
  const moved = pairs.filter(({ before, after }) => before.key_id !== after.key_id && after.idempotency_key);
  if (moved.length === 0) return;
  const { rows } = await client.query(
    `SELECT t.id FROM unnest($1::text[], $2::text[], $3::text[]) AS t(id, key_id, idem)
       JOIN ${SCHEMA}.fragments f ON f.key_id = t.key_id AND f.idempotency_key = t.idem AND f.id <> t.id`,
    [moved.map((p) => p.before.id), moved.map((p) => p.after.key_id), moved.map((p) => p.after.idempotency_key)]);
  const hit = new Set(rows.map((r) => r.id));
  for (const p of moved) if (hit.has(p.before.id)) p.after = { ...p.after, idempotency_key: null };
}

/**
 * 항목 묶음을 실행한다.
 *
 * @param {import("pg").PoolClient} client
 * @param {object} job
 * @param {object[]} items
 * @param {{ now: string, purgeAfter: string, actor: string }} ctx
 */
export async function applyBatch(client, job, items, ctx) {
  if (job.kind === "unlink") {
    const cut = await cutLinks(client, items.map((i) => i.target_id));
    return items.map((i) => (cut.has(i.target_id) ? result(i, "done") : result(i, "conflict", "changed_since_preview")));
  }
  if (job.kind === "purge") return purgeBatch(client, items);

  const planned  = items.map((item) => ({ item, before: item.before, after: afterOf(job, item, ctx) }));
  const capacity = new Capacity(client, { lock: true });
  for (const keyId of job.params.copy ? [job.params.toKey] : growingKeys(planned)) await capacity.load(keyId);

  const current = await lockSnapshots(client, items.map((i) => i.target_id));
  const out     = [];
  let   ready   = [];
  for (const p of planned) {
    const now = current.get(p.item.target_id);
    if (!now)                              out.push(result(p.item, "conflict", "deleted"));
    else if (!sameSnapshot(now, p.before)) out.push(result(p.item, "conflict", "changed_since_preview"));
    else                                   ready.push(p);
  }

  const occupied = await recheckOccupants(client, job, ready.filter((p) => p.item.action !== "close_duplicate"));
  const writable = [];
  for (const p of ready) {
    if (occupied.has(p.before.id)) {
      const decision = decideRelocation(p.before, occupied.get(p.before.id), { action: p.item.action, copy: p.item.action === "copy" });
      if (decision.action === "close_duplicate" && job.kind !== "restore") {
        p.after = afterOf(job, { action: "close_duplicate", before: p.before }, ctx);
        p.item  = { ...p.item, action: "close_duplicate" };
      } else {
        out.push(result(p.item, "conflict", decision.reason ?? "duplicate_exists"));
        continue;
      }
    }
    const reason = await capacity.take(p.item.action === "copy" ? { ...p.before, valid_to: "copy" } : p.before, p.after);
    if (reason) out.push(result(p.item, "conflict", reason));
    else        writable.push(p);
  }

  const copies = writable.filter((p) => p.item.action === "copy");
  const places = writable.filter((p) => p.item.action !== "copy");
  await clearIdempotencyCollisions(client, places);
  await writeSnapshots(client, places, { keepDigests: job.kind === "transfer" });
  if (copies.length > 0) await copyFragments(client, copies);
  for (const p of writable) out.push({ ...result(p.item, "done", null, p.after), action: p.item.action });
  return out;
}

/** 파편을 새 id로 복사한다. 임베딩, 구간, 합성 질의, 주장은 다시 만들지 않고 함께 복사한다. 링크는 작업이 끝날 때 잇는다. */
async function copyFragments(client, pairs) {
  for (const p of pairs) p.after = { ...p.after, id: randomUUID(), idempotency_key: null, trash: null };
  const rows = JSON.stringify(pairs.map((p) => ({
    src: p.before.id, id: p.after.id, key_id: p.after.key_id, workspace: p.after.workspace,
    workspace_source: p.after.workspace_source, is_anchor: p.after.is_anchor
  })));
  await client.query(
    `INSERT INTO ${SCHEMA}.fragments
     SELECT r.* FROM jsonb_to_recordset($1::jsonb)
              AS x(src text, id text, key_id text, workspace text, workspace_source text, is_anchor boolean)
       JOIN ${SCHEMA}.fragments f ON f.id = x.src
       CROSS JOIN LATERAL jsonb_populate_record(f, jsonb_build_object(
         'id', x.id, 'key_id', x.key_id, 'workspace', x.workspace, 'workspace_source', x.workspace_source, 'is_anchor', x.is_anchor,
         'idempotency_key', NULL, 'linked_to', '[]'::jsonb, 'access_count', 0)) AS r`, [rows]);
  const ids = [pairs.map((p) => p.before.id), pairs.map((p) => p.after.id)];
  for (const table of ["fragment_synthetic_query", "fragment_claims", "fragment_segment"]) {
    const scoped = table === "fragment_segment" ? "" : `, 'key_id', c.key_id${table === "fragment_claims" ? "" : ", 'workspace', c.workspace"}`;
    await client.query(
      `INSERT INTO ${SCHEMA}.${table}
       SELECT r.* FROM unnest($1::text[], $2::text[]) AS x(src, dst)
         JOIN ${SCHEMA}.${table} s ON s.fragment_id = x.src
         JOIN ${SCHEMA}.fragments c ON c.id = x.dst
         CROSS JOIN LATERAL jsonb_populate_record(s, jsonb_build_object(
           'id', nextval(pg_get_serial_sequence('${SCHEMA}.${table}', 'id')), 'fragment_id', x.dst${scoped})) AS r`, ids);
  }
}

/**
 * 파편을 완전히 지운다. 색인을 먼저 지우고 행을 지우므로, 색인 정리가 실패하면 트랜잭션이 되돌려져 색인에 지운 id가
 * 남지 않는다. 다른 파편이 가진 참조는 커밋 뒤 정리(cleanupDeletedRows)가 지운다.
 */
async function purgeBatch(client, items) {
  const current = await lockSnapshots(client, items.map((i) => i.target_id));
  const out     = [];
  const ready   = [];
  for (const item of items) {
    const now = current.get(item.target_id);
    if (!now)                                 out.push(result(item, "done", "already_deleted"));
    else if (!sameSnapshot(now, item.before)) out.push(result(item, "conflict", "changed_since_preview"));
    else                                      ready.push(item);
  }
  if (ready.length > 0) await deleteFragments(client, ready.map((i) => i.target_id));
  return [...out, ...ready.map((i) => result(i, "done"))];
}

/**
 * 파편과 그 본문의 사본을 지운다(forget과 같은 연쇄).
 *
 * @param {import("pg").PoolClient} client
 * @param {string[]} ids
 */
export async function deleteFragments(client, ids) {
  const lock = cascadeDeleteLock(ids, null);
  const { rows: locked } = await client.query(lock.sql, lock.params);
  const all  = locked.map((r) => r.id);
  const { rows } = await client.query(`SELECT ${DEINDEX_COLUMNS} FROM ${SCHEMA}.fragments WHERE id = ANY($1::text[])`, [all]);
  await deindexRows(rows, { strict: true });
  await client.query(CASCADE_DELETE_SQL, [all, DELETED_SUMMARY]);
}

/**
 * 항목 묶음을 되돌린다.
 *
 * @param {import("pg").PoolClient} client
 * @param {object} job
 * @param {object[]} items 파편을 다루는 항목만(키 이전의 링크와 사례 항목은 job-finalize.js)
 */
export async function undoBatch(client, job, items) {
  if (job.kind === "unlink") {
    const back = await restoreLinks(client, items.map((i) => i.target_id));
    return items.map((i) => (back.has(i.target_id) ? result(i, "undone") : result(i, "undo_conflict", "changed_after_job")));
  }
  const copies   = items.filter((i) => i.action === "copy");
  const places   = items.filter((i) => i.action !== "copy").map((item) => ({ item, before: item.after, after: item.before }));
  const capacity = new Capacity(client, { lock: true });
  for (const keyId of growingKeys(places)) await capacity.load(keyId);

  const current = await lockSnapshots(client, [...places.map((p) => p.item.target_id), ...copies.map((i) => i.after.id)]);
  const out     = [];
  const ready   = [];
  for (const p of places) {
    const now = current.get(p.item.target_id);
    if (!now)                              out.push(result(p.item, "undo_conflict", "deleted"));
    else if (!sameSnapshot(now, p.before)) out.push(result(p.item, "undo_conflict", "changed_after_job"));
    else                                   ready.push(p);
  }
  const occupied = await recheckOccupants(client, job, ready);
  const writable = [];
  for (const p of ready) {
    const reason = occupied.has(p.item.target_id) ? "duplicate_exists" : await capacity.take(p.before, p.after);
    if (reason) out.push(result(p.item, "undo_conflict", reason));
    else        writable.push(p);
  }
  await clearIdempotencyCollisions(client, writable);
  await writeSnapshots(client, writable, { keepDigests: job.kind === "transfer" });
  out.push(...writable.map((p) => result(p.item, "undone", null, p.item.after)));

  const removable = [];
  for (const item of copies) {
    const now = current.get(item.after.id);
    if (!now)                                out.push(result(item, "undone", "already_deleted", item.after));
    else if (!sameSnapshot(now, item.after)) out.push(result(item, "undo_conflict", "changed_after_job", item.after));
    else                                     removable.push(item);
  }
  if (removable.length > 0) await deleteFragments(client, removable.map((i) => i.after.id));
  return [...out, ...removable.map((i) => result(i, "undone", null, i.after))];
}
