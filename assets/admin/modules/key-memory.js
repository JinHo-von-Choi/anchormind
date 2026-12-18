/**
 * Memento MCP Admin Console: API 키 상세의 기억 카드와 기억 비우기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 키에 저장된 파편 수를 보여 주고, 다른 키로 옮기거나 비운다. 기억이 남은 키를 지우려다 거절되면 같은 두 방법을
 * 안내한다.
 */

import { api }                              from "./api.js";
import { navigate }                         from "./state.js";
import { showModal, closeModal }            from "./ui.js";
import { fmt, loadingHtml }                 from "./format.js";
import { el, put, button, checkbox, field, select, failure, loadWorkspaces, INPUT_CLASS } from "./fragment-ui.js";
import { openTransfer, openTrash, openPurge, scopeFilter, canRun } from "./bulk-actions.js";

function line(label, value) {
  return put(el("div", "flex justify-between gap-3 text-xs border-b border-white/5 py-1"), el("span", "text-slate-400", label), el("span", "text-on-surface text-right", value));
}

/** 키에 남은 기억의 수를 줄 목록으로 만든다. */
export function usageLines(u) {
  const rows = [
    ["유효 파편", `${fmt(u.live)}개${u.anchors ? ` (앵커 ${fmt(u.anchors)}개)` : ""}${u.pending ? ` (검토 대기 ${fmt(u.pending)}개)` : ""}`],
    ["닫힌 파편", `${fmt(u.closed)}개`]
  ];
  if (u.trash > 0)            rows.push(["휴지통", `${fmt(u.trash)}개`]);
  if (u.held > 0)             rows.push(["보류함", `${fmt(u.held)}개`]);
  if (u.reconsolidations > 0) rows.push(["링크 재통합 이력", `${fmt(u.reconsolidations)}건`]);
  if (u.activeJobs > 0)       rows.push(["끝나지 않은 작업", `${fmt(u.activeJobs)}개`]);
  return rows;
}

/** 최근에 이 키의 기억을 읽은 다른 키 */
function readersText(u) {
  if (!u.readers?.length) return `최근 ${u.readersDays}일 동안 이 키의 기억을 읽은 다른 키가 없습니다.`;
  return `최근 ${u.readersDays}일 동안 이 키의 기억을 읽은 다른 키: ${u.readers.map((r) => r.reader_name ?? "마스터").join(", ")}`;
}

/**
 * 키 상세의 "기억" 카드.
 *
 * @param {object} key
 * @param {() => void} onChanged
 */
export function renderKeyMemoryCard(key, onChanged) {
  const card = el("div", "space-y-2");
  card.id    = "key-memory-card";
  put(card, el("div", "text-[11px] font-bold text-slate-400 mb-2", "저장된 기억"));
  const body = el("div", "");
  const acts = el("div", "flex flex-wrap gap-2 pt-2");
  put(card, body, acts);
  put(acts, button("파편 보기", () => navigate("memory", { key_id: key.id }), "btn text-xs"), button("Workspace 정리", () => navigate("workspaces", { key: key.id }), "btn text-xs"));
  if (canRun("transfer")) acts.appendChild(button("기억 옮기기", () => openTransfer({ fromKey: key.id, onDone: onChanged }), "btn text-xs"));
  if (canRun("trash"))    acts.appendChild(button("기억 비우기", () => openKeyPurge(key, onChanged), "btn text-xs"));
  (async () => {
    body.appendChild(loadingHtml());
    const res = await api(`/keys/${encodeURIComponent(key.id)}/memory-usage`);
    body.textContent = "";
    if (!res.ok) { body.appendChild(el("div", "text-xs text-error", failure("파편 수를 불러오지 못했습니다", res))); return; }
    put(body, ...usageLines(res.data).map(([k, v]) => line(k, v)));
  })();
  return card;
}

const EXPORT_NOTE = "내보내기에는 파편과 링크, 변경 이력이 들어갑니다. 검토 결정, 검색 기록, 사례 진행 기록은 들어가지 않으므로 완전한 백업이 아닙니다.";

/**
 * 기억 비우기: 범위와 방법을 고르고 미리보기로 넘어간다.
 *
 * @param {{ id: string, name: string, status: string }} key
 * @param {() => void} onChanged
 */
