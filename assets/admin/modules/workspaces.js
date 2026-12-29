/**
 * Memento MCP Admin Console: Workspace 정리 화면
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 키 하나의 workspace를 표로 보여 주고, 잘못 저장된 파편을 옮기거나 이름이 갈라진 workspace를 합친다.
 *   목록        workspace마다 파편 수와 상태. 두 개를 골라 합친다
 *   파편 옮기기  세션으로 추정한 workspace별 묶음이나 직접 정한 조건으로 옮긴다
 *   정리 도우미  진단, 이름 맞추기, 추천대로 옮기기, 남은 파편을 차례로 안내한다
 */

import { state, beginRender, syncRoute, navigate } from "./state.js";
import { api }                               from "./api.js";
import { showModal, closeModal, showToast }  from "./ui.js";
import { fmt, fmtDate, loadingHtml }         from "./format.js";
import {
  el, put, button, badge, select, textInput, checkbox, field, pageHeader, panel, table, failure, errorBox,
  loadKeys, keyOptions, keyName, workspaceName, workspacePicker, can, MASTER_KEY, INPUT_CLASS, checkInput
} from "./fragment-ui.js";
import { openJobPreview }                    from "./job-dialog.js";
import { openMove, openTrash, openTransfer, scopeFilter, canRun } from "./bulk-actions.js";

/** 이 화면의 상태. view는 list, move, guide */
const view = { key: "", mode: "list", from: null, step: 1 };

/** 전역 파편을 주소에 적는 값. workspace 이름은 w: 를 붙여 구분한다. */
const GLOBAL = "global";
const fromValue = (name) => (name === null ? GLOBAL : `w:${name}`);
const fromName  = (value) => (value === GLOBAL ? null : value.slice(2));

export const workspacesRoute = {
  fromQuery(query) {
    view.key  = query.get("key") ?? "";
    view.mode = ["move", "guide"].includes(query.get("mode")) ? query.get("mode") : "list";
    const from = query.get("from") ?? "";
    view.from = from === GLOBAL || from.startsWith("w:") ? from : null;
    if (view.mode === "move" && view.from === null) view.mode = "list";
    view.step = Math.min(4, Math.max(1, parseInt(query.get("step") ?? "", 10) || 1));
  },
  toQuery() {
    return {
      key: view.key, mode: view.mode === "list" ? "" : view.mode,
      from: view.mode === "move" ? view.from : "", step: view.mode === "guide" ? view.step : ""
    };
  }
};

/** workspace 상태의 배지 문구 */
export function stateBadge({ state: code, target }) {
  switch (code) {
    case "global":      return badge("전역", "warn");
    case "key_default": return badge("키 기본값", "info");
    case "not_project": return badge("프로젝트가 아닌 경로", "warn");
    case "alias":       return badge(`별칭 → ${target}`);
    case "spelling":    return badge(`다른 표기: ${target}`, "warn");
    case "same_name":   return badge(`같은 이름: ${target}`, "warn");
    default:            return badge(code);
  }
}

/** 합치기를 권할 쌍: 다른 표기나 같은 이름이 함께 있는 workspace. 같은 쌍은 한 번만 낸다. */
export function mergeCandidates(workspaces) {
  const seen = new Set();
  const out  = [];
  for (const w of workspaces) {
    for (const s of w.states) {
      if (!["spelling", "same_name", "alias"].includes(s.state) || !s.target) continue;
      if (s.state === "alias" && w.live + w.closed + w.trash === 0) continue;
      const id = [w.name, s.target].sort().join("\n");
      if (seen.has(id)) continue;
      seen.add(id);
      const other = workspaces.find((o) => o.name === s.target);
      /** 다른 표기는 파편이 적은 쪽을 많은 쪽으로, 수가 같으면 긴 표기를 짧은 쪽으로 합친다. 같은 이름과 별칭은 target이 정식 이름이다. */
      const swap = s.state === "spelling" && other && (w.live - other.live || s.target.length - w.name.length) > 0;
      out.push({ from: swap ? s.target : w.name, to: swap ? w.name : s.target, count: swap ? other.live : w.live, state: s.state });
    }
  }
  return out;
}

/** 정리 대상이 되는 출발지: 전역, 프로젝트가 아닌 경로, 키 기본값 */
export function looseSources(workspaces) {
  return workspaces.filter((w) => w.live > 0 && w.states.some((s) => ["global", "not_project", "key_default"].includes(s.state)));
}

/** 출발 workspace의 유효 파편 조건 */
function sourceFilter(name) {
  return { ...scopeFilter(view.key, name === null ? GLOBAL : `w:${name}`), status: "active" };
}

