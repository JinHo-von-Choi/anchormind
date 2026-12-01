/**
 * 벡터 검색(searchBySemantic) 지표
 *
 * 작성자: 최진호
 * 작성일: 2026-12-02
 *
 *   memento_semantic_query_duration_seconds{topic, keys}  벡터 검색 질의 한 번의 시간
 *   memento_semantic_query_failed_total{topic, keys, reason}  실패한 벡터 검색 질의 수
 *     reason: timeout(문장 시간 상한, 57014), error(그 밖의 오류)
 *
 * 라벨은 질의 모양이다. topic은 topic 조건 유무(yes, no), keys는 키 조건의 키 수(none, one, many)다.
 * 키 조건이 없으면 마스터 키 질의이고, 키가 여럿이면 그룹 권한 질의다.
 */

import promClient   from "prom-client";
import { register } from "../../metrics.js";

const LABELS = ["topic", "keys"];

export const semanticQueryDuration = new promClient.Histogram({
  name      : "memento_semantic_query_duration_seconds",
  help      : "벡터 검색 질의 한 번의 시간(topic: yes, no / keys: none, one, many)",
  labelNames: LABELS,
  buckets   : [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers : [register]
});

export const semanticQueryFailedTotal = new promClient.Counter({
  name      : "memento_semantic_query_failed_total",
  help      : "실패한 벡터 검색 질의 수(reason: timeout, error)",
  labelNames: [...LABELS, "reason"],
  registers : [register]
});

/**
 * 질의 모양을 라벨로 바꾼다.
 *
 * @param {boolean} hasTopic
 * @param {string|string[]|null|undefined} keyId
 * @returns {{topic: "yes"|"no", keys: "none"|"one"|"many"}}
 */
function shapeLabels(hasTopic, keyId) {
  const count = keyId == null ? 0 : (Array.isArray(keyId) ? keyId.length : 1);
  return { topic: hasTopic ? "yes" : "no", keys: count === 0 ? "none" : count === 1 ? "one" : "many" };
}

/**
 * 벡터 검색 질의 한 번을 기록한다. 실패면 error를 넘긴다.
 *
 * @param {number} durationMs
 * @param {boolean} hasTopic
 * @param {string|string[]|null|undefined} keyId
 * @param {{code?: string}|null} [error]
 */
export function recordSemanticQuery(durationMs, hasTopic, keyId, error = null) {
  const labels = shapeLabels(hasTopic, keyId);
  semanticQueryDuration.observe(labels, durationMs / 1000);
  if (error) semanticQueryFailedTotal.inc({ ...labels, reason: error.code === "57014" ? "timeout" : "error" });
}
