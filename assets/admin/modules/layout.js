/**
 * Memento MCP Admin Console — 레이아웃 (스캐폴드 / 사이드바 / 커맨드바)
 *
 * 작성자: 최진호
 * 작성일: 2026-04-07
 */

import { state, navigate, renderView } from "./state.js";
import { relativeTime } from "./format.js";
import { logout } from "./auth.js";
import { loadStats } from "./stats.js";

/**
 * 오프캔버스 사이드바를 열거나 닫는다 (768px 이하 전용).
 * @param {boolean} [force] - true=열기, false=닫기, 생략 시 토글
 */
export function toggleSidebar(force) {
  const sb = document.getElementById("sidebar");
  if (!sb) return;
  const open = force ?? !sb.classList.contains("open");
  sb.classList.toggle("open", open);
  document.getElementById("sidebar-overlay")?.classList.toggle("visible", open);
  document.getElementById("sidebar-toggle")?.setAttribute("aria-expanded", String(open));
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") toggleSidebar(false);
});

document.addEventListener("click", (e) => {
  if (e.target instanceof Element && e.target.id === "sidebar-overlay") toggleSidebar(false);
});

const NAV_SECTIONS = [
  { label: "개요", items: [
    { id: "overview", label: "개요",       icon: "dashboard" },
    { id: "metrics",  label: "메트릭",     icon: "monitoring" }
  ] },
  { label: "접근 관리", items: [
    { id: "keys",       label: "API 키",     icon: "vpn_key" },
    { id: "groups",     label: "그룹",       icon: "group" },
    { id: "adminUsers", label: "관리자 계정", icon: "admin_panel_settings" }
  ] },
  { label: "메모리 운영", items: [
    { id: "memory",    label: "메모리 운영", icon: "memory" },
    { id: "workspaces", label: "Workspace 정리", icon: "cleaning_services" },
    { id: "jobs",      label: "작업과 휴지통", icon: "history" },
    { id: "review",    label: "검토 대기",   icon: "fact_check" },
    { id: "conflicts", label: "모순 처리",   icon: "rule" },
    { id: "searchLab", label: "검색 진단",   icon: "manage_search" },
    { id: "graph",     label: "지식 그래프", icon: "hub" }
  ] },
  { label: "세션과 로그", items: [
    { id: "sessions", label: "세션",     icon: "settings_input_component" },
    { id: "logs",     label: "로그",     icon: "terminal" },
    { id: "audit",    label: "감사 로그", icon: "policy" }
  ] },
  { label: "시스템", items: [
    { id: "settings", label: "설정", icon: "tune" }
  ] }
];

/**
 * #sidebar 엘리먼트에 사이드바 네비게이션을 렌더링한다.
 * 현재 활성 뷰는 state.currentView 기준으로 하이라이트된다.
 */
export function renderSidebar() {
  const el = document.getElementById("sidebar");
  if (!el) return;

  el.textContent = "";

  /* Brand */
  const brand = document.createElement("div");
  brand.className = "px-6 mb-8";

  const brandTitle = document.createElement("div");
  brandTitle.className = "text-xl font-bold tracking-tighter text-primary font-headline";
  brandTitle.textContent = "ANCHORMIND";
  brand.appendChild(brandTitle);

  const brandSub = document.createElement("div");
  brandSub.className = "text-[10px] text-slate-500 tracking-[0.2em] font-medium uppercase mt-1 font-label";
  brandSub.textContent = "OPERATIONS CONSOLE";
  brand.appendChild(brandSub);

  el.appendChild(brand);

  /* Nav */
  const nav = document.createElement("nav");
  nav.className = "flex-1 px-3 space-y-4";
  nav.setAttribute("aria-label", "관리 메뉴");

  for (const section of NAV_SECTIONS) {
    const group = document.createElement("div");
    group.className = "space-y-1";
    const heading = document.createElement("div");
    heading.className = "px-4 pb-1 text-[10px] text-slate-600 tracking-[0.15em] font-medium";
    heading.textContent = section.label;
    group.appendChild(heading);

    for (const n of section.items) {
      const item = document.createElement("a");
      item.href = "#/" + n.id;
      const isActive = n.id === state.currentView;

      if (isActive) {
        item.className = "flex items-center gap-3 px-4 py-2 rounded-sm text-primary bg-primary/10 border-l-2 border-primary transition-all duration-200";
        item.setAttribute("aria-current", "page");
      } else {
        item.className = "flex items-center gap-3 px-4 py-2 rounded-sm text-slate-500 hover:text-slate-200 hover:bg-white/5 transition-all duration-200";
      }

      const icon = document.createElement("span");
      icon.className = "material-symbols-outlined text-[20px]";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = n.icon;
      item.appendChild(icon);

      const label = document.createElement("span");
      label.className = "text-sm font-medium";
      label.textContent = n.label;
      item.appendChild(label);

      item.addEventListener("click", (e) => { e.preventDefault(); navigate(n.id); toggleSidebar(false); });
      group.appendChild(item);
    }
    nav.appendChild(group);
  }
  el.appendChild(nav);

  /* Bottom: Settings + Logout */
  const bottom = document.createElement("div");
  bottom.className = "px-3 py-4 border-t border-primary/10 space-y-1 mt-auto";

  const logoutItem = document.createElement("a");
  logoutItem.href = "#";
  logoutItem.className = "flex items-center gap-3 px-4 py-2 text-slate-500 hover:text-red-400 transition-colors text-xs font-medium uppercase tracking-wider";
  const logoutIcon = document.createElement("span");
  logoutIcon.className = "material-symbols-outlined text-[18px]";
  logoutIcon.textContent = "logout";
  logoutItem.appendChild(logoutIcon);
  logoutItem.appendChild(document.createTextNode("LOGOUT"));
  logoutItem.addEventListener("click", (e) => { e.preventDefault(); logout(); });
  bottom.appendChild(logoutItem);

  el.appendChild(bottom);
}

