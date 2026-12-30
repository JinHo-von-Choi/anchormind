/**
 * 자주 하는 실수를 다음 세션에 알리기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 에이전트는 세션이 바뀌면 거부 응답에서 배운 것을 잊는다. 거부한 규칙을 키마다 하루 단위로 세어 두고(rejection-tracker.js),
 * 최근까지 여러 날 되풀이한 규칙 하나를 세션을 시작하는 context 응답에 싣는다. 여러 에이전트가 함께 쓰는 관리자 키와 키가
 * 없는 호출에는 싣지 않는다.
 */

import { ignoreError }                                      from "../ignored-errors.js";
import { SCHEMA }                                           from "../memory/schema.js";
import { MAX_EPISODE_FRAGMENT_LENGTH, MAX_FRAGMENT_LENGTH } from "../memory/contentGuard.js";
import { REJECT_PREFIX }                                    from "../usage/daily-counts.js";
import { placeholder }                                      from "./placeholder.js";
import { TYPE_BLANK }                                       from "../symbolic/policy-fixes.js";

/** 최근 며칠의 거부를, 몇 번 이상, 며칠 이상 나왔고, 마지막이 며칠 안일 때 알리는가 */
const WINDOW_DAYS = 14;
const MIN_COUNT   = 5;
const MIN_DAYS    = 3;
const LAST_WITHIN = 7;

const rememberExample = (content, extra = {}) => ({
  tool: "remember", arguments: { content: placeholder(content), topic: placeholder("프로젝트 이름"), type: TYPE_BLANK, ...extra }
});

const projectSlot = () => placeholder("저장소의 git 최상위 폴더 이름");

/** 규칙마다 잘못한 일과 맞는 방법. 규칙 이름만으로 맞는 호출을 적을 수 있는 것만 둔다. */
const LESSONS = Object.freeze({
  content_too_long: () => ({
    what   : "본문이 길이 상한을 넘어",
    how    : `한 기억에는 사실 하나를 ${MAX_FRAGMENT_LENGTH}자 이내로 적고, 사실이 여럿이면 batch_remember로 나눠 저장하세요. 작업 경과는 type="episode"로 ${MAX_EPISODE_FRAGMENT_LENGTH}자까지 적습니다.`,
    example: rememberExample(`사실 하나를 ${MAX_FRAGMENT_LENGTH}자 이내로`)
  }),
  content_too_short: () => ({
    what: "본문이 너무 짧아", how: "무엇이 어떻다는 문장으로 적으세요.", example: rememberExample("무엇이 어떻다는 문장")
  }),
  content_url_only: () => ({
    what: "링크만 보내", how: "무엇에 관한 링크인지 함께 적으세요.", example: rememberExample("무엇에 관한 링크인지와 주소")
  }),
  workspace_missing: () => ({
    what: "workspace가 없어", how: "세션을 시작할 때 context에 프로젝트 이름을 넣으면 그 세션의 호출에 그대로 쓰입니다.",
    example: { tool: "context", arguments: { workspace: projectSlot() } }
  }),
  workspace_not_project: () => ({
    what: "프로젝트가 아닌 폴더를 workspace로 보내", how: "하위 폴더에서 일해도 저장소의 git 최상위 폴더 이름을 넣으세요.",
    example: { tool: "context", arguments: { workspace: projectSlot() } }
  }),
  workspace_switched: () => ({
    what: "세션에 정한 것과 다른 workspace로 불러", how: "다른 프로젝트로 옮길 때는 context를 먼저 부르세요.",
    example: { tool: "context", arguments: { workspace: placeholder("새로 작업할 프로젝트 이름") } }
  }),
  placeholder_value: () => ({
    what: "예시의 빈자리(<<…>>)를 채우지 않고 보내", how: "빈자리는 직접 확인한 값으로 바꾸고, 넣을 값이 없으면 그 인자를 빼세요."
  }),
  ids_with_search: () => ({
    what: "recall의 ids를 검색 인자와 함께 보내", how: "본문을 열 때는 ids만, 찾을 때는 text나 keywords만 보내세요.",
    example: { tool: "recall", arguments: { ids: [placeholder("열 기억의 id")] } }
  }),
  unknown_field: () => ({ what: "도구에 없는 인자를 넣어", how: "인자 이름은 도구 설명에 적힌 것만 쓰세요." })
});

const FIND_SQL = `
  SELECT item, sum(count)::int AS n, count(DISTINCT day)::int AS days
    FROM ${SCHEMA}.usage_daily_counts
   WHERE key_id = $1 AND item = ANY($2::text[]) AND day > CURRENT_DATE - ${WINDOW_DAYS}
   GROUP BY item
  HAVING sum(count) >= ${MIN_COUNT} AND count(DISTINCT day) >= ${MIN_DAYS} AND max(day) >= CURRENT_DATE - ${LAST_WITHIN}
   ORDER BY n DESC, item
   LIMIT 1`;

const ITEMS = Object.keys(LESSONS).map(rule => `${REJECT_PREFIX}${rule}`);

/**
 * @param {{ query: Function }|null} pool
 * @param {string|null} keyId
 * @returns {Promise<object[]>} 안내 후보(guidance.js). 읽지 못하면 빈 배열
 */
export async function recurringMistakeHints(pool, keyId) {
  if (!pool || !keyId) return [];
  const { rows } = await pool.query(FIND_SQL, [keyId, ITEMS]).catch(ignoreError("guidance.recurring_mistake", { rows: [] }));
  if (rows.length === 0) return [];
  const [{ item, n, days }] = rows;
  const rule = item.slice(REJECT_PREFIX.length);
  const { what, how, example } = LESSONS[rule]();
  return [{
    signal    : "recurring_mistake",
    suggestion: `최근 ${WINDOW_DAYS}일 동안 이 키로 부른 호출이 ${what} ${n}번 거부됐습니다. ${how}`,
    ...(example ? { example } : {}),
    basis     : { rule, count: n, days }
  }];
}
