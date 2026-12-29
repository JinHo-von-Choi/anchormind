/**
 * 새 설정으로 기동한 결과 판정
 *
 * 재시작을 기다리던 설정을 적용해 기동하면, 준비가 끝날 때 그 묶음을 정상으로 표시한다. 기동 오류가 나거나
 * 60초 안에 준비되지 않으면 이전 값으로 되돌리고 다시 실행한다. 프로세스가 이 판정 전에 죽으면 다음 기동이
 * 남은 표시를 보고 되돌린다(store.js claimForStart).
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { needsConfirm } from "../../config/settings.js";
import { baseEnv } from "./overlay.js";
import { withSettingsClient } from "./connect.js";
import { failStarted, settleStarted } from "./store.js";
import { canReexec, reexec } from "./restart.js";

/** 새 설정으로 기동한 서버가 준비를 마쳐야 하는 시간 */
export const READY_LIMIT_MS = 60_000;
const RETRY_MS = 10_000;

let applying = [];
let timer    = null;
let settling = false;

/** @returns {boolean} 새 설정으로 기동하는 중인지 */
export const startingWithNewSettings = () => applying.length > 0;

function arm(ms, message) {
  timer = setTimeout(() => { void startupFailed(1, message); }, ms);
}

/**
 * 이번 기동에서 적용하는 묶음을 알린다. 없으면 아무것도 하지 않는다.
 *
 * @param {number[]} ids
 */
export function beginStartup(ids) {
  applying = ids;
  if (ids.length > 0) arm(READY_LIMIT_MS, "60초 안에 준비를 마치지 못했다");
}

/** 준비가 끝났다. 적용한 묶음을 정상 또는 확인 대기로 바꾼다. */
export async function startupReady() {
  if (!startingWithNewSettings() || settling) return;
  settling = true;
  clearTimeout(timer);
  try {
    await withSettingsClient(baseEnv(), (db) => settleStarted(db, applying, needsConfirm));
    applying = [];
  } catch (err) {
    console.error(`[Settings] 적용한 설정을 기록하지 못했다. 10초 뒤 다시 시도한다: ${err.message}`);
    timer = setTimeout(() => { void startupReady(); }, RETRY_MS);
  } finally {
    settling = false;
  }
}

/**
 * 기동에 실패했다. 새 설정을 적용한 기동이면 이전 값으로 되돌려 다시 실행하고, 아니면 프로세스를 끝낸다.
 *
 * @param {number} exitCode
 * @param {string} message 화면에 보일 원인
 */
export async function startupFailed(exitCode, message) {
  if (!startingWithNewSettings()) {
    process.exit(exitCode);
  }
  if (settling) return;
  settling = true;
  clearTimeout(timer);
  const revisions = applying.join(", ");
  try {
    await withSettingsClient(baseEnv(), (db) => failStarted(db, applying, message));
  } catch (err) {
    /** DB에 닿지 못해 준비가 늦어진 것이면 설정 탓이 아닐 수 있다. 되돌릴 수 있을 때까지 다시 시도한다. */
    console.error(`[Settings] 이전 설정으로 되돌리지 못했다. 10초 뒤 다시 시도한다: ${err.message}`);
    settling = false;
    arm(RETRY_MS, message);
    return;
  }
  console.error(`[Settings] 변경 ${revisions}번으로 기동하지 못해 이전 설정으로 되돌리고 다시 시작한다: ${message}`);
  if (canReexec) reexec();
  process.exit(exitCode || 1);
}
