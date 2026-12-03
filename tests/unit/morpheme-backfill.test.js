/**
 * P2a: MorphemeBackfill 배치 처리 검증.
 *
 * 작성자: 최진호
 * 작성일: 2026-07-16
 */
import { test } from "node:test";
import assert   from "node:assert/strict";
import { processMorphemeBackfill } from "../../lib/memory/consolidate/MorphemeBackfill.js";

function makeMockPool(rows) {
  const updated = [];
  const pool = {
    updated,
    async query(sql, params) {
      if (/SELECT id, content/i.test(sql)) {
        return { rows, rowCount: rows.length };
      }
      if (/UPDATE .*morpheme_indexed = true/i.test(sql)) {
        updated.push(params[0]);
        return { rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
  };
  return pool;
}

const morphemeIndex = {
  tokenizeCalls: [],
  registerCalls: [],
  async tokenize(text) { this.tokenizeCalls.push(text); return text.split(/\s+/); },
  async getOrRegisterEmbeddings(m) { this.registerCalls.push(m); return []; }
};

test("morpheme_indexed=false 파편을 tokenize→register→UPDATE 처리한다", async () => {
  const pool = makeMockPool([
    { id: "frag-1", content: "nginx 재시작" },
    { id: "frag-2", content: "포트 변경" }
  ]);
  const count = await processMorphemeBackfill({ pool, morphemeIndex, batchSize: 500 });
  assert.equal(count, 2);
  assert.deepEqual(pool.updated.sort(), ["frag-1", "frag-2"]);
  assert.equal(morphemeIndex.tokenizeCalls.length, 2);
});

test("대상 파편이 없으면 0을 반환하고 부작용이 없다", async () => {
  const pool = makeMockPool([]);
  const count = await processMorphemeBackfill({ pool, morphemeIndex, batchSize: 500 });
  assert.equal(count, 0);
  assert.equal(pool.updated.length, 0);
});

test("풀이 닫히는 중이면 남은 파편을 처리하지 않고 멈춘다", async () => {
  const pool = makeMockPool([
    { id: "frag-1", content: "nginx 재시작" },
    { id: "frag-2", content: "포트 변경" },
    { id: "frag-3", content: "배포 절차" }
  ]);
  let tokenized = 0;
  const closing = {
    async tokenize(text) { tokenized++; pool.ending = true; return text.split(/\s+/); },
    async getOrRegisterEmbeddings() { throw new Error("Cannot use a pool after calling end on the pool"); }
  };
  const count = await processMorphemeBackfill({ pool, morphemeIndex: closing, batchSize: 500 });
  assert.equal(count, 0);
  assert.equal(tokenized, 1, "첫 파편에서 풀 종료를 본 뒤 나머지는 건드리지 않는다");
  assert.equal(pool.updated.length, 0);
});

test("등록하지 못한 형태소가 남은 파편은 완료로 적지 않고, 프로바이더 장애 대기 중이면 멈춘다", async () => {
  const pool    = makeMockPool(["frag-1", "frag-2", "frag-3", "frag-4"].map(id => ({ id, content: id })));
  const results = { "frag-1": { pending: [], paused: false }, "frag-2": { pending: ["x"], paused: false }, "frag-3": { pending: ["x"], paused: true } };
  const seen    = [];
  const idx     = {
    async tokenize(text) { seen.push(text); return [text]; },
    async getOrRegisterEmbeddings([m]) { return results[m]; }
  };
  assert.equal(await processMorphemeBackfill({ pool, morphemeIndex: idx, batchSize: 500 }), 1);
  assert.deepEqual(pool.updated, ["frag-1"]);
  assert.deepEqual(seen, ["frag-1", "frag-2", "frag-3"]);
});
