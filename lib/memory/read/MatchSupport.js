/**
 * MatchSupport - 상위 결과를 얼마나 믿을 수 있는지 재는 신호
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 질의의 낱말이 결과에 나왔다는 사실만으로는 질문에 답이 되는 기억을 찾았는지 알 수 없다. 저장된 답이 없어도 비슷한
 * 낱말이 든 파편은 거의 항상 나온다. 그래서 낱말 검색(l1, l2, lexical)과 의미 검색(l3)이 같은 파편을 찾았는지 함께 본다.
 *
 * 기준은 tool_feedback으로 정했다. 두 검색이 함께 찾은 파편이 상위 5건에 하나도 없으면 결과가 충분했다는 답이 26%,
 * 하나 이상이면 59%였다. 기준을 "1건 이하"로 올리면 충분했던 검색의 19%까지 약하다고 판정한다.
 *
 * 최고 유사도는 쓰지 않는다. 저장된 답이 있는 질문과 없는 질문의 최고 유사도가 거의 같아 둘을 가르지 못한다.
 */

import { rankChannels } from "./RankFusion.js";

/** 근거 상태를 정할 때 보는 상위 결과 수 */
export const SUPPORT_TOP = 5;

const WORD_CHANNELS = ["l1", "l2", "lexical"];

/**
 * 상위 결과 가운데 두 검색이 함께 찾은 파편 수. text 질의가 아니거나 한쪽 검색이 후보를 하나도 내지 않았으면 비교할 수
 * 없으므로 null이다.
 *
 * @param {Object[]} ranked     최종 순위의 결과
 * @param {Object[]} candidates 검색 후보(내부 필드를 지우기 전)
 * @param {{text?: string}} params recall 인자
 * @returns {{agree: number, of: number}|null}
 */
export function matchSupport(ranked, candidates, params) {
  if (!params.text) return null;
  const byWord    = new Set();
  const byMeaning = new Set();
  for (const f of candidates) {
    const channels = rankChannels(f) ?? [];
    if (channels.includes("l3")) byMeaning.add(f.id);
    if (WORD_CHANNELS.some(channel => channels.includes(channel))) byWord.add(f.id);
  }
  if (byWord.size === 0 || byMeaning.size === 0) return null;

  const top = ranked.slice(0, SUPPORT_TOP);
  return { agree: top.filter(f => byWord.has(f.id) && byMeaning.has(f.id)).length, of: top.length };
}

/**
 * 상위 결과에 두 검색이 함께 찾은 파편이 하나도 없는지. 비교하지 못한 결과는 약하다고 보지 않는다.
 *
 * @param {{agree: number}|null|undefined} support
 * @returns {boolean}
 */
export function isWeakMatch(support) {
  return support != null && support.agree === 0;
}
