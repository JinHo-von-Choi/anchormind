/**
 * 예시의 빈자리
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 서버가 모르는 값은 예시에 <<무엇을 넣을지>>로 비워 둔다. 빈자리를 채우지 않고 그대로 보낸 호출은 findPlaceholder로
 * 찾아 거부한다. 기억 계층의 모듈이 불러오는 시점에 이 값을 쓰므로 다른 모듈을 불러오지 않는다.
 */

/** 예시에서 인자를 뺄 때 쓰는 값. 멱등 응답이 안내 후보를 JSON으로 기록하므로 문자열이다. */
export const DROP = "__drop__";

/**
 * 호출자가 채울 자리.
 *
 * @param {string} text 무엇을 넣을지
 * @returns {string}
 */
export const placeholder = text => `<<${text}>>`;

/** 값 전체가 빈자리 표시인가. 본문에 든 일반 꺾쇠는 해당하지 않는다. */
const PLACEHOLDER = /^<<[^<>]*[가-힣][^<>]*>>$/;

/**
 * 채우지 않은 빈자리가 든 인자 이름. 배열과 객체 안까지 본다.
 *
 * @param {object} args
 * @returns {string|null}
 */
export function findPlaceholder(args) {
  const holds = value => {
    if (typeof value === "string") return PLACEHOLDER.test(value.trim());
    return value !== null && typeof value === "object" && Object.values(value).some(holds);
  };
  return Object.keys(args).find(key => !key.startsWith("_") && holds(args[key])) ?? null;
}
