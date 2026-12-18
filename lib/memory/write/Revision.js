/**
 * 파편의 판 번호
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 화면이 파편을 읽은 뒤 다른 곳에서 그 파편이 바뀌었는지 판정하는 값이다. 수정할 때마다 늘어나는 이전 판 번호와,
 * 수정 이력을 남기지 않고 바뀌는 열(workspace, 키, 닫힌 시각)을 합친다. 접근 횟수처럼 조회만으로 바뀌는 열은 넣지 않는다.
 */

import { SCHEMA } from "../schema.js";

/**
 * 파편 행에서 판 번호를 계산하는 SQL 식.
 *
 * @param {string} alias 파편 표 별칭
 * @returns {string}
 */
export function revisionSql(alias) {
  return `md5(concat_ws('|',
            COALESCE((SELECT max(v.id) FROM ${SCHEMA}.fragment_versions v WHERE v.fragment_id = ${alias}.id), 0),
            COALESCE(${alias}.workspace, ''), COALESCE(${alias}.key_id, ''), COALESCE(extract(epoch FROM ${alias}.valid_to)::text, '')))`;
}

/**
 * 잠근 파편의 판 번호가 읽을 때와 같은지 본다.
 *
 * @param {import("pg").PoolClient} client 파편 행을 FOR UPDATE로 잠근 연결
 * @param {string} id
 * @param {string|undefined} expected 읽을 때의 판 번호. 없으면 검사하지 않는다
 * @returns {Promise<boolean>}
 */
export async function revisionMatches(client, id, expected) {
  if (expected === undefined) return true;
  const revision = revisionSql("f");
  const { rows } = await client.query(`SELECT ${revision} AS revision FROM ${SCHEMA}.fragments f WHERE f.id = $1`, [id]);
  return rows[0]?.revision === expected;
}
