/**
 * 세션에 묶인 workspace
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 요청의 workspace는 요청 인자, 세션 workspace, 키 기본값 순서로 정한다. 세션 값은 아래 순서로 정하고, 앞의 것으로
 * 정했으면 뒤의 것은 쓰지 않는다.
 *
 *   header  initialize 요청의 X-Memento-Workspace 헤더
 *   roots   MCP 클라이언트가 알려 준 첫 루트 폴더(roots/list)
 *   first   세션에서 처음으로 workspace를 넣어 성공한 호출의 값
 *   context context(workspace=...)로 바꾼 값. 언제나 앞의 값을 바꾼다
 *
 * 세션 값은 세션 레코드의 sessionWorkspace = { name, source }에 둔다. 전송 처리기는 sessionData.sessionWorkspace로 현재
 * 값을, sessionData.bindWorkspace로 저장 함수를 넘긴다. 넘기지 않는 진입점에서는 세션 workspace가 없는 것과 같다.
 */

import { sessionWorkspacePolicy }       from "./config.js";
import { inputError }                   from "./input-error.js";
import { logInfo, logWarn }             from "./logger.js";
import { getAllowedWorkspaces }         from "./keys/policy.js";
import { canonicalWorkspace, followAliases } from "./keys/workspace-alias.js";
import { sanitizeClientName }           from "./memory/provenance.js";
import { isProjectWorkspace, normalizeWorkspaceName, pathTail } from "./memory/workspaceName.js";
import { recordWorkspaceSource }        from "./workspace-source-metrics.js";
import { sessionWorkspaceName }         from "./session-workspace-name.js";

export { sessionWorkspaceName };

/** 세션 workspace와 다른 workspace를 쓴 호출의 경고 코드 */
export const WORKSPACE_SWITCHED    = "workspace_switched";
/** 프로젝트가 아닌 경로를 workspace로 보낸 호출의 경고 코드 */
export const WORKSPACE_NOT_PROJECT = "workspace_not_project";

export const WORKSPACE_HEADER  = "x-memento-workspace";
export const DEVICE_HEADER     = "x-memento-device";

/** 서버가 클라이언트에 보내는 roots/list 요청의 id */
export const ROOTS_REQUEST_ID  = "memento-roots-list";

/**
 * 헤더 값을 읽는다. 한글 같은 값은 퍼센트 인코딩으로 보낼 수 있다.
 *
 * @param {import("node:http").IncomingMessage} req
 * @returns {string|null}
 */
export function workspaceHeader(req) {
  return decodedHeader(req, WORKSPACE_HEADER);
}

/**
 * X-Memento-Device 헤더의 장비 이름. 클라이언트 이름과 같은 문자와 길이로 줄인다.
 *
 * @param {import("node:http").IncomingMessage} req
 * @returns {string|null}
 */
export function deviceHeader(req) {
  return sanitizeClientName(decodedHeader(req, DEVICE_HEADER));
}

function decodedHeader(req, name) {
  const raw = req?.headers?.[name];
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    return decodeURIComponent(raw.trim());
  } catch {
    return raw.trim();
  }
}

/** 키가 쓸 수 있는 workspace인지 본다. 허용 목록 조회에 실패하면 묶지 않는다. */
async function allowedFor(keyId, name) {
  if (keyId == null) return true;
  const allowed = await getAllowedWorkspaces(keyId);
  return allowed === null || (Array.isArray(allowed) && allowed.includes(name));
}

/**
 * 헤더나 roots로 받은 값을 해석해 세션에 묶는다. 이미 묶인 세션, 쓸 수 없는 값은 그대로 둔다.
 *
 * @param {object} session
 * @param {string|null} keyId
 * @param {string|null} raw
 * @param {"header"|"roots"} source
 * @returns {Promise<boolean>} 묶었는지
 */
export async function bindSessionWorkspace(session, keyId, raw, source) {
  if (!raw || !session || session.sessionWorkspace || sessionWorkspacePolicy() === "off") return false;
  const { workspace } = await canonicalWorkspace(keyId, raw);
  if (workspace === null || !await allowedFor(keyId, workspace)) {
    logInfo(`[Session] workspace from ${source} was not used: ${workspace === null ? "not a project folder" : "not allowed for the key"}`);
    return false;
  }
  session.sessionWorkspace = { name: workspace, source };
  return true;
}

/**
 * file:// URI를 경로로 바꾼다. Windows 드라이브 앞의 빗금은 뗀다.
 *
 * @param {unknown} uri
 * @returns {string|null}
 */
