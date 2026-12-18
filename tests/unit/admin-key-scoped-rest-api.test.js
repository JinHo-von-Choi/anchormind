/**
 * Admin key-scoped REST API 테스트
 *
 * 작성자: 최진호
 * 작성일: 2026-07-15
 *
 * 신설 엔드포인트 검증 (DB·MemoryManager는 mock):
 *   GET  /keys/:id/stats
 *   GET  /memory/fragments (확장 필터·detail)
 *   GET  /memory/fragments/:id (key_ids 스코프)
 *   PATCH/DELETE/POST /memory/fragments[/:id]
 *   GET  /memory/fragments/:id/history
 *   POST /search
 *   GET  /search-events
 *   GET  /export?key_ids
 *   PUT  /keys/:id/fragment-limit (limit_below_usage 불변조건)
 */

import { describe, it, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";

/* ── DB mock ── */
let queryCalls   = [];
let queryResults = [];

const mockPool = {
  query(sql, params) {
    queryCalls.push({ sql, params });
    const result = queryResults[queryCalls.length - 1] ?? { rows: [] };
    return Promise.resolve(result);
  }
};

/** 보존 판정(RetentionGuard)은 범위별 manual 정책 행이 없는 것으로 읽는다 */
mock.module("../../lib/tools/db.js", {
  namedExports: { getPrimaryPool: () => mockPool, queryWithAgentVector: async () => ({ rows: [] }) }
});

/* ── MemoryManager mock ── */
let mgrCalls = [];
let mgrError = null;
let amendResult  = null;
let forgetResult = null;
const mgrStub = {
  remember:        (p) => { mgrCalls.push(["remember", p]);        return mgrError ? Promise.reject(mgrError) : Promise.resolve({ success: true, id: "new-frag" }); },
  amend:           (p) => { mgrCalls.push(["amend", p]);           return mgrError ? Promise.reject(mgrError) : Promise.resolve(amendResult ?? { updated: true, fragment: { id: p.id } }); },
  forget:          (p) => { mgrCalls.push(["forget", p]);          return Promise.resolve(forgetResult ?? (p.dryRun ? { dryRun: true, simulated: { would_delete: true } } : { deleted: 1, protected: 0 })); },
  recall:          (p) => { mgrCalls.push(["recall", p]);          return Promise.resolve({ fragments: [{ id: "f1" }], searchPath: ["L1:1"], count: 1, totalCount: 1 }); },
  fragmentHistory: (p) => { mgrCalls.push(["fragmentHistory", p]); return Promise.resolve({ current: { id: p.id }, versions: [] }); }
};

mock.module("../../lib/memory/MemoryManager.js", {
  namedExports: { MemoryManager: { getInstance: () => mgrStub } }
});

/* ApiKeyStore·admin-keys의 getFragmentCount/updateFragmentLimit는 실제 구현을 쓰되
 * getPrimaryPool(mock) 경유로 DB 응답을 queryResults로 주입한다. */

const { ownerHandler } = await import("./_admin-owner.js");
const adminMemory      = await import("../../lib/admin/admin-memory.js");
const handleMemory       = ownerHandler(adminMemory.handleMemory);
const handleSearch       = ownerHandler(adminMemory.handleSearch);
const handleSearchEvents = ownerHandler(adminMemory.handleSearchEvents);
const handleExport     = ownerHandler((await import("../../lib/admin/admin-export.js")).handleExport);
const handleKeys       = ownerHandler((await import("../../lib/admin/admin-keys.js")).handleKeys);

const ADMIN_BASE = "/v1/internal/model/nothing";

function fakeRes() {
  const headers = {};
  const chunks  = [];
  return {
    statusCode: 0,
    headers,
    chunks,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    write(c)        { chunks.push(c); },
    end(body)       { if (body) chunks.push(body); this._done = true; },
    get body()      { return chunks.join(""); }
  };
}

function makeUrl(pathAndQuery) {
  return new URL(`http://localhost${pathAndQuery}`);
}

/** req with JSON body for POST/PATCH — readJsonBody는 data/end 이벤트로 읽는다 */
function jsonReq(method, body) {
  const payload = JSON.stringify(body);
  const req     = Readable.from([Buffer.from(payload)]);
  req.method    = method;
  req.headers   = { "content-type": "application/json" };
  return req;
}

beforeEach(() => {
  queryCalls   = [];
  queryResults = [];
  mgrCalls     = [];
  mgrError     = null;
  amendResult  = null;
  forgetResult = null;
});

/* ── GET /keys/:id/stats ── */
describe("GET /keys/:id/stats", () => {
  it("단일 집계 SQL로 통계 객체를 반환한다", async () => {
    queryResults = [{ rows: [{
      total: 10, type_fact: 4, type_decision: 1, type_error: 2, type_preference: 0,
      type_procedure: 1, type_relation: 0, type_episode: 2,
      ttl_short: 1, ttl_hot: 0, ttl_warm: 7, ttl_cold: 2, ttl_permanent: 0,
      anchors: 3, expiring_soon: 1, growth_7d: 2, growth_28d: 5, stale_30d: 4
    }] }];
    const res = fakeRes();
    const handled = await handleKeys({ method: "GET" }, res, makeUrl(`${ADMIN_BASE}/keys/key-1/stats`));
    assert.equal(handled, true);
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.total, 10);
    assert.equal(body.byType.fact, 4);
    assert.equal(body.byTtlTier.warm, 7);
    assert.equal(body.anchors, 3);
    assert.equal(body.expiringSoon, 1);
    assert.equal(body.growth7d, 2);
    assert.equal(body.staleRatio30d, 0.4);
    /** 파편 통계는 집계 한 번, 그 뒤에 사용량 조회 한 번 */
    assert.equal(queryCalls.length, 2);
    assert.match(queryCalls[0].sql, /FILTER \(WHERE valid_to IS NULL\)/);
    assert.match(queryCalls[1].sql, /FROM agent_memory\.api_key_usage/);
    assert.equal(body.usage.toolCalls30d, 0);
  });
});

