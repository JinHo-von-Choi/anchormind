/**
 * Memento MCP Admin Console: 모든 설정 표
 *
 * 주제 화면의 질문으로 정하는 항목은 그 질문으로 이어 주고, 나머지는 표에서 바로 바꾼다. 서버에서만 바꾸는 값은
 * 따로 모아 설정했는지만 보여 준다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { el, put, button, select }         from "./fragment-ui.js";
import { fmt }                             from "./format.js";
import {
  SOURCE_TEXT, draftText, listOf, lockReason, model, questionOf, savedValue, setDraft, valueText
} from "./settings-model.js";
import { providerListEditor, sealGuide }   from "./settings-llm.js";

export const FILTERS = [
  ["", "전체", () => true],
  ["changed", "기본값과 다른 것", (s) => (s.exposure === "secret" ? s.set : !s.isDefault)],
  ["env", ".env에 적힌 것", (s) => s.source === "env"],
  ["restart", "재시작해야 적용되는 것", (s) => !s.live]
];

const shown = (s) => !["startup", "command"].includes(s.exposure);

const wordsOf = (text) => text.toLowerCase().split(/\s+/).filter(Boolean);

/** 한글 낱말은 조사나 어미가 붙어도 찾도록 끝의 한두 글자를 뗀 꼴도 본다. 예: "본문이", "세션을" */
const formsOf = (word) => (/^[가-힣]{3,}$/.test(word) ? [word, word.slice(0, -1), word.slice(0, -2)].filter((w) => w.length >= 2) : [word]);

/** 찾는 말 가운데 글에 들어 있는 낱말의 비율. 1이면 모두 들어 있다. */
export function matchRate(hay, text) {
  const words = wordsOf(text);
  const low   = hay.toLowerCase();
  return words.filter((word) => formsOf(word).some((form) => low.includes(form))).length / words.length;
}

/** 설정 하나에서 찾는 글: 이름, 환경 변수, 설명, 관련 낱말 */
export function settingText(s) {
  const q = questionOf(s.name);
  return [s.name, s.label, s.help, s.words, q?.q, q?.words].join(" ");
}

export const matchesText = (s, text) => text.trim() === "" || matchRate(settingText(s), text) === 1;

/* 표에서 바로 바꾸기 */

const LIST_HINT = {
  origins    : "주소를 쉼표로 나눠 적는다. 예: https://app.example.com, https://admin.example.com",
  uris       : "주소를 쉼표로 나눠 적는다.",
  cidrs      : "주소 대역을 쉼표로 나눠 적는다. 예: 10.0.0.0/8, 192.168.0.1",
  names      : "이름을 쉼표로 나눠 적는다.",
  permissions: "read, write, admin 가운데 쉼표로 나눠 적는다."
};

function numberHint(s) {
  const nf    = (n) => fmt(n);
  const range = s.min !== undefined && s.max !== undefined ? `${nf(s.min)}~${nf(s.max)}` : s.min !== undefined ? `${nf(s.min)} 이상` : s.max !== undefined ? `${nf(s.max)} 이하` : "";
  return [range, s.unit === "ms" ? "단위는 1/1000초(ms)" : s.unit ? `단위는 ${s.unit}` : ""].filter(Boolean).join(", ");
}

