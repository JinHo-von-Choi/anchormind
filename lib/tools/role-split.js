/**
 * 서버가 쓰는 DB 계정 나누기
 *
 * PostgreSQL은 표의 소유자에게 행 수준 보안을 적용하지 않는다. 서버가 소유자로 접속하면 키 사이의 격리를
 * 애플리케이션의 질의 조건만으로 지키게 된다. 여기서는 표를 읽고 쓰기만 하는 계정을 만들어, 질의 조건이
 * 빠져도 DB가 다른 키의 행을 돌려주지 않게 한다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { SCHEMA } from "../memory/schema.js";

export const DEFAULT_ROLE = "memento_app";

/** 계정 이름으로 받는 형식. SQL에 식별자로 넣는다. */
const ROLE_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

export function assertRoleName(role) {
  if (!ROLE_PATTERN.test(role)) throw new Error("계정 이름은 영문 소문자, 숫자, 밑줄로 63자까지 적는다");
}

/** 지금 접속한 계정이 계정을 만들고 권한을 줄 수 있는지, 확장이 어느 스키마에 있는지 본다. */
export async function inspectOwner(db, role) {
  const { rows: [state] } = await db.query(
    `SELECT current_user AS owner, current_database() AS database, r.rolsuper OR r.rolcreaterole AS can_create,
            pg_has_role(current_user, c.relowner, 'MEMBER') AS owns_tables,
            EXISTS (SELECT 1 FROM pg_roles x WHERE x.rolname = $1) AS exists,
            (SELECT o.rolname FROM pg_roles o WHERE o.oid = c.relowner) AS table_owner
       FROM pg_roles r, pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE r.rolname = current_user AND n.nspname = $2 AND c.relname = 'fragments'`, [role, SCHEMA]);
  if (!state) throw new Error("기억을 저장하는 표가 없다. 먼저 anchormind migrate를 실행한다");
  const { rows } = await db.query(
    "SELECT DISTINCT n.nspname AS name FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname IN ('vector', 'pg_trgm') AND n.nspname <> 'pg_catalog'");
  const { rows: prewarm } = await db.query(
    "SELECT n.nspname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.proname = 'pg_prewarm' LIMIT 1");
  return { ...state, extensionSchemas: rows.map((r) => r.name), prewarmSchema: prewarm[0]?.name ?? null };
}

const id = (name) => `"${name.replace(/"/g, '""')}"`;

/**
 * 계정을 만들고 권한을 주는 SQL. 이미 있는 계정이면 비밀번호와 속성을 맞춘다.
 *
 * @param {{ role: string, password: string, state: object }} input
 * @returns {string[]}
 */
export function roleSplitSql({ role, password, state }) {
  const who = id(role);
  return [
    `${state.exists ? "ALTER" : "CREATE"} ROLE ${who} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '${password}'`,
    `GRANT CONNECT ON DATABASE ${id(state.database)} TO ${who}`,
    ...[SCHEMA, ...state.extensionSchemas].map((name) => `GRANT USAGE ON SCHEMA ${id(name)} TO ${who}`),
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${SCHEMA} TO ${who}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${SCHEMA} TO ${who}`,
    `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${SCHEMA} TO ${who}`,
    `REVOKE INSERT, UPDATE, DELETE ON ${SCHEMA}.schema_migrations FROM ${who}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${id(state.table_owner)} IN SCHEMA ${SCHEMA} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${who}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${id(state.table_owner)} IN SCHEMA ${SCHEMA} GRANT USAGE, SELECT ON SEQUENCES TO ${who}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${id(state.table_owner)} IN SCHEMA ${SCHEMA} GRANT EXECUTE ON FUNCTIONS TO ${who}`,
    ...(state.prewarmSchema ? [`GRANT EXECUTE ON FUNCTION ${id(state.prewarmSchema)}.pg_prewarm(regclass, text, text, int8, int8) TO ${who}`] : [])
  ];
}
