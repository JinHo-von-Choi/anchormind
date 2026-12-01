/**
 * 지표 모듈 설정
 *
 * 작성자: 최진호
 * 작성일: 2026-12-01
 *
 * lib/metrics.js는 거의 모든 모듈이 불러오는 말단 모듈이라 lib/config.js에 기대지 않고 이 파일에서 읽는다.
 */

import { readMetricsDefault } from "../lib/env-parse.js";

/**
 * Prometheus 기본 지표(프로세스, GC 등) 수집 여부. 부를 때의 MEMENTO_METRICS_DEFAULT를 읽는다.
 * @returns {"on"|"off"}
 */
export function metricsDefaultMode() {
  return readMetricsDefault(process.env);
}
