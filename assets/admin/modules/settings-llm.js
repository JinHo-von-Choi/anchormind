/**
 * Memento MCP Admin Console: LLM 제공자와 예비 모델 표
 *
 * 차례로 부르는 모델을 한 줄씩 넣고 순서를 바꾼다. 저장하기 전에 그 줄의 값으로 연결을 시험할 수 있다. 저장된 키는
 * 끝 네 자리만 보이고, 새로 적은 키는 저장할 때까지 이 화면에만 있다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { api }                             from "./api.js";
import { el, put, button, select }         from "./fragment-ui.js";
import { llmName, llmRows, model, providerInfo, setDraft, setLlmRows, settingBy } from "./settings-model.js";
import { errorText, withProof }            from "./settings-auth.js";

const SEAL_COMMAND = "anchormind settings seal-key --write";

/** 봉인 키가 없을 때 만드는 방법 */
export function sealGuide(what) {
  const box = el("div", "st-pre");
  return put(box, el("p", "", `${what} 저장하려면 봉인 키가 필요하다. 서버에서 아래 명령을 실행하고 서버를 다시 시작한다.`), el("p", "st-code", SEAL_COMMAND));
}

/** 한 줄의 연결 상태: 저장된 키, 주소 */
function connectionText(row) {
  const info = providerInfo(row.provider);
  if (info.cli) return "서버에 설치한 명령";
  const key = row.apiKey ? "새 키" : row.hasKey ? `키 끝 네 자리 ${row.keyTail || "숨김"}` : "키 없음";
  return row.baseUrl ? `${row.baseUrl}, ${key}` : key;
}

function labeled(label, control, hint) {
  return put(el("label", "st-field"), el("span", "", label), control, hint ? el("small", "", hint) : null);
}

function textField(value, { type = "text", placeholder = "" } = {}) {
  const input = el("input", "st-input");
  input.type         = type;
  input.value        = value ?? "";
  input.placeholder  = placeholder;
  input.autocomplete = "off";
  return input;
}

/** 한 줄을 넣거나 고치는 양식 */
function rowForm(row, { others, onDone, onCancel }) {
  const form     = el("form", "st-form");
  const names    = model.data.providers.filter((p) => model.data.canSeal || p.cli).map((p) => [p.name, p.name]);
  const provider = select(names, row.provider, "제공자", "st-input");
  const name     = textField(row.model, { placeholder: "비우면 제공자의 기본 모델" });
  const address  = textField(row.baseUrl, { type: "url", placeholder: "https://" });
  const key      = textField("", { type: "password", placeholder: row.hasKey ? "비워 두면 저장된 키를 그대로 쓴다" : "" });
  const limit    = textField(row.timeoutMs ? String(row.timeoutMs / 1000) : "", { type: "number", placeholder: "비우면 서버 기본값" });
  limit.min = "1";
  const fields = {
    address: labeled("주소", address), key: labeled("API 키", key, "저장하면 암호화하고 끝 네 자리만 보여 준다."),
    name: labeled("모델", name), limit: labeled("응답을 기다리는 시간(초)", limit)
  };
  const problem = el("p", "st-problem");
  problem.setAttribute("role", "alert");
  const shape = () => {
    const info = providerInfo(provider.value);
    fields.address.hidden = info.cli;
    fields.key.hidden     = info.cli;
    fields.name.hidden    = !model.data.canSeal;
    fields.limit.hidden   = !model.data.canSeal;
    fields.address.firstChild.textContent = info.selfHosted ? "주소" : "주소(제공자의 기본 주소를 쓰면 비운다)";
  };
  provider.addEventListener("change", shape);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const info = providerInfo(provider.value);
    if (info.selfHosted && address.value.trim() === "") { problem.textContent = "직접 운영하는 서버의 주소를 적는다"; address.focus(); return; }
    const url = info.cli ? "" : address.value.trim();
    if (others.some((r) => r.provider === provider.value && r.model === name.value.trim() && (r.baseUrl ?? "") === url)) { problem.textContent = "같은 모델이 이미 목록에 있다"; name.focus(); return; }
    const moved = provider.value !== row.provider || address.value.trim() !== (row.baseUrl ?? "");
    onDone({
      from: row.from ?? null, provider: provider.value, model: name.value.trim(),
      baseUrl: url, timeoutMs: limit.value ? Math.round(Number(limit.value) * 1000) : null,
      apiKey: info.cli ? "" : key.value.trim() || (moved ? "" : row.apiKey ?? ""),
      hasKey: !info.cli && !moved && Boolean(row.hasKey), keyTail: moved ? "" : row.keyTail
    });
  });
  const save = button("목록에 넣기", null, "st-btn");
  save.type = "submit";
  put(form, labeled("제공자", provider), fields.name, fields.address, fields.key, fields.limit, problem, put(el("div", "st-row"), save, button("취소", onCancel, "st-link")));
  shape();
  return form;
}

