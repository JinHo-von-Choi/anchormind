/**
 * Memento MCP Admin Console: 작업과 휴지통 화면
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 *   작업       관리자가 실행한 여러 파편 작업. 진행을 보고 멈추거나 되돌린다
 *   휴지통     휴지통과 보류함의 파편. 복원하거나 바로 영구 삭제한다
 *   자동 정리  서버가 주기마다 한 정리. 한 주기를 통째로 되돌린다
 */

import { beginRender, syncRoute, navigate }  from "./state.js";
import { api }                               from "./api.js";
import { showModal, closeModal, showToast }  from "./ui.js";
import { fmt, fmtDate, loadingHtml }         from "./format.js";
import {
  el, put, button, badge, select, pageHeader, panel, table, failure, errorBox, loadKeys, keyOptions, keyName, workspaceName, can, checkInput
} from "./fragment-ui.js";
import { JOB_KIND_LABELS, JOB_STATUS_LABELS, mountJob, renderJobSummary } from "./job-dialog.js";
import { openRestore, openPurge, canRun }    from "./bulk-actions.js";
import { settingLine }                       from "./settings-lines.js";

const TRASH_PAGE_SIZE = 50;

const view = { tab: "jobs", job: "", key: "", status: "", kind: "trash", page: 1 };

const TABS = [["jobs", "작업"], ["trash", "휴지통"], ["cycles", "자동 정리"]];

export const jobsRoute = {
  fromQuery(query) {
    view.tab    = TABS.some(([id]) => id === query.get("tab")) ? query.get("tab") : "jobs";
    view.job    = query.get("job") ?? "";
    view.key    = query.get("key") ?? "";
    view.status = query.get("status") ?? "";
    view.kind   = query.get("kind") === "held" ? "held" : "trash";
    view.page   = Math.max(1, parseInt(query.get("page") ?? "", 10) || 1);
  },
  toQuery() {
    return {
      tab: view.tab === "jobs" ? "" : view.tab, job: view.tab === "jobs" ? view.job : "", key: view.key,
      status: view.tab === "jobs" ? view.status : "", kind: view.tab === "trash" && view.kind === "held" ? "held" : "",
      page: view.tab === "trash" && view.page > 1 ? view.page : ""
    };
  }
};

/** 작업의 범위를 한 줄로 */
export function jobScope(job) {
  const p = job.params ?? {};
  if (job.kind === "move")     return `→ ${workspaceName(p.to)}`;
  if (job.kind === "merge")    return `${p.from} → ${p.to}`;
  if (job.kind === "transfer") return `→ ${keyName(p.toKey)}${p.copy ? " (복사)" : ""}`;
  if (job.kind === "trash")    return p.hold ? "보류함" : (job.summary?.byKey ?? []).map((k) => keyName(k.name)).join(", ") || "-";
  if (job.kind === "purge" && p.historyOfKey) return `${keyName(p.historyOfKey)}의 기억 비우기`;
  return "-";
}

async function renderJobDetail(slot, ctx) {
  slot.appendChild(loadingHtml());
  const res = await api(`/memory/jobs/${encodeURIComponent(view.job)}`, { signal: ctx.signal });
  if (!ctx.isCurrent()) return;
  slot.textContent = "";
  if (!res.ok) { slot.appendChild(errorBox(failure("작업을 불러오지 못했습니다", res))); return; }
  const job = res.data;
  const box = panel(`${JOB_KIND_LABELS[job.kind] ?? job.kind}: ${jobScope(job)}`);
  put(box, el("div", "text-[11px] text-slate-500 font-mono break-all", `${job.id} · ${job.started_by ?? job.created_by} · ${fmtDate(job.started_at ?? job.created_at)}`));
  const live = el("div", "space-y-3");
  const back = put(el("div", "flex gap-2"), button("목록으로", () => navigate("jobs", { key: view.key }), "btn text-xs"),
    can("audit.read") ? button("이 작업의 감사 기록", () => navigate("audit", { target_type: "admin_job", target_id: job.id }), "btn text-xs") : null);
  put(slot, back, put(el("div", "mt-4"), put(box, live, el("hr", "border-white/10"), el("div", "text-xs text-slate-400", "미리보기 때의 요약"), renderJobSummary(job))));
  mountJob(live, job, { isCurrent: ctx.isCurrent });
}