/** 합치기 미리보기. 합친 뒤에도 옛 이름을 쓰는 에이전트가 있으므로 별칭 만들기를 기본으로 켠다. */
function openMerge(from, to, onDone) {
  const body   = el("div", "space-y-3");
  const alias  = checkbox(`앞으로 "${from}" 이름으로 들어오는 저장과 조회도 "${to}" 쪽으로 보내기 (별칭 만들기)`, view.key !== MASTER_KEY);
  alias.input.disabled = view.key === MASTER_KEY;
  put(body, el("p", "text-sm text-on-surface", `"${from}"의 파편을 모두 "${to}" 쪽으로 옮깁니다.`),
    el("p", "text-xs text-slate-400", "닫힌 파편과 휴지통의 파편, 보존 정책도 함께 옮깁니다. 되돌리기는 작업과 휴지통 화면에서 합니다."), alias.wrap);
  showModal("Workspace 합치기", body, [{
    label: "미리보기", cls: "btn-primary",
    handler: () => openJobPreview({ kind: "merge", params: { keyId: view.key, from, to, createAlias: alias.input.checked }, onDone })
  }], { cancelLabel: "닫기" });
}

async function saveAlias(alias, workspace) {
  const res = await api(`/keys/${encodeURIComponent(view.key)}/workspace-aliases`, { method: "PUT", body: { alias, workspace } });
  if (!res.ok) showToast(failure("별칭을 저장하지 못했습니다", res), "error");
  return res.ok;
}

/** 별칭 만들기. 이미 저장된 파편을 함께 합칠지도 고른다. */
function openAlias(from, workspaces, reload) {
  const body   = el("div", "space-y-3");
  const picker = textInput("정식 workspace 이름", "", INPUT_CLASS + " w-full");
  const list   = el("datalist", "");
  list.id      = "alias-targets";
  picker.setAttribute("list", list.id);
  for (const w of workspaces) {
    if (!w.name || w.name === from) continue;
    const opt = el("option", "");
    opt.value = w.name;
    list.appendChild(opt);
  }
  const merge = checkbox("저장된 파편도 합치기", true);
  const error = el("div", "text-xs text-error");
  put(body, el("p", "text-xs text-slate-400", `"${from}" 이름으로 들어오는 저장과 조회를 다른 workspace로 보냅니다.`),
    field("보낼 workspace", picker), list, merge.wrap, error);
  showModal("별칭 만들기", body, [{
    label: "만들기", cls: "btn-primary",
    handler: async () => {
      const to = picker.value.trim();
      if (!to || to === from) { error.textContent = "보낼 workspace를 입력하세요"; return; }
      if (merge.input.checked) {
        openJobPreview({ kind: "merge", params: { keyId: view.key, from, to, createAlias: true }, onDone: reload });
        return;
      }
      if (!await saveAlias(from, to)) return;
      closeModal();
      showToast("별칭을 만들었습니다", "success");
      reload();
    }
  }], { cancelLabel: "닫기" });
}

/** workspace 표와 별칭 목록 */
function renderList(slot, data, reload) {
  const picks  = new Set();
  const toggle = el("div", "flex items-center gap-2 mb-3");
  const drawBar = () => {
    toggle.textContent = "";
    if (!canRun("merge")) return;
    if (picks.size !== 2) {
      toggle.appendChild(el("span", "text-xs text-slate-500", "합치려면 workspace 두 개를 고르세요."));
      return;
    }
    const [a, b] = [...picks];
    put(toggle, button(`"${a}" → "${b}" 합치기`, () => openMerge(a, b, reload), "btn text-xs"),
      button(`"${b}" → "${a}" 합치기`, () => openMerge(b, a, reload), "btn text-xs"));
  };

  const rows = data.workspaces.map((w) => {
    const pick = w.name && canRun("merge") ? checkInput(`${w.name} 선택`) : null;
    if (pick) {
      pick.addEventListener("change", () => { if (pick.checked) picks.add(w.name); else picks.delete(w.name); drawBar(); });
    }
    const states = put(el("div", "flex flex-wrap gap-1"), ...w.states.map(stateBadge));
    const acts   = el("div", "flex flex-wrap gap-1");
    if (w.live > 0 && canRun("move")) acts.appendChild(button("파편 옮기기", () => navigate("workspaces", { key: view.key, mode: "move", from: fromValue(w.name) }), "btn text-[11px]"));
    if (w.name && data.keyName && can("key.policy") && !w.states.some((s) => s.state === "alias")) {
      acts.appendChild(button("별칭 만들기", () => openAlias(w.name, data.workspaces, reload), "btn text-[11px]"));
    }
    const open = () => navigate("memory", { key_id: view.key, ...(w.name ? { workspace_mode: "named", workspace: w.name } : { workspace_mode: "global" }) });
    return {
      id: w.name ?? "", onClick: open,
      cells: [pick ?? "", el("span", "font-mono break-all", workspaceName(w.name)), fmt(w.live), fmt(w.closed), fmt(w.anchors), fmt(w.pending), fmtDate(w.last_saved_at), states, acts]
    };
  });
  put(slot, toggle, table(["", "이름", "유효 파편", "닫힌 파편", "앵커", "검토 대기", "마지막 저장", "상태", ""], rows, "저장된 파편이 없습니다"),
    el("p", "text-[11px] text-slate-500 mt-2", "행을 누르면 그 workspace의 파편 목록이 열립니다."));
  drawBar();

  if (data.aliases.length > 0) {
    const box = panel("별칭", "왼쪽 이름으로 들어오는 저장과 조회를 오른쪽 workspace로 보냅니다.");
    for (const a of data.aliases) {
      const line = el("div", "flex items-center justify-between gap-3 text-xs border-b border-white/5 py-1");
      put(line, el("span", "font-mono break-all", `${a.alias} → ${a.workspace}`), can("key.policy")
        ? button("지우기", async () => { if (await saveAlias(a.alias, null)) { showToast("별칭을 지웠습니다", "success"); reload(); } }, "btn text-[11px]") : null);
      box.appendChild(line);
    }
    put(slot, put(el("div", "mt-6"), box));
  }
}

