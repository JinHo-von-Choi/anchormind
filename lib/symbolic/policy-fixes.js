/**
 * 저장 품질 규칙별 고치는 법
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 규칙에 걸린 파편은 저장된다. 응답의 validation_warnings에는 규칙 이름이, _meta.fixes에는 규칙마다 여기의 문구와 고칠
 * 파편 id가 실린다. symbolic_hard_gate를 켠 키는 저장하지 않고 같은 문구를 거부 응답의 fix로 돌려준다.
 */

/** 유형 하나의 판단 기준. type이 없거나 틀린 호출의 거부 응답과 유형 제안이 함께 쓴다. */
export const TYPE_GUIDE = Object.freeze({
  fact      : "fact: 설정값, 경로, 버전처럼 확인한 사실",
  decision  : "decision: 고른 방법과 고른 이유, 사용자가 정한 것",
  error     : "error: 오류 증상과 원인. 해결했으면 resolutionStatus=\"resolved\"를 함께 넣는다",
  preference: "preference: 사용자가 원하는 작업 방식이나 표현",
  procedure : "procedure: 해결 방법이나 순서. 원인과 해결을 함께 적는다",
  relation  : "relation: 두 대상 사이의 관계",
  episode   : "episode: 작업이 진행된 경과와 앞뒤 맥락"
});

const POLICY_FIXES = Object.freeze({
  decisionHasRationale     : "결정한 이유를 본문에 한 구절 넣으세요. 예: \"지연 시간을 줄이기 위해 캐시를 앞에 두었다\"",
  errorHasResolutionPath   : "오류의 원인이나 해결 방법을 본문에 넣으세요. 아직 모르면 resolutionStatus=\"open\"을 넣으세요.",
  procedureHasStepMarkers  : "순서를 1. 2. 처럼 번호로 적거나, 원인과 해결을 함께 적으세요.",
  caseIdHasResolutionStatus: "caseId와 함께 resolutionStatus를 넣으세요. 진행 중이면 \"open\", 끝났으면 \"resolved\", 그만뒀으면 \"abandoned\"입니다.",
  fragmentHasWorkspace     : "저장소의 git 최상위 폴더 이름을 workspace에 넣으세요. 모든 프로젝트에서 쓸 기억이면 빈 문자열(\"\")을 넣으세요.",
  workspaceNotAllowed      : "이 키가 쓸 수 있는 workspace가 아닙니다. 허용된 workspace를 넣거나 관리자에게 추가를 요청하세요.",
  anchorPermissionRequired : "이 키는 고정 파편을 만들 수 없습니다. isAnchor를 빼고 저장하세요.",
  anchorLimitExceeded      : "이 키의 고정 파편이 상한에 이르렀습니다. isAnchor를 빼고 저장하거나, 쓰지 않는 고정 파편을 amend(isAnchor=false)로 푸세요.",
  anchorContextBudgetExceeded: "고정 파편이 context에 넣을 수 있는 양을 넘었습니다. isAnchor를 빼고 저장하거나, 쓰지 않는 고정 파편을 amend(isAnchor=false)로 푸세요."
});

const SENSITIVE_FIX = "본문에서 비밀값이나 개인 식별 번호를 지우고, 값 대신 어디에 보관하는지만 적으세요.";

/**
 * @param {string} rule
 * @returns {string|null} 이 규칙에 안내가 없으면 null
 */
export function policyFix(rule) {
  if (rule.startsWith("sensitive.")) return SENSITIVE_FIX;
  return POLICY_FIXES[rule] ?? null;
}

/** 안내가 있는 정책 규칙 이름 */
export const POLICY_FIX_RULES = Object.freeze(Object.keys(POLICY_FIXES));
