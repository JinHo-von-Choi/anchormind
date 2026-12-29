/**
 * 설정 화면의 "지난 30일"
 *
 * 질문마다 최근에 실제로 있었던 일을 한 문장으로 만든다. 하루 단위 합계(usage_daily_counts)와 지금 DB에 있는
 * 건수만 쓴다. 아직 30일 치가 쌓이지 않았으면 기록을 시작한 날을 적는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { SCHEMA } from "../memory/schema.js";
import { USAGE } from "../usage/daily-counts.js";
import { getSessionCounts } from "../sessions.js";
import { queryScoped, ROW_SUBJECT } from "../tools/row-scope.js";

export const RECENT_DAYS = 30;

const nf = new Intl.NumberFormat("ko-KR");
const n  = (value) => nf.format(value);

/** 비율. 0보다 크고 0.1%보다 작으면 그렇게 적는다. */
function percent(part, whole) {
  if (!whole) return "";
  const value = (part / whole) * 100;
  return value > 0 && value < 0.1 ? "0.1% 미만" : `${value.toFixed(1)}%`;
}

/**
 * 최근 30일 합계를 항목별로 읽는다.
 *
 * @param {import("pg").Pool} pool
 */
export async function readRecentCounts(pool) {
  const { rows } = await pool.query(
    `SELECT c.item, c.key_id, COALESCE(k.name, '') AS key_name, sum(c.count)::float8 AS count, max(c.peak_per_minute)::int AS peak,
            max(c.count)::float8 AS busiest_day
       FROM ${SCHEMA}.usage_daily_counts c LEFT JOIN ${SCHEMA}.api_keys k ON k.id = c.key_id
      WHERE c.day > CURRENT_DATE - $1::int
      GROUP BY c.item, c.key_id, k.name`, [RECENT_DAYS]);
  const { rows: [first] } = await pool.query(
    `SELECT to_char(min(day), 'YYYY-MM-DD') AS day, (CURRENT_DATE - min(day))::int AS age FROM ${SCHEMA}.usage_daily_counts`);
  const items = new Map();
  for (const row of rows) {
    const slot = items.get(row.item) ?? { count: 0, peak: 0, busiestDay: 0, keys: [] };
    slot.count      += row.count;
    slot.peak        = Math.max(slot.peak, row.peak);
    slot.busiestDay  = Math.max(slot.busiestDay, row.busiest_day);
    if (row.key_id) slot.keys.push({ id: row.key_id, name: row.key_name || row.key_id.slice(0, 8), count: row.count, peak: row.peak });
    items.set(row.item, slot);
  }
  for (const slot of items.values()) slot.keys.sort((a, b) => b.count - a.count);
  return { items, since: first?.day ?? null, age: first?.age ?? 0 };
}

const EMPTY = Object.freeze({ count: 0, peak: 0, busiestDay: 0, keys: [] });

/** 기록을 시작한 지 30일이 안 됐으면 시작한 날부터라고 적는다. */
function period({ since, age }) {
  if (age >= RECENT_DAYS) return "지난 30일 동안";
  const [, month, day] = since.split("-").map(Number);
  return `기록을 시작한 ${month}월 ${day}일부터`;
}

/** 지금 DB에 있는 건수. 하나가 실패해도 나머지 문장은 만든다. */
async function readCurrentCounts(pool) {
  const one = async (sql, params = []) => {
    try {
      return (await queryScoped(pool, sql, params, ROW_SUBJECT.SYSTEM)).rows[0];
    } catch {
      return null;
    }
  };
  const [pending, trash, daily, audit, limited] = await Promise.all([
    one(`SELECT count(*)::int AS n FROM ${SCHEMA}.fragments WHERE review_state = 'pending' AND valid_to IS NULL`),
    one(`SELECT count(*)::int AS n FROM ${SCHEMA}.fragment_trash`),
    one(`SELECT max(u.call_count)::int AS n FROM ${SCHEMA}.api_key_usage u WHERE u.usage_date > CURRENT_DATE - $1::int`, [RECENT_DAYS]),
    one(`SELECT count(*)::int AS n, to_char(min(occurred_at), 'YYYY-MM-DD') AS day FROM ${SCHEMA}.admin_audit_events`),
    one(`SELECT count(*)::int AS n FROM ${SCHEMA}.api_keys WHERE status = 'active' AND cardinality(allowed_workspaces) > 0`)
  ]);
  return { pending, trash, daily, audit, limited };
}

