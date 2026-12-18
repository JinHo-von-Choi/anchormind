/**
 * 작업 전체를 처리한 뒤 한 번 하는 일과 그 되돌리기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 *   merge     보존 정책을 대상 workspace로 합치고, 고르면 별칭을 만든다
 *   transfer  한쪽만 옮긴 링크와 파생 관계를 끊고, 묶음 요약과 사례 기록의 키를 맞춘다. 복사이면 복사한 파편끼리 잇는다
 *   purge     키 전체를 비울 때 링크 재통합 이력도 지운다
 *
 * 되돌리는 데 필요한 값은 작업 요약(policy, alias)과 추가 항목(cut_link, cut_lineage, move_case)에 남긴다.
 * 모두 호출자가 연 트랜잭션 안에서 부른다.
 */

import { SCHEMA }                       from "../../memory/schema.js";
import { activeLinkCondition }          from "../../memory/link/LinkVisibility.js";
import { mergeRetentionPolicyRows }     from "../RetentionPolicyStore.js";
import { EXTRA_ACTIONS, insertItems, patchSummary } from "./job-store.js";
import { cutLinks, restoreLinks }       from "./job-links.js";

const DONE_IDS = `SELECT i.target_id FROM ${SCHEMA}.admin_job_items i WHERE i.job_id = $1 AND i.state = 'done' AND i.action = 'transfer'`;

async function nextSeq(client, jobId) {
  const { rows } = await client.query(`SELECT COALESCE(max(seq), 0) + 1 AS n FROM ${SCHEMA}.admin_job_items WHERE job_id = $1`, [jobId]);
  return rows[0].n;
}

/** 정책 행을 통째로 읽는다. 되돌릴 때 같은 값으로 넣는다. */
async function policyRows(client, { keyId, from, to }) {
  const { rows } = await client.query(
    `SELECT to_jsonb(p) - 'updated_at' AS row FROM ${SCHEMA}.key_retention_policies p
      WHERE key_id = $1 AND workspace = ANY($2::text[]) ORDER BY workspace`, [keyId, [from, to]]);
  return rows.map((r) => r.row);
}

async function finalizeMerge(client, job) {
  const p      = job.params;
  const before = await policyRows(client, p);
  const merged = await mergeRetentionPolicyRows(client, p.keyId, p.from, p.to, { apply: true });
  const patch  = {};
  if (merged) patch.policy = { before, after: await policyRows(client, p) };
  if (p.createAlias) {
    const { rows } = await client.query(
      `INSERT INTO ${SCHEMA}.key_workspace_aliases (key_id, alias, workspace)
       SELECT $1, $2, $3
        WHERE NOT EXISTS (SELECT 1 FROM ${SCHEMA}.key_workspace_aliases WHERE key_id = $1 AND (alias = $3 OR workspace = $2))
       ON CONFLICT (key_id, alias) DO NOTHING RETURNING alias`, [p.keyId, p.from, p.to]);
    patch.alias = rows.length > 0 ? "created" : "skipped";
  }
  if (Object.keys(patch).length > 0) await patchSummary(client, job.id, patch);
}

async function undoMerge(client, job) {
  const { params: p, summary } = job;
  if (summary.alias === "created") {
    await client.query(
      `DELETE FROM ${SCHEMA}.key_workspace_aliases WHERE key_id = $1 AND alias = $2 AND workspace = $3`, [p.keyId, p.from, p.to]);
  }
  if (!summary.policy) return;
  const { rows: [{ same }] } = await client.query(
    "SELECT $1::jsonb = $2::jsonb AS same", [JSON.stringify(await policyRows(client, p)), JSON.stringify(summary.policy.after)]);
  if (!same) {
    await patchSummary(client, job.id, { policyUndo: "changed_after_job" });
    return;
  }
  await client.query(`DELETE FROM ${SCHEMA}.key_retention_policies WHERE key_id = $1 AND workspace = ANY($2::text[])`, [p.keyId, [p.from, p.to]]);
  await client.query(
    `INSERT INTO ${SCHEMA}.key_retention_policies
     SELECT r.* FROM jsonb_array_elements($1::jsonb) AS e(row)
       CROSS JOIN LATERAL jsonb_populate_record(NULL::${SCHEMA}.key_retention_policies, e.row || jsonb_build_object('updated_at', NOW())) AS r`,
    [JSON.stringify(summary.policy.before)]);
}

