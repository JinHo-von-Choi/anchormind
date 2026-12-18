/**
 * 휴지통과 보류함(fragment_trash, migration-096)의 SQL 조건과 되살리기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 휴지통의 파편은 valid_to로 닫혀 있어 기본 조회에서 이미 빠진다. 닫힌 파편까지 보는 조회와 닫힌 파편도 지우는
 * 자동 정리는 notInTrashSql을 붙인다. 휴지통에 있는 본문을 다시 저장하면 유일 색인 때문에 새 행을 만들 수 없으므로,
 * 저장 경로가 reviveTrashed로 휴지통의 파편을 되살린다.
 */

import { SCHEMA, DEINDEX_COLUMNS } from "./schema.js";
import { noteKeyScope }            from "../tools/key-scope-ids.js";

/** fragment_trash.kind. trash는 기간이 지나면 완전히 지우고, held(보류함)는 관리자가 정할 때까지 둔다. */
export const TRASH_KINDS = Object.freeze({ TRASH: "trash", HELD: "held" });

/**
 * 휴지통과 보류함에 없는 파편만 고르는 조건.
 *
 * @param {string} [alias] 파편 표 별칭. 비우면 열 이름만 쓴다
 * @returns {string}
 */
export function notInTrashSql(alias = "") {
  return `NOT EXISTS (SELECT 1 FROM ${SCHEMA}.fragment_trash tr WHERE tr.fragment_id = ${alias ? `${alias}.` : ""}id)`;
}

/**
 * ids 가운데 휴지통이나 보류함에 있는 파편을 닫기 전 상태로 되돌린다. 없으면 아무것도 바꾸지 않는다.
 *
 * @param {(sql: string, params: unknown[]) => Promise<{ rows: Object[] }>} run
 * @param {string[]} ids
 * @param {string|null} keyId 저장하는 키. 행 수준 보안에 넘긴다
 * @returns {Promise<Object[]>} 되살린 파편(DEINDEX_COLUMNS 열). 호출자가 색인을 다시 만든다
 */
export async function reviveTrashed(run, ids, keyId = null) {
  if (ids.length === 0) return [];
  const params = [ids];
  if (keyId !== null) noteKeyScope(params, [keyId]);
  const { rows } = await run(
    `WITH taken AS (
       DELETE FROM ${SCHEMA}.fragment_trash WHERE fragment_id = ANY($1::text[])
       RETURNING fragment_id, previous_valid_to
     )
     UPDATE ${SCHEMA}.fragments f SET valid_to = taken.previous_valid_to
       FROM taken WHERE f.id = taken.fragment_id
     RETURNING ${DEINDEX_COLUMNS.split(", ").map((c) => `f.${c}`).join(", ")}`,
    params
  );
  return rows;
}
