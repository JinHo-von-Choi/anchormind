/**
 * recall 응답 안내 후보 시험
 *
 * 작성자: 최진호
 * 작성일: 2026-07-14
 * 수정일: 2026-12-30 (안내 후보 형태와 서버가 확인한 사실만 말하는 문구)
 *
 * 찾지 못한 것을 저장된 적이 없다고 말하거나, 어느 쪽이 맞는지 모르는 기억을 고치라고 하면 멀쩡한 기억이 바뀐다.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

const { recallHints } = await import("../../lib/tools/recall-hints.js");

const WS = { workspace: "ws-a" };
const signals = hints => hints.map(hint => hint.signal);

describe("recall 안내 후보", () => {
  it("0건이면 걸러 낸 조건을 알리고 그 조건을 뺀 호출을 권한다", () => {
    const [hint] = recallHints([], { ...WS, text: "배포", type: "error", minImportance: 0.8 });
    assert.equal(hint.signal, "no_results");
    assert.match(hint.suggestion, /type, minImportance 조건/);
    assert.doesNotMatch(hint.suggestion, /저장(된|한) (적|기억)이? 없/);
    assert.deepEqual(Object.keys(hint.resend), ["type", "minImportance"]);
  });

  it("workspace를 넣지 않았으면 전역 기억에서만 찾았다고 알린다", () => {
    const [hint] = recallHints([], { text: "배포" });
    assert.match(hint.suggestion, /전역 기억에서만/);
    assert.ok(hint.resend.workspace);
  });

  it("이름이 비슷한 topic이 하나면 그 이름을, 여럿이면 고를 자리를 준다", () => {
    const args = { ...WS, topic: "anchormind-mcp" };
    const one  = recallHints([], args, { topicCandidates: [{ topic: "anchormind", count: 12 }] })[0];
    assert.equal(one.signal, "topic_mismatch");
    assert.equal(one.resend.topic, "anchormind");
    const two = recallHints([], args, { topicCandidates: [{ topic: "a", count: 2 }, { topic: "b", count: 1 }] })[0];
    assert.match(two.resend.topic, /^<<a, b /);
  });

  it("다른 자리에 결과를 실었거나 다음 쪽이 비었으면 찾지 못했다고 하지 않는다", () => {
    assert.deepEqual(recallHints([], WS, { elsewhere: true }), []);
    assert.deepEqual(recallHints([], { ...WS, cursor: "c" }), []);
  });

  it("모순이 있으면 두 기억을 여는 호출만 권하고 고치는 호출은 예시로 주지 않는다", () => {
    const [hint] = recallHints([{ id: "f1" }], WS, { contradiction: { from: "f1", to: "f2" } });
    assert.equal(hint.signal, "contradiction_pending");
    assert.deepEqual(hint.example, { tool: "recall", arguments: { ids: ["f1", "f2"] } });
  });

  it("오래된 기억이라는 이유로는 안내하지 않는다", () => {
    assert.deepEqual(signals(recallHints([{ id: "f1", age_days: 400 }], WS)), []);
  });
});
