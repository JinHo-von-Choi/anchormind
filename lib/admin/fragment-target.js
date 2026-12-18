/**
 * 관리 API가 파편 하나를 고치거나 지울 때 함께 쓰는 조회와 응답
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 */

import { getPrimaryPool }  from "../tools/db.js";
import { queryScoped, ROW_SUBJECT } from "../tools/row-scope.js";
import { SCHEMA }          from "../memory/schema.js";
import { NOT_WM_ROW }      from "../memory/WorkingMemorySql.js";
import { revisionSql }     from "../memory/write/Revision.js";
import { selectedKeySql }  from "./admin-key-filter.js";

/**
 * MemoryManager 지연 로딩.
 * 상위 import는 무거운 메모리 스택을 끌어와 경량 admin 테스트(db.js mock)와
 * 충돌하므로, 처리기 호출 시점에만 동적 import 한다.
 * @returns {Promise<import("../memory/MemoryManager.js").MemoryManager>}
 */
export async function getManager() {
  const { MemoryManager } = await import("../memory/MemoryManager.js");
  return MemoryManager.getInstance();
}

/**
 * 수정, 삭제, 이력 요청이 가리키는 파편 행. 키 인자(key_id, key_ids, group_id)가 고른 범위 밖이면 null이다.
 * 처리기는 agent_id가 같은 파편만 찾으므로, 이 행의 agent_id를 넘겨야 목록에 보이는 파편을 모두 다룰 수 있다.
 *
 * @param {URL}    url
 * @param {string} fragId
 * @returns {Promise<{ id: string, agent_id: string, key_id: string|null, revision: string }|null>}
 */
export async function findTargetFragment(url, fragId) {
  const pool   = getPrimaryPool();
  const params = [fragId];
  const keySql = await selectedKeySql(pool, url, params);
  const revision = revisionSql("f");
  const { rows } = await queryScoped(pool,
    `SELECT id, agent_id, key_id, ${revision} AS revision FROM ${SCHEMA}.fragments f WHERE id = $1 AND ${NOT_WM_ROW}${keySql}`,
    params, ROW_SUBJECT.ADMIN
  );
  return rows[0] ?? null;
}

export const FRAGMENT_NOT_FOUND = Object.freeze({ error: "Fragment not found", code: "not_found" });

/**
 * 쓰기 처리기가 던진 예외를 관리 API 응답으로 바꾼다.
 * 입력 검증 오류(code -32602)는 400과 검증 문구, 그 밖의 예외는 500과 고정 문구다.
 *
 * @param {import("node:http").ServerResponse} res
 * @param {Error & { code?: number|string }} err
 */
export function respondWriteError(res, err) {
  if (err?.code === -32602) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: err.message }));
    return;
  }
  res.statusCode = 500;
  res.end(JSON.stringify({ error: "Internal error" }));
}