async function finalizeTransfer(client, job) {
  const items = [];
  const { rows: links } = await client.query(
    `SELECT DISTINCT l.id::text AS id, l.from_id, l.to_id, l.relation_type
       FROM (${DONE_IDS}) m(id)
       JOIN ${SCHEMA}.fragment_links l ON l.from_id = m.id OR l.to_id = m.id
       JOIN ${SCHEMA}.fragments a ON a.id = l.from_id
       JOIN ${SCHEMA}.fragments b ON b.id = l.to_id
      WHERE ${activeLinkCondition("l")} AND a.key_id IS DISTINCT FROM b.key_id`, [job.id]);
  if (links.length > 0) {
    const cut = await cutLinks(client, links.map((l) => l.id));
    for (const l of links) if (cut.has(l.id)) items.push({ target_id: l.id, action: "cut_link", state: "done", before: l });
  }

  const { rows: lineage } = await client.query(
    `DELETE FROM ${SCHEMA}.fragment_lineage g
      USING ${SCHEMA}.fragments c, ${SCHEMA}.fragments p
      WHERE c.id = g.child_id AND p.id = g.parent_id AND c.key_id IS DISTINCT FROM p.key_id
        AND (g.child_id IN (${DONE_IDS}) OR g.parent_id IN (${DONE_IDS}))
      RETURNING to_jsonb(g) AS row`, [job.id]);
  for (const { row } of lineage) items.push({ target_id: `${row.child_id}/${row.parent_id}`, action: "cut_lineage", state: "done", before: row });

  /** 옮긴 파편만으로 만든 묶음 요약은 새 키로 옮기고, 옮기지 않은 파편이 섞인 요약은 지운다(정리 주기가 다시 만든다). */
  await client.query(
    `UPDATE ${SCHEMA}.fragment_digest d SET key_id = $2
      WHERE d.source_ids <@ ARRAY(${DONE_IDS}) AND cardinality(d.source_ids) > 0
        AND NOT EXISTS (SELECT 1 FROM ${SCHEMA}.fragments f WHERE f.id = ANY(d.source_ids) AND f.workspace IS DISTINCT FROM d.workspace)
        AND NOT EXISTS (SELECT 1 FROM ${SCHEMA}.fragment_digest o
                         WHERE o.key_id = $2 AND COALESCE(o.workspace, '') = COALESCE(d.workspace, '')
                           AND o.agent_id = d.agent_id AND o.kind = d.kind AND o.subject = d.subject)`, [job.id, job.params.toKey]);
  await client.query(
    `DELETE FROM ${SCHEMA}.fragment_digest d WHERE d.source_ids && ARRAY(${DONE_IDS}) AND d.key_id IS DISTINCT FROM $2`, [job.id, job.params.toKey]);

  /** 사례에 딸린 파편이 원래 키에 하나도 남지 않았을 때만 사례 기록을 옮긴다. */
  const { rows: cases } = await client.query(
    `WITH moved AS (
       SELECT DISTINCT f.case_id, i.before ->> 'key_id' AS old_key
         FROM ${SCHEMA}.admin_job_items i JOIN ${SCHEMA}.fragments f ON f.id = i.target_id
        WHERE i.job_id = $1 AND i.state = 'done' AND i.action = 'transfer' AND f.case_id IS NOT NULL
     ), whole AS (
       SELECT m.* FROM moved m
        WHERE NOT EXISTS (SELECT 1 FROM ${SCHEMA}.fragments f
                           WHERE f.case_id = m.case_id AND f.key_id IS NOT DISTINCT FROM m.old_key)
     ), changed AS (
       UPDATE ${SCHEMA}.case_events e SET key_id = $2 FROM whole w
        WHERE e.case_id = w.case_id AND e.key_id IS NOT DISTINCT FROM w.old_key
        RETURNING e.event_id, e.case_id, w.old_key
     )
     SELECT case_id, old_key, array_agg(event_id::text) AS events FROM changed GROUP BY case_id, old_key`, [job.id, job.params.toKey]);
  for (const c of cases) items.push({ target_id: c.case_id, action: "move_case", state: "done", before: { key_id: c.old_key, events: c.events } });

  if (items.length === 0) return;
  await insertItems(client, job.id, await nextSeq(client, job.id), items);
  await client.query(
    `UPDATE ${SCHEMA}.admin_job_items SET cleaned = TRUE WHERE job_id = $1 AND action = ANY($2::text[])`, [job.id, EXTRA_ACTIONS]);
}

