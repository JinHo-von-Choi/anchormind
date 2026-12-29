/**
 * Memento MCP Server 진입점
 *
 * 관리자 화면에서 저장한 설정을 환경에 얹은 뒤 서버 본체(lib/server-main.js)를 불러온다. 설정 모듈은 불러오는
 * 순간 환경 변수를 읽으므로 본체는 정적 import로 가져올 수 없다. 나란히 적은 import는 앞 모듈의 비동기 작업을
 * 기다리지 않는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-01-30
 * 수정일: 2026-12-29
 */

import "./lib/settings/boot-env.js";
import "./lib/env-file-load.js";
import { loadSettingsForServer } from "./lib/settings/boot.js";
import { startupFailed } from "./lib/settings/startup.js";

await loadSettingsForServer();

try {
  await import("./lib/server-main.js");
} catch (err) {
  console.error("[Startup] 서버를 시작하지 못했다:", err);
  await startupFailed(1, String(err?.message ?? err));
}