/* ── GET /memory/fragments 확장 필터 ── */
describe("GET /memory/fragments 확장", () => {
  it("assertion_status·ttl_tier·is_anchor·min_access_count 필터가 바인딩된다", async () => {
    queryResults = [{ rows: [{ total: 0 }] }, { rows: [] }];
    const res = fakeRes();
    await handleMemory({ method: "GET" }, res, makeUrl(
      `${ADMIN_BASE}/memory/fragments?assertion_status=verified&ttl_tier=warm&is_anchor=true&min_access_count=5`
    ));
    const itemsCall = queryCalls.find(c => c.sql.includes("LEFT(content"));
    assert.match(itemsCall.sql, /assertion_status = /);
    assert.match(itemsCall.sql, /ttl_tier = /);
    assert.match(itemsCall.sql, /is_anchor = /);
    assert.match(itemsCall.sql, /access_count >= /);
    assert.ok(itemsCall.params.includes("verified"));
    assert.ok(itemsCall.params.includes("warm"));
    assert.ok(itemsCall.params.includes(true));
    assert.ok(itemsCall.params.includes(5));
  });

  it("key_ids는 key_id = ANY로 바인딩된다", async () => {
    queryResults = [{ rows: [{ total: 0 }] }, { rows: [] }];
    const res = fakeRes();
    await handleMemory({ method: "GET" }, res, makeUrl(
      `${ADMIN_BASE}/memory/fragments?key_ids=a,b,c`
    ));
    const itemsCall = queryCalls.find(c => c.sql.includes("LEFT(content"));
    assert.match(itemsCall.sql, /key_id = ANY/);
    assert.ok(itemsCall.params.some(p => Array.isArray(p) && p.length === 3));
  });

  it("detail=true면 확장 컬럼을 SELECT에 포함한다", async () => {
    queryResults = [{ rows: [{ total: 0 }] }, { rows: [] }];
    const res = fakeRes();
    await handleMemory({ method: "GET" }, res, makeUrl(`${ADMIN_BASE}/memory/fragments?detail=true`));
    const itemsCall = queryCalls.find(c => c.sql.includes("LEFT(content"));
    assert.match(itemsCall.sql, /assertion_status/);
    assert.match(itemsCall.sql, /workspace/);
  });
});

