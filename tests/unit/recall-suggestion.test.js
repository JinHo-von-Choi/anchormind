/**
 * RecallSuggestionEngine 단위 테스트
 *
 * 작성자: 최진호
 * 작성일: 2026-04-18
 *
 * 각 테스트는 독립된 엔진을 사용하여 상태 공유를 방지한다.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { RecallSuggestionEngine } from "../../lib/memory/read/RecallSuggestionEngine.js";

/** 같은 호출을 n번 보내고 마지막 응답을 돌려준다. */
async function suggestTimes(engine, params, result, n) {
  let last = null;
  for (let i = 0; i < n; i++) last = await engine.suggest(params, result);
  return last;
}

describe("RecallSuggestionEngine", { concurrency: false }, () => {

  /** ── 규칙 1: repeat_query ── */
  describe("repeat_query", () => {
    const empty = { fragments: [{ id: "frag-1" }] };

    it("같은 keywords를 5분 안에 3번 보내면 repeat_query 반환", async () => {
      const engine = new RecallSuggestionEngine();
      const params = { _keyId: "key-1", keywords: ["nginx", "ssl"] };

      const suggestion = await suggestTimes(engine, params, empty, 3);

      assert.strictEqual(suggestion?.signal, "repeat_query");
      assert.match(suggestion.suggestion, /3번/);
      assert.strictEqual(suggestion.example, undefined);
    });

    it("fragments에 case_id 있으면 reconstruct_history 권유", async () => {
      const engine = new RecallSuggestionEngine();
      const params = { _keyId: "key-1", keywords: ["redis", "timeout"] };
      const result = {
        fragments: [
          { id: "frag-1", case_id: "debug-redis-2026-04-18" },
          { id: "frag-2", case_id: "debug-redis-2026-04-18" },
        ]
      };

      const suggestion = await suggestTimes(engine, params, result, 3);

      assert.strictEqual(suggestion?.signal, "repeat_query");
      assert.deepStrictEqual(suggestion.example, { tool: "reconstruct_history", arguments: { caseId: "debug-redis-2026-04-18" } });
    });

    it("2번까지는 null 반환", async () => {
      const engine = new RecallSuggestionEngine();
      assert.strictEqual(await suggestTimes(engine, { _keyId: "key-1", keywords: ["redis"] }, empty, 2), null);
    });

    it("keywords가 다르면 호출이 많아도 반복으로 보지 않는다", async () => {
      const engine = new RecallSuggestionEngine();
      for (const keyword of ["redis", "nginx", "postgres", "docker"]) {
        assert.strictEqual(await engine.suggest({ _keyId: "key-1", keywords: [keyword] }, empty), null);
      }
    });

    it("keywords가 같아도 text나 workspace가 다르면 반복으로 보지 않는다", async () => {
      const engine = new RecallSuggestionEngine();
      const base   = { _keyId: "key-1", keywords: ["memento-mcp"] };
      await engine.suggest({ ...base, text: "릴리스 절차" }, empty);
      await engine.suggest({ ...base, text: "배포 오류" }, empty);
      assert.strictEqual(await engine.suggest({ ...base, text: "배포 오류", workspace: "other" }, empty), null);
    });

    it("cursor로 다음 페이지를 읽는 호출은 세지 않는다", async () => {
      const engine = new RecallSuggestionEngine();
      const params = { _keyId: "key-1", keywords: ["redis"] };
      await engine.suggest(params, empty);
      await suggestTimes(engine, { ...params, cursor: "next" }, empty, 3);
      assert.strictEqual(await engine.suggest(params, empty), null);
    });

    it("keywords의 순서와 대소문자가 달라도 같은 질의로 센다", async () => {
      const engine = new RecallSuggestionEngine();
      await engine.suggest({ _keyId: "key-1", keywords: ["B", "a"] }, empty);
      await engine.suggest({ _keyId: "key-1", keywords: ["A", "b"] }, empty);
      const suggestion = await engine.suggest({ _keyId: "key-1", keywords: ["a", "B"] }, empty);
      assert.strictEqual(suggestion?.signal, "repeat_query");
    });

    it("다른 키의 호출은 합치지 않는다", async () => {
      const engine = new RecallSuggestionEngine();
      await engine.suggest({ _keyId: "key-1", keywords: ["redis"] }, empty);
      await engine.suggest({ _keyId: "key-2", keywords: ["redis"] }, empty);
      assert.strictEqual(await engine.suggest({ _keyId: "key-3", keywords: ["redis"] }, empty), null);
    });

    it("5분이 지난 호출은 세지 않는다", async () => {
      let now = 0;
      const engine = new RecallSuggestionEngine({ now: () => now });
      const params = { _keyId: "key-1", keywords: ["redis"] };
      await suggestTimes(engine, params, empty, 2);
      now = 5 * 60 * 1000;
      assert.strictEqual(await engine.suggest(params, empty), null);
    });

    it("keywords 없으면 repeat_query 감지 안 함", async () => {
      const engine = new RecallSuggestionEngine();
      assert.strictEqual(await suggestTimes(engine, { _keyId: "key-1", text: "nginx 설정" }, empty, 3), null);
    });
  });

  /** ── 규칙 2: page_cut_by_budget ── */
  describe("page_cut_by_budget", () => {
    const cut = { fragments: [{ id: "frag-a" }], nextCursor: "next", _budgetCut: { requested: 50, returned: 16, budget: 1000 } };

    it("건수를 지정했고 예산 때문에 덜 돌아오면 이어 읽을 커서를 안내한다", async () => {
      const suggestion = await new RecallSuggestionEngine().suggest({ _keyId: "key-1", pageSize: 50 }, cut);
      assert.strictEqual(suggestion?.signal, "page_cut_by_budget");
      assert.match(suggestion.suggestion, /16건/);
      assert.deepStrictEqual(suggestion.resend, { cursor: "next" });
    });

    it("예산 때문이 아니면 안내하지 않는다", async () => {
      const result = { fragments: [{ id: "frag-a" }], nextCursor: "next", _budgetCut: null };
      assert.strictEqual(await new RecallSuggestionEngine().suggest({ _keyId: "key-1", pageSize: 50 }, result), null);
    });

    it("건수를 지정하지 않았거나 예산을 지정했으면 안내하지 않는다", async () => {
      const engine = new RecallSuggestionEngine();
      assert.strictEqual(await engine.suggest({ _keyId: "key-1" }, cut), null);
      assert.strictEqual(await engine.suggest({ _keyId: "key-2", pageSize: 50, tokenBudget: 800 }, cut), null);
    });
  });
});
