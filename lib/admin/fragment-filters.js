/**
 * 관리 화면의 파편 찾기 조건
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 목록, 건수, 내보내기, 그래프, 여러 파편 작업의 미리보기가 이 조건 하나를 함께 쓴다. 그래서 같은 인자를 보내면
 * 같은 파편을 고른다.
 *
 *   workspace_mode  all(기본) 모든 파편, global workspace가 없는 파편, named 질의 인자 workspace의 파편.
 *                   workspace만 보내면 named로 본다
 *   status          active 유효, closed 닫힘, trash 휴지통, held 보류함, pending 검토 대기, anchor 앵커,
 *                   orphaned 없는 키를 가리키는 유효 파편, all 전부. 보내지 않으면 휴지통과 보류함만 뺀 전부다
 *   suggested_workspace  같은 세션의 다른 파편이 workspace를 하나만 썼고, 그 이름이 이 값인 파편. workspace_mode가
 *                   named이면 그 workspace는 세지 않는다
 *   session_id      세션 참조값(화면에 나오는 16자) 또는 세션 ID
 *   ids             쉼표로 나눈 파편 id 목록
 *   key_id, key_ids, group_id  admin-key-filter.js의 키 선택
 */

import { SCHEMA }        from "../memory/schema.js";
import { NOT_WM_ROW }    from "../memory/WorkingMemorySql.js";
import { notInTrashSql, TRASH_KINDS } from "../memory/TrashSql.js";
import { REVIEW_STATES } from "../memory/reviewState.js";
import { selectedKeyConditions, selectedKeyIds } from "./admin-key-filter.js";
import { isSessionHandle, sessionHandleSql } from "../logging/session-handle.js";

/** LIKE 패턴 내 와일드카드 문자(%, _, \) 이스케이프 */
export function escapeLike(str) {
  return str.replace(/[%_\\]/g, "\\$&");
}

/** 조건 값이 틀렸을 때의 오류. 처리기는 400으로 응답한다. */
export class FragmentFilterError extends Error {
  /**
   * @param {string} field
   * @param {string} message
   */
  constructor(field, message) {
    super(message);
    this.name  = "FragmentFilterError";
    this.field = field;
  }
}

/** 조회 인자마다 열과 비교 연산만 다른 조건 */
const COLUMN_FILTERS = Object.freeze([
  { param: "q",                column: "content",          op: "ILIKE", like: true },
  { param: "topic",            column: "topic",            op: "ILIKE", like: true },
  { param: "type",             column: "type",             op: "=" },
  { param: "assertion_status", column: "assertion_status", op: "=" },
  { param: "ttl_tier",         column: "ttl_tier",         op: "=" },
  { param: "case_id",          column: "case_id",          op: "=" },
  { param: "session_id",       column: "session_id",       op: "=", handle: true },
  { param: "client",           column: "observed_client",  op: "ILIKE", like: true },
  { param: "created_from",     column: "created_at",       op: ">=" },
  { param: "created_to",       column: "created_at",       op: "<=" }
]);

const inTrash = (kind) => `EXISTS (SELECT 1 FROM ${SCHEMA}.fragment_trash tr WHERE tr.fragment_id = id AND tr.kind = '${kind}')`;

/** status 값마다의 조건 */
const STATUS_CONDITIONS = Object.freeze({
  all     : [],
  active  : ["valid_to IS NULL"],
  closed  : ["valid_to IS NOT NULL", notInTrashSql()],
  trash   : [inTrash(TRASH_KINDS.TRASH)],
  held    : [inTrash(TRASH_KINDS.HELD)],
  pending : ["valid_to IS NULL", `review_state = '${REVIEW_STATES.PENDING}'`],
  anchor  : ["valid_to IS NULL", "is_anchor = TRUE"],
  orphaned: ["valid_to IS NULL", "key_id IS NOT NULL",
    `NOT EXISTS (SELECT 1 FROM ${SCHEMA}.api_keys owner WHERE owner.id = key_id)`]
});

export const FRAGMENT_STATUSES = Object.freeze(Object.keys(STATUS_CONDITIONS));
export const WORKSPACE_MODES   = Object.freeze(["all", "global", "named"]);

/** 작업의 selection.filter와 내보내기 머리 줄이 받는 조건 이름 */
export const FRAGMENT_FILTER_PARAMS = Object.freeze([
  ...COLUMN_FILTERS.map((f) => f.param),
  "key_id", "key_ids", "group_id", "workspace_mode", "workspace", "status", "is_anchor", "min_access_count", "suggested_workspace", "ids"
]);

/**
 * workspace 조건. 관리 판정 범위(ScopeFilter)와 별개로 화면에서 고른 값이다.
 *
 * @param {URLSearchParams} query
 * @param {Array} params
 * @param {string} [column]
 * @returns {string[]}
 */
