/**
 * Memento MCP Admin Console: 메모리 운영 화면의 조건과 파편 선택
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 선택은 두 가지다. 파편을 하나씩 고르면 id 목록을 보내고, "검색 결과 전체 선택"은 지금 걸린 조건과 뺀 파편을 보낸다.
 * 조건을 바꾸면 선택은 풀린다.
 */

import { state }  from "./state.js";
import { api }    from "./api.js";
import { fmt }    from "./format.js";
import { showToast } from "./ui.js";
import { el, put, button, select, textInput, workspaceFilterOf, workspaceOptions, workspaceValue, loadWorkspaces, keyOptions, INPUT_CLASS } from "./fragment-ui.js";
import { openMove, openTrash, openRestore, openPurge, openTransfer, canRun } from "./bulk-actions.js";

/** 목록 API와 주소에 그대로 쓰는 조건 이름 */
export const MEMORY_FILTER_KEYS = Object.freeze([
  "q", "topic", "type", "key_id", "group_id", "workspace_mode", "workspace", "status", "session_id", "client", "created_from", "created_to"
]);

export const STATUS_OPTIONS = Object.freeze([
  ["", "휴지통을 뺀 전체"], ["active", "유효"], ["closed", "닫힘"], ["pending", "검토 대기"], ["anchor", "앵커"],
  ["trash", "휴지통"], ["held", "보류함"], ["orphaned", "주인 없는 기억"], ["all", "전체"]
]);

/** 날짜 입력값(YYYY-MM-DD)을 그날의 처음이나 끝 시각으로 바꾼다. 이미 시각이 있으면 그대로 둔다. */
function dayBound(value, end) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const at = new Date(`${value}T${end ? "23:59:59.999" : "00:00:00"}`);
  return Number.isNaN(at.getTime()) ? value : at.toISOString();
}

/** 걸린 조건만 담은 객체. 목록, 내보내기, 작업이 함께 쓴다. */
export function activeFilter(filter = state.memoryFilter) {
  const out = {};
  for (const name of MEMORY_FILTER_KEYS) {
    const value = filter[name];
    if (!value) continue;
    out[name] = name === "created_from" ? dayBound(value, false) : name === "created_to" ? dayBound(value, true) : value;
  }
  return out;
}

/** 조건 요약. 목록 위에 보인다. */
export function filterSummary(filter = state.memoryFilter) {
  const status = STATUS_OPTIONS.find(([v]) => v === filter.status)?.[1];
  return [
    filter.q          && `"${filter.q}"`,
    filter.topic      && `topic:${filter.topic}`,
    filter.type       && `type:${filter.type}`,
    filter.key_id     && `key:${filter.key_id}`,
    filter.group_id   && `group:${filter.group_id}`,
    filter.workspace_mode === "global" ? "전역" : filter.workspace && `workspace:${filter.workspace}`,
    filter.status     && `상태:${status ?? filter.status}`,
    filter.session_id && `세션:${filter.session_id}`,
    filter.client     && `클라이언트:${filter.client}`,
    filter.created_from && `${filter.created_from}부터`,
    filter.created_to   && `${filter.created_to}까지`
  ].filter(Boolean);
}

/**
 * 둘째 조건 줄: workspace, 상태, 세션, 클라이언트, 만든 기간.
 *
 * @returns {{ bar: HTMLElement, read: () => object, reloadWorkspaces: (keyId: string) => Promise<void> }}
 */
export function renderDetailFilters(onApply) {
  const f     = state.memoryFilter;
  const bar   = el("div", "flex flex-wrap items-center gap-2 glass-panel p-2 rounded-sm mt-2");
  bar.id      = "memory-detail-filters";
  const ws    = select(workspaceOptions([], workspaceValue(f)), workspaceValue(f), "Workspace");
  ws.id       = "filter-workspace";
  const status = select(STATUS_OPTIONS, f.status ?? "", "상태");
  status.id   = "filter-status";
  const session = textInput("세션 참조값 또는 세션 ID", f.session_id);
  session.id  = "filter-session-id";
  const client = textInput("클라이언트", f.client);
  client.id   = "filter-client";
  const from  = dateInput("만든 날 (부터)", f.created_from, "filter-created-from");
  const to    = dateInput("만든 날 (까지)", f.created_to, "filter-created-to");
  put(bar, ws, status, session, client, from, el("span", "text-xs text-slate-500", "~"), to);
  ws.addEventListener("change", onApply);
  status.addEventListener("change", onApply);
  for (const input of [session, client]) input.addEventListener("keydown", (e) => { if (e.key === "Enter") onApply(); });
  for (const input of [from, to]) input.addEventListener("change", onApply);

  const read = () => ({
    ...workspaceFilterOf(ws.value), status: status.value, session_id: session.value.trim(), client: client.value.trim(),
    created_from: from.value, created_to: to.value
  });
  const reloadWorkspaces = async (keyId) => {
    const rows  = await loadWorkspaces(keyId);
    const value = ws.value;
    ws.textContent = "";
    for (const [v, text] of workspaceOptions(rows, value)) {
      const opt = el("option", "", text);
      opt.value = v;
      opt.selected = v === value;
      ws.appendChild(opt);
    }
  };
  return { bar, read, reloadWorkspaces };
}

