/**
 * 입력 거부 오류
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 서버가 호출 인자를 받아들이지 않을 때 던진다. problems는 어느 인자가 어떤 규칙에 걸렸는지이고, 도구 응답을 만드는
 * 쪽(lib/tools/rejection-guide.js)이 규칙마다 고치는 법과 예시를 붙인다. code는 JSON-RPC의 잘못된 인자 코드다.
 */

export const INVALID_PARAMS_CODE = -32602;

/**
 * @typedef {Object} InputProblem
 * @property {string}   param         문제가 된 인자
 * @property {string}   rule          규칙 이름(rejection-guide.js의 RULE_GUIDES 키)
 * @property {string}   [did_you_mean] 대신 쓸 인자 이름
 * @property {Array}    [allowed]     허용 값
 * @property {number}   [limit]       상한이나 하한
 * @property {number}   [actual]      보낸 값의 길이나 개수
 */

/**
 * @param {string} message 응답의 error 첫 줄
 * @param {InputProblem[]} problems
 * @returns {Error & { code: number, problems: InputProblem[] }}
 */
export function inputError(message, problems) {
  const err    = new Error(message);
  err.code     = INVALID_PARAMS_CODE;
  err.problems = problems;
  return err;
}
