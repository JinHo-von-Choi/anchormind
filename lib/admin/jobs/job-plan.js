/**
 * 작업 미리보기: 대상 파편을 확정해 작업과 항목으로 저장한다
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 미리보기는 파편을 바꾸지 않는다. 고른 파편마다 처리할지(planned), 뺄지(excluded), 충돌인지(conflict)를 정해 항목으로
 * 남기고, 실행은 이 목록만 처리한다. 그래서 미리보기 뒤에 저장된 파편은 작업에 섞이지 않는다.
 */

import { getPrimaryPool }                         from "../../tools/db.js";
import { beginScoped, ROW_SUBJECT }               from "../../tools/row-scope.js";
import { logWarn }                                from "../../logger.js";
import { SCHEMA }                                 from "../../memory/schema.js";
import { NOT_WM_ROW }                             from "../../memory/WorkingMemorySql.js";
import { activeLinkCondition }                    from "../../memory/link/LinkVisibility.js";
import { manualScopeExistsSql }                   from "../../memory/consolidate/RetentionGuard.js";
import { buildFragmentFilters, filterUrl, FragmentFilterError } from "../fragment-filters.js";
import { groupReadersOf, readerSees }             from "../group-access.js";
import { mergeRetentionPolicyRows }               from "../RetentionPolicyStore.js";
import { planLinks }                              from "./job-links.js";
import { JobError, insertJob, readJob }           from "./job-store.js";
import { jobKind, afterOf }                       from "./job-kinds.js";
import { snapshotSql, findOccupants, decideRelocation, hasKeyScopeIndex, Capacity } from "./job-rows.js";

/** 작업 하나가 다루는 파편 수 상한 */
export const JOB_MAX_TARGETS = 50_000;

/** 미리보기 표본 수 */
const SAMPLE_SIZE = 10;

/** 자동 정리를 끈 범위이거나 만료 없음이 걸린 범위의 파편 */
const PROTECTED_SQL = `(${manualScopeExistsSql("f")} OR EXISTS (
  SELECT 1 FROM ${SCHEMA}.key_retention_policies np
   WHERE np.key_id = f.key_id AND np.no_expiry AND (np.workspace IS NULL OR np.workspace = f.workspace)))`;

/** 문자열 배열 입력을 검사한다. */
export function idList(value, field) {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || v === "")) {
    throw new JobError("invalid_selection", `${field} must be an array of ids`, 400, { field });
  }
  return [...new Set(value)];
}

/**
 * 고른 파편의 스냅숏을 읽는다.
 *
 * @param {import("pg").PoolClient} client
 * @param {{ ids?: string[], filter?: object, exclude?: string[] }} selection
 * @returns {Promise<object[]>}
 */
async function loadTargets(client, selection) {
  const params = [];
  let   where;
  if (selection.ids !== undefined) {
    params.push(idList(selection.ids, "selection.ids"));
    where = `f.id = ANY($1::text[]) AND ${NOT_WM_ROW}`;
  } else {
    where = (await buildFragmentFilters(filterUrl(selection.filter), params, client)).join(" AND ");
    if (selection.exclude?.length) {
      params.push(idList(selection.exclude, "selection.exclude"));
      where += ` AND NOT (f.id = ANY($${params.length}::text[]))`;
    }
  }
  params.push(JOB_MAX_TARGETS + 1);
  const { rows } = await client.query(
    snapshotSql(where, `, ${PROTECTED_SQL} AS protected`, `ORDER BY f.id LIMIT $${params.length}`), params);
  if (rows.length > JOB_MAX_TARGETS) {
    throw new JobError("too_many_targets", `a job can handle at most ${JOB_MAX_TARGETS} fragments; narrow the filter`, 400, { limit: JOB_MAX_TARGETS });
  }
  return rows;
}