function dateInput(label, value, id) {
  const node = el("input", INPUT_CLASS);
  node.type  = "date";
  node.id    = id;
  node.value = value ?? "";
  node.title = label;
  node.setAttribute("aria-label", label);
  return node;
}

/** 고른 파편. all이면 조건 전체에서 exclude를 뺀 것이고, 아니면 ids다. */
const picked = { all: false, ids: new Set(), exclude: new Set(), total: 0 };

export function clearSelection() {
  picked.all = false;
  picked.ids.clear();
  picked.exclude.clear();
  picked.total = 0;
}

export function isPicked(id) {
  return picked.all ? !picked.exclude.has(id) : picked.ids.has(id);
}

export function togglePick(id, on) {
  const set = picked.all ? picked.exclude : picked.ids;
  if (on !== picked.all) set.add(id);
  else set.delete(id);
}

export function pickedCount() {
  return picked.all ? Math.max(0, picked.total - picked.exclude.size) : picked.ids.size;
}

/** 작업 API에 보낼 선택 */
export function pickedSelection() {
  return picked.all ? { filter: activeFilter(), exclude: [...picked.exclude] } : { ids: [...picked.ids] };
}

/**
 * 선택 줄. 목록 위에 붙는다.
 *
 * @param {{ fragments: object[], onPick: () => void, onDone: () => void }} opts onPick은 체크 상태만 다시 그린다
 */
export function renderSelectionBar({ fragments, onPick, onDone }) {
  const bar = el("div", "flex flex-wrap items-center gap-2 mb-4");
  bar.id    = "memory-selection";
  const redraw = () => { bar.textContent = ""; draw(); onPick(); };

  const draw = () => {
    const count   = pickedCount();
    const onPage  = fragments.filter((f) => isPicked(f.id)).length;
    const allHere = fragments.length > 0 && onPage === fragments.length;
    put(bar, button(allHere ? "이 쪽 선택 풀기" : "이 쪽 선택", () => {
      fragments.forEach((f) => togglePick(f.id, !allHere));
      redraw();
    }, "btn text-xs"));
    if (!picked.all) {
      put(bar, button("검색 결과 전체 선택", async () => {
        const res = await api(`/memory/fragments?${new URLSearchParams({ ...activeFilter(), count_only: "true" })}`);
        if (!res.ok) { showToast("검색 결과 수를 세지 못했습니다", "error"); return; }
        clearSelection();
        picked.all   = true;
        picked.total = res.data.total;
        redraw();
      }, "btn text-xs"));
    }
    if (count === 0) return;
    put(bar, el("span", "text-xs text-primary font-bold", `${fmt(count)}개 선택${picked.all ? " (검색 결과 전체)" : ""}`),
      button("선택 풀기", () => { clearSelection(); redraw(); }, "btn text-xs"));
    const finish  = () => { clearSelection(); onDone(); };
    const keyId   = state.memoryFilter.key_id || fragments.find((f) => isPicked(f.id))?.key_id || "";
    const inTrash = ["trash", "held"].includes(state.memoryFilter.status);
    const common  = { onDone: finish, keyId };
    const run     = (open) => () => open({ ...common, selection: pickedSelection() });
    const actions = inTrash
      ? [["restore", "복원", run(openRestore)], ["purge", "영구 삭제", run(openPurge)]]
      : [
        ["move", "Workspace 옮기기", run(openMove)], ["transfer", "다른 키로", run(openTransfer)],
        ["trash", "보류함으로", run((o) => openTrash({ ...o, hold: true }))], ["trash", "휴지통으로", run(openTrash)], ["purge", "영구 삭제", run(openPurge)]
      ];
    const acts = el("div", "flex flex-wrap gap-2 w-full");
    put(bar, acts);
    for (const [kind, label, open] of actions) {
      if (canRun(kind)) put(acts, button(label, open, kind === "purge" ? "btn btn-danger text-xs" : "btn text-xs"));
    }
  };
  draw();
  return { bar, redraw };
}

/** 키 선택 상자를 목록으로 채운다. */
export function fillKeySelect(node, value) {
  node.textContent = "";
  const options = keyOptions({ all: "KEY: *" });
  if (value && !options.some(([v]) => v === value)) options.push([value, value]);
  for (const [v, text] of options) {
    const opt = el("option", "", text);
    opt.value = v;
    opt.selected = v === value;
    node.appendChild(opt);
  }
}
