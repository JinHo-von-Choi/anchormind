/**
 * SlotList - slot 목록 조회
 *
 * 작성자: 최진호
 * 작성일: 2026-12-06
 *
 * slot은 키워드 slot:<이름>으로 저장된다(lib/memory/write/Slot.js). 이 모듈은 호출 범위의 slot을
 * (이름, 층)마다 한 항목으로 돌려준다. 층은 대체 판정(STALE_SLOT_VALUES_SQL)과 같은 (key_id, workspace, agent_id)다.
 * slot 파편은 agent_memory.fragment_slots(keywords) 식 부분 색인(idx_fragments_slot, migration-092)으로 찾는다.
 */

import { SCHEMA }                  from "../schema.js";
import { keyScopeGroup }           from "../keyScope.js";
import { NOT_WM_ROW }              from "../WorkingMemorySql.js";
import { slotRowSql }              from "../write/Slot.js";
import { resolveWorkspaceScope, workspaceCondition } from "./WorkspaceScope.js";
import { agentScopeCondition, resolveAgentScope }   from "./AgentScope.js";
import { queryWithAgentVector }    from "../../tools/db.js";

/** 한 번에 돌려주는 항목 수 */
export const SLOT_LIST_DEFAULT_LIMIT = 100;
export const SLOT_LIST_MAX_LIMIT     = 500;

/** 층 키의 구분자. workspace와 agent_id에 들어가지 않는 제어 문자다. */
const LAYER_SEPARATOR = "\u001f";

/** slot 파편을 고르는 식. 색인 술어와 글자까지 같아야 플래너가 부분 색인을 쓴다. */
const SLOT_ROW = slotRowSql("f.keywords");

/**
 * LIKE 패턴의 특수 문자를 글자로 바꾼다.
 *
 * @param {string} text
 * @returns {string}
 */
export function escapeLike(text) {
  return text.replace(/[\\%_]/g, ch => `\\${ch}`);
}

/**
 * cursor 문자열을 푼다. 형식이 틀리면 null이다.
 *
 * @param {unknown} raw
 * @returns {{slot: string, layer: string}|null}
 */
export function decodeSlotCursor(raw) {
  if (typeof raw !== "string" || raw === "") return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    return typeof parsed?.s === "string" && typeof parsed?.l === "string" ? { slot: parsed.s, layer: parsed.l } : null;
  } catch {
    return null;
  }
}

/**
 * 마지막 항목으로 다음 cursor를 만든다.
 *
 * @param {{slot: string, layer_key: string}} row
 * @returns {string}
 */
export function encodeSlotCursor(row) {
  return Buffer.from(JSON.stringify({ s: row.slot, l: row.layer_key }), "utf8").toString("base64url");
}

/**
 * 조회할 limit. 범위 밖이면 오류다.
 *
 * @param {unknown} raw
 * @returns {number}
 */
function resolveLimit(raw) {
  if (raw === undefined || raw === null) return SLOT_LIST_DEFAULT_LIMIT;
  if (!Number.isInteger(raw) || raw < 1 || raw > SLOT_LIST_MAX_LIMIT) {
    const err = new Error(`limit must be an integer from 1 to ${SLOT_LIST_MAX_LIMIT}`);
    err.code = "INVALID_PARAMS";
    err.problems = [{ param: "limit", rule: "maximum", limit: SLOT_LIST_MAX_LIMIT }];
    throw err;
  }
  return raw;
}

/**
 * 호출 키가 볼 수 있는 키 목록. master는 null(전체)이다. 그룹 키는 그룹 안의 키를 본다.
 *
 * @param {{_keyId?: string|null, _groupKeyIds?: string[]|null}} params
 * @returns {string[]|null}
 */
function visibleKeyIds(params) {
  const keyId = params._keyId ?? null;
  if (keyId === null) return null;
  const group = Array.isArray(params._groupKeyIds) && params._groupKeyIds.length > 0 ? params._groupKeyIds : [];
  return [...new Set([keyId, ...group])];
}

/**
 * slot_list 질의와 바인딩을 만든다.
 *
 * split은 이름마다 호출 범위 전체에서 계산한 뒤 페이지를 자른다. 그래야 페이지와 관계없이 같은 값이 나온다.
 *
 * @param {Object} params - slot_list 인자와 서버가 넣은 _keyId, _groupKeyIds, _isMaster, _defaultWorkspace
 * @returns {{sql: string, values: Array, limit: number, agentId: string}}
 */
