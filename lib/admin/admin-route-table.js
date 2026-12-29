/**
 * 관리 API 라우트 표
 *
 * 작성자: 최진호
 * 작성일: 2026-10-03
 *
 * ADMIN_BASE 아래 관리 API 라우트마다 요구 능력, 범위 종류, 감사 행위를 한 줄로 선언한다.
 * admin-routes.js는 요청마다 이 표에서 항목을 찾아 AdminAuthz.requireCapability로 판정하고, 응답이 끝나면
 * 감사 행위(admin-audit-actions.js가 이 표에서 뽑는다)로 감사 이벤트를 남긴다. 표에 없는 경로는
 * UNLISTED_ROUTE_CAP(owner만 통과)을 요구한다.
 *
 * 항목
 *   module  라우트를 처리하는 lib/admin 모듈 이름
 *   method  HTTP 메서드
 *   path    ADMIN_BASE 아래 경로. ":이름" 조각은 경로 변수(슬래시 없는 아무 값)이고, ":이름(형식)" 조각은
 *           PARAM_FORMATS의 형식에 맞는 값만 받는다(처리기가 같은 형식만 받는 경로)
 *   cap     요구 능력(capabilities.js의 능력, CAP_PUBLIC 또는 CAP_AUTHENTICATED)
 *   scope   대상 범위 종류
 *             global     설치 전체가 대상이다. 판정 범위가 전체여야 한다
 *             workspace  질의 매개변수 workspace가 대상이다. 없으면 전역 대상이다
 *             group      첫 경로 변수의 키 그룹이 대상이다(경로 변수가 없으면 주체가 맡은 그룹 전체). 범위가 전체이거나
 *                        그 그룹에 묶인 바인딩이 있어야 한다
 *             self       주체 자신이 대상이다(로그인, 자기 정보)
 *   audit   감사 행위 이름(admin_audit_events.action). 감사하지 않는 GET은 false
 *   target  감사 대상 유형. 첫 경로 변수가 대상 id다. 생략하면 대상 없음
 *   ipLimit true면 server.js가 클라이언트 IP별 요청 제한(rateLimiter)을 먼저 건다(인증, 키 생성, 계정 생성,
 *           가져오기, 자기 정보)
 */

import { CAP_PUBLIC, CAP_AUTHENTICATED } from "./capabilities.js";

/** 라우트 범위 종류 */
export const ROUTE_SCOPES = Object.freeze(["global", "workspace", "group", "self"]);

export const ADMIN_AUTH_ACTION        = "admin.auth";
export const ADMIN_TOTP_ENROLL_ACTION = "admin.auth.totp_enroll";

const AUTH = CAP_AUTHENTICATED;