function dailyTokens(input, age) {
  const days = Math.min(Math.max(age + 1, 1), RECENT_DAYS);
  return `하루 평균 입력 ${n(Math.round(input.count / days))}토큰, 가장 많이 쓴 날 ${n(input.busiestDay)}토큰을 썼다`;
}

/** 하루 단위 합계로 만드는 문장. 저장이나 호출 기록이 하나도 없으면 만들지 않는다. */
function countedSentences(recent) {
  if (!recent.since) return {};
  const of     = (item) => recent.items.get(item) ?? EMPTY;
  const when   = period(recent);
  const cut    = of(USAGE.SAVE_TRUNCATED).count;
  const long   = of(USAGE.SAVE_TOO_LONG).count + cut;
  const saves  = of(USAGE.SAVES).count;
  const share  = (part, whole) => (whole > 0 && part > 0 ? `(전체의 ${percent(part, whole)})` : "");
  const calls  = of(USAGE.CALLS);
  const input  = of(USAGE.LLM_INPUT_TOKENS);
  const sent   = of(USAGE.EGRESS_SENT).count;
  const busy   = [...calls.keys].sort((a, b) => b.peak - a.peak)[0];
  const out = {
    too_long      : `${when} 300자를 넘은 저장 ${n(long)}건${share(long, saves + long - cut)}`,
    no_workspace  : `${when} workspace를 정하지 않은 저장 ${n(of(USAGE.SAVE_NO_WORKSPACE).count)}건`,
    sensitive     : `${when} 비밀값을 가린 저장 ${n(of(USAGE.SAVE_MASKED).count)}건`,
    workspace_read: `${when} 제한 밖을 읽으려 한 호출 ${n(of(USAGE.OUTSIDE_WORKSPACE).count)}건`,
    llm           : `${when} 모든 모델이 응답하지 않은 횟수 ${n(of(USAGE.LLM_FAILED).count)}번`,
    egress        : `${when} 외부 모델로 보낸 요청 ${n(sent)}건, 그 가운데 비밀값을 가린 요청 ${n(of(USAGE.EGRESS_MASKED).count)}건`,
    llm_budget    : `${when} ${dailyTokens(input, recent.age)}`,
    rate_limit    : `${when} 한도에 막힌 호출 ${n(of(USAGE.RATE_LIMITED).count)}건`
  };
  if (busy?.peak > 0) out.rate_limit += `. 가장 바쁜 키는 "${busy.name}"이고 1분에 최고 ${n(busy.peak)}번 불렀다`;
  return out;
}

function currentSentences({ pending, trash, daily, audit, limited }) {
  const out = {};
  if (pending) out.review_queue = `지금 검토를 기다리는 기억 ${n(pending.n)}건`;
  if (trash) out.trash = `지금 휴지통에 있는 기억 ${n(trash.n)}건`;
  if (daily?.n) out.daily_limit = `지난 30일 동안 키 하나가 하루에 가장 많이 부른 횟수 ${n(daily.n)}번`;
  if (audit?.n) out.audit_retention = `지금 감사 기록 ${n(audit.n)}건, 가장 오래된 기록은 ${audit.day}`;
  if (limited) out.limited = limited.n;
  out.session_ttl = `지금 이 서버에 열려 있는 세션 ${n(getSessionCounts().total)}개`;
  return out;
}

/** 질문 아래에 그 일이 있었던 키를 많은 순서로 셋까지 적는다. */
const KEYS_OF = Object.freeze({
  too_long: USAGE.SAVE_TOO_LONG, no_workspace: USAGE.SAVE_NO_WORKSPACE, sensitive: USAGE.SAVE_MASKED,
  workspace_read: USAGE.OUTSIDE_WORKSPACE, rate_limit: USAGE.RATE_LIMITED
});

/**
 * 질문 id마다 최근 기록 문장과 관련 키.
 *
 * @param {import("pg").Pool} pool
 * @returns {Promise<{ counts: object, byQuestion: Record<string, { text: string, keys: object[] }>, limitedKeys: number }>}
 */
export async function recentByQuestion(pool) {
  const [recent, current] = await Promise.all([readRecentCounts(pool), readCurrentCounts(pool)]);
  const { limited = 0, ...now } = currentSentences(current);
  const byQuestion = {};
  for (const [id, text] of Object.entries({ ...countedSentences(recent), ...now })) {
    const keys = KEYS_OF[id] ? (recent.items.get(KEYS_OF[id])?.keys ?? []).slice(0, 3) : [];
    byQuestion[id] = { text, keys: keys.map(({ id: keyId, name, count }) => ({ id: keyId, name, count })) };
  }
  return { counts: recent, byQuestion, limitedKeys: limited };
}
