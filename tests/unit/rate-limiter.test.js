import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { RateLimiter, DualRateLimiter, InflightLimiter } from "../../lib/rate-limiter.js";

describe("RateLimiter", () => {
  let limiter;

  beforeEach(() => {
    limiter = new RateLimiter({ windowMs: 1000, maxRequests: 3 });
  });

  it("allows requests within limit", () => {
    assert.ok(limiter.allow("1.2.3.4"));
    assert.ok(limiter.allow("1.2.3.4"));
    assert.ok(limiter.allow("1.2.3.4"));
  });

  it("blocks requests exceeding limit", () => {
    limiter.allow("1.2.3.4");
    limiter.allow("1.2.3.4");
    limiter.allow("1.2.3.4");
    assert.strictEqual(limiter.allow("1.2.3.4"), false);
  });

  it("peek은 요청을 기록하지 않고 한 번 더 받을 수 있는지만 알려 준다", () => {
    assert.ok(limiter.peek("9.9.9.9"));
    limiter.allow("9.9.9.9");
    limiter.allow("9.9.9.9");
    assert.ok(limiter.peek("9.9.9.9"));
    assert.ok(limiter.peek("9.9.9.9"));
    limiter.allow("9.9.9.9");
    assert.strictEqual(limiter.peek("9.9.9.9"), false);
  });

  it("isolates different IPs", () => {
    limiter.allow("1.2.3.4");
    limiter.allow("1.2.3.4");
    limiter.allow("1.2.3.4");
    assert.ok(limiter.allow("5.6.7.8"));
  });

  it("resets after window expires", async () => {
    limiter = new RateLimiter({ windowMs: 50, maxRequests: 1 });
    limiter.allow("1.2.3.4");
    assert.strictEqual(limiter.allow("1.2.3.4"), false);
    await new Promise(r => setTimeout(r, 60));
    assert.ok(limiter.allow("1.2.3.4"));
  });

  it("cleanup removes expired entries", async () => {
    limiter = new RateLimiter({ windowMs: 50, maxRequests: 10 });
    limiter.allow("1.2.3.4");
    await new Promise(r => setTimeout(r, 60));
    limiter.cleanup();
    assert.strictEqual(limiter.size, 0);
  });
});

describe("DualRateLimiter", () => {
  let dual;

  beforeEach(() => {
    dual = new DualRateLimiter({ windowMs: 1000, perIp: 2, perKey: 5 });
  });

  it("uses IP limit when no keyId", () => {
    assert.ok(dual.allow("1.2.3.4"));
    assert.ok(dual.allow("1.2.3.4"));
    assert.strictEqual(dual.allow("1.2.3.4"), false);
  });

  it("uses key limit when keyId provided", () => {
    for (let i = 0; i < 5; i++) {
      assert.ok(dual.allow("1.2.3.4", "key-abc"));
    }
    assert.strictEqual(dual.allow("1.2.3.4", "key-abc"), false);
  });

  it("keyId and IP limits are independent", () => {
    dual.allow("1.2.3.4");
    dual.allow("1.2.3.4");
    assert.strictEqual(dual.allow("1.2.3.4"), false);

    assert.ok(dual.allow("1.2.3.4", "key-abc"));
  });

  it("different keyIds have separate limits", () => {
    for (let i = 0; i < 5; i++) {
      dual.allow("1.2.3.4", "key-1");
    }
    assert.strictEqual(dual.allow("1.2.3.4", "key-1"), false);
    assert.ok(dual.allow("1.2.3.4", "key-2"));
  });

  it("cleanup delegates to both sub-limiters", async () => {
    dual = new DualRateLimiter({ windowMs: 50, perIp: 10, perKey: 10 });
    dual.allow("1.2.3.4");
    dual.allow("1.2.3.4", "key-abc");
    assert.strictEqual(dual.size, 2);

    await new Promise(r => setTimeout(r, 60));
    dual.cleanup();
    assert.strictEqual(dual.size, 0);
  });

  it("destroy clears all buckets", () => {
    dual.allow("1.2.3.4");
    dual.allow("1.2.3.4", "key-abc");
    dual.destroy();
    assert.strictEqual(dual.size, 0);
  });
});

describe("버킷 수 상한", () => {
  it("상한에 이르면 새 키를 거부하고 차단 중인 버킷은 그대로 둔다", () => {
    const limiter = new RateLimiter({ windowMs: 60_000, maxRequests: 1, maxKeys: 3 });
    assert.equal(limiter.allow("blocked"), true);
    assert.equal(limiter.allow("blocked"), false);
    assert.equal(limiter.allow("a"), true);
    assert.equal(limiter.allow("b"), true);
    for (let i = 0; i < 50; i++) assert.equal(limiter.allow(`flood-${i}`), false);
    assert.equal(limiter.size, 3);
    assert.equal(limiter.allow("blocked"), false);
  });

  it("창이 지난 버킷은 지우고 새 키를 받는다", async () => {
    const limiter = new RateLimiter({ windowMs: 30, maxRequests: 1, maxKeys: 2 });
    limiter.allow("a");
    limiter.allow("b");
    await new Promise(r => setTimeout(r, 40));
    assert.equal(limiter.allow("c"), true);
    assert.ok(limiter.size <= 2);
  });
});

describe("InflightLimiter", () => {
  it("키별 동시 진행 수를 넘으면 거부하고, 돌려준 자리는 다시 쓸 수 있다", () => {
    const gate     = new InflightLimiter({ perKey: 2 });
    const first    = gate.acquire("ip:1");
    const second   = gate.acquire("ip:1");
    assert.ok(first && second);
    assert.equal(gate.acquire("ip:1"), null);
    assert.ok(gate.acquire("ip:2"));
    first();
    first();
    assert.ok(gate.acquire("ip:1"));
  });

  it("진행 중인 항목이 없으면 맵에서 지운다", () => {
    const gate    = new InflightLimiter({ perKey: 1 });
    const release = gate.acquire("ip:1");
    release();
    assert.equal(gate.size, 0);
  });
});
