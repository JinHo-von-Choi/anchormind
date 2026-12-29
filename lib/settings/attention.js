/**
 * 설정 첫 화면의 "확인이 필요한 것"
 *
 * 지금 설정과 DB 상태에서 운영자가 손봐야 할 일을 찾아 근거가 되는 건수, 이름과 함께 낸다. 이대로 두기로 한
 * 항목은 빼되, 건수가 늘거나 90일이 지나면 다시 낸다. 순서는 급한 것부터다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { SCHEMA } from "../memory/schema.js";
import { recommendedSettingsGap } from "../../config/recommended-settings.js";
import { settingOf } from "../../config/settings.js";
import { inspectRuntimeRls } from "../memory/admin/RuntimeRls.js";
import { countCrossOwnerLinks } from "../admin/jobs/job-links.js";
import { USAGE } from "../usage/daily-counts.js";
import { logWarn } from "../logger.js";

export const STALE_KEY_DAYS = 90;
const ACK_DAYS       = 90;
const HEAVY_CACHE_MS = 5 * 60_000;
const NAMES_SHOWN    = 5;

const T_KEYS = `${SCHEMA}.api_keys`;
const T_ACKS = `${SCHEMA}.settings_attention_acks`;

const nf    = new Intl.NumberFormat("ko-KR");
const names = (rows) => rows.slice(0, NAMES_SHOWN).map((r) => ({ id: r.id, name: r.name, note: r.note ?? "" }));

/* 항목마다 { count, text, evidence, names, action }을 돌려준다. 확인할 것이 없으면 null이다. */

async function limitedKeysReadingOutside({ pool, env, counts }) {
  if (env.get("MEMENTO_WORKSPACE_READ_AUTHZ").value === "enforce") return null;
  const { rows } = await pool.query(
    `SELECT id, name FROM ${T_KEYS} WHERE status = 'active' AND cardinality(allowed_workspaces) > 0 ORDER BY name`);
  if (rows.length === 0) return null;
  const seen = new Map((counts.items.get(USAGE.OUTSIDE_WORKSPACE)?.keys ?? []).map((k) => [k.id, k.count]));
  const total = counts.items.get(USAGE.OUTSIDE_WORKSPACE)?.count ?? 0;
  return {
    count: rows.length, text: `workspace 제한을 건 키 ${nf.format(rows.length)}개가 제한 밖의 기억도 읽을 수 있다`,
    evidence: total > 0 ? `최근 30일 동안 제한 밖을 읽은 호출 ${nf.format(total)}건` : "",
    names: names(rows.map((r) => ({ ...r, note: seen.has(r.id) ? `${nf.format(seen.get(r.id))}건` : "" }))),
    action: { kind: "change", label: "제한 지키게 하기", question: "workspace_read", set: { MEMENTO_WORKSPACE_READ_AUTHZ: "enforce" } }
  };
}

/** config/recommended-settings.js가 찾은 항목. "이름=권장값" 또는 이름만 온다. */
function looseSettings({ raw }) {
  const gap = recommendedSettingsGap(raw).map((item) => item.split("="));
  if (gap.length === 0) return null;
  const set = Object.fromEntries(gap.filter(([, value]) => value));
  return {
    count: gap.length, text: `권장보다 느슨한 접속 설정이 ${nf.format(gap.length)}개 있다`, evidence: "",
    names: gap.map(([name, value]) => ({ id: name, name: settingOf(name)?.label ?? name, note: value ? `권장: ${value}` : "비어 있음" })),
    action: { kind: Object.keys(set).length > 0 ? "change" : "topic", label: "권장값으로 바꾸기", topic: "access", set }
  };
}

async function rowSecurityOff({ pool, cached }) {
  const state = await cached("rls", () => inspectRuntimeRls(pool));
  if (state.ok) return null;
  const owner = state.tables.some((t) => t.owner);
  return {
    count: state.tables.filter((t) => !t.active).length + state.missing.length,
    text: "DB가 키별 접근 제한을 적용하지 않고 있다",
    evidence: owner ? "서버가 표의 소유자 계정으로 접속해 행 수준 보안을 건너뛴다" : "행 수준 보안이 꺼진 표가 있다",
    names: [], action: { kind: "command", label: "적용 명령 보기", command: "anchormind db separate-role" }
  };
}

async function crossOwnerLinks({ pool, cached }) {
  const { total } = await cached("links", () => countCrossOwnerLinks(pool));
  if (total === 0) return null;
  return {
    count: total, text: `소유자가 다른 기억끼리 이어진 링크가 ${nf.format(total)}건 있다`, evidence: "검색 결과에는 나오지 않지만 그래프와 통계에 섞인다",
    names: [], action: { kind: "view", label: "링크 정리하기", view: "graph", params: { view: "links", owner: "other" } }
  };
}

async function adminsWithoutTotp({ pool }) {
  const { rows } = await pool.query(
    `SELECT id, username AS name FROM ${SCHEMA}.admin_users WHERE status = 'active' AND totp_enabled_at IS NULL ORDER BY username`);
  if (rows.length === 0) return null;
  return {
    count: rows.length, text: `관리자 ${nf.format(rows.length)}명이 TOTP를 등록하지 않았다`, evidence: "비밀번호만 알면 로그인할 수 있다",
    names: names(rows), action: { kind: "view", label: "계정 열기", view: "adminUsers" }
  };
}

