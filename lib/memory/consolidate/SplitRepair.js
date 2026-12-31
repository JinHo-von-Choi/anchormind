/**
 * SplitRepair - 나누면서 이름을 잃은 기억의 원본 되살리기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 긴 기억을 나눈 뒤 원본에 있던 파일명, 경로, 코드 이름이 나눈 기억 어디에도 없으면 원본을 다시 열고 나눈 기억을 닫는다.
 * 원본이 남아 있고 분할 때문에 닫혔을 때만 되살린다. 나눈 기억 가운데 고쳤거나 닫혔거나 지운 것이 있으면 그 뒤의 판단을
 * 덮어쓰게 되므로 건너뛴다. 되살린 원본에는 분할 실패 사유를 적어 다시 나누지 않게 한다.
 *
 * 닫혀 있던 원본은 접근 시각이 분할 전에 멈춰 있다. 그대로 열면 다음 정리가 오래 쓰지 않은 기억으로 보고 중요도를 한꺼번에
 * 내리거나 지우므로, 나눈 기억의 보관 등급과 접근 기록을 이어받는다.
 */

import { queryWithAgentVector }     from "../../tools/db.js";
import { deindexRows, reindexRows } from "../FragmentIndex.js";
import { DEINDEX_COLUMNS, SCHEMA }  from "../schema.js";
import { notInTrashSql }            from "../TrashSql.js";
import { LINEAGE_RELATIONS }        from "../write/Lineage.js";
import { findMissingIdentifiers }   from "./split-gate.js";

const STAGE = "split_long_fragments";

/** 분할이 원본의 중요도에 곱한 값(split-gate.js clampChildImportance). 변경 기록이 지워졌으면 이 값으로 되짚는다. */
const CHILD_IMPORTANCE_RATIO = 0.7;

const LIST_SQL = `
  SELECT p.id, p.workspace, p.content, k.ids, k.texts,
         COALESCE((c.before ->> 'importance')::real, LEAST(1, k.importance / ${CHILD_IMPORTANCE_RATIO})) AS importance,
         COALESCE(c.before ->> 'ttl_tier', 'warm') AS ttl_tier
    FROM ${SCHEMA}.fragments p
    JOIN LATERAL (
      SELECT array_agg(f.id ORDER BY f.id) AS ids, array_agg(f.content ORDER BY f.id) AS texts, max(f.importance) AS importance,
             bool_and(f.valid_to IS NULL AND NOT EXISTS (
               SELECT 1 FROM ${SCHEMA}.fragment_versions v WHERE v.fragment_id = f.id)) AS untouched
        FROM ${SCHEMA}.fragment_lineage l JOIN ${SCHEMA}.fragments f ON f.id = l.child_id
       WHERE l.parent_id = p.id AND l.relation = '${LINEAGE_RELATIONS.SPLIT}'
    ) k ON k.untouched
    LEFT JOIN LATERAL (
      SELECT before FROM ${SCHEMA}.consolidation_changes
       WHERE fragment_id = p.id AND stage = '${STAGE}' AND action = 'closed' AND rolled_back_at IS NULL
       ORDER BY id DESC LIMIT 1
    ) c ON TRUE
   WHERE p.valid_to IS NOT NULL AND ${notInTrashSql("p")}
     AND NOT EXISTS (SELECT 1 FROM ${SCHEMA}.fragment_links s WHERE s.from_id = p.id AND s.relation_type = 'superseded_by' AND s.deleted_at IS NULL)
     AND NOT EXISTS (
       SELECT 1 FROM ${SCHEMA}.consolidation_changes m
        WHERE m.successor_id = p.id AND m.stage = '${STAGE}' AND m.action = 'created'
          AND NOT EXISTS (SELECT 1 FROM ${SCHEMA}.fragments f WHERE f.id = m.fragment_id))
   ORDER BY p.id`;

/** 나눈 기억이 모두 그대로일 때만 한 문장으로 닫고 원본을 연다. */
const RESTORE_SQL = `
  WITH ready AS (
    SELECT count(*) = cardinality($2::text[]) AS ok, bool_or(ttl_tier = 'permanent') AS permanent,
           max(accessed_at) AS accessed_at, max(access_count) AS access_count
      FROM ${SCHEMA}.fragments WHERE id = ANY($2::text[]) AND valid_to IS NULL
  ), parent AS (
    UPDATE ${SCHEMA}.fragments
       SET valid_to = NULL, importance = $3, last_decay_at = NOW(),
           ttl_tier     = CASE WHEN (SELECT permanent FROM ready) THEN 'permanent' ELSE $4 END,
           accessed_at  = GREATEST(accessed_at, (SELECT accessed_at FROM ready)),
           access_count = GREATEST(access_count, (SELECT access_count FROM ready)),
           split_attempt_failed_at = NOW(), split_failure_reason = 'identifier_loss', split_failure_count = 1
     WHERE id = $1 AND valid_to IS NOT NULL AND (SELECT ok FROM ready)
    RETURNING ${DEINDEX_COLUMNS}
  ), children AS (
    UPDATE ${SCHEMA}.fragments
       SET valid_to = NOW()
     WHERE id = ANY($2::text[]) AND valid_to IS NULL AND EXISTS (SELECT 1 FROM parent)
    RETURNING ${DEINDEX_COLUMNS}
  )
  SELECT TRUE AS restored, * FROM parent UNION ALL SELECT FALSE, * FROM children`;

/**
 * 이름을 잃은 분할과 잃은 이름.
 *
 * @returns {Promise<Array<{id: string, workspace: string|null, childIds: string[], lost: string[], importance: number, ttlTier: string}>>}
 */
export async function listLossySplits() {
  const { rows } = await queryWithAgentVector("system", LIST_SQL);
  return rows
    .map(row => ({
      id: row.id, workspace: row.workspace, childIds: row.ids, lost: findMissingIdentifiers(row.content, row.texts),
      importance: row.importance, ttlTier: row.ttl_tier
    }))
    .filter(split => split.lost.length > 0);
}

/**
 * 원본 하나를 되살린다. 그사이 나눈 기억이 바뀌었거나 같은 본문의 기억이 이미 있으면 바꾸지 않는다.
 *
 * @param {{id: string, childIds: string[], importance: number, ttlTier: string}} split listLossySplits의 항목
 * @returns {Promise<boolean>}
 */
export async function restoreSplitParent({ id, childIds, importance, ttlTier }) {
  try {
    const { rows } = await queryWithAgentVector("system", RESTORE_SQL, [id, childIds, importance, ttlTier]);
    if (rows.length === 0) return false;
    await deindexRows(rows.filter(row => !row.restored));
    await reindexRows(rows.filter(row => row.restored));
    return true;
  } catch (err) {
    if (err?.code === "23505") return false;
    throw err;
  }
}
