/**
 * Legacy SSE 세션 생성 경로의 IP 기준 제한 단위 시험.
 * 실제 처리기와 DualRateLimiter를 사용하고 인증 계층만 대체한다.
 * server.js는 import 시 바로 기동하므로 호출부 연결은 소스로 확인한다.
 *
 * 작성자: 최진호
 * 작성일: 2026-10-03
 */
import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";

process.env.DOTENV_CONFIG_PATH      ??= ".env.test";
process.env.MEMENTO_METRICS_DEFAULT ??= "off";
process.env.REDIS_ENABLED           ??= "false";
process.env.CACHE_ENABLED           ??= "false";
/** 쿼리 키를 받는 설정에서 틀린 키의 401과 한도 초과의 429를 본다. */
process.env.MEMENTO_SSE_QUERY_KEY     = "allow";

const realAuth = await import("../../lib/auth.js");
mock.module("../../lib/auth.js", {
  namedExports: { ...realAuth, validateAuthentication: async () => ({ valid: false }) }
});

const { handleLegacySseGet }   = await import("../../lib/handlers/sse-handler.js");
const { register }             = await import("../../lib/metrics.js");
const { default: logger }      = await import("../../lib/logger.js");
const { DualRateLimiter }      = await import("../../lib/rate-limiter.js");
const { RATE_LIMIT_WINDOW_MS } = await import("../../lib/config.js");

const SRC = readFileSync(path.resolve(import.meta.dirname, "../../lib/server-main.js"), "utf8");

const LIMIT = 3;

let server;
let base;
let limiter;

before(async () => {
  limiter = new DualRateLimiter({ windowMs: 60_000, perIp: LIMIT, perKey: 100 });
  server  = http.createServer((req, res) => { handleLegacySseGet(req, res, limiter); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  limiter.destroy();
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
});

describe("GET /sse IP 기준 제한", () => {
  it("한도 안의 잘못된 키 요청은 401, 한도를 넘으면 429와 Retry-After를 반환한다", async () => {
    const statuses = [];
    let last;
    for (let i = 0; i < LIMIT + 2; i++) {
      last = await fetch(`${base}/sse?accessKey=wrong`);
      statuses.push(last.status);
      await last.text();
    }
    assert.deepEqual(statuses, [401, 401, 401, 429, 429]);
    assert.equal(last.headers.get("retry-after"), String(Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)));
  });

  it("429마다 mcp_sse_rate_limited_total이 1씩 늘고 응답 본문과 상태는 그대로다", async (t) => {
    const counter = async () => (await register.getSingleMetric("mcp_sse_rate_limited_total").get()).values[0]?.value ?? 0;
    const local   = new DualRateLimiter({ windowMs: 60_000, perIp: 1, perKey: 100 });
    const srv     = http.createServer((req, res) => { handleLegacySseGet(req, res, local); });
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const url     = `http://127.0.0.1:${srv.address().port}/sse?accessKey=wrong`;
    const all     = [];
    const logged  = () => all.filter((line) => /rate limit/.test(line));
    const warn    = t.mock.method(logger, "warn", (...args) => { all.push(JSON.stringify(args)); return logger; });
    const headers = { "x-forwarded-for": "203.0.113.77", "user-agent": "marker-agent-7" };
    try {
      const startCount = await counter();
      const first      = await fetch(url, { headers });
      await first.text();
      assert.equal(first.status, 401);
      assert.equal(await counter(), startCount);
      assert.equal(logged().length, 0);

      for (let i = 1; i <= 2; i++) {
        const res = await fetch(url, { headers });
        assert.equal(res.status, 429);
        assert.equal(await res.text(), "Too Many Requests");
        assert.equal(await counter(), startCount + i);
        assert.equal(logged().length, i);
      }
      for (const line of all) {
        assert.doesNotMatch(line, /203\.0\.113\.77|127\.0\.0\.1|marker-agent-7|accessKey|wrong/);
      }
    } finally {
      warn.mock.restore();
      local.destroy();
      srv.closeAllConnections();
      await new Promise((resolve) => srv.close(resolve));
    }
  });

  it("limiter를 넘기지 않으면 제한 없이 기존 인증 판정만 수행한다", async () => {
    const bare = http.createServer((req, res) => { handleLegacySseGet(req, res); });
    await new Promise((resolve) => bare.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${bare.address().port}/sse?accessKey=wrong`;
    try {
      for (let i = 0; i < LIMIT + 2; i++) {
        const res = await fetch(url);
        await res.text();
        assert.equal(res.status, 401);
      }
    } finally {
      bare.closeAllConnections();
      await new Promise((resolve) => bare.close(resolve));
    }
  });

  it("server.js의 GET /sse 분기는 rateLimiter를 처리기에 전달한다", () => {
    assert.match(SRC, /handleLegacySseGet\(req, res, rateLimiter\)/);
  });
});
