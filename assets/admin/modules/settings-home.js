/**
 * Memento MCP Admin Console: 설정 첫 화면
 *
 * 설정 찾기, 확인이 필요한 것, 일곱 주제의 지금 상태를 문장으로 보여 준다. 문장 속 밑줄 친 말이 지금 값이고,
 * 누르면 그 질문으로 간다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { api }                                from "./api.js";
import { navigate }                           from "./state.js";
import { el, put, button, can }               from "./fragment-ui.js";
import { fmt, fmtDate }                       from "./format.js";
import { showToast, showModal, closeModal }   from "./ui.js";
import { lockReason, model, phraseOf, questionOf, sentenceParts, setDraft, valueText } from "./settings-model.js";
import { errorText }                          from "./settings-auth.js";
import { matchRate, settingText }             from "./settings-all.js";
import { refreshSettings }                    from "./settings-restart.js";

const HITS_SHOWN = 12;
const TODO_SHOWN = 3;

/* 설정 찾기 */

/** 질문을 먼저, 질문이 없는 설정을 뒤에 둔다. 모든 낱말이 맞는 것이 없으면 가장 많이 맞는 것을 보인다. */
function searchHits(text) {
  const inQ       = (q) => [q.q, q.words, q.note, ...q.vars, ...(q.options ?? []).flatMap((o) => [o.label, o.effect])].join(" ");
  const questions = model.data.questions.map((q) => ({ rate: matchRate(inQ(q), text), q, title: q.q, now: phraseOf(q), topic: q.topic }));
  const settings  = model.data.settings.filter((s) => s.help !== undefined && !questionOf(s.name) && s.exposure !== "embedding")
    .map((s) => ({ rate: matchRate(settingText(s), text), s, title: s.label, now: valueText(s, s.value), topic: s.topic }));
  const hits      = [...questions, ...settings];
  const best      = Math.max(...hits.map((h) => h.rate));
  return best === 0 ? [] : hits.filter((h) => h.rate === best);
}

const topicName = (id) => model.data.topics.find((t) => t.id === id)?.name ?? "";

function searchBox(ctx) {
  const wrap  = el("div", "st-find");
  const input = el("input", "st-search");
  const list  = el("div", "st-hits");
  input.type         = "search";
  input.autocomplete = "off";
  input.placeholder  = "예: 본문 길이, 요청 한도, 휴지통";
  input.setAttribute("aria-label", "설정 찾기");
  list.hidden = true;
  const open = (hit) => (hit.q ? ctx.goQuestion(hit.q) : ctx.goSetting(hit.s.name));
  const draw = () => {
    const text = input.value.trim();
    list.textContent = "";
    list.hidden      = text === "";
    if (text === "") return;
    const hits = searchHits(text);
    for (const hit of hits.slice(0, HITS_SHOWN)) {
      const item = button("", () => open(hit), "");
      put(list, put(item, el("span", "", hit.title), el("small", "", `${hit.now} · ${topicName(hit.topic)}`)));
    }
    if (hits.length === 0) put(list, el("p", "", "맞는 설정이 없다. 모든 설정에서 환경 변수 이름으로도 찾을 수 있다."));
    if (hits.length > HITS_SHOWN) put(list, button(`모든 설정에서 ${fmt(hits.length)}개 보기`, () => ctx.go({ page: "all", q: text }), ""));
  };
  input.addEventListener("input", draw);
  wrap.addEventListener("keydown", (e) => {
    const items = [...list.querySelectorAll("button")];
    const at    = items.indexOf(document.activeElement);
    if (e.key === "Escape") { input.value = ""; draw(); input.focus(); }
    if (e.key === "Enter" && document.activeElement === input) { e.preventDefault(); items[0]?.click(); }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    (items[at + (e.key === "ArrowDown" ? 1 : -1)] ?? input).focus();
  });
  return put(wrap, input, list);
}

/* 확인이 필요한 것 */

const COMMAND_HELP = {
  "anchormind db separate-role": [
    "서버에서 아래 명령을 실행한다. 표를 읽고 쓰기만 하는 계정을 만들고, 키마다 자기 기억만 읽는 규칙을 켠 뒤, .env의 접속 계정을 그 계정으로 바꾼다.",
    "먼저 --dry-run으로 실행할 SQL을 볼 수 있다. 끝나면 서버를 다시 시작한다."
  ]
};

function commandDialog(command) {
  const line = command === "anchormind db separate-role" ? `${command} --write` : command;
  const body = put(el("div", ""), ...(COMMAND_HELP[command] ?? []).map((text) => el("p", "", text)), el("p", "st-pre st-code", line));
  showModal("서버에서 실행할 명령", body, [{
    label: "명령 복사", cls: "btn-primary", handler: async () => {
      const copied = await navigator.clipboard?.writeText(line).then(() => true, () => false);
      showToast(copied ? "명령을 복사했다" : "복사하지 못했다. 명령을 직접 고른다", copied ? "success" : "error");
    }
  }], { cancelLabel: "닫기" });
}

