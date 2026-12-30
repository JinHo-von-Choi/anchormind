/**
 * PolicyRules — Soft Gating 테스트
 *
 * 작성자: 최진호
 * 작성일: 2026-04-15
 *
 * caseIdHasResolutionStatus와 fragmentHasWorkspace를 따로 검증한다.
 */

import { describe, it } from "node:test";
import assert           from "node:assert/strict";

import { PolicyRules } from "../../../lib/symbolic/PolicyRules.js";

describe("PolicyRules.check: 본문의 낱말로는 판정하지 않는다", () => {
  it("이유, 원인, 순서를 가리키는 낱말이 없는 본문도 위반이 아니다", () => {
    const rules = new PolicyRules();
    for (const [type, content] of [["decision", "OAuth2로 전환"], ["error", "이상한 에러 발생"], ["procedure", "그냥 배포하면 됩니다"]]) {
      assert.deepEqual(rules.check({ type, content, workspace_source: "explicit" }), [], type);
    }
  });
});

describe("PolicyRules.check — caseIdHasResolutionStatus", () => {

  const rules = new PolicyRules();

  it("case_id + resolution_status 있음 → 위반 없음", () => {
    const v = rules.check({
      type             : "error",
      content          : "에러 발생 원인 파악",
      case_id          : "case-1",
      resolution_status: "open"
    });
    assert.equal(v.filter(x => x.rule === "caseIdHasResolutionStatus").length, 0);
  });

  it("case_id 있음 + resolution_status 없음 → 위반", () => {
    const v = rules.check({
      type   : "error",
      content: "에러 발생 원인 파악",
      case_id: "case-1"
    });
    const m = v.find(x => x.rule === "caseIdHasResolutionStatus");
    assert.ok(m);
    assert.equal(m.severity, "medium");
  });

  it("case_id 없음 → 해당 rule 관계 없음", () => {
    const v = rules.check({
      type   : "error",
      content: "에러 발생 원인 파악"
    });
    assert.equal(v.filter(x => x.rule === "caseIdHasResolutionStatus").length, 0);
  });

});

describe("PolicyRules.check — 엣지 케이스", () => {

  const rules = new PolicyRules();

  it("fragment가 null이면 빈 배열 반환", () => {
    assert.deepEqual(rules.check(null), []);
  });

  it("fragment가 object 아니면 빈 배열 반환", () => {
    assert.deepEqual(rules.check("string"), []);
  });

  it("모든 위반에 ruleVersion 필드 포함", () => {
    const v = rules.check({
      type   : "error",
      content: "미확정 에러",
      case_id: "c1"
    });
    for (const x of v) {
      assert.ok(typeof x.ruleVersion === "string" && x.ruleVersion.length > 0);
    }
  });

  it("fact type 파편은 case_id 없고 workspace 있으면 모든 rule 통과", () => {
    const v = rules.check({
      type     : "fact",
      content  : "단순 사실",
      workspace: "memento-mcp"
    });
    assert.deepEqual(v, []);
  });

});

describe("PolicyRules.check — fragmentHasWorkspace", () => {

  const rules = new PolicyRules();

  it("workspace 명시값 있음 → 위반 없음", () => {
    const v = rules.check({
      type     : "fact",
      content  : "테스트 사실",
      workspace: "memento-mcp"
    });
    assert.equal(v.filter(x => x.rule === "fragmentHasWorkspace").length, 0);
  });

  it("workspace 없음(undefined) → 위반", () => {
    const v = rules.check({
      type   : "fact",
      content: "테스트 사실"
    });
    const m = v.find(x => x.rule === "fragmentHasWorkspace");
    assert.ok(m, "fragmentHasWorkspace 위반 필수");
    assert.equal(m.severity, "low");
  });

  it("workspace null → 위반", () => {
    const v = rules.check({
      type     : "fact",
      content  : "테스트 사실",
      workspace: null
    });
    const m = v.find(x => x.rule === "fragmentHasWorkspace");
    assert.ok(m, "fragmentHasWorkspace 위반 필수");
  });

  it("workspace 빈 문자열 → 위반", () => {
    const v = rules.check({
      type     : "fact",
      content  : "테스트 사실",
      workspace: ""
    });
    const m = v.find(x => x.rule === "fragmentHasWorkspace");
    assert.ok(m, "fragmentHasWorkspace 위반 필수");
  });

});
