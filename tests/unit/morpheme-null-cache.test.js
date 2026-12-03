/**
 * MorphemeIndex NULL 캐시 치유·프로바이더 가드 회귀 테스트
 *
 * 작성자: 최진호
 * 작성일: 2026-08-12
 *
 * - embedding NULL 행을 캐시 히트로 오인하지 않고 재계산·조건부 UPDATE로 치유한다.
 * - 동시 호출이 같은 형태소를 중복 임베딩 요청하지 않는다(inFlight).
 * - 프로바이더 계층 장애 시 단건 fallback 증폭 없이 쿨다운으로 전환한다.
 */

import { describe, it, mock } from "node:test";
import assert                 from "node:assert/strict";

let batchCalls  = [];
let singleCalls = [];
let batchImpl   = async (batch) => batch.map(() => [0.1, 0.2, 0.3]);
let singleImpl  = async () => [0.1, 0.2, 0.3];

mock.module("../../lib/memory/embedding/embedding.js", {
  namedExports: {
    EMBEDDING_ENABLED      : true,
    generateBatchEmbeddings: async (batch) => { batchCalls.push(batch); return batchImpl(batch); },
    generateEmbedding      : async (m) => { singleCalls.push(m); return singleImpl(m); },
    vectorToSql            : (v) => `[${v.join(",")}]`,
    prepareTextForEmbedding: (t) => t,
  }
});

/** 쿼리 로그를 남기는 가짜 pool. SELECT는 항상 빈 결과(유효 임베딩 없음)를 반환한다. */
function makePool() {
  const queries = [];
  return {
    queries,
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (/^\s*SELECT/i.test(sql)) return { rows: [] };
      return { rows: [], rowCount: params?.length ?? 0 };
    }
  };
}

const poolRef = { current: makePool() };
mock.module("../../lib/tools/db.js", {
  namedExports: {
    getPrimaryPool: () => poolRef.current,
    queryWithAgentVector: async () => ({ rows: [] }),
    withTransaction: async (_p, fn) => fn(poolRef.current),
    buildSearchPath: () => "agent_memory, public",
  }
});

const { MorphemeIndex } = await import("../../lib/memory/embedding/MorphemeIndex.js");

