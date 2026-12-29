/**
 * Memento MCP Admin Console: 설정 질문 하나
 *
 * 질문, 선택지, 예시, 최근 기록, 접어 둔 환경 변수를 그린다. 선택을 바꾸면 다시 그리지 않고 update()로 표시만
 * 고친다. 그래야 입력 중인 칸과 키보드 위치가 그대로 남는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { navigate }              from "./state.js";
import { el, put, button }       from "./fragment-ui.js";
import { fmt }                   from "./format.js";
import {
  SOURCE_TEXT, customNumber, draftValue, isPending, listOf, lockReason, lockedOption, matchOption, model, periodNote, pickOption, savedValue,
  setCustom, setDraft, settingBy, valueText, visibleOptions
} from "./settings-model.js";
import { llmControl }            from "./settings-llm.js";
import { embeddingControl }      from "./settings-embedding.js";

/** 글자처럼 보이는 단추 */
export const linkButton = (text, onClick) => button(text, onClick, "st-link");

/* 선택지 */

function optionRow(q, { value, label, effect, locked, onPick }) {
  const row   = el("label", "st-opt");
  const input = el("input", "");
  input.type     = "radio";
  input.name     = `st-${q.id}`;
  input.value    = value;
  input.disabled = locked;
  input.addEventListener("change", () => { if (input.checked) onPick(); });
  const mark = el("em", "");
  put(row, input, put(el("span", ""), document.createTextNode(label), mark), effect);
  return { row, input, mark };
}

function customRow(q, { locked, changed }) {
  const { custom } = q;
  const box   = el("small", "st-custom");
  const input = el("input", "st-input st-number");
  input.type     = "number";
  input.min      = String(custom.min ?? 1);
  if (custom.max) input.max = String(custom.max);
  input.disabled = locked;
  input.setAttribute("aria-label", `${q.q}, 직접 입력(${custom.unit})`);
  put(box, input, el("span", "", ` ${custom.unit}`));
  const row = optionRow(q, { value: "custom", label: "직접 입력", effect: box, locked, onPick: () => { input.focus(); apply(); } });
  const apply = () => {
    if (setCustom(q, input.value)) changed();
  };
  input.addEventListener("input", () => { row.input.checked = true; apply(); });
  return { ...row, number: input };
}

const tagText = (parts) => (parts.length > 0 ? parts.join(", ") : "");

function isDefaultOption(option) {
  const entries = Object.entries(option.set);
  return entries.length > 0 && entries.every(([name, value]) => (value ?? "") === (settingBy(name)?.default ?? ""));
}

function choiceControl(q, { locked, changed }) {
  const box    = el("fieldset", "st-options");
  const legend = el("legend", "sr-only", q.q);
  const lock   = lockedOption(q);
  const rows   = visibleOptions(q).map(({ option, index }) => ({
    option, index,
    ...optionRow(q, {
      value: String(index), label: option.label, effect: el("small", "", option.effect), locked: locked || Boolean(lock),
      onPick: () => { pickOption(q, option); changed(); }
    })
  }));
  const own = q.custom ? customRow(q, { locked: locked || Boolean(lock), changed }) : null;
  put(box, legend, ...rows.map((r) => r.row), own?.row);
  const update = () => {
    const picked = matchOption(q);
    const now    = matchOption(q, savedValue);
    for (const r of rows) {
      const on = r.index === picked;
      r.row.classList.toggle("on", on);
      r.input.checked  = on;
      r.mark.textContent = tagText([r.index === now ? "지금 값" : "", isDefaultOption(r.option) ? "기본값" : ""].filter(Boolean));
    }
    if (!own) return;
    const typing = picked < 0;
    own.row.classList.toggle("on", typing);
    own.input.checked = typing;
    own.mark.textContent = now < 0 ? `지금 값 ${fmt(Number(customNumber(q, savedValue)))}${q.custom.unit}` : "";
    if (document.activeElement !== own.number) own.number.value = typing ? customNumber(q) : "";
  };
  return { node: box, update, picked: () => matchOption(q) };
}

/* 주소 목록 */

const PLACEHOLDER = { ALLOWED_ORIGINS: "https://app.example.com", MEMENTO_PUBLIC_URL: "https://memory.example.com" };

function originsControl(q, { locked, changed }) {
  const [name] = q.vars;
  const single = settingBy(name).type !== "origins";
  const box    = el("div", "st-list");
  const rows   = el("div", "");
  const inputs = () => [...rows.querySelectorAll("input")];
  const store  = () => {
    setDraft(name, inputs().map((i) => i.value.trim()).filter(Boolean).join(","));
    changed();
  };
  const addRow = (value, focus = false) => {
    const input = el("input", "st-input");
    input.type        = "url";
    input.value       = value;
    input.disabled    = locked;
    input.placeholder = PLACEHOLDER[name] ?? "https://example.com";
    input.setAttribute("aria-label", single ? q.q : `${q.q} ${rows.children.length + 1}`);
    input.addEventListener("input", store);
    const row = put(el("div", "st-row"), input);
    if (!single && !locked) put(row, linkButton("빼기", () => { row.remove(); store(); }));
    rows.appendChild(row);
    if (focus) input.focus();
  };
  const list = listOf(draftValue(name));
  for (const value of list) addRow(value);
  if (single && list.length === 0) addRow("");
  put(box, rows, single || locked ? null : button("주소 추가", () => addRow("", true), "st-btn"));
  return { node: box, update: () => {} };
}