function inputFor(s, store) {
  const value = model.draft.get(s.name) ?? (s.exposure === "secret" ? "" : savedValue(s.name));
  if (s.type === "enum") {
    const options = s.values.map((v) => [v, s.say?.[v] ?? v]);
    if (!s.values.includes(value)) options.unshift([value, value === "" ? s.fallback || "정하지 않음" : value]);
    const node = select(options, value, s.label, "st-input");
    node.addEventListener("change", () => store(node.value));
    return { node, hint: "" };
  }
  const node = el("input", "st-input");
  node.type         = s.exposure === "secret" ? "password" : ["int", "float"].includes(s.type) ? "number" : "text";
  node.autocomplete = "off";
  node.value        = value;
  if (s.type === "float") node.step = "any";
  if (s.min !== undefined) node.min = String(s.min);
  if (s.max !== undefined) node.max = String(s.max);
  if (s.exposure === "secret") node.placeholder = s.set ? "새 값을 넣으면 저장된 값을 바꾼다" : "";
  node.setAttribute("aria-label", s.label);
  const clean = () => (LIST_HINT[s.type] ? listOf(node.value).join(",") : node.value.trim());
  node.addEventListener("input", () => { if (s.exposure === "secret" && node.value === "") { model.draft.delete(s.name); store(undefined); } else store(clean()); });
  return { node, hint: LIST_HINT[s.type] ?? (node.type === "number" ? numberHint(s) : "") };
}

/** 한 줄 아래에 여는 편집 칸 */
function editorFor(s, { changed, close }) {
  const box = el("div", "st-edit");
  put(box, el("p", "st-note", s.help));
  if (s.exposure === "secret" && !model.data.canSeal) return put(box, sealGuide("비밀값을"), button("닫기", close, "st-link"));
  if (s.type === "providers") {
    put(box, providerListEditor(s.name, { locked: false, changed }).node);
  } else {
    const { node, hint } = inputFor(s, (value) => { if (value !== undefined) setDraft(s.name, value); changed(); });
    put(box, node, hint ? el("small", "", hint) : null);
  }
  const bar = el("div", "st-row");
  if (s.source === "stored") {
    put(bar, button("저장한 값 지우기", () => { setDraft(s.name, null); changed(); close(); }, "st-link"),
      el("small", "", `지우면 ${s.exposure === "secret" ? "환경 변수나 기본값" : `"${valueText(s, s.returnsTo)}"`}으로 돌아간다.`));
  }
  if (model.draft.has(s.name)) put(bar, button("변경 취소", () => { model.draft.delete(s.name); changed(); close(); }, "st-link"));
  return put(box, bar, button("닫기", close, "st-link"));
}

/* 줄과 표 */

function settingRow(s, ctx) {
  const row   = el("tr", "");
  row.id = `st-s-${s.name}`;
  const q     = s.exposure === "embedding" ? model.data.questions.find((x) => x.kind === "embedding") : questionOf(s.name);
  const name  = el("td", "");
  const value = el("td", "");
  const place = el("td", "");
  const act   = el("td", "");
  const lock  = lockReason([s.name]);
  const update = () => {
    const draft = model.draft.has(s.name);
    value.textContent = "";
    put(value, el("span", draft ? "st-new" : "", draft ? draftText(s) : valueText(s, s.value)));
    if (!draft && s.pending) put(value, el("small", "", "재시작하면 적용된다"));
    if (draft) put(value, el("small", "", `지금 ${valueText(s, s.value)}`));
    const problem = model.problems.find((p) => p.name === s.name);
    if (problem) put(value, el("p", "st-problem", problem.message));
  };
  let open = null;
  const close = () => { open?.remove(); open = null; edit?.setAttribute("aria-expanded", "false"); edit?.focus(); update(); };
  const edit = q || lock ? null : button("바꾸기", () => {
    if (open) { close(); return; }
    open = put(el("tr", "st-editrow"), put(el("td", ""), editorFor(s, { close, changed: () => { update(); ctx.onChange(); } })));
    open.firstChild.colSpan = 5;
    row.after(open);
    edit.setAttribute("aria-expanded", "true");
    open.querySelector("input, select, button")?.focus();
  }, "st-link");
  edit?.setAttribute("aria-expanded", "false");
  edit?.setAttribute("aria-label", `${s.label} 바꾸기`);
  put(name, el("span", "st-label", s.label), el("code", "", s.name));
  put(place, el("span", "", SOURCE_TEXT[s.source]), s.updatedBy ? el("small", "", s.updatedBy) : null);
  if (q) put(act, button("질문에서 바꾸기", () => ctx.goQuestion(q), "st-link"));
  else if (lock) put(act, el("small", "", lock));
  else put(act, edit);
  value.dataset.label = "지금 값";
  place.dataset.label = "값을 정한 곳";
  const timing = el("td", "");
  timing.dataset.label = "적용";
  put(row, name, value, place, put(timing, el("span", s.live ? "st-tag" : "st-tag restart", s.live ? "바로" : "재시작")), act);
  update();
  return row;
}

