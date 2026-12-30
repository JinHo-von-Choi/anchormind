/**
 * recall 응답의 안내 후보
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 서버가 확인한 사실만 말한다. 이번 검색에서 찾지 못한 것을 저장된 적이 없다고 말하지 않고, 오래됐다는 이유로 기억을
 * 고치거나 지우라고 하지 않는다. 실을 안내를 고르는 일은 guidance.js가 한다.
 */

import { resolveWorkspaceScope } from "../memory/read/WorkspaceScope.js";
import { DROP, placeholder }     from "./placeholder.js";

/** 결과를 줄이는 검색 조건. depth의 detail은 전체를 찾으므로 조건이 아니다. */
const FILTERS = Object.freeze([
  "type", "topic", "caseId", "resolutionStatus", "phase", "affect", "minImportance", "isAnchor", "timeRange", "threshold", "depth"
]);

const isFiltering = (args, name) => args[name] !== undefined && args[name] !== null && !(name === "depth" && args.depth === "detail");

const PROJECT = placeholder("프로젝트 이름");

function topicMismatch(args, candidates, globalOnly) {
  const listed = candidates.map(c => `${c.topic}(${c.count}건)`).join(", ");
  const names  = candidates.map(c => c.topic);
  return {
    signal    : "topic_mismatch",
    suggestion: `topic "${args.topic}"에 저장된 기억이 없습니다. 이름이 비슷한 topic: ${listed}. 찾던 이름이면 바꿔서 다시 찾으세요.` +
                (globalOnly ? " workspace를 넣지 않아 전역 기억에서만 찾았습니다." : ""),
    resend    : { topic: names.length === 1 ? names[0] : placeholder(`${names.join(", ")} 가운데 맞는 하나`), ...(globalOnly ? { workspace: PROJECT } : {}) },
    basis     : { topic_candidates: names.length }
  };
}

function noResults(args, globalOnly) {
  const filters = FILTERS.filter(name => isFiltering(args, name));
  const scope   = globalOnly ? " workspace를 넣지 않아 전역 기억에서만 찾았습니다. 프로젝트의 기억을 찾으려면 workspace를 넣으세요." : "";
  const advice  = filters.length > 0
    ? ` ${filters.join(", ")} 조건에 맞는 것만 찾았으므로, 조건을 빼면 나올 수 있습니다.`
    : " 저장할 때 다른 낱말을 썼을 수 있으니, 필요한 내용이면 다른 표현으로 한 번 더 찾으세요.";
  const resend  = filters.length > 0 ? Object.fromEntries(filters.map(name => [name, DROP])) : { text: placeholder("다른 표현으로 바꾼 질문"), query: DROP };
  return {
    signal    : "no_results",
    suggestion: `이번 검색에서 찾지 못했습니다.${scope || advice}`,
    resend    : globalOnly ? { workspace: PROJECT } : resend,
    basis     : { filters, global_only: globalOnly }
  };
}

function contradictionPending({ from, to }) {
  return {
    signal    : "contradiction_pending",
    suggestion: `이 결과에 서로 어긋난다고 표시된 기억 두 건(${from}, ${to})이 있습니다. 둘을 읽고 어느 쪽이 맞는지 지금 환경에서 확인하세요. ` +
                "확인하기 전에는 고치지 마세요. 확인했으면 맞는 사실을 remember로 저장하면서 supersedes에 틀린 쪽 id를 넣으세요.",
    example   : { tool: "recall", arguments: { ids: [from, to] } },
    targets   : [from, to],
    basis     : { relation: "contradicts" }
  };
}

/** id로 열지 못한 기억. workspace를 넣지 않았으면 다른 프로젝트의 기억이 빠졌을 수 있다. */
function missingIdsHint(missingIds, globalOnly) {
  return {
    signal    : "no_results",
    suggestion: `id ${missingIds.length}개를 열지 못했습니다(missing_ids). 지워졌거나 대체됐거나, 이 키나 workspace에서 볼 수 없는 기억입니다.` +
                (globalOnly ? " workspace를 넣지 않아 전역 기억에서만 찾았습니다." : ""),
    ...(globalOnly ? { resend: { workspace: PROJECT, ids: missingIds } } : {}),
    basis     : { missing: missingIds.length, global_only: globalOnly }
  };
}

/**
 * @param {object[]} fragments 응답에 실은 파편
 * @param {object}   args      recall 인자
 * @param {object}   [found]
 * @param {{ from: string, to: string }|null} [found.contradiction] 해소되지 않은 모순 한 쌍
 * @param {Array<{ topic: string, count: number }>} [found.topicCandidates] 0건일 때 이름이 비슷한 topic
 * @param {string[]} [found.missingIds] ids로 요청했지만 열지 못한 id
 * @param {boolean} [found.elsewhere] topic 밖이나 다른 workspace에서 찾았거나, 이미 준 파편만 남았다
 * @returns {object[]}
 */
export function recallHints(fragments, args, { contradiction = null, topicCandidates = [], elsewhere = false, missingIds = [] } = {}) {
  const globalOnly = resolveWorkspaceScope(args).mode === "global_only";
  const missing    = missingIds.length > 0 ? [missingIdsHint(missingIds, globalOnly)] : [];
  if (fragments.length > 0 || missing.length > 0) return contradiction ? [contradictionPending(contradiction), ...missing] : missing;
  if (topicCandidates.length > 0) return [topicMismatch(args, topicCandidates, globalOnly)];
  /** 다음 쪽이 비었거나 이미 다른 자리에 결과를 실었으면 찾지 못한 것이 아니다. */
  return elsewhere || args.cursor ? [] : [noResults(args, globalOnly)];
}