export async function openKeyPurge(key, onChanged) {
  const [usage, workspaces] = await Promise.all([api(`/keys/${encodeURIComponent(key.id)}/memory-usage`), loadWorkspaces(key.id)]);
  const body  = el("div", "space-y-4");
  const scope = select([["", "이 키의 기억 전체"], ["global", "전역 파편만"], ...workspaces.filter((w) => w.name).map((w) => [`w:${w.name}`, `${w.name} (${fmt(w.live)})`])], "", "비울 범위", INPUT_CLASS + " w-full");
  const how   = select([["trash", "휴지통으로 보내기 (보관 기간 안에 되돌릴 수 있습니다)"], ...(canRun("purge") ? [["purge", "바로 영구 삭제 (되돌릴 수 없습니다)"]] : [])], "trash", "방법", INPUT_CLASS + " w-full");
  const off   = checkbox("키를 먼저 비활성화 (비우는 동안 새 파편이 저장되지 않습니다)", key.status === "active");
  off.input.disabled = key.status !== "active";
  if (usage.ok) put(body, put(el("div", ""), ...usageLines(usage.data).map(([k, v]) => line(k, v))), el("p", "text-xs text-slate-400", readersText(usage.data)));
  const save = button("먼저 내보내기", () => { closeModal(); navigate("memory", { key_id: key.id }); }, "btn text-xs");
  put(body, field("비울 범위", scope), field("방법", how), off.wrap, put(el("div", "space-y-2"), el("p", "text-[11px] text-slate-500", EXPORT_NOTE), save));

  const disableKey = async () => {
    if (!off.input.checked || key.status !== "active") return null;
    const res = await api(`/keys/${encodeURIComponent(key.id)}`, { method: "PUT", body: { status: "inactive" } });
    if (!res.ok) return failure("키를 비활성화하지 못해 실행하지 않았습니다", res);
    key.status = "inactive";
    return null;
  };
  showModal(`${key.name}의 기억 비우기`, body, [{
    label: "미리보기", cls: "btn-primary",
    handler: () => {
      const all       = scope.value === "";
      const selection = { filter: { ...scopeFilter(key.id, scope.value), ...(how.value === "purge" ? { status: "all" } : {}) } };
      const params    = { includeAnchors: true, includePending: true, includeProtected: true };
      const title     = `${key.name}의 기억 비우기`;
      if (how.value === "purge") openPurge({ selection, params: { ...params, ...(all ? { historyOfKey: key.id } : {}) }, title, beforeRun: disableKey, onDone: onChanged });
      else openTrash({ selection, params, title, confirmName: key.name, beforeRun: disableKey, onDone: onChanged });
    }
  }], { wide: true, cancelLabel: "닫기" });
}

/**
 * 기억이 남아 키를 지우지 못했을 때 남은 수와 할 수 있는 일을 보여 준다.
 *
 * @param {object} key
 * @param {{ fragments?: number, trashed?: number, reconsolidations?: number, jobs?: number }} data 409 응답
 * @param {() => void} onChanged
 */
export function showKeyInUse(key, data, onChanged) {
  const body = el("div", "space-y-3");
  put(body, el("p", "text-sm text-on-surface", `"${key.name}" 키에 기억이 남아 있어 지우지 않았습니다.`));
  for (const [label, n, unit] of [["남은 파편", data?.fragments, "개"], ["그중 휴지통과 보류함", data?.trashed, "개"], ["링크 재통합 이력", data?.reconsolidations, "건"], ["끝나지 않은 작업", data?.jobs, "개"]]) {
    if (Number.isFinite(n) && n > 0) body.appendChild(line(label, `${fmt(n)}${unit}`));
  }
  put(body, el("p", "text-xs text-slate-400", "다른 키로 옮기거나 기억을 비운 뒤 다시 지우세요. 휴지통으로 보낸 파편도 남은 파편으로 셉니다. 바로 지우려면 영구 삭제를 고르세요. 키를 쓰지 못하게만 하려면 비활성화로 충분합니다."));
  showModal("키를 지울 수 없습니다", body, [
    ...(canRun("transfer") ? [{ label: "다른 키로 옮기기", handler: () => openTransfer({ fromKey: key.id, onDone: onChanged }) }] : []),
    ...(canRun("trash") ? [{ label: "기억 비우기", handler: () => openKeyPurge(key, onChanged) }] : [])
  ], { wide: true, cancelLabel: "닫기" });
}
