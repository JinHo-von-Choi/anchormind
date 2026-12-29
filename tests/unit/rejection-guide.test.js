/**
 * 거부 응답의 고치는 법과 예시 시험
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 안내대로 부른 호출이 다시 거부되면 안내가 없는 것보다 나쁘다. 그래서 모든 규칙의 예시를 실제 인자 점검에 통과시킨다.
 */

import { after, beforeEach, describe, it } from "node:test";
import assert                              from "node:assert/strict";
import { teardownTestResources, assertCleanShutdown } from "../_lifecycle.js";

process.env.DOTENV_CONFIG_PATH      ??= ".env.test";
process.env.MEMENTO_METRICS_DEFAULT ??= "off";

const { guideRejection, RULE_GUIDES, rejectionFromError } = await import("../../lib/tools/rejection-guide.js");
const { POLICY_FIX_RULES }                 = await import("../../lib/symbolic/policy-fixes.js");
const { noteRejection, resetRejectionTracker } = await import("../../lib/tools/rejection-tracker.js");
const { correctToolArgs }                  = await import("../../lib/tools/arg-corrections.js");
const { toolSchemas, validateToolArgs }    = await import("../../lib/tools/tool-args.js");

after(async () => {
  await teardownTestResources();
  await assertCleanShutdown();
});

const assertCallable = ({ tool, arguments: args }) => {
  assert.ok(toolSchemas().has(tool), tool);
  validateToolArgs(tool, structuredClone(args));
};

/** 규칙마다 실제로 걸리는 도구와 위반 내용 */
const RULE_CASES = {
  unknown_field        : ["recall", { param: "structured" }],
  required             : ["remember", { param: "type" }],
  type                 : ["recall", { param: "keywords", expected: "array" }],
  enum                 : ["remember", { param: "type" }],
  minimum              : ["recall", { param: "pageSize", limit: 1 }],
  maximum              : ["recall", { param: "pageSize", limit: 50 }],
  max_length           : ["remember", { param: "content", limit: 4000, actual: 4100 }],
  max_items            : ["batch_remember", { param: "fragments", limit: 200, actual: 210 }],
  batch_too_large      : ["batch_remember", { param: "fragments", limit: 100000, actual: 100001 }],
  pattern              : ["remember", { param: "eventTime" }],
  one_of               : ["reflect", { param: "summary" }],
  invalid_value        : ["recall", { param: null }],
  alias_conflict       : ["recall", { param: "types", did_you_mean: "type" }],
  one_required         : ["forget", { param: "id", allowed: ["id", "topic"] }],
  content_too_long     : ["remember", { param: "content", limit: 300, actual: 337 }],
  content_too_short    : ["remember", { param: "content" }],
  content_url_only     : ["remember", { param: "content" }],
  workspace_missing    : ["remember", { param: "workspace" }],
  workspace_not_project: ["reflect", { param: "workspace" }],
  workspace_switched   : ["remember", { param: "workspace" }],
  dry_run_unsupported  : ["reflect", { param: "dryRun" }],
  master_only          : ["recall", { param: "allWorkspaces" }],
  policy               : ["remember", { param: "content", policy: "decisionHasRationale" }]
};

describe("거부 규칙의 안내", () => {
  it("모든 규칙에 고치는 법이 있고 예시는 그 도구의 인자 점검을 통과한다", () => {
    assert.deepEqual(Object.keys(RULE_CASES).sort(), Object.keys(RULE_GUIDES).sort());
    for (const [rule, [tool, problem]] of Object.entries(RULE_CASES)) {
      const body = guideRejection(tool, { error: "e", problems: [{ rule, ...problem }] });
      assert.ok(body.fix.length > 10 && !/undefined|NaN|null/.test(body.fix), `${rule}: ${body.fix}`);
      assertCallable(body.example);
    }
    for (const policy of POLICY_FIX_RULES) {
      assert.doesNotMatch(guideRejection("remember", { error: "e", problems: [{ param: "content", rule: "policy", policy }] }).fix, /error에 적힌/, policy);
    }
  });

  it("도구마다 예시 인자가 그 도구의 인자 점검을 통과한다", () => {
    for (const tool of toolSchemas().keys()) {
      assertCallable(guideRejection(tool, { error: "e", problems: [{ param: null, rule: "invalid_value" }] }).example);
    }
  });
});

describe("이름을 잘못 쓴 인자", () => {
  const SENT = [
    ["recall",        { text: "배포", types: ["error", "procedure"] }],
    ["recall",        { text: "배포", structured: true }],
    ["tool_feedback", { tool_name: "recall", relevant: true, sufficient: true, fragments: ["frag-1"] }],
    ["reflect",       { summary: ["사실"], tool_highlights: ["x"] }],
    ["context",       { about: "배포" }]
  ];

  for (const [tool, args] of SENT) {
    it(`${tool}(${Object.keys(args).at(-1)})은 예시대로 다시 부를 수 있는 안내를 받는다`, () => {
      const { problems } = correctToolArgs(tool, args);
      let error;
      try { validateToolArgs(tool, args, problems); } catch (err) { error = err; }
      const body = rejectionFromError(tool, error);
      assert.equal(body.code, "INVALID_ARGUMENT");
      assert.ok(body.fix);
      assertCallable(body.example);
    });
  }

  it("다른 이유로 거부된 저장에 workspace도 없으면 한 번에 알린다", () => {
    const reject = args => {
      let error;
      try { validateToolArgs("remember", args, []); } catch (err) { error = err; }
      return rejectionFromError("remember", error, args);
    };
    const missing = reject({ content: "본문", topic: "t", type: "note" });
    assert.deepEqual(missing.problems.map(problem => problem.rule), ["enum", "workspace_missing"]);
    assert.ok(missing.example.arguments.workspace);
    assert.deepEqual(reject({ content: "본문", topic: "t", type: "note", workspace: "ws" }).problems.map(problem => problem.rule), ["enum"]);
  });

  it("뜻이 하나뿐인 인자는 고쳐서 받는다", () => {
    const recall = { text: "배포", types: ["error"], keywords: "[\"nginx\",\"502\"]", isAnchor: "true" };
    assert.deepEqual(correctToolArgs("recall", recall).problems, []);
    assert.deepEqual(recall, { text: "배포", keywords: ["nginx", "502"], isAnchor: true, type: "error" });

    const feedback = { tool: "recall", sessionId: "s1", relevant: true, sufficient: false };
    correctToolArgs("tool_feedback", feedback);
    assert.deepEqual(feedback, { relevant: true, sufficient: false, tool_name: "recall", session_id: "s1" });
  });

  it("별칭과 정식 인자의 값이 다르면 고치지 않고 위반으로 돌려준다", () => {
    const args = { text: "배포", type: "fact", types: ["error"] };
    assert.equal(correctToolArgs("recall", args).problems[0].rule, "alias_conflict");
    assert.equal(args.type, "fact");
  });
});

describe("반복 거부", () => {
  beforeEach(resetRejectionTracker);
  const reject = args => noteRejection({ tool: "remember", args, sessionId: "s1" },
    guideRejection("remember", { error: "e", problems: [{ param: "content", rule: "content_too_long", limit: 300, actual: 340 }] }));

  it("같은 호출이 세 번째 거부되면 retryable이 false가 되고, 본문을 고치면 새로 센다", () => {
    assert.deepEqual([1, 2, 3].map(() => reject({ content: "a" }).retryable), [true, true, false]);
    assert.equal(reject({ content: "b" }).retryable, true);
  });
});
