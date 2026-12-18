/**
 * Memento MCP Admin Console: 파편 편집과 이전 판으로 되돌리기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 저장하기 전에 서버의 시험 실행(dryRun)으로 바뀌는 값, 쓰기 경고, 근거 상태가 바뀔 파생 파편 수를 보여 준다. 그사이
 * 다른 곳에서 파편이 바뀌었으면 서버가 저장을 거절하고(revision_conflict), 화면은 지금 값을 나란히 보여 준다.
 */

import { api }                              from "./api.js";
import { showModal, closeModal, showToast } from "./ui.js";
import { fmt, fmtDate }                     from "./format.js";
import { el, put, button, checkbox, field, select, textInput, failure, can, INPUT_CLASS } from "./fragment-ui.js";

const TYPES = ["fact", "error", "decision", "procedure", "preference", "episode", "relation"].map((t) => [t, t]);

export const ASSERTION_LABELS = Object.freeze({
  observed: "관찰함", inferred: "추론", verified: "확인함", rejected: "틀림"
});

const FIELD_LABELS = Object.freeze({
  content: "본문", topic: "topic", type: "유형", keywords: "키워드", importance: "중요도", is_anchor: "앵커", assertion_status: "검증 상태"
});

/** 화면에 보일 값 */
function shown(name, value) {
  if (name === "keywords") return (value ?? []).join(", ");
  if (name === "is_anchor") return value ? "앵커" : "일반 파편";
  if (name === "assertion_status") return ASSERTION_LABELS[value] ?? value ?? "-";
  return value === null || value === undefined ? "-" : String(value);
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * 입력과 지금 값을 비교해 바뀐 항목만 PATCH 본문으로 만든다.
 *
 * @param {object} fragment
 * @param {object} form
 * @returns {object}
 */
export function buildFragmentPatch(fragment, form) {
  const patch = {};
  for (const [name, value] of Object.entries(form)) {
    const now = name === "importance" ? Number(fragment.importance) : name === "is_anchor" ? fragment.is_anchor === true : fragment[name];
    if (!same(value, now)) patch[name] = value;
  }
  return patch;
}

/** 두 값을 나란히 놓은 표. names의 항목만 보인다. */
export function renderComparison(names, left, right, [leftTitle, rightTitle]) {
  const grid = el("div", "space-y-3");
  for (const name of names) {
    const row = el("div", "");
    const two = el("div", "grid grid-cols-1 md:grid-cols-2 gap-3");
    for (const [title, value, tone] of [[leftTitle, left[name], "text-slate-400"], [rightTitle, right[name], "text-on-surface"]]) {
      const box = el("div", "bg-surface-container-highest p-2 rounded-sm");
      put(two, put(box, el("div", "text-[10px] text-slate-500 mb-1", title), el("div", `text-xs whitespace-pre-wrap break-words ${tone}`, shown(name, value))));
    }
    put(grid, put(row, el("div", "text-[11px] text-slate-400 mb-1", FIELD_LABELS[name] ?? name), two));
  }
  return grid;
}

const WARNING_NOTE = "저장할 때 확인할 내용";

/** 시험 실행 결과의 경고와 파생 파편 안내 */
function simulationNotes(simulated) {
  const out = [];
  const warnings = simulated.validation_warnings ?? [];
  if (warnings.length) out.push(`${WARNING_NOTE}: ${warnings.join(", ")}`);
  if (simulated.derived_affected > 0) out.push(`이 파편을 근거로 만든 파편 ${fmt(simulated.derived_affected)}개가 다시 확인이 필요한 상태로 바뀝니다.`);
  return out;
}

function path(fragment) {
  return `/memory/fragments/${encodeURIComponent(fragment.id)}`;
}

/** 다른 곳에서 먼저 바뀌었을 때: 지금 값과 저장하려던 값을 보여 준다. */
function showConflict(fragment, patch, current, onSaved) {
  const body = el("div", "space-y-4");
  put(body, el("p", "text-sm text-amber-300", "편집하는 동안 다른 곳에서 이 파편이 바뀌어 저장하지 않았습니다. 지금 값을 확인한 뒤 다시 편집하세요."));
  if (current) {
    const names = Object.keys(FIELD_LABELS).filter((n) => Object.hasOwn(patch, n) || (Object.hasOwn(current, n) && !same(current[n], fragment[n])));
    body.appendChild(renderComparison(names, current, { ...fragment, ...patch }, ["지금 값", "저장하려던 값"]));
  }
  showModal("저장하지 않았습니다", body, [
    { label: "지금 값으로 다시 열기", cls: "btn-primary", handler: () => { closeModal(); onSaved(); } }
  ], { wide: true, cancelLabel: "닫기" });
}

/**
 * 바뀔 값을 보여 주고 저장한다.
 *
 * @param {object} fragment 상세 응답의 fragment(revision 포함)
 * @param {object} patch
 * @param {{ title: string, note?: string, onSaved: Function, onBack?: Function }} opts
 */
async function confirmPatch(fragment, patch, { title, note, onSaved, onBack }) {
  const body = el("div", "space-y-4");
  const sim  = await api(path(fragment), { method: "PATCH", body: { ...patch, revision: fragment.revision, dryRun: true } });
  if (sim.status === 409 && sim.data?.code === "revision_conflict") return showConflict(fragment, patch, sim.data.current, onSaved);
  if (!sim.ok) return sim.data?.code === "duplicate_content"
    ? `같은 본문의 파편이 이미 있습니다 (${sim.data.existingId})` : failure("저장할 수 없습니다", sim);

  const after = sim.data.simulated.would_be_fragment;
  const names = Object.keys(patch).filter((n) => !same(after[n], fragment[n]));
  if (names.length === 0) return "바뀌는 값이 없습니다";
  put(body, renderComparison(names, fragment, after, ["지금", "저장한 뒤"]));
  for (const text of [...simulationNotes(sim.data.simulated), ...(note ? [note] : [])]) body.appendChild(el("div", "text-xs text-amber-300", text));
  if (fragment.review_state === "pending") body.appendChild(el("div", "text-xs text-slate-400", "검토 대기 파편은 편집해도 승인되지 않습니다. 검토 화면에서 따로 승인하세요."));
  const error = el("div", "text-xs text-error");
  body.appendChild(error);

  showModal(title, body, [
    ...(onBack ? [{ label: "편집으로 돌아가기", handler: onBack }] : []),
    { label: "저장", cls: "btn-primary", handler: async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const res = await api(path(fragment), { method: "PATCH", body: { ...patch, revision: fragment.revision } });
      if (res.status === 409 && res.data?.code === "revision_conflict") return showConflict(fragment, patch, res.data.current, onSaved);
      if (!res.ok) {
        btn.disabled = false;
        error.textContent = res.data?.code === "duplicate_content" ? `같은 본문의 파편이 이미 있습니다 (${res.data.existingId})` : failure("저장하지 못했습니다", res);
        return;
      }
      closeModal();
      showToast("저장했습니다", "success");
      onSaved();
    } }
  ], { wide: true, cancelLabel: "닫기" });
  return null;
}

