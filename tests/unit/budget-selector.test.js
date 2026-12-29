/**
 * BudgetSelector 순수 함수 시험
 *
 * 작성자: 최진호
 * 작성일: 2026-10-03
 */

import { describe, it } from "node:test";
import assert           from "node:assert/strict";

import {
  selectWithinBudget, keywordOverlap, sectionOf, fragmentTokens, selectForRecall, estimateTokens,
  partitionCandidates, attachStoredTokens, RANK_CANDIDATE_LIMIT
} from "../../lib/memory/read/BudgetSelector.js";
import { createRng } from "../../lib/memory/signals/PairedBootstrap.js";
import { countTokens } from "../../lib/memory/write/FragmentFactory.js";

/** 점수를 필드로 들고 있는 시험용 파편 */
const frag     = (id, score, tokens, extra = {}) => ({ id, score, estimated_tokens: tokens, content: id, ...extra });
const scoreOf  = (f) => f.score;
const idsOf    = (selection) => [...selection.selectedIds].sort();

describe("selectWithinBudget", () => {
  it("순위가 높은 긴 파편이 짧고 점수가 낮은 파편 여러 건에 밀리지 않는다", () => {
    const pool = [
      frag("answer", 0.9, 60),
      ...Array.from({ length: 10 }, (_, i) => frag(`short${i}`, 0.4, 10))
    ];
    const selection = selectWithinBudget(pool, { budget: 100, scoreOf });
    assert.ok(selection.selectedIds.has("answer"));
    assert.equal(selection.tokens, 100);
  });

  it("예산에 들어가지 않는 파편은 건너뛰고 다음 순위로 채운다", () => {
    const pool = [frag("a", 0.9, 60), frag("too-big", 0.8, 60), frag("c", 0.7, 30)];
    assert.deepEqual(idsOf(selectWithinBudget(pool, { budget: 100, scoreOf })), ["a", "c"]);
  });

  it("구획 단계: 점수가 낮은 구획도 남은 예산에 들어가면 한 건을 받는다", () => {
    const pool = [
      frag("s1", 1.0, 50),
      frag("s2", 0.9, 50),
      frag("e", 0.1, 10, { _kwExact: true }),
      frag("l", 0.05, 10, { _source: "linked" })
    ];
    const selection = selectWithinBudget(pool, { budget: 100, scoreOf });
    assert.ok(selection.selectedIds.has("e"));
    assert.ok(selection.selectedIds.has("l"));
    assert.ok(selection.selectedIds.has("s1"));
    assert.ok(selection.tokens <= 100);
  });

  it("구획 단계는 구획 안에서 남은 예산에 들어가는 최고 점수 항목을 고른다", () => {
    const pool = [
      frag("s", 1.0, 30),
      frag("e-big", 0.9, 60, { _kwExact: true }),
      frag("e-small", 0.2, 20, { _kwExact: true })
    ];
    const selection = selectWithinBudget(pool, { budget: 50, scoreOf });
    assert.deepEqual(idsOf(selection), ["e-small", "s"]);
  });

  it("동점은 id 오름차순으로 정하고 입력 순서와 무관하다", () => {
    const pool = [frag("b", 0.5, 10), frag("a", 0.5, 10), frag("c", 0.5, 10)];
    const forward  = selectWithinBudget(pool, { budget: 20, scoreOf });
    const backward = selectWithinBudget([...pool].reverse(), { budget: 20, scoreOf });
    assert.deepEqual(idsOf(forward), ["a", "b"]);
    assert.deepEqual(idsOf(backward), ["a", "b"]);
  });

  it("유한하지 않은 점수는 0으로 본다", () => {
    const pool = [frag("nan", Number.NaN, 10), frag("ok", 0.1, 10)];
    const selection = selectWithinBudget(pool, { budget: 10, scoreOf });
    assert.deepEqual(idsOf(selection), ["ok"]);
  });

  it("구획 단계는 점수 0인 항목에 예산을 쓰지 않는다", () => {
    const pool = [
      frag("s1", 1.0, 50),
      frag("s2", 0.9, 50),
      frag("z", 0, 40, { _source: "linked" })
    ];
    const selection = selectWithinBudget(pool, { budget: 100, scoreOf });
    assert.deepEqual(idsOf(selection), ["s1", "s2"]);
  });

  it("같은 입력은 같은 선택을 낸다", () => {
    const rng  = createRng(7);
    const pool = Array.from({ length: 50 }, (_, i) => frag(`f${i}`, rng(), 1 + Math.floor(rng() * 50), {
      similarity: rng(), keywords: [`k${i % 4}`]
    }));
    const first  = selectWithinBudget(pool, { budget: 300, scoreOf });
    const second = selectWithinBudget([...pool].reverse(), { budget: 300, scoreOf });
    assert.deepEqual(idsOf(first), idsOf(second));
  });
});

