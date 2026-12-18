/**
 * 관리 API의 키 선택
 *
 * 작성자: 최진호
 * 작성일: 2026-10-31
 *
 * 관리 API는 key_id, key_ids, group_id 질의 인자로 다룰 키를 고른다. 여러 인자를 함께 보내면 모두 만족하는 키만
 * 남긴다(교집합). 고른 키가 하나도 없으면 결과도 없다. 목록, 상세, 내보내기, 수정, 삭제, 그래프가 모두
 * selectedKeyIds의 결과를 쓴다. 키 id 자리에 master를 보내면 마스터 파편(key_id가 없는 파편)을 고른다.
 */

import { SCHEMA } from "../memory/schema.js";
import { keyScopeCondition } from "../memory/keyScope.js";

/** 마스터 파편을 고르는 키 id 값 */
export const MASTER_KEY = "master";

/**
 * 질의 인자가 고른 키 목록. 키 인자가 없으면 null(모든 키), 고른 키가 없으면 빈 배열이다.
 *
 * @param {import('pg').Pool} pool 그룹 구성원 조회용
 * @param {URL} url
 * @returns {Promise<string[]|null>}
 */
export async function selectedKeyIds(pool, url) {
  const sets    = [];
  const keyId   = url.searchParams.get("key_id");
  const keyIds  = parseKeyIds(url);
  const groupId = url.searchParams.get("group_id");
  if (keyId)             sets.push([keyId]);
  if (keyIds.length > 0) sets.push(keyIds);
  if (groupId)           sets.push(await fetchGroupKeyIds(pool, groupId));
  if (sets.length === 0) return null;
  return [...new Set(sets.reduce((left, right) => left.filter((id) => right.includes(id))))];
}

/**
 * selectedKeyIds 결과를 조건 배열로 바꾼다. null이면 조건이 없고, 빈 배열이면 FALSE다.
 *
 * @param {Array}         params 바인딩 배열 (in-place로 push된다)
 * @param {string}        column 비교 대상 컬럼 (예: "f.key_id")
 * @param {string[]|null} keyIds
 * @returns {string[]} AND로 이을 조건 문자열 배열
 */
export function selectedKeyConditions(params, column, keyIds) {
  if (keyIds === null) return [];
  const named = keyIds.filter((id) => id !== MASTER_KEY);
  const parts = [];
  if (named.length > 0)               parts.push(keyScopeCondition(params, column, named));
  if (named.length !== keyIds.length) parts.push(`${column} IS NULL`);
  if (parts.length === 0) return ["FALSE"];
  return [parts.length === 1 ? parts[0] : `(${parts.join(" OR ")})`];
}

/**
 * 질의 key_ids의 쉼표 목록. 비어 있으면 빈 배열이다.
 *
 * @param {URL} url
 * @returns {string[]}
 */
export function parseKeyIds(url) {
  return (url.searchParams.get("key_ids") || "")
    .split(",").map(value => value.trim()).filter(Boolean);
}

/**
 * selectedKeyIds 조건을 WHERE 절 뒤에 바로 붙이는 문자열로 만든다. 키 인자가 없으면 빈 문자열이다.
 *
 * @param {import('pg').Pool} pool
 * @param {URL}    url
 * @param {Array}  params 바인딩 배열 (in-place로 push된다)
 * @param {string} [column]
 * @returns {Promise<string>}
 */
export async function selectedKeySql(pool, url, params, column = "key_id") {
  return selectedKeyConditions(params, column, await selectedKeyIds(pool, url)).map((c) => ` AND ${c}`).join("");
}

/**
 * group_id에 속한 key_id 목록 조회
 * @param {import('pg').Pool} pool
 * @param {string} groupId
 * @returns {Promise<string[]>}
 */
export async function fetchGroupKeyIds(pool, groupId) {
  const { rows } = await pool.query(
    `SELECT key_id FROM ${SCHEMA}.api_key_group_members WHERE group_id = $1`,
    [groupId]
  );
  return rows.map(r => r.key_id);
}