describe("GET /memory/graph", () => {
  it("선택된 노드 양쪽에 속한 내부 링크만 조회한다", async () => {
    queryResults = [
      { rows: [
        { id: "f1", content: "alpha", topic: "t", type: "fact", importance: "0.8" },
        { id: "f2", content: "beta", topic: "t", type: "decision", importance: "0.7" }
      ] },
      { rows: [{ from_id: "f1", to_id: "f2", relation_type: "related", weight: 1 }] }
    ];
    const res = fakeRes();
    await handleMemory({ method: "GET" }, res, makeUrl(`${ADMIN_BASE}/memory/graph?limit=10000`));

    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).nodes.length, 2);
    assert.equal(JSON.parse(res.body).edges_truncated, false);
    /** 노드 상한은 1000이며 적용한 값을 응답에 싣는다 */
    assert.equal(JSON.parse(res.body).limit, 1000);
    assert.equal(queryCalls.find(call => call.sql.includes("embedding IS NOT NULL")).params.at(-1), 1000);
    const edgeCall = queryCalls.find(call => call.sql.includes("fragment_links"));
    assert.match(edgeCall.sql, /from_id = ANY\(\$1\) AND to_id = ANY\(\$1\)/);
    assert.match(edgeCall.sql, /ORDER BY weight DESC NULLS LAST/);
    assert.match(edgeCall.sql, /LIMIT \$2/);
    assert.deepEqual(edgeCall.params[0], ["f1", "f2"]);
    assert.equal(edgeCall.params[1], 60001);
  });
});

describe("GET /memory/anomalies", () => {
  it("파편 개수는 한 문장으로 세고 미해결 모순과 7일 실패 검색 수를 돌려준다", async () => {
    queryResults = [
      { rows: [{ total: 9, live: 8, verified: 3, embedding_backlog: 1, quality_pending: 4, stale: 2 }] },
      { rows: [{ count: 5 }] },
      { rows: [{ id: 1, result_count: 0 }] },
      { rows: [{ count: 6 }] }
    ];
    const res = fakeRes();
    await handleMemory({ method: "GET" }, res, makeUrl(`${ADMIN_BASE}/memory/anomalies`));

    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.qualityUnverified, 4);
    assert.equal(body.staleFragments, 2);
    assert.equal(body.failedSearchCount, 5);
    assert.equal(body.openConflicts, 6);
    assert.equal(body.failedSearches.length, 1);
    assert.ok(!("possibleSupersessions" in body));
    assert.equal(queryCalls.filter(c => /FROM agent_memory\.fragments\s+WHERE/.test(c.sql)).length, 1, "파편 테이블 집계는 한 번");
    assert.match(queryCalls[0].sql, /COUNT\(\*\) FILTER/);
    assert.match(queryCalls[3].sql, /resolution\.id IS NULL/);
  });
});

describe("GET /memory/conflicts", () => {
  it("status=open이면 해소 기록이 없고 두 파편이 유효한 모순만 조회한다", async () => {
    queryResults = [{ rows: [] }];
    await handleMemory({ method: "GET" }, fakeRes(), makeUrl(`${ADMIN_BASE}/memory/conflicts?status=open`));
    assert.match(queryCalls[0].sql, /resolution\.id IS NULL/);
    assert.match(queryCalls[0].sql, /left_fragment\.valid_to IS NULL AND right_fragment\.valid_to IS NULL/);
  });

  it("status가 없으면 해소한 모순도 조회한다", async () => {
    queryResults = [{ rows: [] }];
    await handleMemory({ method: "GET" }, fakeRes(), makeUrl(`${ADMIN_BASE}/memory/conflicts`));
    assert.doesNotMatch(queryCalls[0].sql, /resolution\.id IS NULL/);
  });
});

describe("GET /memory/graph 본문 길이", () => {
  it("노드 본문은 DB에서 잘라 읽는다", async () => {
    queryResults = [{ rows: [] }];
    await handleMemory({ method: "GET" }, fakeRes(), makeUrl(`${ADMIN_BASE}/memory/graph?limit=50`));
    assert.match(queryCalls[0].sql, /LEFT\(content, 300\) AS content/);
  });
});

