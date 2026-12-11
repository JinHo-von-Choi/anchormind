/**
 * admin.js -- Overview 렌더러 단위 테스트
 *
 * 작성자: 최진호
 * 작성일: 2026-03-26
 * 수정일: 2026-04-19 (ESM 모듈 직접 import 방식으로 전환)
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { setupDom, flatQuery } from "./admin-test-helper.js";

/* DOM mock을 모듈 import 전에 주입 */
setupDom();

const {
  renderOverviewCards,
  renderHealthPanel,
  renderTimeline,
  renderRiskPanel,
  renderQuickActions,
  renderLatencyIndex,
  renderQualityCoverage,
  renderTopTopics
} = await import("../../assets/admin/modules/overview.js");

const { fmtBytes } = await import("../../assets/admin/modules/format.js");

describe("renderOverviewCards", () => {
  test("stats=null이면 loading-spinner 반환", () => {
    const el = renderOverviewCards(null);
    assert.ok(el.className.includes("loading-spinner"));
  });

  test("7개 KPI 카드 생성 (glass-panel), 도구 호출 수 포함", () => {
    const stats = { fragments: 100, sessions: 5, apiCallsToday: 42, toolCallsToday: 7, activeKeys: 3, system: { dbSizeBytes: 1048576 }, redis: "connected" };
    const grid = renderOverviewCards(stats);
    assert.equal(grid.className, "grid grid-cols-1 md:grid-cols-4 lg:grid-cols-7 gap-4 mb-8");
    const cards = grid.querySelectorAll(".glass-panel");
    assert.equal(cards.length, 7);
  });

  test("저장 용량 카드는 스키마 크기를 크게, DB 전체 크기를 아래 줄에 보이고, 스키마 크기가 없으면 DB 크기를 보인다", () => {
    const storage = (system) => [...renderOverviewCards({ system }).children].find(c => c.dataset.kpi === "저장 용량" || c.dataset.kpi === "DB 크기");
    const withSchema = storage({ dbSizeBytes: 67 * 1024 ** 3, schemaSizeBytes: 4 * 1024 ** 3 });
    assert.equal(withSchema.dataset.kpi, "저장 용량");
    assert.equal(withSchema.querySelector(".metric-label").textContent, fmtBytes(4 * 1024 ** 3));
    assert.equal(flatQuery(withSchema, ".text-primary").find(el => el.className.includes("mt-2")).textContent, `DB 전체 ${fmtBytes(67 * 1024 ** 3)}`);
    const olderServer = storage({ dbSizeBytes: 67 * 1024 ** 3 });
    assert.equal(olderServer.dataset.kpi, "DB 크기");
    assert.equal(olderServer.querySelector(".metric-label").textContent, fmtBytes(67 * 1024 ** 3));
  });

  test("KPI 카드에 ghost icon wrapper (opacity-10) 존재", () => {
    const stats = { fragments: 50, sessions: 2, apiCallsToday: 10, activeKeys: 1, system: {}, redis: "connected" };
    const grid = renderOverviewCards(stats);
    const card = grid.children[0];
    const ghost = card.querySelector(".opacity-10");
    assert.ok(ghost, "ghost icon wrapper 존재");
  });

  test("KPI 카드에 metric-label 클래스 존재", () => {
    const stats = { fragments: 50, sessions: 2, apiCallsToday: 10, activeKeys: 1, system: {}, redis: "connected" };
    const grid = renderOverviewCards(stats);
    const card = grid.children[0];
    assert.ok(card.querySelector(".metric-label"), "metric-label 클래스 존재");
  });

  test("KPI 카드에 trend line 존재", () => {
    const stats = { fragments: 50, sessions: 2, apiCallsToday: 10, activeKeys: 1, system: {}, redis: "connected" };
    const grid = renderOverviewCards(stats);
    const card = grid.children[0];
    const trend = flatQuery(card, ".text-primary").find(el => el.className.includes("mt-2"));
    assert.ok(trend, "trend 라인 존재");
  });
});