/**
 * 편집 창.
 *
 * @param {object} fragment
 * @param {() => unknown} onSaved
 * @param {object} [draft] 돌아왔을 때 다시 채울 값
 */
export function openFragmentEditor(fragment, onSaved, draft = {}) {
  const now     = { ...fragment, ...draft };
  const wide    = INPUT_CLASS + " w-full";
  const content = el("textarea", wide + " leading-relaxed");
  content.rows  = 8;
  content.value = now.content ?? "";
  const topic      = textInput("topic", now.topic, wide);
  const keywords   = textInput("쉼표로 나눠 적습니다", (now.keywords ?? []).join(", "), wide);
  const importance = textInput("0에서 1 사이", String(now.importance ?? ""), wide);
  const type       = select(TYPES, now.type, "유형", wide);
  const assertion  = select(Object.entries(ASSERTION_LABELS), now.assertion_status ?? "observed", "검증 상태", wide);
  const anchor     = checkbox("앵커로 지정 (context에 항상 나오고 자동 정리에서 빠집니다)", now.is_anchor);
  anchor.input.disabled = !can("mem.anchor");

  const grid = el("div", "grid grid-cols-1 md:grid-cols-2 gap-3");
  put(grid, field("topic", topic), field("유형", type), field("키워드", keywords), field("중요도", importance), field("검증 상태", assertion));
  const error = el("div", "text-xs text-error");
  const body  = el("div", "space-y-3");
  put(body, field("본문", content), grid, anchor.wrap, error);

  const read = () => ({
    content         : content.value,
    topic           : topic.value.trim(),
    type            : type.value,
    keywords        : keywords.value.split(",").map((k) => k.trim()).filter(Boolean),
    importance      : Number(importance.value),
    assertion_status: assertion.value,
    is_anchor       : anchor.input.checked
  });
  showModal("파편 편집", body, [{
    label: "바뀌는 값 확인", cls: "btn-primary",
    handler: async () => {
      const form = read();
      if (!form.content.trim()) { error.textContent = "본문을 입력하세요"; return; }
      if (importance.value.trim() === "" || !(form.importance >= 0 && form.importance <= 1)) { error.textContent = "중요도는 0에서 1 사이 숫자입니다"; return; }
      const patch = buildFragmentPatch(fragment, form);
      if (Object.keys(patch).length === 0) { error.textContent = "바뀐 값이 없습니다"; return; }
      error.textContent = "";
      const refused = await confirmPatch(fragment, patch, {
        title: "저장할 내용 확인", onSaved, onBack: () => openFragmentEditor(fragment, onSaved, form)
      });
      if (refused) error.textContent = refused;
    }
  }], { wide: true, cancelLabel: "닫기" });
}

