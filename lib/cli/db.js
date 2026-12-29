/**
 * CLI: db - 서버가 쓰는 DB 계정 나누기
 *
 *   separate-role [--role NAME] [--dry-run] [--write]
 *       표의 소유자가 아닌 접속 계정을 만들고 필요한 권한만 준다. 새 계정으로 접속해 행 수준 보안이 적용되는지
 *       확인한 뒤 .env에 적을 값을 보여 준다. --write를 주면 .env에 바로 적는다. 서버는 다시 시작해야 새 계정을 쓴다.
 *
 * 소유자 계정의 주소는 MEMENTO_DB_OWNER_URL에 남아, 마이그레이션과 임베딩 열 변경이 그 계정으로 일한다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { randomBytes } from "node:crypto";
import path from "node:path";
import pg from "pg";

import { DB_HOST, DB_NAME, DB_PASSWORD, DB_PORT, DB_USER, dbOwnerUrl } from "../config.js";
import { inspectRuntimeRls } from "../memory/admin/RuntimeRls.js";
import { withOwnerClient } from "../tools/db-owner.js";
import { ignoreError } from "../ignored-errors.js";
import { shutdownPool } from "../tools/db.js";
import { DEFAULT_ROLE, assertRoleName, inspectOwner, roleSplitSql } from "../tools/role-split.js";
import { updateEnvFile } from "./_envFile.js";

export const usage = [
  "Usage: memento-mcp db <subcommand> [options]",
  "",
  "Subcommands:",
  "  separate-role [--role NAME] [--dry-run] [--write]",
  "      Create a DB account that does not own the tables and give it only the privileges the server needs,",
  "      so PostgreSQL row-level security keeps API keys apart even if a query misses its key condition.",
  `      Default role name: ${DEFAULT_ROLE}. Prints the .env values, or writes them with --write.`,
  "",
  "Options:",
  "  --dry-run   Show the SQL without running it",
  "  --write     Update the .env file in the current directory (or DOTENV_CONFIG_PATH)",
].join("\n");

const HIDDEN = "********";

const ownerUrl = () => dbOwnerUrl()
  ?? `postgresql://${encodeURIComponent(DB_USER)}:${encodeURIComponent(DB_PASSWORD)}@${DB_HOST}:${DB_PORT}/${encodeURIComponent(DB_NAME)}`;

/** 새 계정으로 접속해 정책이 적용되는지 본다. */
async function verifyRole(role, password) {
  const pool = new pg.Pool({ host: DB_HOST, port: DB_PORT, database: DB_NAME, user: role, password, max: 1 });
  try {
    const state = await inspectRuntimeRls(pool);
    if (!state.ok) throw new Error(`새 계정에 행 수준 보안이 적용되지 않는다: ${JSON.stringify({ missing: state.missing, tables: state.tables.filter((t) => !t.active || t.owner || t.elevated).map((t) => t.table) })}`);
  } finally {
    await pool.end();
  }
}

async function runStatements(client, statements) {
  await client.query("BEGIN");
  try {
    for (const sql of statements) await client.query(sql);
    await client.query("COMMIT");
  } catch (err) {
    // 원래 오류를 다시 던지므로 ROLLBACK 실패는 덮는다
    await client.query("ROLLBACK").catch(ignoreError("cli.db_rollback"));
    throw err;
  }
}

function printEnv(values) {
  console.log("\n.env의 값을 아래로 바꾸고 서버를 다시 시작한다. 비밀번호가 들어 있으니 안전하게 보관한다.\n");
  for (const [name, value] of Object.entries(values)) console.log(`${name}=${value}`);
}

async function separateRole(args) {
  const role = typeof args.role === "string" ? args.role : DEFAULT_ROLE;
  assertRoleName(role);
  if (role === DB_USER && !dbOwnerUrl()) throw new Error("지금 서버가 쓰는 계정과 다른 이름을 적는다");
  const password = randomBytes(24).toString("base64url");
  await withOwnerClient(async (client) => {
    const state = await inspectOwner(client, role);
    const sql   = roleSplitSql({ role, password, state });
    if (args["dry-run"]) {
      console.log(sql.map((line) => `${line.replace(password, HIDDEN)};`).join("\n"));
      return;
    }
    if (!state.can_create || !state.owns_tables) {
      console.log(`지금 계정(${state.owner})은 계정을 만들거나 표의 권한을 줄 수 없다. DB 관리자가 아래 SQL을 실행한다.\n`);
      console.log(sql.map((line) => `${line.replace(password, "<새 비밀번호>")};`).join("\n"));
      process.exitCode = 1;
      return;
    }
    await runStatements(client, sql);
    await verifyRole(role, password);
    console.log(`접속 계정 ${role}을 만들고, 이 계정에 행 수준 보안이 적용되는 것을 확인했다.`);
    const values = { POSTGRES_USER: role, POSTGRES_PASSWORD: password, MEMENTO_DB_OWNER_URL: ownerUrl(), MEMENTO_DB_REQUIRE_RLS: "true" };
    if (!args.write) return printEnv(values);
    const file = updateEnvFile(process.env.DOTENV_CONFIG_PATH || path.resolve(".env"), values);
    console.log(`${file}에 새 접속 정보를 적었다. 서버를 다시 시작하면 새 계정으로 접속한다.`);
  });
}

export default async function db(args) {
  try {
    if (args._[0] !== "separate-role") {
      console.log(usage);
      process.exitCode = args._[0] ? 1 : 0;
      return;
    }
    await separateRole(args);
  } finally {
    await shutdownPool();
  }
}
