/**
 * 저장 호출의 workspace 판정
 *
 * 작성자: 최진호
 * 작성일: 2026-10-13
 *
 * remember, batch_remember, reflect가 인자, 세션, 키 기본값 어디에서도 workspace를 얻지 못하면 파편은 전역(NULL)으로
 * 저장되어 모든 workspace의 recall 결과에 섞인다. MEMENTO_MISSING_WORKSPACE(reject|warn|allow, 기본 reject)에 따라
 * 거부하거나 경고한다. workspace에 빈 문자열을 넣은 호출은 전역으로 저장하겠다고 밝힌 것이므로 누락이 아니다.
 *
 * 저장은 하되 이름이 의심스러우면 알린다: 프로젝트 이름이 아닌 일반 명사, 같은 이름의 workspace가 이미 있는 경로.
 */

import { missingWorkspacePolicy } from "../config.js";
import { USAGE, countUsage } from "../usage/daily-counts.js";
import { inputError }             from "../input-error.js";
import { ignoreError }            from "../ignored-errors.js";
import { normalizeWorkspace }     from "../memory/write/DedupScope.js";
import { SCHEMA }                 from "../memory/schema.js";
import { isPathLike, pathTail }   from "../memory/workspaceName.js";
import { getPrimaryPool }         from "./db.js";
import { queryScoped, ROW_SUBJECT } from "./row-scope.js";

export const WORKSPACE_MISSING        = "workspace_missing";
export const WORKSPACE_GENERIC        = "workspace_generic";
export const WORKSPACE_SAME_NAME      = "workspace_same_name";

/** workspace를 정하지 못하면 전역으로 저장하는 도구 */
const SAVE_TOOLS = new Set(["remember", "batch_remember", "reflect"]);

/** 프로젝트 이름으로 쓰면 여러 프로젝트가 섞이는 이름 */
const GENERIC_NAMES = new Set(["general", "default", "misc", "global", "common", "unknown", "none"]);

/** 전역으로 저장하겠다고 밝힌 값인가 */
const isDeclaredGlobal = value => typeof value === "string" && value.trim() === "";

const isStated = value => isDeclaredGlobal(value) || normalizeWorkspace(value) !== null;

/**
 * 호출 인자가 workspace 없이 영구 저장되는지 판정한다.
 * scope=session 저장과 모든 항목에 workspace가 있는 batch_remember는 해당하지 않는다.
 *
 * @param {string} tool remember | batch_remember | reflect
 * @param {Object} args 도구 인자(_defaultWorkspace 포함)
 * @returns {boolean}
 */
export function isWorkspaceMissing(tool, args) {
  if (isStated(args.workspace))                            return false;
  if (normalizeWorkspace(args._defaultWorkspace) !== null) return false;
  if (tool === "remember" && args.scope === "session")     return false;
  if (tool === "batch_remember") {
    const items = Array.isArray(args.fragments) ? args.fragments : [];
    return items.some(item => !isStated(item?.workspace));
  }
  return true;
}

/**
 * 정책에 따라 workspace 누락을 판정한다. reject 정책이면 입력 오류를 던진다.
 *
 * @param {string} tool
 * @param {Object} args
 * @returns {{code: string, message: string}|null} warn 정책에서 응답에 실을 경고
 */
export function checkMissingWorkspace(tool, args) {
  const policy = missingWorkspacePolicy();
  if (!isWorkspaceMissing(tool, args)) return null;
  if (policy !== "reject") countUsage(USAGE.SAVE_NO_WORKSPACE, args._keyId);
  if (policy === "allow") return null;

  const message = "workspace is not set and the API key has no default_workspace; " +
    "fragments without a workspace are stored as global and appear in recall for every workspace";
  if (policy === "reject") throw inputError(`Invalid arguments for ${tool}: ${message}`, [{ param: "workspace", rule: WORKSPACE_MISSING }]);
  return { code: WORKSPACE_MISSING, message };
}

/**
 * 다른 이유로 거부한 저장에 workspace도 없으면 그 위반을 함께 돌려준다. 따로 알리면 고쳐 보낸 호출이 다시 거부된다.
 *
 * @param {string} tool
 * @param {Object} args
 * @param {Array<{param: string|null}>} found 이미 찾은 위반
 * @returns {Array<{param: string, rule: string}>}
 */
