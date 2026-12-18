/**
 * Memento MCP Admin Console: 파편 화면들이 함께 쓰는 요소와 이름
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 메모리 운영, Workspace 정리, 작업과 휴지통, API 키 화면이 같은 입력 모양과 같은 표기를 쓰게 한다.
 * 서버 값은 모두 textContent로만 넣는다.
 */

import { state } from "./state.js";
import { api }   from "./api.js";
import { hasCapability } from "./key-cleanup-settings.js";

/** 입력 칸 모양. 어두운 테마의 다른 화면 입력과 같다 */
export const INPUT_CLASS = "bg-surface-container border border-outline-variant/30 rounded-sm px-3 py-1.5 text-xs text-on-surface placeholder:text-slate-500 focus:border-primary focus:outline-none";

/** 마스터 파편(키가 없는 파편)을 고를 때 API에 보내는 값 */
export const MASTER_KEY = "master";

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 자식을 차례로 붙인다. null은 건너뛴다. */
export function put(parent, ...children) {
  for (const child of children) if (child) parent.appendChild(child);
  return parent;
}

export function button(text, onClick, className = "btn") {
  const btn = el("button", className, text);
  btn.type = "button";
  /** 라벨에 workspace와 키 이름이 들어가므로 .btn의 대문자 변환을 끈다 */
  btn.style.textTransform = "none";
  if (onClick) btn.addEventListener("click", onClick);
  return btn;
}

/**
 * 선택 상자.
 *
 * @param {Array<[string, string]>} options [값, 표시]
 * @param {string} value
 * @param {string} [label] 화면 낭독기가 읽을 이름
 */
export function select(options, value, label, className = INPUT_CLASS) {
  const node = el("select", `${className} pr-8`);
  if (label) node.setAttribute("aria-label", label);
  for (const [v, text] of options) {
    const opt = el("option", "", text);
    opt.value = v;
    if (v === value) opt.selected = true;
    node.appendChild(opt);
  }
  return node;
}

export function textInput(placeholder, value = "", className = INPUT_CLASS) {
  const node = el("input", className);
  node.type        = "text";
  node.placeholder = placeholder;
  node.value       = value ?? "";
  node.setAttribute("aria-label", placeholder);
  return node;
}

/** 어두운 바탕에 맞춘 체크 상자 */
export function checkInput(label) {
  const input = el("input", "check-dark");
  input.type = "checkbox";
  if (label) input.setAttribute("aria-label", label);
  return input;
}

/** 체크 상자와 설명. 반환값의 input으로 상태를 읽는다. */
export function checkbox(text, checked, onChange) {
  const wrap  = el("label", "flex items-start gap-2 text-xs text-slate-300 cursor-pointer");
  const input = checkInput();
  input.classList.add("mt-0.5");
  input.checked = checked === true;
  if (onChange) input.addEventListener("change", () => onChange(input.checked));
  put(wrap, input, el("span", "", text));
  return { wrap, input };
}

/** 이름 붙은 입력 한 칸 */
export function field(labelText, control, hint) {
  const wrap = el("label", "flex flex-col gap-1");
  put(wrap, el("span", "text-[11px] text-slate-400", labelText), control, hint ? el("span", "text-[10px] text-slate-500", hint) : null);
  return wrap;
}

/** 작은 표시. tone은 plain, warn, error, info */
export function badge(text, tone = "plain") {
  const tones = {
    plain: "border-outline-variant text-slate-400",
    info : "border-primary/40 text-primary",
    warn : "border-amber-300/40 text-amber-300",
    error: "border-error/40 text-error"
  };
  return el("span", `text-[10px] border px-2 py-0.5 rounded-sm whitespace-nowrap ${tones[tone]}`, text);
}

/** 화면 제목과 설명 */
export function pageHeader(title, subtitle, actions = []) {
  const wrap = el("div", "flex flex-wrap justify-between items-end gap-3 mb-6");
  const left = el("div", "");
  put(left, el("h2", "text-2xl font-headline font-bold text-on-surface tracking-tight", title), el("p", "text-sm text-slate-400 mt-1", subtitle));
  const right = el("div", "flex flex-wrap gap-2");
  put(right, ...actions);
  return put(wrap, left, right);
}

export function panel(title, note) {
  const box = el("section", "glass-panel p-5 space-y-3");
  return put(box, title ? el("h3", "text-sm font-bold text-on-surface", title) : null, note ? el("p", "text-[11px] text-slate-400", note) : null);
}

