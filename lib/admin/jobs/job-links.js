/**
 * 링크 끊기 작업과, 키 이전이 한쪽만 옮겨 남긴 링크의 정리
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 끊은 링크는 unlink 도구와 같은 표시(delete_reason)를 남긴다. 그래서 자동 링크 경로가 되살리지 않고, 작업을 되돌리면
 * 다시 나온다.
 */

import { SCHEMA }     from "../../memory/schema.js";
import { queryScoped, ROW_SUBJECT } from "../../tools/row-scope.js";
import { JobError }   from "./job-store.js";
import { activeLinkCondition, automaticLinkCondition, UNLINK_DELETE_REASON } from "../../memory/link/LinkVisibility.js";

const LINK_FIELDS = `l.id::text AS id, l.from_id, l.to_id, l.relation_type, l.producer,
  a.key_id AS from_key, b.key_id AS to_key, a.workspace AS from_workspace, b.workspace AS to_workspace`;

/** 활성 링크와 그 양 끝 파편 */
const LINK_FROM = `FROM ${SCHEMA}.fragment_links l
  JOIN ${SCHEMA}.fragments a ON a.id = l.from_id AND ${activeLinkCondition("l")}
  JOIN ${SCHEMA}.fragments b ON b.id = l.to_id`;

/** 양쪽이 유효하고 서로 다른 workspace에 있는 링크. 한쪽이 전역이면 섞인 것으로 보지 않는다. */
const CROSS_WORKSPACE_SQL = `a.valid_to IS NULL AND b.valid_to IS NULL
  AND COALESCE(a.workspace, '') <> '' AND COALESCE(b.workspace, '') <> '' AND a.workspace <> b.workspace`;

/** 양쪽이 유효하고 소유자(API 키, 마스터 키)가 서로 다른 링크. 같은 그룹의 키는 기억을 함께 쓰므로 뺀다. */
const CROSS_OWNER_SQL = `a.valid_to IS NULL AND b.valid_to IS NULL AND a.key_id IS DISTINCT FROM b.key_id
  AND NOT EXISTS (SELECT 1 FROM ${SCHEMA}.api_key_group_members ga JOIN ${SCHEMA}.api_key_group_members gb ON gb.group_id = ga.group_id
                   WHERE ga.key_id = a.key_id AND gb.key_id = b.key_id)`;

/** 정리 대상 조건. between은 무엇이 다른 링크를 찾는지다. */
const BETWEEN = Object.freeze({ workspace: CROSS_WORKSPACE_SQL, owner: CROSS_OWNER_SQL });

const betweenSql = (between = "workspace") => {
  if (!Object.hasOwn(BETWEEN, between)) throw new JobError("invalid_selection", "between must be workspace or owner", 400, { field: "between" });
  return BETWEEN[between];
};

/** 링크 조건: 키와 workspace로 좁힌다. 어느 한쪽이 맞으면 고른다. */
function scopeConditions(params, { key_id: keyId, workspace } = {}) {
  const out = [];
  if (keyId)     { params.push(keyId);     out.push(`$${params.length} IN (a.key_id, b.key_id)`); }
  if (workspace) { params.push(workspace); out.push(`$${params.length} IN (a.workspace, b.workspace)`); }
  return out;
}

/**
 * workspace(또는 소유자)가 다른 파편을 잇는 링크 목록.
 *
 * @param {import("pg").Pool} pool
 * @param {{ between?: "workspace"|"owner", key_id?: string, workspace?: string, limit: number, offset: number }} opts
 * @returns {Promise<{ total: number, links: object[] }>}
 */
export async function listCrossWorkspaceLinks(pool, { limit, offset, between, ...scope }) {
  const params = [];
  const where  = [betweenSql(between), ...scopeConditions(params, scope)].join(" AND ");
  const { rows: [count] } = await queryScoped(pool,
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE ${automaticLinkCondition("l")})::int AS automatic ${LINK_FROM} WHERE ${where}`,
    params, ROW_SUBJECT.ADMIN);
  const { rows } = await queryScoped(pool,
    `SELECT ${LINK_FIELDS}, ${automaticLinkCondition("l")} AS automatic, l.created_at,
            left(a.content, 160) AS from_preview, left(b.content, 160) AS to_preview
       ${LINK_FROM} WHERE ${where}
      ORDER BY l.created_at DESC, l.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset], ROW_SUBJECT.ADMIN);
  return { total: count.total, automatic: count.automatic, links: rows };
}

