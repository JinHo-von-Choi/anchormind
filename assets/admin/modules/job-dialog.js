/**
 * Memento MCP Admin Console: 여러 파편 작업의 미리보기, 실행, 진행 창
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 이동, 합치기, 휴지통, 복원, 영구 삭제, 키 이전, 링크 끊기가 모두 이 창을 쓴다. 미리보기는 서버가 대상 파편을
 * 확정해 저장한 작업이고, 실행은 그 목록만 처리한다. 창을 닫아도 작업은 서버에서 계속되며 "작업과 휴지통" 화면에서
 * 이어서 볼 수 있다.
 */

import { api }                              from "./api.js";
import { showToast, showModal, closeModal } from "./ui.js";
import { fmt, fmtDate, loadingHtml }        from "./format.js";
import { navigate }                         from "./state.js";
import { el, put, button, checkbox, field, textInput, badge, keyName, workspaceName, failure, loadKeys, INPUT_CLASS } from "./fragment-ui.js";

/** 건수를 직접 적어야 하는 기준. 서버의 CONFIRM_OVER와 같다 */
export const CONFIRM_OVER = 100;

const POLL_MS = 1000;

export const JOB_KIND_LABELS = Object.freeze({
  move: "workspace 이동", merge: "workspace 합치기", trash: "휴지통으로", restore: "복원", purge: "영구 삭제",
  transfer: "키 이전", unlink: "링크 끊기"
});

export const JOB_STATUS_LABELS = Object.freeze({
  previewed: "미리보기", running: "실행 중", paused: "멈춤", completed: "완료", failed: "오류로 멈춤",
  cleanup_pending: "색인 정리 중", rolling_back: "되돌리는 중", rolled_back: "되돌림"
});

/** 처리하지 않은 이유와 충돌 이유 */
const REASONS = Object.freeze({
  anchor: "앵커 파편", pending_review: "검토 대기 파편", protected_scope: "자동 정리를 끈 범위의 파편",
  already_there: "이미 그 자리에 있음", not_in_trash: "휴지통에 없음", already_in_trash: "이미 휴지통이나 보류함에 있음",
  closed_duplicate: "같은 본문의 닫힌 사본이 대상에 있음", duplicate_exists: "같은 본문이 대상에 있음",
  workspace_not_allowed: "대상 키가 쓸 수 없는 workspace", quota_exceeded: "대상 키의 파편 상한 초과",
  anchor_not_allowed: "대상 키에 앵커 권한이나 여유가 없음", changed_since_preview: "미리보기 뒤에 바뀐 파편",
  changed_after_job: "작업 뒤에 다시 바뀐 파편", deleted: "이미 지워진 파편", already_deleted: "이미 지워진 파편"
});

const ACTIONS = Object.freeze({
  move: "옮김", transfer: "옮김", copy: "복사", trash: "휴지통으로", restore: "복원", purge: "영구 삭제",
  unlink: "끊음", close_duplicate: "대상에 같은 본문이 있어 원본을 닫음",
  cut_link: "한쪽만 옮겨 끊긴 링크", cut_lineage: "한쪽만 옮겨 끊긴 파생 관계", move_case: "함께 옮긴 사례 기록"
});

const ERRORS = Object.freeze({
  forbidden: "이 작업을 할 권한이 없습니다", too_many_targets: "한 작업에 담을 수 있는 수를 넘었습니다. 조건을 좁혀 나눠 실행하세요",
  nothing_to_do: "처리할 파편이 없습니다", confirm_count: "입력한 건수가 미리보기와 다릅니다", confirm_name: "입력한 키 이름이 다릅니다",
  key_not_found: "대상 키가 없습니다", job_blocked: "이 작업은 실행할 수 없습니다"
});

export function reasonLabel(code) {
  return REASONS[code] ?? code;
}

export function actionLabel(code) {
  return ACTIONS[code] ?? code ?? "-";
}

/** 작업 API 실패를 문구로 바꾼다. */
export function jobError(res) {
  const code = res.data?.code;
  if (code === "workspace_is_alias") return `고른 이름은 "${res.data.workspace}"의 별칭입니다. 별칭 말고 원래 이름을 고르세요`;
  return ERRORS[code] ?? failure("요청을 처리하지 못했습니다", res);
}

/** 끝나서 더 바뀌지 않는 상태인지 */
export function isSettled(status) {
  return ["completed", "rolled_back", "failed", "paused", "previewed"].includes(status);
}

function row(label, value, tone = "") {
  const line = el("div", "flex justify-between gap-4 text-xs border-b border-white/5 py-1");
  return put(line, el("span", "text-slate-400", label), el("span", `text-right break-all ${tone || "text-on-surface"}`, value));
}

