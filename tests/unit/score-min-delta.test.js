/**
 * 재기록 최소 변화량 설정 단위 시험
 *
 * 작성자: 최진호
 * 작성일: 2026-10-03
 */
import { describe, it, mock, beforeEach, afterEach } from "node:test";
import assert                                         from "node:assert/strict";

const warnings = [];
mock.module("../../lib/logger.js", {
  exports: {
    logWarn : (message) => { warnings.push(message); },
    logInfo : () => {},
    logError: () => {},
    logDebug: () => {}
  }
});

const { changedRowsSpec, minDeltaFromEnv } = await import("../../lib/memory/consolidate/idOrderedUpdate.js");
const { scoreMinDeltaEnv }                 = await import("../../lib/config.js");
const { decayUpdateSpec, decayedImportanceSql } = await import("../../lib/memory/consolidate/FragmentGC.js");

beforeEach(() => { warnings.length = 0; });
afterEach(() => {
  delete process.env.MEMENTO_DECAY_MIN_DELTA;
  delete process.env.MEMENTO_UTILITY_MIN_DELTA;
});

describe("minDeltaFromEnv", () => {
  it("미설정, 빈 값, 음수, 숫자가 아닌 값은 기본값 0.01이고 0은 0이다", () => {
    assert.equal(minDeltaFromEnv("MEMENTO_DECAY_MIN_DELTA"), 0.01);
    for (const v of ["-0.1", "abc", ""]) {
      process.env.MEMENTO_DECAY_MIN_DELTA = v;
      assert.equal(minDeltaFromEnv("MEMENTO_DECAY_MIN_DELTA"), 0.01, v);
    }
    process.env.MEMENTO_DECAY_MIN_DELTA = "0";
    assert.equal(minDeltaFromEnv("MEMENTO_DECAY_MIN_DELTA"), 0);
  });

  it("양수는 그대로, 1을 넘으면 1이다", () => {
    process.env.MEMENTO_DECAY_MIN_DELTA = "0.01";
    assert.equal(minDeltaFromEnv("MEMENTO_DECAY_MIN_DELTA"), 0.01);
    process.env.MEMENTO_DECAY_MIN_DELTA = "5";
    assert.equal(minDeltaFromEnv("MEMENTO_DECAY_MIN_DELTA"), 1);
  });

  it("양의 무한대는 1로 제한하고 음의 무한대와 NaN은 기본값이다", () => {
    for (const v of ["1e400", "Infinity", "+Infinity"]) {
      process.env.MEMENTO_DECAY_MIN_DELTA = v;
      assert.equal(minDeltaFromEnv("MEMENTO_DECAY_MIN_DELTA"), 1, v);
    }
    for (const v of ["-1e400", "-Infinity", "NaN"]) {
      process.env.MEMENTO_DECAY_MIN_DELTA = v;
      assert.equal(minDeltaFromEnv("MEMENTO_DECAY_MIN_DELTA"), 0.01, v);
    }
  });

  it("값을 바꿀 때만 경고를 한 번 남긴다", () => {
    for (const v of [undefined, "", "0", "0.01", "1"]) {
      if (v === undefined) delete process.env.MEMENTO_DECAY_MIN_DELTA;
      else process.env.MEMENTO_DECAY_MIN_DELTA = v;
      minDeltaFromEnv("MEMENTO_DECAY_MIN_DELTA");
    }
    assert.equal(warnings.length, 0);

    for (const v of ["abc", "-0.1", "5"]) {
      warnings.length = 0;
      process.env.MEMENTO_DECAY_MIN_DELTA = v;
      minDeltaFromEnv("MEMENTO_DECAY_MIN_DELTA");
      assert.equal(warnings.length, 1, v);
      assert.match(warnings[0], /MEMENTO_DECAY_MIN_DELTA/);
    }
  });

  it("지원하지 않는 환경 변수 이름은 거부한다", () => {
    assert.throws(() => scoreMinDeltaEnv("PATH"), RangeError);
    assert.throws(() => minDeltaFromEnv("MEMENTO_SCORE_UPDATE_BATCH"), RangeError);
  });
});

describe("changedRowsSpec", () => {
  const spec = { stored: "utility_score", computed: "EXPR", minDeltaEnv: "MEMENTO_UTILITY_MIN_DELTA" };

  it("0이면 real 비교 조건이고 매개변수가 없다", () => {
    process.env.MEMENTO_UTILITY_MIN_DELTA = "0";
    assert.deepEqual(changedRowsSpec(spec), {
      where : "utility_score IS DISTINCT FROM (EXPR)::real",
      params: []
    });
  });

  it("설정되면 NULL 또는 real 기준 차이 초과 조건이고 최소 변화량이 $4다", () => {
    process.env.MEMENTO_UTILITY_MIN_DELTA = "0.01";
    assert.deepEqual(changedRowsSpec(spec), {
      where : "utility_score IS NULL OR ABS(utility_score - (EXPR)::real) > $4::real",
      params: [0.01]
    });
  });

  it("1e-7 미만의 작은 값도 같은 real 비교 형태를 쓴다", () => {
    process.env.MEMENTO_UTILITY_MIN_DELTA = "1e-9";
    const { where, params } = changedRowsSpec(spec);
    assert.deepEqual(params, [1e-9]);
    assert.match(where, /\(EXPR\)::real\) > \$4::real$/);
  });
});

describe("decayUpdateSpec", () => {
  const PLAIN = "ttl_tier != 'permanent' AND is_anchor = FALSE";

  it("최소 변화량이 0이면 조건은 대상 전체이고 매개변수가 없다", () => {
    const { where, params, set } = decayUpdateSpec(0);
    assert.equal(where, PLAIN);
    assert.deepEqual(params, []);
    assert.equal(set, `importance = ${decayedImportanceSql("$3::timestamptz", "f")}, last_decay_at = $3::timestamptz`);
  });

  it("양수이면 감쇠 계산식을 real로 바꿔 $4::real과 비교하고 최소 변화량을 매개변수로 싣는다", () => {
    const { where, params } = decayUpdateSpec(0.01);
    const computed = decayedImportanceSql("$3::timestamptz");
    assert.ok(where.startsWith(PLAIN), where);
    assert.ok(where.includes(`ABS((${computed})::real - importance) >= $4::real`), where);
    assert.match(where, /last_decay_at IS NULL/);
    assert.match(where, /last_decay_at < \$3::timestamptz - INTERVAL '24 hours'/);
    assert.deepEqual(params, [0.01]);
  });

  it("대입절은 최소 변화량과 무관하다", () => {
    assert.equal(decayUpdateSpec(0.5).set, decayUpdateSpec(0).set);
  });
});
