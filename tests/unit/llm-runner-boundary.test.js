/** Gemini CLI 호환 진입점과 raw runner의 export 계약. */

import { describe, it } from "node:test";
import assert           from "node:assert/strict";

describe("LLM CLI runner 경계", () => {
  it("gemini: 호환 진입점은 raw runner 함수를 그대로 다시 내보낸다", async () => {
    const [compat, runner] = await Promise.all([
      import("../../lib/gemini.js"),
      import("../../lib/llm/runners/gemini.js")
    ]);
    for (const exported of ["_rawIsGeminiCLIAvailable", "runGeminiCLI"]) {
      assert.equal(compat[exported], runner[exported], exported);
    }
  });
});