function rowsOf(counts, labelOf, tone) {
  return Object.entries(counts ?? {}).map(([code, n]) => row(labelOf(code), `${fmt(n)}개`, tone));
}

function group(title, rows) {
  return rows.length ? put(el("div", ""), el("div", "text-[11px] text-slate-500 mb-1", title), ...rows) : null;
}

function policyText(p) {
  if (!p) return "없음";
  const life = p.no_expiry ? "만료 없음" : p.max_age_days ? `${p.max_age_days}일 보존` : "보존 기간 없음";
  return `${life}, 자동 정리 ${p.auto_lifecycle === false ? "끔" : "켬"}`;
}

/** 미리보기의 부가 영향을 줄 목록으로 만든다. */
export function effectLines(job) {
  const e   = job.summary?.effects ?? {};
  const out = [];
  if (e.anchors > 0 && ["move", "merge"].includes(job.kind)) out.push(`앵커 ${fmt(e.anchors)}개가 옮겨집니다. 원래 workspace의 context에는 더 나오지 않습니다.`);
  else if (e.anchors > 0) out.push(`앵커 ${fmt(e.anchors)}개가 들어 있습니다.`);
  if (e.derived > 0)      out.push(`이 파편들을 근거로 만든 파편 ${fmt(e.derived)}개의 근거가 사라집니다.`);
  if (e.linksCut > 0)     out.push(`옮기지 않는 파편과 이어진 링크 ${fmt(e.linksCut)}개를 끊습니다.`);
  if (e.linksNotCopied > 0) out.push(`복사하지 않는 파편과 이어진 링크 ${fmt(e.linksNotCopied)}개는 사본에 만들지 않습니다.`);
  if (e.casesSplit > 0)   out.push(`사례 ${fmt(e.casesSplit)}개가 두 키로 나뉩니다. 나뉜 사례의 진행 기록은 원래 키에 남습니다.`);
  if (e.reconsolidations > 0) out.push(`이 키의 링크 재통합 이력 ${fmt(e.reconsolidations)}건도 함께 지웁니다.`);
  if (e.readers?.gained?.length) out.push(`그룹 공유로 새로 읽게 되는 키: ${e.readers.gained.map((r) => r.name).join(", ")}`);
  if (e.readers?.lost?.length)   out.push(`더 읽지 못하게 되는 키: ${e.readers.lost.map((r) => r.name).join(", ")}`);
  if (e.retentionPolicy) {
    const p = e.retentionPolicy;
    out.push(`보존 정책: ${job.params.from}(${policyText(p.from)})와 ${job.params.to}(${policyText(p.to)})를 합쳐 ${policyText(p.result)}로 정합니다.`);
  }
  if (job.kind === "transfer") out.push("검색 기록, 피드백, 검토 결정은 원래 키의 기록으로 남습니다.");
  return out;
}

function blockerText(b) {
  if (b.code === "quota_exceeded") return `대상 키나 그룹의 파편 상한을 ${fmt(b.count)}개 넘습니다. 상한을 올리거나 범위를 줄이세요.`;
  if (b.code === "workspace_not_allowed") {
    return `대상 키가 쓸 수 없는 workspace의 파편이 ${fmt(b.count)}개 있습니다: ${(b.workspaces ?? []).map(workspaceName).join(", ")}. 옮길 workspace를 지정하세요.`;
  }
  return reasonLabel(b.code);
}

/**
 * 미리보기 요약.
 *
 * @param {object} job
 * @returns {HTMLElement}
 */
export function renderJobSummary(job) {
  const s    = job.summary ?? {};
  const unit = s.links ? "링크" : "파편";
  const wrap = el("div", "space-y-4");
  const top  = el("div", "flex items-baseline gap-3");
  put(top, el("span", "text-2xl font-bold text-on-surface", fmt(s.planned ?? 0)), el("span", "text-xs text-slate-400", `개 처리 (고른 ${unit} ${fmt(s.total ?? 0)}개)`));
  wrap.appendChild(top);
  const actions = Object.entries(s.actions ?? {});
  put(wrap,
    actions.length > 1 || s.actions?.close_duplicate ? group("처리 방법", rowsOf(s.actions, actionLabel)) : null,
    group("제외", rowsOf(s.excluded, reasonLabel)),
    group("충돌해서 처리하지 않음", rowsOf(s.conflicts, reasonLabel, "text-amber-300")));

  const spread = el("div", "grid grid-cols-1 md:grid-cols-3 gap-4");
  const list   = (title, rows, nameOf) => group(title, (rows ?? []).slice(0, 8).map((r) => row(nameOf(r.name), fmt(r.count))));
  put(spread, list("키", s.byKey, keyName), list("지금 workspace", s.byWorkspace, s.links ? String : workspaceName), list(s.links ? "관계" : "유형", s.byType, String));
  wrap.appendChild(spread);

  const effects = effectLines(job);
  if (effects.length) {
    const list2 = el("ul", "list-disc pl-5 space-y-1 text-xs text-slate-300");
    effects.forEach((text) => list2.appendChild(el("li", "", text)));
    put(wrap, put(el("div", ""), el("div", "text-[11px] text-slate-500 mb-1", "함께 달라지는 것"), list2));
  }
  for (const b of s.blockers ?? []) wrap.appendChild(el("div", "text-xs text-error border-l-2 border-error pl-3 py-1", blockerText(b)));
  return wrap;
}

