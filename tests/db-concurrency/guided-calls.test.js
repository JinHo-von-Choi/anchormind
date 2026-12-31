/**
 * 거부 안내대로 고친 호출의 실서버 시험(일회용 DB)
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 잘못 보낸 호출을 tools/call로 보내고, 응답의 예시에서 빈자리만 채워 다시 보낸다. 다시 거부되거나 하려던 일과 다른 일이
 * 일어나면 안내가 틀린 것이다. id로 본문 열기, 되풀이한 거부의 알림, 나누면서 이름을 잃은 기억의 복구도 같은 DB에서 본다.
 */
import { describe, it, before, after } from "node:test";
import assert                          from "node:assert/strict";

process.env.EMBEDDING_BASE_URL = "http://127.0.0.1:9";
process.env.EMBEDDING_ENABLED  = "false";

const { SCHEMA, prepareLaneDatabase, dropLaneDatabase, directQuery } = await import("./_harness.js");

await prepareLaneDatabase();

const { getPrimaryPool, shutdownPool }        = await import("../../lib/tools/db.js");
const { handleToolsCall }                     = await import("../../lib/jsonrpc.js");
const { recurringMistakeHints }               = await import("../../lib/tools/recurring-mistakes.js");
const { listLossySplits, restoreSplitParent } = await import("../../lib/memory/consolidate/SplitRepair.js");
const { FragmentGC }                          = await import("../../lib/memory/consolidate/FragmentGC.js");

const TAG   = `gc${Date.now().toString(36)}`;
const KEY   = `${TAG}-key`;
const OTHER = `${TAG}-other`;
const WS    = `${TAG}-ws`;

let calls = 0;

async function call(name, args, keyId = KEY) {
  const session = {
    authenticated: true, keyId, groupKeyIds: [keyId], permissions: ["read", "write"], defaultWorkspace: null, mode: null,
    sessionId: `${TAG}-${calls++}`, isMaster: false
  };
  const { content, isError } = await handleToolsCall({ name, arguments: args }, session);
  return { ...JSON.parse(content[0].text), isError };
}

const stored = async id => (await directQuery(`SELECT * FROM ${SCHEMA}.fragments WHERE id = $1`, [id])).rows[0];

before(async () => {
  for (const key of [KEY, OTHER]) {
    await directQuery(
      `INSERT INTO ${SCHEMA}.api_keys (id, name, key_hash, key_prefix, permissions, status, daily_limit)
       VALUES ($1, $1, md5($1), 'lane', ARRAY['read','write']::text[], 'active', 1000)`, [key]);
  }
});

after(async () => {
  try {
    await shutdownPool();
  } finally {
    await dropLaneDatabase();
  }
});

describe("거부 → 예시의 빈자리 채우기 → 다시 부르기", () => {
  it("긴 본문으로 거부된 저장은 본문만 줄여 보내면 나머지 값 그대로 저장된다", async () => {
    const sent     = { content: `${TAG} `.repeat(60), topic: TAG, type: "decision", importance: 0.6, workspace: WS };
    const rejected = await call("remember", sent);
    assert.equal(rejected.isError, true);
    const { tool, arguments: args } = rejected.example;
    assert.match(args.content, /^<<.*>>$/);
    assert.equal((await call(tool, args)).problems[0].rule, "placeholder_value", "빈자리를 그대로 보내면 저장하지 않는다");

    const saved = await call(tool, { ...args, content: `${TAG} 배포는 두 단계로 나눠 한다`, topic: TAG });
    assert.equal(saved.success, true, saved.error);
    const row = await stored(saved.id);
    assert.deepEqual([row.type, row.workspace, Math.round(row.importance * 10) / 10], ["decision", WS, 0.6]);
  });

  it("검색과 id를 함께 보낸 recall은 예시대로 부르면 그 기억의 본문을 연다", async () => {
    const saved = await call("remember", { content: `${TAG} 캐시 만료는 15분으로 정했다`, topic: TAG, type: "fact", workspace: WS });
    const { example } = await call("recall", { ids: [saved.id], text: "캐시", workspace: WS });
    const opened      = await call(example.tool, example.arguments);
    assert.deepEqual(opened.fragments.map(f => [f.id, f.content]), [[saved.id, `${TAG} 캐시 만료는 15분으로 정했다`]]);
  });

  it("다른 키의 기억은 id를 알아도 열리지 않고 못 연 id로만 돌아온다", async () => {
    const saved  = await call("remember", { content: `${TAG} 다른 키가 저장한 사실`, topic: TAG, type: "fact", workspace: WS }, OTHER);
    const opened = await call("recall", { ids: [saved.id], workspace: WS });
    assert.deepEqual([opened.fragments, opened.missing_ids], [[], [saved.id]]);
    assert.doesNotMatch(JSON.stringify(opened), /다른 키가 저장한/);
  });

  it("일괄 저장에서 거부된 항목만 고쳐 보내면 저장된 항목이 두 번 저장되지 않는다", async () => {
    const item   = (content, type = "fact") => ({ content: `${TAG} ${content}`, topic: `${TAG}-batch`, type });
    const first  = await call("batch_remember", { workspace: WS, fragments: [item("첫째 사실은 포트 8080이다"), item("둘째 ".repeat(200)), item("셋째 사실은 포트 9090이다")] });
    const resend = first._meta.hints.find(hint => hint.signal === "items_rejected").example;
    assert.equal(resend.arguments.fragments.length, 1);
    const fixed  = { ...resend.arguments.fragments[0], content: `${TAG} 둘째 사실은 포트 7070이다`, topic: `${TAG}-batch` };
    await call(resend.tool, { ...resend.arguments, fragments: [fixed] });
    const { rows } = await directQuery(`SELECT content FROM ${SCHEMA}.fragments WHERE topic = $1 ORDER BY created_at`, [`${TAG}-batch`]);
    assert.equal(rows.length, 3);
  });
});

