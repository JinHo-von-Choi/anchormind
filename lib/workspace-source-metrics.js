/**
 * 호출의 workspace를 정한 곳 지표
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 *   arg     요청 인자
 *   session 세션에 묶인 값
 *   default 키 기본 workspace
 *   none    정해진 값이 없어 전역으로 처리했다
 */

import promClient   from "prom-client";
import { register } from "./metrics.js";

export const workspaceSourceTotal = new promClient.Counter({
  name      : "memento_workspace_source_total",
  help      : "workspace를 받는 도구 호출에서 workspace를 정한 곳별 호출 수",
  labelNames: ["source"],
  registers : [register]
});

/** @param {"arg"|"session"|"default"|"none"} source */
export function recordWorkspaceSource(source) {
  workspaceSourceTotal.inc({ source });
}
