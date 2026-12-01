/**
 * Reconsolidation Engine
 * fragment_links의 weight/confidence를 동적으로 갱신하고 이력을 기록한다.
 *
 * 작성자: 최진호
 * 작성일: 2026-04-03
 */

import { getPrimaryPool } from "../../tools/db.js";
import { SCHEMA } from "../schema.js";
import { logWarn } from "../../logger.js";
import { beginScoped, queryScoped, ROW_SUBJECT } from "../../tools/row-scope.js";

const DELTAS = {
  reinforce  :  0.2,
  decay      : -0.15,
  quarantine : -0.3,
  restore    :  0.3,
  soft_delete:  0,
};

/** 동일 link 60초 내 재감쇠 방지 */
const RATE_LIMIT_MS  = 60_000;
const lastDecayAt    = new Map();
const DECAY_ACTIONS  = new Set(["decay", "quarantine"]);

export async function reconsolidate(linkId, action, { triggeredBy = null, keyId = null } = {}) {
  if (DECAY_ACTIONS.has(action)) {
    const last = lastDecayAt.get(linkId);
    if (last && Date.now() - last < RATE_LIMIT_MS) return null;
    lastDecayAt.set(linkId, Date.now());
  }

  const delta  = DELTAS[action] ?? 0;
  const pool   = getPrimaryPool();
  const client = await pool.connect();
  try {
    /** 링크 가중치 조정은 링크 id로 한 행만 고치는 유지 작업이다. 링크 양 끝의 소유는 호출자가 확인한다. */
    await beginScoped(pool, client, { subject: ROW_SUBJECT.SYSTEM });

    /**
     * weight는 함께 회상될 때마다 1씩 쌓이는 연합 강도이고, 점수에 쓸 때 tanh로 포화시킨다(GraphNeighborSearch).
     * 그래서 위쪽은 자르지 않고 0 아래로만 내려가지 않게 한다. 위를 2에서 자르면 강화 한 번에 누적값이 2로 떨어진다.
     * 감사 기록의 이전 값은 갱신 전 행에서 그대로 읽는다.
     */
    const res = await client.query(`
      UPDATE ${SCHEMA}.fragment_links l
      SET weight          = GREATEST(0, l.weight + $1),
          confidence      = CASE WHEN $1 < 0
                                 THEN GREATEST(0, l.confidence - 0.1)
                                 WHEN $1 > 0
                                 THEN LEAST(1, l.confidence + 0.05)
                                 ELSE l.confidence END,
          quarantine_state = CASE
                               WHEN $2 = 'quarantine' THEN 'soft'
                               WHEN $2 = 'restore'    THEN 'released'
                               ELSE l.quarantine_state
                             END,
          deleted_at      = CASE WHEN $2 = 'soft_delete' THEN NOW()  ELSE l.deleted_at  END,
          delete_reason   = CASE WHEN $2 = 'soft_delete' THEN $3     ELSE l.delete_reason END
      FROM (SELECT id, weight, confidence FROM ${SCHEMA}.fragment_links WHERE id = $4 FOR UPDATE) prev
      WHERE l.id = prev.id AND l.deleted_at IS NULL
      RETURNING l.id,
                l.weight          AS new_weight,
                l.confidence      AS new_confidence,
                prev.weight       AS old_weight,
                prev.confidence   AS old_confidence
    `, [delta, action, triggeredBy, linkId]);

    if (!res.rows.length) {
      await client.query("ROLLBACK");
      return null;
    }
    const row = res.rows[0];

    await client.query(`
      INSERT INTO ${SCHEMA}.link_reconsolidations
        (link_id, action, old_weight, new_weight, old_confidence, new_confidence,
         reason, triggered_by, key_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    `, [linkId, action,
        row.old_weight, row.new_weight,
        row.old_confidence, row.new_confidence,
        triggeredBy ?? action, triggeredBy, keyId]);

    await client.query("COMMIT");
    return row;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** contradicts 감지 시 인접 related/temporal 링크 soft quarantine */
export async function quarantineAdjacentLinks(fromId, toId, keyId) {
  const pool  = getPrimaryPool();
  const links = await queryScoped(pool, `
    SELECT id FROM ${SCHEMA}.fragment_links
    WHERE (from_id = $1 AND to_id = $2 OR from_id = $2 AND to_id = $1)
      AND relation_type IN ('related', 'temporal')
      AND deleted_at IS NULL
      AND (quarantine_state IS NULL OR quarantine_state = 'released')
  `, [fromId, toId], ROW_SUBJECT.SYSTEM);

  const settled = await Promise.allSettled(
    links.rows.map(l => reconsolidate(l.id, "quarantine", {
      triggeredBy: `conflict:${fromId}<->${toId}`,
      keyId
    }))
  );

  const failed = settled.filter(r => r.status === "rejected");
  if (failed.length > 0) {
    const reason = failed[0].reason;
    logWarn(`[Reconsolidation] quarantine failed for ${failed.length}/${settled.length} links (${fromId}<->${toId}): ${reason?.message ?? reason}`);
  }

  return settled;
}