describe("renderHealthPanel", () => {
  test("stats=null이면 null 반환", () => {
    assert.equal(renderHealthPanel(null), null);
  });

  test("glass-panel + overflow-hidden", () => {
    const stats = { system: { cpu: 30, memory: 55, disk: 10 }, uptime: "5d 3h", db: "connected", redis: "connected", nodeVersion: "v20" };
    const panel = renderHealthPanel(stats);
    assert.ok(panel.className.includes("glass-panel"));
    assert.ok(panel.className.includes("overflow-hidden"));
  });

  test("헤더에 SYSTEM_HEALTH_MONITOR 제목", () => {
    const stats = { system: {}, uptime: "--" };
    const panel = renderHealthPanel(stats);
    const headers = flatQuery(panel, "h2");
    const found = headers.find(h => h.textContent === "SYSTEM_HEALTH_MONITOR");
    assert.ok(found, "SYSTEM_HEALTH_MONITOR h2 존재");
  });

  test("pulsing-glow dot 존재", () => {
    const stats = { system: {}, uptime: "--" };
    const panel = renderHealthPanel(stats);
    assert.ok(panel.querySelector(".pulsing-glow"), "pulsing-glow dot 존재");
  });

  test("3개 meter bar 렌더링", () => {
    const stats = { system: { cpu: 20, memory: 40, disk: 15 } };
    const panel = renderHealthPanel(stats);
    const meters = panel.querySelectorAll(".space-y-2");
    assert.equal(meters.length, 3);
  });

  test("SYSTEM UPTIME 값 표시", () => {
    const stats = { system: {}, uptime: "5d 3h" };
    const panel = renderHealthPanel(stats);
    const all = [];
    function walk(n) { all.push(n); (n.children ?? []).forEach(walk); }
    walk(panel);
    assert.ok(all.some(n => n.textContent === "5d 3h"));
  });
});

describe("renderTimeline", () => {
  test("activities 없으면 빈 상태 표시", () => {
    const panel = renderTimeline([]);
    const all = [];
    function walk(n) { all.push(n); (n.children ?? []).forEach(walk); }
    walk(panel);
    assert.ok(all.some(n => n.textContent === "활동 없음"));
  });

  test("glass-panel 클래스 사용", () => {
    const panel = renderTimeline([]);
    assert.ok(panel.className.includes("glass-panel"));
  });

  test("Memory Activity Timeline 헤더", () => {
    const panel = renderTimeline([]);
    const headers = flatQuery(panel, "h2");
    assert.ok(headers.some(h => h.textContent === "Memory Activity Timeline"));
  });

  test("activity row에 divide-y container", () => {
    const activities = [{ topic: "test", type: "fact", agent_id: "claude", created_at: new Date().toISOString() }];
    const panel = renderTimeline(activities);
    const divider = panel.querySelector(".divide-white\\/5");
    assert.ok(divider, "divide-y container 존재");
  });
});

describe("renderRiskPanel", () => {
  test("glass-panel 클래스 사용", () => {
    const panel = renderRiskPanel({});
    assert.ok(panel.className.includes("glass-panel"));
  });

  test("error item with bg-error-container/10", () => {
    const panel = renderRiskPanel({ queues: { embeddingBacklog: 5 } });
    const errItem = panel.querySelector(".bg-error-container\\/10");
    assert.ok(errItem, "error container 존재");
  });

  test("normal items with bg-surface-container", () => {
    const panel = renderRiskPanel({});
    const normals = panel.querySelectorAll(".bg-surface-container");
    assert.ok(normals.length >= 1, "최소 1개 normal item (Quality Pending)");
  });
});

describe("renderQuickActions", () => {
  test("glass-panel 플랫 패널", () => {
    const panel = renderQuickActions();
    assert.ok(panel.className.includes("glass-panel"));
    assert.ok(!panel.className.includes("bg-gradient-to-br"));
  });

  test("4개 버튼 렌더링", () => {
    const panel = renderQuickActions();
    const buttons = flatQuery(panel, "button");
    assert.equal(buttons.length, 4);
  });
});

describe("renderLatencyIndex", () => {
  test("glass-panel wrapper", () => {
    const panel = renderLatencyIndex();
    assert.ok(panel.className.includes("glass-panel"));
  });
});

describe("renderQualityCoverage", () => {
  test("glass-panel + flex layout", () => {
    const panel = renderQualityCoverage();
    assert.ok(panel.className.includes("glass-panel"));
    assert.ok(panel.className.includes("flex"));
  });
});

describe("renderTopTopics", () => {
  test("glass-panel wrapper", () => {
    const panel = renderTopTopics({});
    assert.ok(panel.className.includes("glass-panel"));
  });
});

describe("fmtBytes", () => {
  test("null -> '-'", () => {
    assert.equal(fmtBytes(null), "-");
  });

  test("1048576 -> '1.0 MB'", () => {
    assert.equal(fmtBytes(1048576), "1.0 MB");
  });

  test("1024 -> '1.0 KB'", () => {
    assert.equal(fmtBytes(1024), "1.0 KB");
  });
});