export function workspaceConditions(query, params, column = "workspace") {
  const name = query.get("workspace");
  const mode = query.get("workspace_mode") || (name ? "named" : "all");
  if (!WORKSPACE_MODES.includes(mode)) {
    throw new FragmentFilterError("workspace_mode", `workspace_mode must be one of ${WORKSPACE_MODES.join(", ")}`);
  }
  if (mode === "all")    return [];
  if (mode === "global") return [`COALESCE(${column}, '') = ''`];
  if (!name) throw new FragmentFilterError("workspace", "workspace is required when workspace_mode is named");
  params.push(name);
  return [`${column} = $${params.length}`];
}

/** suggested_workspace 조건 */
function suggestionConditions(query, params) {
  const suggested = query.get("suggested_workspace");
  if (!suggested) return [];
  params.push(suggested, query.get("workspace") || "");
  const to   = `$${params.length - 1}`;
  const from = `$${params.length}`;
  return [
    `COALESCE(workspace, '') <> ${to}`,
    `(session_id, COALESCE(key_id, '')) IN (
       SELECT s.session_id, COALESCE(s.key_id, '') FROM ${SCHEMA}.fragments s
        WHERE s.session_id IS NOT NULL AND COALESCE(s.workspace, '') <> '' AND s.workspace <> ${from}
        GROUP BY 1, 2 HAVING count(DISTINCT s.workspace) = 1 AND min(s.workspace) = ${to})`
  ];
}

/**
 * 질의 인자에서 WHERE 조건과 바인딩을 만든다. 조건의 열 이름에는 표 별칭이 없다.
 *
 * @param {URLSearchParams} query
 * @param {Array} params 바인딩 배열 (in-place로 push된다)
 * @param {string[]|null} keyIds selectedKeyIds의 결과
 * @returns {string[]} AND로 이을 조건
 */
function filterConditions(query, params, keyIds) {
  const conditions = [NOT_WM_ROW];
  for (const spec of COLUMN_FILTERS) {
    const raw = query.get(spec.param);
    if (!raw) continue;
    if (spec.handle && isSessionHandle(raw)) {
      const computed = sessionHandleSql(spec.column, params);
      params.push(raw);
      conditions.push(`${computed} = $${params.length}`);
      continue;
    }
    params.push(spec.like ? `%${escapeLike(raw)}%` : raw);
    conditions.push(`${spec.column} ${spec.op} $${params.length}`);
  }

  const status = query.get("status");
  if (!status) conditions.push(notInTrashSql());
  else if (Object.hasOwn(STATUS_CONDITIONS, status)) conditions.push(...STATUS_CONDITIONS[status]);
  else throw new FragmentFilterError("status", `status must be one of ${FRAGMENT_STATUSES.join(", ")}`);

  const anchor = query.get("is_anchor");
  if (anchor === "true" || anchor === "false") {
    params.push(anchor === "true");
    conditions.push(`is_anchor = $${params.length}`);
  }
  if (query.get("ids")) {
    params.push(query.get("ids").split(",").filter(Boolean));
    conditions.push(`id = ANY($${params.length}::text[])`);
  }
  const minAccess = parseInt(query.get("min_access_count"), 10);
  if (!Number.isNaN(minAccess)) {
    params.push(minAccess);
    conditions.push(`access_count >= $${params.length}`);
  }
  conditions.push(...workspaceConditions(query, params), ...suggestionConditions(query, params), ...selectedKeyConditions(params, "key_id", keyIds));
  return conditions;
}

/**
 * URL의 질의 인자로 파편 조건을 만든다.
 *
 * @param {URL}   url
 * @param {Array} params 바인딩 배열 (in-place로 push된다)
 * @param {import("pg").Pool} pool 그룹 구성원 조회용
 * @returns {Promise<string[]>} AND로 이을 조건
 */
export async function buildFragmentFilters(url, params, pool) {
  return filterConditions(url.searchParams, params, await selectedKeyIds(pool, url));
}

/**
 * 조건 객체(작업의 selection.filter)를 같은 조건 함수가 읽는 URL로 바꾼다. 모르는 이름은 거부한다.
 *
 * @param {Record<string, unknown>} filter
 * @returns {URL}
 */
export function filterUrl(filter) {
  const url = new URL("http://localhost/");
  for (const [name, value] of Object.entries(filter ?? {})) {
    if (!FRAGMENT_FILTER_PARAMS.includes(name)) throw new FragmentFilterError(name, `unknown filter: ${name}`);
    if (value === null || value === undefined || value === "") continue;
    url.searchParams.set(name, Array.isArray(value) ? value.join(",") : String(value));
  }
  return url;
}
