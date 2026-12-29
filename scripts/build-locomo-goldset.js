#!/usr/bin/env node
/**
 * LoCoMo 대화를 benchmark가 읽는 골드셋으로 바꾼다.
 *
 * 저장소의 골드셋은 짧은 한국어 사실 위주라, 형식이 비슷한 긴 대화에서 순위가 무너지는 문제를 잡지 못한다. LoCoMo는
 * 비영리 라이선스(CC BY-NC 4.0)라 저장소에 넣지 않고 실행할 때 내려받는다. 만든 파일도 커밋하지 않는다.
 *
 * 대화 한 턴이 저장 항목 하나이고, 질문은 근거 턴을 expected로 가리킨다. 5번 범주(답이 대화에 없는 질문)는 정답이 없다.
 *
 * 사용: node scripts/build-locomo-goldset.js --out <파일> [--conversations 1] [--source <locomo10.json>]
 *       node bin/memento.js benchmark --goldset <파일>
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { readFile, writeFile } from "node:fs/promises";
import { parseArgs }           from "node:util";
import { pathToFileURL }       from "node:url";

const SOURCE_URL = "https://raw.githubusercontent.com/snap-research/locomo/main/data/locomo10.json";

const NO_ANSWER_CATEGORY = 5;
const TEMPORAL_CATEGORY  = 2;

/** "1:56 pm on 8 May, 2023"을 ISO 시각으로. 읽지 못하면 null */
function sessionTime(text) {
  const parsed = Date.parse(String(text ?? "").replace(/^(.*?) on (.*)$/, "$2 $1"));
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

/** 근거 표기에서 턴 id를 모두 꺼낸다("D8:6; D9:17" 같은 묶음 표기 포함) */
const turnIds = evidence => [...new Set((evidence ?? []).flatMap(e => String(e).match(/D\d+:\d+/g) ?? []))];

function queryClassOf(category, expected) {
  if (category === NO_ANSWER_CATEGORY) return "unanswerable";
  if (expected.length > 1) return "multi_evidence";
  return category === TEMPORAL_CATEGORY ? "temporal" : "concept_intent";
}

/**
 * 대화 하나를 골드셋 항목으로 바꾼다.
 *
 * @param {{sample_id: string, conversation: Object, qa: Object[]}} sample
 * @param {number} now 저장 시각을 정하는 기준. 마지막 세션이 이 시각이 된다
 * @returns {Object[]}
 */
export function conversationEntries(sample, now = Date.now()) {
  const talk     = sample.conversation;
  const sessions = Object.keys(talk).filter(k => /^session_\d+$/.test(k)).map(name => ({ session: `${sample.sample_id}-${name}`, turns: talk[name], date: sessionTime(talk[`${name}_date_time`]) }));
  const latest   = Math.max(...sessions.map(s => s.date?.getTime() ?? 0));
  const entries  = [];
  const idOf     = dia => `${sample.sample_id}-${dia}`;

  for (const { session, turns, date } of sessions) {
    const daysAgo = date ? Math.round((latest - date.getTime()) / 86400000) : 0;
    const day     = date ? new Date(now - daysAgo * 86400000).toISOString().slice(0, 10) : null;
    for (const turn of turns) {
      const text = [turn.text, turn.blip_caption ? `(photo: ${turn.blip_caption})` : ""].filter(Boolean).join(" ");
      entries.push({
        id: idOf(turn.dia_id), distractor: true, type: "episode", session, mention_days_ago: daysAgo,
        store: `${day ? `[${day}] ` : ""}${turn.speaker}: ${text}`
      });
    }
  }

  const stored = new Set(entries.map(e => e.id));
  sample.qa.forEach((qa, i) => {
    const expected = qa.category === NO_ANSWER_CATEGORY ? [] : turnIds(qa.evidence).map(idOf).filter(id => stored.has(id));
    if (qa.category !== NO_ANSWER_CATEGORY && expected.length === 0) return;
    entries.push({ id: `${sample.sample_id}-q${i}`, query: qa.question, expected, query_class: queryClassOf(qa.category, expected) });
  });
  return entries;
}

async function loadSamples(source) {
  if (source) return JSON.parse(await readFile(source, "utf-8"));
  const response = await fetch(SOURCE_URL, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`LoCoMo 내려받기 실패: HTTP ${response.status} (${SOURCE_URL})`);
  return response.json();
}

async function main() {
  const { values } = parseArgs({ options: {
    out: { type: "string" }, conversations: { type: "string", default: "1" }, source: { type: "string" }
  } });
  const count = Number.parseInt(values.conversations, 10);
  if (!values.out || !Number.isInteger(count) || count < 1) {
    console.error("사용: node scripts/build-locomo-goldset.js --out <파일> [--conversations 1] [--source <locomo10.json>]");
    process.exit(1);
  }
  const entries = (await loadSamples(values.source)).slice(0, count).flatMap(sample => conversationEntries(sample));
  await writeFile(values.out, entries.map(e => JSON.stringify(e)).join("\n") + "\n", "utf-8");
  console.log(`${values.out}: 저장 ${entries.filter(e => e.store).length}건, 질문 ${entries.filter(e => e.query).length}건`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => { console.error(err.message); process.exit(1); });
}