export function buildSlotListQuery(params = {}) {
  const limit      = resolveLimit(params.limit);
  const agentScope = resolveAgentScope(params);
  const values     = [];
  const conditions = [SLOT_ROW, NOT_WM_ROW];

  const keyFilter = keyScopeGroup(values, "f.key_id", visibleKeyIds(params));
  if (keyFilter) conditions.push(keyFilter.replace(/^ AND /, ""));

  const workspaceSql = workspaceCondition(values, resolveWorkspaceScope(params), "f.workspace");
  if (workspaceSql) conditions.push(workspaceSql);

  values.push(agentScope.agentId);
  conditions.push(agentScopeCondition(`$${values.length}`, agentScope, "f.agent_id"));

  let prefixSql = "";
  if (typeof params.prefix === "string" && params.prefix !== "") {
    values.push(`${escapeLike(params.prefix.trim().toLowerCase())}%`);
    prefixSql = `WHERE s.slot LIKE $${values.length} ESCAPE '\\'`;
  }

  let cursorSql = "";
  if (params.cursor !== undefined && params.cursor !== null) {
    const cursor = decodeSlotCursor(params.cursor);
    if (!cursor) {
      const err = new Error("cursor is invalid");
      err.code = "INVALID_PARAMS";
      err.problems = [{ param: "cursor", rule: "invalid_value" }];
      throw err;
    }
    values.push(cursor.slot, cursor.layer);
    cursorSql = `WHERE (l.slot, l.layer_key) > ($${values.length - 1}, $${values.length})`;
  }

  values.push(limit + 1);
  const sql = `
    WITH s AS (
      SELECT f.id, f.key_id, f.workspace, f.agent_id, f.created_at, f.valid_to, slot
        FROM ${SCHEMA}.fragments f,
             unnest(${SCHEMA}.fragment_slots(f.keywords)) AS slot
       WHERE ${conditions.join("\n         AND ")}
    ), layers AS (
      SELECT s.slot, s.key_id, s.workspace, s.agent_id,
             concat_ws('${LAYER_SEPARATOR}', COALESCE(s.key_id, ''), COALESCE(s.workspace, ''), s.agent_id) AS layer_key,
             (array_agg(s.id ORDER BY s.created_at DESC, s.id DESC) FILTER (WHERE s.valid_to IS NULL))[1] AS current_id,
             max(s.created_at) FILTER (WHERE s.valid_to IS NULL) AS current_at,
             max(s.created_at)                                   AS updated_at,
             count(*) FILTER (WHERE s.valid_to IS NULL)::int     AS open_count,
             count(*) FILTER (WHERE s.valid_to IS NOT NULL)::int AS past_count
        FROM s
        ${prefixSql}
       GROUP BY s.slot, s.key_id, s.workspace, s.agent_id
    ), split AS (
      SELECT slot, count(*) FILTER (WHERE open_count > 0) > 1 AS split
        FROM layers
       GROUP BY slot
    )
    SELECT l.slot, l.key_id, l.workspace, l.agent_id, l.layer_key, l.current_id, l.current_at, l.updated_at,
           l.open_count, l.past_count, sp.split
      FROM layers l
      JOIN split sp ON sp.slot = l.slot
      ${cursorSql}
     ORDER BY l.slot, l.layer_key
     LIMIT $${values.length}`;
  return { sql, values, limit, agentId: agentScope.agentId };
}

/**
 * 결과 행을 응답 항목으로 바꾼다.
 *
 * @param {Object} row
 * @returns {Object}
 */
export function toSlotItem(row) {
  return {
    slot        : row.slot,
    keyId       : row.key_id ?? null,
    workspace   : row.workspace ?? null,
    agentId     : row.agent_id,
    currentId   : row.current_id ?? null,
    currentAt   : row.current_at ?? null,
    updatedAt   : row.updated_at,
    openCount   : row.open_count,
    pastCount   : row.past_count,
    split       : row.split === true
  };
}

/**
 * 호출 범위의 slot 목록을 읽는다.
 *
 * @param {Object} params - slot_list 인자
 * @param {{query?: Function}} [deps] - 시험용 질의 함수
 * @returns {Promise<{slots: Object[], nextCursor: string|null}>}
 */
export async function listSlots(params = {}, deps = {}) {
  const { sql, values, limit, agentId } = buildSlotListQuery(params);
  const query = deps.query ?? ((text, binds) => queryWithAgentVector(agentId, text, binds, "read"));
  const { rows } = await query(sql, values);
  const page = rows.slice(0, limit);
  return {
    slots     : page.map(toSlotItem),
    nextCursor: rows.length > limit ? encodeSlotCursor(page[page.length - 1]) : null
  };
}
