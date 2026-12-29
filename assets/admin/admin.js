/**
 * Memento MCP Admin Console — ESM Entry Point
 *
 * 작성자: 최진호
 * 작성일: 2026-03-26
 * 수정일: 2026-10-28 (화면 수명 관리, URL 경로, 검토 대기·모순 처리·검색 진단 화면)
 */

import { state, registerLazyView, setSidebarRenderer, setAppEnterHandler, onViewCleanup, startRouter } from "./modules/state.js";
import { renderLogin, expireSession } from "./modules/auth.js";
import { renderSidebar, renderCommandBar } from "./modules/layout.js";
import { loadStats } from "./modules/stats.js";
import { api, onSessionExpired } from "./modules/api.js";

/* ── View Registration ── 화면 모듈은 그 화면을 처음 열 때 받는다. */
registerLazyView("overview",   () => import("./modules/overview.js").then(m => ({ renderer: m.renderOverview })));
registerLazyView("keys",       () => import("./modules/keys.js").then(m => ({ renderer: m.renderKeys, route: m.keysRoute })));
registerLazyView("groups",     () => import("./modules/groups.js").then(m => ({ renderer: m.renderGroups, route: m.groupsRoute })));
registerLazyView("sessions",   () => import("./modules/sessions.js").then(m => ({ renderer: m.renderSessions, route: m.sessionsRoute })));
registerLazyView("graph",      () => import("./modules/graph.js").then(m => ({ renderer: m.renderGraph, route: m.graphRoute })));
registerLazyView("logs",       () => import("./modules/logs.js").then(m => ({ renderer: m.renderLogs, route: m.logsRoute })));
registerLazyView("audit",      () => import("./modules/audit.js").then(m => ({ renderer: m.renderAudit, route: m.auditRoute })));
registerLazyView("adminUsers", () => import("./modules/admin-users.js").then(m => ({ renderer: m.renderAdminUsers })));
registerLazyView("memory",     () => import("./modules/memory.js").then(m => ({ renderer: m.renderMemory, route: m.memoryRoute })));
registerLazyView("workspaces", () => import("./modules/workspaces.js").then(m => ({ renderer: m.renderWorkspaces, route: m.workspacesRoute })));
registerLazyView("jobs",       () => import("./modules/jobs.js").then(m => ({ renderer: m.renderJobs, route: m.jobsRoute })));
registerLazyView("review",     () => import("./modules/review.js").then(m => ({ renderer: m.renderReview, route: m.reviewRoute })));
registerLazyView("conflicts",  () => import("./modules/conflicts.js").then(m => ({ renderer: m.renderConflicts, route: m.conflictsRoute })));
registerLazyView("searchLab",  () => import("./modules/search-lab.js").then(m => ({ renderer: m.renderSearchLab, route: m.searchLabRoute })));
registerLazyView("settings",   () => import("./modules/settings.js").then(m => ({ renderer: m.renderSettings, route: m.settingsRoute })));
/** 메트릭 화면. 다른 화면으로 옮기면 자동 갱신을 멈춘다. */
registerLazyView("metrics",    () => import("./modules/metrics.js").then(m => ({
  renderer: (container) => {
    const mount = m.mountMetricsView(container);
    onViewCleanup(() => mount.unmount());
  }
})));

/**
 * 로그인 뒤 앱 화면을 연다. 주소가 가리키는 화면을 그리고 상단 표시줄 통계를 불러온다.
 *
 * @param {Object} [me] - 이미 받은 /me 응답. 없으면 새로 묻는다
 */
function openApp(me = null) {
  document.getElementById("login-root")?.classList.add("hidden");
  document.getElementById("app")?.classList.add("visible");
  renderCommandBar();
  startRouter();
  /** 능력 목록은 화면이 바꿀 수 없는 항목을 미리 읽기 전용으로 보이는 데만 쓴다. 판정은 서버가 한다. */
  const applyMe = (data) => {
    state.capabilities = data?.capabilities ?? null;
    if (state.userSession && data?.principal) state.currentUser = data.principal;
    renderCommandBar();
  };
  if (me) applyMe(me);
  else api("/me").then((res) => { if (res.ok) applyMe(res.data); });
  /** healthFlags 실측 표시: 개요 화면과 같은 요청을 공유한다 */
  loadStats().then((res) => { if (res.ok) renderCommandBar(); });
}

/* ── Bootstrap ── */
function init() {
  setSidebarRenderer(renderSidebar);
  setAppEnterHandler(() => openApp());
  onSessionExpired(expireSession);
  /** 마스터 키는 메모리에만 둔다. sessionStorage에 남아 있는 키는 지운다. */
  sessionStorage.removeItem("adminKey");
  const params = new URLSearchParams(window.location.search);
  const urlKey = params.get("key");
  if (urlKey && !state.masterKey) state.masterKey = urlKey;
  /** 주소에 남은 키는 브라우저 기록과 화면 공유로 새므로 읽은 즉시 지운다. */
  if (params.has("key")) {
    params.delete("key");
    const query = params.toString();
    history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
  }

  if (state.masterKey) {
    api("/auth", { method: "POST", body: { key: state.masterKey } })
      .then(res => {
        if (res.ok) {
          openApp();
        } else {
          state.masterKey = "";
          renderLogin();
        }
      });
  } else {
    /** 관리자 계정 세션 쿠키가 있으면 그 세션으로 들어간다. */
    api("/me").then(res => {
      if (res.ok && res.data?.principal?.kind === "admin_session") {
        state.userSession = true;
        state.currentUser = res.data.principal;
        openApp(res.data);
      } else {
        renderLogin();
      }
    });
  }
}

document.addEventListener("DOMContentLoaded", init);
