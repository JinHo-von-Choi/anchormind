/**
 * Unit tests: LLM dispatcher chain deadline.
 */

import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";

const calls = [];
/** 실제 시계 대신 쓰는 시각. 시험 부하와 관계없이 남은 시간이 일정하게 계산된다. */
let fakeNow = 0;

class MockProvider {
  constructor(config) {
    this.name   = config.provider;
    this.config = config;
  }

  async isAvailable() {
    return true;
  }

  async callJson(_prompt, options) {
    calls.push({ name: this.name, timeoutMs: options.timeoutMs });
    if (this.name === "primary") {
      fakeNow += 50;
      throw new Error("primary failed");
    }
    return { ok: true, provider: this.name };
  }
}

mock.module("../../lib/config.js", {
  namedExports: {
    LLM_TOKEN_BUDGET_INPUT: null, LLM_TOKEN_BUDGET_OUTPUT: null, LLM_TOKEN_BUDGET_WINDOW_SEC: 60,
    LLM_PRIMARY         : "primary",
    LLM_FALLBACKS      : [
      { provider: "primary", timeoutMs: 70 },
      { provider: "fallback", timeoutMs: 70 }
    ],
    LLM_PROVIDER_TIMEOUT_MS : 60_000,
    LLM_PROVIDER_TIMEOUT_CONFIGURED: false,
    LLM_CHAIN_TIMEOUT_MS    : 80,
    LLM_CONCURRENCY_ENABLED : false,
    LLM_CONCURRENCY_WAIT_MS : 30_000,
    getConcurrencyLimit     : () => 1,
    egressPolicyEnabled     : () => false,
    egressUnknownKeyMode    : () => "configured",
    EGRESS_LOCAL_HOSTS      : []
  }
});

mock.module("../../lib/llm/registry.js", {
  namedExports: {
    createProvider: (config) => new MockProvider(config)
  }
});

mock.module("../../lib/logger.js", {
  namedExports: {
    logWarn        : () => {},
    REDACT_PATTERNS: [],
    redactString   : (value) => value
  }
});

const { llmJson } = await import("../../lib/llm/index.js");

describe("llmJson chain deadline", () => {
  it("fallback provider timeout을 남은 chain deadline 이하로 줄인다", async () => {
    calls.length = 0;
    fakeNow = 1_000;
    const realNow = Date.now;
    Date.now = () => fakeNow;

    let result;
    try {
      result = await llmJson("test");
    } finally {
      Date.now = realNow;
    }

    assert.deepEqual(result, { ok: true, provider: "fallback" });
    assert.equal(calls[0].name, "primary");
    assert.equal(calls[0].timeoutMs, 70);
    assert.equal(calls[1].name, "fallback");
    assert.equal(calls[1].timeoutMs, 30);
  });
});
