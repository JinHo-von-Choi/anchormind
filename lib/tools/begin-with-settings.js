/**
 * 트랜잭션 시작과 트랜잭션 설정을 한 번에 보내기
 *
 * 행 수준 보안 범위를 거는 질의는 BEGIN, 설정, 질의, COMMIT이 한 묶음이다. recall 하나가 이런 묶음을 스무 개 넘게
 * 보내므로 BEGIN과 설정을 한 문장 묶음으로 합쳐 묶음마다 왕복을 하나 줄인다. 여러 문장을 한 번에 보내는 방식은
 * 바인딩을 받지 않으므로 이름과 값을 pg의 escapeLiteral로 감싼다.
 *
 * set_config(..., true)는 SET LOCAL과 같이 트랜잭션이 끝나면 풀린다. 같은 이름이 두 번 오면 뒤의 값이 남는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 */

import pg from "pg";

/**
 * 실패하면 트랜잭션이 열린 채 중단 상태일 수 있으므로 호출자가 ROLLBACK을 보낸다.
 *
 * @param {import("pg").PoolClient} client
 * @param {Array<[string, string]>} settings [이름, 값] 목록. 비어 있으면 BEGIN만 보낸다
 */
export async function beginWithSettings(client, settings) {
  const calls = settings.map(([name, value]) => `set_config(${pg.escapeLiteral(name)}, ${pg.escapeLiteral(value)}, true)`);
  await client.query(calls.length === 0 ? "BEGIN" : `BEGIN; SELECT ${calls.join(", ")}`);
}
