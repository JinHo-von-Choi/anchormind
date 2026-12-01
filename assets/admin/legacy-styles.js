/**
 * 관리자 콘솔의 옛 스타일 경로
 *
 * 작성자: 최진호
 * 작성일: 2026-11-30
 *
 * 컴파일된 CSS(admin-utilities.css)를 읽지 못하면 Tailwind 브라우저 런타임으로 스타일을 그린다.
 * 인라인 스크립트 없이 CSP를 지키려고 정적 모듈로 둔다. 불러오는 주소의 mode로 동작을 고른다.
 *   - mode=legacy:   MEMENTO_ADMIN_LEGACY_ASSETS=true. 런타임이 이미 들어와 있으므로 테마만 적용한다.
 *   - mode=fallback: 페이지를 다 불러온 뒤 컴파일된 CSS가 없으면 런타임을 불러와 테마를 적용한다.
 */

import theme from "./tailwind-theme.js";

const TAILWIND_RUNTIME = new URL("./vendor/tailwindcss-3.4.17.js", import.meta.url).href;
const MODE             = new URL(import.meta.url).searchParams.get("mode");

/** 런타임이 있으면 테마를 적용한다. */
function applyTheme() {
  if (window.tailwind) window.tailwind.config = theme;
}

/** Tailwind 브라우저 런타임을 한 번만 불러오고 테마를 적용한다. */
function loadRuntime() {
  if (document.querySelector("script[data-legacy-tailwind]")) return;
  const script = document.createElement("script");
  script.src = TAILWIND_RUNTIME;
  script.dataset.legacyTailwind = "";
  script.addEventListener("load", applyTheme);
  document.head.appendChild(script);
}

/** 컴파일된 CSS를 읽지 못했으면 런타임으로 대신한다. load 이벤트 뒤에는 실패한 스타일시트의 sheet가 null이다. */
function fallbackWhenMissing() {
  const link = document.getElementById("admin-utilities-css");
  if (link && !link.sheet) loadRuntime();
}

if (MODE === "legacy") {
  applyTheme();
} else if (document.readyState === "complete") {
  fallbackWhenMissing();
} else {
  window.addEventListener("load", fallbackWhenMissing, { once: true });
}