export function missingWorkspaceProblems(tool, args, found) {
  if (!SAVE_TOOLS.has(tool) || missingWorkspacePolicy() !== "reject") return [];
  /** 묶음 저장의 항목이 아직 없으면 workspace 없는 항목 하나로 본다. */
  const judged = tool === "batch_remember" && !(args.fragments?.length > 0) ? { ...args, fragments: [{}] } : args;
  if (found.some(problem => problem.param === "workspace") || !isWorkspaceMissing(tool, judged)) return [];
  return [{ param: "workspace", rule: WORKSPACE_MISSING }];
}

/**
 * 홈, 시스템, 임시 폴더를 workspace로 보냈는데 대신 쓸 값이 없는 저장을 거부한다. 그대로 저장하면 프로젝트가 아닌 이름에
 * 기억이 쌓인다.
 *
 * @param {string} tool
 * @param {string[]} kept 대신 쓸 값이 없어 그대로 둔 이름(resolveWorkspaceAliases)
 */
export function rejectNotProject(tool, kept) {
  if (kept.length === 0 || !SAVE_TOOLS.has(tool) || missingWorkspacePolicy() !== "reject") return;
  throw inputError(`Invalid arguments for ${tool}: workspace is not a project folder and no session or default workspace is set`,
    [{ param: "workspace", rule: "workspace_not_project" }]);
}

const TAIL_CACHE_TTL_MS = 5 * 60 * 1000;
const TAIL_CACHE_MAX    = 1000;
const _tailCache        = new Map();

/** 경로의 마지막 폴더와 같은 이름의 workspace가 이 키에 이미 있는가 */
async function hasWorkspaceNamed(keyId, name) {
  const cacheKey = `${keyId ?? ""}\u0000${name}`;
  const cached   = _tailCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const value = await queryScoped(getPrimaryPool(),
    `SELECT 1 FROM ${SCHEMA}.fragments WHERE key_id IS NOT DISTINCT FROM $1 AND workspace = $2 AND valid_to IS NULL LIMIT 1`,
    [keyId, name], ROW_SUBJECT.SYSTEM).then(({ rows }) => rows.length > 0, ignoreError("workspace.same_name", false));
  if (_tailCache.size >= TAIL_CACHE_MAX) _tailCache.delete(_tailCache.keys().next().value);
  _tailCache.set(cacheKey, { value, expiresAt: Date.now() + TAIL_CACHE_TTL_MS });
  return value;
}

/**
 * 저장한 workspace 이름이 의심스러우면 제안을 돌려준다. 이름이 같은 다른 프로젝트일 수 있어 서버가 바꾸지는 않는다.
 *
 * @param {string} tool
 * @param {Object} args
 * @param {(keyId: string|null, name: string) => Promise<boolean>} [exists]
 * @returns {Promise<{code: string, message: string}|null>}
 */
export async function workspaceAdvice(tool, args, exists = hasWorkspaceNamed) {
  const name = normalizeWorkspace(args.workspace);
  if (!SAVE_TOOLS.has(tool) || name === null) return null;
  if (GENERIC_NAMES.has(name.toLowerCase())) {
    return {
      code   : WORKSPACE_GENERIC,
      message: `"${name}" is not a project name, so memories of different projects mix there. ` +
        "Send the name of the git top-level folder, or \"\" for a memory every project should see"
    };
  }
  const tail = isPathLike(name) ? pathTail(name) : null;
  if (!tail || tail === name || !await exists(args._keyId ?? null, tail)) return null;
  return {
    code   : WORKSPACE_SAME_NAME,
    message: `this key already stores memories in workspace "${tail}"; if it is the same project, use "${tail}" so recall finds both`
  };
}

/**
 * 응답의 _meta.warnings에 경고를 더한다. 경고가 없거나 응답이 객체가 아니면 그대로 돌려준다.
 *
 * @param {Object} response
 * @param {{code: string, message: string}|null} warning
 * @returns {Object}
 */
export function withWorkspaceWarning(response, warning) {
  if (!warning || !response || typeof response !== "object") return response;
  return {
    ...response,
    _meta: {
      ...(response._meta ?? {}),
      warnings: [...(response._meta?.warnings ?? []), warning]
    }
  };
}
