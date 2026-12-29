/**
 * MissStage - 정답을 찾지 못한 질의가 어느 단계에서 놓쳤는지 가른다
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 정답이 결과에 없다는 사실만으로는 무엇을 고칠지 알 수 없다. 조건을 하나씩 풀어 다시 검색해 원인을 셋으로 나눈다.
 *
 *   budget     토큰 예산을 넉넉히 주면 같은 건수 안에 나온다
 *   ranking    건수를 늘리면 뒤쪽 순위에 나온다
 *   candidate  그래도 나오지 않는다. 검색 계층이 후보로 찾지 못했다
 */

/** 예산 제약이 사라지는 토큰 예산과 recall이 한 번에 돌려주는 최대 건수 */
const WIDE_TOKEN_BUDGET = 100_000;
const WIDE_PAGE_SIZE    = 50;

export const MISS_STAGES = Object.freeze(["candidate", "ranking", "budget"]);

/**
 * @param {(overrides: {tokenBudget?: number, pageSize?: number}) => Promise<Object[]>} search 같은 질의를 조건만 바꿔 다시 검색하는 함수
 * @param {(fragments: Object[]) => boolean} isFound 정답이 결과에 있는지
 * @returns {Promise<"candidate"|"ranking"|"budget">}
 */
export async function missStage(search, isFound) {
  if (isFound(await search({ tokenBudget: WIDE_TOKEN_BUDGET }))) return "budget";
  if (isFound(await search({ tokenBudget: WIDE_TOKEN_BUDGET, pageSize: WIDE_PAGE_SIZE }))) return "ranking";
  return "candidate";
}

/**
 * 단계별 건수.
 *
 * @param {Array<{missStage?: string}>} rows
 * @returns {Record<string, number>}
 */
export function countMissStages(rows) {
  return Object.fromEntries(MISS_STAGES.map(stage => [stage, rows.filter(r => r.missStage === stage).length]));
}
