/**
 * workspace 이름의 정규화와 프로젝트가 아닌 경로 판정
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 같은 폴더를 가리키는 표기가 여러 workspace로 나뉘지 않게, 저장과 조회가 모두 normalizeWorkspaceName을 거친 값을 쓴다.
 *   앞뒤 공백을 뗀다. 경로이면 구분자를 /로 통일하고, 끝 구분자를 떼고, Windows 드라이브 문자를 소문자로 바꾼다.
 *
 * 홈 폴더, 시스템 폴더, 임시 폴더처럼 프로젝트가 아닌 경로에는 여러 작업의 기억이 섞여 쌓이므로 isProjectWorkspace가
 * 걸러 낸다. MEMENTO_WORKSPACE_REJECT_PATTERNS로 목록을 더하거나 뺀다. DB를 읽지 않는 순수 함수다.
 */

import { workspaceRejectPatterns } from "../config.js";

/** 파편 workspace 열의 길이 */
export const WORKSPACE_MAX = 255;

const CONTROL_CHARS = /\p{Cc}/u;

/** 경로형 workspace(POSIX 절대 경로, 홈 경로, Windows 드라이브나 UNC 경로) */
const PATH_LIKE = /^(?:\/|~(?:[\\/]|$)|[A-Za-z]:(?:[\\/]|$)|\\\\)/;

/** 프로젝트가 아닌 경로. *는 / 하나를 뺀 아무 글자, **는 아무 글자다. 앞부분이 경로 전체와 맞아야 한다. */
const NOT_PROJECT = Object.freeze([
  // 파일 시스템 루트와 홈 폴더 자체
  "/", "~", "?:", "/home", "/home/*", "/Users", "/Users/*", "/root", "?:/users", "?:/users/*",
  // 시스템 폴더
  "/bin/**", "/sbin/**", "/lib/**", "/lib64/**", "/boot/**", "/etc/**", "/proc/**", "/sys/**", "/dev/**", "/run/**",
  "/usr", "/usr/bin/**", "/usr/sbin/**", "/usr/lib/**", "/usr/share/**", "/usr/include/**", "/opt", "/var", "/var/log/**", "/var/lib/**",
  "/System/**", "/Library/**", "/Applications/**", "?:/windows/**", "?:/program files/**", "?:/program files (x86)/**", "?:/programdata/**",
  // 임시 폴더
  "/tmp/**", "/var/tmp/**", "/private/tmp/**", "/var/folders/**", "/private/var/folders/**", "?:/users/*/appdata/local/temp/**"
]);

/**
 * @param {unknown} workspace
 * @returns {boolean}
 */
export function isPathLike(workspace) {
  return typeof workspace === "string" && PATH_LIKE.test(workspace);
}

/**
 * workspace 이름으로 쓸 수 있는 글자와 길이인지 본다.
 *
 * @param {unknown} workspace
 * @returns {boolean}
 */
export function isWorkspaceName(workspace) {
  return typeof workspace === "string" && workspace.length > 0 && workspace.length <= WORKSPACE_MAX && !CONTROL_CHARS.test(workspace);
}

/**
 * workspace 이름을 정규화한다. 문자열이 아니거나 비어 있으면 null이다.
 *
 * @param {unknown} workspace
 * @returns {string|null}
 */
export function normalizeWorkspaceName(workspace) {
  if (typeof workspace !== "string") return null;
  const trimmed = workspace.trim();
  if (trimmed === "" || !isPathLike(trimmed)) return trimmed || null;
  const unc     = trimmed.startsWith("\\\\");
  const slashed = trimmed.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^([A-Za-z]):/, (_, d) => `${d.toLowerCase()}:`);
  const cut     = slashed.length > 1 ? slashed.replace(/\/$/, "") : slashed;
  return unc ? `/${cut}` : cut;
}

/** 패턴 문자열을 정규식으로 바꾼다. 끝의 /**는 그 폴더 자체도 포함한다. */
function patternRegex(pattern) {
  const body = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\/\*\*$/, "(?:/.*)?")
    .replace(/\*\*/g, ".*")
    .replace(/(?<![.)])\*/g, "[^/]*")
    .replace(/^\?:/, "[a-z]:");
  return new RegExp(`^${body}$`, /^(?:\?|[A-Za-z]):/.test(pattern) ? "i" : "");
}

const DEFAULT_REGEXES = NOT_PROJECT.map(patternRegex);

let custom = { raw: null, reject: [], allow: [] };

/** 설정 값을 해석한다. 쉼표로 나누고, !로 시작하면 허용 패턴이다. */
function customPatterns() {
  const raw = workspaceRejectPatterns();
  if (custom.raw === raw) return custom;
  const list = raw.split(",").map((p) => p.trim()).filter(Boolean);
  const toRegexes = (items) => items.map((p) => patternRegex(normalizeWorkspaceName(p) ?? p));
  custom = {
    raw,
    allow : toRegexes(list.filter((p) => p.startsWith("!")).map((p) => p.slice(1))),
    reject: toRegexes(list.filter((p) => !p.startsWith("!")))
  };
  return custom;
}

/**
 * 정규화한 workspace가 프로젝트로 볼 수 있는 이름인지 판정한다. 경로가 아닌 이름은 사용자 패턴에만 걸린다.
 *
 * @param {string} workspace normalizeWorkspaceName의 결과
 * @returns {boolean}
 */
export function isProjectWorkspace(workspace) {
  const { allow, reject } = customPatterns();
  if (allow.some((re) => re.test(workspace)))  return true;
  if (reject.some((re) => re.test(workspace))) return false;
  return !(isPathLike(workspace) && DEFAULT_REGEXES.some((re) => re.test(workspace)));
}

/**
 * 같은 경로를 가리키는 예전 표기. 정규화를 하지 않던 때 저장된 파편을 찾는 데 쓴다. 경로가 아니면 자기 자신뿐이다.
 *
 * @param {string} normalized normalizeWorkspaceName의 결과
 * @param {string} [raw] 요청이 보낸 원래 표기
 * @returns {string[]}
 */
export function spellingsOf(normalized, raw = normalized) {
  const out = new Set([normalized, raw]);
  if (isPathLike(normalized)) {
    const bases = [normalized];
    if (/^[a-z]:/.test(normalized)) bases.push(normalized[0].toUpperCase() + normalized.slice(1));
    for (const base of bases) {
      out.add(base);
      out.add(`${base}/`);
      if (/^[A-Za-z]:|^\/\//.test(base)) {
        const back = base.replace(/\//g, "\\");
        out.add(back);
        out.add(`${back}\\`);
      }
    }
  }
  return [...out];
}

/**
 * 경로의 마지막 조각. 경로형이 아니거나 조각이 없으면 null이다.
 *
 * @param {string} workspace
 * @returns {string|null}
 */
export function pathTail(workspace) {
  if (!isPathLike(workspace)) return null;
  return workspace.split(/[\\/]/).filter(Boolean).at(-1) ?? null;
}