/** 표본 파편을 목록 API로 받아 보여 준다. */
async function fillSample(slot, job) {
  const ids = job.summary?.sample ?? [];
  if (ids.length === 0) return;
  const res = await api(`/memory/fragments?${new URLSearchParams({ ids: ids.join(","), status: "all", detail: "true", include_total: "false" })}`);
  if (!res.ok || !slot.isConnected) return;
  slot.appendChild(el("div", "text-[11px] text-slate-500 mb-1", "처리할 파편 일부"));
  for (const f of res.data.items ?? []) {
    const line = el("div", "text-xs border-l border-white/10 pl-2 mb-2");
    put(line, el("div", "text-slate-500", `${f.topic ?? "-"} · ${f.type} · ${workspaceName(f.workspace)} · ${fmtDate(f.created_at)}`),
      el("div", "text-slate-300 line-clamp-2", f.content ?? ""));
    slot.appendChild(line);
  }
}

/** 작업 종류마다 미리보기에서 바꿀 수 있는 선택 */
function optionToggles(job, change) {
  const p       = job.params ?? {};
  const toggles = [];
  if (["move", "trash", "purge", "transfer"].includes(job.kind)) {
    toggles.push(["includeAnchors", "앵커 파편도 포함"], ["includePending", "검토 대기 파편도 포함"], ["includeProtected", "자동 정리를 끈 범위의 파편도 포함"]);
  }
  if (job.kind === "transfer") toggles.push(["demoteAnchors", "앵커를 일반 파편으로 바꿔 옮기기"]);
  if (toggles.length === 0) return null;
  const wrap = el("div", "flex flex-col gap-2");
  for (const [name, text] of toggles) put(wrap, checkbox(text, p[name] === true, (on) => change({ [name]: on })).wrap);
  return wrap;
}

/**
 * 작업 미리보기 창을 연다.
 *
 * @param {object} opts
 * @param {string} opts.kind
 * @param {object} [opts.params]
 * @param {object} [opts.selection]
 * @param {string} [opts.title]
 * @param {() => unknown} [opts.onDone] 작업이 끝났거나 되돌렸을 때 부른다(화면 새로고침)
 * @param {() => Promise<string|null>} [opts.beforeRun] 실행 직전에 할 일. 문구를 돌려주면 실행하지 않고 보여 준다
 * @param {Node} [opts.extra] 미리보기 아래에 붙일 설명이나 선택
 * @param {string} [opts.confirmName] 주면 이 이름을 적어야 실행한다. 서버가 이름을 요구하는 작업은 주지 않아도 묻는다
 */
