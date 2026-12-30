/**
 * 거부 응답의 고치는 법과 예시 시험
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 안내대로 부른 호출이 다시 거부되면 안내가 없는 것보다 나쁘다. 그래서 규칙마다 예시의 빈자리를 채운 호출을 실제 인자
 * 점검에 통과시킨다. 채우지 않은 빈자리는 거부돼야 한다.
 */

import { after, beforeEach, describe, it } from "node:test";
import assert                              from "node:assert/strict";
import { teardownTestResources, assertCleanShutdown } from "../_lifecycle.js";

process.env.DOTENV_CONFIG_PATH      ??= ".env.test";
process.env.MEMENTO_METRICS_DEFAULT ??= "off";

const { guideRejection, guideResult, rejectPlaceholders, RULE_GUIDES, rejectionFromError } = await import("../../lib/tools/rejection-guide.js");
const { POLICY_FIX_RULES }                 = await import("../../lib/symbolic/policy-fixes.js");
const { noteRejection, resetRejectionTracker } = await import("../../lib/tools/rejection-tracker.js");
const { correctToolArgs }                  = await import("../../lib/tools/arg-corrections.js");
const { toolSchemas, validateToolArgs }    = await import("../../lib/tools/tool-args.js");

after(async () => {
  await teardownTestResources();
  await assertCleanShutdown();
});

/** 빈자리는 호출자가 채운다. 그 인자의 스키마에 맞는 값을 넣는다. */
const isBlank = value => typeof value === "string" && /^<<.*>>$/s.test(value);

function fill(prop, value) {
  if (isBlank(value)) return sample(prop);
  if (Array.isArray(value)) return value.map(item => fill(prop?.items, item));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, fill(prop?.properties?.[name], inner)]));
}

function sample(prop) {
  if (prop?.enum) return prop.enum[0];
  if (prop?.examples?.length) return prop.examples[0];
  if (prop?.type === "array") return [sample(prop.items)];
  if (prop?.type === "object") return Object.fromEntries((prop.required ?? []).map(name => [name, sample(prop.properties[name])]));
  return { boolean: true, integer: prop?.minimum ?? 1, number: prop?.minimum ?? 1 }[prop?.type] ?? "채운 값";
}

const assertCallable = ({ tool, arguments: args }) => {
  assert.ok(toolSchemas().has(tool), tool);
  const blank = Object.values(args).some(value => JSON.stringify(value).includes("<<"));
  if (blank) assert.throws(() => rejectPlaceholders(tool, args), /placeholder was not filled in/, `${tool}: ${JSON.stringify(args)}`);
  const filled = fill({ properties: toolSchemas().get(tool).properties }, args);
  validateToolArgs(tool, filled);
  rejectPlaceholders(tool, filled);
};

const SAVE = { content: "본문으로 보낸 글", topic: "t", type: "fact", workspace: "ws" };