/** 세션으로 추정한 workspace별 묶음 */
async function renderSuggestions(slot, name, reload) {
  slot.appendChild(loadingHtml());
  const res = await api(`/keys/${encodeURIComponent(view.key)}/workspace-moves?${new URLSearchParams({ from: name ?? "" })}`);
  if (!slot.isConnected) return 0;
  slot.textContent = "";
  if (!res.ok) { slot.appendChild(errorBox(failure("추천을 불러오지 못했습니다", res))); return 0; }
  const { total, suggestions } = res.data;
  if (suggestions.length === 0) {
    slot.appendChild(el("p", "text-xs text-slate-400", `유효 파편 ${fmt(total)}개 가운데 세션으로 workspace를 추정할 수 있는 파편이 없습니다.`));
    return 0;
  }
  for (const s of suggestions) {
    const box  = el("div", "border border-white/10 rounded-sm p-3 mb-3");
    const head = el("div", "flex flex-wrap items-center justify-between gap-3 mb-2");
    put(head, el("div", "text-xs text-on-surface font-mono break-all", `${s.workspace} (${fmt(s.count)}개)`),
      canRun("move") ? button("이 묶음 옮기기", () => openMove({ selection: { filter: { ...sourceFilter(name), suggested_workspace: s.workspace } }, to: s.workspace, onDone: reload }), "btn btn-primary text-xs") : null);
    box.appendChild(head);
    for (const f of s.sample) {
      put(box, put(el("div", "text-xs border-l border-white/10 pl-2 mb-1"), el("div", "text-slate-500", `${f.topic ?? "-"} · ${f.type}`), el("div", "text-slate-300 line-clamp-2", f.preview ?? "")));
    }
    slot.appendChild(box);
  }
  return suggestions.length;
}

/** 조건을 직접 정해 옮기기 */
function renderManualMove(slot, name, workspaces, reload) {
  const topic   = textInput("topic에 들어 있는 낱말");
  const session = textInput("세션 참조값 또는 세션 ID");
  const type    = select([["", "모든 유형"], ...["fact", "error", "decision", "procedure", "preference", "episode", "relation"].map((t) => [t, t])], "", "유형");
  const date    = (label) => { const n = el("input", INPUT_CLASS); n.type = "date"; n.setAttribute("aria-label", label); return n; };
  const from    = date("만든 날 (부터)");
  const to      = date("만든 날 (까지)");
  const picker  = workspacePicker(workspaces.filter((w) => w.name !== name));
  const grid    = el("div", "grid grid-cols-1 md:grid-cols-2 gap-3");
  put(grid, field("topic", topic), field("세션", session), field("유형", type), field("만든 날 (부터)", from), field("만든 날 (까지)", to), field("옮길 workspace", picker.wrap));
  const start = button("미리보기", () => {
    const target = picker.read();
    if (target === undefined) { showToast("옮길 workspace를 입력하세요", "warning"); return; }
    const filter = { ...sourceFilter(name) };
    if (topic.value.trim())   filter.topic = topic.value.trim();
    if (session.value.trim()) filter.session_id = session.value.trim();
    if (type.value)           filter.type = type.value;
    if (from.value) filter.created_from = new Date(`${from.value}T00:00:00`).toISOString();
    if (to.value)   filter.created_to   = new Date(`${to.value}T23:59:59.999`).toISOString();
    openMove({ selection: { filter }, to: target, onDone: reload });
  }, "btn btn-primary text-xs");
  put(slot, grid, put(el("div", "flex justify-end mt-3"), start));
}