/* ── GET /memory/fragments/:id key_ids 스코프 ── */
describe("GET /memory/fragments/:id key_ids 스코프", () => {
  it("key_ids가 오면 keyScopeClause 조건이 붙는다", async () => {
    queryResults = [{ rows: [{ id: "frag-1", key_id: "a" }] }, { rows: [] }];
    const res = fakeRes();
    await handleMemory({ method: "GET" }, res, makeUrl(`${ADMIN_BASE}/memory/fragments/frag-1?key_ids=a,b`));
    assert.equal(res.statusCode, 200);
    const fragCall = queryCalls[0];
    assert.match(fragCall.sql, /IS NOT DISTINCT FROM|= ANY/);
    assert.match(fragCall.sql, /affect, workspace/);
  });

  it("스코프 밖이면 404", async () => {
    queryResults = [{ rows: [] }];
    const res = fakeRes();
    await handleMemory({ method: "GET" }, res, makeUrl(`${ADMIN_BASE}/memory/fragments/frag-1?key_ids=z`));
    assert.equal(res.statusCode, 404);
  });
});

/* ── POST /memory/fragments (create) ── */
describe("POST /memory/fragments", () => {
  it("remember 처리기를 key_id 스코프로 호출하고 201", async () => {
    const res = fakeRes();
    await handleMemory(
      jsonReq("POST", { key_id: "key-9", content: "c", topic: "t", type: "fact" }),
      res, makeUrl(`${ADMIN_BASE}/memory/fragments`)
    );
    assert.equal(res.statusCode, 201);
    const [name, params] = mgrCalls[0];
    assert.equal(name, "remember");
    assert.equal(params._keyId, "key-9");
    assert.equal(params.content, "c");
  });

  it("검증 오류(-32602)는 400과 검증 문구로 응답한다", async () => {
    mgrError = Object.assign(new Error("keywords[0] must be a string"), { code: -32602 });
    const res = fakeRes();
    await handleMemory(
      jsonReq("POST", { key_id: "key-9", content: "c", topic: "t", type: "fact", keywords: [{}] }),
      res, makeUrl(`${ADMIN_BASE}/memory/fragments`)
    );
    assert.equal(res.statusCode, 400);
    assert.deepEqual(JSON.parse(res.body), { error: "keywords[0] must be a string" });
  });

  it("필수 필드 누락 시 400", async () => {
    const res = fakeRes();
    await handleMemory(
      jsonReq("POST", { key_id: "key-9", content: "c" }),
      res, makeUrl(`${ADMIN_BASE}/memory/fragments`)
    );
    assert.equal(res.statusCode, 400);
    assert.equal(mgrCalls.length, 0);
  });
});

/* ── PATCH /memory/fragments/:id ── */
async function patchWith(body) {
  const res = fakeRes();
  await handleMemory(jsonReq("PATCH", body), res, makeUrl(`${ADMIN_BASE}/memory/fragments/frag-1`));
  return res;
}