/**
 * #command-bar 엘리먼트에 상단 커맨드바를 렌더링한다.
 * 환경 배지, 헬스 상태, 마지막 동기화 시간, 새로고침 버튼, 유저 정보를 포함한다.
 */
export function renderCommandBar() {
  const el = document.getElementById("command-bar");
  if (!el) return;

  el.textContent = "";

  /* Left: Status badges */
  const left = document.createElement("div");
  left.className = "flex items-center gap-4";

  const menuBtn = document.createElement("button");
  menuBtn.id = "sidebar-toggle";
  menuBtn.className = "sidebar-toggle text-slate-400 hover:text-slate-200";
  menuBtn.setAttribute("aria-expanded", "false");
  menuBtn.setAttribute("aria-label", "메뉴 열기");
  const menuIcon = document.createElement("span");
  menuIcon.className = "material-symbols-outlined text-[22px]";
  menuIcon.textContent = "menu";
  menuBtn.appendChild(menuIcon);
  menuBtn.addEventListener("click", () => toggleSidebar());
  left.appendChild(menuBtn);

  /** 지금 로그인한 방식. 관리자 계정이면 계정 이름을 함께 보인다. */
  const envBadge = document.createElement("span");
  envBadge.className = "px-2 py-0.5 bg-primary/10 text-primary border border-primary/20 text-[10px] font-mono tracking-widest font-bold rounded-sm";
  envBadge.textContent = state.userSession
    ? `ADMIN${state.currentUser?.username ? " · " + state.currentUser.username : ""}`
    : "MASTER KEY";
  envBadge.title = state.userSession ? "관리자 계정으로 로그인" : "마스터 키로 로그인";
  left.appendChild(envBadge);

  /** /stats healthFlags 실측 기반 상태 표시. stats 미로드 시 -- */
  const flags   = state.stats?.healthFlags ?? null;
  const healthy = Array.isArray(flags) && flags.length === 0;
  const healthDot = document.createElement("div");
  healthDot.className = "flex items-center gap-2";
  const dot = document.createElement("div");
  dot.className = "w-1.5 h-1.5 rounded-full " + (flags == null ? "bg-slate-600" : healthy ? "bg-tertiary" : "bg-error");
  healthDot.appendChild(dot);
  const healthText = document.createElement("span");
  healthText.className = "text-xs font-mono text-slate-400 uppercase tracking-tighter";
  healthText.textContent = flags == null
    ? "HEALTH: --"
    : healthy ? "HEALTH: OK" : `HEALTH: ${flags.length} FLAG${flags.length > 1 ? "S" : ""}`;
  if (!healthy && Array.isArray(flags) && flags.length > 0) healthText.title = flags.join(", ");
  healthDot.appendChild(healthText);
  left.appendChild(healthDot);

  const sep = document.createElement("div");
  sep.className = "h-4 w-px bg-slate-800";
  left.appendChild(sep);

  const syncText = document.createElement("span");
  syncText.className = "text-[10px] font-mono text-slate-500 uppercase";
  syncText.textContent = "SYNCED: " + (state.lastUpdated ? relativeTime(state.lastUpdated) : "--");
  left.appendChild(syncText);

  el.appendChild(left);

  /* Right: actions */
  const right = document.createElement("div");
  right.className = "flex items-center gap-4";

  const refreshBtn = document.createElement("button");
  refreshBtn.className = "text-slate-400 hover:text-primary transition-all";
  const refreshIcon = document.createElement("span");
  refreshIcon.className = "material-symbols-outlined";
  refreshIcon.textContent = "refresh";
  refreshBtn.appendChild(refreshIcon);
  refreshBtn.title = "현재 화면 새로고침";
  refreshBtn.addEventListener("click", async () => {
    renderView();
    const res = await loadStats();
    if (res.ok) renderCommandBar();
  });
  right.appendChild(refreshBtn);

  const divider = document.createElement("div");
  divider.className = "h-8 w-px bg-white/10";
  right.appendChild(divider);

  const userIcon = document.createElement("span");
  userIcon.className = "material-symbols-outlined text-slate-400 text-3xl";
  userIcon.textContent = "account_circle";
  right.appendChild(userIcon);

  el.appendChild(right);
}