describe("키워드 겹침과 구획", () => {
  it("keywordOverlap은 겹친 수를 큰 쪽의 keywords 수로 나눈다", () => {
    const a = { keywords: ["x", "y"] };
    const b = { keywords: ["y", "z", "w"] };
    assert.equal(keywordOverlap(a, b), 1 / 3);
    assert.equal(keywordOverlap(a, { keywords: [] }), 0);
    assert.equal(keywordOverlap({}, b), 0);
  });

  it("sectionOf는 정확 일치, 보조, 연결, 검색 순으로 구획을 정한다", () => {
    assert.equal(sectionOf({ _kwExact: true, _source: "linked" }), "exact");
    assert.equal(sectionOf({ _kwSupplement: true }), "supplement");
    assert.equal(sectionOf({ _source: "linked" }), "linked");
    assert.equal(sectionOf({}), "search");
  });

  it("fragmentTokens는 estimated_tokens가 없으면 본문을 센다", () => {
    assert.equal(fragmentTokens({ estimated_tokens: 12, content: "x" }), 12);
    assert.ok(fragmentTokens({ content: "budget selection" }) > 0);
    assert.equal(fragmentTokens({}), 0);
  });
});

describe("추정값 선택과 정확한 확인", () => {
  it("estimateTokens는 저장값, 없으면 본문 길이 / 4(올림)를 쓴다", () => {
    assert.equal(estimateTokens({ id: "s", content: "abcdefghi", _storedTokens: 7 }), 7);
    assert.equal(estimateTokens({ id: "c", content: "abcdefghi" }), 3);
    assert.equal(estimateTokens({ id: "z", content: "abcdefghi", _storedTokens: 0 }), 3);
    assert.equal(estimateTokens({ id: "e", content: "abcdefghi", estimated_tokens: 11, _storedTokens: 7 }), 11);
  });

  it("estimateTokens는 요청의 exactCounts만 보고 프로세스 전체의 토큰 기억은 읽지 않는다", () => {
    const content = "estimate purity check body with several words";
    fragmentTokens({ id: "warm", content });
    const fresh = { id: "fresh", content, _storedTokens: 2 };
    assert.equal(estimateTokens(fresh), 2);
    assert.equal(estimateTokens(fresh, new Map([[fresh, 9]])), 9);
    assert.equal(estimateTokens({ id: "plain", content }), Math.ceil(content.length / 4));
  });

  it("저장된 토큰 수가 실제보다 작아도 고른 파편의 정확한 합은 예산 이하다(시드 100개)", () => {
    for (let seed = 1; seed <= 100; seed++) {
      const rng  = createRng(seed);
      const pool = Array.from({ length: 1 + Math.floor(rng() * 40) }, (_, i) => ({
        id: `f${i}`, score: rng(), content: `${seed}-${i} ${"budget token ".repeat(1 + Math.floor(rng() * 40))}`, _storedTokens: 1
      }));
      const total  = pool.reduce((sum, f) => sum + countTokens(f.content), 0);
      const budget = 1 + Math.floor(rng() * total);
      const { selectedIds } = selectForRecall(pool, { budget, scoreOf });
      const used = pool.filter(f => selectedIds.has(f.id)).reduce((sum, f) => sum + countTokens(f.content), 0);
      assert.ok(used <= budget, `seed ${seed}: ${used} > ${budget}`);
    }
  });

  it("정확한 합이 예산 이하이면 추정값과 무관하게 전부 고른다", () => {
    const pool = [
      { id: "a", score: 0.1, estimated_tokens: 30, _storedTokens: 500 },
      { id: "b", score: 0.2, estimated_tokens: 30, _storedTokens: 500 }
    ];
    const result = selectForRecall(pool, { budget: 60, scoreOf });
    assert.equal(result.tokens, null);
    assert.deepEqual(idsOf(result), ["a", "b"]);
  });

  it("partitionCandidates: 모두 예산 안이면 상한 없이 전부, 묶이면 상한까지와 상한 밖 기준 파편", () => {
    const ordered = Array.from({ length: RANK_CANDIDATE_LIMIT + 30 }, (_, i) => ({ id: `o${String(i).padStart(4, "0")}`, estimated_tokens: 1 }));
    const all = partitionCandidates(ordered, { budget: 1000 });
    assert.equal(all.candidates.length, RANK_CANDIDATE_LIMIT + 30);
    assert.equal(all.baselineIds.size, RANK_CANDIDATE_LIMIT + 30);

    const binding = partitionCandidates(ordered, { budget: 220 });
    assert.equal(binding.baselineIds.size, 220);
    assert.equal(binding.candidates.length, 220);
    const tight = partitionCandidates(ordered, { budget: 50 });
    assert.equal(tight.candidates.length, RANK_CANDIDATE_LIMIT);
  });

  it("attachStoredTokens는 정확한 수를 아는 파편은 묻지 않고, loader가 없으면 아무것도 하지 않는다", async () => {
    const asked = [];
    const frags = [{ id: "known", estimated_tokens: 5 }, { id: "u1", content: "unique-body-u1" }, { id: "u2", content: "unique-body-u2" }];
    await attachStoredTokens(frags, async (ids) => { asked.push(...ids); return new Map([["u1", 9]]); });
    assert.deepEqual(asked, ["u1", "u2"]);
    assert.equal(frags[1]._storedTokens, 9);
    assert.equal(frags[2]._storedTokens, undefined);
    await attachStoredTokens(frags, null);
  });
});
