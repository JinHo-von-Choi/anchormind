/**
 * 자동 폐기 경로(유사도 연결, 모순 해소, 의미 중복 병합)와 milestone 연결 단위 테스트
 *
 * 작성자: 최진호
 * 작성일: 2026-09-29
 * 수정일: 2026-09-30 (링크 이전 SQL 검사 추가)
 *
 * 실제 GraphLinker·ContradictionDetector·EpisodeContinuityService 모듈을 쓰고
 * DB 계층만 대역으로 바꾼다. 사례의 본문과 유사도는 운영에서 잘못 닫힌 쌍에서
 * 가져왔다.
 */

import { describe, it, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join }          from "node:path";
import { fileURLToPath } from "node:url";

/** 시험마다 바꿔 끼우는 DB 응답 처리기 */
let vectorHandler = async () => ({ rows: [] });
let poolHandler   = async () => ({ rows: [] });

mock.module("../../lib/tools/db.js", {
  namedExports: {
    queryWithAgentVector: (...args) => vectorHandler(...args),
    getPrimaryPool      : () => ({ query: (...args) => poolHandler(...args) }),
    withTransaction     : async (_pool, fn) => fn({ query: (...args) => poolHandler(...args) })
  }
});
mock.module("../../lib/memory/write/FragmentStore.js", {
  namedExports: {
    FragmentStore: class { async createLink(from, to, rel) { links.push({ from, to, rel }); } }
  }
});
const audits = [];
mock.module("../../lib/logger.js", {
  namedExports: { logDebug() {}, logWarn() {}, logInfo() {}, logError() {} }
});

const { GraphLinker }          = await import("../../lib/memory/link/GraphLinker.js");
const { ContradictionDetector, CONTRADICTION_AUDIT_TOPIC } =
  await import("../../lib/memory/link/ContradictionDetector.js");
const { linkEpisodeMilestone, _lastEventCacheForTest } =
  await import("../../lib/memory/processors/EpisodeContinuityService.js");

let links  = [];
let writes = [];

beforeEach(() => {
  links  = [];
  writes = [];
  audits.length = 0;
  _lastEventCacheForTest().clear();
});

const norm = sql => String(sql).replace(/\s+/g, " ").trim();

/**
 * GraphLinker의 조회 순서(원본 → 중복 판정·링크 후보를 함께 고르는 질의)에 맞춰 응답한다.
 */
function graphLinkerDb({ source, dedup = [], candidates = [] }) {
  return async (_agentId, sql, params, mode) => {
    const n = norm(sql);
    if (mode === "write") { writes.push({ sql: n, params: [...params] }); return { rows: [], rowCount: 1 }; }
    if (n.startsWith("SELECT id, content, topic, type, created_at, key_id")) return { rows: [{ ...source }] };
    if (n.includes("scored AS MATERIALIZED")) {
      return { rows: [...dedup.map(r => ({ kind: "dedup", ...r })), ...candidates.map(r => ({ kind: "candidate", ...r }))] };
    }
    /** 보존 판정(RetentionGuard): 자동 정리가 꺼진 범위가 없다 */
    if (n.includes("key_retention_policies")) return { rows: [{ any: false }] };
    throw new Error(`unexpected SQL: ${n.slice(0, 80)}`);
  };
}

describe("GraphLinker는 유사도만으로 파편을 닫지 않는다", () => {
  const cases = [
    {
      name  : "같은 작업의 서로 다른 상태 기록 (cos 0.911)",
      source: { id: "new", topic: "memento-mcp", type: "fact", key_id: "k1", created_at: "2026-09-29T02:19:42Z",
                content: "anchormind 이슈 #83 2차 정리: 본문이 닫힌 원본과 같은 17건은 원본을 되살리고 사본을 닫았다." },
      old   : { id: "old", type: "fact", is_anchor: false, similarity: "0.911", created_at: "2026-09-29T01:34:10Z",
                content: "anchormind 이슈 #83은 수용 조건 대조 댓글을 남기고 completed로 닫았다." }
    },
    {
      name  : "서로 다른 세션의 앵커 reflect episode (cos 0.887)",
      source: { id: "new", topic: "session_reflect", type: "episode", key_id: "k1", created_at: "2026-09-20T00:00:10Z",
                content: "가계부 앱의 입력 단계를 줄일 방향을 사용 기록으로 진단했다." },
      old   : { id: "old", type: "episode", is_anchor: true, similarity: "0.887", created_at: "2026-09-18T00:00:00Z",
                content: "가계부 앱 2026-09-18 입력 개선 묶음. 영수증 인식 실패 때의 재입력을 줄였다." }
    },
    {
      name  : "시각이 다른 NPC 행적 기록 (cos 0.95)",
      source: { id: "new", topic: "npc-whereabouts", type: "fact", key_id: "k2", created_at: "2026-09-27T02:19:00Z",
                content: "2026-09-27 02:19에 선맹에서 투선전에서 조신묵을(를) 꺾었다 · 레이팅 1123 › 1168." },
      old   : { id: "old", type: "fact", is_anchor: false, similarity: "0.950", created_at: "2026-09-27T00:47:00Z",
                content: "2026-09-27 00:47에 선맹에서 투선전에서 권강영을(를) 꺾었다 · 레이팅 1065 › 1123." }
    }
  ];

  for (const c of cases) {
    it(`${c.name}: related로만 잇고 쓰기가 없다`, async () => {
      vectorHandler = graphLinkerDb({ source: c.source, candidates: [c.old] });
      await new GraphLinker().linkFragment("new", "system", null, []);

      assert.deepEqual(links, [{ from: "old", to: "new", rel: "related" }]);
      assert.equal(writes.length, 0);
    });
  }

  it("본문이 완전히 같은 중복은 새 파편을 닫는다", async () => {
    const content = "배치 큐 서버는 15000 포트에서 동작한다.";
    vectorHandler = graphLinkerDb({
      source: { id: "new", topic: "t", type: "fact", key_id: "k", created_at: "2026-09-02T00:00:00Z", content },
      dedup : [{ id: "old", content, created_at: "2026-09-01T00:00:00Z", similarity: "0.99" }]
    });
    await new GraphLinker().linkFragment("new", "system", null, []);

    assert.equal(links.length, 0);
    assert.ok(writes.some(w => /SET valid_to = NOW\(\)/.test(w.sql) && w.params[0] === "new"));
  });
});