describe("PATCH /memory/fragments/:id", () => {
  /** 대상 파편 조회가 먼저 나간다 */
  beforeEach(() => { queryResults = [{ rows: [{ id: "frag-1", agent_id: "default", key_id: null, revision: "r1" }] }]; });

  it("amend를 필드 매핑·스코프와 함께 호출한다", async () => {
    const res = fakeRes();
    await handleMemory(
      jsonReq("PATCH", { content: "x", is_anchor: true, assertion_status: "verified" }),
      res, makeUrl(`${ADMIN_BASE}/memory/fragments/frag-1?key_ids=a,b`)
    );
    assert.equal(res.statusCode, 200);
    const [name, params] = mgrCalls[0];
    assert.equal(name, "amend");
    assert.equal(params.id, "frag-1");
    assert.equal(params.isAnchor, true);
    assert.equal(params.assertionStatus, "verified");
    assert.equal(params.agentId, "default");
    const { sql, params: bound } = queryCalls[0];
    assert.deepEqual(bound[Number(sql.match(/AND key_id = ANY\(\$(\d+)/)?.[1]) - 1], ["a", "b"], "대상 조회가 key_ids로 좁혀진다");

    /** 고른 키 밖의 파편이면 amend를 부르지 않는다 */
    mgrCalls.length = 0;
    queryResults    = [{ rows: [] }];
    const outside   = fakeRes();
    await handleMemory(jsonReq("PATCH", { content: "x" }), outside, makeUrl(`${ADMIN_BASE}/memory/fragments/frag-1?key_ids=a,b`));
    assert.equal(outside.statusCode, 404);
    assert.equal(mgrCalls.length, 0);
  });

  it("검증 오류(-32602)는 400과 검증 문구로 응답한다", async () => {
    mgrError = Object.assign(new Error("content length 5000 exceeds max 4000"), { code: -32602 });
    const res = await patchWith({ content: "x" });
    assert.equal(res.statusCode, 400);
    assert.deepEqual(JSON.parse(res.body), { error: "content length 5000 exceeds max 4000" });
  });

  it("그 밖의 예외는 500과 고정 문구로 응답한다", async () => {
    mgrError = new Error("connect ECONNREFUSED 10.0.0.5:5432");
    const res = await patchWith({ content: "x" });
    assert.equal(res.statusCode, 500);
    assert.deepEqual(JSON.parse(res.body), { error: "Internal error" });
  });

  it("본문이 다른 파편과 겹쳐 병합되면 409와 기존 파편 id로 응답한다", async () => {
    amendResult = { updated: false, merged: true, existingId: "frag-dup" };
    const res = await patchWith({ content: "x" });
    assert.equal(res.statusCode, 409);
    assert.deepEqual(JSON.parse(res.body), { error: "Content duplicates an existing fragment", code: "duplicate_content", existingId: "frag-dup" });
  });

  it("소유 키가 아니면 400과 code를 함께 돌려준다", async () => {
    amendResult = { updated: false, code: "not_owner", error: "Fragment is owned by another API key; only the key that stored it can amend it" };
    const res = await patchWith({ content: "x" });
    assert.equal(res.statusCode, 400);
    assert.equal(JSON.parse(res.body).code, "not_owner");
  });
});

/* ── DELETE /memory/fragments/:id ── */
describe("DELETE /memory/fragments/:id", () => {
  /** 대상 파편 조회가 먼저 나간다 */
  beforeEach(() => { queryResults = [{ rows: [{ id: "frag-1", agent_id: "default", key_id: null, revision: "r1" }] }]; });

  it("dryRun=true면 forget을 dryRun으로 호출한다", async () => {
    const res = fakeRes();
    await handleMemory(
      { method: "DELETE" }, res, makeUrl(`${ADMIN_BASE}/memory/fragments/frag-1?dryRun=true`)
    );
    assert.equal(res.statusCode, 200);
    const [name, params] = mgrCalls[0];
    assert.equal(name, "forget");
    assert.equal(params.dryRun, true);
    assert.equal(params.id, "frag-1");
    assert.equal(params.force, false);
  });

  it("force=true를 forget에 넘긴다", async () => {
    const res = fakeRes();
    await handleMemory(
      { method: "DELETE" }, res, makeUrl(`${ADMIN_BASE}/memory/fragments/frag-1?force=true`)
    );
    assert.equal(res.statusCode, 200);
    assert.equal(mgrCalls[0][1].force, true);
  });

  it("permanent 보호로 지우지 못하면 409로 응답한다", async () => {
    forgetResult = { deleted: 0, protected: 1, reason: "permanent 파편은 force 옵션 필요" };
    const res = fakeRes();
    await handleMemory(
      { method: "DELETE" }, res, makeUrl(`${ADMIN_BASE}/memory/fragments/frag-1`)
    );
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.code, "permanent_protected");
    assert.equal(body.deleted, 0);
  });

  it("이미 없는 파편 삭제는 200으로 응답한다", async () => {
    forgetResult = { deleted: 0, protected: 0 };
    const res = fakeRes();
    await handleMemory(
      { method: "DELETE" }, res, makeUrl(`${ADMIN_BASE}/memory/fragments/frag-1`)
    );
    assert.equal(res.statusCode, 200);
  });
});

