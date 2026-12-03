/**
 * Proactive Recall Gate Rules v1
 *
 * 작성자: 최진호
 * 작성일: 2026-04-15
 * 수정일: 2026-05-19
 *
 * 목적: RememberPostProcessor._proactiveRecall 이 overlap >= keywordOverlapMin 로 related
 *       링크 생성을 결정한 뒤, 실제 link 생성 직전에 symbolic 게이트를 통과시킨다.
 *       충돌/격리/cohort 불일치/workspace 불일치/caseId 정책 위반 시 차단한다.
 *
 * 차단 기준:
 *  1. polarity_conflict  : target fragment 에 positive↔negative 대립 claim 존재
 *  2. quarantine         : target 이 quarantine 상태 (caller 가 precomputed flag 주입)
 *  3. cohort_mismatch    : source.case_id 와 target.case_id 가 상이 (case 레벨 격리)
 *  4. workspace_mismatch : 다른 workspace 파편 간 자동 링크 차단 (requireSameWorkspace=true)
 *  5. case_policy        : caseIdPolicy 정책 위반 (both-required/strict-or-adjacent)
 *
 * 반환:
 *  { allowed: boolean, reason: string, ruleVersion: 'v1' }
 *
 * 설계 원칙:
 *  - 순수 함수. 외부 I/O 는 deps.detector 를 통해서만.
 *  - detector 호출 실패 시 fail-open (allowed=true) — 신경 경로 fallback 보존.
 *  - config 오프 상태에서는 caller 가 이 함수를 호출하지 않아야 함. 여기서는 그 판단 없음.
 */

import { noteIgnoredError } from "../../../ignored-errors.js";

const RULE_VERSION = "v1";

/**
 * @typedef {Object} GateInput
 * @property {{ id: string, case_id?: string|null }} source
 * @property {{ id: string, case_id?: string|null, quarantine_state?: string|null }} target
 * @property {string|null} [keyId]
 */

/** 지금 판정이 읽는 값. 파편의 열 이름은 workspace라서 workspace_id는 실행 중에 늘 비어 있다. */
const CURRENT_FIELDS = {
  workspace      : (fragment) => fragment?.workspace_id,
  sourceCreatedAt: (source) => source?.created_at
};

/** 비교용 판정이 읽는 값. 파편의 실제 열을 읽고, 막 저장한 원본은 지금을 저장 시각으로 본다. */
const PROPOSED_FIELDS = {
  workspace      : (fragment) => fragment?.workspace,
  sourceCreatedAt: (source) => source?.created_at ?? new Date()
};

const bothSet = (a, b) => Boolean(a && b);

/** 한쪽에 case_id가 없을 때의 인접 조건: sessionId 동일 OR adjacencyWindowMs 내 OR workspace 동일 */
function isAdjacent(source, target, config, fields) {
  if (bothSet(source?.session_id, target.session_id) && source.session_id === target.session_id) return true;

  const srcWs = fields.workspace(source);
  const tgtWs = fields.workspace(target);
  if (bothSet(srcWs, tgtWs) && srcWs === tgtWs) return true;

  const srcAt = fields.sourceCreatedAt(source);
  if (!bothSet(srcAt, target.created_at)) return false;
  const diff  = Math.abs(new Date(srcAt).getTime() - new Date(target.created_at).getTime());
  return diff <= (config.adjacencyWindowMs ?? 86400000);
}

/** caseIdPolicy를 어기는지. loose는 추가 검사 없이 통과한다. */
function violatesCasePolicy(source, target, config, fields) {
  const policy     = config.caseIdPolicy ?? "strict-or-adjacent";
  const eitherNull = source?.case_id == null || target.case_id == null;
  if (policy === "both-required") return eitherNull || source.case_id !== target.case_id;
  return policy === "strict-or-adjacent" && eitherNull && !isAdjacent(source, target, config, fields);
}

/**
 * 충돌 조회를 뺀 규칙을 차례로 본다.
 *
 * @param {{ source: Object, target: Object }} input
 * @param {Object|undefined} config - MEMORY_CONFIG.proactiveRecall
 * @param {typeof CURRENT_FIELDS} fields
 * @returns {string|null} 막는 사유. 막지 않으면 null
 */
function scopeBlockReason({ source, target }, config, fields) {
  /** 2) quarantine 체크: target 에 이미 quarantine flag 가 주입되어 있으면 차단 */
  if (target.quarantine_state && target.quarantine_state !== "released") return "quarantine";

  /** 3) cohort (case_id) 체크: 양쪽 모두 case_id 가 있고 서로 다르면 차단 */
  if (bothSet(source?.case_id, target.case_id) && source.case_id !== target.case_id) return "cohort_mismatch";

  if (!config) return null;

  /** 4) workspace 일치 체크: 양쪽 모두 workspace가 지정되어 있고 서로 다르면 차단 */
  const srcWs = fields.workspace(source);
  const tgtWs = fields.workspace(target);
  if (config.requireSameWorkspace && bothSet(srcWs, tgtWs) && srcWs !== tgtWs) return "workspace_mismatch";

  /** 5) caseId 정책 체크 */
  return violatesCasePolicy(source, target, config, fields) ? "case_policy" : null;
}

/**
 * 지금 규칙의 판정과, 실제 열을 읽는 비교용 판정을 함께 낸다. 링크를 정하는 것은 current뿐이다.
 * 충돌 조회는 한 번만 하고 두 판정이 같이 쓴다.
 *
 * @param {GateInput} input
 * @param {{ detector?: import('../../ClaimConflictDetector.js').ClaimConflictDetector, proactiveConfig?: Object }} deps
 * @returns {Promise<{ current: Object, proposed: Object }>}
 */
export async function compareProactiveGate(input, deps) {
  const { source, target, keyId = null } = input || {};
  const detector = deps && deps.detector;
  const verdict  = (reason) => ({ allowed: reason === null, reason: reason ?? "ok", ruleVersion: RULE_VERSION });

  if (!target || !target.id) {
    return { current: verdict("invalid_target"), proposed: verdict("invalid_target") };
  }

  let current  = scopeBlockReason({ source, target }, deps && deps.proactiveConfig, CURRENT_FIELDS);
  let proposed = scopeBlockReason({ source, target }, deps && deps.proactiveConfig, PROPOSED_FIELDS);

  /** 1) polarity conflict 체크 (마지막: 가장 비싼 I/O) */
  if (detector && (current === null || proposed === null)) {
    try {
      const result = await detector.detectPolarityConflicts(target.id, keyId);
      if (result && Array.isArray(result.conflicts) && result.conflicts.length > 0) {
        current  ??= "polarity_conflict";
        proposed ??= "polarity_conflict";
      }
    } catch (err) {
      noteIgnoredError("symbolic.proactive_gate", err);
      /** fail-open: detector 오류 시 기본 경로 유지 */
    }
  }

  return { current: verdict(current), proposed: verdict(proposed) };
}

/**
 * @param {GateInput} input
 * @param {{ detector: import('../../ClaimConflictDetector.js').ClaimConflictDetector }} deps
 * @returns {Promise<{ allowed: boolean, reason: string, ruleVersion: string }>}
 */
export async function evaluateProactiveGate(input, deps) {
  return (await compareProactiveGate(input, deps)).current;
}

export { RULE_VERSION as PROACTIVE_GATE_RULE_VERSION };