describe("ContradictionDetector 모순 해소", () => {
  const newer = { id: "n", key_id: null, created_at: "2026-09-02T00:00:00Z", content: "포트는 15000이다", is_anchor: false, topic: "ops" };
  const captureWrites = async (_agent, sql, params, mode) => {
    if (mode === "write") writes.push({ sql: norm(sql), params: [...params] });
    return { rows: [], rowCount: 1 };
  };
  const detector = () => new ContradictionDetector(
    { createLink: async (from, to, rel) => links.push({ from, to, rel }) },
    { rememberAudit: async params => { audits.push(params); return { id: "audit" }; } }
  );

  it("오래된 쪽을 대체·폐기하고 해소 기록은 탐지 대상 밖 topic에 남긴다", async () => {
    vectorHandler = captureWrites;
    const older = { id: "o", key_id: null, created_at: "2026-09-01T00:00:00Z", content: "포트는 8080이다", is_anchor: false };
    await detector().resolveContradiction(newer, older, "port changed");

    /** 재탐지를 막는 contradicts 링크는 패자를 닫은 뒤에 만든다 */
    assert.deepEqual(links, [
      { from: "o", to: "n", rel: "superseded_by" },
      { from: "n", to: "o", rel: "contradicts" }
    ]);
    /** 중요도 반감과 닫기는 한 문장이다. 반복 실행해도 아직 닫히지 않은 행에만 한 번 일어난다. */
    assert.ok(writes.some(w => /SET valid_to = NOW\(\), importance = importance \* 0\.5/.test(w.sql)
      && Array.isArray(w.params[0]) && w.params[0][0] === "o" && w.params[2] === "contradiction_resolution"));
    assert.equal(audits.length, 1);
    assert.equal(audits[0].topic, CONTRADICTION_AUDIT_TOPIC);
  });

  it("해소 기록은 두 파편의 본문 대신 id를 담고 두 id를 linkedTo로 잇는다", async () => {
    const saved = process.env.MEMENTO_FORGET_CASCADE;
    delete process.env.MEMENTO_FORGET_CASCADE;
    try {
      vectorHandler = captureWrites;
      const winner = { ...newer, id: "frag-winner-01" };
      const loser  = { id: "frag-loser-02", key_id: null, created_at: "2026-09-01T00:00:00Z", content: "포트는 8080이다", is_anchor: false };
      await detector().resolveContradiction(winner, loser, "port changed");

      assert.equal(audits.length, 1);
      assert.ok(audits[0].content.includes("frag-loser-02"));
      assert.ok(audits[0].content.includes("frag-winner-01"));
      assert.ok(!audits[0].content.includes(loser.content), "패배 파편 본문이 담기지 않는다");
      assert.ok(!audits[0].content.includes(winner.content), "승리 파편 본문이 담기지 않는다");
      assert.deepEqual(audits[0].linkedTo, ["frag-winner-01", "frag-loser-02"]);
    } finally {
      if (saved === undefined) delete process.env.MEMENTO_FORGET_CASCADE;
      else process.env.MEMENTO_FORGET_CASCADE = saved;
    }
  });

  it("MEMENTO_FORGET_CASCADE=off이면 해소 기록이 두 파편 본문의 앞부분을 담는다", async () => {
    const saved = process.env.MEMENTO_FORGET_CASCADE;
    process.env.MEMENTO_FORGET_CASCADE = "off";
    try {
      vectorHandler = captureWrites;
      const loser = { id: "o", key_id: null, created_at: "2026-09-01T00:00:00Z", content: "포트는 8080이다", is_anchor: false };
      await detector().resolveContradiction(newer, loser, "port changed");

      assert.ok(audits[0].content.includes(loser.content));
      assert.ok(audits[0].content.includes(newer.content));
    } finally {
      if (saved === undefined) delete process.env.MEMENTO_FORGET_CASCADE;
      else process.env.MEMENTO_FORGET_CASCADE = saved;
    }
  });

  it("오래된 쪽이 앵커면 닫지도 중요도를 낮추지도 않는다", async () => {
    vectorHandler = captureWrites;
    const anchor = { id: "o", key_id: null, created_at: "2026-09-01T00:00:00Z", content: "포트는 8080이다", is_anchor: true };
    await detector().resolveContradiction(newer, anchor, "port changed");

    assert.deepEqual(links, [{ from: "n", to: "o", rel: "contradicts" }]);
    assert.equal(writes.length, 0);
    assert.equal(audits.length, 0);
  });

  it("탐지 대상 조회가 해소 기록 topic과 닫힌 파편을 뺀다", () => {
    const src = ContradictionDetector.prototype.detectContradictions.toString();
    assert.match(src, /topic IS DISTINCT FROM '\$\{CONTRADICTION_AUDIT_TOPIC\}'/);
    assert.match(src, /c\.valid_to IS NULL/);
  });
});

