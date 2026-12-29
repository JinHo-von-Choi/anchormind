/**
 * 표를 바꾸는 DB 연결
 *
 * 서버가 표의 소유자가 아닌 계정으로 접속하는 설치(anchormind db separate-role)에서는 열과 색인을 만들 수 없다.
 * MEMENTO_DB_OWNER_URL이 있으면 그 계정으로, 없으면 서버의 연결로 일한다. 색인을 만드는 동안 오래 걸리므로 질의
 * 시간 제한을 두지 않는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import pg from "pg";
import { buildSearchPath, dbOwnerUrl, ensurePgvectorSchema } from "../config.js";
import { SCHEMA } from "../memory/schema.js";
import { ignoreError } from "../ignored-errors.js";
import { getPrimaryPool } from "./db.js";

const CONNECT_TIMEOUT_MS = 10_000;

/** 소유자 연결이 따로 정해져 있는지 */
export const hasOwnerConnection = () => dbOwnerUrl() !== null;

async function openClient() {
  if (!hasOwnerConnection()) {
    const client = await getPrimaryPool().connect();
    return { client, close: (err) => client.release(err) };
  }
  const client = new pg.Client({ connectionString: dbOwnerUrl(), connectionTimeoutMillis: CONNECT_TIMEOUT_MS, application_name: "memento-mcp:owner" });
  client.on("error", () => {});
  await client.connect();
  return { client, close: () => client.end().catch(ignoreError("db_owner.close")) };
}

/**
 * @param {(client: import("pg").ClientBase) => Promise<T>} work
 * @returns {Promise<T>}
 * @template T
 */
export async function withOwnerClient(work) {
  const { client, close } = await openClient();
  let failure;
  try {
    await ensurePgvectorSchema(client);
    await client.query(buildSearchPath(SCHEMA));
    await client.query("SET statement_timeout = 0");
    return await work(client);
  } catch (err) {
    failure = err;
    throw err;
  } finally {
    await client.query("RESET statement_timeout").catch(ignoreError("db_owner.close"));
    await close(failure);
  }
}
