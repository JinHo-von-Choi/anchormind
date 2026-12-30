/**
 * 하루 단위 합계
 *
 * /metrics의 지표는 재시작하면 0이 된다. 설정 화면이 "지난 30일 동안 몇 건"을 보여 주려면 날짜별 합계가 남아
 * 있어야 하므로, 항목과 키마다 센 수를 메모리에 모았다가 1분마다 usage_daily_counts에 더한다. 기억의 내용은
 * 담지 않는다. 날짜는 기록하는 순간의 DB 날짜라서 서버가 여러 대여도 같은 기준으로 쌓인다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { logWarn } from "../logger.js";
import { SCHEMA } from "../memory/schema.js";

/** 세는 항목. DB에 이 문자열이 남으므로 이름을 바꾸지 않는다. */
export const USAGE = Object.freeze({
  CALLS             : "calls",
  RATE_LIMITED      : "rate_limited",
  SAVES             : "saves",
  SAVE_TOO_LONG     : "save_too_long",
  SAVE_TRUNCATED    : "save_truncated",
  SAVE_NO_WORKSPACE : "save_no_workspace",
  SAVE_MASKED       : "save_masked",
  OUTSIDE_WORKSPACE : "outside_workspace",
  NO_CREDENTIAL     : "no_credential",
  AGENT_UNBOUND     : "agent_unbound",
  EGRESS_SENT       : "egress_sent",
  EGRESS_MASKED     : "egress_masked",
  LLM_INPUT_TOKENS  : "llm_input_tokens",
  LLM_OUTPUT_TOKENS : "llm_output_tokens",
  LLM_FAILED        : "llm_failed"
});

/** 거부한 규칙을 세는 항목의 접두사. 뒤에 규칙 이름이 붙는다. */
export const REJECT_PREFIX = "reject:";

const FLUSH_INTERVAL_MS = 60_000;

/** 메모리에 모아 두는 항목 수 상한. DB에 오래 닿지 못할 때 늘어나는 것을 막는다. */
const MAX_PENDING = 20_000;

const T_COUNTS = `${SCHEMA}.usage_daily_counts`;

/** "항목\n키" -> { item, keyId, count, peak } */
let pending   = new Map();
/** 키 -> { minute, count }. 1분 최고 횟수를 구할 때 쓴다. */
let minutes   = new Map();
let timer     = null;
let tableless = false;

function add(item, keyId, count, peak = 0) {
  const key  = `${item}\n${keyId ?? ""}`;
  const slot = pending.get(key);
  if (slot) {
    slot.count += count;
    slot.peak   = Math.max(slot.peak, peak);
  } else if (pending.size < MAX_PENDING) {
    pending.set(key, { item, keyId: keyId ?? "", count, peak });
  }
}

/**
 * 한 건을 센다. 기다리지 않는다.
 *
 * @param {string} item USAGE의 값
 * @param {string|null|undefined} [keyId] 마스터 키나 키를 모르는 경우는 비운다
 * @param {number} [count]
 */
export function countUsage(item, keyId = null, count = 1) {
  if (count > 0) add(item, keyId, Math.round(count));
}

/** 키의 요청 하나를 세고 1분 최고 횟수를 갱신한다. */
export function countCall(keyId, now = Date.now()) {
  if (!keyId) return;
  const minute = Math.floor(now / 60_000);
  const slot   = minutes.get(keyId);
  const count  = slot?.minute === minute ? slot.count + 1 : 1;
  minutes.set(keyId, { minute, count });
  add(USAGE.CALLS, keyId, 1, count);
}

/** 아직 DB에 더하지 않은 수. 하루 한도 판정이 DB 합계에 더해 쓴다. */
export function pendingCount(item) {
  let sum = 0;
  for (const slot of pending.values()) if (slot.item === item) sum += slot.count;
  return sum;
}

function putBack(rows) {
  for (const row of rows) add(row.item, row.keyId, row.count, row.peak);
}

/**
 * 모은 수를 DB에 더한다. 실패하면 다시 모아 두고 다음 차례에 더한다.
 *
 * @param {{ query: Function }|null} pool
 */
export async function flushUsageCounts(pool) {
  if (!pool || pending.size === 0) return;
  const rows = [...pending.values()];
  pending    = new Map();
  const now  = Math.floor(Date.now() / 60_000);
  for (const [keyId, slot] of minutes) if (slot.minute < now) minutes.delete(keyId);
  try {
    await pool.query(
      `INSERT INTO ${T_COUNTS} AS c (day, item, key_id, count, peak_per_minute)
       SELECT CURRENT_DATE, item, key_id, count, peak
         FROM unnest($1::text[], $2::text[], $3::bigint[], $4::int[]) AS t(item, key_id, count, peak)
       ON CONFLICT (day, item, key_id) DO UPDATE
         SET count = c.count + EXCLUDED.count, peak_per_minute = GREATEST(c.peak_per_minute, EXCLUDED.peak_per_minute)`,
      [rows.map((r) => r.item), rows.map((r) => r.keyId), rows.map((r) => r.count), rows.map((r) => r.peak)]);
    tableless = false;
  } catch (err) {
    putBack(rows);
    if (err?.code === "42P01" && tableless) return;
    tableless = err?.code === "42P01";
    logWarn("[Usage] 하루 합계를 기록하지 못했다. 다음 차례에 다시 기록한다", { error: err?.message });
  }
}

/** @param {() => { query: Function }|null} getPool */
export function startUsageCounts(getPool) {
  if (timer) return;
  timer = setInterval(() => { void flushUsageCounts(getPool()); }, FLUSH_INTERVAL_MS);
  timer.unref();
}

/** 주기를 멈추고 남은 수를 기록한다. 종료 절차에서 DB 연결을 닫기 전에 부른다. */
export async function stopUsageCounts(pool) {
  clearInterval(timer);
  timer = null;
  await flushUsageCounts(pool);
}

/** 시험용 초기화 */
export function resetUsageCounts() {
  pending = new Map();
  minutes = new Map();
}
