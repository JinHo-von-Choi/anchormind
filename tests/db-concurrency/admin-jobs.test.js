/**
 * 관리 콘솔 작업 엔진의 실서버 시험(일회용 DB)
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 작업마다 실행과 되돌리기를 실제 행으로 확인한다.
 *   - 되돌리면 파편 행, 합성 질의, 링크, 사례 기록이 실행 전과 같아진다
 *   - 미리보기 뒤에 바뀐 파편은 건드리지 않고, 작업 뒤에 바뀐 파편은 되돌리지 않는다
 *   - 대상에 같은 본문이 있으면 유효한 파편이 사라지지 않는다
 *   - 키 이전은 원래 키의 이력을 남기고, 복사는 원본을 바꾸지 않는다
 */

import { describe, it, before, after, beforeEach } from "node:test";
import assert                                      from "node:assert/strict";
import crypto                                      from "node:crypto";

process.env.EMBEDDING_BASE_URL = "http://127.0.0.1:9";

const { SCHEMA, prepareLaneDatabase, dropLaneDatabase, directQuery } = await import("./_harness.js");
await prepareLaneDatabase();

const { shutdownPool, getPrimaryPool }  = await import("../../lib/tools/db.js");
const { previewJob }                    = await import("../../lib/admin/jobs/job-plan.js");
const { startJob, runJob, rollbackJob } = await import("../../lib/admin/jobs/job-runner.js");
const { progressOf }                    = await import("../../lib/admin/jobs/job-store.js");
const { purgeExpiredTrash }             = await import("../../lib/admin/jobs/trash-expiry.js");

const A     = "job-key-a";
const B     = "job-key-b";
const actor = "admin:test";

async function insert({ id = `jf-${crypto.randomUUID()}`, content = id, keyId = A, workspace = null, ...rest } = {}) {
  await directQuery(
    `INSERT INTO ${SCHEMA}.fragments
            (id, content, topic, type, importance, ttl_tier, agent_id, keywords, content_hash, key_id, workspace, is_anchor, valid_to, case_id, linked_to, session_id, idempotency_key)
     VALUES ($1, $2, 'job-topic', 'fact', 0.5, 'warm', 'default', '{}', md5($2), $3, $4, $5, $6, $7, $8::text[], $9, $10)`,
    [id, content, keyId, workspace, rest.anchor ?? false, rest.validTo ?? null, rest.caseId ?? null, rest.linkedTo ?? [], rest.session ?? null, rest.idem ?? null]);
  return id;
}

const link = async (from, to, producer = "auto_link", type = "related") => (await directQuery(
  `INSERT INTO ${SCHEMA}.fragment_links (from_id, to_id, relation_type, producer) VALUES ($1, $2, $3, $4) RETURNING id::text AS id`,
  [from, to, type, producer])).rows[0].id;

/** 파편과 딸린 표의 모든 열. 되돌린 뒤 비교한다. */
async function everything() {
  const read = async (sql) => JSON.stringify((await directQuery(sql)).rows);
  return {
    fragments: await read(`SELECT to_jsonb(f) AS r FROM ${SCHEMA}.fragments f ORDER BY id`),
    queries  : await read(`SELECT to_jsonb(q) AS r FROM ${SCHEMA}.fragment_synthetic_query q ORDER BY id`),
    claims   : await read(`SELECT to_jsonb(c) AS r FROM ${SCHEMA}.fragment_claims c ORDER BY id`),
    links    : await read(`SELECT to_jsonb(l) AS r FROM ${SCHEMA}.fragment_links l ORDER BY id`),
    lineage  : await read(`SELECT to_jsonb(l) AS r FROM ${SCHEMA}.fragment_lineage l ORDER BY child_id, parent_id`),
    cases    : await read(`SELECT to_jsonb(e) AS r FROM ${SCHEMA}.case_events e ORDER BY event_id`),
    policies : await read(`SELECT to_jsonb(p) - 'updated_at' AS r FROM ${SCHEMA}.key_retention_policies p ORDER BY key_id, workspace`),
    aliases  : await read(`SELECT alias, workspace FROM ${SCHEMA}.key_workspace_aliases ORDER BY alias`),
    trash    : await read(`SELECT to_jsonb(t) AS r FROM ${SCHEMA}.fragment_trash t ORDER BY fragment_id`)
  };
}