describe("MorphemeIndex NULL 캐시 치유", () => {

  it("SELECT가 embedding IS NOT NULL 조건으로 NULL 행을 miss 취급한다", async () => {
    poolRef.current = makePool();
    batchCalls = [];
    const index = new MorphemeIndex();

    const vectors = await index.getOrRegisterEmbeddings(["널형태소"]);

    const select = poolRef.current.queries.find(q => /^\s*SELECT/i.test(q.sql));
    assert.ok(/embedding IS NOT NULL/.test(select.sql), "SELECT에 NULL 제외 조건이 없다");
    assert.equal(batchCalls.length, 1, "miss 형태소가 재계산되지 않았다");
    assert.equal(vectors.length, 1);
  });

  it("vectors=false는 저장된 벡터를 읽지 않고, 없는 형태소는 그대로 등록한다", async () => {
    poolRef.current = makePool();
    batchCalls = [];

    const vectors = await new MorphemeIndex().getOrRegisterEmbeddings(["존재확인"], { vectors: false });

    const select = poolRef.current.queries.find(q => /^\s*SELECT/i.test(q.sql));
    assert.doesNotMatch(select.sql, /embedding::text/, "쓰지 않을 벡터를 읽는다");
    assert.match(select.sql, /embedding IS NOT NULL/, "NULL 행을 등록된 것으로 본다");
    assert.deepEqual(batchCalls, [["존재확인"]]);
    assert.ok(poolRef.current.queries.some(q => /INSERT INTO/i.test(q.sql)), "등록하지 않았다");
    assert.deepEqual(vectors, { pending: [], paused: false });
  });

  it("같은 형태소가 두 번 들어와도 한 번만 등록한다", async () => {
    poolRef.current = makePool();
    await new MorphemeIndex().getOrRegisterEmbeddings(["중복", "중복"], { vectors: false });
    const insert = poolRef.current.queries.find(q => /INSERT INTO/i.test(q.sql));
    assert.equal(insert.params.filter(p => p === "중복").length, 1);
  });

  it("일시적인 저장 실패는 남은 형태소로 돌려주고, 다시 해도 실패하는 값은 돌려주지 않는다", async () => {
    for (const [code, expected] of [["57014", ["저장실패"]], ["22021", []]]) {
      const pool = makePool();
      const base = pool.query;
      pool.query = async (sql, params) => {
        if (/INSERT INTO/i.test(sql)) throw Object.assign(new Error("insert"), { code });
        return base(sql, params);
      };
      poolRef.current = pool;
      const result = await new MorphemeIndex().getOrRegisterEmbeddings(["저장실패"], { vectors: false });
      assert.deepEqual(result.pending, expected, code);
    }
  });

  it("저장할 수 없는 값이 섞이면 그 값만 빼고 나머지를 저장한다", async () => {
    const pool  = makePool();
    const base  = pool.query;
    const saved = [];
    pool.query = async (sql, params) => {
      if (/INSERT INTO/i.test(sql)) {
        if (params.includes("나쁜값")) throw Object.assign(new Error("invalid byte"), { code: "22021" });
        saved.push(params[0]);
      }
      return base(sql, params);
    };
    poolRef.current = pool;
    singleCalls = [];
    const result = await new MorphemeIndex().getOrRegisterEmbeddings(["좋은값", "나쁜값"], { vectors: false });
    assert.deepEqual(singleCalls, [], "이미 받은 벡터를 다시 계산한다");
    assert.deepEqual(saved, ["좋은값"]);
    assert.deepEqual(result.pending, []);
  });

  it("단건 저장에서 프로바이더가 거절한 값은 다시 하지 않고, 코드 없는 DB 연결 오류는 다시 한다", async () => {
    const batchBefore = batchImpl;
    const singleBefore = singleImpl;
    batchImpl = async () => { throw new Error("bad batch"); };
    try {
      poolRef.current = makePool();
      singleImpl = async () => { throw Object.assign(new Error("input rejected"), { code: "invalid_value" }); };
      const rejected = await new MorphemeIndex().getOrRegisterEmbeddings(["거절값"], { vectors: false });
      assert.deepEqual(rejected.pending, []);

      singleImpl = singleBefore;
      const pool = makePool();
      const base = pool.query;
      pool.query = async (sql, params) => {
        if (/INSERT INTO/i.test(sql)) throw new Error("Connection terminated unexpectedly");
        return base(sql, params);
      };
      poolRef.current = pool;
      const lost = await new MorphemeIndex().getOrRegisterEmbeddings(["끊김값"], { vectors: false });
      assert.deepEqual(lost.pending, ["끊김값"]);
    } finally {
      batchImpl  = batchBefore;
      singleImpl = singleBefore;
    }
  });

  it("INSERT가 NULL 행 한정 조건부 UPDATE로 치유한다", async () => {
    poolRef.current = makePool();
    const index = new MorphemeIndex();

    await index.getOrRegisterEmbeddings(["치유대상"]);

    const insert = poolRef.current.queries.find(q => /INSERT INTO/i.test(q.sql));
    assert.ok(insert, "INSERT가 실행되지 않았다");
    assert.ok(/DO UPDATE SET embedding = EXCLUDED\.embedding/i.test(insert.sql),
      "조건부 UPDATE 절이 없다 (DO NOTHING이면 NULL이 영구 잔존한다)");
    assert.ok(/WHERE morpheme_dict\.embedding IS NULL/i.test(insert.sql),
      "유효 임베딩 보존 조건(WHERE ... IS NULL)이 없다");
  });

  it("동시 호출이 같은 형태소를 중복 임베딩 요청하지 않는다 (inFlight)", async () => {
    poolRef.current = makePool();
    batchCalls = [];
    batchImpl  = async (batch) => {
      await new Promise(r => setTimeout(r, 50));
      return batch.map(() => [0.1, 0.2, 0.3]);
    };
    const index = new MorphemeIndex();

    await Promise.all([
      index.getOrRegisterEmbeddings(["동시형태소"]),
      index.getOrRegisterEmbeddings(["동시형태소"]),
    ]);

    const requested = batchCalls.flat().filter(m => m === "동시형태소");
    assert.equal(requested.length, 1, `중복 임베딩 요청 발생: ${requested.length}회`);
    batchImpl = async (batch) => batch.map(() => [0.1, 0.2, 0.3]);
  });

  it("프로바이더 장애 시 단건 fallback 없이 쿨다운으로 전환하고 후속 시도를 생략한다", async () => {
    poolRef.current = makePool();
    batchCalls  = [];
    singleCalls = [];
    batchImpl   = async () => { throw new Error("429 Too Many Requests: rate limit exceeded"); };
    const index = new MorphemeIndex();

    await index.getOrRegisterEmbeddings(["장애형태소"]);

    assert.equal(singleCalls.length, 0, "프로바이더 장애가 단건 fallback으로 증폭됐다");
    assert.equal(batchCalls.length, 1);

    /** 쿨다운 활성 상태: 새 형태소도 배치 호출 자체가 생략돼야 한다 */
    await index.getOrRegisterEmbeddings(["쿨다운중형태소"]);
    assert.equal(batchCalls.length, 1, "쿨다운 중 신규 임베딩 시도가 발생했다");
    assert.deepEqual(await index.getOrRegisterEmbeddings(["쿨다운중형태소"], { vectors: false }),
      { pending: ["쿨다운중형태소"], paused: true });
  });
});
