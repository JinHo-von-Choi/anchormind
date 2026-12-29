/**
 * 서버 설정과 다르게 정한 키
 *
 * 설정 화면의 질문 아래에 "다르게 정한 키 N개"를 보여 줄 때 쓴다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { SCHEMA } from "../memory/schema.js";

const T_KEYS = `${SCHEMA}.api_keys`;

/** 질문 id마다 활성 키 가운데 서버 설정과 다르게 정한 키를 찾는 조건. $1은 새 키의 하루 한도다. */
const CONDITIONS = Object.freeze({
  egress     : "k.egress_policy IS NOT NULL AND k.egress_policy <> '{}'::jsonb",
  daily_limit: "k.daily_limit <> $1",
  retention  : `EXISTS (SELECT 1 FROM ${SCHEMA}.key_retention_policies p WHERE p.key_id = k.id AND (NOT p.auto_lifecycle OR p.no_expiry OR p.max_age_days IS NOT NULL))`
});

const NAMES_SHOWN = 5;

/**
 * @param {import("pg").Pool} pool
 * @param {{ dailyLimit: number }} server
 * @returns {Promise<Record<string, { count: number, keys: Array<{ id: string, name: string }> }>>}
 */
export async function keyOverrides(pool, { dailyLimit }) {
  const flags = Object.entries(CONDITIONS).map(([id, sql]) => `(${sql}) AS ${id}`).join(", ");
  const { rows } = await pool.query(
    `SELECT k.id, k.name, ${flags} FROM ${T_KEYS} k WHERE k.status = 'active' ORDER BY k.name`, [dailyLimit]);
  return Object.fromEntries(Object.keys(CONDITIONS).map((id) => {
    const keys = rows.filter((r) => r[id]);
    return [id, { count: keys.length, keys: keys.slice(0, NAMES_SHOWN).map((k) => ({ id: k.id, name: k.name })) }];
  }));
}
