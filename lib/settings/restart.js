/**
 * 서버 다시 실행
 *
 * 종료 절차를 마친 뒤 같은 프로세스 번호로 서버를 다시 실행한다. 감시 프로그램(systemd, Docker)이 없어도
 * 다시 뜨고, 있으면 프로세스가 끝나지 않은 것으로 보인다. 처음 받은 환경 변수를 넘기므로 .env와 저장한
 * 설정은 새로 읽는다. process.execve가 없는 Windows에서는 쓸 수 없다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { nextBootEnv } from "./boot-env.js";

/** 화면에서 재시작할 수 있는 환경인지 */
export const canReexec = process.platform !== "win32" && typeof process.execve === "function";

/** 종료 절차를 거쳐 다시 실행하는 함수. 서버 본체가 등록한다. */
let gracefulRestart = null;

/** @param {() => void} restart */
export function registerRestart(restart) {
  gracefulRestart = restart;
}

/** 종료 절차를 거쳐 다시 실행한다. 서버 본체가 뜨기 전이면 false */
export function restartServer() {
  if (!gracefulRestart || !canReexec) return false;
  gracefulRestart();
  return true;
}

/** 종료 절차 없이 바로 다시 실행한다. 정상이면 돌아오지 않는다. */
export function reexec() {
  process.execve(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], nextBootEnv());
}