/* ── GET /memory/fragments/:id/history ── */
describe("GET /memory/fragments/:id/history", () => {
  /** 대상 파편 조회가 먼저 나간다 */
  beforeEach(() => { queryResults = [{ rows: [{ id: "frag-1", agent_id: "default", key_id: null, revision: "r1" }] }]; });

  it("fragmentHistory를 호출하고 결과를 반환한다", async () => {
    const res = fakeRes();
    const handled = await handleMemory(
      { method: "GET" }, res, makeUrl(`${ADMIN_BASE}/memory/fragments/frag-1/history`)
    );
    assert.equal(handled, true);
    assert.equal(res.statusCode, 200);
    assert.equal(mgrCalls[0][0], "fragmentHistory");
    assert.equal(mgrCalls[0][1].id, "frag-1");
    assert.equal(mgrCalls[0][1].allWorkspaces, true, "workspace 파편 이력도 읽는다");
    assert.equal(mgrCalls[0][1]._isMaster, true);
    assert.equal(mgrCalls[0][1].includePeerAgents, true);
  });
});

/* ── POST /search ── */
describe("POST /search", () => {
  it("recall을 key_ids 스코프로 호출하고 fragments·searchPath 반환", async () => {
    const res = fakeRes();
    const handled = await handleSearch(
      jsonReq("POST", { key_ids: ["a", "b"], keywords: ["x"], pageSize: 5 }),
      res, makeUrl(`${ADMIN_BASE}/search`)
    );
    assert.equal(handled, true);
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.fragments.length, 1);
    assert.deepEqual(body.searchPath, ["L1:1"]);
    const [name, params] = mgrCalls[0];
    assert.equal(name, "recall");
    assert.equal(params._keyId, "a");
    assert.deepEqual(params._groupKeyIds, ["a", "b"]);
    assert.equal(params.allWorkspaces, true);
  });

  it("경로·메서드 불일치면 false 반환", async () => {
    const res = fakeRes();
    const handled = await handleSearch({ method: "GET" }, res, makeUrl(`${ADMIN_BASE}/search`));
    assert.equal(handled, false);
  });
});

/* ── GET /search-events ── */
describe("GET /search-events", () => {
  it("30일 기본 요약(총수·평균·zero-hit)을 반환한다", async () => {
    queryResults = [
      { rows: [{ total_searches: 100, avg_result_count: "3.50", zero_hit_count: 20, p50_latency_ms: 21, p95_latency_ms: 84 }] },
      { rows: [{ feedback_count: 25 }] }
    ];
    const res = fakeRes();
    const handled = await handleSearchEvents({ method: "GET" }, res, makeUrl(`${ADMIN_BASE}/search-events`));
    assert.equal(handled, true);
    const body = JSON.parse(res.body);
    assert.equal(body.windowDays, 30);
    assert.equal(body.totalSearches, 100);
    assert.equal(body.avgResultCount, 3.5);
    assert.equal(body.zeroHitRate, 0.2);
    assert.equal(body.p50LatencyMs, 21);
    assert.equal(body.p95LatencyMs, 84);
    assert.equal(body.feedbackRate, 0.25);
  });

  it("key_ids 제공 시 키 범위를 적용하고 귀속 오류 안내가 없다", async () => {
    queryResults = [{ rows: [{ total_searches: 0, avg_result_count: "0", zero_hit_count: 0 }] }];
    const res = fakeRes();
    await handleSearchEvents({ method: "GET" }, res, makeUrl(`${ADMIN_BASE}/search-events?key_ids=a`));
    const body = JSON.parse(res.body);
    assert.equal(body.keyScopeNote, null);
  });

  it("저장된 질의 없이 현재 선택 스냅샷만 안전하게 재현한다", async () => {
    queryResults = [
      { rows: [{ id: 17, key_id: "a", selected_fragment_ids: ["f1", "f2"], selection_reasons: { f1: { codes: ["topic_match"] } }, search_path: "L1", created_at: "2026-10-04T00:00:00Z" }] },
      { rows: [{ id: "f1", origin: "codex", trust_tier: "trusted", review_state: "approved" }] }
    ];
    const res = fakeRes();
    await handleSearchEvents(jsonReq("POST", { memory: "current" }), res, makeUrl(`${ADMIN_BASE}/search-events/17/replay?key_ids=a`));
    const body = JSON.parse(res.body);
    assert.equal(body.replay.sideEffects, false);
    assert.equal(body.replay.replayKind, "privacy_safe_snapshot");
    assert.deepEqual(body.replay.selected.map(item => item.id), ["f1"]);
    assert.deepEqual(body.replay.unavailableIds, ["f2"]);
    assert.doesNotMatch(JSON.stringify(body), /queryText|content/);
  });
});

