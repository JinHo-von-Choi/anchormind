/**
 * PolicyRules — 저장 품질 규칙
 *
 * 작성자: 최진호
 * 작성일: 2026-04-15
 * 수정일: 2026-12-30 (본문의 낱말로 품질을 짐작하던 규칙 세 개를 뺌)
 *
 * 값으로 확인할 수 있는 규칙만 본다. 본문이 이유나 해결 방법을 담았는지는 낱말로 가려지지 않아, 멀쩡한 기억에 붙은
 * 경고를 따라 본문을 다시 쓰다가 사실이 빠질 수 있다. 위반은 validation_warnings에 남고 저장은 막지 않는다
 * (symbolic_hard_gate를 켠 키는 막는다).
 *
 *   caseIdHasResolutionStatus  호출자가 case_id를 준 파편은 resolution_status가 있어야 한다
 *   fragmentHasWorkspace       workspace를 정하지 못한 파편. 빈 문자열로 전역을 밝힌 저장은 해당하지 않는다
 */

import { RESOLUTION_STATUSES } from "../memory/resolutionStatus.js";

const lacksResolutionStatus = (fragment, caseAssigned) => Boolean(fragment.case_id) && !caseAssigned && !fragment.resolution_status;
const lacksWorkspace        = fragment => !fragment.workspace && fragment.workspace_source !== "explicit";

export class PolicyRules {
  /**
   * 파편에 규칙을 적용해 위반 목록을 돌려준다.
   *
   * @param {Object} fragment
   *   - case_id            {string|null|undefined}
   *   - resolution_status  {string|null|undefined}
   *   - workspace_source   {string|undefined} explicit이면 호출이 workspace를 밝혔다
   * @param {{ caseAssigned?: boolean }} [opts] caseAssigned면 case_id를 서버가 붙였다
   * @returns {Array<{ rule: string, severity: string, detail: string, ruleVersion: string }>}
   */
  check(fragment, { caseAssigned = false } = {}) {
    const violations  = [];
    const ruleVersion = "v1";

    if (!fragment || typeof fragment !== "object") return violations;

    if (lacksResolutionStatus(fragment, caseAssigned)) {
      violations.push({
        rule    : "caseIdHasResolutionStatus",
        severity: "medium",
        detail  : `case_id requires resolution_status (${RESOLUTION_STATUSES.join("|")})`,
        ruleVersion
      });
    }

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