export function rootPath(uri) {
  if (typeof uri !== "string" || !uri.startsWith("file://")) return null;
  try {
    const url  = new URL(uri);
    const path = decodeURIComponent(url.pathname);
    if (url.hostname && url.hostname !== "localhost") return `//${url.hostname}${path}`;
    return /^\/[A-Za-z]:/.test(path) ? path.slice(1) : path;
  } catch {
    return null;
  }
}

/**
 * 전송 처리기가 sessionData에 싣는 세션 workspace 칸. bindWorkspace는 값을 세션 레코드에 적고 저장한다.
 *
 * @param {object|undefined} session
 * @param {() => Promise<unknown>} [persist]
 * @returns {{ sessionWorkspace: object|null, workspaceShared: boolean, sessionReused: boolean, bindWorkspace: Function }}
 */
export function sessionWorkspaceContext(session, persist = async () => {}) {
  return {
    sessionWorkspace: session?.sessionWorkspace ?? null,
    workspaceShared : session?.workspaceShared === true,
    sessionReused   : session?.reused === true,
    bindWorkspace   : async (value) => {
      if (!session) return;
      session.sessionWorkspace = value;
      await persist();
    }
  };
}

/**
 * 클라이언트가 roots 기능을 알렸는지 본다.
 *
 * @param {object|null} msg initialize 메시지
 * @returns {boolean}
 */
export function announcesRoots(msg) {
  return msg?.method === "initialize" && msg.params?.capabilities?.roots != null;
}

/**
 * 세션 workspace를 정하려고 클라이언트에 보낼 roots/list 요청. 보낼 필요가 없으면 null이다. 세션마다 한 번만 보낸다.
 *
 * @param {object|undefined} session
 * @returns {object|null}
 */
export function rootsRequestFor(session) {
  if (!session?.rootsAnnounced || session.rootsRequested || session.sessionWorkspace || sessionWorkspacePolicy() === "off") return null;
  session.rootsRequested = true;
  return { jsonrpc: "2.0", id: ROOTS_REQUEST_ID, method: "roots/list" };
}

/**
 * 서버가 보낸 roots/list의 응답인지 본다.
 *
 * @param {unknown} msg
 * @returns {boolean}
 */
export function isRootsResponse(msg) {
  return msg?.id === ROOTS_REQUEST_ID && msg.method === undefined && ("result" in msg || "error" in msg);
}

/**
 * roots/list 응답의 첫 루트를 세션에 묶는다.
 *
 * @param {object} session
 * @param {string|null} keyId
 * @param {object} msg
 * @returns {Promise<boolean>}
 */
export async function acceptRootsResponse(session, keyId, msg) {
  const roots = Array.isArray(msg.result?.roots) ? msg.result.roots : [];
  return bindSessionWorkspace(session, keyId, rootPath(roots[0]?.uri), "roots");
}

/**
 * 세션 값에 나중에 별칭이 생겼으면 정식 이름으로 바꾼다. 바꾸지 않으면 workspace를 생략한 호출이 합친 뒤에도 옛 이름으로
 * 저장하고, 정식 이름을 쓴 호출에는 다른 workspace라는 경고가 붙는다.
 *
 * @param {object|null} sessionData
 * @param {(keyId: string|null) => Promise<Map<string, string>>} [aliasesOf]
 */
export async function renameSessionWorkspace(sessionData, aliasesOf) {
  const bound  = sessionWorkspaceName(sessionData);
  if (bound === null) return;
  const [name] = await followAliases(sessionData.keyId ?? null, [bound], aliasesOf);
  if (name === bound) return;
  const value  = { ...sessionData.sessionWorkspace, name };
  sessionData.sessionWorkspace = value;
  try {
    await sessionData.bindWorkspace?.(value);
  } catch (err) {
    logWarn(`[Session] workspace was not saved: ${err.message}`);
  }
}

/**
 * 호출이 쓴 workspace와 세션 값을 비교한다.
 *
 * @param {object} args workspace를 해석한 인자
 * @param {{ sessionWorkspace?: object|null }|null} sessionData
 * @returns {{ used: string[], other: string[], bound: string|null }} used는 호출이 명시한 이름, other는 세션 값과 다른 이름
 */
