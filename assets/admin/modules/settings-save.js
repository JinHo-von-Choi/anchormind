/**
 * Memento MCP Admin Console: 바뀌는 내용 보기와 저장
 *
 * 저장하기 전에 서버가 값을 검사하고, 질문마다 지금 값과 바꾼 뒤를 나란히 보여 준다. 저장한 뒤 8초 동안은 바로
 * 되돌릴 수 있고, 그 뒤에는 바꾼 기록에서 되돌린다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { api }                              from "./api.js";
import { el, put, button }                  from "./fragment-ui.js";
import { fmt }                              from "./format.js";
import { showToast, showModal, closeModal } from "./ui.js";
import {
  changedGroups, changesForServer, clearDraft, draftText, draftValue, llmListText, llmRows, matchOption, model, needsRestart, phraseOf, savedLlmRows, savedValue, settingBy, valueText
} from "./settings-model.js";
import { errorText, proofField, withProof } from "./settings-auth.js";
import { askKeep, refreshSettings, waitForRestart } from "./settings-restart.js";

const UNDO_MS = 8_000;

/* 확인 창의 내용 */

/** 이 변경으로 기억의 내용이 새로 전송되는 곳 */
function sendNote(names) {
  if (!names.some((name) => settingBy(name)?.sends)) return null;
  if (names.includes("LLM_PRIMARY") || names.includes("LLM_FALLBACKS")) {
    const where = [...new Set(llmRows().map((r) => r.baseUrl || r.provider))].join(", ");
    return where ? `요약과 모순 판정에 쓰는 기억의 본문을 보내는 곳: ${where}` : null;
  }
  const address = names.map((name) => draftValue(name)).find((value) => /^https?:\/\//.test(value));
  return address ? `기억의 본문을 보내는 곳: ${address}` : "기억의 본문이 외부 서비스로 전송될 수 있다.";
}

function impactNote(names, impacts) {
  const n = names.includes("MEMENTO_RETENTION_MODE") ? impacts.retention?.total : undefined;
  return n === undefined ? null : `다음 정리에서 지우거나 합칠 기억은 ${fmt(n)}건이다.`;
}

function pairOf(before, after) {
  const list = el("dl", "st-pair");
  return put(list, el("dt", "", "지금"), el("dd", "", before), el("dt", "", "바꾼 뒤"), el("dd", "st-new", after));
}

function changeBlock({ q, names }, impacts) {
  const block   = el("section", "st-change");
  const restart = needsRestart(names);
  const title   = q ? q.q : settingBy(names[0]).label;
  put(block, put(el("div", ""), el("h3", "", title), el("span", restart ? "st-tag restart" : "st-tag", restart ? "재시작 필요" : "바로 적용")));
  if (q && q.kind !== "embedding") {
    const [before, after] = q.kind === "llm" ? [savedLlmRows(), llmRows()].map(llmListText) : [sentenceEnd(phraseOf(q, savedValue)), sentenceEnd(phraseOf(q))];
    put(block, pairOf(before, after));
    const option = q.options?.[matchOption(q)];
    if (option) put(block, el("p", "", option.effect));
    if (model.data.recent[q.id]) put(block, el("p", "st-note", model.data.recent[q.id].text));
  } else {
    for (const name of names) {
      const s = settingBy(name);
      put(block, pairOf(valueText(s, s.value), draftText(s)), el("p", "st-note", s.help));
    }
  }
  for (const note of [sendNote(names), impactNote(names, impacts)]) if (note) put(block, el("p", "st-warn", note));
  return block;
}

/** 문장 중간에 쓰는 말("맡고", "이어받고")을 따로 적을 때의 꼴로 바꾼다. */
const sentenceEnd = (text) => text.replace(/맡고 응답하지 않으면/, "맡고, 응답하지 않으면").replace(/맡고$/, "맡는다").replace(/이어받고$/, "이어받는다").replace(/^하지 않고$/, "하지 않는다");

function restartNote() {
  const { possible, sessions, keepsSessions } = model.data.restart;
  if (!possible) return "이 운영체제에서는 화면에서 다시 시작할 수 없다. 저장한 뒤 서버에서 직접 다시 시작하면 적용된다.";
  const open = sessions === 0 ? "" : keepsSessions
    ? ` 열린 세션 ${fmt(sessions)}개는 재시작한 뒤에도 이어진다.`
    : ` Redis를 쓰지 않는 서버라 열린 세션 ${fmt(sessions)}개가 끊긴다.`;
  return `재시작하는 동안 몇 초에서 1분까지 응답하지 않는다.${open}`;
}

/* 저장 */

/** 서버가 알려 준 문제를 들고 있다가, 해당 질문이나 표의 줄로 데려간다. */
function showProblems(problems, goTo) {
  model.problems = problems;
  closeModal();
  const first = problems.find((p) => p.name) ?? problems[0];
  showToast(first.name ? "저장하지 않았다. 표시한 항목을 고친다" : first.message, "error");
  goTo(first.name);
}

/** 저장한 직후에 되돌리는 단추가 달린 알림 */
function undoToast(id, text) {
  const root = document.getElementById("toast-root");
  if (!root) return;
  const box = el("div", "toast info st-toast");
  box.setAttribute("role", "status");
  const undo = button("되돌리기", async () => {
    box.remove();
    await undoRevision(id);
  }, "st-link");
  put(box, el("span", "", text), undo);
  root.appendChild(box);
  setTimeout(() => box.remove(), UNDO_MS);
}

/** 변경 묶음 하나를 이전 값으로 되돌린다. */
export async function undoRevision(id) {
  const res = await withProof((proof) => api(`/settings/revisions/${id}/undo`, { method: "POST", body: { proof } }));
  if (!res.ok) {
    if (!res.cancelled) showToast(errorText(res), "error");
    return;
  }
  const kept = res.data.skipped.length > 0 ? `. 그 뒤에 다시 바꾼 ${res.data.skipped.join(", ")}은 그대로 둔다` : "";
  showToast(res.data.status === "waiting" ? `이전 값을 저장했다. 재시작하면 적용된다${kept}` : `이전 값으로 되돌렸다${kept}`, "success");
  refreshSettings();
}

async function finish(saved, count) {
  clearDraft();
  closeModal();
  if (!saved.saved) { showToast("저장된 값과 같아 바꾼 것이 없다"); refreshSettings(); return; }
  if (saved.restarting) {
    if (await waitForRestart({ target: saved.id })) undoToast(saved.id, `설정 ${fmt(count)}개를 적용했다`);
    return;
  }
  refreshSettings();
  if (saved.status === "confirming") {
    const state = await api("/settings/state");
    const open  = state.ok ? state.data.open.find((r) => r.id === saved.id) : null;
    if (open) askKeep(open);
    return;
  }
  undoToast(saved.id, saved.needsRestart ? `설정 ${fmt(count)}개를 저장했다. 재시작하면 적용된다` : `설정 ${fmt(count)}개를 저장했다`);
}

async function submit({ restart, reason, proof, message, goTo, buttons }) {
  const count = changedGroups().length;
  for (const btn of buttons()) btn.disabled = true;
  message.textContent = "저장하는 중";
  const res = await api("/settings", { method: "POST", body: { changes: changesForServer(), reason, base: model.data.revision, restart, proof } });
  for (const btn of buttons()) btn.disabled = false;
  if (res.ok) { await finish(res.data, count); return; }
  if (res.data?.error === "invalid_settings") { showProblems(res.data.problems, goTo); return; }
  message.textContent = errorText(res);
  if (res.data?.error === "stale") refreshSettings();
}

function reasonField() {
  const input = el("input", "st-input");
  input.type        = "text";
  input.maxLength   = 300;
  input.placeholder = "예: coding-agent가 자주 막힘";
  return { input, node: put(el("label", "st-field"), el("span", "", "바꾸는 이유(선택)"), input) };
}

function openReview(check, goTo) {
  const groups  = changedGroups();
  const body    = el("div", "st-review");
  const reason  = reasonField();
  const proof   = check.security || (check.restart && model.data.can.security) ? proofField(check.stepUp) : null;
  const message = el("p", "st-problem");
  message.setAttribute("role", "alert");
  put(body, ...groups.map((g) => changeBlock(g, check.impacts)),
    check.restart ? el("p", "st-note", restartNote()) : null,
    check.confirm ? el("p", "st-warn", "접속에 영향을 주는 설정이 있다. 적용한 뒤 2분 안에 유지를 누르지 않으면 이전 값으로 돌아간다.") : null,
    reason.node, proof?.node, message);
  const buttons = () => [...document.querySelectorAll("#modal-root .modal-actions .btn")];
  const send    = (restart) => () => submit({ restart, reason: reason.input.value, proof: proof?.read(), message, goTo, buttons });
  const actions = check.restart && model.data.restart.possible
    ? [...(model.data.can.security ? [{ label: "저장하고 나중에 재시작", handler: send(false) }, { label: "저장하고 재시작", cls: "btn-primary", handler: send(true) }]
      : [{ label: "저장하고 나중에 재시작", cls: "btn-primary", handler: send(false) }])]
    : [{ label: "저장", cls: "btn-primary", handler: send(false) }];
  showModal("이렇게 바뀐다", body, actions, { wide: true, cancelLabel: "더 고치기" });
  document.querySelector("#modal-root .modal-card")?.focus();
}

/**
 * 서버에 검사를 맡기고, 문제가 없으면 확인 창을 연다.
 *
 * @param {(name: string|null) => void} goTo 문제가 있는 설정의 자리로 이동하는 함수
 */
export async function reviewChanges(goTo) {
  const res = await api("/settings/check", { method: "POST", body: { changes: changesForServer() } });
  if (!res.ok) { showToast(errorText(res), "error"); return; }
  if (res.data.problems.length > 0) { showProblems(res.data.problems, goTo); return; }
  model.problems = [];
  openReview(res.data, goTo);
}
