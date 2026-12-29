/**
 * RecallWarnings - 파편 메타의 경고를 응답 필드로 옮긴다
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

/**
 * stale 표시는 stale_warning, 다른 작업 공간 fact 표시는 workspace_warning, 다른 장비에서 저장한 fact 표시는
 * device_warning이다.
 *
 * @param {Object|undefined} metadata
 * @returns {Object}
 */
export function recallWarningFields(metadata) {
  if (!metadata) return {};
  const out = {};
  if (metadata.stale) out.stale_warning = metadata.warning;
  if (metadata.workspace_warning) out.workspace_warning = metadata.workspace_warning;
  if (metadata.device_warning) out.device_warning = metadata.device_warning;
  return out;
}
