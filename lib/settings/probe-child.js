/**
 * 바꾼 설정으로 따로 띄워 보는 프로세스
 *
 * 설정 모듈은 불러오는 순간 환경 변수를 읽으므로, 저장하기 전의 값을 확인하려면 새 프로세스가 필요하다.
 * probe.js가 새 값을 담은 환경으로 이 파일을 실행하고 결과 한 건을 받는다. DB와 Redis에는 연결하지 않는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { performance } from "node:perf_hooks";

/** 연결 시험에 보내는 고정 문장. 기억의 내용은 보내지 않는다. */
const TEST_PROMPT = "Return the JSON object {\"ok\": true} and nothing else.";
const TEST_TEXT   = "connection test";

/** 설정 모듈을 불러와 값 문제와 기동 오류를 모은다. */
async function preflight() {
  const config = await import("../config.js");
  const { MEMORY_CONFIG }        = await import("../../config/memory.js");
  const { validateMemoryConfig } = await import("../../config/validate-memory-config.js");
  await import("../../config/symbolic.js");
  validateMemoryConfig(MEMORY_CONFIG);
  return { issues: config.getConfigIssues().map(({ name, problem }) => ({ name, problem })) };
}

/** LLM 하나에 짧은 문장을 보낸다. */
async function llm({ provider }) {
  const { createProvider } = await import("../llm/registry.js");
  const target = createProvider(provider);
  if (!target) return { ok: false, reason: "unknown_provider" };
  if (!await target.isAvailable()) return { ok: false, reason: "not_available" };
  const began = performance.now();
  await target.callJson(TEST_PROMPT, { maxTokens: 512, timeoutMs: provider.timeoutMs ?? 30_000 });
  return { ok: true, ms: Math.round(performance.now() - began) };
}

/** 벡터 하나를 만들어 차원 수를 본다. */
async function embedding() {
  const { generateEmbedding } = await import("../memory/embedding/embedding.js");
  const { EMBEDDING_MODEL }   = await import("../config.js");
  const began  = performance.now();
  const vector = await generateEmbedding(TEST_TEXT);
  return { ok: true, ms: Math.round(performance.now() - began), dimensions: vector.length, model: EMBEDDING_MODEL };
}

const TASKS = { preflight, llm, embedding };

process.once("message", async ({ task, input }) => {
  let reply;
  try {
    reply = { result: await TASKS[task](input ?? {}) };
  } catch (err) {
    reply = { error: String(err?.message ?? err), status: err?.status ?? err?.statusCode ?? null, code: err?.cause?.code ?? err?.code ?? null };
  }
  process.send(reply, () => process.exit(0));
});