const frag     = async (id) => (await directQuery(`SELECT * FROM ${SCHEMA}.fragments WHERE id = $1`, [id])).rows[0];
const progress = async (id) => (await progressOf(getPrimaryPool(), [id])).get(id);
const preview  = (kind, params, selection) => previewJob({ kind, params, selection }, { actor });

async function apply(job, confirm = {}) {
  await startJob(job.id, confirm, { actor });
  const done = await runJob(job.id);
  assert.equal(done.status, "completed", done.error);
  return done;
}

async function undo(job) {
  await rollbackJob(job.id, { actor });
  const done = await runJob(job.id);
  assert.equal(done.status, "rolled_back", done.error);
}

before(async () => {
  /** 본문 중복을 workspace마다 따로 보는 설치로 맞춘다 */
  await directQuery(`DROP INDEX IF EXISTS ${SCHEMA}.uq_frag_hash_per_key`);
  for (const [id, perms] of [[A, "{read,write,anchor}"], [B, "{read,write}"]]) {
    await directQuery(
      `INSERT INTO ${SCHEMA}.api_keys (id, name, key_hash, key_prefix, permissions) VALUES ($1, $1, $1, 'mmcp_x', $2::text[])`, [id, perms]);
  }
});

beforeEach(async () => {
  await directQuery(`TRUNCATE ${SCHEMA}.fragments, ${SCHEMA}.admin_jobs, ${SCHEMA}.case_events, ${SCHEMA}.key_retention_policies,
    ${SCHEMA}.key_workspace_aliases CASCADE`);
});

after(async () => {
  await shutdownPool();
  await dropLaneDatabase();
});

describe("workspace 옮기기와 합치기", () => {
  it("옮긴 뒤 되돌리면 모든 행이 실행 전과 같다", async () => {
    const one = await insert({ workspace: null });
    await insert({ workspace: null, anchor: true });
    await directQuery(
      `INSERT INTO ${SCHEMA}.fragment_synthetic_query (fragment_id, key_id, workspace, query_text) VALUES ($1, $2, NULL, 'q')`, [one, A]);
    const was = await everything();

    const job = await preview("move", { to: "proj" }, { filter: { key_id: A, workspace_mode: "global" } });
    assert.equal(job.summary.planned, 1);
    assert.deepEqual(job.summary.excluded, { anchor: 1 });
    await apply(job);
    const moved = await frag(one);
    assert.equal(moved.workspace, "proj");
    assert.equal(moved.workspace_source, "admin");
    assert.equal((await directQuery(`SELECT workspace FROM ${SCHEMA}.fragment_synthetic_query`)).rows[0].workspace, "proj");

    await undo(job);
    assert.deepEqual(await everything(), was);
  });

  it("대상에 같은 본문이 있으면 원본을 닫고, 대상이 닫힌 사본뿐이면 원본을 그대로 둔다", async () => {
    const dup    = await insert({ content: "same body" });
    const kept   = await insert({ content: "same body", workspace: "proj" });
    const alone  = await insert({ content: "closed there" });
    await insert({ content: "closed there", workspace: "proj", validTo: "2026-01-01T00:00:00Z" });
    const was    = await everything();

    const job = await preview("move", { to: "proj" }, { ids: [dup, alone] });
    assert.deepEqual(job.summary.conflicts, { closed_duplicate: 1 });
    await apply(job);
    assert.notEqual((await frag(dup)).valid_to, null);
    assert.equal((await frag(kept)).valid_to, null);
    assert.equal((await frag(alone)).valid_to, null);
    assert.equal((await frag(alone)).workspace, null);
    await undo(job);
    assert.deepEqual(await everything(), was);
  });

  it("미리보기 뒤에 바뀐 파편은 옮기지 않고, 작업 뒤에 바뀐 파편은 되돌리지 않는다", async () => {
    const [x, y] = [await insert(), await insert()];
    const job    = await preview("move", { to: "proj" }, { ids: [x, y] });
    await directQuery(`UPDATE ${SCHEMA}.fragments SET workspace = 'elsewhere' WHERE id = $1`, [x]);
    await apply(job);
    assert.equal((await frag(x)).workspace, "elsewhere");
    assert.equal((await frag(y)).workspace, "proj");

    await directQuery(`UPDATE ${SCHEMA}.fragments SET workspace = 'later' WHERE id = $1`, [y]);
    await undo(job);
    assert.equal((await frag(y)).workspace, "later");
    const p = await progress(job.id);
    assert.equal(p.conflict, 1);
    assert.equal(p.undo_conflict, 1);
  });

  it("합치면 닫힌 파편, 보존 정책, 별칭까지 옮기고 되돌리면 모두 돌아온다", async () => {
    await insert({ workspace: "old" });
    await insert({ workspace: "old", validTo: "2026-01-01T00:00:00Z" });
    await insert({ workspace: "old", anchor: true });
    await directQuery(`INSERT INTO ${SCHEMA}.key_retention_policies (key_id, workspace, max_age_days) VALUES ($1, 'old', 90)`, [A]);
    const was = await everything();

    const job = await preview("merge", { keyId: A, from: "old", to: "new", createAlias: true });
    await apply(job);
    const { rows } = await directQuery(`SELECT count(*)::int AS n FROM ${SCHEMA}.fragments WHERE workspace = 'new'`);
    assert.equal(rows[0].n, 3);
    const now = await everything();
    assert.match(now.aliases, /"old"/);
    assert.match(now.policies, /"new"/);
    await undo(job);
    assert.deepEqual(await everything(), was);
  });
});

