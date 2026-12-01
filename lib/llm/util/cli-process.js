/**
 * LLM CLI 프로세스 실행과 설치 확인
 *
 * 작성자: 최진호
 * 작성일: 2026-12-01
 *
 * CLI 실행기(runners/*)는 실행 파일 이름, 인자, 환경, 출력 해석만 정하고
 * 실행, 시간 제한, 종료, 출력 수집은 runCliProcess가 맡는다.
 */

import { execFile, spawn } from "node:child_process";
import {
  clampAvailabilityTimeoutMs,
  shouldCacheAvailabilityFailure
} from "./availability-timeout.js";

/** 설치 확인 결과를 다시 쓰는 시간. CLI를 새로 설치하거나 지워도 이 시간이 지나면 반영된다. */
export const CLI_AVAILABILITY_TTL_MS = 5 * 60 * 1000;

/** command → { value, expiresAt } */
const _availability = new Map();

/**
 * CLI 실행 파일이 PATH에 있는지 확인한다. 결과는 5분 동안 캐시한다.
 * 짧은 시간 제한으로 확인하다 실패한 결과는 캐시하지 않는다(느린 환경에서 미설치로 굳지 않도록).
 *
 * @param {string} command
 * @param {number|null} [timeoutMs]
 * @returns {Promise<boolean>}
 */
export async function isCliInstalled(command, timeoutMs = null) {
  const cached = _availability.get(command);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const limit = clampAvailabilityTimeoutMs(timeoutMs);
  const found = await new Promise((resolve) => {
    execFile("which", [command], { timeout: limit }, (err) => resolve(!err));
  });
  if (found || shouldCacheAvailabilityFailure(limit)) {
    _availability.set(command, { value: found, expiresAt: Date.now() + CLI_AVAILABILITY_TTL_MS });
  }
  return found;
}

/** 시험에서 캐시를 비운다. */
export function _resetCliAvailability() {
  _availability.clear();
}

/** 종료 코드 오류에 붙일 내용: stderr. */
export const stderrDetail = ({ stderr }) => stderr.trim();

/** 종료 코드 오류에 붙일 내용: stderr가 비면 stdout, 앞 1000자. */
export const stderrOrStdoutDetail = ({ stdout, stderr }) => (stderr || stdout).trim().slice(0, 1000);

/**
 * CLI를 실행하고 종료를 기다린다. 종료 코드가 0이면 { stdout, stderr }를 돌려준다.
 * 시간이 넘으면 SIGTERM을 보내고 거부한다.
 *
 * @param {object}   spec
 * @param {string}   spec.command          - 실행 파일 이름
 * @param {string}   spec.label            - 오류 메시지에 쓰는 이름(예: "Codex CLI")
 * @param {string[]} spec.args
 * @param {object}   spec.env
 * @param {string}   [spec.cwd]
 * @param {string|null} [spec.stdin]       - null이면 stdin을 닫은 채 실행한다. 문자열이면 써 넣고 닫는다(빈 문자열은 바로 닫는다).
 * @param {number}   spec.timeoutMs
 * @param {(out: {stdout: string, stderr: string}) => string} [spec.exitDetail] - 비정상 종료 메시지에 붙일 내용
 * @returns {Promise<{ stdout: string, stderr: string }>}
 */
export function runCliProcess({ command, label, args, env, cwd, stdin = null, timeoutMs, exitDetail = stderrDetail }) {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, {
      env,
      cwd,
      stdio: [stdin === null ? "ignore" : "pipe", "pipe", "pipe"]
    });

    let stdout  = "";
    let stderr  = "";
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      proc.kill("SIGTERM");
      settle(reject, new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stdout.on("data", (data) => { stdout += data.toString(); });
    proc.stderr.on("data", (data) => { stderr += data.toString(); });

    proc.on("close", (code) => {
      if (code !== 0) settle(reject, new Error(`${label} exited with code ${code}: ${exitDetail({ stdout, stderr })}`));
      else settle(resolve, { stdout, stderr });
    });

    proc.on("error", (err) => settle(reject, new Error(`${label} spawn error: ${err.message}`)));

    if (stdin !== null) {
      /** 프로세스가 먼저 끝나 stdin이 닫히면 EPIPE가 난다. 결과는 close와 error 이벤트가 정한다. */
      proc.stdin.on("error", () => {});
      if (stdin) proc.stdin.write(stdin, "utf8");
      proc.stdin.end();
    }
  });
}
