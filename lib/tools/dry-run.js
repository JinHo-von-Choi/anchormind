/**
 * dryRun 인자 판정과 거부 응답
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { rejectedInput } from "./tool-error.js";

/** dryRun을 지원하지 않는 도구가 dryRun 요청으로 볼 값인가. 없거나 false만 실제 실행으로 본다. */
export function requestsDryRun(args) {
  return args.dryRun !== undefined && args.dryRun !== false;
}

/**
 * dryRun을 지원하는 도구(remember, amend, link, forget)의 dryRun 값이 boolean이 아닌가.
 * 처리기는 true일 때만 미리보므로, 인자 검증이 warn·off인 서버에서 "true" 같은 값이 들어오면
 * 실제로 쓰면서 미리보기로 취급될 수 있다. 검증 모드와 관계없이 거부한다.
 */
export function invalidDryRun(args) {
  return args.dryRun !== undefined && typeof args.dryRun !== "boolean";
}

export const invalidDryRunResponse = () => rejectedInput("dryRun must be a boolean", "dryRun", "type", { expected: "boolean" });

/** 미리보기가 없는 도구에 dryRun을 준 호출의 거부 응답 */
export const noDryRunResponse = tool => rejectedInput(`${tool} does not support dryRun`, "dryRun", "dry_run_unsupported");
