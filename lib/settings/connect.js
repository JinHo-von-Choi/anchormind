/**
 * 설정을 읽을 DB 연결
 *
 * 기동 전에는 연결 풀(lib/tools/db.js)을 만들 수 없다. 풀이 lib/config.js를 가져와 저장한 값을 얹기 전의
 * 환경으로 굳기 때문이다. 접속 정보는 저장 대상이 아니므로 환경 변수에서 바로 읽는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import os from "node:os";
import pg from "pg";
import { ignoreError } from "../ignored-errors.js";

const CONNECT_TIMEOUT_MS = 5_000;
const QUERY_TIMEOUT_MS   = 10_000;

/** 접속할 DB가 정해져 있는지. 이름이 없으면 저장한 설정도 없다. */
export function databaseConfigured(env) {
  return Boolean(env.POSTGRES_DB || env.DB_NAME);
}

/**
 * 짧게 쓰고 닫는 연결 하나로 일을 한다.
 *
 * @param {Record<string, string|undefined>} env
 * @param {(client: import("pg").Client) => Promise<T>} work
 * @returns {Promise<T>}
 * @template T
 */
export async function withSettingsClient(env, work) {
  const client = new pg.Client({
    host                   : env.POSTGRES_HOST || env.DB_HOST || undefined,
    port                   : Number(env.POSTGRES_PORT || env.DB_PORT) || 5432,
    database               : env.POSTGRES_DB || env.DB_NAME,
    user                   : env.POSTGRES_USER || env.DB_USER || undefined,
    password               : env.POSTGRES_PASSWORD || env.DB_PASSWORD || undefined,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    query_timeout          : QUERY_TIMEOUT_MS,
    application_name       : "memento-mcp:settings"
  });
  /** 연결이 끊겨도 처리되지 않은 오류로 프로세스가 끝나지 않게 한다. 실패는 진행 중인 질의가 알린다. */
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(ignoreError("settings.disconnect"));
  }
}

/** 같은 DB를 쓰는 서버를 구분하는 이름. 재시작해도 그대로다. */
export function instanceId(env) {
  return `${os.hostname()}:${env.PORT || "57332"}`;
}
