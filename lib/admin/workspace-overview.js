/**
 * 키 하나의 workspace 구성과 기억 사용량(Workspace 정리 화면, 키 상세)
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 키 id 자리에 master를 보내면 마스터 파편(key_id가 없는 파편)을, 없는 키의 id를 보내면 주인 없는 파편을 본다.
 */

import { getPrimaryPool }            from "../tools/db.js";
import { queryScoped, ROW_SUBJECT }  from "../tools/row-scope.js";
import { SCHEMA }                    from "../memory/schema.js";
import { NOT_WM_ROW }                from "../memory/WorkingMemorySql.js";
import { isProjectWorkspace, normalizeWorkspaceName, pathTail } from "../memory/workspaceName.js";
import { selectedKeyConditions, MASTER_KEY } from "./admin-key-filter.js";
import { listWorkspaceAliases }              from "./WorkspaceAliasStore.js";
import { sharedReadsOf }             from "./group-access.js";
import { countActiveJobs }           from "./jobs/job-store.js";

/** 최근에 이 키의 기억을 읽은 다른 키를 보는 기간(일) */
export const READERS_DAYS = 7;

/** 추천 묶음마다 보여 주는 표본 파편 수 */
const SUGGESTION_SAMPLE = 5;

const run = (sql, params) => queryScoped(getPrimaryPool(), sql, params, ROW_SUBJECT.ADMIN);

/** 키 조건과 바인딩. 앞에 AND를 붙이지 않는다. */
function keyCondition(keyId) {
  const params = [];
  const [sql]  = selectedKeyConditions(params, "key_id", [keyId]);
  return { params, sql };
}

const COUNTS = `count(*) FILTER (WHERE valid_to IS NULL)::int AS live,
            count(*) FILTER (WHERE valid_to IS NOT NULL AND tr.fragment_id IS NULL)::int AS closed,
            count(*) FILTER (WHERE tr.kind = 'trash')::int AS trash,
            count(*) FILTER (WHERE tr.kind = 'held')::int AS held,
            count(*) FILTER (WHERE valid_to IS NULL AND is_anchor)::int AS anchors,
            count(*) FILTER (WHERE valid_to IS NULL AND review_state = 'pending')::int AS pending`;

const FROM = `FROM ${SCHEMA}.fragments LEFT JOIN ${SCHEMA}.fragment_trash tr ON tr.fragment_id = id`;

/**
 * workspace 이름마다 화면에 붙일 상태를 정한다.
 *
 *   global        workspace가 없는 전역 파편
 *   key_default   키의 기본 workspace
 *   not_project   홈, 시스템, 임시 폴더처럼 프로젝트가 아닌 경로
 *   alias         이 이름으로 온 요청이 다른 workspace(target)로 간다. 남은 파편은 조회되지 않는다
 *   spelling      같은 경로를 다르게 적은 workspace(target)가 함께 있다
 *   same_name     경로의 마지막 폴더 이름과 같은 workspace(target)가 함께 있다
 *
 * @param {string|null} name
 * @param {{ defaultWorkspace: string|null, aliases: Map<string, string>, names: Set<string> }} ctx
 * @returns {Array<{ state: string, target?: string }>}
 */
export function workspaceStates(name, { defaultWorkspace, aliases, names }) {
  if (name === null) return [{ state: "global" }];
  const states     = [];
  const normalized = normalizeWorkspaceName(name) ?? name;
  if (name === defaultWorkspace)       states.push({ state: "key_default" });
  if (!isProjectWorkspace(normalized)) states.push({ state: "not_project" });
  if (aliases.has(name))               states.push({ state: "alias", target: aliases.get(name) });
  const spelling = [...names].find((other) => other !== name && normalizeWorkspaceName(other) === normalized);
  if (spelling) states.push({ state: "spelling", target: spelling });
  const tail = pathTail(name);
  if (tail && names.has(tail) && !aliases.has(name)) states.push({ state: "same_name", target: tail });
  return states;
}

/**
 * 키의 workspace별 파편 수와 상태.
 *
 * @param {string} keyId
 * @returns {Promise<object>}
 */