/** 규칙마다 실제로 걸리는 도구, 받은 인자, 위반 내용 */
const RULE_CASES = {
  unknown_field        : ["recall", { text: "a", structured: true }, { param: "structured" }],
  required             : ["remember", { content: "a", topic: "t" }, { param: "type" }],
  type                 : ["recall", { keywords: 3 }, { param: "keywords", expected: "array" }],
  enum                 : ["remember", { ...SAVE, type: "note" }, { param: "type" }],
  minimum              : ["recall", { text: "a", pageSize: 0 }, { param: "pageSize", limit: 1 }],
  maximum              : ["recall", { text: "a", pageSize: 90 }, { param: "pageSize", limit: 50 }],
  max_length           : ["remember", SAVE, { param: "content", limit: 4000, actual: 4100 }],
  max_items            : ["batch_remember", { fragments: [SAVE] }, { param: "fragments", limit: 200, actual: 210 }],
  batch_too_large      : ["batch_remember", { fragments: [SAVE] }, { param: "fragments", limit: 100000, actual: 100001 }],
  pattern              : ["remember", { ...SAVE, eventTime: "x" }, { param: "eventTime" }],
  one_of               : ["reflect", { summary: 3 }, { param: "summary" }],
  invalid_value        : ["recall", { text: "a" }, { param: null }],
  placeholder_value    : ["remember", { ...SAVE, topic: "<<프로젝트 이름>>" }, { param: "topic" }],
  ids_with_search      : ["recall", { ids: ["frag-1"], text: "a" }, { param: "ids", conflicts: ["text"] }],
  alias_conflict       : ["recall", { text: "a", type: "fact", types: ["error"] }, { param: "types", did_you_mean: "type" }],
  one_required         : ["forget", {}, { param: "id", allowed: ["id", "topic"] }],
  content_too_long     : ["remember", SAVE, { param: "content", limit: 300, actual: 337 }],
  content_too_short    : ["remember", SAVE, { param: "content" }],
  content_url_only     : ["remember", SAVE, { param: "content" }],
  workspace_missing    : ["remember", { ...SAVE, workspace: undefined }, { param: "workspace" }],
  workspace_not_project: ["reflect", { summary: ["a"], workspace: "/tmp" }, { param: "workspace" }],
  workspace_switched   : ["remember", SAVE, { param: "workspace" }],
  dry_run_unsupported  : ["reflect", { summary: ["a"], dryRun: true }, { param: "dryRun" }],
  master_only          : ["recall", { text: "a", allWorkspaces: true }, { param: "allWorkspaces" }],
  policy               : ["remember", SAVE, { param: "content", policy: "caseIdHasResolutionStatus" }]
};

describe("거부 규칙의 안내", () => {
  it("모든 규칙에 고치는 법이 있고, 예시는 빈자리를 채우면 그 도구의 인자 점검을 통과한다", () => {
    assert.deepEqual(Object.keys(RULE_CASES).sort(), Object.keys(RULE_GUIDES).sort());
    for (const [rule, [tool, args, problem]] of Object.entries(RULE_CASES)) {
      const body = guideRejection(tool, { error: "e", problems: [{ rule, ...problem }] }, args);
      assert.ok(body.fix.length > 10 && !/undefined|NaN|null/.test(body.fix), `${rule}: ${body.fix}`);
      assertCallable(body.example);
    }
    for (const policy of POLICY_FIX_RULES) {
      assert.doesNotMatch(guideRejection("remember", { error: "e", problems: [{ param: "content", rule: "policy", policy }] }, SAVE).fix, /error에 적힌/, policy);
    }
  });

  it("예시는 보낸 글을 되돌려 싣지 않고 하려던 호출의 정해진 값은 남긴다", () => {
    const args = { ...SAVE, content: "비밀번호는 hunter2", importance: 0.8, idempotencyKey: "k-1" };
    const { example } = guideRejection("remember", { error: "e", problems: [{ rule: "content_too_long", param: "content", limit: 300, actual: 340 }] }, args);
    assert.doesNotMatch(JSON.stringify(example), /hunter2|k-1/);
    assert.deepEqual([example.arguments.type, example.arguments.importance, example.arguments.workspace], ["fact", 0.8, "ws"]);
  });

  it("일부만 거부된 일괄 저장은 거부된 항목만 담은 호출을 권한다", () => {
    const args   = { fragments: [SAVE, { ...SAVE, type: "note" }, SAVE], workspace: "ws" };
    const result = guideResult("batch_remember", { success: true, results: [
      { index: 0, success: true }, { index: 1, success: false, error: "e", problems: [{ param: "type", rule: "enum" }] }, { index: 2, success: true }
    ] }, args);
    const [hint] = result._meta.hints;
    assert.equal(hint.signal, "items_rejected");
    assert.equal(hint.example.arguments.fragments.length, 1);
    assertCallable(hint.example);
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
      const body = rejectionFromError(tool, error, args);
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
