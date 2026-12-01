/**
 * DB 접속 주소 준비
 *
 * 작성자: 최진호
 * 작성일: 2026-12-01
 *
 * migrate, backfill, cleanup 명령이 실행하는 스크립트는 DATABASE_URL을 읽는다.
 * DATABASE_URL이 없으면 POSTGRES_* 값으로 주소를 만들어 process.env에 넣는다.
 */

/**
 * @param {NodeJS.ProcessEnv} [env=process.env]
 */
export function ensureDatabaseUrl(env = process.env) {
  if (env.DATABASE_URL) return;
  const host     = env.POSTGRES_HOST     || "localhost";
  const port     = env.POSTGRES_PORT     || "5432";
  const db       = env.POSTGRES_DB       || "memento";
  const user     = env.POSTGRES_USER     || "postgres";
  const password = env.POSTGRES_PASSWORD || "";
  env.DATABASE_URL = `postgresql://${user}:${encodeURIComponent(password)}@${host}:${port}/${db}`;
}
