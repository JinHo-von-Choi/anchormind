/**
 * 보관 기간이 지난 휴지통 파편의 영구 삭제
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * purge_after가 지난 파편을 forget과 같은 연쇄로 지운다. 보류함(held)은 purge_after가 없어 대상이 아니다.
 */

import { getPrimaryPool }            from "../../tools/db.js";
import { beginScoped, ROW_SUBJECT }  from "../../tools/row-scope.js";
import { logInfo, logWarn }          from "../../logger.js";
import { SCHEMA }                    from "../../memory/schema.js";
import { cleanupDeletedRows }        from "../../memory/write/DeleteCleanup.js";
import { deleteFragments }           from "./job-batch.js";

const BATCH_SIZE  = 200;

/** 한 번 부를 때 처리하는 묶음 수 상한. 남은 파편은 다음 주기가 지운다. */
const MAX_BATCHES = 25;

/** 기간이 지난 파편 한 묶음을 지우고 지운 id를 돌려준다. */
async function purgeBatch(pool) {
  const client = await pool.connect();
  try {
    await beginScoped(pool, client, { subject: ROW_SUBJECT.SYSTEM });
    const { rows } = await client.query(
      `SELECT fragment_id FROM ${SCHEMA}.fragment_trash
        WHERE kind = 'trash' AND purge_after < NOW()
        ORDER BY fragment_id LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED`);
    const ids = rows.map((r) => r.fragment_id);
    if (ids.length > 0) await deleteFragments(client, ids);
    await client.query("COMMIT");
    return ids;
  } catch (err) {
    await client.query("ROLLBACK").catch((rollbackErr) => logWarn(`[Trash] rollback failed: ${rollbackErr.message}`));
    throw err;
  } finally {
    client.release();
  }
}

/**
 * @param {{ pool?: import("pg").Pool }} [deps]
 * @returns {Promise<number>} 지운 파편 수
 */
export async function purgeExpiredTrash({ pool = getPrimaryPool() } = {}) {
  let total = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const ids = await purgeBatch(pool);
    if (ids.length === 0) break;
    await cleanupDeletedRows(ids.map((id) => ({ id })), "system", { copies: false });
    total += ids.length;
    if (ids.length < BATCH_SIZE) break;
  }
  if (total > 0) logInfo(`[Trash] purged ${total} expired fragments`);
  return total;
}