describe("휴지통", () => {
  it("넣으면 닫히고, 되돌리거나 꺼내면 원래 상태로 돌아온다", async () => {
    const live   = await insert();
    const closed = await insert({ validTo: "2026-01-01T00:00:00.123456Z" });
    const was    = await everything();
    const job    = await preview("trash", {}, { ids: [live, closed] });
    await apply(job);
    assert.notEqual((await frag(live)).valid_to, null);
    const restore = await preview("restore", {}, { filter: { status: "trash" } });
    await apply(restore);
    assert.deepEqual(await everything(), was);
  });

  it("기간이 지난 휴지통 파편만 완전히 지우고 보류함은 남긴다", async () => {
    const [old, recent, held] = [await insert(), await insert(), await insert()];
    await apply(await preview("trash", {}, { ids: [old, recent] }));
    await apply(await preview("trash", { hold: true }, { ids: [held] }));
    await directQuery(`UPDATE ${SCHEMA}.fragment_trash SET purge_after = now() - interval '1 day' WHERE fragment_id = $1`, [old]);
    assert.equal(await purgeExpiredTrash(), 1);
    assert.equal(await frag(old), undefined);
    assert.ok(await frag(recent));
    assert.ok(await frag(held));
  });

  it("완전히 지우기는 건수가 맞아야 하고 다른 파편의 linked_to에서도 지운다", async () => {
    const gone = await insert();
    const rest = await insert({ linkedTo: [gone] });
    const job  = await preview("purge", {}, { ids: [gone] });
    await assert.rejects(startJob(job.id, {}, { actor }), { code: "confirm_count" });
    await apply(job, { confirmCount: 1 });
    assert.equal(await frag(gone), undefined);
    assert.deepEqual((await frag(rest)).linked_to, []);
    await assert.rejects(rollbackJob(job.id, { actor }), { code: "not_undoable" });
  });
});

