/**
 * Memento MCP Admin Console — 검토 대기 화면
 *
 * 작성자: 최진호
 * 작성일: 2026-10-28
 *
 * 검토 관문에 걸린 파편을 오래된 순으로 보여 주고 승인 또는 거절한다. 결정하지 않은 파편은 만든 지
 * 30일이 지나면 자동으로 거절된다. 결정 요청에는 파편마다 멱등 키를 하나 붙여, 같은 단추를 다시 눌러도
 * 결정이 두 번 기록되지 않는다.
 */

import { state, beginRender, syncRoute } from "./state.js";
import { api }                           from "./api.js";
import { showToast }                     from "./ui.js";
import { fmtDate, truncate, loadingHtml } from "./format.js";
import { el, put, button, badge, checkbox, scopeSelect, setParams, workspaceName, can, INPUT_CLASS } from "./fragment-ui.js";

/** 한 번에 불러오는 검토 대기 수 */
export const REVIEW_PAGE_SIZE = 50;

/** 검토 사유 코드 → 화면 문구 */
const REASON_LABELS = {
  instruction_override: "지시 덮어쓰기 문구",
  low_trust_directive:  "낮은 신뢰 출처의 지시성 파편",
  anchor_unauthorized:  "권한 없는 앵커 요청",
  anchor_requested:     "앵커 지정 요청",
  mode_all:             "키 설정: 전부 검토"
};

/** 파편 id → 결정 멱등 키 */
const idempotencyKeys = new Map();

/**
 * 파편 하나의 결정 멱등 키. 같은 파편에는 같은 값을 돌려준다.
 *
 * @param {string} fragmentId
 * @returns {string}
 */
export function reviewIdempotencyKey(fragmentId) {
  if (!idempotencyKeys.has(fragmentId)) {
    const rand = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    idempotencyKeys.set(fragmentId, `review-${rand}`);
  }
  return idempotencyKeys.get(fragmentId);
}

/**
 * 검토 사유 문구.
 *
 * @param {string[]} reasons
 * @returns {string}
 */
export function reviewReasonLabel(reasons) {
  if (!Array.isArray(reasons) || reasons.length === 0) return "-";
  return reasons.map(r => REASON_LABELS[r] ?? r).join(", ");
}

/** 검토 화면 안내 문구 */
const REVIEW_INTRO = "검토 관문에 걸린 파편입니다. 만든 지 30일이 지나면 자동으로 거절됩니다.";

/**
 * 자동 거절까지 남은 일수 문구.
 *
 * @param {string} autoRejectAt
 * @param {number} [now]
 * @returns {string}
 */
export function autoRejectLabel(autoRejectAt, now = Date.now()) {
  if (!autoRejectAt) return "-";
  const days = Math.ceil((new Date(autoRejectAt).getTime() - now) / 86400000);
  return days <= 0 ? "오늘 자동 거절" : `${days}일 뒤 자동 거절`;
}

/** 검토 대상의 키, workspace 조건과 주소 질의를 서로 옮긴다. */
export const reviewRoute = {
  fromQuery(query) {
    state.reviewKeyId     = query.get("key_id") ?? "";
    state.reviewWorkspace = { workspace_mode: query.get("workspace_mode") ?? "", workspace: query.get("workspace") ?? "" };
  },
  toQuery() { return { key_id: state.reviewKeyId, ...state.reviewWorkspace }; }
};

/** 한 번에 결정할 수 있는 수. 서버의 POST /review/batch 상한과 같다 */
export const REVIEW_BATCH_MAX = 100;

/** 일괄 결정에서 빠진 파편의 이유 */
const SKIP_LABELS = { anchor_unauthorized: "권한 없는 앵커 요청", not_found: "없는 파편", already_decided: "이미 결정함" };

/**
 * 일괄 결정 결과 문구.
 *
 * @param {"approve"|"reject"} decision
 * @param {{ decided: number|string[], skipped: Array<{ reason: string }> }} data
 * @returns {string}
 */
export function batchMessage(decision, data) {
  const n       = Array.isArray(data.decided) ? data.decided.length : data.decided;
  const reasons = {};
  for (const s of data.skipped ?? []) reasons[s.reason] = (reasons[s.reason] ?? 0) + 1;
  const left = Object.entries(reasons).map(([r, c]) => `${SKIP_LABELS[r] ?? r} ${c}건`).join(", ");
  return `${n}건을 ${decision === "approve" ? "승인" : "거절"}했습니다${left ? `. 처리하지 않음: ${left}` : ""}`;
}

/**
 * 결정 요청 본문.
 *
 * @param {string} fragmentId
 * @param {{ note?: string, applyAnchor?: boolean }} options
 * @returns {Object}
 */
export function reviewDecisionBody(fragmentId, { note = "", applyAnchor = false } = {}) {
  const body = { idempotencyKey: reviewIdempotencyKey(fragmentId), applyAnchor: applyAnchor === true };
  const trimmed = String(note ?? "").trim();
  if (trimmed) body.note = trimmed.slice(0, 500);
  return body;
}

