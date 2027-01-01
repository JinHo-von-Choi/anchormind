/**
 * 관리 콘솔 그래프용 시계열 버퍼 시험
 *
 * 작성자: 최진호
 * 작성일: 2026-04-20
 * 수정일: 2027-01-02
 */

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

const { buildMetricsSummary, resetMetricsState, _injectSample } = await import("../../lib/admin/admin-metrics.js");

const summary = async () => (await buildMetricsSummary({ include: ["timeseries"] })).timeseries;

beforeEach(resetMetricsState);

describe("시계열 버퍼", () => {
  it("5초 간격 표본을 30분치 보관하고 넘치면 오래된 것부터 버린다", async () => {
    for (let i = 0; i <= 360; i++) _injectSample("httpRps", i);
    const { httpRps, activeSessions } = await summary();
    assert.equal(httpRps.length, 360);
    assert.equal(httpRps[0].value, 1);
    assert.ok(!Number.isNaN(Date.parse(httpRps[0].ts)));
    assert.deepEqual(activeSessions, []);
  });

  it("돌려준 배열을 고쳐도 버퍼는 그대로다", async () => {
    _injectSample("httpRps", 1);
    (await summary()).httpRps.push({ ts: "x", value: 9 });
    assert.equal((await buildMetricsSummary({ windowSec: 60, include: ["timeseries"] })).timeseries.httpRps.length, 1);
  });
});