export const ADMIN_ROUTES = Object.freeze([
  { module: "admin-routes",   method: "POST",   path: "/auth",                      cap: CAP_PUBLIC,         scope: "self",      audit: ADMIN_AUTH_ACTION, ipLimit: true },
  { module: "admin-routes",   method: "POST",   path: "/auth/totp",                 cap: CAP_PUBLIC,         scope: "self",      audit: ADMIN_TOTP_ENROLL_ACTION, ipLimit: true },
  { module: "admin-user-auth", method: "POST",  path: "/auth/logout",               cap: AUTH,               scope: "self",      audit: "admin.auth.logout", ipLimit: true },
  { module: "admin-users",    method: "GET",    path: "/admin-users",               cap: "admin_user.manage", scope: "global",   audit: false },
  { module: "admin-users",    method: "POST",   path: "/admin-users/bootstrap",     cap: "admin_user.manage", scope: "global",   audit: "admin.user.bootstrap",          target: "admin_user", ipLimit: true },
  { module: "admin-users",    method: "POST",   path: "/admin-users",               cap: "admin_user.manage", scope: "global",   audit: "admin.user.create",             target: "admin_user", ipLimit: true },
  { module: "admin-users",    method: "PATCH",  path: "/admin-users/:id(uuid)",     cap: "admin_user.manage", scope: "global",   audit: "admin.user.update",             target: "admin_user" },
  { module: "admin-users",    method: "DELETE", path: "/admin-users/:id(uuid)",     cap: "admin_user.manage", scope: "global",   audit: "admin.user.delete",             target: "admin_user" },
  { module: "admin-users",    method: "PUT",    path: "/admin-users/:id(uuid)/roles", cap: "admin_user.manage", scope: "global", audit: "admin.user.roles_update",       target: "admin_user" },
  { module: "admin-users",    method: "POST",   path: "/admin-users/:id(uuid)/totp-reset", cap: "admin_user.manage", scope: "global", audit: "admin.user.totp_reset",   target: "admin_user" },
  { module: "admin-users",    method: "DELETE", path: "/admin-users/:id(uuid)/sessions", cap: "admin_user.manage", scope: "global", audit: "admin.user.sessions_revoke", target: "admin_user" },
  { module: "admin-routes",   method: "GET",    path: "/stats",                     cap: "usage.read",       scope: "global",    audit: false },
  { module: "admin-routes",   method: "GET",    path: "/activity",                  cap: "mem.read",         scope: "global",    audit: false },
  { module: "admin-routes",   method: "GET",    path: "/metrics-summary",           cap: "usage.read",       scope: "global",    audit: false },
  { module: "admin-me",       method: "GET",    path: "/me",                        cap: AUTH,               scope: "self",      audit: false, ipLimit: true },
  { module: "admin-me",       method: "GET",    path: "/me/explain",                cap: AUTH,               scope: "self",      audit: false, ipLimit: true },
  { module: "admin-keys",     method: "GET",    path: "/keys",                      cap: "key.manage",       scope: "global",    audit: false },
  { module: "admin-keys",     method: "GET",    path: "/keys/:id/stats",            cap: "key.manage",       scope: "global",    audit: false },
  { module: "admin-keys",     method: "GET",    path: "/keys/:id/access",           cap: "key.manage",       scope: "global",    audit: false },
  { module: "admin-keys",     method: "POST",   path: "/keys",                      cap: "key.manage",       scope: "global",    audit: "admin.key.create",                target: "api_key", ipLimit: true },
  { module: "admin-keys",     method: "PUT",    path: "/keys/:id/daily-limit",      cap: "key.policy",       scope: "global",    audit: "admin.key.daily_limit_update",    target: "api_key" },
  { module: "admin-keys",     method: "PUT",    path: "/keys/:id/permissions",      cap: "key.policy",       scope: "global",    audit: "admin.key.permissions_update",    target: "api_key" },
  { module: "admin-keys",     method: "PUT",    path: "/keys/:id/fragment-limit",   cap: "key.policy",       scope: "global",    audit: "admin.key.fragment_limit_update", target: "api_key" },
  { module: "admin-key-policies", method: "GET",    path: "/keys/:id/retention",        cap: "key.policy",       scope: "global",    audit: false },
  { module: "admin-key-policies", method: "GET",    path: "/keys/:id/workspace-aliases", cap: "key.policy",      scope: "global",    audit: false },
  { module: "admin-key-policies", method: "PUT",    path: "/keys/:id/workspace-aliases", cap: "key.policy",      scope: "global",    audit: "admin.key.workspace_alias_update", target: "api_key" },
  { module: "admin-key-policies", method: "GET",    path: "/workspace-aliases/suggestions", cap: "key.policy",   scope: "global",    audit: false },
  { module: "admin-key-policies", method: "PUT",    path: "/keys/:id/retention",        cap: "key.policy",       scope: "global",    audit: "admin.key.retention_update",      target: "api_key" },
  { module: "admin-key-policies", method: "GET",    path: "/keys/:id/retention/scopes", cap: "key.policy",       scope: "global",    audit: false },
  { module: "admin-key-policies", method: "PUT",    path: "/keys/:id/retention/scopes", cap: "key.policy",       scope: "global",    audit: "admin.key.retention_scope_update", target: "api_key" },
  { module: "admin-key-policies", method: "GET",    path: "/keys/:id/retention/preview", cap: "key.policy",      scope: "global",    audit: false },
  { module: "admin-key-policies", method: "GET",    path: "/retention/scopes",          cap: "key.policy",       scope: "global",    audit: false },
  { module: "admin-keys",     method: "PATCH",  path: "/keys/:id/workspace",        cap: "key.policy",       scope: "global",    audit: "admin.key.workspace_update",      target: "api_key" },
  { module: "admin-keys",     method: "PATCH",  path: "/keys/:id/policy",           cap: "key.policy",       scope: "global",    audit: "admin.key.policy_update",         target: "api_key" },
  { module: "admin-keys",     method: "POST",   path: "/keys/:id/rotate",           cap: "key.manage",       scope: "global",    audit: "admin.key.rotate",                target: "api_key" },
  { module: "admin-keys",     method: "POST",   path: "/keys/:id/revoke",           cap: "key.manage",       scope: "global",    audit: "admin.key.revoke",                target: "api_key" },
  { module: "admin-keys",     method: "POST",   path: "/keys/:id/access-review",    cap: "key.manage",       scope: "global",    audit: "admin.key.access_review",         target: "api_key" },
  { module: "admin-keys",     method: "PATCH",  path: "/keys/:id",                  cap: "key.manage",       scope: "global",    audit: "admin.key.lifecycle_update",      target: "api_key" },
  { module: "admin-keys",     method: "PUT",    path: "/keys/:id",                  cap: "key.manage",       scope: "global",    audit: "admin.key.status_update",         target: "api_key" },
  { module: "admin-keys",     method: "DELETE", path: "/keys/:id",                  cap: "key.manage",       scope: "global",    audit: "admin.key.delete",                target: "api_key" },
  { module: "admin-keys",     method: "GET",    path: "/groups",                    cap: "key.manage",       scope: "group",     audit: false },
  { module: "admin-keys",     method: "POST",   path: "/groups",                    cap: "key.manage",       scope: "global",    audit: "admin.group.create",              target: "key_group" },
  { module: "admin-keys",     method: "GET",    path: "/groups/:id/members",        cap: "key.manage",       scope: "group",     audit: false },
  { module: "admin-keys",     method: "GET",    path: "/groups/:id/effective-access", cap: "key.manage",     scope: "group",     audit: false },
  { module: "admin-key-policies", method: "PUT",    path: "/groups/:id/fragment-limit", cap: "key.policy",       scope: "global",    audit: "admin.group.fragment_limit_update", target: "key_group" },
  { module: "admin-keys",     method: "POST",   path: "/groups/:id/members",        cap: "key.manage",       scope: "global",    audit: "admin.group.member_add",          target: "key_group" },
  { module: "admin-keys",     method: "PATCH",  path: "/groups/:id/members/:keyId", cap: "key.manage",       scope: "group",     audit: "admin.group.member_permissions",  target: "key_group" },
  { module: "admin-keys",     method: "DELETE", path: "/groups/:id/members/:keyId", cap: "key.manage",       scope: "global",    audit: "admin.group.member_remove",       target: "key_group" },
  { module: "admin-keys",     method: "DELETE", path: "/groups/:id",                cap: "key.manage",       scope: "global",    audit: "admin.group.delete",              target: "key_group" },
  { module: "admin-memory",   method: "GET",    path: "/memory/overview",           cap: "mem.read",         scope: "workspace", audit: false },
  { module: "admin-memory",   method: "GET",    path: "/memory/search-events",      cap: "quality.read",     scope: "global",    audit: false },
  { module: "admin-memory",   method: "GET",    path: "/memory/conflicts",          cap: "mem.read",         scope: "global",    audit: false },
  { module: "admin-memory",   method: "POST",   path: "/memory/conflicts/:id/resolve", cap: "mem.write",      scope: "global",    audit: "admin.memory.conflict_resolve", target: "fragment_link" },
  { module: "admin-memory",   method: "GET",    path: "/memory/as-of",              cap: "mem.read",         scope: "global",    audit: false },
  { module: "admin-memory",   method: "GET",    path: "/memory/fragments",          cap: "mem.read",         scope: "workspace", audit: false },
  { module: "admin-memory",   method: "GET",    path: "/memory/fragments/:id",      cap: "mem.read",         scope: "workspace", audit: false },
  { module: "admin-memory",   method: "GET",    path: "/memory/fragments/:id/history", cap: "mem.read",      scope: "global",    audit: false },
  { module: "admin-memory",   method: "GET",    path: "/memory/anomalies",          cap: "quality.read",     scope: "global",    audit: false },
  { module: "admin-memory",   method: "GET",    path: "/memory/graph",              cap: "mem.read",         scope: "workspace", audit: false },
  { module: "admin-memory",   method: "POST",   path: "/memory/fragments",          cap: "mem.write",        scope: "global",    audit: "admin.memory.fragment_create",    target: "fragment" },
  { module: "admin-memory",   method: "PATCH",  path: "/memory/fragments/:id",      cap: "mem.write",        scope: "global",    audit: "admin.memory.fragment_update",    target: "fragment" },
  { module: "admin-memory",   method: "DELETE", path: "/memory/fragments/:id",      cap: "mem.delete.hard",  scope: "global",    audit: "admin.memory.fragment_delete",    target: "fragment" },
  { module: "admin-memory",   method: "POST",   path: "/search",                    cap: "mem.read",         scope: "global",    audit: "admin.memory.search" },
  { module: "admin-memory",   method: "GET",    path: "/search-events",             cap: "quality.read",     scope: "global",    audit: false },
  { module: "admin-memory",   method: "GET",    path: "/search-events/recent",      cap: "quality.read",     scope: "global",    audit: false },
  { module: "admin-memory",   method: "GET",    path: "/search-events/:id",         cap: "quality.read",     scope: "global",    audit: false },
  { module: "admin-memory",   method: "POST",   path: "/search-events/:id/feedback", cap: "quality.read",    scope: "global",    audit: "admin.memory.search_feedback", target: "search_event" },
  { module: "admin-memory",   method: "POST",   path: "/search-events/:id/replay",   cap: "quality.read",     scope: "global",    audit: "admin.memory.search_replay", target: "search_event" },
  { module: "admin-sessions", method: "GET",    path: "/sessions",                  cap: "usage.read",       scope: "global",    audit: false },
  { module: "admin-sessions", method: "GET",    path: "/sessions/:id(handle)",        cap: "usage.read",       scope: "global",    audit: false },
  { module: "admin-sessions", method: "POST",   path: "/sessions/cleanup",          cap: "job.apply",        scope: "global",    audit: "admin.session.cleanup" },
  { module: "admin-sessions", method: "POST",   path: "/sessions/reflect-all",      cap: "job.apply",        scope: "global",    audit: "admin.session.reflect_all" },
  { module: "admin-sessions", method: "POST",   path: "/sessions/:id(handle)/reflect", cap: "job.apply",       scope: "global",    audit: "admin.session.reflect",           target: "session" },
  { module: "admin-sessions", method: "DELETE", path: "/sessions/:id(handle)",        cap: "job.apply",        scope: "global",    audit: "admin.session.close",             target: "session" },
  { module: "admin-logs",     method: "GET",    path: "/logs/files",                cap: "logs.read",        scope: "global",    audit: false },
  { module: "admin-logs",     method: "GET",    path: "/logs/read",                 cap: "logs.read",        scope: "global",    audit: false },
  { module: "admin-logs",     method: "GET",    path: "/logs/stats",                cap: "logs.read",        scope: "global",    audit: false },
  { module: "admin-export",   method: "POST",   path: "/import",                    cap: "import.data",      scope: "global",    audit: "admin.import", ipLimit: true },
  { module: "admin-export",   method: "POST",   path: "/import/resumable",          cap: "import.data",      scope: "global",    audit: "admin.import.resume", ipLimit: true },
  { module: "admin-export",   method: "GET",    path: "/import/resumable",          cap: "import.data",      scope: "global",    audit: false },
  { module: "admin-export",   method: "GET",    path: "/export",                    cap: "export.data",      scope: "global",    audit: "admin.export" },
  { module: "admin-review",   method: "GET",    path: "/review",                    cap: "review.decide",    scope: "global",    audit: false },
  { module: "admin-review",   method: "POST",   path: "/review/batch",              cap: "review.decide",    scope: "global",    audit: "review.batch" },
  { module: "admin-review",   method: "POST",   path: "/review/:id/approve",        cap: "review.decide",    scope: "global",    audit: "review.approve",                  target: "fragment" },
  { module: "admin-review",   method: "POST",   path: "/review/:id/reject",         cap: "review.decide",    scope: "global",    audit: "review.reject",                   target: "fragment" },
  { module: "admin-jobs",     method: "POST",   path: "/memory/jobs/preview",                    cap: "job.dry_run",      scope: "global",    audit: "admin.memory.job_preview", target: "admin_job" },
  { module: "admin-jobs",     method: "GET",    path: "/memory/jobs",                            cap: "mem.read",         scope: "global",    audit: false },
  { module: "admin-jobs",     method: "GET",    path: "/memory/jobs/:id(uuid)",                  cap: "mem.read",         scope: "global",    audit: false },
  { module: "admin-jobs",     method: "GET",    path: "/memory/jobs/:id(uuid)/items",            cap: "mem.read",         scope: "global",    audit: false },
  { module: "admin-jobs",     method: "POST",   path: "/memory/jobs/:id(uuid)/apply",            cap: "job.apply",        scope: "global",    audit: "admin.memory.job_start", target: "admin_job" },
  { module: "admin-jobs",     method: "POST",   path: "/memory/jobs/:id(uuid)/pause",            cap: "job.apply",        scope: "global",    audit: "admin.memory.job_pause", target: "admin_job" },
  { module: "admin-jobs",     method: "POST",   path: "/memory/jobs/:id(uuid)/resume",           cap: "job.apply",        scope: "global",    audit: "admin.memory.job_resume", target: "admin_job" },
  { module: "admin-jobs",     method: "POST",   path: "/memory/jobs/:id(uuid)/rollback",         cap: "job.apply",        scope: "global",    audit: "admin.memory.job_rollback", target: "admin_job" },
  { module: "admin-jobs",     method: "GET",    path: "/memory/cross-links",                     cap: "mem.read",         scope: "global",    audit: false },
  { module: "admin-jobs",     method: "GET",    path: "/memory/orphaned-keys",                   cap: "mem.read",         scope: "global",    audit: false },
  { module: "admin-jobs",     method: "GET",    path: "/keys/:id/workspaces",                    cap: "mem.read",         scope: "global",    audit: false },
  { module: "admin-jobs",     method: "GET",    path: "/keys/:id/workspace-moves",               cap: "mem.read",         scope: "global",    audit: false },
  { module: "admin-jobs",     method: "GET",    path: "/keys/:id/memory-usage",                  cap: "mem.read",         scope: "global",    audit: false },
  { module: "admin-consolidation", method: "GET",  path: "/consolidation/cycles",      cap: "mem.read",         scope: "global",    audit: false },
  { module: "admin-consolidation", method: "POST", path: "/consolidation/cycles/:id/rollback", cap: "mem.bulk",   scope: "global",    audit: "consolidation.rollback" },
  { module: "admin-settings", method: "GET",    path: "/settings",                               cap: "settings.read",     scope: "global", audit: false },
  { module: "admin-settings", method: "GET",    path: "/settings/state",                         cap: "settings.read",     scope: "global", audit: false },
  { module: "admin-settings", method: "POST",   path: "/settings/check",                         cap: "settings.write",    scope: "global", audit: "admin.settings.check" },
  { module: "admin-settings", method: "POST",   path: "/settings",                               cap: "settings.write",    scope: "global", audit: "admin.settings.change", target: "settings_revision" },
  { module: "admin-settings", method: "GET",    path: "/settings/revisions",                     cap: "settings.read",     scope: "global", audit: false },
  { module: "admin-settings", method: "POST",   path: "/settings/revisions/:id/undo",            cap: "settings.write",    scope: "global", audit: "admin.settings.undo", target: "settings_revision" },
  { module: "admin-settings", method: "POST",   path: "/settings/confirm",                       cap: "settings.security", scope: "global", audit: "admin.settings.confirm" },
  { module: "admin-settings", method: "POST",   path: "/settings/restart",                       cap: "settings.security", scope: "global", audit: "admin.settings.restart" },
  { module: "admin-settings", method: "POST",   path: "/settings/test/llm",                      cap: "settings.security", scope: "global", audit: "admin.settings.test_llm" },
  { module: "admin-settings", method: "POST",   path: "/settings/attention/:item/keep",          cap: "settings.write",    scope: "global", audit: "admin.settings.attention_keep", target: "settings_attention" },
  { module: "admin-settings", method: "DELETE", path: "/settings/attention/:item/keep",          cap: "settings.write",    scope: "global", audit: "admin.settings.attention_reopen", target: "settings_attention" },
  { module: "admin-settings", method: "POST",   path: "/settings/embedding/preview",             cap: "settings.security", scope: "global", audit: "admin.settings.embedding_preview" },
  { module: "admin-settings", method: "GET",    path: "/settings/embedding",                     cap: "settings.read",     scope: "global", audit: false },
  { module: "admin-settings", method: "POST",   path: "/settings/embedding",                     cap: "settings.security", scope: "global", audit: "admin.settings.embedding_start", target: "embedding_rebuild" },
  { module: "admin-settings", method: "POST",   path: "/settings/embedding/:id(uuid)/apply",     cap: "settings.security", scope: "global", audit: "admin.settings.embedding_apply", target: "embedding_rebuild" },
  { module: "admin-settings", method: "POST",   path: "/settings/embedding/:id(uuid)/:action",   cap: "settings.security", scope: "global", audit: "admin.settings.embedding_action", target: "embedding_rebuild" },
  { module: "admin-audit",    method: "GET",    path: "/audit",                     cap: "audit.read",       scope: "global",    audit: false },
  { module: "admin-audit",    method: "POST",   path: "/audit/verify",              cap: "audit.read",       scope: "global",    audit: "admin.audit.verify" },
  { module: "admin-audit",    method: "GET",    path: "/audit/export",              cap: "audit.export",     scope: "global",    audit: "admin.audit.export" }
]);

