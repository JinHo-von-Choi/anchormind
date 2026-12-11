/**
 * 인증 실패와 잔액 부족을 받은 LLM 제공자는 실패 횟수와 관계없이 바로 회로가 열린다.
 * 다른 실패는 지금처럼 임계값(LLM_CB_FAILURE_THRESHOLD)까지 센다.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { LlmProvider } from "../../lib/llm/LlmProvider.js";
import { circuitBreaker } from "../../lib/llm/util/circuit-breaker.js";

class StubProvider extends LlmProvider {
  constructor(name) {
    super({ name });
  }
}

describe("LlmProvider.recordFailure 상태 코드별 회로", () => {
  for (const status of [401, 402, 403]) {
    it(`HTTP ${status} 한 번이면 회로가 열린다`, async () => {
      const provider = new StubProvider(`auth-open-${status}`);
      await provider.recordFailure({ status });
      assert.equal(await circuitBreaker.isOpen(provider.name), true);
      await circuitBreaker.reset(provider.name);
    });
  }

  it("HTTP 500 한 번으로는 회로가 열리지 않는다", async () => {
    const provider = new StubProvider("auth-open-500");
    await provider.recordFailure({ status: 500 });
    assert.equal(await circuitBreaker.isOpen(provider.name), false);
    await circuitBreaker.reset(provider.name);
  });
});
