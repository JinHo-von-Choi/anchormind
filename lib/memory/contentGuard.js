/**
 * content 수신 길이 게이트.
 * 저장 상한(MAX_FRAGMENT_LENGTH=300, episode 1000)과 별개로,
 * 대용량 페이로드 수신 자체를 차단한다.
 *
 * 작성자: 최진호
 * 작성일: 2026-07-04
 */
import { inputError } from "../input-error.js";

export const MAX_CONTENT_INPUT_LENGTH = 4000;

/** 저장 본문 상한. 넘는 본문은 저장하지 않고 고치는 법을 돌려준다(MEMENTO_CONTENT_OVERFLOW). */
export const MAX_FRAGMENT_LENGTH         = 300;
export const MAX_EPISODE_FRAGMENT_LENGTH = 1000;

/** 본문이 저장 상한에서 잘렸다는 비차단 경고 규칙. hard gate 대상이 아니다. */
export const CONTENT_TRUNCATED_RULE = "contentTruncated";

export function validateContentInput(content) {
  if (typeof content === "string" && content.length > MAX_CONTENT_INPUT_LENGTH) {
    throw inputError(`content length ${content.length} exceeds max ${MAX_CONTENT_INPUT_LENGTH}`,
      [{ param: "content", rule: "content_too_long", limit: MAX_FRAGMENT_LENGTH, actual: content.length }]);
  }
}

/**
 * 서버 instructions 상단에 싣는 저장 계약. 수치는 위 상수에서 만들어 문구와 동작이 갈라지지 않게 한다.
 * 앞 줄바꿈 한 개와 뒤 빈 줄 한 개를 포함한다.
 */
export const STORAGE_CONTRACT_TEXT = `
## 저장 계약

- 파편은 1~2개의 원자적 사실이다. 본문은 ${MAX_FRAGMENT_LENGTH}자 이내(type=episode는 ${MAX_EPISODE_FRAGMENT_LENGTH}자).
- 상한을 넘으면 저장하지 않고 거부한다. 긴 내용은 사실마다 파편을 나눠 저장한다.

`;
