/**
 * remember, amend, batch_remember, reflect가 함께 쓰는 overflow 인자
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */
export const OVERFLOW_PARAM = {
  type       : "string",
  enum       : ["reject", "truncate"],
  description: "본문이 저장 상한(300자, episode 1000자)을 넘을 때의 처리. reject(기본)는 저장하지 않고 고치는 법을 돌려준다. " +
               "truncate는 상한까지 잘라 저장하고 content_truncated로 알린다. 응답을 읽고 고칠 수 없는 훅과 스크립트에서만 truncate를 쓴다.",
  examples   : ["truncate"]
};