const CONTROLS = { choice: choiceControl, origins: originsControl, llm: llmControl, embedding: embeddingControl };

/* 질문 아래에 붙는 것 */

function exampleBox(q) {
  if (!q.example) return null;
  const box  = el("div", "st-pre");
  const body = el("div", "");
  body.setAttribute("aria-live", "polite");
  put(box, el("h4", "", q.example.title), body);
  let shown = -2;
  return {
    node  : box,
    update: (picked) => {
      if (picked === shown) return;
      shown = picked;
      body.textContent = "";
      const example = q.example.cases[picked];
      box.hidden = !example;
      if (!example) return;
      put(body, el("p", example.ok ? "st-ok" : "st-no", example.head), ...example.lines.map((line) => el("p", "", line)));
    }
  };
}

function keyLinks(keys, note = () => "") {
  const box = el("span", "");
  keys.forEach((k, i) => {
    if (i > 0) box.appendChild(document.createTextNode(", "));
    put(box, linkButton(k.name, () => navigate("keys", { key: k.id })), document.createTextNode(note(k)));
  });
  return box;
}

function recentLine(q) {
  const recent = model.data.recent[q.id];
  if (!recent) return null;
  const line = el("p", "st-fact", recent.text);
  if (recent.keys.length > 0) put(line, document.createTextNode(". 많은 순서로 "), keyLinks(recent.keys, (k) => ` ${fmt(k.count)}건`));
  return line;
}

function overrideLine(q) {
  const own = q.keyField ? model.data.overrides[q.keyField] : null;
  if (!own?.count) return null;
  const line = el("p", "st-fact", `다르게 정한 키 ${fmt(own.count)}개: `);
  put(line, keyLinks(own.keys));
  if (own.count > own.keys.length) line.appendChild(document.createTextNode(` 외 ${fmt(own.count - own.keys.length)}개`));
  return line;
}

const sourceText = (s) => `${SOURCE_TEXT[s.source]}${s.updatedBy ? `, ${s.updatedBy}` : ""}`;

function detailsOf(q) {
  const box     = el("details", "st-details");
  const live    = q.vars.map((name) => settingBy(name).live);
  const timing  = live.every(Boolean) ? "바로 적용" : live.some(Boolean) ? "일부는 재시작하면 적용" : "재시작하면 적용";
  const table   = el("table", "");
  put(table, put(el("tr", ""), el("th", "", "환경 변수"), el("th", "", "지금 값"), el("th", "", "값을 정한 곳")));
  for (const name of q.vars) {
    const s = settingBy(name);
    put(table, put(el("tr", ""), el("td", "st-code", name), el("td", "", valueText(s, s.value)), el("td", "", sourceText(s))));
  }
  return put(box, el("summary", "", `${timing} · 환경 변수 이름 보기`), table);
}

/** 이 질문에 대해 서버가 알려 준 문제 */
function problemBox(q) {
  const box = el("div", "");
  box.setAttribute("role", "alert");
  return {
    node  : box,
    update: () => {
      const mine = model.problems.filter((p) => q.vars.includes(p.name));
      box.textContent = "";
      for (const p of mine) put(box, el("p", "st-problem", p.message));
    }
  };
}

/**
 * 질문 하나를 그린다.
 *
 * @param {object} q
 * @param {{ onChange: () => void }} ctx
 * @returns {{ node: HTMLElement, update: () => void }}
 */
export function renderQuestion(q, { onChange }) {
  const section = el("section", "st-q");
  section.id = `st-q-${q.id}`;
  const title = el("h3", "", q.q);
  title.tabIndex = -1;
  const lock    = lockReason(q.vars);
  const control = CONTROLS[q.kind](q, { locked: Boolean(lock), changed: () => { update(); onChange(); } });
  const example = exampleBox(q);
  const problem = problemBox(q);
  const body    = put(el("div", example ? "st-body" : "st-body solo"), control.node, example?.node);
  const period  = periodNote(q, savedValue);
  put(section, title,
    q.note ? el("p", "st-note", q.note) : null,
    period ? el("p", "st-note", `이 서버는 ${period}마다 횟수를 다시 센다. 기준 시간은 모든 설정의 ${q.period.name}에서 바꾼다.`) : null,
    lock ? el("p", "st-note st-lock", lock) : null,
    body, problem.node, recentLine(q), overrideLine(q), detailsOf(q));
  function update() {
    control.update();
    example?.update(control.picked?.() ?? -1);
    problem.update();
    section.classList.toggle("pending", isPending(q));
  }
  update();
  return { node: section, update };
}
