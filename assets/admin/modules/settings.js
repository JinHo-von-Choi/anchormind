/**
 * Memento MCP Admin Console: 설정 화면
 *
 *   첫 화면     찾기, 확인이 필요한 것, 주제마다 지금 상태를 적은 문장
 *   주제 화면   그 주제의 질문과 선택지
 *   모든 설정   질문에 없는 항목까지 찾고 바꾸는 표
 *   바꾼 기록   누가 언제 무엇을 왜 바꿨는지, 이전 값으로 되돌리기
 *
 * 고른 값은 저장할 때까지 화면에만 있고, 아래 막대에서 모아 저장한다. 다른 메뉴에 다녀와도 남는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { state, beginRender, syncRoute, navigate, onViewCleanup } from "./state.js";
import { api }                       from "./api.js";
import { el, put, button, errorBox } from "./fragment-ui.js";
import { fmt, loadingHtml }          from "./format.js";
import { showToast }                 from "./ui.js";
import { changedGroups, clearDraft, lockReason, model, needsRestart, questionOf, setData, waitingSettings } from "./settings-model.js";
import { errorText }                 from "./settings-auth.js";
import { linkButton, renderQuestion } from "./settings-question.js";
import { renderHome }                from "./settings-home.js";
import { renderAll }                 from "./settings-all.js";
import { renderHistory }             from "./settings-history.js";
import { reviewChanges }             from "./settings-save.js";
import { countdown, keepNow, restartNow } from "./settings-restart.js";

const FRESH_MS = 10_000;

const view = { page: "home", topic: "", at: "", filter: "", q: "", allTodo: false };

export const settingsRoute = {
  fromQuery(query) {
    const page   = query.get("view");
    view.topic   = query.get("topic") ?? "";
    view.page    = ["all", "history"].includes(page) ? page : view.topic ? "topic" : "home";
    view.at      = query.get("at") ?? "";
    view.filter  = query.get("filter") ?? "";
    view.q       = query.get("q") ?? "";
    view.allTodo = query.get("todo") === "all";
  },
  toQuery() {
    return {
      view: ["all", "history"].includes(view.page) ? view.page : "", topic: ["topic", "all"].includes(view.page) ? view.topic : "",
      at: view.at, filter: view.page === "all" ? view.filter : "", q: view.page === "all" ? view.q : "", todo: view.page === "home" && view.allTodo ? "all" : ""
    };
  }
};

const go = ({ page, topic = "", at = "", filter = "", q = "" }) =>
  navigate("settings", { view: page === "topic" || page === "home" ? "" : page, topic, at, filter, q });

const goQuestion = (q) => go({ page: "topic", topic: q.topic, at: `st-q-${q.id}` });
const goSetting  = (name) => go({ page: "all", topic: model.data.settings.find((s) => s.name === name)?.topic, at: `st-s-${name}` });

/** 문제가 있는 설정의 자리로 간다. */
function goProblem(name) {
  const q = name ? questionOf(name) : null;
  if (q) goQuestion(q);
  else if (name) goSetting(name);
}

/* 화면 위의 알림 */

function notice(cls, ...children) {
  return put(el("div", `st-notice ${cls}`), ...children);
}

function lastFailure() {
  const [last] = model.data.last;
  if (!last || !["failed", "reverted"].includes(last.status) || last.error === "적용하기 전에 취소했다") return null;
  const names = last.changes.map((c) => c.label).join(", ");
  return notice("bad", put(el("div", ""), el("strong", "", `${names}: 저장한 값을 적용하지 못해 이전 값으로 돌아왔다`), el("small", "", last.error ?? "")));
}

function waitingNotice() {
  const waiting = waitingSettings();
  if (waiting.length === 0) return null;
  const { restart, can } = model.data;
  const lock = !can.security ? "재시작은 소유자(owner) 계정이나 마스터 키로만 할 수 있다." : "";
  const note = restart.possible ? lock : "서버에서 직접 다시 시작하면 적용된다.";
  return notice("", put(el("div", ""), el("strong", "", `재시작하면 적용되는 설정 ${fmt(waiting.length)}개`), el("small", "", [waiting.map((s) => s.label).join(", "), note].filter(Boolean).join(". "))),
    restart.possible && !lock ? button("지금 재시작", restartNow, "st-btn") : null);
}