function settingTable(list, ctx) {
  const table = el("table", "st-all");
  const head  = el("tr", "");
  for (const h of ["설정", "지금 값", "값을 정한 곳", "적용", ""]) head.appendChild(el("th", h ? "" : "st-act", h));
  return put(table, put(el("thead", ""), head), put(el("tbody", ""), ...list.map((s) => settingRow(s, ctx))));
}

/** 기동에 필요한 값과 명령, 경로 */
function serverOnly(topic, text) {
  const list = model.data.settings.filter((s) => !shown(s) && (!topic || s.topic === topic) && (text === "" || matchesText(s, text)));
  if (list.length === 0) return null;
  const box  = el("details", "st-details st-server");
  if (text !== "") box.open = true;
  const rows = el("ul", "");
  for (const s of list) put(rows, put(el("li", ""), el("span", "", s.label), el("code", "", s.name), el("span", s.set ? "st-ok" : "", s.set ? "정해짐" : "비어 있음")));
  return put(box, el("summary", "", `서버에서만 바꾸는 값 ${fmt(list.length)}개`),
    el("p", "st-note", "기동에 필요하거나 서버에서 실행하는 명령과 경로라 화면에서 바꾸지 않는다. 서버의 .env에서 바꾼다."), rows);
}

/**
 * 모든 설정 화면의 본문.
 *
 * @param {HTMLElement} slot
 * @param {{ topic: string, filter: string, q: string, onChange: () => void, goQuestion: (q: object) => void, setView: (patch: object) => void }} ctx
 */
export function renderAll(slot, ctx) {
  const search = el("input", "st-search");
  search.type        = "search";
  search.value       = ctx.q;
  search.placeholder = "이름이나 환경 변수, 예: RATE_LIMIT";
  search.setAttribute("aria-label", "모든 설정에서 찾기");
  const chips = el("div", "st-chips");
  const count = el("p", "st-note");
  count.setAttribute("role", "status");
  const body  = el("div", "");
  let   filter = ctx.filter;
  const draw = () => {
    const keep = FILTERS.find(([id]) => id === filter)?.[2] ?? FILTERS[0][2];
    const text = search.value.trim();
    const list = model.data.settings.filter((s) => shown(s) && (!ctx.topic || s.topic === ctx.topic) && keep(s) && matchesText(s, text));
    body.textContent = "";
    count.textContent = `${fmt(list.length)}개`;
    if (list.length === 0) put(body, el("p", "st-note", "맞는 설정이 없다. 다른 낱말로 찾거나 왼쪽 주제에서 고른다."));
    for (const topic of model.data.topics) {
      const part = list.filter((s) => s.topic === topic.id);
      if (part.length > 0) put(body, ctx.topic ? null : el("h3", "st-group", topic.name), settingTable(part, ctx));
    }
    put(body, filter === "" ? serverOnly(ctx.topic, text) : null);
    for (const btn of chips.children) {
      const on = btn.dataset.filter === filter;
      btn.classList.toggle("on", on);
      btn.setAttribute("aria-pressed", String(on));
    }
  };
  for (const [id, label] of FILTERS) {
    const btn = button(label, () => { filter = id; ctx.setView({ filter }); draw(); }, "");
    btn.dataset.filter = id;
    chips.appendChild(btn);
  }
  search.addEventListener("input", () => { ctx.setView({ q: search.value.trim() }); draw(); });
  put(slot, search, chips, count, body);
  draw();
}
