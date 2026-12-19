/**
 * 요청 workspace의 해석: 정규화, 별칭, 프로젝트가 아닌 경로
 *
 * 작성자: 최진호
 * 작성일: 2026-11-04
 *
 * 도구 호출 인자의 workspace(일괄 저장은 항목마다)를 서버가 쓰는 이름으로 바꾼다. 신뢰 맥락을 붙이기 전
 * (jsonrpc.handleToolsCall)에 한 번 부르므로, 이후의 허가 판정(allowed_workspaces), 그룹 공유 workspace 판정,
 * 저장과 읽기 범위가 모두 같은 이름을 쓴다.
 *
 *   1. 별칭이면 정식 이름으로 바꾼다. 별칭은 한 단계만 따른다(저장소가 사슬을 만들지 않는다)
 *   2. 경로 표기(구분자, 끝 구분자, 드라이브 문자)를 하나로 맞춘다(lib/memory/workspaceName.js)
 *   3. 홈, 시스템, 임시 폴더처럼 프로젝트가 아닌 경로는 지정하지 않은 것으로 보고 세션 workspace나 키 기본값을 쓴다.
 *      대신 쓸 값이 없으면 보낸 이름을 그대로 쓴다. 지우면 전역으로 저장되어 모든 workspace의 recall에 나온다
 *   4. 같은 경로를 다른 표기로 저장한 파편이 있으면 파편이 가장 많은 표기를 쓴다. 저장된 값은 고치지 않는다
 */

import { getPrimaryPool }            from "../tools/db.js";
import { queryScoped, ROW_SUBJECT }  from "../tools/row-scope.js";
import { logWarn }                   from "../logger.js";
import { SCHEMA }                    from "../memory/schema.js";
import { isPathLike, isProjectWorkspace, normalizeWorkspaceName, spellingsOf } from "../memory/workspaceName.js";
import { getAllowedWorkspaces, getWorkspaceAliases } from "./policy.js";
import { sessionWorkspaceName }      from "../session-workspace-name.js";

/** 저장된 표기를 기억하는 시간과 항목 수 상한 */
const SPELLING_CACHE_TTL_MS = 5 * 60 * 1000;
const SPELLING_CACHE_MAX    = 5000;

const _spellingCache = new Map();

/**
 * 키가 저장에 쓴 표기 가운데 유효 파편이 가장 많은 것. 없으면 정규화한 표기다.
 *
 * @param {string|null} keyId
 * @param {string} normalized
 * @param {string[]} candidates
 * @returns {Promise<string>}
 */
export async function storedSpelling(keyId, normalized, candidates) {
  const cacheKey = `${keyId ?? ""}\u0000${normalized}`;
  const cached   = _spellingCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  let value = normalized;
  try {
    const { rows } = await queryScoped(getPrimaryPool(),
      `SELECT workspace FROM ${SCHEMA}.fragments
        WHERE key_id IS NOT DISTINCT FROM $1 AND workspace = ANY($2::text[]) AND valid_to IS NULL
        GROUP BY workspace ORDER BY count(*) DESC, (workspace = $3) DESC LIMIT 1`,
      [keyId, candidates, normalized], ROW_SUBJECT.SYSTEM);
    value = rows[0]?.workspace ?? normalized;
  } catch (err) {
    logWarn(`[WorkspaceAlias] stored spelling lookup failed for keyId=${keyId}: ${err.message}`);
  }
  if (_spellingCache.size >= SPELLING_CACHE_MAX) _spellingCache.delete(_spellingCache.keys().next().value);
  _spellingCache.set(cacheKey, { value, expiresAt: Date.now() + SPELLING_CACHE_TTL_MS });
  return value;
}

/**
 * workspace 이름 하나를 해석한다.
 *
 * @param {string|null} keyId
 * @param {string} raw
 * @param {{ aliasesOf?: Function, allowedOf?: Function, spellingOf?: Function }} [deps]
 * @returns {Promise<{ workspace: string|null, notProject: boolean }>} 빈 이름과 프로젝트가 아닌 경로는 workspace가 null이다
 */