export async function openJobPreview({ kind, params = {}, selection, title = JOB_KIND_LABELS[kind], onDone, beforeRun, extra, confirmName = null }) {
  const body = el("div", "space-y-4");
  let current = { ...params };
  let seq     = 0;

  const draw = async () => {
    const mine = ++seq;
    body.textContent = "";
    body.appendChild(loadingHtml());
    showModal(title, body, [], { wide: true, cancelLabel: "닫기" });
    await loadKeysOnce();
    const res = await api("/memory/jobs/preview", { method: "POST", body: { kind, params: current, ...(selection ? { selection } : {}) } });
    if (mine !== seq || !body.isConnected) return;
    body.textContent = "";
    if (!res.ok) {
      body.appendChild(el("div", "text-sm text-error", jobError(res)));
      return;
    }
    renderPreview(res.data);
  };

  const renderPreview = (job) => {
    const sample  = el("div", "");
    const error   = el("div", "text-xs text-error");
    const count   = textInput(`${job.planned}`, "", INPUT_CLASS + " w-40");
    const name    = textInput("키 이름", "", INPUT_CLASS + " w-64");
    const byCount = job.planned > CONFIRM_OVER || job.kind === "purge";
    const nameKey = job.kind === "transfer" ? job.params.toKey : job.params.historyOfKey;
    const expects = nameKey ? keyName(nameKey) : confirmName;
    const idle    = job.planned === 0 && !(job.params.historyOfKey && job.summary.effects?.reconsolidations > 0);
    const blocked = (job.summary.blockers ?? []).length > 0 || idle;

    const run = button(job.kind === "purge" ? "영구 삭제 실행" : "실행", async () => {
      run.disabled = true;
      error.textContent = "";
      const refused = await beforeRun?.();
      const res     = refused ? null : await api(`/memory/jobs/${job.id}/apply`, { method: "POST", body: { confirmCount: Number(count.value), confirmName: name.value } });
      if (refused || !res.ok) {
        error.textContent = refused || jobError(res);
        update();
        return;
      }
      openJobProgress(res.data, { onDone });
    }, job.kind === "purge" ? "btn btn-danger" : "btn btn-primary");
    const update = () => {
      run.disabled = blocked || (byCount && Number(count.value) !== job.planned) || (expects !== null && name.value !== expects);
    };
    count.addEventListener("input", update);
    name.addEventListener("input", update);

    const confirm = el("div", "flex flex-wrap items-end gap-4");
    if (!blocked && byCount) put(confirm, field(`처리할 건수를 그대로 입력하세요: ${fmt(job.planned)}`, count));
    if (!blocked && expects !== null) put(confirm, field(`키 이름을 그대로 입력하세요: ${expects}`, name));

    put(body, renderJobSummary(job), optionToggles(job, (patch) => { current = { ...current, ...patch }; draw(); }), sample, extra ?? null);
    if (job.kind === "purge") body.appendChild(el("div", "text-xs text-error", "영구 삭제는 되돌릴 수 없습니다."));
    if (idle) body.appendChild(el("div", "text-xs text-amber-300", "처리할 파편이 없습니다."));
    const foot = el("div", "flex justify-end");
    put(body, confirm, error, put(foot, run));
    update();
    fillSample(sample, job);
  };
  await draw();
}

/** 키 이름을 보여 주려면 키 목록이 필요하다. */
let keysLoaded = null;
function loadKeysOnce() {
  keysLoaded ??= loadKeys().finally(() => { setTimeout(() => { keysLoaded = null; }, 30_000); });
  return keysLoaded;
}

function progressText(job) {
  const p = job.progress ?? {};
  if (job.status === "rolling_back") return `${fmt(p.undone ?? 0)}개를 되돌렸고 ${fmt(p.done ?? 0)}개 남았습니다`;
  if (job.status === "rolled_back")  return `${fmt(p.undone ?? 0)}개를 되돌렸습니다${p.undo_conflict ? `. ${fmt(p.undo_conflict)}개는 작업 뒤에 다시 바뀌어 그대로 두었습니다` : ""}`;
  const left = p.planned ?? 0;
  return `${fmt(p.done ?? 0)}개 처리${left ? `, ${fmt(left)}개 남음` : ""}${p.conflict ? `, 충돌 ${fmt(p.conflict)}개` : ""}`;
}

function progressBar(job) {
  const p     = job.progress ?? {};
  const back  = ["rolling_back", "rolled_back"].includes(job.status);
  const total = back ? (p.undone ?? 0) + (p.done ?? 0) + (p.undo_conflict ?? 0) : (p.planned ?? 0) + (p.done ?? 0) + (p.conflict ?? 0);
  const done  = back ? (p.undone ?? 0) + (p.undo_conflict ?? 0) : (p.done ?? 0) + (p.conflict ?? 0);
  const bar   = el("div", "h-2 w-full bg-surface-container-highest rounded-sm overflow-hidden");
  const fill  = el("div", "h-full bg-primary");
  fill.style.width = `${total === 0 ? 100 : Math.round((done / total) * 100)}%`;
  return put(bar, fill);
}

/** 상태에 맞는 작업 단추들 */
export function jobControls(job, act) {
  const out = [];
  if (job.status === "running")                     out.push(button("멈추기", () => act("pause")));
  if (["paused", "failed"].includes(job.status))    out.push(button("이어서 실행", () => act("resume"), "btn btn-primary"));
  if (job.status === "cleanup_pending")             out.push(button("색인 정리 다시 실행", () => act("resume")));
  if (["completed", "paused", "failed"].includes(job.status) && job.kind !== "purge" && job.progress?.done > 0 && job.rolled_back_by === null) {
    out.push(button("이 작업 되돌리기", () => act("rollback")));
  }
  return out;
}

