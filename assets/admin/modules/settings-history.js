/**
 * Memento MCP Admin Console: 설정을 바꾼 기록
 *
 * 누가 언제 무엇을 왜 바꿨는지 문장으로 보여 주고, 줄마다 이전 값으로 되돌린다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { api }                        from "./api.js";
import { el, put, button, errorBox }  from "./fragment-ui.js";
import { fmtDate, loadingHtml }       from "./format.js";
import { lockReason, model, questionOf, savedValue, settingBy, phraseOf, valueText } from "./settings-model.js";
import { errorText }                  from "./settings-auth.js";
import { undoRevision }               from "./settings-save.js";

const STATUS = {
  waiting   : "재시작하면 적용된다",
  applying  : "적용하는 중",
  confirming: "유지를 기다리는 중",
  failed    : "적용하지 못해 이전 값으로 돌아왔다",
  reverted  : "이전 값으로 돌아왔다"
};

/** 기록에 남은 값 하나. 질문이 있는 설정은 화면에서 고르던 말로 보여 준다. */
function sideText(name, side) {
  if (side.secret) return side.set ? "저장한 값" : "비어 있음";
  const q       = questionOf(name);
  const setting = settingBy(name);
  if (q?.kind === "choice" && q.vars[0] === name) return phraseOf(q, (n) => (n === name ? side.value : savedValue(n)));
  return setting ? valueText(setting, side.value) : side.value || "비어 있음";
}

const changeTitle = (c) => {
  const q = questionOf(c.name);
  return q?.kind === "choice" && q.vars[0] === c.name ? q.q : c.label;
};

const secretChange = (c) => (c.after.set ? (c.before.set ? "새 값으로 바꿨다" : "값을 넣었다") : "저장한 값을 지웠다");

function changeLine(c) {
  const line = el("p", "");
  put(line, el("strong", "", changeTitle(c)));
  if (c.after.secret) return put(line, document.createTextNode(` ${secretChange(c)}`));
  return put(line, el("span", "st-old", sideText(c.name, c.before)), document.createTextNode(" → "), el("span", "", sideText(c.name, c.after)));
}

const canUndo = (r) => !r.undone && ["ok", "confirming", "waiting"].includes(r.status);

function revisionItem(r) {
  const item = el("li", "");
  const when = put(el("div", "st-when"), el("time", "", fmtDate(r.at)), el("span", "", r.by));
  const what = put(el("div", ""), ...r.changes.map(changeLine),
    r.reason ? el("small", "", `이유: ${r.reason}`) : null,
    r.reverts ? el("small", "", `${r.reverts}번 변경을 되돌렸다`) : null,
    STATUS[r.status] ? el("small", r.status === "failed" ? "st-no" : "", STATUS[r.status] + (r.error ? `: ${r.error}` : "")) : null,
    r.undone ? el("small", "", "나중에 되돌렸다") : null);
  const lock = lockReason(r.changes.map((c) => c.name));
  const undo = canUndo(r) ? button(r.status === "waiting" ? "적용하지 않고 취소" : "이전 값으로 되돌리기", () => undoRevision(r.id), "st-btn") : null;
  if (undo && lock) { undo.disabled = true; undo.title = lock; }
  return put(item, when, what, undo);
}

/** 바꾼 기록 화면의 본문 */
export async function renderHistory(slot, ctx) {
  slot.appendChild(loadingHtml());
  const list = el("ul", "st-history");
  const load = async (before) => api(`/settings/revisions?before=${before ?? ""}`, { signal: ctx.signal });
  const add  = (data) => {
    for (const r of data.revisions) list.appendChild(revisionItem(r));
    if (!data.more) return;
    const more = button("이전 기록 더 보기", async () => {
      const next = await load(data.revisions.at(-1).id);
      more.remove();
      if (next.ok && ctx.isCurrent()) add(next.data);
    }, "st-btn");
    slot.appendChild(more);
  };
  const res = await load(null);
  if (!ctx.isCurrent()) return;
  slot.textContent = "";
  if (!res.ok) { slot.appendChild(errorBox(`바꾼 기록을 불러오지 못했다: ${errorText(res)}`)); return; }
  if (res.data.revisions.length === 0) {
    slot.appendChild(el("p", "st-note", model.data.settings.some((s) => s.source === "env")
      ? "이 화면에서 바꾼 설정이 없다. 지금 값은 환경 변수(.env)와 기본값이다."
      : "이 화면에서 바꾼 설정이 없다. 모든 설정이 기본값이다."));
    return;
  }
  slot.appendChild(list);
  add(res.data);
}
