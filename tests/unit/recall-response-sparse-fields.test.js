/**
 * recall 응답 필드 시험
 *
 * 작성자: 최진호
 * 작성일: 2026-07-16
 * 수정일: 2026-12-30 (줄인 기본 응답)
 *
 * 기본 응답은 줄여서 싣고, fields로 이름을 적은 필드는 뺀 것도 포함해 원래 값 그대로 싣는다.
 */

import { describe, it, after } from "node:test";
import assert                  from "node:assert/strict";
import { readFileSync }        from "node:fs";

import { teardownTestResources } from "../_lifecycle.js";
import { projectFragment }       from "../../lib/memory/read/RecallProjection.js";

after(async () => {
  await teardownTestResources();
});

const recallerSrc = readFileSync(new URL("../../lib/memory/processors/MemoryRecaller.js", import.meta.url), "utf8");

const FRAGMENT = {
  id: "frag-1", content: "본문", topic: "t", type: "fact", importance: 0.6789, similarity: 0.51234, keywords: ["a"], access_count: 0,
  created_at: "2026-12-30T01:02:03.456Z", workspace: null, key_id: "k1", key_name: "이름", metadata: {}
};

describe("recall 응답 필드", () => {
  it("기본 응답은 빈 값과 거의 쓰이지 않는 필드를 빼고 시각과 점수를 줄인다", () => {
    assert.deepEqual(projectFragment(FRAGMENT, {}), {
      id: "frag-1", content: "본문", topic: "t", type: "fact", importance: 0.68, created_at: "2026-12-30T01:02Z", similarity: 0.51
    });
  });

  it("fields로 적은 필드는 원래 값 그대로 싣고 나머지는 싣지 않는다", () => {
    assert.deepEqual(projectFragment(FRAGMENT, { fields: ["id", "importance", "created_at", "access_count", "keywords"] }), {
      id: "frag-1", importance: 0.6789, created_at: "2026-12-30T01:02:03.456Z", access_count: 0, keywords: ["a"]
    });
  });

  it("관계를 지정해 물었으면 링크가 없다는 것도 싣고, 시각 순서로 물었으면 시각을 자르지 않는다", () => {
    assert.deepEqual(projectFragment(FRAGMENT, { linkRelationType: "caused_by" }).linked, []);
    assert.equal(projectFragment(FRAGMENT, { order: "chronological" }).created_at, FRAGMENT.created_at);
  });

  it("key_id와 key_name은 includeKeyName일 때만 싣는다", () => {
    assert.ok(!("key_id" in projectFragment(FRAGMENT, { fields: ["id", "key_id"] })));
    const named = projectFragment(FRAGMENT, { includeKeyName: true });
    assert.equal(named.key_id, "k1");
    assert.equal(named.key_name, "이름");
  });

  it("MemoryRecaller는 검색 계층으로 fields를 전달하지 않는다", () => {
    assert.doesNotMatch(recallerSrc, /fields: params\.fields/);
  });
});