/** 앵커, 검토 대기, 자동 정리를 끈 범위의 파편을 기본으로 뺄 이유. 빼지 않으면 null이다. */
function defaultExclusion(row, params) {
  if (row.is_anchor && !params.includeAnchors)                     return "anchor";
  if (row.review_state === "pending" && !params.includePending)    return "pending_review";
  if (row.protected && !params.includeProtected)                   return "protected_scope";
  return null;
}

/** 키 id → { name, allowed_workspaces } */
async function readKeys(client, ids) {
  const { rows } = await client.query(
    `SELECT id, name, status, permissions, allowed_workspaces FROM ${SCHEMA}.api_keys WHERE id = ANY($1::text[])`, [ids]);
  return new Map(rows.map((r) => [r.id, r]));
}

/** 대상 workspace가 키의 별칭이면 정식 이름을 알려 주고 거부한다. 별칭으로 옮기면 그 이름으로는 조회되지 않는다. */
async function rejectAliasTarget(client, keyIds, workspace) {
  if (workspace === null || keyIds.length === 0) return;
  const { rows } = await client.query(
    `SELECT alias, workspace FROM ${SCHEMA}.key_workspace_aliases WHERE key_id = ANY($1::text[]) AND alias = $2 LIMIT 1`, [keyIds, workspace]);
  if (rows.length > 0) {
    throw new JobError("workspace_is_alias", `"${workspace}" is an alias of "${rows[0].workspace}"; use that name`, 400, { workspace: rows[0].workspace });
  }
}

/** 종류별 상태 검사. 처리할 수 없는 파편의 이유를 돌려준다. */
function statusExclusion(kind, row, params) {
  if (kind === "restore") return row.trash ? null : "not_in_trash";
  if (kind === "trash") {
    if (!row.trash) return null;
    return (row.trash.kind === "held") === params.hold ? "already_in_trash" : null;
  }
  return null;
}

/** 옮길 필요가 없거나 대상 키가 쓸 수 없는 workspace로 가는 파편을 out에 적고, 자리를 옮길 파편을 돌려준다. */
async function splitByPlace(client, kindName, params, pending, out) {
  const kind    = jobKind(kindName);
  const keys    = await readKeys(client, [...new Set(pending.map((r) => kind.place(r, params).key_id).filter((id) => id !== null))]);
  const targets = [];
  for (const row of pending) {
    const to      = kind.place(row, params);
    const allowed = keys.get(to.key_id)?.allowed_workspaces;
    const moves   = to.key_id !== row.key_id || (to.workspace ?? "") !== (row.workspace ?? "");
    if (!moves && kindName !== "restore") {
      out.set(row.id, { row, state: "excluded", action: null, reason: "already_there" });
    } else if (moves && to.workspace !== null && allowed && !allowed.includes(to.workspace)) {
      out.set(row.id, { row, state: "conflict", action: null, reason: "workspace_not_allowed" });
    } else if (!moves) {
      out.set(row.id, { row, state: "planned", action: kind.action, reason: null });
    } else {
      targets.push({ row, to });
    }
  }
  return targets;
}

/** 자리를 옮길 파편마다 대상 자리에 같은 본문이 있는지 보고 처리 방법을 out에 적는다. */
async function relocateTargets(client, kindName, params, targets, out) {
  const kind            = jobKind(kindName);
  const copy            = params.copy === true;
  const ignoreWorkspace = kindName === "transfer" && await hasKeyScopeIndex(client);
  const occupied = await findOccupants(client, targets.map(({ row, to }) => ({ ...to, id: row.id })), { ignoreWorkspace });
  const taken    = new Map();
  /** 같은 본문이 한 자리로 모이면 유효한 파편 하나만 옮긴다. 그래서 유효한 파편부터 본다. */
  for (const { row, to } of [...targets].sort((a, b) => Number(a.row.valid_to !== null) - Number(b.row.valid_to !== null))) {
    const place    = JSON.stringify([to.key_id, ignoreWorkspace ? null : (to.workspace ?? ""), to.content_hash]);
    const decision = decideRelocation(row, occupied.get(row.id) ?? taken.get(place), { action: copy ? "copy" : kind.action, copy });
    if (decision.state === "planned" && decision.action !== "close_duplicate") taken.set(place, row.valid_to === null ? "live" : "closed");
    /** 휴지통에서 꺼내는 파편은 중복이면 닫을 원본이 없다. 휴지통에 그대로 둔다. */
    if (kindName === "restore" && (decision.action === "close_duplicate" || decision.state === "excluded")) {
      out.set(row.id, { row, state: "conflict", action: null, reason: "duplicate_exists" });
    } else {
      out.set(row.id, { row, ...decision });
    }
  }
}

