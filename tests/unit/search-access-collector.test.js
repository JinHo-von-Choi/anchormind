/**
 * context처럼 한 요청에서 여러 번 검색할 때 접근 기록을 모아 한 번에 쓴다.
 * 파편마다 접근 횟수는 한 번만 올리고, 한 검색이라도 EMA를 올리는 경로로 돌려줬으면 EMA를 올린다.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

process.env.MEMENTO_METRICS_DEFAULT ??= "off";

const { applyAccessEffects, createAccessCollector, flushAccessEffects } =
  await import("../../lib/memory/read/SearchAccessEffects.js");

function fakeStore() {
  const calls = { access: [], linked: [] };
  return {
    calls,
    incrementAccess: async (ids, _agent, { noEma }) => { calls.access.push({ ids: [...ids].sort(), noEma }); },
    touchLinked    : async (ids) => { calls.linked.push([...ids].sort()); }
  };
}

describe("접근 기록 모아 쓰기", () => {
  it("검색 세 번의 접근 기록이 incrementAccess 두 번(EMA 여부별), touchLinked 한 번으로 합쳐진다", async () => {
    const store = fakeStore();
    const sq    = { agentId: "a", keyId: "k", workspace: null, allWorkspaces: false };
    const deps  = { store, cache: () => {} };
    const col   = createAccessCollector();

    applyAccessEffects(deps, sq, [{ id: "f1" }, { id: "f2" }], [], false, "access", col);
    applyAccessEffects(deps, sq, [{ id: "f2" }, { id: "f3" }], [], true,  "access", col);
    applyAccessEffects(deps, sq, [{ id: "f4" }],               [], true,  "access", col);
    assert.equal(store.calls.access.length, 0, "모으는 동안은 쓰지 않는다");

    flushAccessEffects(col);
    await new Promise(r => setImmediate(r));

    assert.deepEqual(store.calls.access, [
      { ids: ["f1", "f2"], noEma: false },
      { ids: ["f3", "f4"], noEma: true }
    ]);
    assert.deepEqual(store.calls.linked, [["f1", "f2", "f3", "f4"]]);
  });
});
