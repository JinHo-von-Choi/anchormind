/**
 * 못 찾은 질문에 관한 안내
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 질문 원문이 든 안내는 도구 처리가 모두 끝난 뒤에 붙인다. 멱등 응답은 DB에 기록되므로 처리기 안에서 붙이면 질문이
 * DB에 남는다.
 */

import { logWarn }                                                    from "../logger.js";
import { normalizeInsufficiencyReason, normalizeIrrelevanceReason }   from "../memory/signals/FeedbackReason.js";
import { questionLabel }                                              from "../memory/signals/QuestionCheck.js";
import { dropNotices, openQuestions, pendingNotices, updateQuestion } from "../memory/signals/OpenQuestions.js";
import { echoArguments }                                              from "./echo-args.js";
import { placeholder }                                                from "./placeholder.js";
import { withHints }                                                  from "./policy-suggestions.js";
import { TYPE_BLANK }                                                 from "../symbolic/policy-fixes.js";

/** 알림을 싣는 도구 */
const MEMORY_TOOLS = new Set(["context", "recall", "remember", "batch_remember", "amend", "link", "tool_feedback", "reflect"]);

/** reflect 응답에 적는 질문 수 */
const UNANSWERED_MAX = 3;

/** 답을 못 찾았다고 보는 이유. 이유 없이 부족했다고 답한 것도 여기에 든다. */
const UNANSWERED_REASONS = new Set(["not_stored", "missing_detail", "too_few"]);

function leftUnanswered(args) {
  const reason = normalizeInsufficiencyReason(args) ?? normalizeIrrelevanceReason(args);
  return reason ? UNANSWERED_REASONS.has(reason) : args.relevant === true && args.sufficient === false;
}

/** 다음 쪽을 여는 호출. 처음 보낸 글은 되돌려 싣지 않는다. */
function nextPageHint(question) {
  return {
    signal    : "too_few",
    suggestion: "그 검색에는 다음 쪽이 있습니다. 같은 조건에 cursor를 더해 부르면 이어서 나옵니다.",
    example   : { tool: "recall", arguments: echoArguments("recall", question.args, { cursor: question.nextCursor }) },
    basis     : { has_next: true }
  };
}

/** 피드백이 가리키는 질문에 답을 못 찾았는지 표시한다. 일부만 나왔다는 답이면 다음 쪽을 여는 호출을 싣는다. */
async function feedbackHints({ args, sessionId }) {
  const eventId  = args.search_event_id ?? args.searchEventId;
  const question = await updateQuestion(sessionId, args._keyId ?? null, eventId, { open: leftUnanswered(args) });
  return normalizeInsufficiencyReason(args) === "too_few" && question?.nextCursor ? [nextPageHint(question)] : [];
}

function storedNotFound({ fragmentId, question, rank, words, keywords }, sessionId) {
  const place = rank === null ? "결과에 나오지 않습니다" : `${rank}위입니다`;
  return {
    signal    : "stored_not_found",
    suggestion: `이 세션에서 저장한 기억 ${fragmentId}는 앞서 답을 못 찾은 질문 "${question}"으로 다시 찾으면 ${place}. ` +
                `질문에는 있고 이 기억에는 없는 낱말: ${words.join(", ")}. 이 기억이 그 질문의 답일 때만 맞는 낱말을 키워드에 더하세요. ` +
                "amend의 keywords는 전체를 바꾸므로 기존 키워드를 함께 보냅니다.",
    example   : { tool: "amend", arguments: { id: fragmentId, keywords: [...keywords, placeholder("질문에서 이 기억을 가리키는 낱말")] } },
    targets   : [fragmentId],
    basis     : { rank },
    onShown   : () => dropNotices(sessionId, notice => notice.fragmentId === fragmentId)
  };
}

/** 이미 고치고 있는 파편의 알림은 싣지 않는다. */
async function noticeHints({ tool, args, sessionId }) {
  const notices = await pendingNotices(sessionId);
  if (tool === "amend" && notices.some(notice => notice.fragmentId === args.id)) {
    await dropNotices(sessionId, notice => notice.fragmentId === args.id);
  }
  return notices.filter(notice => tool !== "amend" || notice.fragmentId !== args.id).map(notice => storedNotFound(notice, sessionId));
}

async function unansweredHint({ sessionId }) {
  const left = (await openQuestions(sessionId)).filter(question => !question.related).slice(0, UNANSWERED_MAX);
  if (left.length === 0) return [];
  return [{
    signal    : "unanswered_questions",
    suggestion: `이 세션에서 답을 못 찾은 질문이 남아 있습니다: ${left.map(({ args }) => `"${questionLabel(args)}"`).join(", ")}. ` +
                "답을 알아냈는데 아직 저장하지 않았으면 저장하고, 모르면 그대로 두세요. 방금 저장한 기억은 아직 확인하지 않았습니다.",
    example   : { tool: "remember", arguments: { content: placeholder("알아낸 사실"), topic: placeholder("프로젝트 이름"), type: TYPE_BLANK } },
    basis     : { open: left.length }
  }];
}

/** 도구마다 더 보는 것 */
const BY_TOOL = Object.freeze({ tool_feedback: feedbackHints, reflect: unansweredHint });

/**
 * 이 세션의 질문에 관한 안내 후보를 응답에 더한다. 실패해도 응답은 그대로 나간다.
 *
 * @param {{ tool: string, args: object, sessionId: string|null }} call
 * @param {Object} result 도구 결과
 * @param {boolean} failed
 * @returns {Promise<Object>}
 */
export async function withQuestionHints(call, result, failed) {
  if (failed || !call.sessionId || !MEMORY_TOOLS.has(call.tool)) return result;
  try {
    const own = await BY_TOOL[call.tool]?.(call) ?? [];
    return withHints(result, [...own, ...await noticeHints(call)]);
  } catch (err) {
    logWarn(`[QuestionHints] ${call.tool}: ${err.message}`);
    return result;
  }
}
