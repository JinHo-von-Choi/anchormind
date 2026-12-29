/**
 * LLM 토큰 한도
 *
 * 정한 기간에 쓴 입력, 출력 토큰이 한도에 이르면 다음 기간까지 LLM을 부르지 않는다. 저장과 검색은 LLM이 없을
 * 때와 같게 처리된다. 기간이 하루(86400초)면 usage_daily_counts의 오늘 합계로 판정하므로 재시작해도 이어지고,
 * 같은 DB를 쓰는 서버들이 한도를 함께 쓴다. 다른 기간이면 서버마다 메모리에서 센다.
 *
 * 제공자가 사용량을 돌려주면 그 값을, 돌려주지 않으면(명령으로 부르는 제공자) 글자 수로 어림한 값을 센다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { LLM_TOKEN_BUDGET_INPUT, LLM_TOKEN_BUDGET_OUTPUT, LLM_TOKEN_BUDGET_WINDOW_SEC } from "../config.js";
import { logWarn } from "../logger.js";
import { SCHEMA } from "../memory/schema.js";
import { USAGE, countUsage, pendingCount } from "../usage/daily-counts.js";
import { llmTokenUsageTotal } from "./metrics.js";

const DAY_SEC       = 86_400;
const TODAY_TTL_MS  = 30_000;
const LIMITED       = LLM_TOKEN_BUDGET_INPUT !== null || LLM_TOKEN_BUDGET_OUTPUT !== null;

let memory = { window: -1, input: 0, output: 0 };
let today  = { at: -Infinity, input: 0, output: 0 };
let warned = -1;

/** 한도에 이르러 LLM을 부르지 않았을 때의 오류 */
export class LlmBudgetError extends Error {
  constructor() {
    super("LLM token budget reached; calls resume when the window resets (LLM_TOKEN_BUDGET_INPUT, LLM_TOKEN_BUDGET_OUTPUT)");
    this.name = "LlmBudgetError";
    this.code = "llm_budget_reached";
  }
}

/** 한글과 한자는 한 글자를 한 토큰으로, 나머지는 네 글자를 한 토큰으로 어림한다. */
export function estimateTokens(text) {
  const wide = (text.match(/[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]/g) ?? []).length;
  return wide + Math.ceil((text.length - wide) / 4);
}

function memoryWindow(now) {
  const window = Math.floor(now / (LLM_TOKEN_BUDGET_WINDOW_SEC * 1000));
  if (memory.window !== window) memory = { window, input: 0, output: 0 };
  return memory;
}

/** 호출 하나가 쓴 토큰을 센다. */
export function noteTokens(provider, { input = 0, output = 0 }, now = Date.now()) {
  llmTokenUsageTotal.inc({ provider, direction: "input" }, input);
  llmTokenUsageTotal.inc({ provider, direction: "output" }, output);
  countUsage(USAGE.LLM_INPUT_TOKENS, null, input);
  countUsage(USAGE.LLM_OUTPUT_TOKENS, null, output);
  const slot   = memoryWindow(now);
  slot.input  += input;
  slot.output += output;
}

async function usedToday(now) {
  if (now - today.at > TODAY_TTL_MS) {
    const { getPrimaryPool } = await import("../tools/db.js");
    const { rows } = await getPrimaryPool().query(
      `SELECT item, COALESCE(sum(count), 0)::float8 AS n FROM ${SCHEMA}.usage_daily_counts
        WHERE day = CURRENT_DATE AND item = ANY($1) GROUP BY item`, [[USAGE.LLM_INPUT_TOKENS, USAGE.LLM_OUTPUT_TOKENS]]);
    const sum = new Map(rows.map((r) => [r.item, r.n]));
    today = { at: now, input: sum.get(USAGE.LLM_INPUT_TOKENS) ?? 0, output: sum.get(USAGE.LLM_OUTPUT_TOKENS) ?? 0 };
  }
  return { input: today.input + pendingCount(USAGE.LLM_INPUT_TOKENS), output: today.output + pendingCount(USAGE.LLM_OUTPUT_TOKENS) };
}

/** DB 합계를 읽지 못하면 이 서버가 메모리에서 센 값으로 판정한다. */
async function used(now) {
  if (LLM_TOKEN_BUDGET_WINDOW_SEC !== DAY_SEC) return memoryWindow(now);
  try {
    return await usedToday(now);
  } catch (err) {
    logWarn(`[llm] 오늘 쓴 토큰을 읽지 못해 이 서버가 센 값으로 한도를 판정한다: ${err.message}`);
    return memoryWindow(now);
  }
}

/** 한도에 이르렀는지. 한도를 정하지 않았으면 항상 false */
export async function budgetReached(now = Date.now()) {
  if (!LIMITED) return false;
  const { input, output } = await used(now);
  const reached = (LLM_TOKEN_BUDGET_INPUT !== null && input >= LLM_TOKEN_BUDGET_INPUT)
    || (LLM_TOKEN_BUDGET_OUTPUT !== null && output >= LLM_TOKEN_BUDGET_OUTPUT);
  const window  = Math.floor(now / (LLM_TOKEN_BUDGET_WINDOW_SEC * 1000));
  if (reached && warned !== window) {
    warned = window;
    logWarn(`[llm] 토큰 한도에 이르러 다음 기간까지 LLM을 부르지 않는다(입력 ${input}, 출력 ${output})`);
  }
  return reached;
}

/**
 * 제공자를 부르고 쓴 토큰을 센다. 제공자가 options.onUsage로 알려 준 값이 있으면 그 값을 쓴다.
 *
 * @param {string} name 제공자 이름
 * @param {{ prompt: string, options: object }} sent 관문이 돌려준 전송 내용. options에 onUsage를 더한다
 * @param {() => Promise<unknown>} call sent로 제공자를 부르는 함수
 * @returns {Promise<unknown>}
 */
export async function metered(name, sent, call) {
  let reported = null;
  sent.options = { ...sent.options, onUsage: (usage) => { reported = usage; } };
  try {
    const result = await call();
    reported ??= {
      input : estimateTokens(`${sent.options.systemPrompt ?? ""}${sent.prompt}`),
      output: estimateTokens(JSON.stringify(result) ?? "")
    };
    return result;
  } finally {
    if (reported) noteTokens(name, reported);
  }
}
