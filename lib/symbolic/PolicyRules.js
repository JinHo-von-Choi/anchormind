/**
 * PolicyRules — 구조적 스키마 제약 검사 (soft gating)
 *
 * 작성자: 최진호
 * 작성일: 2026-04-15
 *
 * AutoReflect 5원칙(자기완결성 형식 검증)과 영역 분리된 구조적 제약 레이어.
 * 파편 type별로 최소 구조 무결성을 predicate 함수로 검사하여 위반 사항을
 * validation_warnings에 기록한다. store.insert를 block하지 않는다.
 *
 * 5개 predicate:
 * 1. decisionHasRationale     — decision은 linked_to 최소 2건 또는 reason/근거 텍스트 필요
 * 2. errorHasResolutionPath   — error는 원인/해결 키워드 또는 resolution_status 필요
 * 3. procedureHasStepMarkers  — procedure는 단계 표시 또는 원인·해결 표현 필요
 * 4. caseIdHasResolutionStatus— 호출자가 case_id를 준 파편은 resolution_status 필요
 * 5. fragmentHasWorkspace     — workspace를 정하지 못한 파편이면 경고. 빈 문자열로 전역을 밝힌 저장은 해당하지 않는다
 *
 * AutoReflect 원칙과 중복되지 않는 구조적 제약만 다룬다.
 * (prose 품질, 대명사 해소, 구체 엔티티 등은 AutoReflect 영역)
 */

import { RESOLUTION_STATUSES } from "../memory/resolutionStatus.js";

const STEP_MARKER_REGEX  = /(→|한\s*뒤|한\s*다음|\b1\)|\b1\.\s|\b2\.\s|\bstep\s*\d|단계|\n\s*-\s|\n\s*\*\s|\n\s*\d+\)\s)/i;
const CAUSE_FIX_REGEX    = /(원인|이유|해결|조치|복구|cause|reason|fix|resolve|root\s*cause|workaround)/i;
const RATIONALE_REGEX    = /(근거|이유|because|reason|rationale|왜냐하면|기반|때문|므로|위해|목적|사용자(가|의)?\s*(결정|지시|승인))/i;

const lacksResolutionStatus = (fragment, caseAssigned) => Boolean(fragment.case_id) && !caseAssigned && !fragment.resolution_status;
const lacksWorkspace        = fragment => !fragment.workspace && fragment.workspace_source !== "explicit";

export class PolicyRules {
  /**
   * 파편에 5개 predicate를 적용하여 위반 목록을 반환한다.
   *
   * @param {Object} fragment
   *   - type               {string}
   *   - content            {string}
   *   - linked_to          {string[]|undefined}
   *   - case_id            {string|null|undefined}
   *   - resolution_status  {string|null|undefined}
   *   - assertion_status   {string|null|undefined}
   *   - workspace_source   {string|undefined} explicit이면 호출이 workspace를 밝혔다
   * @param {{ caseAssigned?: boolean }} [opts] caseAssigned면 case_id를 서버가 붙였다
   * @returns {Array<{ rule: string, severity: string, detail: string, ruleVersion: string }>}
   */
  check(fragment, { caseAssigned = false } = {}) {
    const violations  = [];
    const ruleVersion = "v1";

    if (!fragment || typeof fragment !== "object") return violations;

    const content      = typeof fragment.content === "string" ? fragment.content : "";
    const type         = fragment.type;
    const linkedCount  = Array.isArray(fragment.linked_to) ? fragment.linked_to.length : 0;

    /** 1. decisionHasRationale — decision은 근거 필수 */
    if (type === "decision") {
      const hasRationaleText = RATIONALE_REGEX.test(content);
      if (linkedCount < 2 && !hasRationaleText) {
        violations.push({
          rule    : "decisionHasRationale",
          severity: "medium",
          detail  : "decision requires 2+ linked fragments or explicit rationale keyword",
          ruleVersion
        });
      }
    }

    /** 2. errorHasResolutionPath — error는 원인/해결 단서 또는 resolution_status */
    if (type === "error") {
      const hasKeywords        = CAUSE_FIX_REGEX.test(content);
      const hasResolutionState = Boolean(fragment.resolution_status);
      if (!hasKeywords && !hasResolutionState) {
        violations.push({
          rule    : "errorHasResolutionPath",
          severity: "low",
          detail  : "error requires cause/fix keyword or resolution_status",
          ruleVersion
        });
      }
    }

    /** 3. procedureHasStepMarkers — procedure는 단계 표시나 원인·해결 */
    if (type === "procedure" && !STEP_MARKER_REGEX.test(content) && !CAUSE_FIX_REGEX.test(content)) {
      violations.push({
        rule    : "procedureHasStepMarkers",
        severity: "low",
        detail  : "procedure should have step markers or a cause and its fix",
        ruleVersion
      });
    }

    /** 4. caseIdHasResolutionStatus — 호출자가 준 case_id는 resolution_status 동반 */
    if (lacksResolutionStatus(fragment, caseAssigned)) {
      violations.push({
        rule    : "caseIdHasResolutionStatus",
        severity: "medium",
        detail  : `case_id requires resolution_status (${RESOLUTION_STATUSES.join("|")})`,
        ruleVersion
      });
    }

    /** 5. fragmentHasWorkspace — workspace 미해석 파편 경고 */
    if (lacksWorkspace(fragment)) {
      violations.push({
        rule    : "fragmentHasWorkspace",
        severity: "low",
        detail  : "workspace could not be resolved from explicit value or key default",
        ruleVersion
      });
    }

    return violations;
  }
}