/**
 * 검토 대기 행 하나.
 *
 * @param {Object} item
 * @param {(row: HTMLElement, item: Object, decision: "approve"|"reject", options: Object) => void} onDecide
 * @param {{ checked: boolean, onToggle: (on: boolean) => void }} [pick] 주면 일괄 결정용 체크 상자를 붙인다
 * @returns {HTMLElement}
 */
export function renderReviewItem(item, onDecide, pick = null) {
  const row = el("div", "glass-panel p-4 space-y-2");
  row.dataset.reviewId = item.id;

  const head = el("div", "flex flex-wrap justify-between gap-2 text-[10px] font-mono text-slate-400");
  const what = el("span", "flex flex-wrap items-center gap-2");
  /** 권한 없는 앵커 요청은 앵커를 적용할지 하나씩 정해야 하므로 일괄 결정에서 뺀다 */
  if (pick && !(item.review_reasons ?? []).includes("anchor_unauthorized")) {
    const box = checkbox("", pick.checked, pick.onToggle);
    box.input.dataset.reviewPick = item.id;
    box.input.setAttribute("aria-label", "이 파편 선택");
    what.appendChild(box.wrap);
  }
  what.appendChild(el("span", "", `${item.type ?? "-"} · ${item.topic ?? "-"} · ${item.key_name ?? item.key_id ?? "마스터"}`));
  what.appendChild(badge(workspaceName(item.workspace), item.workspace ? "info" : "warn"));
  head.appendChild(what);
  /** 자동 정리가 꺼진 범위의 대기 파편은 자동 거절하지 않는다(서버가 retention_manual로 알린다) */
  head.appendChild(el("span", "", `${fmtDate(item.created_at)} · ${item.retention_manual === true ? "자동 만료 꺼짐" : autoRejectLabel(item.auto_reject_at)}`));
  row.appendChild(head);

  row.appendChild(el("div", "text-[11px] text-slate-300 whitespace-pre-wrap", truncate(item.content_preview ?? "", 500)));
  row.appendChild(el("div", "text-[10px] text-slate-500",
    `사유: ${reviewReasonLabel(item.review_reasons)} · 출처 ${item.origin ?? "-"} · 신뢰 등급 ${item.trust_tier ?? "-"}`));

  const actions = el("div", "flex flex-wrap items-center gap-2");
  const note = el("input", INPUT_CLASS + " flex-1");
  note.type        = "text";
  note.maxLength   = 500;
  note.placeholder = "결정 메모(선택)";
  actions.appendChild(note);

  let anchorCb = null;
  if ((item.review_reasons ?? []).includes("anchor_unauthorized")) {
    const label = el("label", "flex items-center gap-1 text-[10px] text-slate-400");
    anchorCb = el("input", "accent-primary");
    anchorCb.type = "checkbox";
    label.appendChild(anchorCb);
    label.appendChild(document.createTextNode("승인하면서 앵커 적용"));
    actions.appendChild(label);
  }

  const approve = el("button", "btn btn-primary", "승인");
  approve.dataset.reviewAction = "approve";
  approve.addEventListener("click", () => onDecide(row, item, "approve", { note: note.value, applyAnchor: anchorCb?.checked === true }));
  const reject = el("button", "btn", "거절");
  reject.dataset.reviewAction = "reject";
  reject.addEventListener("click", () => onDecide(row, item, "reject", { note: note.value }));
  actions.appendChild(approve);
  actions.appendChild(reject);
  row.appendChild(actions);
  return row;
}

/**
 * 결정 결과 문구.
 *
 * @param {"approve"|"reject"} decision
 * @param {Object} data - 결정 응답
 * @returns {string}
 */
export function decisionMessage(decision, data) {
  const base = decision === "approve" ? "승인했습니다" : "거절했습니다";
  if (data?.replayed) return `${base} (이미 처리된 요청)`;
  if (decision === "approve" && data?.anchorApplied) return `${base} · 앵커 적용`;
  return base;
}

/**
 * 검토 대기 화면.
 *
 * @param {HTMLElement} container
 */