function renderMove(slot, data, reload) {
  const name = fromName(view.from);
  const back = button("목록으로", () => navigate("workspaces", { key: view.key }), "btn text-xs");
  put(slot, put(el("div", "flex items-center gap-3 mb-4"), back, el("span", "text-sm text-on-surface", `${workspaceName(name)}의 파편 옮기기`)));
  const suggest = panel("추천", "같은 세션의 다른 파편이 workspace를 하나만 썼으면 그 workspace를 추천합니다.");
  const inner   = el("div", "");
  put(slot, put(suggest, inner));
  renderSuggestions(inner, name, reload);
  const manual = panel("직접 고르기", "조건에 맞는 파편을 정한 workspace로 옮깁니다. 파편을 하나씩 고르려면 메모리 운영 화면에서 체크하세요.");
  put(slot, put(el("div", "mt-6"), manual));
  renderManualMove(manual, name, data.workspaces, reload);
}

const STEPS = ["진단", "이름 맞추기", "추천대로 옮기기", "남은 파편"];

/** 정리 도우미 */
function renderGuide(slot, data, reload) {
  const nav = el("div", "flex flex-wrap gap-2 mb-4");
  STEPS.forEach((label, i) => {
    const on = view.step === i + 1;
    nav.appendChild(button(`${i + 1}. ${label}`, () => navigate("workspaces", { key: view.key, mode: "guide", step: String(i + 1) }), `btn text-xs${on ? " btn-primary" : ""}`));
  });
  const box = el("div", "space-y-4");
  put(slot, nav, box);
  [guideDiagnosis, guideNames, guideMoves, guideRest][view.step - 1](box, data, reload);
  if (view.step < 4) put(slot, put(el("div", "flex justify-end mt-4"), button("다음 단계", () => navigate("workspaces", { key: view.key, mode: "guide", step: String(view.step + 1) }), "btn text-xs")));
}

function guideDiagnosis(box, data) {
  const sum  = (code) => data.workspaces.filter((w) => w.states.some((s) => s.state === code)).reduce((n, w) => n + w.live, 0);
  const rows = [
    ["전역 파편", sum("global"), "모든 프로젝트의 조회에 나옵니다."],
    ["프로젝트가 아닌 경로에 저장된 파편", sum("not_project"), "홈이나 임시 폴더 이름으로 저장돼 프로젝트에서 조회되지 않습니다."],
    ["키 기본값에 저장된 파편", sum("key_default"), "workspace를 보내지 않은 저장이 모인 곳입니다. 여러 프로젝트가 섞였을 수 있습니다."],
    ["이름이 갈라진 workspace", mergeCandidates(data.workspaces).length, "같은 프로젝트가 여러 이름으로 나뉘어 서로 조회되지 않습니다."]
  ];
  box.appendChild(table(["항목", "수", "영향"], rows.map(([a, b, c]) => ({ cells: [a, fmt(b), c] })), ""));
}

function guideNames(box, data, reload) {
  const list = mergeCandidates(data.workspaces);
  box.appendChild(el("p", "text-xs text-slate-400", "같은 프로젝트인지 확인하고 합치세요. 이름만 같고 다른 프로젝트라면 그대로 둡니다."));
  box.appendChild(table(["없앨 이름", "합칠 이름", "옮길 파편", ""], list.map((c) => ({
    cells: [el("span", "font-mono break-all", c.from), el("span", "font-mono break-all", c.to), fmt(c.count),
      canRun("merge") ? button("합치기", () => openMerge(c.from, c.to, reload), "btn btn-primary text-[11px]") : ""]
  })), "이름이 갈라진 workspace가 없습니다"));
}

function guideMoves(box, data, reload) {
  const sources = looseSources(data.workspaces);
  if (sources.length === 0) { box.appendChild(el("p", "text-sm text-slate-400", "옮길 파편이 없습니다")); return; }
  for (const w of sources) {
    const part  = panel(`${workspaceName(w.name)} (유효 파편 ${fmt(w.live)}개)`);
    const inner = el("div", "");
    put(box, put(part, inner));
    renderSuggestions(inner, w.name, reload);
  }
}