async function renderJobList(slot, ctx) {
  const bar = el("div", "flex flex-wrap gap-2 mb-4");
  const key = select(keyOptions({ all: "모든 키", master: false }), view.key, "키");
  const status = select([["", "모든 상태"], ...Object.entries(JOB_STATUS_LABELS).filter(([s]) => s !== "previewed")], view.status, "상태");
  for (const node of [key, status]) node.addEventListener("change", () => navigate("jobs", { key: key.value, status: status.value }));
  put(slot, put(bar, key, status));
  const list = el("div", "");
  put(slot, put(list, loadingHtml()));
  const params = new URLSearchParams({ limit: "100" });
  if (view.key)    params.set("key_id", view.key);
  if (view.status) params.set("status", view.status);
  const res = await api(`/memory/jobs?${params}`, { signal: ctx.signal });
  if (!ctx.isCurrent()) return;
  list.textContent = "";
  if (!res.ok) { list.appendChild(errorBox(failure("작업 목록을 불러오지 못했습니다", res))); return; }
  list.appendChild(table(["시작한 때", "작업", "범위", "키", "처리", "상태", "실행한 사람"], res.data.jobs.map((job) => {
    const p = job.progress ?? {};
    const n = ["rolled_back", "rolling_back"].includes(job.status) ? `${fmt(p.undone)}개 되돌림` : `${fmt(p.done)} / ${fmt(job.planned)}`;
    return {
      id: job.id, onClick: () => navigate("jobs", { job: job.id, key: view.key }),
      cells: [fmtDate(job.started_at ?? job.created_at), button(JOB_KIND_LABELS[job.kind] ?? job.kind, () => navigate("jobs", { job: job.id, key: view.key }), "text-primary hover:underline"),
        jobScope(job), job.key_ids.map(keyName).join(", ") || "마스터", n + (p.conflict ? ` (충돌 ${fmt(p.conflict)})` : ""),
        badge(JOB_STATUS_LABELS[job.status] ?? job.status, job.status === "failed" ? "error" : job.status === "completed" ? "plain" : "info"), job.started_by ?? job.created_by]
    };
  }), "실행한 작업이 없습니다"));
}

/** 지울 때까지 남은 날 */
export function purgeText(trash, now = Date.now()) {
  if (!trash?.purge_after) return "자동으로 지우지 않음";
  const days = Math.ceil((new Date(trash.purge_after).getTime() - now) / 86_400_000);
  return days <= 0 ? "곧 지워짐" : `${days}일 뒤 지워짐`;
}

async function renderTrash(slot, ctx, reload) {
  const bar  = el("div", "flex flex-wrap items-center gap-2 mb-4");
  const key  = select(keyOptions({ all: "모든 키" }), view.key, "키");
  const kind = select([["trash", "휴지통"], ["held", "보류함"]], view.kind, "보관 종류");
  for (const node of [key, kind]) node.addEventListener("change", () => navigate("jobs", { tab: "trash", key: key.value, kind: kind.value }));
  const acts = el("div", "flex flex-wrap gap-2 ml-auto");
  const list = el("div", "");
  put(slot, settingLine("trash", "휴지통에 넣은 기억은 {v} 완전히 지운다."), put(bar, kind, key, acts), put(list, loadingHtml()));

  const filter = { status: view.kind, ...(view.key ? { key_id: view.key } : {}) };
  const res = await api(`/memory/fragments?${new URLSearchParams({ ...filter, detail: "true", limit: String(TRASH_PAGE_SIZE), page: String(view.page) })}`, { signal: ctx.signal });
  if (!ctx.isCurrent()) return;
  list.textContent = "";
  if (!res.ok) { list.appendChild(errorBox(failure("휴지통을 불러오지 못했습니다", res))); return; }

  const { items, total } = res.data;
  const picks = new Set();
  const place = view.kind === "held" ? "보류함" : "휴지통";
  const draw  = () => {
    acts.textContent = "";
    if (total === 0) return;
    const some      = picks.size > 0;
    const selection = some ? { ids: [...picks] } : { filter };
    const label     = some ? `고른 ${fmt(picks.size)}개` : `전체 ${fmt(total)}개`;
    if (canRun("restore")) acts.appendChild(button(`${label} 복원`, () => openRestore({ selection, keyId: view.key, onDone: reload }), "btn text-xs"));
    if (canRun("purge"))   acts.appendChild(button(`${label} 영구 삭제`, () => openPurge({ selection, params: { includeAnchors: true, includePending: true, includeProtected: true }, onDone: reload }), "btn btn-danger text-xs"));
  };
  list.appendChild(table(["", "내용", "키", "Workspace", "옮긴 때", "옮긴 사람", "보관"], items.map((f) => {
    const pick = checkInput("이 파편 선택");
    pick.addEventListener("change", () => { if (pick.checked) picks.add(f.id); else picks.delete(f.id); draw(); });
    const text = put(el("div", "max-w-xl"), el("div", "text-slate-500", `${f.topic ?? "-"} · ${f.type}${f.is_anchor ? " · 앵커" : ""}`), el("div", "line-clamp-2", f.content ?? ""));
    return {
      id: f.id, onClick: () => navigate("memory", { frag: f.id, status: view.kind }),
      cells: [pick, text, keyName(f.key_id), workspaceName(f.workspace), fmtDate(f.trash?.trashed_at), f.trash?.trashed_by ?? "-", purgeText(f.trash)]
    };
  }), `${place}이 비어 있습니다`));
  if (total > TRASH_PAGE_SIZE) {
    const pages = Math.ceil(total / TRASH_PAGE_SIZE);
    const go    = (page) => navigate("jobs", { tab: "trash", key: view.key, kind: view.kind, page: String(page) });
    const prev  = button("이전", () => go(view.page - 1), "btn text-xs");
    const next  = button("다음", () => go(view.page + 1), "btn text-xs");
    prev.disabled = view.page <= 1;
    next.disabled = view.page >= pages;
    put(list, put(el("div", "flex items-center justify-center gap-3 mt-4"), prev, el("span", "text-xs text-slate-400", `${view.page} / ${pages} 쪽, 모두 ${fmt(total)}개`), next));
  }
  draw();
}