function singleLlm({ env, raw, counts }) {
  const primary = env.get("LLM_PRIMARY").value;
  if (!primary || primary === "none" || hasFallback(raw.LLM_FALLBACKS)) return null;
  const failed = counts.items.get(USAGE.LLM_FAILED)?.count ?? 0;
  return {
    count: 1, text: "LLM이 하나뿐이라 멈추면 요약과 모순 판정도 멈춘다",
    evidence: failed > 0 ? `최근 30일 동안 응답하지 않은 횟수 ${nf.format(failed)}번` : "",
    names: [], action: { kind: "question", label: "예비 모델 넣기", topic: "models", question: "llm" }
  };
}

function hasFallback(raw) {
  try {
    return JSON.parse(raw || "[]").length > 0;
  } catch {
    return false;
  }
}

const OPEN_KEY_SQL = `SELECT id, name FROM ${T_KEYS}
  WHERE status = 'active' AND expires_at IS NULL AND COALESCE(cardinality(allowed_cidrs), 0) = 0 ORDER BY last_used_at DESC NULLS LAST`;

async function openKeys({ pool }) {
  const { rows } = await pool.query(OPEN_KEY_SQL);
  if (rows.length === 0) return null;
  return {
    count: rows.length, text: `만료일도 허용 주소도 없는 키가 ${nf.format(rows.length)}개 있다`, evidence: "키가 새어 나가면 어디서든 계속 쓸 수 있다",
    names: names(rows), action: { kind: "view", label: "키 설정 열기", view: "keys", params: { check: "open" } }
  };
}

async function staleKeys({ pool }) {
  const { rows } = await pool.query(
    `SELECT id, name, COALESCE('마지막 사용 ' || to_char(last_used_at, 'YYYY-MM-DD'), '쓴 적 없음') AS note FROM ${T_KEYS}
      WHERE status = 'active' AND COALESCE(last_used_at, created_at) < NOW() - make_interval(days => $1)
      ORDER BY COALESCE(last_used_at, created_at)`, [STALE_KEY_DAYS]);
  if (rows.length === 0) return null;
  return {
    count: rows.length, text: `${STALE_KEY_DAYS}일 넘게 쓰지 않은 키 ${nf.format(rows.length)}개가 아직 살아 있다`, evidence: "",
    names: names(rows), action: { kind: "view", label: "키 골라 중지하기", view: "keys", params: { check: "stale" } }
  };
}

/** 급한 순서 */
const CHECKS = Object.freeze({
  workspace_read : limitedKeysReadingOutside,
  loose_settings : looseSettings,
  row_security   : rowSecurityOff,
  cross_owner    : crossOwnerLinks,
  admin_totp     : adminsWithoutTotp,
  single_llm     : singleLlm,
  open_keys      : openKeys,
  stale_keys     : staleKeys
});

export const ATTENTION_ITEMS = Object.freeze(Object.keys(CHECKS));

const cache = new Map();

async function cached(name, load) {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < HEAVY_CACHE_MS) return hit.value;
  const value = await load();
  cache.set(name, { at: Date.now(), value });
  return value;
}

/** 링크를 정리했거나 역할을 나눈 뒤 바로 다시 세게 한다. */
export const resetAttentionCache = () => cache.clear();

async function readAcks(pool) {
  const { rows } = await pool.query(
    `SELECT item, reason, count_at::float8 AS count_at, acked_by, acked_at, acked_at > NOW() - make_interval(days => $1) AS fresh FROM ${T_ACKS}`, [ACK_DAYS]);
  return new Map(rows.map((r) => [r.item, r]));
}

/**
 * @param {import("pg").Pool} pool
 * @param {{ env: Map<string, object>, raw: Record<string, string|undefined>, counts: object }} state
 *        env는 effectiveValues 결과, raw는 저장한 값을 얹은 환경, counts는 최근 30일 합계
 * @returns {Promise<{ open: object[], kept: object[] }>} open은 확인이 필요한 것, kept는 이대로 두기로 한 것
 */
export async function findAttention(pool, state) {
  const acks  = await readAcks(pool);
  const found = await Promise.all(Object.entries(CHECKS).map(async ([id, check]) => {
    try {
      const item = await check({ pool, cached, ...state });
      return item && { id, ...item };
    } catch (err) {
      logWarn(`[Settings] 점검 ${id}을 하지 못했다: ${err.message}`);
      return null;
    }
  }));
  const open = [];
  const kept = [];
  for (const item of found.filter(Boolean)) {
    const ack = acks.get(item.id);
    if (ack?.fresh && item.count <= ack.count_at) kept.push({ ...item, kept: { reason: ack.reason, by: ack.acked_by, at: ack.acked_at } });
    else open.push(item);
  }
  return { open, kept };
}

/** 이대로 둔다. count는 화면이 보여 준 건수이고, 이보다 늘면 다시 나온다. */
export async function acknowledge(pool, { item, reason, count, actor }) {
  await pool.query(
    `INSERT INTO ${T_ACKS} (item, reason, count_at, acked_by, acked_at) VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (item) DO UPDATE SET reason = EXCLUDED.reason, count_at = EXCLUDED.count_at, acked_by = EXCLUDED.acked_by, acked_at = NOW()`,
    [item, reason, count, actor]);
}

/** 이대로 두기로 한 결정을 취소한다. */
export async function unacknowledge(pool, item) {
  await pool.query(`DELETE FROM ${T_ACKS} WHERE item = $1`, [item]);
}