/**
 * 파편마다 처리 방법을 정한다.
 *
 * @param {import("pg").PoolClient} client
 * @param {string} kindName
 * @param {object} params
 * @param {object[]} rows
 * @returns {Promise<Array<{ row: object, state: string, action: string|null, reason: string|null }>>}
 */
async function decide(client, kindName, params, rows) {
  const kind    = jobKind(kindName);
  const out     = new Map();
  const pending = [];
  for (const row of rows) {
    const reason = (kind.defaultExclusions ? defaultExclusion(row, params) : null) ?? statusExclusion(kindName, row, params);
    if (reason) out.set(row.id, { row, state: "excluded", action: null, reason });
    else pending.push(row);
  }

  if (!kind.place) {
    for (const row of pending) out.set(row.id, { row, state: "planned", action: kind.action, reason: null });
    return rows.map((r) => out.get(r.id));
  }

  const targets = await splitByPlace(client, kindName, params, pending, out);
  await relocateTargets(client, kindName, params, targets, out);
  return rows.map((r) => out.get(r.id));
}

/** 파편 상한과 앵커 상한을 넘는 파편을 충돌로 바꾼다. 키 이전은 상한을 넘으면 실행을 막으므로 넘는 수를 돌려준다. */
async function applyCapacity(client, job, decisions) {
  const capacity = new Capacity(client);
  let   over     = 0;
  for (const d of decisions) {
    if (d.state !== "planned" || !["restore", "transfer", "copy"].includes(d.action)) continue;
    const after  = afterOf(job, { action: d.action, before: d.row }, { now: "", purgeAfter: "", actor: "" });
    const before = d.action === "copy" ? { ...d.row, valid_to: "copy" } : d.row;
    const reason = await capacity.take(before, after);
    if (!reason) continue;
    if (reason === "quota_exceeded" && job.kind === "transfer") { over += 1; continue; }
    Object.assign(d, { state: "conflict", action: null, reason });
  }
  return over;
}

function tally(list, keyOf) {
  const out = {};
  for (const item of list) {
    const key = keyOf(item);
    out[key]  = (out[key] ?? 0) + 1;
  }
  return out;
}

/** 이름과 수의 목록. 많은 순으로 앞의 50개만 남긴다. */
function distribution(list, keyOf) {
  return Object.entries(tally(list, keyOf)).sort((a, b) => b[1] - a[1]).slice(0, 50).map(([name, count]) => ({ name, count }));
}

/** 그룹 공유로 새로 읽게 되는 키와 못 읽게 되는 키 */
async function readerChanges(client, pairs) {
  const readers = new Map();
  const load    = async (keyId) => {
    if (keyId === null) return [];
    if (!readers.has(keyId)) readers.set(keyId, await groupReadersOf(keyId, client));
    return readers.get(keyId);
  };
  const gained = new Map(), lost = new Map();
  for (const { from, to } of pairs) {
    const before = new Map((await load(from.keyId)).filter((r) => readerSees(r, from.workspace)).map((r) => [r.keyId, r.name]));
    const after  = new Map((await load(to.keyId)).filter((r) => readerSees(r, to.workspace)).map((r) => [r.keyId, r.name]));
    for (const [id, name] of after)  if (!before.has(id) && id !== from.keyId) gained.set(id, name);
    for (const [id, name] of before) if (!after.has(id) && id !== to.keyId)    lost.set(id, name);
  }
  const list = (m) => [...m].map(([id, name]) => ({ id, name }));
  return { gained: list(gained), lost: list(lost) };
}