describe("키 이전", () => {
  async function family() {
    const x = await insert({ workspace: "w", caseId: "case-1", idem: "idem-1" });
    const y = await insert({ workspace: "w", caseId: "case-1", linkedTo: [x] });
    const z = await insert({ workspace: "other" });
    await link(x, y);
    await link(y, z);
    await directQuery(
      `INSERT INTO ${SCHEMA}.case_events (case_id, event_type, summary, source_fragment_id, key_id, workspace)
       VALUES ('case-1', 'decision_committed', 's', $1, $2, 'w')`, [x, A]);
    await directQuery(
      `INSERT INTO ${SCHEMA}.fragment_claims (fragment_id, key_id, subject, predicate, polarity, extractor, rule_version)
       VALUES ($1, $2, 's', 'p', 'positive', 'manual', '1')`, [x, A]);
    return { x, y, z };
  }

  it("옮기면 한쪽만 옮긴 링크를 끊고 사례를 함께 옮기며, 되돌리면 모두 돌아온다", async () => {
    const { x, y } = await family();
    const taken    = await insert({ keyId: B, idem: "idem-1" });
    const was      = await everything();
    const job      = await preview("transfer", { toKey: B }, { filter: { key_id: A, workspace_mode: "named", workspace: "w" } });
    assert.equal(job.summary.effects.linksCut, 1);
    await assert.rejects(startJob(job.id, {}, { actor }), { code: "confirm_name" });
    await apply(job, { confirmName: B });
    assert.equal((await frag(x)).key_id, B);
    assert.equal((await frag(x)).idempotency_key, null);
    assert.equal((await frag(taken)).idempotency_key, "idem-1");
    assert.equal((await directQuery(`SELECT key_id FROM ${SCHEMA}.case_events`)).rows[0].key_id, B);
    assert.equal((await directQuery(`SELECT key_id FROM ${SCHEMA}.fragment_claims`)).rows[0].key_id, B);
    assert.equal((await directQuery(`SELECT count(*)::int AS n FROM ${SCHEMA}.fragment_links WHERE deleted_at IS NULL`)).rows[0].n, 1);
    await undo(job);
    assert.equal((await frag(y)).key_id, A);
    assert.deepEqual(await everything(), was);
  });

  it("복사하면 원본은 그대로이고 사본끼리 이어지며, 되돌리면 사본만 사라진다", async () => {
    const { x, y } = await family();
    const was      = await everything();
    const job      = await preview("transfer", { toKey: B, copy: true }, { ids: [x, y] });
    await apply(job, { confirmName: B });
    assert.equal((await frag(x)).key_id, A);
    const { rows: copies } = await directQuery(`SELECT * FROM ${SCHEMA}.fragments WHERE key_id = $1 ORDER BY content`, [B]);
    assert.equal(copies.length, 2);
    const copyX = copies.find((c) => c.content === x), copyY = copies.find((c) => c.content === y);
    assert.deepEqual(copyY.linked_to, [copyX.id]);
    assert.equal((await directQuery(
      `SELECT count(*)::int AS n FROM ${SCHEMA}.fragment_links WHERE from_id = $1 AND to_id = $2`, [copyX.id, copyY.id])).rows[0].n, 1);
    await undo(job);
    assert.deepEqual(await everything(), was);
  });

  it("대상 키의 파편 상한을 넘거나 앵커 권한이 없으면 막거나 뺀다", async () => {
    const ids    = [await insert(), await insert()];
    const anchor = await insert({ anchor: true });
    await directQuery(`UPDATE ${SCHEMA}.api_keys SET fragment_limit = 1 WHERE id = $1`, [B]);
    try {
      const job = await preview("transfer", { toKey: B }, { ids });
      await assert.rejects(startJob(job.id, { confirmName: B }, { actor }), { code: "job_blocked" });
      const withAnchor = await preview("transfer", { toKey: B, includeAnchors: true }, { ids: [anchor] });
      assert.deepEqual(withAnchor.summary.conflicts, { anchor_not_allowed: 1 });
    } finally {
      await directQuery(`UPDATE ${SCHEMA}.api_keys SET fragment_limit = 5000 WHERE id = $1`, [B]);
    }
  });
});

describe("workspace가 다른 링크 끊기", () => {
  it("자동 링크만 고르고, 되돌리면 다시 이어진다", async () => {
    const [p, q, r] = [await insert({ workspace: "w1" }), await insert({ workspace: "w2" }), await insert({ workspace: "w2" })];
    const auto = await link(p, q);
    await link(p, r, "link_tool");
    await link(q, r);
    const was  = await everything();
    const job  = await preview("unlink", {}, { filter: { key_id: A } });
    assert.equal(job.summary.planned, 1);
    await apply(job);
    const { rows } = await directQuery(`SELECT id::text AS id FROM ${SCHEMA}.fragment_links WHERE deleted_at IS NOT NULL`);
    assert.deepEqual(rows.map((l) => l.id), [auto]);
    await undo(job);
    assert.deepEqual(await everything(), was);
  });
});
