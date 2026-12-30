/**
 * Unit tests: split-child quality gate + importance clamp (pure).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isAcceptableSplitChild, clampChildImportance, splitLoss } from "../../lib/memory/consolidate/split-gate.js";

describe("isAcceptableSplitChild", () => {
  it("rejects empty / whitespace", () => {
    assert.equal(isAcceptableSplitChild("", "fact"), false);
    assert.equal(isAcceptableSplitChild("   ", "fact"), false);
  });

  it("rejects text shorter than 20 chars", () => {
    assert.equal(isAcceptableSplitChild("짧은 사실이다", "fact"), false);
  });

  it("rejects pronoun-led fragments", () => {
    assert.equal(isAcceptableSplitChild("이 설정은 포트 6379를 사용하며 안정적으로 동작한다", "fact"), false);
    assert.equal(isAcceptableSplitChild("그 모듈은 nginx 리버스 프록시 뒤에서 동작한다", "fact"), false);
    assert.equal(isAcceptableSplitChild("해당 값은 환경 변수로 주입되어 컨테이너에 전달된다", "fact"), false);
    assert.equal(isAcceptableSplitChild("이로 인해 빌드가 실패하고 배포가 중단되는 문제가 생겼다", "error"), false);
  });

  it("rejects CJK-mixed / encoding-broken text (e.g. 候補 leaking into Korean)", () => {
    assert.equal(isAcceptableSplitChild("Redis는 候補 메모리 기반 저장소로 동작하고 TTL을 지원한다", "fact"), false);
    assert.equal(isAcceptableSplitChild("서버는 � 손상된 인코딩을 포함하여 응답을 반환한다 한다", "fact"), false);
  });

  it("accepts a clean self-contained Korean fact >= 20 chars", () => {
    assert.equal(isAcceptableSplitChild("Redis는 포트 6379로 동작하는 메모리 기반 저장소다", "fact"), true);
  });
});

describe("clampChildImportance", () => {
  it("caps child importance at parent * 0.7", () => {
    assert.equal(clampChildImportance(0.8, "procedure"), 0.56);
  });

  it("blocks fact children below 0.4 by returning null", () => {
    assert.equal(clampChildImportance(0.5, "fact"), null); // 0.5*0.7=0.35 < 0.4
  });

  it("allows non-fact child below 0.4", () => {
    assert.equal(clampChildImportance(0.5, "procedure"), 0.35);
  });
});

describe("splitLoss: 나누면서 잃은 것", () => {
  const lossOf = (parent, children) => splitLoss(parent, children)?.reason ?? null;

  it("파일 이름과 함수 이름이 사라지면 잃은 것으로 본다", () => {
    assert.equal(lossOf("설정은 lib/config/ports.js에서 읽는다", ["설정은 설정 파일에서 읽는다"]), "identifier_loss");
    assert.equal(lossOf("handleToolsCall이 인자를 점검한다", ["요청 처리기가 인자를 점검한다"]), "identifier_loss");
    assert.equal(lossOf("파일 이름은 port.js다", ["파일 이름은 export.js다"]), "identifier_loss");
  });

  it("금지와 부정이 사라지면 잃은 것으로 본다", () => {
    assert.equal(lossOf("운영에서는 재시작을 하지 않는다", ["운영에서 재시작을 한다"]), "negation_loss");
  });

  it("날짜와 두 낱말을 나란히 적은 것은 이름으로 보지 않는다", () => {
    assert.equal(lossOf("2023/02/26에 and/or 조건을 정했다", ["2023년 02월 26일에 두 조건을 정했다"]), null);
  });
});
