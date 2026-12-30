/**
 * 지금 처리하는 도구 호출에서 질문과 저장을 맞춰 볼 세션 id
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 도구 처리기는 _sessionId를 유휴 시간으로 나눈 구간 id로 바꿔 쓴다. 같은 세션의 질문과 저장을 맞춰 보는 코드는 구간이
 * 바뀌어도 같은 값이 필요하므로, 요청을 처리하는 동안 전송 계층의 세션 id를 여기 둔다.
 *
 * 같은 키로 다시 접속한 클라이언트가 이어 쓰는 세션에는 다른 대화의 질문이 섞일 수 있다. 이런 세션에는 id를 두지 않아 질문을
 * 적거나 알리지 않는다.
 */

import { AsyncLocalStorage } from "node:async_hooks";

const storage = new AsyncLocalStorage();

/**
 * @template T
 * @param {string|null|undefined} sessionId
 * @param {() => T} fn
 * @returns {T}
 */
export const withRequestSession = (sessionId, fn) => storage.run(sessionId ?? null, fn);

/**
 * @param {string|null|undefined} sessionId
 * @param {{ sessionReused?: boolean }|null} sessionData
 * @returns {string|null}
 */
export const questionSessionId = (sessionId, sessionData) => (sessionData?.sessionReused === true ? null : sessionId ?? null);

/** @returns {string|null} 요청 밖이거나, 세션이 없거나, 질문을 적지 않는 세션이면 null */
export const requestSession = () => storage.getStore() ?? null;
