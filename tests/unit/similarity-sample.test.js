/**
 * SimilaritySample: 유사도 기준
 *
 * 무관한 글끼리도 유사도가 높은 모델에서 관련 글과 무관한 글의 순위용 유사도가 갈리는지, 파편끼리 비교하는 기준이 무관한
 * 쌍의 유사도 위로 올라가는지, 표본이 모자란 범위에서는 정해 둔 값을 쓰는지 본다.
 */

import { beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  SAMPLE_MIN, bandFromSample, buildSample, pairP99, resetSimilaritySamples, similaritySample
} from "../../lib/memory/read/SimilaritySample.js";
import { rankingSimilarity } from "../../lib/memory/read/SemanticThresholds.js";
import { widenToTop } from "../../lib/memory/read/RankSimilarity.js";

const DIMS = 64;

/** 재현되는 의사 난수(-1~1) */
function noise(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return (s / 2147483648) * 2 - 1;
  };
}

/** 공통 성분이 커서 어느 두 글이든 유사도가 0.8을 넘는 벡터 */
function crowded(seed) {
  const next = noise(seed);
  return Array.from({ length: DIMS }, () => 1 + next() * 0.7);
}

const cosine = (a, b) => {
  const dot = (x, y) => x.reduce((sum, v, i) => sum + v * y[i], 0);
  return dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b));
};

describe("유사도 기준", () => {
  beforeEach(resetSimilaritySamples);

  test("무관한 글끼리 유사도가 높은 모델에서도 관련 글은 1 가까이, 무관한 글은 0 가까이로 편다", () => {
    const stored    = Array.from({ length: 100 }, (_, i) => crowded(i + 1));
    const query     = crowded(5001);
    const related   = query.map((v, i) => v * 0.8 + crowded(7001)[i] * 0.2);
    const unrelated = crowded(9001);
    const band      = bandFromSample(query, buildSample(stored));

    assert.ok(cosine(query, unrelated) > 0.8, "원값으로는 무관한 글도 0.8을 넘는다");
    assert.ok(rankingSimilarity(cosine(query, related), band) > 0.9);
    assert.ok(rankingSimilarity(cosine(query, unrelated), band) < 0.5);
  });

  test("관련 파편 여러 건이 구간을 넘는 질의에서도 유사도가 높은 파편이 더 높은 값을 받는다", () => {
    const found = [{ similarity: 0.62 }, { _rankSimilarity: 0.74 }, { similarity: 0.68 }];
    const band  = widenToTop([0.38, 0.58], found);
    const terms = [0.62, 0.68, 0.74].map(cos => rankingSimilarity(cos, band));
    assert.ok(terms[0] < terms[1] && terms[1] < terms[2], `값 ${terms.join(", ")}`);
  });

  test("파편끼리 비교하는 기준이 무관한 쌍의 유사도 위로 올라간다", () => {
    assert.ok(pairP99(buildSample(Array.from({ length: 60 }, (_, i) => crowded(i + 1)))) > 0.8);
  });

  test("표본이 모자라거나 차원이 다르면 구간을 구하지 않는다", () => {
    assert.equal(buildSample(Array.from({ length: SAMPLE_MIN - 1 }, (_, i) => crowded(i + 1))), null);
    assert.equal(bandFromSample([1, 0], buildSample(Array.from({ length: SAMPLE_MIN }, (_, i) => crowded(i + 1)))), null);
  });

  test("파편이 모자라 표본이 없던 키도 파편이 늘면 곧 표본을 쓴다", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    assert.equal(await similaritySample({ keyId: "new" }, async () => null), null);
    t.mock.timers.tick(10_000);
    const grown = { vectors: { length: SAMPLE_MIN } };
    assert.equal(await similaritySample({ keyId: "new" }, async () => grown), grown);
  });

  test("키가 다르면 표본을 나눠 쓰고, 조회가 실패해도 던지지 않는다", async () => {
    const asked = [];
    const load  = async scope => { asked.push(scope.keyId); return { owner: scope.keyId, vectors: { length: 100 } }; };
    assert.equal((await similaritySample({ keyId: "a" }, load)).owner, "a");
    assert.equal((await similaritySample({ keyId: "b" }, load)).owner, "b");
    assert.equal((await similaritySample({ keyId: "a" }, load)).owner, "a");
    assert.deepEqual(asked, ["a", "b"]);
    assert.equal(await similaritySample({ keyId: "c" }, async () => { throw new Error("연결 끊김"); }), null);
  });
});
