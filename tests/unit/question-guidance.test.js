/**
 * 못 찾은 질문의 안내 시험
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 질문의 답이 아닌 기억에 알림을 붙이면 멀쩡한 기억의 키워드가 바뀐다. 새 기억이 앞에 나온 기억보다 질문에 가까울 때만
 * 알리는지, 같은 안내를 되풀이하지 않는지 본다. 검색과 유사도 계산은 정해 둔 값으로 대신한다.
 */

import { beforeEach, describe, it, mock } from "node:test";
import assert                             from "node:assert/strict";

process.env.DOTENV_CONFIG_PATH      ??= ".env.test";
process.env.MEMENTO_METRICS_DEFAULT ??= "off";

const data = new Map();
const at   = (key, make) => data.get(key) ?? data.set(key, make()).get(key);
const redis = {
  status  : "ready",
  hgetall : async key => Object.fromEntries(at(key, () => new Map())),
  hget    : async (key, field) => at(key, () => new Map()).get(field) ?? null,
  hset    : async (key, field, value) => at(key, () => new Map()).set(field, value),
  hdel    : async (key, ...fields) => fields.forEach(field => at(key, () => new Map()).delete(field)),
  sadd    : async (key, ...items) => items.forEach(item => at(key, () => new Set()).add(item)),
  smembers: async key => [...at(key, () => new Set())],
  lpush   : async (key, value) => at(key, () => []).unshift(value),
  lrange  : async key => [...at(key, () => [])],
  lrem    : async (key, _count, value) => data.set(key, at(key, () => []).filter(item => item !== value)),
  ltrim   : async () => {},
  incr    : async key => data.set(key, (data.get(key) ?? 0) + 1).get(key),
  expire  : async () => {},
  del     : async (...keys) => keys.forEach(key => data.delete(key)),
  pipeline() {
    const jobs = [];
    const line = new Proxy({}, { get: (_, name) => (name === "exec"
      ? async () => { for (const job of jobs) await job(); }
      : (...args) => { jobs.push(() => redis[name](...args)); return line; }) });
    return line;
  }
};

const FRAGMENT = { id: "frag-new", key_id: "k1", content: "재시도 간격은 2초부터 두 배씩 늘린다", keywords: ["webhook"] };
let place   = { rank: null, nearer: 0 };
let related = true;

const real = await import("../../lib/redis.js");
mock.module("../../lib/redis.js", { namedExports: { ...real, redisClient: redis } });
const db = await import("../../lib/tools/db.js");
mock.module("../../lib/tools/db.js", { namedExports: { ...db, queryWithAgentVector: async () => ({ rows: [FRAGMENT] }) } });
mock.module("../../lib/memory/read/QuestionRank.js", {
  namedExports: { isRelatedToQuestion: async () => related, placeForQuestion: async () => place }
});

const { openQuestions, rememberQuestion } = await import("../../lib/memory/signals/OpenQuestions.js");
const { checkOpenQuestions }              = await import("../../lib/memory/signals/QuestionCheck.js");
const { withQuestionHints }               = await import("../../lib/tools/question-hints.js");
const { finishGuidance, resetGuidance }   = await import("../../lib/tools/guidance.js");

const SESSION = "s1";

/** 도구 하나를 부른 것처럼 안내를 붙여 돌려준다. */
async function respond(tool, args = {}) {
  const call = { tool, args: { _keyId: "k1", ...args }, sessionId: SESSION };
  return (await finishGuidance(call, await withQuestionHints(call, { success: true }, false), false))._meta?.hints ?? [];
}

const ask = (eventId, text, extra = {}) => rememberQuestion(SESSION, { text, _keyId: "k1" }, { _searchEventId: eventId, ...extra });
const notEnough = (eventId, reason) => respond("tool_feedback", { search_event_id: eventId, relevant: true, sufficient: false, insufficiency_reason: reason });
const saveAnswer = () => checkOpenQuestions({ fragmentId: FRAGMENT.id, sessionId: SESSION }, {});

beforeEach(() => {
  data.clear();
  resetGuidance();
  place   = { rank: null, nearer: 0 };
  related = true;
});

describe("저장한 기억이 앞서 못 찾은 질문으로 나오는지", () => {
  it("나오지 않으면 다음 호출에 한 번 알리고, 기존 키워드를 지우지 않는 호출을 예시로 준다", async () => {
    await ask(1, "결제 실패 재시도 간격");
    await notEnough(1, "missing_detail");
    await saveAnswer();
    const [hint] = await respond("remember");
    assert.equal(hint.signal, "stored_not_found");
    assert.equal(hint.example.arguments.id, FRAGMENT.id);
    assert.equal(hint.example.arguments.keywords[0], "webhook");
    assert.match(hint.example.arguments.keywords[1], /^<<.*>>$/);
    assert.deepEqual(await respond("remember"), []);
  });

  it("질문에만 있는 영어 낱말은 어간이 아니라 질문에 쓴 모양으로 알린다", async () => {
    await ask(1, "webhook retries for Caroline");
    await notEnough(1, "not_stored");
    await saveAnswer();
    const [{ suggestion }] = await respond("remember");
    assert.match(suggestion, /retries/);
    assert.match(suggestion, /Caroline/);
  });

  it("앞에 나온 기억들이 새 기억보다 질문에 가까우면 답이 아니므로 알리지 않고 질문도 닫지 않는다", async () => {
    await ask(1, "결제 실패 재시도 간격");
    await notEnough(1, "not_stored");
    place = { rank: 30, nearer: 7 };
    await saveAnswer();
    assert.deepEqual(await respond("remember"), []);
    assert.equal((await openQuestions(SESSION)).length, 1);
  });

  it("앞에 나오면 질문을 닫고 알리지 않는다", async () => {
    await ask(1, "결제 실패 재시도 간격");
    await notEnough(1, "missing_detail");
    place = { rank: 2, nearer: 1 };
    await saveAnswer();
    assert.deepEqual(await openQuestions(SESSION), []);
    assert.deepEqual(await respond("remember"), []);
  });

  it("충분했다고 답한 질문과 다른 키의 질문은 확인하지 않는다", async () => {
    await ask(1, "결제 실패 재시도 간격");
    await respond("tool_feedback", { search_event_id: 1, relevant: true, sufficient: true });
    await rememberQuestion(SESSION, { text: "다른 키의 질문", _keyId: "k2" }, { _searchEventId: 2 });
    await saveAnswer();
    assert.deepEqual(await respond("remember"), []);
  });
});

describe("피드백과 세션 끝의 안내", () => {
  it("일부만 나왔다고 답하면 다음 쪽을 여는 호출을 주고, 질문 글은 되돌려 싣지 않는다", async () => {
    await ask(1, "결제 실패 재시도 간격", { nextCursor: "c-2" });
    const [hint] = await notEnough(1, "too_few");
    assert.equal(hint.example.arguments.cursor, "c-2");
    assert.doesNotMatch(JSON.stringify(hint.example), /결제/);
  });

  it("reflect는 관련 있는 기억이 저장되지 않은 질문만 알린다", async () => {
    await ask(1, "결제 실패 재시도 간격");
    await notEnough(1, "not_stored");
    related = false;
    await saveAnswer();
    assert.deepEqual((await respond("reflect")).map(hint => hint.signal), ["unanswered_questions"]);
  });
});