function confirmNotice() {
  const open = model.data.open.find((r) => r.status === "confirming");
  if (!open) return null;
  const text = put(el("small", ""), countdown(open.confirmUntil), document.createTextNode(" 안에 유지를 누르지 않으면 이전 값으로 돌아간다."));
  return notice("", put(el("div", ""), el("strong", "", `접속에 영향을 주는 설정을 바꿨다: ${open.changes.map((c) => c.label).join(", ")}`), text), button("유지", keepNow, "st-btn main"));
}

function serverNotice() {
  const { disabled, problems } = model.data;
  if (disabled) return notice("", el("div", "", "MEMENTO_SETTINGS_SOURCE=env로 실행한 서버라 이 화면에서 저장한 값을 쓰지 않는다. 이 환경 변수를 지우고 다시 시작하면 바꿀 수 있다."));
  if (problems.length === 0) return null;
  return notice("bad", put(el("div", ""), el("strong", "", "저장한 값 가운데 읽지 못한 것이 있어 환경 변수나 기본값을 쓰고 있다"),
    el("small", "", problems.map((p) => (typeof p === "string" ? p : `${p.name}: ${p.message ?? p.reason ?? ""}`)).join(", "))));
}

/* 화면 틀 */

const TITLES = { home: "설정", all: "모든 설정", history: "바꾼 기록" };

function pageHead() {
  const title = view.page === "topic" ? model.data.topics.find((t) => t.id === view.topic)?.name ?? "설정" : TITLES[view.page];
  const nav   = el("nav", "st-links");
  nav.setAttribute("aria-label", "설정 화면");
  put(nav, view.page === "home" ? null : linkButton("설정 첫 화면", () => go({ page: "home" })),
    view.page === "all" ? null : linkButton("모든 설정", () => go({ page: "all" })),
    view.page === "history" ? null : linkButton("바꾼 기록", () => go({ page: "history" })));
  return put(el("header", "st-head"), el("h2", "", title), nav);
}

function topicNav({ all = false } = {}) {
  const nav  = el("nav", "st-side");
  nav.setAttribute("aria-label", all ? "주제로 거르기" : "설정 주제");
  const item = (id, name) => {
    const btn = button(name, () => go(all ? { page: "all", topic: id, filter: view.filter, q: view.q } : { page: "topic", topic: id }), view.topic === id ? "on" : "");
    if (view.topic === id) btn.setAttribute("aria-current", "page");
    return btn;
  };
  return put(nav, all ? item("", "전체") : null, ...model.data.topics.map((t) => item(t.id, t.name)));
}

/** 바꾼 것을 모아 보여 주는 아래 막대 */
function changeBar() {
  const bar   = el("div", "st-bar");
  const count = el("span", "");
  const note  = el("small", "");
  const drop  = linkButton("변경 취소", () => { clearDraft(); renderSettings(document.getElementById("view-container")); });
  let   busy  = false;
  /** 검사하는 동안 단추를 끄면 초점이 사라져, 창을 닫은 뒤 돌아올 자리를 잃는다 */
  const next  = button("바뀌는 내용 보기", async () => {
    if (busy) return;
    busy = true;
    try {
      await reviewChanges(goProblem);
    } finally {
      busy = false;
    }
  }, "st-btn main");
  bar.setAttribute("role", "region");
  bar.setAttribute("aria-label", "저장하지 않은 변경");
  put(bar, put(el("div", ""), count, note), put(el("div", "st-row"), drop, next));
  const update = () => {
    const groups  = changedGroups();
    const restart = groups.filter((g) => needsRestart(g.names)).length;
    bar.hidden = groups.length === 0;
    count.textContent = `바꾼 설정 ${fmt(groups.length)}개`;
    note.textContent  = restart === 0 ? "저장하면 바로 적용된다" : `${fmt(restart)}개는 서버를 재시작해야 적용된다`;
  };
  update();
  return { node: bar, update, review: () => next.click() };
}

