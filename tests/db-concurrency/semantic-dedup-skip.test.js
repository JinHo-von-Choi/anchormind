/**
 * 의미 중복 검사의 묶음 건너뛰기 시험
 *
 * 작성자: 최진호
 * 작성일: 2026-12-03
 *
 * 실제 PostgreSQL에서 지문 SQL이 벡터 변화를 알아보고, 건너뛰기를 켠 결과가 끈 결과와 같은지 확인한다.
 */

import { describe, it, after } from "node:test";
import assert                  from "node:assert/strict";
import crypto                  from "node:crypto";

const { SCHEMA, prepareLaneDatabase, dropLaneDatabase, seedFragments, directQuery } = await import("./_harness.js");

await prepareLaneDatabase();

const { runSemanticDedup, resetSettledGroups } = await import("../../lib/memory/consolidate/SemanticDedup.js");
const { MEMORY_CONFIG }        = await import("../../config/memory.js");
const { EMBEDDING_DIMENSIONS } = await import("../../lib/config.js");
const { shutdownPool }         = await import("../../lib/tools/db.js");

after(async () => {
  try {
    await shutdownPool();
  } finally {
    await dropLaneDatabase();
  }
});

/** 축 하나만 1이고 다음 축에 작은 값을 더한 벡터 */
function vector(axis, tilt = 0) {
  const v = new Array(EMBEDDING_DIMENSIONS).fill(0);
  v[axis] = 1;
  v[axis + 1] = tilt;
  return `[${v.join(",")}]`;
}

const setVector = (id, v) => directQuery(`UPDATE ${SCHEMA}.fragments SET embedding = $2::vector WHERE id = $1`, [id, v]);

async function openIds(ids) {
  const { rows } = await directQuery(`SELECT id FROM ${SCHEMA}.fragments WHERE id = ANY($1::text[]) AND valid_to IS NULL`, [ids]);
  return rows.map(r => r.id).sort();
}

async function seedGroup() {
  const ids = await seedFragments(`dedup-skip-${crypto.randomUUID().slice(0, 8)}`, 5);
  for (const [i, id] of ids.entries()) {
    await directQuery(`UPDATE ${SCHEMA}.fragments SET content = '같은 본문', is_anchor = false, created_at = NOW() - ($2 || ' hours')::interval WHERE id = $1`, [id, i]);
    await setVector(id, vector(i * 2));
  }
  return ids;
}

/** 아무것도 바뀌지 않은 회차를 끼운 뒤 벡터 하나를 다른 파편 쪽으로 옮긴다. */
async function runScenario(skipUnchanged) {
  resetSettledGroups();
  MEMORY_CONFIG.dedup.skipUnchanged = skipUnchanged;
  const ids     = await seedGroup();
  const results = [await runSemanticDedup(), await runSemanticDedup()];
  await setVector(ids[1], vector(0, 0.001));
  results.push(await runSemanticDedup());
  const open = await openIds(ids);
  return { results, open: ids.map(id => open.includes(id)) };
}

describe("의미 중복 검사 건너뛰기", () => {
  it("벡터만 바뀐 묶음을 다시 검사하고, 끈 실행과 병합 결과가 같다", async () => {
    const on  = await runScenario(true);
    const off = await runScenario(false);
    assert.deepEqual(on, { results: [0, 0, 1], open: [true, false, true, true, true] });
    assert.deepEqual(on, off);
  });

  it("지문을 만들어 두 번째 회차에 묶음을 읽지 않는다", async () => {
    resetSettledGroups();
    MEMORY_CONFIG.dedup.skipUnchanged = true;
    await seedGroup();
    await runSemanticDedup();
    const before = await directQuery(`SELECT COUNT(*)::int AS n FROM ${SCHEMA}.fragments`);
    const { logs } = await captureInfo(() => runSemanticDedup());
    assert.ok(before.rows[0].n > 0);
    assert.match(logs, /unchanged groups skipped [1-9]/);
  });
});

/** 표준 출력에 찍힌 정리 로그를 모은다. */
async function captureInfo(fn) {
  const chunks   = [];
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => { chunks.push(String(chunk)); return original(chunk, ...rest); };
  try {
    await fn();
    await new Promise(r => setTimeout(r, 100));
  } finally {
    process.stdout.write = original;
  }
  return { logs: chunks.join("") };
}
