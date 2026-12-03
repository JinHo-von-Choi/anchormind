/**
 * 자동 링크 여러 개를 한 트랜잭션으로 쓰는 공용 함수
 *
 * 작성자: 최진호
 * 작성일: 2026-12-03
 */

import { logWarn } from "../../logger.js";

/** PostgreSQL 외래 키 위반. 링크를 만드는 사이 한쪽 파편이 지워졌다. */
export const FK_VIOLATION = "23503";

/**
 * 쌍 전체를 한 번에 쓴다. 실패하면 전체가 되돌려지므로 호출자는 한 건씩 쓰는 경로로 다시 쓴다.
 * upsert라 같은 쌍을 다시 써도 결과가 같다. 쌍이 하나면 묶을 이득이 없어 쓰지 않고 false를 돌려준다.
 *
 * @param {{createLinks: Function}} store
 * @param {Array<{fromId: string, toId: string, relationType: string}>} pairs
 * @param {string} agentId
 * @param {string} producer - 링크 쓰기 지표의 경로 이름
 * @returns {Promise<boolean>} 모두 썼으면 true
 */
export async function writeLinksAtOnce(store, pairs, agentId, producer) {
  if (pairs.length < 2 || typeof store.createLinks !== "function") return false;
  try {
    await store.createLinks(pairs, agentId, { producer, lockTimeoutMs: 0 });
    return true;
  } catch (err) {
    if (err?.code !== FK_VIOLATION) logWarn(`[links] ${producer} 묶음 쓰기 실패, 한 건씩 다시 쓴다: ${err.message}`);
    return false;
  }
}
