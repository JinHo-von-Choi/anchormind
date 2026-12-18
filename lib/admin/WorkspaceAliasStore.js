/**
 * Admin: 키별 workspace 별칭(key_workspace_aliases, migration-079)
 *
 * 작성자: 최진호
 * 작성일: 2026-11-04
 *
 * 별칭은 요청에 들어온 workspace 이름을 정식 이름으로 바꾼다(lib/keys/workspace-alias.js). 별칭 이름으로 이미 저장된
 * 파편은 합치기 작업(lib/admin/jobs/, merge)이 정식 이름으로 옮긴다. 별칭 제안은 경로형 workspace 가운데 마지막 조각과 같은 일반
 * workspace가 같은 키에 이미 있는 것만 고른다. 마지막 조각만 같은 서로 다른 경로를 자동으로 합치지 않는다.
 */

import { getPrimaryPool } from "../tools/db.js";
import { SCHEMA }         from "../memory/schema.js";
import { queryScoped, ROW_SUBJECT } from "../tools/row-scope.js";
import { isPathLike, pathTail }     from "../memory/workspaceName.js";

/** 입력 오류 */
export class WorkspaceAliasError extends Error {
  constructor(message) {
    super(message);
    this.name = "WorkspaceAliasError";
  }
}

/**
 * 별칭 입력을 검사한다. workspace가 null이면 별칭을 지운다.
 *
 * @param {unknown} alias
 * @param {unknown} workspace
 * @returns {{ alias: string, workspace: string|null }}
 */
export function normalizeAliasInput(alias, workspace) {
  if (typeof alias !== "string" || alias.trim() === "" || alias.length > 4096) {
    throw new WorkspaceAliasError("alias must be a 1-4096 character workspace name");
  }
  if (workspace !== null && (typeof workspace !== "string" || workspace.trim() === "" || workspace.length > 128)) {
    throw new WorkspaceAliasError("workspace must be null (remove) or a 1-128 character name");
  }
  const a = alias.trim();
  const w = workspace === null ? null : workspace.trim();
  if (a === w) throw new WorkspaceAliasError("alias and workspace must differ");
  return { alias: a, workspace: w };
}

/**
 * @param {string} keyId
 * @returns {Promise<Array<{ alias: string, workspace: string, created_at: string }>>}
 */
export async function listWorkspaceAliases(keyId) {
  const { rows } = await getPrimaryPool().query(
    `SELECT alias, workspace, created_at FROM ${SCHEMA}.key_workspace_aliases WHERE key_id = $1 ORDER BY workspace, alias`,
    [keyId]
  );
  return rows;
}

/**
 * 별칭을 넣거나 바꾸거나(workspace) 지운다(null). 사슬(정식 이름이 다른 별칭이거나, 별칭이 다른 별칭의 정식 이름)은
 * 거부한다.
 *
 * @param {string} keyId
 * @param {{ alias: string, workspace: string|null }} input normalizeAliasInput 결과
 * @returns {Promise<{ alias: string, previous: string|null, workspace: string|null }>}
 */
export async function setWorkspaceAlias(keyId, { alias, workspace }) {
  const pool = getPrimaryPool();
  const { rows } = await pool.query(
    `SELECT alias, workspace FROM ${SCHEMA}.key_workspace_aliases WHERE key_id = $1 AND (alias = ANY($2::text[]) OR workspace = $3)`,
    [keyId, workspace === null ? [alias] : [alias, workspace], alias]
  );
  const previous = rows.find((r) => r.alias === alias)?.workspace ?? null;
  if (workspace === null) {
    await pool.query(`DELETE FROM ${SCHEMA}.key_workspace_aliases WHERE key_id = $1 AND alias = $2`, [keyId, alias]);
    return { alias, previous, workspace: null };
  }
  if (rows.some((r) => r.alias === workspace)) throw new WorkspaceAliasError(`"${workspace}" is itself an alias; point to its workspace instead`);
  if (rows.some((r) => r.workspace === alias)) throw new WorkspaceAliasError(`"${alias}" is the workspace of other aliases; it cannot become an alias`);
  await pool.query(
    `INSERT INTO ${SCHEMA}.key_workspace_aliases (key_id, alias, workspace) VALUES ($1, $2, $3)
     ON CONFLICT (key_id, alias) DO UPDATE SET workspace = EXCLUDED.workspace`,
    [keyId, alias, workspace]
  );
  return { alias, previous, workspace };
}

/**
 * 별칭 후보. 키마다 경로형 workspace의 마지막 조각과 같은 일반 workspace가 이미 있으면 후보다.
 *
 * @param {string|null} [keyId] 없으면 모든 키
 * @returns {Promise<Array<{ keyId: string, alias: string, workspace: string, aliasFragments: number, workspaceFragments: number }>>}
 */
export async function suggestWorkspaceAliases(keyId = null) {
  const params    = keyId == null ? [] : [keyId];
  const keyFilter = keyId == null ? "" : "AND key_id = $1";
  const { rows } = await queryScoped(getPrimaryPool(),
    `SELECT key_id, workspace, count(*)::int AS n
       FROM ${SCHEMA}.fragments
      WHERE key_id IS NOT NULL AND workspace IS NOT NULL AND valid_to IS NULL
        ${keyFilter}
      GROUP BY key_id, workspace`,
    params, ROW_SUBJECT.ADMIN
  );
  const byKey = new Map();
  for (const r of rows) {
    if (!byKey.has(r.key_id)) byKey.set(r.key_id, new Map());
    byKey.get(r.key_id).set(r.workspace, r.n);
  }
  const out = [];
  for (const [k, names] of byKey) {
    for (const [name, n] of names) {
      const tail = pathTail(name);
      if (tail && !isPathLike(tail) && names.has(tail)) {
        out.push({ keyId: k, alias: name, workspace: tail, aliasFragments: n, workspaceFragments: names.get(tail) });
      }
    }
  }
  return out.sort((a, b) => b.aliasFragments - a.aliasFragments);
}
