/**
 * Memento MCP Admin Console — 자동 갱신 표시와 제어
 *
 * 작성자: 최진호
 * 작성일: 2026-10-28
 *
 * 주기마다 run을 부르고, 갱신 주기와 마지막 갱신 시각, 일시정지 버튼을 보여 주는 요소를 만든다.
 * 브라우저 탭이 가려져 있으면 부르지 않고, 탭으로 돌아오면 바로 한 번 부른다.
 * 화면을 떠날 때 stop()을 불러 타이머와 이벤트를 해제한다.
 */

/** 기본 갱신 주기(ms) */
export const AUTO_REFRESH_MS = 30000;

/**
 * 자동 갱신 문구.
 *
 * @param {{ paused: boolean, intervalMs: number, lastAt: number|null }} s
 * @returns {string}
 */
export function autoRefreshLabel({ paused, intervalMs, lastAt, failed = false }) {
  if (paused) return "자동 갱신 일시정지";
  const base = `자동 갱신 ${Math.round(intervalMs / 1000)}초`;
  const at   = lastAt
    ? new Date(lastAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : null;
  if (failed) return at ? `${base} · 갱신 실패, 마지막 성공 ${at}` : `${base} · 갱신 실패`;
  return at ? `${base} · 마지막 갱신 ${at}` : base;
}

/**
 * 자동 갱신을 시작한다.
 *
 * @param {Function} run - 갱신 함수
 * @param {{ intervalMs?: number }} [options]
 * @returns {{ element: HTMLElement, refresh: () => Promise<void>, markUpdated: (at?: number) => void, stop: () => void, isPaused: () => boolean }}
 */
export function createAutoRefresh(run, { intervalMs = AUTO_REFRESH_MS } = {}) {
  let paused = false;
  let lastAt = null;
  let failed = false;
  let inFlight = null;
  let pendingManual = null;
  let stopped = false;

  async function runOnce() {
    if (stopped) return;
    const work = Promise.resolve().then(run);
    inFlight = work;
    try {
      await work;
    } finally {
      inFlight = null;
    }
  }

  function refresh() {
    if (!inFlight) return runOnce();
    pendingManual ??= inFlight.then(runManual, runManual);
    return pendingManual;
  }

  function runManual() {
    pendingManual = null;
    return runOnce();
  }

  const refreshInBackground = () => {
    if (!inFlight) runOnce().catch(error => console.error("자동 갱신 실패", error));
  };

  const element = document.createElement("div");
  element.className = "flex items-center gap-2 text-[10px] font-mono text-slate-500";
  element.dataset.autoRefresh = "true";

  const label = document.createElement("span");
  element.appendChild(label);

  const toggle = document.createElement("button");
  toggle.type      = "button";
  toggle.className = "btn px-2 py-1 text-[10px]";
  element.appendChild(toggle);

  function paint() {
    label.textContent  = autoRefreshLabel({ paused, intervalMs, lastAt, failed });
    element.classList?.toggle("text-error", failed && !paused);
    toggle.textContent = paused ? "재개" : "일시정지";
    toggle.setAttribute?.("aria-pressed", String(paused));
  }

  const visible = () => typeof document.visibilityState !== "string" || document.visibilityState !== "hidden";
  const timer   = setInterval(() => {
    if (!paused && visible()) refreshInBackground();
  }, intervalMs);
  const onVisibility = () => {
    if (!paused && document.visibilityState === "visible") refreshInBackground();
  };
  document.addEventListener("visibilitychange", onVisibility);

  toggle.addEventListener("click", () => {
    paused = !paused;
    paint();
    if (!paused) refreshInBackground();
  });
  paint();

  return {
    element,
    refresh,
    markUpdated(at = Date.now()) {
      lastAt = at;
      failed = false;
      paint();
    },
    /** 갱신이 실패했음을 표시한다. 마지막 성공 시각은 그대로 둔다. */
    markFailed() {
      failed = true;
      paint();
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    },
    isPaused: () => paused
  };
}