/** 복사한 파편끼리의 링크와 linked_to를 새 id로 만든다. */
async function finalizeCopy(client, job) {
  const pairs = `SELECT i.target_id AS src, i.after ->> 'id' AS dst FROM ${SCHEMA}.admin_job_items i
                  WHERE i.job_id = $1 AND i.state = 'done' AND i.action = 'copy'`;
  await client.query(
    `WITH copied AS (${pairs})
     INSERT INTO ${SCHEMA}.fragment_links (from_id, to_id, relation_type, weight, confidence, decay_rate, quarantine_state, producer)
     SELECT a.dst, b.dst, l.relation_type, l.weight, l.confidence, l.decay_rate, l.quarantine_state, l.producer
       FROM ${SCHEMA}.fragment_links l JOIN copied a ON a.src = l.from_id JOIN copied b ON b.src = l.to_id
      WHERE ${activeLinkCondition("l")}
     ON CONFLICT (from_id, to_id) DO NOTHING`, [job.id]);
  await client.query(
    `WITH copied AS (${pairs}), mapped AS (
       SELECT c.dst, array_agg(t.dst) AS ids
         FROM copied c JOIN ${SCHEMA}.fragments f ON f.id = c.src
         CROSS JOIN LATERAL unnest(f.linked_to) AS x(id) JOIN copied t ON t.src = x.id
        GROUP BY c.dst)
     UPDATE ${SCHEMA}.fragments f SET linked_to = mapped.ids FROM mapped WHERE f.id = mapped.dst`, [job.id]);
}

/**
 * 모든 항목을 처리한 뒤 한 번 부른다.
 *
 * @param {import("pg").PoolClient} client
 * @param {object} job
 */
export async function finalizeJob(client, job) {
  if (job.kind === "merge") await finalizeMerge(client, job);
  if (job.kind === "transfer") await (job.params.copy ? finalizeCopy(client, job) : finalizeTransfer(client, job));
  if (job.kind === "purge" && job.params.historyOfKey) {
    const { rowCount } = await client.query(`DELETE FROM ${SCHEMA}.link_reconsolidations WHERE key_id = $1`, [job.params.historyOfKey]);
    await patchSummary(client, job.id, { reconsolidationsDeleted: rowCount ?? 0 });
  }
}

/**
 * 파편 항목을 모두 되돌린 뒤 부른다. 링크와 사례 기록은 양쪽 파편이 원래 키로 돌아온 뒤라야 이어진다.
 *
 * @param {import("pg").PoolClient} client
 * @param {object} job
 */
export async function undoFinalize(client, job) {
  if (job.kind === "merge") await undoMerge(client, job);
  if (job.kind !== "transfer" || job.params.copy) return;
  const { rows } = await client.query(
    `SELECT seq, target_id, action, before FROM ${SCHEMA}.admin_job_items
      WHERE job_id = $1 AND state = 'done' AND action = ANY($2::text[]) ORDER BY seq`, [job.id, EXTRA_ACTIONS]);
  const back = new Set();
  const links = rows.filter((r) => r.action === "cut_link");
  if (links.length > 0) {
    const restored = await restoreLinks(client, links.map((l) => l.target_id));
    for (const l of links) if (restored.has(l.target_id)) back.add(l.seq);
  }
  for (const r of rows) {
    if (r.action === "cut_lineage") {
      const { rowCount } = await client.query(
        `INSERT INTO ${SCHEMA}.fragment_lineage
         SELECT g.* FROM jsonb_populate_record(NULL::${SCHEMA}.fragment_lineage, $1::jsonb) AS g
          WHERE EXISTS (SELECT 1 FROM ${SCHEMA}.fragments WHERE id = g.child_id)
            AND EXISTS (SELECT 1 FROM ${SCHEMA}.fragments WHERE id = g.parent_id)
         ON CONFLICT DO NOTHING`, [JSON.stringify(r.before)]);
      if (rowCount > 0) back.add(r.seq);
    } else if (r.action === "move_case") {
      const { rowCount } = await client.query(
        `UPDATE ${SCHEMA}.case_events SET key_id = $2 WHERE event_id = ANY($1::uuid[]) AND key_id = $3`,
        [r.before.events, r.before.key_id, job.params.toKey]);
      if (rowCount > 0) back.add(r.seq);
    }
  }
  await client.query(
    `UPDATE ${SCHEMA}.admin_job_items
        SET state = CASE WHEN seq = ANY($2::int[]) THEN 'undone' ELSE 'undo_conflict' END,
            reason = CASE WHEN seq = ANY($2::int[]) THEN NULL ELSE 'changed_after_job' END
      WHERE job_id = $1 AND state = 'done' AND action = ANY($3::text[])`, [job.id, [...back], EXTRA_ACTIONS]);
  await client.query(
    `DELETE FROM ${SCHEMA}.fragment_digest d
      WHERE d.source_ids && ARRAY(SELECT target_id FROM ${SCHEMA}.admin_job_items WHERE job_id = $1 AND action = 'transfer')`, [job.id]);
}