/** 자리를 옮기는 작업에서 서로 다른 (키, workspace) 이동 쌍 */
function movedPlaces(job, planned) {
  const pairs = new Map();
  for (const d of planned) {
    if (d.action === "close_duplicate" || d.action === "copy") continue;
    const to = jobKind(job.kind).place(d.row, job.params);
    const pair = { from: { keyId: d.row.key_id, workspace: d.row.workspace }, to: { keyId: to.key_id, workspace: to.workspace } };
    pairs.set(JSON.stringify(pair), pair);
  }
  return [...pairs.values()];
}

/** 키 이전의 부가 영향: 끊길 링크, 나뉘는 사례 */
async function transferEffects(client, planned, copy) {
  const ids = planned.filter((d) => d.action === "transfer" || d.action === "copy").map((d) => d.row.id);
  const { rows: [links] } = await client.query(
    `SELECT count(*)::int AS n FROM ${SCHEMA}.fragment_links l
      WHERE ${activeLinkCondition("l")} AND (l.from_id = ANY($1::text[])) <> (l.to_id = ANY($1::text[]))`, [ids]);
  if (copy) return { linksNotCopied: links.n };
  const { rows: [cases] } = await client.query(
    `SELECT count(DISTINCT m.case_id)::int AS n
       FROM ${SCHEMA}.fragments m
      WHERE m.id = ANY($1::text[]) AND m.case_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM ${SCHEMA}.fragments o
                     WHERE o.case_id = m.case_id AND o.key_id IS NOT DISTINCT FROM m.key_id AND NOT (o.id = ANY($1::text[])))`, [ids]);
  return { linksCut: links.n, casesSplit: cases.n };
}

/** 종류마다 미리보기에 더 보여 줄 값과 실행을 막는 이유 */
async function effectsOf(client, job, decisions, over) {
  const planned  = decisions.filter((d) => d.state === "planned");
  const effects  = { anchors: planned.filter((d) => d.row.is_anchor).length };
  const blockers = [];
  if (["move", "merge", "transfer"].includes(job.kind)) effects.readers = await readerChanges(client, movedPlaces(job, planned));
  if (job.kind === "merge") {
    effects.retentionPolicy = await mergeRetentionPolicyRows(client, job.params.keyId, job.params.from, job.params.to, { apply: false });
  }
  if (job.kind === "transfer") {
    Object.assign(effects, await transferEffects(client, planned, job.params.copy));
    if (over > 0) blockers.push({ code: "quota_exceeded", count: over });
    const outside = decisions.filter((d) => d.reason === "workspace_not_allowed");
    if (outside.length > 0) {
      const names = [...new Set(outside.map((d) => jobKind("transfer").place(d.row, job.params).workspace))];
      blockers.push({ code: "workspace_not_allowed", count: outside.length, workspaces: names.slice(0, 20) });
    }
  }
  if (job.kind === "purge" || job.kind === "trash") {
    const ids = planned.map((d) => d.row.id);
    const { rows: [derived] } = await client.query(
      `SELECT count(DISTINCT l.child_id)::int AS n FROM ${SCHEMA}.fragment_lineage l
        WHERE l.parent_id = ANY($1::text[]) AND NOT (l.child_id = ANY($1::text[]))`, [ids]);
    effects.derived = derived.n;
  }
  if (job.kind === "purge" && job.params.historyOfKey) {
    const { rows: [h] } = await client.query(
      `SELECT count(*)::int AS n FROM ${SCHEMA}.link_reconsolidations WHERE key_id = $1`, [job.params.historyOfKey]);
    effects.reconsolidations = h.n;
  }
  return { effects, blockers };
}

