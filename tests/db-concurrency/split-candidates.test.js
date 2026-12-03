/**
 * 긴 파편 분할의 대상 선별과 실패 기록 시험
 *
 * 작성자: 최진호
 * 작성일: 2026-12-03
 *
 * 실제 PostgreSQL에서 선별 몫, 사유별 대기, 실패 횟수, 본문 수정 뒤 기록 삭제를 확인한다.
 */

import { describe, it, after } from "node:test";
import assert                  from "node:assert/strict";
import crypto                  from "node:crypto";

const { SCHEMA, prepareLaneDatabase, dropLaneDatabase, seedFragments, directQuery } = await import("./_harness.js");

await prepareLaneDatabase();

const { ConsolidatorGC, buildSplitCandidateQuery } = await import("../../lib/memory/consolidate/ConsolidatorGC.js");
const { MemoryManager }                = await import("../../lib/memory/MemoryManager.js");
const { getPrimaryPool, shutdownPool } = await import("../../lib/tools/db.js");

after(async () => {
  try {
    await shutdownPool();
  } finally {
    await dropLaneDatabase();
  }
});

async function seedLong(count) {
  await directQuery(`UPDATE ${SCHEMA}.fragments SET valid_to = NOW() WHERE valid_to IS NULL`);
  const ids = await seedFragments(`split-${crypto.randomUUID().slice(0, 8)}`, count);
  for (const [i, id] of ids.entries()) {
    await directQuery(`UPDATE ${SCHEMA}.fragments SET content = repeat('가', $2) || id, content_hash = md5(id) WHERE id = $1`, [id, 900 - i]);
  }
  return ids;
}

const fail = (id, hoursAgo, reason, count) => directQuery(
  `UPDATE ${SCHEMA}.fragments SET split_attempt_failed_at = NOW() - make_interval(hours => $2), split_failure_reason = $3, split_failure_count = $4 WHERE id = $1`,
  [id, hoursAgo, reason, count]);

async function pick(batchSize, opts = {}) {
  const { sql } = buildSplitCandidateQuery([], { batchSize, ...opts });
  return (await directQuery(sql, [300, batchSize, 24])).rows.map(r => r.id);
}

async function splitState(id) {
  const { rows } = await directQuery(
    `SELECT split_attempt_failed_at AS at, split_failure_reason AS reason, split_failure_count AS count FROM ${SCHEMA}.fragments WHERE id = $1`, [id]);
  return rows[0];
}

describe("분할 대상 선별", () => {
  it("실패 기록이 없는 8건과 오래된 실패 2건을 고르고, 스위치를 끄면 긴 순서로만 고른다", async () => {
    const ids   = await seedLong(14);
    const tried = ids.slice(0, 4);
    for (const [i, id] of tried.entries()) await fail(id, 100 + i, "llm_error", 1);

    assert.deepEqual(await pick(10), [...ids.slice(4, 12), tried[3], tried[2]]);
    assert.deepEqual(await pick(10, { retryBackoff: false }), ids.slice(0, 10));
  });

  it("한쪽이 모자라면 다른 쪽으로 채운다", async () => {
    const ids = await seedLong(10);
    for (const id of ids.slice(0, 7)) await fail(id, 100, "llm_error", 1);
    assert.equal((await pick(10)).length, 10);
    assert.deepEqual((await pick(10)).slice(0, 3), ids.slice(7));
    assert.equal((await pick(5)).length, 5);
  });

  it("같은 사유로 거듭 실패하면 24시간, 72시간, 7일을 기다리고 일시 장애는 24시간만 기다린다", async () => {
    const cases = [
      ["low_yield", 1, 25, true], ["low_yield", 2, 71, false], ["low_yield", 2, 73, true],
      ["anchor_loss", 3, 167, false], ["anchor_loss", 9, 169, true], ["llm_error", 9, 25, true], [null, 0, 23, false]
    ];
    const ids = await seedLong(cases.length);
    for (const [i, [reason, count, hours]] of cases.entries()) await fail(ids[i], hours, reason, count);
    const picked = new Set(await pick(20));
    assert.deepEqual(ids.map(id => picked.has(id)), cases.map(c => c[3]));
  });
});

describe("분할 실패 기록", () => {
  it("같은 사유는 횟수를 더하고 다른 사유가 오면 1부터 센다. 본문을 고치면 기록을 지운다", async () => {
    const [id] = await seedLong(1);
    const gc   = new ConsolidatorGC({});
    for (const reason of ["low_yield", "low_yield", "anchor_loss"]) {
      await gc._recordSplitOutcome(getPrimaryPool(), { id }, reason, "시험");
    }
    assert.deepEqual([(await splitState(id)).reason, (await splitState(id)).count], ["anchor_loss", 1]);
    await gc._recordSplitOutcome(getPrimaryPool(), { id }, "anchor_loss", "시험");
    assert.equal((await splitState(id)).count, 2);

    const mm = new MemoryManager();
    await mm.amend({ id, importance: 0.6, agentId: "default", _keyId: null });
    assert.equal((await splitState(id)).count, 2, "본문이 그대로면 기록을 둔다");
    await mm.amend({ id, content: `고친 본문 ${id}`, agentId: "default", _keyId: null });
    assert.deepEqual(await splitState(id), { at: null, reason: null, count: 0 });
  });
});
