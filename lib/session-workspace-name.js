/**
 * 세션 레코드에서 세션 workspace 이름을 읽는다
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 세션을 묶고 바꾸는 규칙은 lib/session-workspace.js에 있다. 세션 저장소는 이름만 읽으면 되므로 DB를 쓰는 그 모듈 대신
 * 이 파일을 가져온다.
 */

import { sessionWorkspacePolicy } from "./config.js";

/**
 * 세션 workspace의 이름. 정책이 off이거나 정하지 않았으면 null이다.
 *
 * @param {{ sessionWorkspace?: { name: string, source: string }|null }|null} session
 * @returns {string|null}
 */
export function sessionWorkspaceName(session) {
  if (sessionWorkspacePolicy() === "off") return null;
  return session?.sessionWorkspace?.name ?? null;
}

/**
 * 세션의 호출이 기본으로 쓰는 workspace. 세션 workspace가 키 기본값보다 먼저다.
 *
 * @param {{ sessionWorkspace?: object|null, defaultWorkspace?: string|null, _defaultWorkspace?: string|null }|null|undefined} session
 * @returns {string|null}
 */
export function effectiveWorkspace(session) {
  return sessionWorkspaceName(session) ?? session?.defaultWorkspace ?? session?._defaultWorkspace ?? null;
}
