/**
 * 여러 파편 작업이 파편 행을 읽고, 자리를 정하고, 쓰는 공용 함수
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 작업 항목의 before와 after는 같은 모양의 스냅숏이다. 본문은 담지 않고 본문의 content_hash만 담는다. 실행은 before를
 * 지금 행과 비교해 같을 때만 after로 바꾸고, 되돌리기는 after와 비교해 같을 때만 before로 바꾼다. 시각은 마이크로초까지
 * UTC 문자열로 담아 비교한다.
 */

import { SCHEMA }            from "../../memory/schema.js";
import { anchorLimitPerKey } from "../../config.js";
import { countLiveAnchors, countLiveFragments, countGroupLiveFragments } from "../../memory/read/quotaQueries.js";

/** 중복 조회 한 문장에 넘기는 행 수 */
const LOOKUP_CHUNK = 5000;

/** timestamptz를 마이크로초까지의 UTC 문자열로 바꾸는 식 */
export const utcText = (expr) => `to_char((${expr}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** 스냅숏 열. f는 fragments, tr은 fragment_trash의 별칭이다. */
const SNAPSHOT_COLUMNS = `f.id, f.key_id, f.workspace, f.workspace_source, f.content_hash, f.is_anchor, f.review_state,
       f.type, f.topic, f.idempotency_key, f.session_id, ${utcText("f.valid_to")} AS valid_to,
       CASE WHEN tr.fragment_id IS NULL THEN NULL ELSE jsonb_build_object(
         'kind', tr.kind, 'job_id', tr.job_id, 'trashed_by', tr.trashed_by,
         'trashed_at', ${utcText("tr.trashed_at")}, 'purge_after', ${utcText("tr.purge_after")},
         'previous_valid_to', ${utcText("tr.previous_valid_to")}) END AS trash`;

const SNAPSHOT_FROM = `FROM ${SCHEMA}.fragments f LEFT JOIN ${SCHEMA}.fragment_trash tr ON tr.fragment_id = f.id`;

/** 미리보기 뒤에 바뀌었는지 볼 때 비교하는 필드 */
const COMPARED = Object.freeze(["key_id", "workspace", "valid_to", "content_hash", "is_anchor", "review_state"]);

/**
 * 파편 행을 읽는 동안 쓰는 질의. 열 이름에 별칭이 없는 조건을 그대로 붙일 수 있다.
 *
 * @param {string} where
 * @param {string} extra SELECT 끝에 더할 열(앞에 쉼표)
 * @param {string} tail  ORDER BY와 LIMIT
 * @returns {string}
 */
export function snapshotSql(where, extra = "", tail = "ORDER BY f.id") {
  return `SELECT ${SNAPSHOT_COLUMNS}${extra} ${SNAPSHOT_FROM} WHERE ${where} ${tail}`;
}

/**
 * 파편 행을 id 순으로 잠그고 스냅숏을 돌려준다.
 *
 * @param {{ query: Function }} client
 * @param {string[]} ids
 * @returns {Promise<Map<string, object>>}
 */
export async function lockSnapshots(client, ids) {
  if (ids.length === 0) return new Map();
  const { rows } = await client.query(snapshotSql("f.id = ANY($1::text[])", "", "ORDER BY f.id FOR UPDATE OF f"), [ids]);
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * 두 스냅숏의 비교 필드와 휴지통 종류가 같은지 본다.
 *
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
export function sameSnapshot(a, b) {
  return COMPARED.every((field) => (a[field] ?? null) === (b[field] ?? null))
    && (a.trash?.kind ?? null) === (b.trash?.kind ?? null);
}

/** @returns {Promise<string>} 트랜잭션 시각(마이크로초 UTC 문자열) */
export async function transactionTime(client) {
  const { rows } = await client.query(`SELECT ${utcText("now()")} AS now`);
  return rows[0].now;
}

/**
 * 키 범위 유일 색인(한 키 안에서 workspace와 관계없이 본문이 하나)이 남아 있는 설치인지 본다.
 *
 * @param {{ query: Function }} client
 * @returns {Promise<boolean>}
 */
export async function hasKeyScopeIndex(client) {
  const { rows } = await client.query(
    `SELECT 1 FROM pg_indexes WHERE schemaname = $1 AND indexname = 'uq_frag_hash_per_key'`, [SCHEMA]);
  return rows.length > 0;
}

/**
 * 파편이 갈 자리에 같은 본문의 파편이 이미 있는지 찾는다.
 *
 * @param {{ query: Function }} client
 * @param {Array<{ id: string, key_id: string|null, workspace: string|null, content_hash: string }>} targets 갈 자리
 * @param {{ ignoreWorkspace?: boolean }} [opts] 키 범위 유일 색인이 있고 키를 옮길 때 true
 * @returns {Promise<Map<string, "live"|"closed">>} 파편 id → 이미 있는 파편의 상태
 */
export async function findOccupants(client, targets, { ignoreWorkspace = false } = {}) {
  const out = new Map();
  const ws  = ignoreWorkspace ? "" : "AND COALESCE(f.workspace, '') = COALESCE(t.ws, '')";
  for (const master of [false, true]) {
    const group = targets.filter((t) => (t.key_id === null) === master);
    for (let i = 0; i < group.length; i += LOOKUP_CHUNK) {
      const chunk = group.slice(i, i + LOOKUP_CHUNK);
      const { rows } = await client.query(
        `SELECT t.id, bool_or(f.valid_to IS NULL) AS live
           FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS t(id, key_id, ws, hash)
           JOIN ${SCHEMA}.fragments f
             ON ${master ? "f.key_id IS NULL" : "f.key_id = t.key_id"} AND f.content_hash = t.hash ${ws}
          WHERE f.id <> t.id
          GROUP BY t.id`,
        [chunk.map((t) => t.id), chunk.map((t) => t.key_id), chunk.map((t) => t.workspace), chunk.map((t) => t.content_hash)]
      );
      for (const r of rows) out.set(r.id, r.live ? "live" : "closed");
    }
  }
  return out;
}

/**
 * 파편을 다른 자리로 옮길 때의 처리를 정한다.
 *
 *   대상에 유효한 사본이 있다      유효한 원본은 닫는다. 닫힌 원본은 옮길 이유가 없어 제외한다
 *   대상에 닫힌 사본만 있다        유효한 원본은 충돌로 남긴다. 닫으면 유효한 기억이 사라지기 때문이다
 *   대상에 사본이 없다             옮긴다
 *
 * 복사는 원본을 바꾸지 않으므로 유효한 사본이 있으면 제외한다.
 *
 * @param {object} row 스냅숏
 * @param {"live"|"closed"|undefined} occupant
 * @param {{ action: string, copy?: boolean }} opts action은 옮길 때의 동작 이름
 * @returns {{ state: "planned"|"excluded"|"conflict", action: string|null, reason: string|null }}
 */
export function decideRelocation(row, occupant, { action, copy = false }) {
  if (!occupant) return { state: "planned", action, reason: null };
  const live = row.valid_to === null;
  if (occupant === "live") {
    return live && !copy
      ? { state: "planned", action: "close_duplicate", reason: null }
      : { state: "excluded", action: null, reason: "duplicate_exists" };
  }
  return live
    ? { state: "conflict", action: null, reason: "closed_duplicate" }
    : { state: "excluded", action: null, reason: "duplicate_exists" };
}

/**
 * 파편이 유효해지거나 다른 키로 옮겨 갈 때의 파편 상한과 앵커 상한. 한 트랜잭션 안에서 남은 자리를 줄여 가며 판정한다.
 */
export class Capacity {
  /**
   * @param {{ query: Function }} client
   * @param {{ lock?: boolean }} [opts] lock이면 키 행과 그룹 행을 잠근다(저장 경로와 같은 순서)
   */
  constructor(client, { lock = false } = {}) {
    this.client = client;
    this.lock   = lock;
    this.keys   = new Map();
  }

  /**
   * 키의 남은 자리를 읽어 둔다. 실행 때는 파편 행을 잠그기 전에 부른다.
   *
   * @param {string} keyId
   */
  async load(keyId) {
    if (this.keys.has(keyId)) return this.keys.get(keyId);
    const { rows: [key] } = await this.client.query(
      `SELECT fragment_limit, permissions FROM ${SCHEMA}.api_keys WHERE id = $1${this.lock ? " FOR UPDATE" : ""}`, [keyId]);
    const { rows: groups } = await this.client.query(
      `SELECT g.id, g.name, (to_jsonb(g) ->> 'fragment_limit')::int AS fragment_limit,
              ARRAY(SELECT m2.key_id FROM ${SCHEMA}.api_key_group_members m2 WHERE m2.group_id = g.id) AS members
         FROM ${SCHEMA}.api_key_groups g
         JOIN ${SCHEMA}.api_key_group_members m ON m.group_id = g.id
        WHERE m.key_id = $1 AND to_jsonb(g) ->> 'fragment_limit' IS NOT NULL
        ORDER BY g.id${this.lock ? " FOR UPDATE OF g" : ""}`, [keyId]);
    const limit = key?.fragment_limit ?? null;
    const state = {
      exists : Boolean(key),
      room   : limit === null ? Infinity : limit - await countLiveFragments(this.client, keyId),
      anchors: (key?.permissions ?? []).includes("anchor")
        ? anchorLimitPerKey() - await countLiveAnchors(this.client, keyId) : 0,
      groups : []
    };
    for (const g of groups) {
      state.groups.push({ members: new Set(g.members), room: g.fragment_limit - await countGroupLiveFragments(this.client, g.id) });
    }
    this.keys.set(keyId, state);
    return state;
  }

  /**
   * 파편 하나가 before에서 after로 바뀔 자리가 있으면 차지하고 null을, 없으면 이유를 돌려준다.
   *
   * @param {object} before
   * @param {object} after
   * @returns {Promise<"quota_exceeded"|"anchor_not_allowed"|null>}
   */
  async take(before, after) {
    if (after.valid_to !== null || after.key_id === null) return null;
    const wasLive = before.valid_to === null;
    const sameKey = before.key_id === after.key_id;
    if (wasLive && sameKey) return null;
    const state  = await this.load(after.key_id);
    const groups = state.groups.filter((g) => !(wasLive && g.members.has(before.key_id)));
    if (state.room <= 0 || groups.some((g) => g.room <= 0)) return "quota_exceeded";
    if (after.is_anchor && state.anchors <= 0) return "anchor_not_allowed";
    state.room -= 1;
    for (const g of groups) g.room -= 1;
    if (after.is_anchor) state.anchors -= 1;
    return null;
  }
}

/** 작업이 자리를 새로 차지하는 키. 파편 행보다 먼저 잠글 키 목록을 만드는 데 쓴다. */
export function growingKeys(pairs) {
  const ids = new Set();
  for (const { before, after } of pairs) {
    if (after.valid_to === null && after.key_id !== null && (before.valid_to !== null || before.key_id !== after.key_id)) ids.add(after.key_id);
  }
  return [...ids].sort();
}

/**
 * 파편 행을 after 스냅숏으로 바꾼다. 파편에 딸린 합성 질의, 주장, 사례 기록의 키와 workspace도 함께 맞추고, 옮기거나
 * 닫은 파편을 출처로 가진 묶음 요약을 지운다(다음 정리 주기가 다시 만든다). 키를 옮기는 작업은 끝날 때 요약을 한 번에
 * 처리하므로 keepDigests를 준다.
 *
 * @param {{ query: Function }} client
 * @param {Array<{ before: object, after: object }>} pairs
 * @param {{ keepDigests?: boolean }} [opts]
 */
export async function writeSnapshots(client, pairs, { keepDigests = false } = {}) {
  if (pairs.length === 0) return;
  const rows = pairs.map(({ before, after }) => ({
    id: before.id, key_id: after.key_id, workspace: after.workspace, workspace_source: after.workspace_source,
    valid_to: after.valid_to, is_anchor: after.is_anchor, idempotency_key: after.idempotency_key
  }));
  const ids = rows.map((r) => r.id);
  await client.query(
    `UPDATE ${SCHEMA}.fragments f
        SET key_id = x.key_id, workspace = x.workspace, workspace_source = x.workspace_source, valid_to = x.valid_to,
            is_anchor = x.is_anchor, idempotency_key = x.idempotency_key
       FROM jsonb_to_recordset($1::jsonb)
         AS x(id text, key_id text, workspace text, workspace_source text, valid_to timestamptz, is_anchor boolean, idempotency_key text)
      WHERE f.id = x.id`,
    [JSON.stringify(rows)]
  );
  await client.query(
    `UPDATE ${SCHEMA}.fragment_synthetic_query q SET key_id = f.key_id, workspace = f.workspace
       FROM ${SCHEMA}.fragments f
      WHERE q.fragment_id = f.id AND f.id = ANY($1::text[])
        AND (q.key_id IS DISTINCT FROM f.key_id OR q.workspace IS DISTINCT FROM f.workspace)`, [ids]);
  await client.query(
    `UPDATE ${SCHEMA}.fragment_claims c SET key_id = f.key_id
       FROM ${SCHEMA}.fragments f
      WHERE c.fragment_id = f.id AND f.id = ANY($1::text[]) AND c.key_id IS DISTINCT FROM f.key_id`, [ids]);
  await client.query(
    `UPDATE ${SCHEMA}.case_events e SET workspace = f.workspace
       FROM ${SCHEMA}.fragments f
      WHERE e.source_fragment_id = f.id AND f.id = ANY($1::text[]) AND e.workspace IS DISTINCT FROM f.workspace`, [ids]);
  if (!keepDigests) await client.query(`DELETE FROM ${SCHEMA}.fragment_digest WHERE source_ids && $1::text[]`, [ids]);
  await writeTrash(client, pairs);
}

/** after에 휴지통 정보가 있으면 넣거나 바꾸고, 없으면 지운다. */
async function writeTrash(client, pairs) {
  const gone = pairs.filter((p) => p.before.trash && !p.after.trash).map((p) => p.before.id);
  const kept = pairs.filter((p) => p.after.trash).map((p) => ({ fragment_id: p.before.id, ...p.after.trash }));
  if (gone.length > 0) await client.query(`DELETE FROM ${SCHEMA}.fragment_trash WHERE fragment_id = ANY($1::text[])`, [gone]);
  if (kept.length === 0) return;
  await client.query(
    `INSERT INTO ${SCHEMA}.fragment_trash (fragment_id, kind, job_id, trashed_by, trashed_at, purge_after, previous_valid_to)
     SELECT x.fragment_id, x.kind, x.job_id, x.trashed_by, x.trashed_at, x.purge_after, x.previous_valid_to
       FROM jsonb_to_recordset($1::jsonb) AS x(fragment_id text, kind text, job_id uuid, trashed_by text,
            trashed_at timestamptz, purge_after timestamptz, previous_valid_to timestamptz)
     ON CONFLICT (fragment_id) DO UPDATE SET kind = EXCLUDED.kind, job_id = EXCLUDED.job_id, trashed_by = EXCLUDED.trashed_by,
            trashed_at = EXCLUDED.trashed_at, purge_after = EXCLUDED.purge_after, previous_valid_to = EXCLUDED.previous_valid_to`,
    [JSON.stringify(kept)]
  );
}