export async function workspaceOverview(keyId) {
  const { params, sql } = keyCondition(keyId);
  const { rows } = await run(
    `SELECT NULLIF(workspace, '') AS name, ${COUNTS}, max(created_at) AS last_saved_at
       ${FROM} WHERE ${NOT_WM_ROW} AND ${sql}
      GROUP BY NULLIF(workspace, '') ORDER BY live DESC, name NULLS FIRST`, params);
  const { rows: [key] } = await run(`SELECT name, status, default_workspace FROM ${SCHEMA}.api_keys WHERE id = $1`, [keyId]);
  const aliasRows = key ? await listWorkspaceAliases(keyId) : [];
  const ctx = {
    defaultWorkspace: key?.default_workspace ?? null,
    aliases         : new Map(aliasRows.map((a) => [a.alias, a.workspace])),
    names           : new Set(rows.map((r) => r.name).filter(Boolean))
  };
  return {
    keyId,
    keyName         : key?.name ?? null,
    exists          : Boolean(key) || keyId === MASTER_KEY,
    defaultWorkspace: ctx.defaultWorkspace,
    aliases         : aliasRows,
    workspaces      : rows.map((r) => ({ ...r, states: workspaceStates(r.name, ctx) }))
  };
}

/**
 * 출발 workspace의 파편을 세션으로 추정한 workspace별로 묶는다. 같은 세션의 다른 파편이 workspace를 하나만 썼을 때만
 * 추천한다. 프로젝트가 아닌 경로는 추천하지 않는다.
 *
 * @param {string} keyId
 * @param {string|null} from null이면 전역 파편
 * @returns {Promise<{ total: number, suggestions: Array<{ workspace: string, count: number, sample: object[] }> }>}
 */
export async function suggestMoves(keyId, from) {
  const { params, sql } = keyCondition(keyId);
  params.push(from ?? "");
  const origin = `$${params.length}`;
  const source = `valid_to IS NULL AND ${NOT_WM_ROW} AND ${sql} AND COALESCE(workspace, '') = ${origin}`;
  const { rows: [{ total }] } = await run(`SELECT count(*)::int AS total FROM ${SCHEMA}.fragments WHERE ${source}`, params);
  const { rows } = await run(
    `WITH src AS (
       SELECT id, session_id, content, topic, type, created_at FROM ${SCHEMA}.fragments
        WHERE ${source} AND session_id IS NOT NULL
     ), guess AS (
       SELECT session_id, min(workspace) AS workspace FROM ${SCHEMA}.fragments
        WHERE ${sql} AND session_id IN (SELECT session_id FROM src)
          AND COALESCE(workspace, '') <> '' AND workspace <> ${origin}
        GROUP BY session_id HAVING count(DISTINCT workspace) = 1
     ), ranked AS (
       SELECT g.workspace, s.id, s.topic, s.type, left(s.content, 160) AS preview,
              count(*) OVER (PARTITION BY g.workspace)::int AS n,
              row_number() OVER (PARTITION BY g.workspace ORDER BY s.created_at DESC) AS rank
         FROM src s JOIN guess g USING (session_id)
     )
     SELECT workspace, n AS count,
            jsonb_agg(jsonb_build_object('id', id, 'topic', topic, 'type', type, 'preview', preview) ORDER BY rank) AS sample
       FROM ranked WHERE rank <= ${SUGGESTION_SAMPLE} GROUP BY workspace, n ORDER BY n DESC`, params);
  return { total, suggestions: rows.filter((r) => isProjectWorkspace(normalizeWorkspaceName(r.workspace) ?? r.workspace)) };
}

/**
 * 키에 남은 기억의 수. 키 비우기와 키 삭제 화면이 쓴다.
 *
 * @param {string} keyId
 * @returns {Promise<object>}
 */
export async function keyMemoryUsage(keyId) {
  const { params, sql } = keyCondition(keyId);
  const [{ rows: [counts] }, { rows: [history] }, jobs, readers] = await Promise.all([
    run(`SELECT count(*)::int AS total, ${COUNTS} ${FROM} WHERE ${NOT_WM_ROW} AND ${sql}`, params),
    run(`SELECT count(*)::int AS n FROM ${SCHEMA}.link_reconsolidations WHERE key_id = $1`, [keyId]),
    countActiveJobs(getPrimaryPool(), keyId),
    sharedReadsOf(keyId, READERS_DAYS)
  ]);
  return { keyId, ...counts, reconsolidations: history.n, activeJobs: jobs, readersDays: READERS_DAYS, readers };
}

/**
 * 없는 키를 가리키는 파편을 키 id별로 센다.
 *
 * @returns {Promise<Array<{ key_id: string, live: number, closed: number }>>}
 */
export async function orphanedKeys() {
  const { rows } = await run(
    `SELECT key_id, ${COUNTS}, max(created_at) AS last_saved_at
       ${FROM}
      WHERE key_id IS NOT NULL AND ${NOT_WM_ROW}
        AND NOT EXISTS (SELECT 1 FROM ${SCHEMA}.api_keys owner WHERE owner.id = key_id)
      GROUP BY key_id ORDER BY live DESC`, []);
  return rows;
}
