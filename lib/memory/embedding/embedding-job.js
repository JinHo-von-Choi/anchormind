/**
 * 임베딩 큐 항목
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 저장한 호출의 세션 id를 함께 싣는다. 임베딩을 만든 워커가 그 세션에서 답을 못 찾은 질문으로 새 기억이 나오는지
 * 확인한다(signals/QuestionCheck.js). 큐를 다른 서버가 처리해도 같은 세션의 질문을 찾을 수 있다.
 */

import { requestSession } from "../../request-session.js";

/**
 * @param {string} fragmentId
 * @returns {{ fragmentId: string, sessionId?: string }}
 */
export function embeddingJob(fragmentId) {
  const sessionId = requestSession();
  return sessionId ? { fragmentId, sessionId } : { fragmentId };
}
