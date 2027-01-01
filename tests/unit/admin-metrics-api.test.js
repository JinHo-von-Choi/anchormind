/**
 * 관리 콘솔 메트릭 요약(buildMetricsSummary) 시험
 *
 * 작성자: 최진호
 * 작성일: 2026-04-20
 * 수정일: 2027-01-02
 */

import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";

const metrics = await import("../../lib/metrics.js");
const { buildMetricsSummary, resetMetricsState } = await import("../../lib/admin/admin-metrics.js");

const MINUTE = 60_000;

/** 캐시가 지나가게 시계를 옮기고 요약을 읽는다. */
async function cardsAfter(ms, opts = {}) {
  mock.timers.tick(ms);
  return (await buildMetricsSummary({ include: ["cards"], ...opts })).cards;
}

beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-01T00:00:00Z") });
  metrics.register.resetMetrics();
  resetMetricsState();
});
afterEach(() => { mock.timers.reset(); });

describe("최근 발생 건수", () => {
  it("창 안에서 늘어난 건수를 세고, 화면을 자주 열어도 값이 달라지지 않는다", async () => {
    metrics.recordAuthDenied("invalid_key");
    metrics.recordAuthDenied("invalid_key");
    assert.equal((await cardsAfter(MINUTE)).authDeniedRate5m, 2);
    assert.equal((await cardsAfter(MINUTE)).authDeniedRate5m, 2);
    metrics.recordAuthDenied("invalid_key");
    assert.equal((await cardsAfter(MINUTE)).authDeniedRate5m, 3);
  });

  it("창이 지나면 0으로 돌아가고 1시간 지표에는 남는다", async () => {
    metrics.recordAuthDenied("invalid_key");
    metrics.oauthTokensIssued.inc({ grant_type: "refresh_token" });
    await cardsAfter(MINUTE);
    const cards = await cardsAfter(6 * MINUTE);
    assert.equal(cards.authDeniedRate5m, 0);
    assert.equal(cards.oauthTokensIssuedRate1h, 1);
    await cardsAfter(30 * MINUTE);
    assert.equal((await cardsAfter(40 * MINUTE)).oauthTokensIssuedRate1h, 0);
  });

  it("실패한 도구 호출을 도구 오류로 센다", async () => {
    metrics.recordToolExecution("recall", true, 0.01);
    metrics.recordToolExecution("recall", false, 0.01);
    assert.equal((await cardsAfter(MINUTE)).toolErrorRate5m, 1);
  });
});

describe("표와 캐시", () => {
  it("오류의 마지막 발생 시각은 요청한 시각이 아니라 오류가 난 시각이다", async () => {
    metrics.recordError("tools/call", -32602);
    mock.timers.tick(10 * MINUTE);
    const { errors } = await buildMetricsSummary({ include: ["errors"] });
    assert.deepEqual(errors, [{ error_type: "tools/call_-32602", count: 1, last_seen: "2027-01-01T00:00:00.000Z" }]);
  });

  it("도구 표에 호출 수, 성공 비율, P95가 나온다", async () => {
    for (let i = 0; i < 3; i++) metrics.recordToolExecution("remember", i > 0, 0.03);
    const { tools } = await buildMetricsSummary({ include: ["tools"] });
    assert.equal(tools.length, 1);
    assert.equal(tools[0].total_calls, 3);
    assert.equal(tools[0].success_rate, 0.667);
    assert.ok(tools[0].p95_ms >= 10 && tools[0].p95_ms <= 100, `p95=${tools[0].p95_ms}`);
  });

  it("10초 안에 섹션이나 창이 다른 요청이 오면 그 요청에 맞는 본문을 준다", async () => {
    const first = await buildMetricsSummary({ windowSec: 300, include: ["cards"] });
    assert.equal(await buildMetricsSummary({ windowSec: 300, include: ["cards"] }), first);
    const other = await buildMetricsSummary({ windowSec: 60, include: ["timeseries"] });
    assert.equal(other.window_sec, 60);
    assert.deepEqual(Object.keys(other.timeseries), ["httpRps", "toolLatencyP95", "activeSessions"]);
    assert.ok(!("cards" in other));
  });

  it("windowSec은 1초에서 1시간 사이로 맞춘다", async () => {
    assert.equal((await buildMetricsSummary({ windowSec: 999_999, include: [] })).window_sec, 3600);
    assert.equal((await buildMetricsSummary({ windowSec: -5, include: [] })).window_sec, 1);
  });
});