/**
 * 표. 칸은 문자열이나 DOM 노드다.
 *
 * @param {string[]} heads
 * @param {Array<{ cells: Array<string|Node|null>, onClick?: Function, id?: string }>} rows
 * @param {string} emptyText
 */
export function table(heads, rows, emptyText) {
  const box = el("div", "glass-panel rounded-sm overflow-x-auto");
  if (rows.length === 0) return put(box, el("div", "text-center text-slate-500 text-sm py-12", emptyText));
  const node = el("table", "w-full min-w-[720px] text-xs");
  const head = el("tr", "");
  for (const h of heads) head.appendChild(el("th", "text-left px-3 py-2 text-slate-500 font-medium whitespace-nowrap", h));
  node.appendChild(head);
  for (const r of rows) {
    const tr = el("tr", "border-t border-white/5 align-top" + (r.onClick ? " cursor-pointer hover:bg-white/5" : ""));
    if (r.id) tr.dataset.rowId = r.id;
    for (const cell of r.cells) {
      const td = el("td", "px-3 py-2 text-on-surface");
      if (cell !== null && typeof cell === "object") td.appendChild(cell);
      else td.textContent = cell ?? "-";
      tr.appendChild(td);
    }
    if (r.onClick) {
      tr.addEventListener("click", (e) => {
        if (!e.target?.closest?.("button, input, a, select, label")) r.onClick();
      });
    }
    node.appendChild(tr);
  }
  return put(box, node);
}

/** 실패 응답을 사람이 읽을 문구로 바꾼다. */
export function failure(what, res) {
  const why = res.status === 403 ? "권한이 없습니다" : (res.data?.error ?? res.error ?? `HTTP ${res.status}`);
  return `${what}: ${why}`;
}

export function errorBox(message) {
  return el("div", "glass-panel p-4 text-xs text-error", message);
}

/** 키 목록을 받아 state.keys에 둔다. 권한이 없으면 있던 목록을 그대로 쓴다. */
export async function loadKeys(signal) {
  const res = await api("/keys", { signal });
  if (res.ok && Array.isArray(res.data)) state.keys = res.data;
  return state.keys ?? [];
}

/** 키 id의 표시 이름. 빈 값은 마스터다. */
export function keyName(id) {
  if (!id || id === MASTER_KEY) return "마스터";
  const key = (state.keys ?? []).find((k) => k.id === id);
  return key ? key.name : `없는 키 ${String(id).slice(0, 8)}`;
}

/** 키 선택 상자의 항목 */
export function keyOptions({ all = null, master = true } = {}) {
  return [
    ...(all ? [["", all]] : []),
    ...(state.keys ?? []).map((k) => [k.id, k.status === "active" ? k.name : `${k.name} (비활성)`]),
    ...(master ? [[MASTER_KEY, "마스터"]] : [])
  ];
}

/** workspace의 표시 이름. 빈 값은 전역이다. */
export function workspaceName(name) {
  return name ? name : "전역";
}

/**
 * workspace 조건 하나를 선택 상자의 값으로 바꾼다. 이름 앞에 w:를 붙여 "전체", "전역"과 섞이지 않게 한다.
 *
 * @param {{ workspace_mode?: string, workspace?: string }} filter
 */
export function workspaceValue(filter) {
  if (filter.workspace_mode === "global") return "global";
  return filter.workspace ? `w:${filter.workspace}` : "";
}

/** 선택 상자의 값을 workspace 조건으로 바꾼다. */
export function workspaceFilterOf(value) {
  if (value === "global") return { workspace_mode: "global", workspace: "" };
  if (value.startsWith("w:")) return { workspace_mode: "named", workspace: value.slice(2) };
  return { workspace_mode: "", workspace: "" };
}

/**
 * workspace 조건 선택 상자의 항목.
 *
 * @param {Array<{ name: string|null, live: number }>} workspaces 키에 있는 workspace와 유효 파편 수
 * @param {string} value 지금 값. 목록에 없어도 항목으로 넣는다
 */
export function workspaceOptions(workspaces, value) {
  const named = workspaces.filter((w) => w.name).map((w) => [`w:${w.name}`, `${w.name} (${w.live})`]);
  const global = workspaces.find((w) => !w.name);
  const out = [["", "전체 workspace"], ["global", `전역${global ? ` (${global.live})` : ""}`], ...named];
  if (value && !out.some(([v]) => v === value)) out.push([value, value.slice(2)]);
  return out;
}