describe("semantic_dedup 후보는 같은 key·workspace로 제한된다", () => {
  it("묶음 조회에 key_id와 workspace 조건이 있고 폐기 시 superseded_by를 남긴다", () => {
    const src = readFileSync(join(process.cwd(), "lib/memory/consolidate/SemanticDedup.js"), "utf8");
    assert.match(src, /keyScopeNullable\(params, "key_id", keyId\)/);
    assert.match(src, /workspace IS NOT DISTINCT FROM \$2/);
    assert.match(src, /VALUES \(\$1, \$2, 'superseded_by', 1, 'consolidation'\)[\s\S]{0,200}\[oldId, keepId\]/);
  });
});

describe("링크 이전 SQL", () => {
  it("semantic_dedup 링크 이전은 NOT EXISTS로 충돌을 거른다", () => {
    const src = readFileSync(join(process.cwd(), "lib/memory/consolidate/SemanticDedup.js"), "utf8");
    assert.match(src, /SET from_id = \$1[\s\S]*?NOT EXISTS/);
    assert.match(src, /SET to_id = \$1[\s\S]*?NOT EXISTS/);
  });

  it("lib 어디에도 ON CONFLICT를 쓰는 UPDATE 문이 없다", () => {
    const offenders = [];
    const walk = dir => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) { walk(path); continue; }
        if (!entry.name.endsWith(".js")) continue;
        for (const [sql] of readFileSync(path, "utf8").matchAll(/`[^`]*`/g)) {
          if (/^`\s*UPDATE\b/i.test(sql) && /\bON CONFLICT\b/i.test(sql)) offenders.push(path);
        }
      }
    };
    walk(fileURLToPath(new URL("../../lib", import.meta.url)));
    assert.deepEqual(offenders, []);
  });
});

describe("milestone은 직전 milestone과 이어진다", () => {
  it("캐시가 비어도 방금 삽입한 자신이 아닌 직전 이벤트와 preceded_by로 잇는다", async () => {
    const events = [{ event_id: "event-old" }];
    const edges  = [];
    poolHandler = async (sql, params) => {
      const n = norm(sql);
      if (n.startsWith("SELECT LEFT(content, 200)")) {
        return { rows: [{ summary: "s", workspace: "ws", topic: "t", agent_id: "a", key_id: null }] };
      }
      if (n.startsWith("INSERT INTO agent_memory.case_events")) {
        events.push({ event_id: "event-new" });
        return { rows: [{ event_id: "event-new" }] };
      }
      if (n.startsWith("SELECT ce.event_id")) {
        /** DB처럼 가장 최근 이벤트부터 돌려주되 제외 조건이 있으면 따른다 */
        const excluded = n.includes("ce.event_id <>") ? params[params.length - 1] : null;
        const hit = [...events].reverse().find(e => e.event_id !== excluded);
        return { rows: hit ? [hit] : [] };
      }
      if (n.startsWith("INSERT INTO agent_memory.case_event_edges")) {
        edges.push(params);
        return { rows: [] };
      }
      throw new Error(`unexpected SQL: ${n.slice(0, 80)}`);
    };

    await linkEpisodeMilestone("frag-1", "a", null, "session-1");

    assert.deepEqual(edges, [["event-old", "event-new"]]);
  });
});