describe("되풀이한 거부 알림", () => {
  const seed = (rule, days) => Promise.all(days.map(([ago, count]) => directQuery(
    `INSERT INTO ${SCHEMA}.usage_daily_counts (day, key_id, item, count) VALUES (CURRENT_DATE - $1::int, $2, $3, $4)`, [ago, KEY, `reject:${rule}`, count])));

  it("여러 날 되풀이한 규칙만 알리고, 하루에 몰린 거부와 관리자 키에는 알리지 않는다", async () => {
    await seed("unknown_field", [[1, 40]]);
    assert.deepEqual(await recurringMistakeHints(getPrimaryPool(), KEY), []);
    await seed("workspace_missing", [[1, 2], [3, 2], [5, 2]]);
    const [hint] = await recurringMistakeHints(getPrimaryPool(), KEY);
    assert.deepEqual(hint.basis, { rule: "workspace_missing", count: 6, days: 3 });
    assert.deepEqual(await recurringMistakeHints(getPrimaryPool(), null), []);
  });
});

describe("나누면서 이름을 잃은 기억의 복구", () => {
  async function split(name, childTexts) {
    const parent = `${TAG}-${name}`;
    const insert = (id, content, closed) => directQuery(
      `INSERT INTO ${SCHEMA}.fragments (id, content, topic, keywords, type, importance, content_hash, agent_id, key_id, workspace, valid_from, valid_to)
       VALUES ($1, $2, $3, ARRAY['split']::text[], 'fact', 0.7, md5($1), 'default', $4, $5, NOW(), ${closed ? "NOW()" : "NULL"})`, [id, content, TAG, KEY, WS]);
    await insert(parent, `${TAG} 설정은 lib/config/ports.js에서 읽고 재시작하면 반영된다`, true);
    const children = childTexts.map((_, i) => `${parent}-${i}`);
    for (const [i, id] of children.entries()) {
      await insert(id, childTexts[i], false);
      await directQuery(`INSERT INTO ${SCHEMA}.fragment_lineage (parent_id, child_id, relation) VALUES ($1, $2, 'split')`, [parent, id]);
    }
    return { parent, children };
  }

  it("파일 이름을 잃은 것만 고르고, 원본을 열면서 나눈 기억을 닫는다", async () => {
    const lossy = await split("lossy", ["설정은 파일에서 읽는다", "재시작하면 반영된다"]);
    const kept  = await split("kept", ["설정은 lib/config/ports.js에서 읽는다", "재시작하면 반영된다."]);
    const found = await listLossySplits();
    assert.deepEqual(found.map(item => item.id), [lossy.parent]);
    assert.equal(await restoreSplitParent(found[0]), true);
    assert.equal((await stored(lossy.parent)).valid_to, null);
    for (const id of lossy.children) assert.notEqual((await stored(id)).valid_to, null);
    for (const id of kept.children) assert.equal((await stored(id)).valid_to, null);
  });

  it("오래 닫혀 있던 원본도 나눈 기억만큼 보관되어 다음 정리에서 중요도가 떨어지거나 지워지지 않는다", async () => {
    const { parent, children } = await split("aged", ["설정은 어느 파일에서 읽는다", "재시작한 뒤에 반영된다"]);
    const lasting = await split("lasting", ["설정은 한 파일에서 읽는다", "재시작을 마치면 반영된다"]);
    await directQuery(`UPDATE ${SCHEMA}.fragments SET created_at = NOW() - INTERVAL '200 days', accessed_at = NOW() - INTERVAL '200 days'
                        WHERE id = ANY($1::text[])`, [[parent, lasting.parent]]);
    await directQuery(`UPDATE ${SCHEMA}.fragments SET accessed_at = NOW() - INTERVAL '1 day', access_count = 5, importance = 0.42 WHERE id = ANY($1::text[])`, [children]);
    await directQuery(`UPDATE ${SCHEMA}.fragments SET ttl_tier = 'permanent' WHERE id = $1`, [lasting.children[1]]);

    const targets = (await listLossySplits()).filter(item => [parent, lasting.parent].includes(item.id));
    for (const target of targets) assert.equal(await restoreSplitParent(target), true);
    const restored = await stored(parent);
    const gc       = new FragmentGC();
    await gc.decayImportance();
    await gc.transitionTTL();

    const aged = await stored(parent);
    assert.ok(Math.abs(aged.importance - restored.importance) < 0.01, `${restored.importance} → ${aged.importance}`);
    assert.deepEqual([aged.ttl_tier, aged.access_count], ["warm", 5]);
    assert.equal((await stored(lasting.parent)).ttl_tier, "permanent");
  });

  it("고른 뒤에 나눈 기억이 닫혔으면 원본을 열지 않는다", async () => {
    const { parent, children } = await split("raced", ["설정은 어딘가에서 읽는다", "재시작하면 적용된다"]);
    const target = (await listLossySplits()).find(item => item.id === parent);
    await directQuery(`UPDATE ${SCHEMA}.fragments SET valid_to = NOW() WHERE id = $1`, [children[0]]);
    assert.equal(await restoreSplitParent(target), false);
    assert.notEqual((await stored(parent)).valid_to, null);
  });
});
