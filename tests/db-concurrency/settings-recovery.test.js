/**
 * 기동하지 못한 설정 변경의 복구 시험(일회용 DB)
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 재시작이 필요한 변경을 적용하던 서버가 준비를 마치기 전에 끝나면, 다음 기동이 그 변경을 이전 값으로
 * 되돌리는지 본다. 그사이 다시 바꾼 항목은 되돌리지 않는다.
 */
import { after, describe, it } from "node:test";
import assert                  from "node:assert/strict";
import pg                      from "pg";

const { prepareLaneDatabase, dropLaneDatabase, directClientConfig } = await import("./_harness.js");
await prepareLaneDatabase();

const { claimForStart, inTransaction, readSettings, saveRevision } = await import("../../lib/settings/store.js");

const db = new pg.Client(directClientConfig());
await db.connect();

const plain = (value) => ({ value, sealed: false });
const save  = (items) => inTransaction(db, () => saveRevision(db, {
  items, actor: "test", isLive: () => false, needsConfirm: () => false
}));
const values = async () => Object.fromEntries((await readSettings(db)).map((r) => [r.name, r.value]));

after(async () => {
  await db.end();
  await dropLaneDatabase();
});

describe("기동하지 못한 변경", () => {
  it("다음 기동이 이전 값으로 되돌리고, 그 뒤에 바꾼 항목은 그대로 둔다", async () => {
    const good = await save([{ name: "LOG_LEVEL", entry: plain("warn") }, { name: "EMBEDDING_CONCURRENCY", entry: plain("2") }]);
    assert.deepEqual((await claimForStart(db, "server-a")).applying, [good.id]);
    await db.query("UPDATE agent_memory.server_setting_revisions SET status = 'ok' WHERE id = $1", [good.id]);

    const bad = await save([{ name: "LOG_LEVEL", entry: plain("debug") }, { name: "EMBEDDING_CONCURRENCY", entry: plain("9") }]);
    assert.deepEqual((await claimForStart(db, "server-a")).applying, [bad.id]);
    const later = await save([{ name: "EMBEDDING_CONCURRENCY", entry: plain("4") }]);

    const next = await claimForStart(db, "server-a");
    assert.deepEqual(next.rolledBack, [bad.id]);
    assert.deepEqual(next.applying, [later.id]);
    assert.deepEqual(await values(), { LOG_LEVEL: "warn", EMBEDDING_CONCURRENCY: "4" });
    const { rows } = await db.query("SELECT status, error FROM agent_memory.server_setting_revisions WHERE id = $1", [bad.id]);
    assert.equal(rows[0].status, "failed");
    assert.ok(rows[0].error);
  });
});