function compareWithSession(args, sessionData) {
  const bound = sessionWorkspaceName(sessionData);
  const used  = [...new Set([args?.workspace, ...(Array.isArray(args?.fragments) ? args.fragments.map((f) => f?.workspace) : [])]
    .filter((name) => typeof name === "string" && name !== ""))];
  /** 루트 폴더로 정한 세션에서 그 폴더 이름만 쓴 것은 같은 프로젝트다 */
  const same  = (name) => name === bound
    || (sessionData?.sessionWorkspace?.source === "roots" && pathTail(bound) === name);
  return { used, bound, other: bound === null ? [] : used.filter((name) => !same(name)) };
}

/**
 * 도구를 부르기 전에 세션 workspace와 다른 값을 쓰는지 본다. reject 정책이면 -32602 오류를 던진다.
 *
 * @param {string} tool
 * @param {object} args
 * @param {object|null} sessionData
 * @returns {{ code: string, message: string }|null}
 */
export function checkWorkspaceSwitch(tool, args, sessionData) {
  if (tool === "context") return null;
  const { other, bound } = compareWithSession(args, sessionData);
  if (other.length === 0) return null;
  const message = `this session works in workspace "${bound}" but the call used ${other.map((n) => `"${n}"`).join(", ")}; ` +
    "to change the session workspace call context(workspace=...)";
  if (sessionWorkspacePolicy() === "reject") {
    throw inputError(`Invalid arguments for ${tool}: ${message}`, [{ param: "workspace", rule: WORKSPACE_SWITCHED }]);
  }
  return { code: WORKSPACE_SWITCHED, message };
}

/**
 * 프로젝트가 아닌 경로를 보낸 호출의 경고.
 *
 * @param {{ notProject: string[], kept: string[] }} resolved resolveWorkspaceAliases의 결과
 * @param {object|null} sessionData
 * @returns {{ code: string, message: string }|null}
 */
export function notProjectWarning({ notProject: names, kept }, sessionData) {
  if (names.length === 0) return null;
  const bound = sessionWorkspaceName(sessionData) ?? sessionData?.defaultWorkspace ?? null;
  return {
    code   : WORKSPACE_NOT_PROJECT,
    message: `${names.map((n) => `"${n.slice(0, 120)}"`).join(", ")} is not a project folder; ` +
      (kept.length > 0 ? "no session or default workspace is set, so the name was used as sent"
        : `workspace "${bound ?? "of the call"}" was used instead`) + ". Send the name of the git top-level folder"
  };
}

/**
 * 성공한 호출의 workspace를 세션에 묶는다. context는 언제나 바꾸고, 다른 도구는 세션 값이 없을 때만 정한다.
 *
 * @param {string} tool
 * @param {object} args
 * @param {object|null} sessionData
 */
export async function rememberSessionWorkspace(tool, args, sessionData) {
  if (typeof sessionData?.bindWorkspace !== "function" || sessionWorkspacePolicy() === "off") return;
  const { used, other, bound } = compareWithSession(args, sessionData);
  if (used.length !== 1) return;
  const [name] = used;
  /** 대신 쓸 값이 없어 그대로 쓴 홈, 임시 폴더는 세션에 묶지 않는다. 뒤에 오는 프로젝트 이름이 세션 값이 된다 */
  if (!isProjectWorkspace(normalizeWorkspaceName(name) ?? name)) return;
  /** 루트 폴더로 정한 세션이 폴더 이름을 쓰기 시작하면 그 이름을 세션 값으로 삼아 기억이 두 이름으로 갈리지 않게 한다 */
  const rename = bound !== null && name !== bound && other.length === 0;
  if (bound !== null && !rename && (tool !== "context" || name === bound)) return;
  /** 여러 클라이언트가 함께 쓰는 세션에는 묶지 않는다. 한쪽의 workspace가 다른 쪽에 적용되기 때문이다 */
  if (sessionData.workspaceShared === true) return;
  try {
    if (!await allowedFor(sessionData.keyId ?? null, name)) return;
    await sessionData.bindWorkspace({ name, source: tool === "context" ? "context" : (rename ? "roots" : "first") });
  } catch (err) {
    logWarn(`[Session] workspace was not saved: ${err.message}`);
  }
}

/**
 * 호출의 workspace를 어디서 정했는지 센다.
 *
 * @param {object} args
 * @param {object|null} sessionData
 */
export function countWorkspaceSource(args, sessionData) {
  const { used, bound } = compareWithSession(args, sessionData);
  recordWorkspaceSource(used.length > 0 || args?.workspace === "" ? "arg" : bound !== null ? "session" : sessionData?.defaultWorkspace ? "default" : "none");
}