export async function canonicalWorkspace(keyId, raw,
  { aliasesOf = getWorkspaceAliases, allowedOf = getAllowedWorkspaces, spellingOf = storedSpelling } = {}) {
  const normalized = normalizeWorkspaceName(raw);
  if (normalized === null) return { workspace: null, notProject: false };
  const spellings  = spellingsOf(normalized, raw);
  if (keyId != null) {
    const aliases = await aliasesOf(keyId);
    const hit     = spellings.find((name) => aliases.has(name));
    if (hit !== undefined) return { workspace: aliases.get(hit), notProject: false };
  }
  if (!isProjectWorkspace(normalized)) return { workspace: null, notProject: true };
  if (!isPathLike(normalized))         return { workspace: normalized, notProject: false };

  /** 허용 목록이 있는 키는 목록에 적힌 표기를 쓴다. 다른 표기로 바꾸면 허가된 요청이 거부된다. */
  const allowed = keyId == null ? null : await allowedOf(keyId);
  const listed  = Array.isArray(allowed) ? spellings.find((name) => allowed.includes(name)) : undefined;
  return { workspace: listed ?? await spellingOf(keyId, normalized, spellings), notProject: false };
}

/**
 * 호출 인자의 workspace를 제자리에서 해석한다. 프로젝트가 아닌 경로는 대신 쓸 workspace가 있을 때만 인자에서 지운다.
 * 일괄 저장 항목은 호출의 workspace도 대신 쓸 값이다. 빈 문자열은 전역을 뜻하는
 * 명시 값이므로 남긴다. 지우면 세션 workspace나 키 기본값이 대신 쓰여 전역으로 저장할 방법이 없어진다.
 *
 * @param {object} args 도구 호출 인자(제자리에서 바꾼다)
 * @param {string|null} keyId
 * @param {{ aliasesOf?: Function, allowedOf?: Function, spellingOf?: Function, hasFallback?: boolean }} [deps]
 *   hasFallback은 세션 workspace나 키 기본값이 있는지다
 * @returns {Promise<{ changed: Array<{ from: string, to: string }>, notProject: string[], kept: string[] }>}
 *   kept는 notProject 가운데 대신 쓸 값이 없어 그대로 둔 이름이다
 */
export async function resolveWorkspaceAliases(args, keyId, { hasFallback = false, ...deps } = {}) {
  const out = { changed: [], notProject: [], kept: [] };
  if (!args || typeof args !== "object" || Array.isArray(args)) return out;

  const holders = [args, ...(Array.isArray(args.fragments) ? args.fragments : [])]
    .filter((holder) => holder && typeof holder === "object" && typeof holder.workspace === "string");
  const seen    = new Map();
  for (const holder of holders) {
    const raw = holder.workspace;
    if (!seen.has(raw)) seen.set(raw, await canonicalWorkspace(keyId, raw, deps));
    const { workspace, notProject } = seen.get(raw);
    if (notProject && !out.notProject.includes(raw)) out.notProject.push(raw);
    if (workspace === raw) continue;
    if (notProject) {
      if (hasFallback || (holder !== args && typeof args.workspace === "string")) delete holder.workspace;
      else if (!out.kept.includes(raw)) out.kept.push(raw);
    } else if (workspace === null) {
      holder.workspace = "";
    } else {
      out.changed.push({ from: raw, to: workspace });
      holder.workspace = workspace;
    }
  }
  return out;
}

/**
 * 이미 해석해 둔 이름(세션 workspace, 세션 활동 기록)을 지금의 별칭으로 바꾼다. 이름을 적어 둔 뒤에 별칭이 생기거나
 * workspace를 합치면 적어 둔 이름은 옛 이름이기 때문이다. 같은 이름이 되면 하나만 남긴다.
 *
 * @param {string|null} keyId
 * @param {string[]} names
 * @param {(keyId: string|null) => Promise<Map<string, string>>} [aliasesOf]
 * @returns {Promise<string[]>}
 */
export async function followAliases(keyId, names, aliasesOf = getWorkspaceAliases) {
  if (names.length === 0) return [];
  const aliases = await aliasesOf(keyId);
  return [...new Set(names.map((name) => aliases.get(name) ?? name))];
}

/**
 * tools/call 요청의 인자(params.arguments)에 resolveWorkspaceAliases를 적용한다. 키 id는 신뢰 세션에서 읽는다.
 *
 * @param {{ arguments?: unknown }} params
 * @param {{ keyId?: string|null, defaultWorkspace?: string|null, sessionWorkspace?: object|null }|null} sessionData
 * @returns {Promise<{ changed: Array<{ from: string, to: string }>, notProject: string[], kept: string[] }>}
 */
export function resolveRequestWorkspaceAliases(params, sessionData) {
  const hasFallback = Boolean(sessionWorkspaceName(sessionData) ?? sessionData?.defaultWorkspace);
  return resolveWorkspaceAliases(params?.arguments, sessionData?.keyId ?? null, { hasFallback });
}