function renderTopic(slot, ctx) {
  const list = el("div", "");
  for (const q of model.data.questions.filter((x) => x.topic === view.topic)) list.appendChild(renderQuestion(q, ctx).node);
  const rest = model.data.settings.filter((s) => s.topic === view.topic && s.help !== undefined && !questionOf(s.name)).length;
  put(list, put(el("p", "st-note"), document.createTextNode(`이 주제의 나머지 설정 ${fmt(rest)}개는 `), linkButton("모든 설정", () => go({ page: "all", topic: view.topic })), document.createTextNode("에서 바꾼다.")));
  put(slot, put(el("div", "st-split"), topicNav(), list));
}

function renderPage(slot, ctx, bar) {
  const shared = {
    go, goQuestion, goSetting, onChange: bar.update, review: bar.review, allTodo: view.allTodo,
    toggleTodo: () => { view.allTodo = !view.allTodo; syncRoute(); renderSettings(document.getElementById("view-container")); }
  };
  if (view.page === "topic") { renderTopic(slot, shared); return; }
  if (view.page === "all") {
    const main = el("div", "");
    put(slot, put(el("div", "st-split"), topicNav({ all: true }), main));
    renderAll(main, { ...shared, topic: view.topic, filter: view.filter, q: view.q, setView: (patch) => { Object.assign(view, patch); syncRoute(); } });
    return;
  }
  if (view.page === "history") { void renderHistory(slot, ctx); return; }
  renderHome(slot, shared);
}

/** 주소가 가리키는 질문이나 줄로 옮긴다. */
function focusTarget() {
  const target = view.at ? document.getElementById(view.at) : null;
  if (!target) { window.scrollTo(0, 0); return; }
  target.scrollIntoView({ block: "center" });
  target.classList.add("flash");
  (target.querySelector("input:checked, h3") ?? target.querySelector("button"))?.focus({ preventScroll: true });
}

/* 불러오기 */

/** 저장하지 않은 변경이 있으면 새로 고침이나 창 닫기를 브라우저가 한 번 묻게 한다. */
function warnUnload(e) {
  if (model.draft.size === 0) return;
  e.preventDefault();
  e.returnValue = "";
}

function onLeave() {
  if (state.currentView === "settings" && (state.masterKey || state.userSession)) return;
  window.removeEventListener("beforeunload", warnUnload);
  if (!state.masterKey && !state.userSession) { clearDraft(); model.data = null; return; }
  if (model.draft.size > 0) showToast(`저장하지 않은 설정 변경 ${fmt(changedGroups().length)}개가 있다. 설정 화면으로 돌아오면 이어서 저장할 수 있다`, "warning");
}

async function load(signal) {
  if (model.data && !model.data.brief && Date.now() - model.loadedAt < FRESH_MS) return { ok: true };
  const res = await api("/settings", { signal });
  if (res.ok) setData(res.data);
  return res;
}

export async function renderSettings(container) {
  const ctx = beginRender();
  syncRoute();
  onViewCleanup(onLeave);
  window.addEventListener("beforeunload", warnUnload);
  container.textContent = "";
  const root = el("div", "st");
  container.appendChild(root);
  root.appendChild(loadingHtml());
  const res = await load(ctx.signal);
  if (!ctx.isCurrent()) return;
  root.textContent = "";
  if (!res.ok) {
    if (!res.aborted) put(root, errorBox(`설정을 불러오지 못했다: ${errorText(res)}`), button("다시 불러오기", () => renderSettings(container), "st-btn"));
    return;
  }
  if (view.page === "topic" && !model.data.topics.some((t) => t.id === view.topic)) view.page = "home";
  const bar  = changeBar();
  const slot = el("div", "");
  const lock = view.page === "home" || model.data.can.write ? null : notice("", el("div", "", lockReason([])));
  put(root, pageHead(), serverNotice(), confirmNotice(), lastFailure(), waitingNotice(), lock, slot, bar.node);
  renderPage(slot, ctx, bar);
  focusTarget();
}