/**
 * 미리보기를 만들어 저장한다.
 *
 * @param {{ kind: string, params?: object, selection?: object }} input
 * @param {{ actor: string, pool?: import("pg").Pool }} ctx
 * @returns {Promise<object>} 저장한 작업(readJob 결과)
 */
export async function previewJob(input, { actor, pool = getPrimaryPool() }) {
  const kind      = jobKind(input.kind);
  const params    = kind.normalize(input.params ?? {});
  const selection = kind.selection ? kind.selection(params) : (input.selection ?? {});
  if (!selection.ids && !selection.filter) {
    throw new JobError("invalid_selection", "selection needs ids or filter", 400, { field: "selection" });
  }
  const job    = { id: null, kind: input.kind, params };
  const client = await pool.connect();
  try {
    await beginScoped(pool, client, { subject: ROW_SUBJECT.ADMIN });
    const plan = kind.links ? await planLinks(client, selection, JOB_MAX_TARGETS) : await planFragments(client, job, selection);
    const id   = await insertJob(client, { kind: input.kind, params, selection: storedSelection(selection), createdBy: actor, ...plan });
    const row  = await readJob(client, id);
    await client.query("COMMIT");
    return row;
  } catch (err) {
    await client.query("ROLLBACK").catch((rollbackErr) => logWarn(`[AdminJobs] preview rollback failed: ${rollbackErr.message}`));
    if (err instanceof FragmentFilterError) throw new JobError("invalid_filter", err.message, 400, { field: err.field });
    throw err;
  } finally {
    client.release();
  }
}

/** 작업 이력에 남길 고른 방법. id 목록은 항목에 있으므로 수만 남긴다. */
function storedSelection(selection) {
  if (selection.ids) return { ids: selection.ids.length };
  return { filter: selection.filter, excluded: selection.exclude?.length ?? 0 };
}

/** 파편을 다루는 작업의 항목, 요약, 키 목록 */
async function planFragments(client, job, selection) {
  const { kind, params } = job;
  if (kind === "transfer" && !(await readKeys(client, [params.toKey])).has(params.toKey)) {
    throw new JobError("key_not_found", "target key not found", 404, { field: "toKey" });
  }
  const rows    = await loadTargets(client, selection);
  const keyIds  = [...new Set([...rows.map((r) => r.key_id), params.keyId, params.toKey, params.historyOfKey].filter(Boolean))];
  const target  = params.to !== undefined ? params.to : params.workspace;
  if (target !== undefined) await rejectAliasTarget(client, params.toKey ? [params.toKey] : keyIds, target);

  const decisions = await decide(client, kind, params, rows);
  const over      = await applyCapacity(client, job, decisions);
  const { effects, blockers } = await effectsOf(client, job, decisions, over);
  const planned   = decisions.filter((d) => d.state === "planned");
  const summary   = {
    total       : decisions.length,
    planned     : planned.length,
    actions     : tally(planned, (d) => d.action),
    excluded    : tally(decisions.filter((d) => d.state === "excluded"), (d) => d.reason),
    conflicts   : tally(decisions.filter((d) => d.state === "conflict"), (d) => d.reason),
    byKey       : distribution(planned, (d) => d.row.key_id ?? ""),
    byWorkspace : distribution(planned, (d) => d.row.workspace ?? ""),
    byType      : distribution(planned, (d) => d.row.type ?? ""),
    closed      : planned.filter((d) => d.row.valid_to !== null).length,
    sample      : planned.slice(0, SAMPLE_SIZE).map((d) => d.row.id),
    effects, blockers
  };
  const items = decisions.map(({ row: { protected: _p, ...before }, state, action, reason }) =>
    ({ target_id: before.id, action, state, reason, before }));
  return { items, summary, keyIds };
}