/* ── GET /export?key_ids ── */
describe("GET /export key_ids", () => {
  it("key_ids는 key_id = ANY + valid_to IS NULL로 반출한다", async () => {
    queryResults = [{ rows: [{ filename: "migration-049-x.sql" }] }, { rows: [{ id: "f1", content: "c" }] }];
    const res = fakeRes();
    await handleExport({ method: "GET", headers: {} }, res, makeUrl(`${ADMIN_BASE}/export?key_ids=a,b`));
    assert.equal(res.statusCode, 200);
    const call = queryCalls.find(c => /FROM agent_memory\.fragments WHERE/.test(c.sql));
    assert.ok(call, "파편 조회 질의가 없다");
    assert.match(call.sql, /key_id = ANY/);
    assert.match(call.sql, /valid_to IS NULL/);
    assert.ok(call.params.some(p => Array.isArray(p) && p.length === 2));
  });
});

/* ── PUT /keys/:id/fragment-limit 불변조건 ── */
describe("PUT /keys/:id/fragment-limit 불변조건", () => {
  it("새 상한이 실사용보다 작으면 400 limit_below_usage", async () => {
    /** getFragmentCount → 50, 이후 updateFragmentLimit는 호출되지 않아야 함 */
    queryResults = [{ rows: [{ count: 50 }] }];
    const res = fakeRes();
    await handleKeys(
      jsonReq("PUT", { fragment_limit: 10 }),
      res, makeUrl(`${ADMIN_BASE}/keys/key-1/fragment-limit`)
    );
    assert.equal(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.equal(body.error, "limit_below_usage");
    assert.equal(body.used, 50);
    /** 사용량 조회 1건만 실행, UPDATE 미실행 */
    assert.equal(queryCalls.length, 1);
  });

  it("상한이 실사용 이상이면 갱신 진행", async () => {
    queryResults = [{ rows: [{ count: 5 }] }, { rowCount: 1, rows: [{ fragment_limit: 100 }] }];
    const res = fakeRes();
    await handleKeys(
      jsonReq("PUT", { fragment_limit: 100 }),
      res, makeUrl(`${ADMIN_BASE}/keys/key-1/fragment-limit`)
    );
    assert.equal(res.statusCode, 200);
    /** 호출자는 응답의 fragment_limit을 요청 값과 대조한다 */
    assert.equal(JSON.parse(res.body).fragment_limit, 100);
    /** 사용량 조회 + UPDATE 2건 */
    assert.equal(queryCalls.length, 2);
    assert.match(queryCalls[1].sql, /UPDATE agent_memory.api_keys SET fragment_limit/);
  });

  it("null(무제한)은 사용량 검사 없이 통과", async () => {
    queryResults = [{ rowCount: 1, rows: [{ fragment_limit: null }] }];
    const res = fakeRes();
    await handleKeys(
      jsonReq("PUT", { fragment_limit: null }),
      res, makeUrl(`${ADMIN_BASE}/keys/key-1/fragment-limit`)
    );
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).fragment_limit, null);
    /** 사용량 조회 없이 UPDATE 1건만 */
    assert.equal(queryCalls.length, 1);
    assert.match(queryCalls[0].sql, /UPDATE agent_memory.api_keys SET fragment_limit/);
  });

  it("없는 키는 404", async () => {
    queryResults = [{ rowCount: 0, rows: [] }];
    const res = fakeRes();
    await handleKeys(
      jsonReq("PUT", { fragment_limit: null }),
      res, makeUrl(`${ADMIN_BASE}/keys/missing/fragment-limit`)
    );
    assert.equal(res.statusCode, 404);
  });
});