/** 연결을 시험하고 결과를 칸에 적는다. */
async function testRow(row, cell, btn) {
  btn.disabled = true;
  cell.className   = "";
  cell.textContent = "연결하는 중(최대 60초)";
  const { from, provider, model: name, baseUrl, timeoutMs, apiKey } = row;
  const res = await withProof((proof) => api("/settings/test/llm", {
    method: "POST", body: { provider: { from, provider, model: name, baseUrl, timeoutMs, ...(apiKey ? { apiKey } : {}) }, proof }
  }));
  btn.disabled = false;
  const good = res.ok && res.data.ok;
  cell.className   = good ? "st-ok" : "st-no";
  cell.textContent = good ? `연결됨, ${(res.data.ms / 1000).toFixed(1)}초` : `연결 안 됨: ${res.ok ? res.data.message : errorText(res)}`;
}

function move(rows, from, to) {
  const next = [...rows];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/**
 * 모델 목록 편집기.
 *
 * @param {{ read: () => object[], write: (rows: object[]) => void, locked: boolean, canAdd: boolean }} opts
 */
function chainEditor({ read, write, locked, addLabel }) {
  const box = el("div", "st-chain");
  let   editing = null;
  const save = (rows) => { editing = null; write(rows); draw(); };
  const actions = (rows, row, i) => {
    const cell = el("div", "st-row");
    const name = llmName(row);
    const act  = (text, label, onClick, off = false) => {
      const btn = button(text, onClick, "st-link");
      btn.setAttribute("aria-label", `${name} ${label}`);
      btn.disabled = off;
      return btn;
    };
    return put(cell, act("고치기", "고치기", () => { editing = i; draw(); }),
      act("위로", "순서를 앞으로", () => save(move(rows, i, i - 1)), i === 0),
      act("아래로", "순서를 뒤로", () => save(move(rows, i, i + 1)), i === rows.length - 1),
      act("빼기", "빼기", () => save(rows.filter((_, n) => n !== i))));
  };
  const line = (rows, row, i) => {
    const item   = el("li", "");
    const result = el("span", "");
    result.setAttribute("role", "status");
    const test = button("연결 시험", () => testRow(row, result, test), "st-btn");
    put(item, el("span", "st-order", String(i + 1)),
      put(el("div", ""), el("strong", "", llmName(row)), el("small", "", connectionText(row)), result),
      locked ? null : put(el("div", "st-row"), test, actions(rows, row, i)));
    if (editing === i) {
      item.appendChild(rowForm(row, { others: rows.filter((_, n) => n !== i), onDone: (next) => save(rows.map((r, n) => (n === i ? next : r))), onCancel: () => { editing = null; draw(); } }));
    }
    return item;
  };
  function draw() {
    const rows = read();
    box.textContent = "";
    if (rows.length > 0) put(box, put(el("ol", ""), ...rows.map((row, i) => line(rows, row, i))));
    else put(box, el("p", "st-note", "부르는 모델이 없다."));
    if (locked) return;
    if (editing === "new") {
      put(box, rowForm({ provider: model.data.providers[0].name }, { others: rows, onDone: (row) => save([...rows, row]), onCancel: () => { editing = null; draw(); } }));
      box.querySelector(".st-form select")?.focus();
    } else if (model.data.canSeal) {
      put(box, button(addLabel(rows), () => { editing = "new"; draw(); }, "st-btn"));
    } else {
      put(box, sealGuide("예비 모델과 API 키를"));
    }
  }
  draw();
  return { node: box, update: () => {}, redraw: draw };
}

/** 질문 "요약과 모순 판정에 쓰는 모델" */
export function llmControl(q, { locked, changed }) {
  return chainEditor({
    read: llmRows, locked, addLabel: (rows) => (rows.length === 0 ? "모델 추가" : "예비 모델 추가"),
    write: (rows) => { setLlmRows(rows); changed(); }
  });
}

/** 모든 설정 표에서 고치는 예비 목록 하나 */
export function providerListEditor(name, { locked, changed }) {
  const saved = settingBy(name).items ?? [];
  const read  = () => (Array.isArray(model.draft.get(name)) ? model.draft.get(name) : saved);
  return chainEditor({ read, locked, addLabel: () => "모델 추가", write: (rows) => { setDraft(name, rows); changed(); } });
}