function runAction(action, ctx) {
  if (action.kind === "command") { commandDialog(action.command); return; }
  if (action.kind === "view") { navigate(action.view, action.params ?? {}); return; }
  if (action.kind === "topic") { ctx.go({ page: "topic", topic: action.topic }); return; }
  if (action.kind === "question") { ctx.goQuestion(model.data.questions.find((q) => q.id === action.question)); return; }
  for (const [name, value] of Object.entries(action.set)) setDraft(name, value);
  if (action.question) { ctx.goQuestion(model.data.questions.find((q) => q.id === action.question)); return; }
  ctx.onChange();
  ctx.review();
}

function keepDialog(item) {
  const input = el("input", "st-input");
  input.type        = "text";
  input.maxLength   = 300;
  input.placeholder = "예: 내부망에서만 쓰는 서버다";
  const save = async () => {
    if (input.value.trim() === "") { input.focus(); return; }
    const res = await api(`/settings/attention/${item.id}/keep`, { method: "POST", body: { reason: input.value.trim(), count: item.count } });
    if (!res.ok) { showToast(errorText(res), "error"); return; }
    closeModal();
    refreshSettings();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } });
  const body = put(el("div", ""), el("p", "", item.text), put(el("label", "st-field"), el("span", "", "이대로 두는 이유"), input),
    el("p", "st-note", "90일이 지나거나 건수가 늘면 다시 보여 준다."));
  showModal("이대로 둔다", body, [{ label: "이대로 두기", cls: "btn-primary", handler: save }], { cancelLabel: "취소" });
  input.focus();
}

function namesLine(names, all) {
  if (names.length === 0) return null;
  const shown = all ? names : names.slice(0, 3);
  const text  = shown.map((n) => (n.note ? `${n.name}(${n.note})` : n.name)).join(", ");
  return el("small", "", names.length > shown.length ? `${text} 외 ${fmt(names.length - shown.length)}개` : text);
}

function todoItem(item, ctx, canWrite) {
  const act = put(el("div", "st-row"),
    canWrite ? button("이대로 둔다", () => keepDialog(item), "st-link") : null,
    button(item.action.label, () => runAction(item.action, ctx), "st-btn"));
  return put(el("li", ""), put(el("div", ""), el("span", "", item.text), item.evidence ? el("small", "", item.evidence) : null, namesLine(item.names ?? [], ctx.allTodo)), act);
}

function keptItem(item, canWrite) {
  const again = async () => {
    const res = await api(`/settings/attention/${item.id}/keep`, { method: "DELETE" });
    if (res.ok) refreshSettings();
    else showToast(errorText(res), "error");
  };
  return put(el("li", ""), put(el("div", ""), el("span", "", item.text), el("small", "", `이대로 둠: ${item.kept.reason} (${item.kept.by}, ${fmtDate(item.kept.at)})`)),
    canWrite ? button("다시 보이게", again, "st-link") : null);
}

function todoBox(ctx) {
  const { open, kept } = model.data.attention;
  if (open.length === 0 && !(ctx.allTodo && kept.length > 0)) return null;
  const canWrite = can("settings.write");
  const box  = el("section", "st-todo");
  const list = el("ul", "");
  put(box, el("h3", "", open.length > 0 ? `확인이 필요한 것 ${fmt(open.length)}` : "확인이 필요한 것이 없다"), list);
  for (const item of ctx.allTodo ? open : open.slice(0, TODO_SHOWN)) list.appendChild(todoItem(item, ctx, canWrite));
  if (ctx.allTodo) for (const item of kept) list.appendChild(keptItem(item, canWrite));
  const more = ctx.allTodo ? "줄여 보기" : open.length > TODO_SHOWN ? `모두 보기(${fmt(open.length)})` : kept.length > 0 ? `이대로 두기로 한 것 ${fmt(kept.length)}개` : "";
  return put(box, more ? button(more, () => ctx.toggleTodo(), "st-link st-more") : null);
}

/* 주제 요약 */

function sentence(say, ctx) {
  const line = el("p", "st-say");
  for (const part of sentenceParts(say)) {
    if (!part.q) { line.appendChild(document.createTextNode(part.text)); continue; }
    const value = button(part.text, () => ctx.goQuestion(part.q), part.pending ? "st-val pend" : "st-val");
    value.setAttribute("aria-label", `${part.q.q}: ${part.text}${part.pending ? ", 저장하지 않음" : ""}. 바꾸러 가기`);
    line.appendChild(value);
  }
  return line;
}

function topicRow(topic, ctx) {
  const { sub, say } = model.data.summaries[topic.id];
  const icon = el("span", "material-symbols-outlined", topic.icon);
  icon.setAttribute("aria-hidden", "true");
  const name = button("", () => ctx.go({ page: "topic", topic: topic.id }), "st-topic");
  put(name, icon, put(el("span", ""), el("strong", "", topic.name), el("small", "", sub)));
  return put(el("li", ""), name, sentence(say, ctx));
}

/** 첫 화면의 본문 */
export function renderHome(slot, ctx) {
  put(slot, searchBox(ctx), todoBox(ctx), put(el("ul", "st-topics"), ...model.data.topics.map((t) => topicRow(t, ctx))));
  const { write } = model.data.can;
  if (!write) put(slot, el("p", "st-note", lockReason([]) ?? ""));
}