/** 라우트 표 선언 형식이 틀렸을 때의 오류(코드 오류) */
export class RouteTableError extends Error {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(message);
    this.name = "RouteTableError";
    this.code = "invalid_route_declaration";
  }
}

/** 경로 변수 형식. 처리기의 판정 정규식과 같은 형식이다. handle은 세션 참조값(session-handle.js)이다. */
export const PARAM_FORMATS = Object.freeze({ uuid: "[0-9a-f-]{36}", handle: "[0-9a-f]{16}" });

/**
 * 경로 조각 하나를 정규식 원문으로 바꾼다.
 *
 * @param {string} seg
 * @returns {string}
 */
function segmentPattern(seg) {
  if (!seg.startsWith(":")) return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = /^:\w+(?:\((\w+)\))?$/.exec(seg);
  if (!m) throw new RouteTableError(`invalid route parameter segment: ${seg}`);
  if (!m[1]) return "([^/]+)";
  if (!Object.hasOwn(PARAM_FORMATS, m[1])) throw new RouteTableError(`unknown route parameter format: ${m[1]}`);
  return `(${PARAM_FORMATS[m[1]]})`;
}

/**
 * 선언 경로를 판정 정규식으로 바꾼다.
 *
 * @param {string} path
 * @returns {RegExp}
 */
export function compileRoutePath(path) {
  return new RegExp(`^${path.split("/").map(segmentPattern).join("/")}$`);
}

const COMPILED = ADMIN_ROUTES.map((entry) => Object.freeze({ ...entry, pattern: compileRoutePath(entry.path) }));

/**
 * 메서드와 ADMIN_BASE 아래 경로에 맞는 라우트 항목을 찾는다.
 *
 * @param {string} method
 * @param {string} subPath ADMIN_BASE를 뺀 경로(질의 문자열 없음)
 * @returns {{ entry: object, params: string[] }|null} params는 디코딩하지 않은 경로 변수다
 */
export function findAdminRoute(method, subPath) {
  for (const entry of COMPILED) {
    if (entry.method !== method) continue;
    const m = entry.pattern.exec(subPath);
    if (m) return { entry, params: m.slice(1) };
  }
  return null;
}

/**
 * 클라이언트 IP별 요청 제한을 거는 관리 요청인지 본다.
 *
 * @param {string} method
 * @param {string} subPath ADMIN_BASE를 뺀 경로
 * @returns {boolean}
 */
export function isRateLimitedAdminRequest(method, subPath) {
  return findAdminRoute(method, subPath)?.entry.ipLimit === true;
}