/** 소유자가 다른 링크의 수 */
export async function countCrossOwnerLinks(pool) {
  const { rows: [row] } = await queryScoped(pool,
    `SELECT count(*)::int AS total ${LINK_FROM} WHERE ${CROSS_OWNER_SQL}`, [], ROW_SUBJECT.ADMIN);
  return row;
}

/**
 * 끊을 링크의 항목을 만든다. selection.ids는 링크 id이고, selection.filter는 workspace(또는 소유자)가 다른 자동 링크
 * 전체다.
 *
 * @param {import("pg").PoolClient} client
 * @param {{ ids?: string[], filter?: { between?: string, key_id?: string, workspace?: string }, exclude?: string[] }} selection
 * @param {number} max
 */
export async function planLinks(client, selection, max) {
  const params = [];
  let   where;
  const numeric = (list) => {
    if (!Array.isArray(list) || list.some((v) => !/^\d{1,18}$/.test(String(v)))) {
      throw new JobError("invalid_selection", "link ids must be integers", 400, { field: "selection" });
    }
    return list.map(String);
  };
  if (selection.ids) {
    params.push(numeric(selection.ids));
    where = "l.id = ANY($1::bigint[])";
  } else {
    where = [betweenSql(selection.filter?.between), automaticLinkCondition("l"), ...scopeConditions(params, selection.filter)].join(" AND ");
    if (selection.exclude?.length) {
      params.push(numeric(selection.exclude));
      where += ` AND NOT (l.id = ANY($${params.length}::bigint[]))`;
    }
  }
  params.push(max + 1);
  const { rows } = await client.query(`SELECT ${LINK_FIELDS} ${LINK_FROM} WHERE ${where} ORDER BY l.id LIMIT $${params.length}`, params);
  if (rows.length > max) throw new JobError("too_many_targets", `a job can handle at most ${max} links`, 400, { limit: max });

  const count = (keyOf) => Object.entries(rows.reduce((acc, r) => ({ ...acc, [keyOf(r)]: (acc[keyOf(r)] ?? 0) + 1 }), {}))
    .map(([name, n]) => ({ name, count: n }));
  return {
    items  : rows.map((r) => ({ target_id: r.id, action: "unlink", state: "planned", reason: null, before: r })),
    keyIds : [...new Set(rows.flatMap((r) => [r.from_key, r.to_key]).filter(Boolean))],
    summary: {
      total: rows.length, planned: rows.length, actions: { unlink: rows.length }, excluded: {}, conflicts: {}, links: true,
      byKey: count((r) => r.from_key ?? ""), byWorkspace: count((r) => `${r.from_workspace ?? ""} → ${r.to_workspace ?? ""}`),
      byType: count((r) => r.relation_type), closed: 0, sample: [], effects: {}, blockers: []
    }
  };
}

/**
 * 링크를 끊는다. 이미 끊긴 링크는 결과에서 빠진다.
 *
 * @param {{ query: Function }} client
 * @param {string[]} ids
 * @returns {Promise<Set<string>>} 끊은 링크 id
 */
export async function cutLinks(client, ids) {
  const { rows } = await client.query(
    `UPDATE ${SCHEMA}.fragment_links SET deleted_at = NOW(), delete_reason = $2
      WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL RETURNING id::text AS id`, [ids, UNLINK_DELETE_REASON]);
  return new Set(rows.map((r) => r.id));
}

/**
 * 끊은 링크를 되살린다. 그사이 되살아났거나 지워진 링크는 결과에서 빠진다.
 *
 * @param {{ query: Function }} client
 * @param {string[]} ids
 * @returns {Promise<Set<string>>}
 */
export async function restoreLinks(client, ids) {
  const { rows } = await client.query(
    `UPDATE ${SCHEMA}.fragment_links SET deleted_at = NULL, delete_reason = NULL
      WHERE id = ANY($1::bigint[]) AND deleted_at IS NOT NULL AND delete_reason = $2 RETURNING id::text AS id`, [ids, UNLINK_DELETE_REASON]);
  return new Set(rows.map((r) => r.id));
}