/**
 * 주기 하나가 한 일의 수. 단계와 동작을 묶은 이름("gc:closed")을 동작별로 더한다.
 *
 * @param {Record<string, number>} byStage
 */
export function cycleCounts(byStage) {
  const out = { closed: 0, created: 0, anchored: 0 };
  for (const [name, n] of Object.entries(byStage ?? {})) {
    const action = name.slice(name.lastIndexOf(":") + 1);
    if (Object.hasOwn(out, action)) out[action] += n;
  }
  return out;
}

async function openCycleRollback(cycle, reload) {
  const path = `/consolidation/cycles/${encodeURIComponent(cycle.cycle_id)}/rollback`;
  const dry  = await api(`${path}?dryRun=true`, { method: "POST", body: {} });
  if (!dry.ok) { showToast(failure("되돌릴 내용을 확인하지 못했습니다", dry), "error"); return; }
  const r    = dry.data;
  const body = el("div", "space-y-3 text-sm");
  const rows = [
    ["다시 여는 파편", r.reopened], ["지우는 파편 (이 주기가 새로 만든 것)", r.deleted], ["앵커에서 내리는 파편", r.unanchored],
    ["건너뛰는 파편 (그 뒤에 바뀜)", r.skipped], ["이미 없는 파편", r.missing]
  ];
  for (const [label, n] of rows) put(body, put(el("div", "flex justify-between border-b border-white/5 py-1 text-xs"), el("span", "text-slate-400", label), el("span", "", `${fmt(n)}개`)));
  put(body, el("p", "text-xs text-amber-300", "합치면서 다른 파편으로 옮긴 링크와 더한 접근 횟수는 원래대로 돌아가지 않습니다."));
  showModal(`${fmtDate(cycle.started_at)} 정리 되돌리기`, body, [{
    label: "되돌리기", cls: "btn-primary",
    handler: async (e) => {
      e.currentTarget.disabled = true;
      const res = await api(path, { method: "POST", body: {} });
      closeModal();
      showToast(res.ok ? `파편 ${fmt(res.data.reopened)}개를 다시 열었습니다` : failure("되돌리지 못했습니다", res), res.ok ? "success" : "error");
      reload();
    }
  }], { cancelLabel: "닫기" });
}

async function renderCycles(slot, ctx, reload) {
  slot.appendChild(loadingHtml());
  const res = await api("/consolidation/cycles?limit=50", { signal: ctx.signal });
  if (!ctx.isCurrent()) return;
  slot.textContent = "";
  if (!res.ok) { slot.appendChild(errorBox(failure("자동 정리 기록을 불러오지 못했습니다", res))); return; }
  slot.appendChild(el("p", "text-xs text-slate-400 mb-3", "서버가 주기마다 중복을 합치고 오래된 파편을 닫은 기록입니다. 잘못 닫힌 파편이 있으면 그 주기를 되돌리세요."));
  slot.appendChild(table(["시각", "닫은 파편", "만든 파편", "앵커로 바꾼 파편", "전체 변경", "상태", ""], res.data.cycles.map((c) => {
    const n = cycleCounts(c.by_stage);
    return {
      id: c.cycle_id,
      cells: [fmtDate(c.started_at), fmt(n.closed), fmt(n.created), fmt(n.anchored), fmt(c.changes), c.rolled_back ? badge("되돌림") : badge("적용됨", "info"),
        !c.rolled_back && can("mem.bulk") ? button("되돌리기", () => openCycleRollback(c, reload), "btn text-[11px]") : ""]
    };
  }), "자동 정리가 바꾼 파편이 없습니다"));
}

export async function renderJobs(container) {
  const ctx = beginRender();
  syncRoute();
  container.textContent = "";
  container.appendChild(pageHeader("작업과 휴지통", "여러 파편을 한꺼번에 바꾼 작업을 확인하고 되돌립니다. 지운 파편은 휴지통에서 복원합니다."));
  const tabs = el("div", "flex gap-2 mb-4");
  for (const [id, label] of TABS) {
    tabs.appendChild(button(label, () => navigate("jobs", { tab: id, key: view.key }), `btn text-xs${view.tab === id ? " btn-primary" : ""}`));
  }
  const slot = el("div", "");
  put(container, tabs, slot);
  await loadKeys(ctx.signal);
  if (!ctx.isCurrent()) return;
  const reload = () => { if (ctx.isCurrent()) renderJobs(container); };
  if (view.tab === "trash")       await renderTrash(slot, ctx, reload);
  else if (view.tab === "cycles") await renderCycles(slot, ctx, reload);
  else if (view.job)              await renderJobDetail(slot, ctx);
  else                            await renderJobList(slot, ctx);
}