/**
 * 작업의 상세(요약, 진행, 결과 항목). 실행 중이면 1초마다 다시 받는다.
 *
 * @param {HTMLElement} slot
 * @param {object} first
 * @param {{ onDone?: Function, isCurrent?: () => boolean }} [opts]
 */
export function mountJob(slot, first, { onDone, isCurrent = () => true } = {}) {
  let timer = null;
  const alive = () => slot.isConnected && isCurrent();

  const act = async (verb) => {
    const res = await api(`/memory/jobs/${job.id}/${verb}`, { method: "POST", body: {} });
    if (!res.ok) {
      showToast(jobError(res), "error");
      return;
    }
    if (alive()) show(res.data);
  };

  const refresh = async () => {
    const res = await api(`/memory/jobs/${job.id}`);
    if (!alive()) return;
    if (res.ok) show(res.data);
    else timer = setTimeout(refresh, POLL_MS * 3);
  };

  let job = first;
  const show = (next) => {
    const wasBusy = !isSettled(job.status);
    job = next;
    clearTimeout(timer);
    slot.textContent = "";
    const head = el("div", "flex flex-wrap items-center gap-2");
    put(head, badge(JOB_STATUS_LABELS[job.status] ?? job.status, job.status === "failed" ? "error" : "info"), el("span", "text-xs text-slate-300", progressText(job)));
    put(slot, head, progressBar(job));
    if (job.error) slot.appendChild(el("div", "text-xs text-error", job.error));
    const controls = jobControls(job, act);
    if (controls.length) put(slot, put(el("div", "flex flex-wrap gap-2"), ...controls));
    if (job.status === "cleanup_pending") slot.appendChild(el("div", "text-[11px] text-slate-400", "파편은 모두 바뀌었습니다. 검색 색인 정리가 끝나면 완료됩니다."));
    if (isSettled(job.status)) {
      put(slot, jobItems(job));
      if (wasBusy) onDone?.(job);
    } else {
      timer = setTimeout(refresh, POLL_MS);
    }
  };
  show(first);
  if (!isSettled(first.status)) timer = setTimeout(refresh, POLL_MS / 4);
}

/** 처리하지 못한 파편이 있으면 이유와 함께 펼쳐 본다. */
function jobItems(job) {
  const p     = job.progress ?? {};
  const views = [["conflict", "충돌"], ["undo_conflict", "되돌리지 못함"], ["excluded", "제외"], ["done", "처리함"], ["undone", "되돌림"], ["related", "함께 바뀐 것"]].filter(([s]) => p[s] > 0);
  if (views.length === 0) return null;
  const wrap = el("div", "space-y-2");
  const tabs = el("div", "flex flex-wrap gap-2");
  const list = el("div", "space-y-1 max-h-64 overflow-y-auto");
  for (const [state, label] of views) {
    tabs.appendChild(button(`${label} ${fmt(p[state])}`, async () => {
      list.textContent = "";
      const res = await api(`/memory/jobs/${job.id}/items?${new URLSearchParams({ state, limit: "100" })}`);
      if (!res.ok) { list.textContent = jobError(res); return; }
      for (const item of res.data.items) {
        const line = el("div", "text-xs flex justify-between gap-3 border-b border-white/5 py-1");
        const link = job.kind === "unlink" || state === "related" ? el("span", "font-mono text-slate-400", item.target_id)
          : button(item.target_id, () => { closeModal(); navigate("memory", { frag: item.target_id, status: "all" }); }, "font-mono text-primary hover:underline text-left");
        put(line, link, el("span", "text-slate-400 text-right", item.reason ? reasonLabel(item.reason) : actionLabel(item.action)));
        list.appendChild(line);
      }
      if (p[state] > 100) list.appendChild(el("div", "text-[11px] text-slate-500", "앞의 100개만 보여 줍니다."));
    }));
  }
  return put(wrap, tabs, list);
}

/** 진행 창을 연다. */
export function openJobProgress(job, { onDone } = {}) {
  const body = el("div", "space-y-4");
  const slot = el("div", "space-y-3");
  put(body, slot, el("div", "text-[11px] text-slate-500", "창을 닫아도 작업은 계속됩니다. 진행과 되돌리기는 작업과 휴지통 화면에서 볼 수 있습니다."));
  showModal(JOB_KIND_LABELS[job.kind] ?? job.kind, body, [
    { label: "작업 화면 열기", handler: () => { closeModal(); navigate("jobs", { job: job.id }); } }
  ], { wide: true, cancelLabel: "닫기" });
  mountJob(slot, job, { onDone });
}