/** 키의 workspace 목록을 받는다. 실패하면 빈 목록이다. */
export async function loadWorkspaces(keyId, signal) {
  if (!keyId) return [];
  const res = await api(`/keys/${encodeURIComponent(keyId)}/workspaces`, { signal });
  return res.ok ? res.data.workspaces : [];
}

/**
 * 키와 workspace를 함께 고르는 조건. 키를 고르면 그 키의 workspace 목록을 받는다. 키를 고르지 않아도 전역은 고를 수 있다.
 *
 * @param {{ keyId: string, workspace: { workspace_mode: string, workspace: string }, signal?: AbortSignal, onChange: Function }} opts
 *   onChange는 (keyId, workspace 조건)을 받는다
 * @returns {HTMLElement}
 */
export function scopeSelect({ keyId, workspace, signal, onChange }) {
  const wrap  = el("div", "flex flex-wrap gap-2");
  const value = workspaceValue(workspace);
  const keys  = el("span", "");
  const ws    = select(workspaceOptions([], value), value, "Workspace");
  ws.addEventListener("change", () => onChange(keyId, workspaceFilterOf(ws.value)));
  put(wrap, keys, ws);
  (async () => {
    const [, rows] = await Promise.all([loadKeys(signal), loadWorkspaces(keyId, signal)]);
    const options = keyOptions({ all: "모든 키" });
    if (keyId && !options.some(([v]) => v === keyId)) options.push([keyId, keyName(keyId)]);
    const key = select(options, keyId, "API 키");
    key.addEventListener("change", () => onChange(key.value, { workspace_mode: "", workspace: "" }));
    keys.appendChild(key);
    ws.textContent = "";
    for (const [v, text] of workspaceOptions(rows, value)) {
      const opt = el("option", "", text);
      opt.value    = v;
      opt.selected = v === value;
      ws.appendChild(opt);
    }
  })();
  return wrap;
}

/** 조건 객체에서 값이 있는 항목만 URL 인자로 넣는다. */
export function setParams(params, values) {
  for (const [name, value] of Object.entries(values)) if (value) params.set(name, value);
  return params;
}

/**
 * 옮길 workspace를 고르는 입력. 목록에서 고르거나 새 이름을 적는다.
 *
 * @param {Array<{ name: string|null }>} workspaces
 * @param {{ placeholder?: string, value?: string }} [opts]
 * @returns {{ wrap: HTMLElement, read: () => string|null|undefined, input: HTMLInputElement }}
 *   read는 이름, 전역이면 null, 고르지 않았으면 undefined를 돌려준다
 */
export function workspacePicker(workspaces, { placeholder = "workspace 이름", value = "" } = {}) {
  const wrap   = el("div", "space-y-2");
  const listId = `ws-list-${Math.random().toString(36).slice(2)}`;
  const input  = textInput(placeholder, value, INPUT_CLASS + " w-full");
  input.setAttribute("list", listId);
  const list = el("datalist", "");
  list.id = listId;
  for (const w of workspaces) {
    if (!w.name) continue;
    const opt = el("option", "");
    opt.value = w.name;
    list.appendChild(opt);
  }
  const global = checkbox("전역으로 옮기기 (모든 프로젝트의 조회에 나옵니다)", false, (on) => { input.disabled = on; });
  put(wrap, input, list, global.wrap);
  const read = () => {
    if (global.input.checked) return null;
    return input.value.trim() || undefined;
  };
  return { wrap, read, input };
}

/** 파편의 상태 배지 목록 */
export function fragmentBadges(f) {
  const out = [f.workspace ? badge(f.workspace, "info") : badge("전역", "warn")];
  if (f.is_anchor)                    out.push(badge("앵커", "info"));
  if (f.review_state === "pending")   out.push(badge("검토 대기", "warn"));
  if (f.trash_kind === "trash")       out.push(badge("휴지통", "error"));
  else if (f.trash_kind === "held")   out.push(badge("보류함", "warn"));
  else if (f.valid_to)                out.push(badge("닫힘"));
  return out;
}

/** 서버의 능력 이름으로 화면 단추를 켤지 정한다. 아직 읽지 않았으면 켜고 서버 판정에 맡긴다. */
export function can(cap) {
  return hasCapability(state.capabilities, cap);
}
