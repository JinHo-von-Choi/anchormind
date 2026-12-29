/**
 * Memento MCP Admin Console: 서버 재시작 기다리기와 적용한 설정 확정
 *
 * 재시작하는 동안 서버가 잠깐 응답하지 않으므로 상태를 되풀이해 읽는다. 서버가 여러 대면 모두 끝날 때까지 기다린다.
 * 새 설정으로 기동하지 못하면 서버가 스스로 이전 값으로 돌아가고, 그 이유를 여기서 보여 준다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { api }                              from "./api.js";
import { state, renderView }                from "./state.js";
import { el, put }                          from "./fragment-ui.js";
import { showToast, showModal, closeModal } from "./ui.js";
import { model }                            from "./settings-model.js";
import { errorText, withProof }             from "./settings-auth.js";

const POLL_MS  = 1_000;
const GIVE_UP  = 5 * 60_000;
const SETTLED  = new Set(["ok", "confirming", "failed", "reverted"]);

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** 설정 화면을 보고 있으면 새 값으로 다시 그린다. */
export function refreshSettings() {
  model.data = null;
  if (state.currentView === "settings") renderView();
}

function serverLine(before, server) {
  if (server.restarting) return "종료하는 중";
  if (server.started_at === before.get(server.id)) return "차례를 기다리는 중";
  return server.ready ? "새 설정으로 실행 중" : "준비하는 중";
}

/** 모든 서버가 다시 떴고 저장한 묶음의 결과가 정해졌는지 */
function outcomeOf(data, before, target) {
  const again = data.servers.every((s) => s.ready && !s.restarting && (!before.has(s.id) || s.started_at !== before.get(s.id)));
  const rev   = target === null ? null : [...data.open, ...data.last].find((r) => r.id === target);
  if (rev?.status === "failed" || rev?.status === "reverted") return data.servers.every((s) => s.ready) ? rev : null;
  if (!again || data.servers.length === 0) return null;
  if (data.open.some((r) => r.status === "applying")) return null;
  if (rev && !SETTLED.has(rev.status)) return null;
  return rev ?? data.open.find((r) => r.status === "confirming") ?? { status: "ok" };
}

function failedDialog(rev) {
  const body = put(el("div", ""), el("p", "", "새 설정으로 서버가 시작되지 않아 이전 값으로 돌아왔다."), el("p", "st-problem", rev.error ?? "원인을 알 수 없다"));
  showModal("저장한 설정을 적용하지 못했다", body, [], { cancelLabel: "닫기" });
}

/**
 * 재시작이 끝날 때까지 기다린다.
 *
 * @param {{ target?: number|null }} opts target은 이번에 적용할 변경 번호
 * @returns {Promise<boolean>} 새 설정으로 떴으면 true
 */
export async function waitForRestart({ target = null } = {}) {
  const before = new Map((model.data?.servers ?? []).map((s) => [s.id, s.started_at]));
  const line   = el("p", "", "서버에 재시작을 요청했다.");
  const list   = el("ul", "st-servers");
  line.setAttribute("role", "status");
  showModal("서버를 다시 시작하는 중", put(el("div", ""), line, list, el("p", "st-note", "진행 중이던 요청을 마친 뒤 다시 시작한다. 이 창을 닫아도 계속 진행된다.")), [], { cancelLabel: "닫기" });
  const until = Date.now() + GIVE_UP;
  while (Date.now() < until) {
    await sleep(POLL_MS);
    const res = await api("/settings/state");
    if (res.status === 401) return false;
    if (!res.ok) { line.textContent = "서버가 다시 시작하는 중이라 응답하지 않는다."; continue; }
    line.textContent = "서버가 응답한다. 준비를 기다리는 중이다.";
    list.textContent = "";
    if (res.data.servers.length > 1) for (const s of res.data.servers) list.appendChild(el("li", "", `${s.id}: ${serverLine(before, s)}`));
    const done = outcomeOf(res.data, before, target);
    if (!done) continue;
    if (line.isConnected) closeModal();
    refreshSettings();
    if (done.status === "failed" || done.status === "reverted") { failedDialog(done); return false; }
    if (done.status === "confirming") askKeep(done);
    else showToast("서버를 다시 시작했고 새 설정을 쓰고 있다", "success");
    return true;
  }
  line.textContent = "5분이 지나도 준비가 끝나지 않았다. 서버 로그를 확인한다.";
  return false;
}

/** 저장한 뒤에 재시작을 기다리던 설정을 적용한다. */
export async function restartNow() {
  const res = await withProof((proof) => api("/settings/restart", { method: "POST", body: { proof } }));
  if (!res.ok) {
    if (!res.cancelled) showToast(errorText(res), "error");
    return;
  }
  const waiting = model.data.open.find((r) => r.status === "waiting");
  await waitForRestart({ target: waiting?.id ?? null });
}

/** 화면 접속에 영향을 주는 변경을 유지한다. */
export async function keepNow() {
  const res = await api("/settings/confirm", { method: "POST", body: {} });
  if (!res.ok) { showToast(errorText(res), "error"); return; }
  closeModal();
  showToast(res.data.kept.length > 0 ? "바꾼 설정을 유지한다" : "이미 이전 값으로 돌아간 뒤다", res.data.kept.length > 0 ? "success" : "warning");
  refreshSettings();
}

/** 남은 시간을 세는 글. 요소가 화면에서 사라지면 멈춘다. */
export function countdown(untilIso) {
  const node = el("strong", "");
  const tick = () => {
    const left = Math.max(0, Math.round((new Date(untilIso).getTime() - Date.now()) / 1000));
    node.textContent = `${left}초`;
    if (left > 0) setTimeout(() => { if (node.isConnected) tick(); }, 1_000);
  };
  tick();
  return node;
}

/** 화면이 여전히 열리는지 사람에게 확인받는다. */
export function askKeep(revision) {
  const text = put(el("p", ""), countdown(revision.confirmUntil), document.createTextNode(" 안에 유지를 누르지 않으면 이전 값으로 돌아간다."));
  const body = put(el("div", ""), el("p", "", "접속에 영향을 주는 설정을 바꿨다. 이 화면과 쓰던 클라이언트가 계속 접속되는지 확인한다."), text);
  showModal("바꾼 설정을 유지할까", body, [{ label: "유지", cls: "btn-primary", handler: keepNow }], { cancelLabel: "나중에 정하기" });
}
