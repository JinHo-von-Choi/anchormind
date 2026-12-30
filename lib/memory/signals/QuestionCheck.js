/**
 * QuestionCheck - 새로 저장한 기억이 앞서 못 찾은 질문으로 나오는지 확인
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 임베딩을 저장한 뒤에 부른다. 저장 응답은 이 확인을 기다리지 않는다. 같은 세션에서 답을 못 찾은 질문 가운데 새 기억과
 * 관련 있는 것으로 다시 검색한다. 새 기억이 앞에 나온 기억들보다 질문에 가까울 때만 답일 수 있다고 보고, 앞에 나오면
 * 질문을 닫고 나오지 않으면 다음 기억 호출에 알린다. 같은 주제라는 이유만으로 알리면 답이 아닌 기억의 키워드를 고치게
 * 된다. 답이 맞는지는 판정하지 않는다.
 */

import { queryWithAgentVector }                                  from "../../tools/db.js";
import { SCHEMA }                                                from "../schema.js";
import { lexicalTokens }                                         from "../embedding/LexicalTokens.js";
import { isRelatedToQuestion, placeForQuestion }                 from "../read/QuestionRank.js";
import { claimCheck, openQuestions, pushNotice, updateQuestion } from "./OpenQuestions.js";

/** 이 순위 안에 나오면 그 질문으로 찾을 수 있다고 본다 */
const FOUND_WITHIN         = 8;
/** 앞에 나온 기억 가운데 새 기억보다 질문에 가까운 것이 이 수 이하일 때만 답일 수 있다고 본다 */
const NEARER_MAX           = 2;
/** 저장 한 번에 다시 검색하는 질문 수와 세션마다 다시 검색하는 상한 */
const SEARCHES_PER_SAVE    = 3;
const SEARCHES_PER_SESSION = 20;
/** 알림에 적는 낱말 수와 질문 길이 */
const WORDS_MAX    = 5;
const QUESTION_MAX = 80;

async function loadFragment(id) {
  const { rows } = await queryWithAgentVector("system",
    `SELECT id, key_id, agent_id, content, keywords, topic, type, workspace, case_id, resolution_status, phase, affect,
            is_anchor, created_at, mention_time, event_time, event_time_end
       FROM ${SCHEMA}.fragments
      WHERE id = $1 AND valid_to IS NULL`,
    [id]
  );
  return rows[0] ?? null;
}

/** 알림에 적는 질문 이름 */
export function questionLabel({ text, keywords }) {
  const label = String(text || (keywords ?? []).join(", ")).replace(/\s+/g, " ").trim();
  return label.length > QUESTION_MAX ? `${label.slice(0, QUESTION_MAX)}…` : label;
}

/** 어간으로 줄인 영어 낱말을 질문에 쓴 모양으로 되돌리는 표. 키워드는 어간이 아니라 쓴 그대로 비교한다. */
async function writtenForms(question) {
  const words = [...new Set(question.match(/[A-Za-z][A-Za-z0-9]*/g) ?? [])];
  const stems = await Promise.all(words.map(word => lexicalTokens(word)));
  return new Map(words.map((word, i) => [stems[i][0], word]));
}

/** 질문에는 있고 기억의 본문과 키워드에는 없는 낱말 */
async function missingWords({ text, keywords = [] }, fragment) {
  const question = [text ?? "", ...keywords].join(" ");
  const [asked, stored, written] = await Promise.all([
    lexicalTokens(question),
    lexicalTokens([fragment.content, ...(fragment.keywords ?? [])].join(" ")),
    writtenForms(question)
  ]);
  const has = new Set(stored);
  return [...new Set(asked)].filter(word => word.length > 1 && !has.has(word)).slice(0, WORDS_MAX).map(word => written.get(word) ?? word);
}

/** 다시 검색한 결과대로 질문을 닫거나 알림을 넣는다. */
async function settle(sessionId, question, fragment, { rank, nearer }) {
  if (nearer > NEARER_MAX) return;
  const found = rank !== null && rank <= FOUND_WITHIN;
  await updateQuestion(sessionId, fragment.key_id, question.eventId, found ? { open: false } : { related: true });
  if (found) return;
  const words = await missingWords(question.args, fragment);
  if (words.length === 0) return;
  await pushNotice(sessionId, {
    eventId: question.eventId, fragmentId: fragment.id, question: questionLabel(question.args), rank, words, keywords: fragment.keywords ?? []
  });
}

/**
 * @param {{ fragmentId: string, sessionId?: string|null }} saved 임베딩을 저장한 파편과 저장한 호출의 세션
 * @param {import("../processors/MemoryRecaller.js").MemoryRecaller} recaller
 * @returns {Promise<void>} 실패하면 던진다. 호출자가 기록하고 에이전트에게는 알리지 않는다
 */
export async function checkOpenQuestions({ fragmentId, sessionId }, recaller) {
  const open = await openQuestions(sessionId);
  if (open.length === 0) return;
  const fragment = await loadFragment(fragmentId);
  if (!fragment) return;

  let searches = 0;
  for (const question of open) {
    if (searches >= SEARCHES_PER_SAVE) return;
    if ((question.args._keyId ?? null) !== (fragment.key_id ?? null)) continue;
    if (!await isRelatedToQuestion(recaller, question.args, fragment)) continue;
    if (!await claimCheck(sessionId, SEARCHES_PER_SESSION)) return;
    searches++;
    await settle(sessionId, question, fragment, await placeForQuestion(recaller, question.args, fragment.id, FOUND_WITHIN));
  }
}
