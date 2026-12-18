/**
 * Memento MCP Admin Console — UI 컴포넌트 (Toast / Modal)
 *
 * 작성자: 최진호
 * 작성일: 2026-04-07
 *
 * DOM만 조작하며 state/api 의존성 없음.
 */

/**
 * 토스트 메시지를 화면 하단에 표시한다.
 *
 * @param {string} message - 표시할 메시지
 * @param {string} type    - CSS 클래스 ("info" | "success" | "error" 등)
 */
export function showToast(message, type = "info") {
  const root = document.getElementById("toast-root");
  if (!root) return;

  /** 화면 낭독기가 읽게 한다. 오류는 바로, 나머지는 하던 낭독이 끝난 뒤 읽는다. */
  root.setAttribute("aria-live", type === "error" ? "assertive" : "polite");
  const el = document.createElement("div");
  el.className = "toast " + type;
  el.setAttribute("role", type === "error" ? "alert" : "status");
  el.textContent = message;
  root.appendChild(el);

  setTimeout(() => {
    el.classList.add("fade-out");
    el.addEventListener("animationend", () => el.remove());
  }, 3000);
}

/**
 * 모달 다이얼로그를 표시한다.
 *
 * @param {string}      title   - 모달 제목
 * @param {Node|string} bodyEl  - 본문 (DOM 노드 또는 텍스트 문자열)
 * @param {Array}       actions - 버튼 정의 배열 [{ label, cls, handler }]
 * @param {{ wide?: boolean, cancelLabel?: string }} [opts] wide는 표와 목록이 들어가는 넓은 창
 */
export function showModal(title, bodyEl, actions, { wide = false, cancelLabel = "CANCEL" } = {}) {
  const root = document.getElementById("modal-root");
  if (!root) return;

  releaseModal();
  root.textContent = "";

  const card = document.createElement("div");
  card.className = wide ? "modal-card modal-wide" : "modal-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-labelledby", "modal-title");
  card.tabIndex = -1;

  const titleEl = document.createElement("div");
  titleEl.className = "modal-title";
  titleEl.id = "modal-title";
  titleEl.textContent = title;
  card.appendChild(titleEl);

  const bodyWrap = document.createElement("div");
  bodyWrap.className = "modal-body";
  if (typeof bodyEl === "string") {
    bodyWrap.appendChild(buildSafeHtml(bodyEl));
  } else if (bodyEl instanceof Node) {
    bodyWrap.appendChild(bodyEl);
  }
  card.appendChild(bodyWrap);

  const actionsWrap = document.createElement("div");
  actionsWrap.className = "modal-actions";

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "btn";
  cancelBtn.textContent = cancelLabel;
  cancelBtn.addEventListener("click", closeModal);
  actionsWrap.appendChild(cancelBtn);

  if (actions && actions.length) {
    actions.forEach(a => {
      const btn = document.createElement("button");
      btn.className = "btn " + (a.cls || "");
      btn.textContent = a.label;
      if (a.handler) btn.addEventListener("click", a.handler);
      actionsWrap.appendChild(btn);
    });
  }

  card.appendChild(actionsWrap);
  root.appendChild(card);
  root.classList.add("visible");

  /** 열기 전 포커스를 기억했다가 닫을 때 돌려준다. Esc로 닫고, Tab은 모달 안에서만 돈다. */
  const active     = document.activeElement;
  modalReturnFocus = typeof active?.focus === "function" ? active : null;
  modalKeyHandler  = (e) => onModalKey(e, card);
  document.addEventListener?.("keydown", modalKeyHandler);
  (firstFocusable(card) ?? card).focus?.();
}

/** 열린 모달의 키 처리기와 닫은 뒤 돌려줄 포커스 */
let modalKeyHandler  = null;
let modalReturnFocus = null;

const FOCUSABLE = "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

function focusables(card) {
  if (typeof card.querySelectorAll !== "function") return [];
  /** 숨긴 요소(offsetParent가 null)는 건너뛴다 */
  return [...card.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null);
}

function firstFocusable(card) {
  const body = card.querySelector(".modal-body");
  return (body && focusables(body)[0]) ?? focusables(card)[0] ?? null;
}

function onModalKey(e, card) {
  if (e.key === "Escape") {
    e.preventDefault();
    closeModal();
    return;
  }
  if (e.key !== "Tab") return;
  const items = focusables(card);
  if (items.length === 0) {
    e.preventDefault();
    card.focus();
    return;
  }
  const first = items[0];
  const last  = items[items.length - 1];
  if (e.shiftKey && (document.activeElement === first || !card.contains(document.activeElement))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (document.activeElement === last || !card.contains(document.activeElement))) {
    e.preventDefault();
    first.focus();
  }
}

/** 키 처리기를 떼고, 돌려줄 포커스를 꺼낸다 */
function releaseModal() {
  if (modalKeyHandler) document.removeEventListener?.("keydown", modalKeyHandler);
  modalKeyHandler = null;
  const target = modalReturnFocus;
  modalReturnFocus = null;
  return target;
}

/** 모달 다이얼로그를 닫는다. 열기 전 포커스가 있던 곳으로 돌아간다. */
export function closeModal() {
  const root = document.getElementById("modal-root");
  if (root) {
    root.classList.remove("visible");
    root.textContent = "";
  }
  const target = releaseModal();
  if (target?.isConnected) target.focus?.();
}

/**
 * 텍스트를 XSS-safe span 엘리먼트로 감싸 반환한다.
 *
 * @param  {string} text - 표시할 텍스트
 * @returns {HTMLSpanElement}
 */
export function buildSafeHtml(text) {
  const span = document.createElement("span");
  span.textContent = text;
  return span;
}