function guideRest(box, data, reload) {
  const sources = looseSources(data.workspaces);
  box.appendChild(el("p", "text-xs text-slate-400", "어느 프로젝트의 기억인지 알 수 없는 파편을 정리합니다. 보류함의 파편은 조회되지 않고 자동으로 지워지지도 않으며, 나중에 workspace를 정해 꺼낼 수 있습니다. 휴지통의 파편은 보관 기간이 지나면 지워집니다. 그대로 두려면 아무것도 누르지 않아도 됩니다."));
  box.appendChild(table(["어디에 있는 파편", "유효 파편", "앵커", ""], sources.map((w) => {
    const acts = el("div", "flex flex-wrap gap-1 justify-end");
    const selection = { filter: sourceFilter(w.name) };
    put(acts, button("파편 보기", () => navigate("memory", { ...sourceFilter(w.name) }), "btn text-[11px]"));
    if (canRun("trash")) {
      put(acts, button("보류함으로", () => openTrash({ selection, hold: true, onDone: reload }), "btn text-[11px]"),
        button("휴지통으로", () => openTrash({ selection, onDone: reload }), "btn text-[11px]"));
    }
    return { cells: [el("span", "font-mono break-all", workspaceName(w.name)), fmt(w.live), fmt(w.anchors), acts] };
  }), "정리할 파편이 없습니다"));
}

/** 없는 키를 가리키는 기억 */
async function renderOrphans(slot, reload, ctx) {
  const res = await api("/memory/orphaned-keys", { signal: ctx.signal });
  if (!ctx.isCurrent() || !res.ok || res.data.keys.length === 0) return;
  const box = panel("주인 없는 기억", "키는 지워졌는데 파편이 남아 어느 키로도 조회되지 않습니다. 다른 키로 옮기거나 휴지통으로 보내세요.");
  box.appendChild(table(["지워진 키의 id", "유효 파편", "닫힌 파편", "마지막 저장", ""], res.data.keys.map((k) => {
    const acts = el("div", "flex flex-wrap gap-1 justify-end");
    put(acts, button("파편 보기", () => navigate("memory", { key_id: k.key_id, status: "all" }), "btn text-[11px]"));
    if (canRun("transfer")) acts.appendChild(button("다른 키로 옮기기", () => openTransfer({ selection: { filter: { key_id: k.key_id } }, fromKey: k.key_id, onDone: reload }), "btn text-[11px]"));
    if (canRun("trash"))    acts.appendChild(button("휴지통으로", () => openTrash({ selection: { filter: { key_id: k.key_id } }, onDone: reload }), "btn text-[11px]"));
    return { cells: [el("span", "font-mono break-all", k.key_id), fmt(k.live), fmt(k.closed), fmtDate(k.last_saved_at), acts] };
  }), ""));
  slot.appendChild(box);
}

export async function renderWorkspaces(container) {
  const ctx = beginRender();
  container.textContent = "";
  container.appendChild(loadingHtml());
  await loadKeys(ctx.signal);
  if (!ctx.isCurrent()) return;
  if (!view.key) view.key = state.keys.find((k) => k.status === "active")?.id ?? state.keys[0]?.id ?? MASTER_KEY;
  syncRoute();

  const res = await api(`/keys/${encodeURIComponent(view.key)}/workspaces`, { signal: ctx.signal });
  if (!ctx.isCurrent()) return;
  container.textContent = "";
  const reload = () => { if (ctx.isCurrent()) renderWorkspaces(container); };

  const options = keyOptions();
  if (!options.some(([v]) => v === view.key)) options.push([view.key, keyName(view.key)]);
  const key = select(options, view.key, "API 키");
  key.id = "workspaces-key";
  key.addEventListener("change", () => navigate("workspaces", { key: key.value }));
  container.appendChild(pageHeader("Workspace 정리", "키에 저장된 workspace를 살펴보고, 섞이거나 갈라진 기억을 제자리로 옮깁니다.", [
    key,
    view.mode === "guide" ? button("목록으로", () => navigate("workspaces", { key: view.key }))
      : button("정리 도우미", () => navigate("workspaces", { key: view.key, mode: "guide", step: "1" }), "btn btn-primary")
  ]));

  if (!res.ok) {
    container.appendChild(errorBox(failure("workspace 목록을 불러오지 못했습니다", res)));
    return;
  }
  const main = el("div", "");
  container.appendChild(main);
  if (view.mode === "move") renderMove(main, res.data, reload);
  else if (view.mode === "guide") renderGuide(main, res.data, reload);
  else {
    renderList(main, res.data, reload);
    const orphans = el("div", "mt-6");
    container.appendChild(orphans);
    await renderOrphans(orphans, reload, ctx);
  }
}