/** 되돌리기가 바꾸는 항목. 앵커와 검증 상태는 이력에 없어 그대로 둔다. */
const RESTORED_FIELDS = ["content", "topic", "type", "keywords", "importance"];

/**
 * 이전 판 하나를 지금 값과 나란히 보여 주고, 그 판으로 되돌린다. 되돌리기는 새 수정으로 저장되므로 이력이 남는다.
 *
 * @param {object} fragment
 * @param {object} version
 * @param {() => unknown} onSaved
 */
export function openVersion(fragment, version, onSaved) {
  const value = { ...version, importance: Number(version.importance) };
  const now   = { ...fragment, importance: Number(fragment.importance) };
  const names = RESTORED_FIELDS.filter((n) => version[n] !== undefined && version[n] !== null && !same(value[n], now[n]));
  const body  = el("div", "space-y-4");
  const error = el("div", "text-xs text-error");
  put(body,
    el("p", "text-xs text-slate-400", `${fmtDate(version.amended_at)}까지 쓰인 판입니다.`),
    names.length ? renderComparison(names, value, now, ["이 판", "지금"]) : el("p", "text-xs text-slate-400", "지금 값과 같습니다."),
    error);
  const actions = names.length === 0 || !can("mem.write") ? [] : [{
    label: "이 판으로 되돌리기", cls: "btn-primary",
    handler: async () => {
      const refused = await confirmPatch(fragment, Object.fromEntries(names.map((n) => [n, value[n]])), {
        title: "이 판으로 되돌리기", onSaved, note: "앵커 지정과 검증 상태는 되돌리지 않고 지금 값을 그대로 둡니다."
      });
      if (refused) error.textContent = refused;
    }
  }];
  showModal("이전 판", body, actions, { wide: true, cancelLabel: "닫기" });
}

/** 편집 단추. 휴지통의 파편은 편집하지 않는다. */
export function editButton(fragment, onSaved) {
  if (!can("mem.write") || fragment.trash_kind) return null;
  return button("편집", () => openFragmentEditor(fragment, onSaved), "btn btn-primary text-xs");
}
