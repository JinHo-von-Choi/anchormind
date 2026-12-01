/**
 * 재공고화(ReconsolidationEngine)의 링크 weight 갱신 실서버 시험(일회용 DB)
 *
 * 작성자: 최진호
 * 작성일: 2026-12-02
 *
 * 함께 회상되어 weight가 2를 넘게 쌓인 링크를 강화하거나 약화해도 누적값을 2로 자르지 않는지,
 * 0 아래로는 내려가지 않는지, 감사 기록의 이전 값이 갱신 전 값인지 본다.
 */
import crypto                       from "node:crypto";
import { describe, it, before, after } from "node:test";
import assert                       from "node:assert/strict";

process.env.EMBEDDING_BASE_URL = "http://127.0.0.1:9";

const { prepareLaneDatabase, dropLaneDatabase, directQuery, SCHEMA } = await import("./_harness.js");
await prepareLaneDatabase();

const { shutdownPool }   = await import("../../lib/tools/db.js");
const { reconsolidate }  = await import("../../lib/memory/link/ReconsolidationEngine.js");

const RUN = `rc-${crypto.randomBytes(4).toString("hex")}`;

after(async () => {
  try {
    await shutdownPool();
  } finally {
    await dropLaneDatabase();
  }
});

async function fragment() {
  const id = `${RUN}-${crypto.randomUUID()}`;
  await directQuery(
    `INSERT INTO ${SCHEMA}.fragments (id, content, type, topic, importance, agent_id, keywords, content_hash)
     VALUES ($1, 'rc ' || $1, 'fact', 'rc', 0.5, 'default', '{}', md5($1))`, [id]);
  return id;
}

async function link(weight) {
  const { rows } = await directQuery(
    `INSERT INTO ${SCHEMA}.fragment_links (from_id, to_id, relation_type, weight)
     VALUES ($1, $2, 'co_retrieved', $3) RETURNING id`, [await fragment(), await fragment(), weight]);
  return rows[0].id;
}

const weightOf = async (id) => Number((await directQuery(`SELECT weight FROM ${SCHEMA}.fragment_links WHERE id = $1`, [id])).rows[0].weight);

describe("재공고화 weight", () => {
  let strong;
  before(async () => { strong = await link(12); });

  it("누적 weight를 강화하면 더하고, 약화하면 빼며 2로 자르지 않는다", async () => {
    const up = await reconsolidate(strong, "reinforce");
    assert.equal(Number(up.old_weight), 12);
    assert.ok(Math.abs(await weightOf(strong) - 12.2) < 1e-5);
    await reconsolidate(strong, "decay");
    assert.ok(Math.abs(await weightOf(strong) - 12.05) < 1e-5);
  });

  it("0 아래로는 내려가지 않고 감사 기록의 이전 값은 갱신 전 값이다", async () => {
    const weak = await link(0.1);
    const row  = await reconsolidate(weak, "quarantine");
    assert.equal(await weightOf(weak), 0);
    assert.ok(Math.abs(Number(row.old_weight) - 0.1) < 1e-5);
    const { rows } = await directQuery(
      `SELECT old_weight, new_weight FROM ${SCHEMA}.link_reconsolidations WHERE link_id = $1`, [weak]);
    assert.ok(Math.abs(Number(rows[0].old_weight) - 0.1) < 1e-5);
    assert.equal(Number(rows[0].new_weight), 0);
  });
});