export async function renderReview(container) {
  const ctx = beginRender();
  syncRoute();
  container.textContent = "";

  const header = el("div", "flex justify-between items-end mb-6");
  const left   = el("div", "");
  left.appendChild(el("h2", "text-2xl font-headline font-bold text-on-surface tracking-tight", "검토 대기"));
  const intro = el("p", "text-sm text-slate-400 mt-1", REVIEW_INTRO);
  left.appendChild(intro);
  header.appendChild(left);

  header.appendChild(scopeSelect({
    keyId: state.reviewKeyId, workspace: state.reviewWorkspace, signal: ctx.signal,
    onChange: (keyId, workspace) => {
      state.reviewKeyId     = keyId;
      state.reviewWorkspace = workspace;
      renderReview(container);
    }
  }));
  container.appendChild(header);

  const countLine = el("div", "text-xs text-slate-500 mb-3", "");
  container.appendChild(countLine);
  const picks = new Set();
  const bar   = el("div", "flex flex-wrap items-center gap-2 mb-3");
  container.appendChild(bar);
  const list = el("div", "space-y-3");
  list.appendChild(loadingHtml());
  container.appendChild(list);
  const moreSlot = el("div", "mt-4");
  container.appendChild(moreSlot);

  let shown = 0;

  /** 일괄 결정 줄. 화면에 보이는 파편에서 고른다. */
  function drawBar() {
    bar.textContent = "";
    if (!can("review.decide") || shown === 0) return;
    const boxes = [...list.querySelectorAll("[data-review-pick]")].slice(0, REVIEW_BATCH_MAX);
    if (boxes.length === 0) return;
    const all = boxes.every((b) => b.checked);
    put(bar, button(all ? "선택 풀기" : `보이는 ${boxes.length}건 선택`, () => {
      boxes.forEach((b) => {
        b.checked = !all;
        if (all) picks.delete(b.dataset.reviewPick);
        else picks.add(b.dataset.reviewPick);
      });
      drawBar();
    }, "btn text-xs"));
    if (picks.size === 0) return;
    if (picks.size > REVIEW_BATCH_MAX) {
      put(bar, el("span", "text-xs text-amber-300", `한 번에 ${REVIEW_BATCH_MAX}건까지 처리할 수 있습니다 (지금 ${picks.size}건)`));
      return;
    }
    put(bar, button(`고른 ${picks.size}건 승인`, () => decideBatch("approve"), "btn btn-primary text-xs"), button(`고른 ${picks.size}건 거절`, () => decideBatch("reject"), "btn text-xs"));
  }

  async function decideBatch(decision) {
    bar.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    const res = await api("/review/batch", { method: "POST", body: { decision, ids: [...picks] } });
    if (!res.ok) {
      showToast(`결정 실패 (${res.status}${res.data?.error ? ": " + res.data.error : ""})`, "error");
      drawBar();
      return;
    }
    showToast(batchMessage(decision, res.data), "success");
    if (ctx.isCurrent()) renderReview(container);
  }

  async function decide(row, item, decision, options) {
    row.querySelectorAll("button").forEach(b => { b.disabled = true; });
    const res = await api(`/review/${encodeURIComponent(item.id)}/${decision}`, {
      method: "POST",
      body  : reviewDecisionBody(item.id, options)
    });
    if (res.ok) {
      showToast(decisionMessage(decision, res.data), "success");
      idempotencyKeys.delete(item.id);
      row.remove();
      picks.delete(item.id);
      shown -= 1;
      countLine.textContent = `표시 중 ${shown}건`;
      drawBar();
      return;
    }
    row.querySelectorAll("button").forEach(b => { b.disabled = false; });
    if (res.status === 409 && res.data?.state) {
      showToast(`이미 ${res.data.state} 상태입니다`, "warning");
      row.remove();
      return;
    }
    showToast(`결정 실패 (${res.status}${res.data?.error ? ": " + res.data.error : ""})`, "error");
  }

  async function loadPage(cursor) {
    const params = new URLSearchParams({ limit: String(REVIEW_PAGE_SIZE) });
    setParams(params, { key_id: state.reviewKeyId, ...state.reviewWorkspace });
    if (cursor) params.set("cursor", cursor);
    const res = await api(`/review?${params}`, { signal: ctx.signal });
    if (!ctx.isCurrent()) return;
    if (!cursor) list.textContent = "";
    moreSlot.textContent = "";
    if (!res.ok) {
      list.appendChild(el("div", "glass-panel p-4 text-xs text-error",
        `검토 대기 조회 실패 (${res.status}${res.data?.field ? ", " + res.data.field : ""})`));
      return;
    }
    const items = res.data?.items ?? [];
    if (res.data?.retentionManualScopes === true) intro.textContent = `${REVIEW_INTRO} 자동 정리가 꺼진 범위는 제외합니다.`;
    for (const item of items) {
      list.appendChild(renderReviewItem(item, decide, {
        checked: false, onToggle: (on) => { if (on) picks.add(item.id); else picks.delete(item.id); drawBar(); }
      }));
    }
    shown += items.length;
    drawBar();
    countLine.textContent = shown === 0 ? "검토 대기 파편이 없습니다." : `표시 중 ${shown}건`;
    if (res.data?.nextCursor && items.length === REVIEW_PAGE_SIZE) {
      const more = el("button", "btn", "더 보기");
      more.addEventListener("click", () => {
        more.disabled = true;
        loadPage(res.data.nextCursor);
      });
      moreSlot.appendChild(more);
    }
  }

  await loadPage(null);
}
