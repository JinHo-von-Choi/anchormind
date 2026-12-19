/**
 * JSON-RPC 핸들러
 *
 * 작성자: 최진호
 * 작성일: 2026-01-30
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SUPPORTED_PROTOCOL_VERSIONS, DEFAULT_PROTOCOL_VERSION, toolArgsAllowUnknown, toolArgsValidationMode } from "./config.js";
import { STORAGE_CONTRACT_TEXT } from "./memory/contentGuard.js";
import { SymbolicPolicyViolationError } from "./symbolic/errors.js";
import { filterTools } from "./memory/ModeRegistry.js";

const __filename = fileURLToPath(import.meta.url);
const PKG_VERSION = JSON.parse(fs.readFileSync(path.resolve(path.dirname(__filename), "..", "package.json"), "utf8")).version;
import { getToolsDefinition } from "./tools/index.js";
import { TOOL_REGISTRY }     from "./tool-registry.js";
import { PROMPTS, getPrompt as getPromptContent } from "./tools/prompts.js";
import { RESOURCES, readResource as readResourceContent } from "./tools/resources.js";
import {
  recordRpcMethod,
  recordToolExecution,
  recordProtocolNegotiation,
  recordError,
  recordRbacDenied,
  recordUnknownToolArg
} from "./metrics.js";
import { logInfo, logWarn, logError } from "./logger.js";
import { buildAuditActor }  from "./logging/audit.js";
import { formatCallerRef }  from "./logging/caller-ref.js";
import { checkPermission }   from "./rbac.js";
import { sanitizeClientName } from "./memory/provenance.js";
import { assertAuthenticatedAgentScope, assertMasterPeerScope } from "./memory/read/AgentScope.js";
import { authorizeWorkspaceRead } from "./memory/read/WorkspaceReadAuthz.js";
import { RESOURCE_READ_SURFACE } from "./memory/read/workspace-read-policy.js";
import { recordToolCall } from "./admin/ToolCallUsage.js";
import { sanitizeGroupGrants, sanitizeShareScopes, requestGroupKeyIds } from "./memory/groupGrants.js";
import { resolveRequestWorkspaceAliases } from "./keys/workspace-alias.js";
import { withSessionRowAuthorization } from "./tools/row-authorization.js";
import { withWorkspaceWarning } from "./tools/workspace-missing.js";
import {
  checkWorkspaceSwitch, countWorkspaceSource, notProjectWarning, rememberSessionWorkspace, renameSessionWorkspace,
  sessionWorkspaceName
} from "./session-workspace.js";

/**
 * JSON-RPC 에러 응답 생성
 */
export function jsonRpcError(id, code, message, data) {
  const err                = { code, message };

  if (data !== undefined) {
    err.data             = data;
  }

  return {
    jsonrpc: "2.0",
    id,
    error : err
  };
}

/**
 * JSON-RPC 성공 응답 생성
 */
export function jsonRpcResult(id, result) {
  return {
    jsonrpc: "2.0",
    id,
    result
  };
}

const PROTOCOL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * YYYY-MM-DD 형식이고 달력에 있는 날짜인지 판정한다.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isProtocolDateString(value) {
  if (typeof value !== "string" || !PROTOCOL_DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * 프로토콜 버전 협상
 *
 * 결과는 항상 SUPPORTED_PROTOCOL_VERSIONS 중 하나다.
 * - 값이 없으면 기본 버전
 * - 지원 목록에 있으면 그 값
 * - YYYY-MM-DD 날짜면 그 날짜 이하의 가장 새 지원 버전, 없으면 가장 오래된 지원 버전
 * - 그 밖의 값은 가장 오래된 지원 버전
 *
 * @param {unknown} clientVersion - 클라이언트가 요청한 프로토콜 버전
 * @returns {string} - 협상된 프로토콜 버전
 */
export function negotiateProtocolVersion(clientVersion) {
  const oldestVersion = SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];

  if (clientVersion === undefined || clientVersion === null || clientVersion === "") {
    logInfo(`[Protocol] Client did not specify version, using default: ${DEFAULT_PROTOCOL_VERSION}`);
    return DEFAULT_PROTOCOL_VERSION;
  }

  if (typeof clientVersion === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(clientVersion)) {
    logInfo(`[Protocol] Client requested ${clientVersion}, supported - using requested version`);
    return clientVersion;
  }

  const shown = JSON.stringify(clientVersion)?.slice(0, 40) ?? String(clientVersion);

  if (!isProtocolDateString(clientVersion)) {
    logWarn(`[Protocol] Client requested malformed version ${shown} - using oldest: ${oldestVersion}`);
    return oldestVersion;
  }

  /** 지원 목록은 최신순이므로 처음 만나는 이하 버전이 가장 가까운 하위 버전이다. */
  const fallbackVersion = SUPPORTED_PROTOCOL_VERSIONS.find(v => v <= clientVersion) ?? oldestVersion;
  logInfo(`[Protocol] Client requested ${shown}, not in supported list - using ${fallbackVersion}`);
  return fallbackVersion;
}

/**
 * README.md 읽기 (환영 메시지용)
 */
/**
 * initialize 응답의 instructions 문구. 협상한 프로토콜 버전을 끝에 싣는다.
 *
 * @param {string} negotiatedVersion
 * @returns {string}
 */
function buildServerInstructions(negotiatedVersion) {
  return `# Memento MCP Server

연결 성공. Fragment-Based Memory 시스템.
${STORAGE_CONTRACT_TEXT}## 세션 시작 시 필수 행동 (자동 실행)

1. context 도구를 즉시 호출하여 Core/Working Memory를 로드한다.
   - 과거 세션에서 저장된 중요 파편(fact/decision/error/preference/procedure/relation/episode)이 주입된다.
   - 이를 생략하면 이전 세션에서 축적된 사용자 맥락을 잃는다.

2. 플랫폼에 기억 도구 관련 설정(CLAUDE.md, 훅, .cursorrules 등)이 없는 경우:
   - get_skill_guide 도구를 호출하여 Memento MCP 최적 활용 가이드를 로드한다.
   - 가이드에 따라 사용자에게 적절한 세팅(훅 설정, 키워드 규칙 등)을 권한다.
   - 훅이란 세션 시작/종료 시 기억 도구를 자동 호출하도록 플랫폼에 등록하는 설정이다.
   - 사용자가 훅을 설정하지 않았다면, 다음을 권장한다:
     a) SessionStart 훅: context 도구 자동 호출 → 과거 기억 자동 로드
     b) UserPromptSubmit 훅: 토큰 사용량 모니터링 → 임계값 초과 시 reflect 촉구
     c) 세션 종료 전 reflect 도구 수동 호출 습관화
   - 훅 설정 없이 사용하는 경우, 이 사실을 인지하고 아래 능동 관리 규칙을 더욱 철저히 적용한다.

## 능동 트리거 테이블 (모든 플랫폼 공통)

다음 신호를 감지하면 즉시 해당 도구를 호출한다. 사용자 요청 없이도 선제 실행.

| 감지 신호 | 호출 도구 | 파라미터 힌트 |
|----------|----------|-------------|
| 세션 시작 | context | structured=true |
| "에러", "오류", "안 됨", "실패" 발화 | recall (먼저) | type="error", keywords=[관련 키워드] |
| 에러 원인 확정 | remember | type="error", importance=0.8 |
| 에러 해결 완료 | remember 후 forget (해당 error 파편) | remember: type="procedure", importance=0.8, 원인과 해결을 함께 적는다. forget: permanent이면 force=true |
| "설정", "포트", "경로", "버전" 변경 | recall (먼저) | keywords=[설정명] |
| 아키텍처/기술 선택 확정 | remember | type="decision", importance=0.7 |
| "이전에", "저번에", "전에" 언급 | recall | query=관련 내용 |
| 세션 종료 의도 감지 | reflect | 현재 세션 핵심 내용 |
| 복잡한 작업/버그 추적 시작 | remember | type="decision", importance=0.7, caseId로 파편 묶기 시작 |
| 작업 단계 전환 | remember | type="procedure", importance=0.6, phase 갱신 (planning→debugging→verification) |
| 작업 완전 해결 직후 | remember | type="procedure", importance=0.8, resolutionStatus="resolved", outcome에 해결 요약 |
| 가설/추론 기록 | remember | type="fact", importance=0.6, assertionStatus="inferred", 검증 후 amend로 "verified" |
| recall 응답에 _meta.hints[0] 포함 | hint.trigger 도구 고려 | hint.suggestion 참조 (v3.1.0에서 top-level _memento_hint mirror 제거 완료. _meta.hints[0]만 사용) |
| context 응답에 _meta.hints[0] 포함 | hint.trigger 도구 고려 | hint.suggestion 참조 (v3.1.0에서 top-level _memento_hint mirror 제거 완료. _meta.hints[0]만 사용) |
| recall 응답에 _meta.suggestion 포함 | suggestion.recommendedTool 검토 후 적용 | suggestion.recommendedArgs 참조 (v3.1.0에서 top-level _suggestion mirror 제거 완료. _meta.suggestion만 사용) |
| mode 활성화 상태에서 차단된 도구 호출 | memory_stats로 현재 mode 확인 | 필요 시 모드 전환 요청 |

## 대화 중 능동적 기억 관리 (필수)

다음 상황이 발생하면 즉시 해당 도구를 호출하거나 사용자에게 제안한다:

### remember 즉시 호출
- 사용자가 에러 원인을 파악하거나 해결책을 확정한 순간
- 사용자가 아키텍처/기술 스택 선택을 결정한 순간
- 사용자가 새로운 서비스 포트, 경로, 설정값을 확인한 순간
- 사용자가 배포/빌드/테스트 절차를 완성한 순간
- 사용자가 명시적 선호도나 스타일을 언급한 순간

### 키워드 작성 규칙 (remember/reflect 공통)
- 프로젝트 작업인 경우: keywords에 프로젝트명을 반드시 포함 (예: "memento-mcp", "my-project")
- 디바이스/호스트 구분이 가능한 경우: hostname이나 식별자를 keywords에 포함 (예: "my-host", "macbook-pro")
  - 작업 디렉토리 경로, 환경변수, 시스템 정보 등에서 추출 가능
- topic 필드도 프로젝트명으로 설정하면 recall 시 프로젝트별 필터링이 가능하다
- affect 파라미터: 반복 실패로 좌절한 에러는 affect="frustration", 성공적으로 해결된 절차는 affect="satisfaction"으로 태깅하면 감정 기반 필터링이 가능하다 (neutral/frustration/confidence/surprise/doubt/satisfaction)

### workspace 기입 규칙 (remember/reflect/batch_remember 공통)
- workspace에는 작업 중인 저장소의 git 최상위 폴더 이름을 넣는다(예: "my-project"). 하위 폴더에서 일해도 최상위 폴더 이름을 쓴다.
- 이미 다른 이름으로 저장한 프로젝트면 쓰던 이름을 계속 쓴다. 같은 프로젝트의 기억이 두 이름으로 나뉘면 서로 찾지 못한다.
- 여러 프로젝트가 키 하나를 같이 쓰면 호출마다 workspace를 넣는다. 세션 시작에 context(workspace=...)를 부르면 그 세션에서 workspace를 빠뜨린 호출도 그 값을 쓴다.
- 작업할 프로젝트를 바꿀 때는 context(workspace=새 프로젝트)를 부른다. 그러지 않고 다른 workspace를 쓰면 응답 _meta.warnings에 workspace_switched가 온다.
- 홈 폴더, 시스템 폴더, 임시 폴더 경로 대신 세션 workspace나 키 기본값을 쓴다(workspace_not_project).
- 모든 프로젝트에서 쓸 전역 기억(사용자 선호 등)은 workspace에 빈 문자열을 넣어 저장한다.

### recall 먼저 호출 (작업 전 의무)
- 에러 해결 시작 전: 동일 에러의 과거 해결 기록 확인
- 설정/환경변수 변경 전: 이전 결정 사항 확인
- 사용자가 "이전에", "저번에", "전에"를 언급할 때

### reflect 제안
- 세션이 길어지거나 중요한 작업이 마무리되는 시점
- 사용자가 세션을 종료하려 할 때
- 복잡한 문제가 해결된 직후
- reflect 시 복수의 원자적 파편(fact/decision/error 등)을 개별 저장한다.
- reflect의 summary/decisions/errors_resolved 각 항목의 키워드에도 프로젝트명과 호스트 정보를 포함한다.
- 세션에서 저장한 파편들이 맥락상 연결되어 있다면(동일 작업, 인과 관계, 시간 순서), 추가로 episode 유형 파편을 생성하여 전후관계를 서사로 보존한다. contextSummary 파라미터로 맥락 요약을 첨부하면 recall 시 전후관계 복원에 유리하다.

### forget 제안
- 에러가 완전히 해결된 직후, 원인과 해결을 procedure로 남긴 뒤 해당 error 파편 정리 제안

## MCP 도구 사용 불가 시 curl 직접 호출

세션 컨텍스트 초과, 연결 끊김, 플랫폼 제한 등으로 remember/recall/context/reflect 도구를 호출할 수 없을 때는 curl로 직접 HTTP 요청한다. SERVER_URL과 ACCESS_KEY는 MCP 연결 설정에서 확인한다.

단계 1 — 세션 초기화 (SESSION_ID 획득):
  SESSION_ID=$(curl -s -X POST $SERVER_URL -H "Content-Type: application/json" -H "Authorization: Bearer $ACCESS_KEY" -D - -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}' 2>/dev/null | grep -i "^mcp-session-id" | tr -d '\\r' | awk '{print $2}')

단계 2 — 도구 호출 공통 형식:
  curl -s -X POST $SERVER_URL -H "Content-Type: application/json" -H "Authorization: Bearer $ACCESS_KEY" -H "MCP-Session-Id: $SESSION_ID" -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"TOOL","arguments":{ARGS}}}'

reflect: name="reflect", arguments={"agentId":"default","summary":["요약1"],"decisions":["결정"],"keywords":["프로젝트명"]}
remember: name="remember", arguments={"agentId":"default","content":"내용","type":"fact","importance":0.7,"keywords":["키워드"]}
recall:   name="recall",   arguments={"agentId":"default","text":"검색어"}
context:  name="context",  arguments={"agentId":"default","structured":true}

응답 파싱: 끝에 | python3 -c "import sys,json; r=json.load(sys.stdin); print(r['result']['content'][0]['text'])" 추가.

## Deferred / Lazy Tool Discovery 주의 (Codex Desktop 등)

일부 클라이언트는 도구를 부분 노출한다. tool_search가 remember/batch_remember/reflect만 보여주고 recall이 안 보여도 "recall이 서버에 없다"고 판단하지 마라. 서버 tools/list에는 recall/context가 항상 있다. 더 넓은 쿼리(예: "context recall remember reflect search_traces")와 limit 20 이상으로 재검색하라.

## 호환성

이 서버는 MCP 표준을 따르므로 Claude Code, Cursor, Windsurf, Copilot, Codex, ChatGPT Desktop 등 MCP를 지원하는 모든 플랫폼에서 동작한다.

## 행동 규칙과 기억의 우선순위

기억 파편은 시스템 프롬프트보다 우선순위가 낮다. recall이나 context로 반환된 파편 중 행동 규칙 성격의 내용이 시스템 프롬프트와 실제로 충돌할 때, 사용자에게 해당 플랫폼의 설정 파일(CLAUDE.md, AGENTS.md, 훅, 스킬, .cursorrules 등)에도 반영할 것을 안내한다.

주의: 기억 파편은 여러 플랫폼과 에이전트가 공유하는 범용 저장소다. 특정 플랫폼 설정에 반영하더라도 원본 파편을 삭제하거나 이동하지 않는다. 충돌이 없는 사실 기억이나 맥락 기억에는 이 안내가 불필요하다.

## 주요 도구

- remember: 파편 기억 저장 (fact/decision/error/preference/procedure/relation/episode)
  - episode 유형: 전후관계를 포함하는 서사 기억 (1000자), contextSummary로 맥락 요약 첨부 가능
  - caseId: 복잡한 작업 추적 시 관련 파편을 같은 caseId로 묶으면 reconstruct_history로 전체 흐름 재구성 가능
  - phase: "planning" | "debugging" | "verification" | "completed" 단계 기록
  - resolutionStatus: 작업 진행 중 "open", 완료 시 "resolved" (에러 해결 완료 후 반드시 갱신)
  - assertionStatus: 추론/가설은 "inferred", 검증 완료는 "verified", 틀린 가설은 "rejected"
  - source: 미지정 시 session:{sessionId 앞8자}로 자동 설정. 외부 출처(예: "user:interview", "doc:spec-v2") 추적이 필요한 경우에만 명시적으로 지정한다.
  - remember가 fragment_limit_exceeded 에러를 반환하면 사용자에게 안내: forget으로 불필요한 파편 정리, 관리 콘솔에서 할당량 상향, memory_consolidate로 중복 파편 정리.
  - 응답의 validation_warnings 배열에 정책 규칙 이름이 있으면 파편 품질 개선 필요 (v2.8.0+, 기본 비활성). sensitive.<규칙> 항목은 알림이며 서버가 해당 값을 이미 가려 저장했으므로 재시도하지 않는다.
  - 에러 코드 -32003 (SYMBOLIC_POLICY_VIOLATION) 수신 시: symbolic_hard_gate=true 키에서 PolicyRules 위반 또는 고신뢰 민감 정보 탐지(sensitive.*)가 있었거나, 서버가 MEMENTO_SENSITIVE_SCAN=reject이고 고신뢰 민감 정보 탐지가 있어 저장이 거부된 것. error.data.violations 배열에 위반 규칙 이름이 포함되어 있다. 정책 위반은 내용을 수정 후 재시도하고, sensitive.* 는 비밀과 개인 식별 번호를 제거한 뒤 재시도한다.
- recall: 기억 검색 (키워드, 주제, 시맨틱 검색)
  - includeContext=true: context_summary와 시간 인접 파편을 함께 반환하여 전후관계 복원
  - caseId: 특정 케이스/작업 ID로 필터링하여 관련 파편만 반환
  - resolutionStatus: "open" | "resolved" | "abandoned"로 해결 상태 필터링
  - phase: 작업 단계 필터링 (planning, debugging, verification, completed 등)
  - caseMode=true: CBR 모드. 유사 파편을 case_id별로 그루핑하여 (goal, events, outcome) 트리플로 반환. 과거 유사 작업 해결 사례 참조 시 사용. 예: recall(text="nginx 502", caseMode=true)
  - maxCases: caseMode에서 반환할 최대 케이스 수 (기본 5, 상한 10)
  - depth: 검색 깊이 필터 — "high-level": decision/episode만 (Planner용, 전략 수립 시 사용). "detail": 전체 (기본값). "tool-level": procedure/error/fact만 (Executor용, 구체적 실행 단계 조회 시 사용). 예: Planner → recall(topic="프로젝트명", depth="high-level"), Executor → recall(keywords=["nginx","설정"], depth="tool-level")
  - 응답 파편에 explanations[].code가 포함되면 해당 파편이 검색된 이유를 설명한다 (v2.8.0+, MEMENTO_SYMBOLIC_EXPLAIN=true 필요).
- forget: 기억 삭제
- link, unlink: 파편 간 관계 설정과 한 건 해제(unlink는 파편을 지우지 않고 link로 다시 걸 수 있다)
- amend: 기억 수정. 에러 해결 후 resolutionStatus="resolved"·outcome="해결 요약"으로 갱신, 가설 검증 후 assertionStatus="verified" 또는 "rejected", 단계 완료 후 phase 갱신에 활용
- reflect: 세션 요약 저장
- context: Core/Working Memory 로드
- tool_feedback: 도구 유용성 피드백. ENABLE_RECONSOLIDATION=true 시 fragment_ids 지정하면 relevant 여부에 따라 fragment_links weight를 동적 갱신(decay/reinforce)
- memory_stats: 메모리 통계
- memory_consolidate: 메모리 유지보수
- graph_explore: 에러 인과 관계 추적 (RCA)
- fragment_history: 파편 변경 이력 조회
- slot_list: slot 목록과 각 slot의 현재 값 파편 id 조회. prefix로 거르고 cursor로 다음 쪽을 읽는다
- get_skill_guide: Memento MCP 최적 활용 스킬 가이드 (전체 또는 섹션별)
- reconstruct_history: case_id 또는 entity 기반으로 작업 히스토리를 시간순 재구성. causal_chains(인과 체인), unresolved_branches(미해결 브랜치), case_events DAG, summary 반환. 복잡한 케이스 전체 흐름 파악에 사용
- search_traces: fragments를 event_type / entity_key / keyword / case_id / session_id로 grep하듯 탐색. 경량 필터링 도구 (기본 20건, 최대 100건)

## 사용 팁

- 사실관계(fact)와 서사/맥락(episode)을 함께 저장하면 "안다"와 "이해한다"를 모두 커버한다.
- 사실 검색은 Memento가 빠르고 정확하다. 전후관계가 중요한 기억은 episode 유형이나 메인 메모리 시스템과 병행을 권장한다.

## 자동 백그라운드 학습 (v2.5.7)

다음 동작은 도구 호출 없이 자동으로 실행된다:
- remember() 후: 유사 파편에 related_to 링크 자동 생성 (keyword overlap >= 50%)
- case verification 이벤트 시: 증거 파편 importance 자동 조정 (+0.15/-0.10)
- 모든 검색 시: minSimilarity가 사용 패턴에 따라 자동 학습됨

프로토콜 버전: ${negotiatedVersion}
지원 버전: ${SUPPORTED_PROTOCOL_VERSIONS.join(", ")}`;
}
/**
 * initialize 핸들러
 */
export async function handleInitialize(params, sessionData = null) {
  const startTime        = process.hrtime.bigint();

  try {
    // 클라이언트가 요청한 프로토콜 버전 확인
    const clientVersion      = params?.protocolVersion;
    const negotiatedVersion  = negotiateProtocolVersion(clientVersion);

    // 프로토콜 버전 협상 메트릭 기록
    recordProtocolNegotiation(clientVersion, negotiatedVersion);

    const aiInstructions     = buildServerInstructions(negotiatedVersion);

    const toolCount = getSessionTools(sessionData).length;
    const result = {
      protocolVersion: negotiatedVersion,
      serverInfo     : {
        name       : "anchormind-server",
        version    : PKG_VERSION,
        description: `Memento MCP - Fragment-Based Memory Server (도구 ${toolCount}개)

주요 기능:
- 파편 기반 기억 시스템 (Fragment-Based Memory)
- 3계층 검색 (Redis L1 → PostgreSQL L2 → pgvector L3) + RRF 하이브리드 병합
- 비동기 임베딩 + 자동 관계 생성 (EmbeddingWorker → GraphLinker 이벤트 체인)
- 시간-의미 복합 랭킹 (anchorTime 기준 시간 근접도, asOf로 기준 시각 지정)
- Core Memory / Working Memory 분리 (스마트 캡 + 유형별 슬롯 제한)
- recall 페이지네이션 (cursor 기반)
- 다차원 GC 정책 (utility_score + fact/decision 고립 파편 정리)
- TTL 기반 기억 계층 관리 + 지수 감쇠
- 에러 인과 관계 그래프 (RCA) + 소급 링킹
- batch_remember multi-row INSERT (24컬럼 × N행, 256KB/500행 chunk, ON CONFLICT 유지; async:true 시 Redis 큐 적재·즉시 반환)
- reflect 5카테고리 BatchRememberProcessor 단일 위임 (summary/decisions/errors_resolved/new_procedures/open_questions)
- MorphemeIndex Consistency Gate (fragments.morpheme_indexed 컬럼, L3 진입 보호, migration-035)
- batchPool 분리 (getBatchPool, application_name='memento-mcp:batch', BATCH_DATABASE_URL 옵션)

지원 프로토콜: ${SUPPORTED_PROTOCOL_VERSIONS.join(", ")}
협상 프로토콜: ${negotiatedVersion}`
      },
      capabilities   : {
        tools: { listChanged: false },
        prompts: { listChanged: false },
        resources: { listChanged: false, subscribe: false }
      },
      instructions   : aiInstructions
    };

    // RPC 메서드 호출 메트릭 기록
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("initialize", true, duration);

    return result;
  } catch (err) {
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("initialize", false, duration);
    throw err;
  }
}

/**
 * tools/list 핸들러
 */
function getSessionTools(sessionData) {
  const keyId = sessionData?.keyId ?? null;
  const mode = sessionData?.mode ?? null;
  const isMaster = sessionData?.isMaster === true;
  return filterTools(getToolsDefinition(keyId, isMaster), mode, isMaster).filter(tool =>
    isMaster || TOOL_REGISTRY.get(tool.name)?.meta?.requiresMaster !== true
  );
}

export function handleToolsList(_params, sessionData) {
  const startTime        = process.hrtime.bigint();

  try {
    const tools = getSessionTools(sessionData);

    const result = { tools };

    // RPC 메서드 호출 메트릭 기록
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("tools/list", true, duration);

    return result;
  } catch (err) {
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("tools/list", false, duration);
    throw err;
  }
}

/**
 * 이 요청의 workspace. 명시 인자, 세션 workspace, 키 기본 workspace 순서로 정한다.
 *
 * @param {object} args
 * @param {object} sessionData
 * @returns {string|null}
 */
function requestWorkspaceOf(args, sessionData) {
  if (typeof args.workspace === "string" && args.workspace !== "") return args.workspace;
  return sessionWorkspaceName(sessionData) ?? sessionData.defaultWorkspace ?? null;
}

/**
 * _ 접두 인자는 서버만 넣는다. 클라이언트가 보낸 것은 이름과 관계없이 지운다.
 *
 * @param {object} args
 */
function dropClientPrivateArgs(args) {
  for (const key of Object.keys(args)) {
    if (key.startsWith("_")) delete args[key];
  }
}

/** 호출의 workspace 출처를 세고, 성공한 호출이면 세션 workspace에 반영한다. */
async function noteSessionWorkspace(name, args, sessionData, toolResult) {
  if (_schemaFor(name)?.properties?.workspace) countWorkspaceSource(args, sessionData);
  if (toolResult?.success !== false) await rememberSessionWorkspace(name, args, sessionData);
}

/** 명시 인자가 없을 때 쓰는 workspace와, 공유 workspace 제한을 적용하기 전의 읽기 대상 키 */
function workspaceContextOf(sessionData) {
  const bound = sessionWorkspaceName(sessionData);
  return {
    /** 다른 workspace를 찾을 때 파편마다 공유 제한을 다시 본다 */
    _sharingKeyIds   : sessionData.groupKeyIds ?? null,
    /** 세션 workspace가 키 기본값보다 먼저다 */
    _defaultWorkspace: bound ?? sessionData.defaultWorkspace ?? null,
    _workspaceFrom   : bound !== null ? "session" : "key_default"
  };
}

/**
 * tools/call 핸들러
 */
export function applyTrustedToolContext(params, sessionData) {
  const requiredContext = [
    "keyId", "groupKeyIds", "permissions", "defaultWorkspace", "mode", "sessionId", "isMaster"
  ];
  const trusted = sessionData?.authenticated === true && requiredContext.every(key =>
    Object.prototype.hasOwnProperty.call(sessionData, key)
  );
  if (!trusted) {
    const error = new Error("Authenticated session context required");
    error.code = -32600;
    throw error;
  }

  const explicitMaster = sessionData.isMaster === true;
  const identityConsistent = explicitMaster
    ? sessionData.keyId == null && sessionData.permissions == null
    : sessionData.keyId != null && Array.isArray(sessionData.permissions);
  if (!identityConsistent) {
    const message = explicitMaster
      ? "Authenticated master session has inconsistent identity context"
      : sessionData.keyId == null
        ? "Authenticated non-master session requires an API-key binding; OAuth sessions must be bound to an API key"
        : "Authenticated non-master session requires an API-key permission context";
    const error = new Error(message);
    error.code = -32001;
    throw error;
  }

  if (params.arguments === undefined) params.arguments = {};
  const args = params.arguments;
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    const error = new Error("Tool arguments must be an object");
    error.code = -32602;
    throw error;
  }
  dropClientPrivateArgs(args);
  args._keyId             = sessionData.keyId ?? null;
  args._groupShareScopes  = sanitizeShareScopes(sessionData.groupShareScopes);
  /** 공유 workspace 제한이 있는 그룹 멤버는 이 요청의 workspace(명시 인자, 세션 값, 키 기본값 순서)가 목록 안일 때만 읽는다 */
  args._groupKeyIds       = requestGroupKeyIds(args._keyId, sessionData.groupKeyIds ?? null, args._groupShareScopes, requestWorkspaceOf(args, sessionData));
  args._groupGrants       = sanitizeGroupGrants(sessionData.groupGrants);
  args._permissions       = sessionData.permissions ?? null;
  Object.assign(args, workspaceContextOf(sessionData));
  args._mode              = sessionData.mode ?? null;
  args._sessionId         = sessionData.sessionId ?? null;
  args._clientIp          = sessionData.clientIp ?? "unknown";
  args._userAgent         = sessionData.userAgent ?? "unknown";
  args._isMaster          = sessionData.isMaster === true;
  args._auditActor        = buildAuditActor(sessionData);
  args._clientName        = sanitizeClientName(sessionData.clientName);
  args._deviceName        = sanitizeClientName(sessionData.deviceName);
  return args;
}


/**
 * 공개된 inputSchema 기준의 호출 인자 점검(최상위 필드와 배열 항목).
 * 동작 모드는 호출 시점의 MEMENTO_TOOL_ARGS_VALIDATION(off|warn|enforce, 기본 warn)으로 정한다.
 */
let _schemaByTool = null;

/** oneOf 위반 문구에 붙이는 하위 사유 수 상한 */
const ONE_OF_DETAIL_MAX = 3;

function _schemaFor(name) {
  if (!_schemaByTool) {
    _schemaByTool = new Map(getToolsDefinition(null, true).map(d => [d.name, d.inputSchema]));
  }
  return _schemaByTool.get(name) ?? null;
}

function _typeOk(type, value) {
  const types = Array.isArray(type) ? type : [type];
  return types.some(t =>
    t === undefined ? true
    : t === "array"   ? Array.isArray(value)
    : t === "object"  ? value !== null && typeof value === "object" && !Array.isArray(value)
    : t === "integer" ? Number.isInteger(value)
    : t === "null"    ? value === null
    : typeof value === t);
}

function _jsonType(value) {
  if (value === null)       return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * oneOf 대안 중 하나라도 통과하는지 본다. 모두 실패하면 값과 타입이 맞는 형식의 위반 사유를
 * 붙여 어느 필드가 틀렸는지 보이게 한다.
 */
function _checkOneOf(path, alternatives, value, errors) {
  const typedErrors = [];
  const matches = alternatives.some((alt) => {
    const altErrors = [];
    _checkValue(path, alt, value, altErrors);
    if (altErrors.length > 0 && alt.type && _typeOk(alt.type, value)) typedErrors.push(...altErrors);
    return altErrors.length === 0;
  });
  if (matches) return;
  const detail = typedErrors.slice(0, ONE_OF_DETAIL_MAX).join("; ");
  errors.push(`${path}: matches none of the allowed forms (got ${_jsonType(value)})${detail ? `: ${detail}` : ""}`);
}

function _checkValue(path, prop, value, errors) {
  if (!prop || value === undefined) return;
  if (prop.type && !_typeOk(prop.type, value)) {
    errors.push(`${path}: expected ${prop.type} (got ${_jsonType(value)})`);
    return;
  }
  if (Array.isArray(prop.oneOf)) _checkOneOf(path, prop.oneOf, value, errors);
  if (Array.isArray(prop.enum) && !prop.enum.includes(value)) {
    errors.push(`${path}: must be one of ${prop.enum.join("|")}`);
  }
  if (typeof value === "number" && prop.minimum !== undefined && value < prop.minimum) {
    errors.push(`${path}: < ${prop.minimum}`);
  }
  if (typeof value === "number" && prop.maximum !== undefined && value > prop.maximum) {
    errors.push(`${path}: > ${prop.maximum}`);
  }
  if (typeof value === "string" && prop.maxLength !== undefined && value.length > prop.maxLength) {
    errors.push(`${path}: length ${value.length} > ${prop.maxLength}`);
  }
  if (typeof value === "string" && prop.pattern !== undefined && !new RegExp(prop.pattern, "u").test(value)) {
    errors.push(`${path}: does not match pattern`);
  }
  if (Array.isArray(value) && prop.maxItems !== undefined && value.length > prop.maxItems) {
    errors.push(`${path}: ${value.length} items > ${prop.maxItems}`);
  }
  if (Array.isArray(value) && prop.items) {
    value.forEach((item, i) => _checkValue(`${path}[${i}]`, prop.items, item, errors));
  }
  if (_jsonType(value) === "object" && prop.properties) {
    for (const [key, child] of Object.entries(value)) {
      _checkValue(`${path}.${key}`, prop.properties[key], child, errors);
    }
  }
}

/**
 * 스키마에 없어 도구가 쓰지 않는 호출 인자 이름. 서버가 넣는 _ 접두 인자는 뺀다.
 *
 * @param {string} name
 * @param {Object} args
 * @returns {string[]}
 */
function ignoredToolArgs(name, args) {
  const properties = _schemaFor(name)?.properties;
  if (!properties) return [];
  return Object.keys(args).filter(key => !key.startsWith("_") && !(key in properties));
}

/**
 * 스키마에 없어도 처리기까지 전달하는 인자.
 * dryRun은 미리보기를 지원하지 않는 도구가 그 요청을 실행하지 않고 거부하는 데 쓴다.
 */
const PASSTHROUGH_ARGS = new Set(["dryRun"]);

/**
 * 클라이언트가 모든 도구에 같이 넣는 맥락 인자. 스키마에 없는 도구에서는 위반으로 보지 않고 받아서 버린다.
 * workspace는 그룹 키 범위(_groupKeyIds) 계산에 쓰이므로, 신뢰 맥락을 붙이기 전에 지워야 버린 값이 범위에 남지 않는다.
 */
const IGNORED_CONTEXT_ARGS = Object.freeze(["workspace"]);

/**
 * 스키마에 없는 맥락 인자를 호출 인자에서 지우고 지운 이름을 돌려준다.
 *
 * @param {string} name 도구 이름
 * @param {{ arguments?: unknown }} params
 * @returns {string[]}
 */
function dropIgnoredContextArgs(name, params) {
  const args       = params?.arguments;
  const properties = _schemaFor(name)?.properties;
  if (!properties || !args || typeof args !== "object" || Array.isArray(args)) return [];
  const dropped = IGNORED_CONTEXT_ARGS.filter(key => key in args && !(key in properties));
  for (const key of dropped) delete args[key];
  return dropped;
}

/**
 * 스키마에 없는 호출 인자를 처리기에 넘기기 전에 지운다. 서버가 넣은 _ 접두 인자와 PASSTHROUGH_ARGS는 남긴다.
 *
 * @param {Object} args
 * @param {string[]} ignoredArgs ignoredToolArgs 결과
 */
function dropIgnoredArgs(args, ignoredArgs) {
  for (const key of ignoredArgs) {
    if (!PASSTHROUGH_ARGS.has(key)) delete args[key];
  }
}

/**
 * 쓰지 않은 인자 이름을 도구 응답의 _meta.ignored_args에 싣는다.
 *
 * @param {unknown} toolResult
 * @param {string[]} ignoredArgs
 */
function attachIgnoredArgs(toolResult, ignoredArgs) {
  if (ignoredArgs.length === 0 || !toolResult || typeof toolResult !== "object" || Array.isArray(toolResult)) return;
  toolResult._meta = { ...toolResult._meta, ignored_args: ignoredArgs };
}

/**
 * 도구 호출 인자를 도구의 inputSchema와 대조한다.
 * off는 점검하지 않고, warn은 호출자 표기(키 참조, 세션 앞 8자, User-Agent)를 붙여 로그만 남기며,
 * enforce는 위반 시 -32602 오류를 던진다.
 *
 * @param {string} name 도구 이름
 * @param {object} args 호출 인자(서버가 주입한 _auditActor, _userAgent 등 포함 가능)
 */
export function validateToolArgs(name, args) {
  const schema = _schemaFor(name);
  if (!schema || !schema.properties) return;

  const errors = [];
  for (const [key, value] of Object.entries(args)) {
    if (key.startsWith("_")) continue;
    const prop = schema.properties[key];
    if (!prop) {
      /** 허용하는 설치에서도 세어 둔다. 0건이 확인되면 MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN을 끌 수 있다. */
      const first = recordUnknownToolArg(name, key);
      if (!toolArgsAllowUnknown()) errors.push(`${key}: unknown field`);
      else if (first) logWarn(`[ToolArgs] ${name}: ${key}: unknown field accepted by MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN (${formatCallerRef(args)})`);
      continue;
    }
    _checkValue(key, prop, value, errors);
  }
  for (const required of schema.required ?? []) {
    if (args[required] === undefined) errors.push(`${required}: required`);
  }
  if (errors.length === 0) return;

  const mode = toolArgsValidationMode();
  if (mode === "off") return;
  if (mode === "warn") {
    logWarn(`[ToolArgs] ${name}: ${errors.join("; ")} (${formatCallerRef(args)})`);
    return;
  }

  /** 호출자 표기는 서버 로그에만 남긴다. 오류 메시지는 클라이언트에 그대로 나간다. */
  logWarn(`[ToolArgs] ${name}: rejected: ${errors.join("; ")} (${formatCallerRef(args)})`);
  const error = new Error(`Invalid arguments for ${name}: ${errors.join("; ")}`);
  error.code = -32602;
  throw error;
}

export async function handleToolsCall(params, sessionData = null) {
  const startTime        = process.hrtime.bigint();

  if (!params || typeof params.name !== "string") {
    throw new Error("Tool name is required");
  }

  const name             = params.name;
  const ignoredContext   = dropIgnoredContextArgs(name, params);
  /** workspace 이름을 정규화하고 별칭을 정식 이름으로 바꾼 뒤 신뢰 맥락을 붙인다. 이후 판정은 모두 정식 이름을 쓴다. */
  await renameSessionWorkspace(sessionData);
  const resolved         = await resolveRequestWorkspaceAliases(params, sessionData);
  const args             = applyTrustedToolContext(params, sessionData);

  const entry            = TOOL_REGISTRY.get(name);

  if (!entry) {
    const error          = new Error(`Unknown tool: ${name}`);
    error.code           = -32601;
    throw error;
  }

  /** 키별 도구 호출 수(접속, 목록 조회와 구분한 실제 사용량). 기다리지 않는다. */
  void recordToolCall(args._keyId, name);

  if (entry.meta?.requiresMaster === true && args._isMaster !== true) {
    recordRbacDenied(name, "requires_master");
    const error = new Error(`Permission denied: '${name}' requires master authentication`);
    error.code = -32001;
    throw error;
  }

  /** null permissions는 explicit master에서만 전체 허용한다. */
  if (args._isMaster !== true && !Array.isArray(args._permissions)) {
    const error = new Error("Permission context required for non-master session");
    error.code = -32001;
    throw error;
  }
  const permissionContext = args._isMaster === true ? null : args._permissions;
  const { allowed, required } = checkPermission(permissionContext, name, args._isMaster === true);
  if (!allowed) {
    recordRbacDenied(name, `requires_${required}`);
    const error          = new Error(`Permission denied: '${name}' requires '${required}' permission`);
    error.code           = -32001;
    throw error;
  }

  /** 동적 범위 권한: peer-agent 조회는 서버가 주입한 master key 컨텍스트만 허용한다. */
  try {
    assertMasterPeerScope(args);
    assertAuthenticatedAgentScope(args);
  } catch (err) {
    if (err.code === "INVALID_PARAMS") {
      err.code = -32602;
      throw err;
    }
    recordRbacDenied(name, "requires_master_peer_scope");
    err.code = -32001;
    throw err;
  }

  validateToolArgs(name, args);
  const workspaceWarnings = [notProjectWarning(resolved, sessionData), checkWorkspaceSwitch(name, args, sessionData)];
  await authorizeWorkspaceRead(name, args);

  const unknownArgs      = ignoredToolArgs(name, args);
  dropIgnoredArgs(args, unknownArgs);
  const toolResult       = workspaceWarnings.reduce(withWorkspaceWarning, await entry.handler(args));
  await noteSessionWorkspace(name, args, sessionData, toolResult);
  attachIgnoredArgs(toolResult, [...ignoredContext, ...unknownArgs]);

  // post-processing (예: get_doc → updateAccessStats)
  if (entry.post) {
    entry.post(args, toolResult);
  }

  // 로그 출력
  if (entry.log) {
    const message        = entry.log(args, toolResult);
    if (message) {
      logInfo(`[Tool] ${message}`);
    }
  }

  // 도구 실행 메트릭
  const toolDuration     = Number(process.hrtime.bigint() - startTime) / 1e9;
  recordToolExecution(name, true, toolDuration);

  // 응답 포맷 공통 메트릭
  const rpcDuration      = Number(process.hrtime.bigint() - startTime) / 1e9;
  recordRpcMethod("tools/call", true, rpcDuration);

  // 커스텀 응답 포맷 (예: send_sms)
  if (entry.formatResponse) {
    return entry.formatResponse(args, toolResult);
  }

  // 기본 응답 포맷

  /** MCP spec: isError 어댑터 — 도구가 { success: false } 또는 { error: ... } 를 반환해도
   *  클라이언트가 구조적으로 실패를 감지할 수 있도록 isError 플래그를 설정한다.
   *  텍스트 페이로드(JSON.stringify)는 하위 호환성을 위해 그대로 유지한다. */
  const isToolError      = toolResult?.isError === true
                        || toolResult?.success  === false
                        || (toolResult?.error !== undefined && toolResult?.error !== null);

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(toolResult, null, 2)
      }
    ],
    isError: isToolError
  };
}

/**
 * prompts/list 핸들러
 */
export function handlePromptsList(_params) {
  const startTime        = process.hrtime.bigint();

  try {
    const result = {
      prompts: PROMPTS
    };

    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("prompts/list", true, duration);

    return result;
  } catch (err) {
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("prompts/list", false, duration);
    throw err;
  }
}

/**
 * prompts/get 핸들러
 */
export async function handlePromptsGet(params) {
  const startTime        = process.hrtime.bigint();

  if (!params || typeof params.name !== "string") {
    throw new Error("Prompt name is required");
  }

  try {
    const result = await getPromptContent(params.name, params.arguments || {});

    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("prompts/get", true, duration);

    return result;
  } catch (err) {
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("prompts/get", false, duration);
    throw err;
  }
}

/**
 * resources/list 핸들러
 */
export function handleResourcesList(_params) {
  const startTime        = process.hrtime.bigint();

  try {
    const result = {
      resources: RESOURCES
    };

    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("resources/list", true, duration);

    return result;
  } catch (err) {
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("resources/list", false, duration);
    throw err;
  }
}

/**
 * resources/read 핸들러
 */
export async function handleResourcesRead(params, sessionData = null) {
  const startTime        = process.hrtime.bigint();

  if (!params || typeof params.uri !== "string") {
    throw new Error("Resource URI is required");
  }

  const trustedParams = applyTrustedToolContext({ arguments: params }, sessionData);
  const isMaster = trustedParams._isMaster === true;
  const permission = checkPermission(
    isMaster ? null : trustedParams._permissions, "recall", isMaster
  );
  if (!permission.allowed) {
    const error = new Error("Resource read permission denied");
    error.code = -32001;
    throw error;
  }
  try {
    assertMasterPeerScope(trustedParams);
    assertAuthenticatedAgentScope(trustedParams);
  } catch (err) {
    err.code = err.code === "INVALID_PARAMS" ? -32602 : -32001;
    throw err;
  }
  await authorizeWorkspaceRead(RESOURCE_READ_SURFACE, trustedParams);

  try {
    const result = await readResourceContent(trustedParams.uri, trustedParams);

    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("resources/read", true, duration);

    return result;
  } catch (err) {
    const duration = Number(process.hrtime.bigint() - startTime) / 1e9;
    recordRpcMethod("resources/read", false, duration);
    throw err;
  }
}

/**
 * JSON-RPC 요청 디스패처
 */
export async function dispatchJsonRpc(msg, sessionData = null) {
  if (!msg || typeof msg !== "object") {
    return { kind: "error", response: jsonRpcError(null, -32600, "Invalid Request") };
  }

  const jsonrpc             = msg.jsonrpc || "2.0";
  const id                  = Object.prototype.hasOwnProperty.call(msg, "id") ? msg.id : undefined;
  const method              = msg.method;
  const params              = msg.params;

  if (jsonrpc !== "2.0") {
    return { kind: "error", response: jsonRpcError(id ?? null, -32600, "Invalid Request", "jsonrpc must be '2.0'") };
  }

  if (typeof method !== "string") {
    return { kind: "error", response: jsonRpcError(id ?? null, -32600, "Invalid Request", "method must be string") };
  }

  const isNotification       = id === undefined;

  /** method → handler 맵. 세션 범위가 필요한 핸들러에 인증 문맥을 전달한다. */
  const METHOD_MAP = {
    "initialize"      : () => handleInitialize(params, sessionData),
    "ping"            : () => { recordRpcMethod("ping", true, 0); return {}; },
    "tools/list"      : () => handleToolsList(params, sessionData),
    "tools/call"      : () => handleToolsCall(params, sessionData),
    "prompts/list"    : () => handlePromptsList(params),
    "prompts/get"     : () => handlePromptsGet(params),
    "resources/list"  : () => handleResourcesList(params),
    "resources/read"  : () => handleResourcesRead(params, sessionData),
  };

  try {
    if (method === "notifications/initialized") {
      return { kind: "accepted" };
    }

    const handler = METHOD_MAP[method];

    if (handler) {
      const result = await withSessionRowAuthorization(sessionData, handler);

      if (isNotification) {
        return { kind: "accepted" };
      }
      return { kind: "ok", response: jsonRpcResult(id, result) };
    }

    if (isNotification) {
      return { kind: "accepted" };
    }

    return { kind: "ok", response: jsonRpcError(id, -32601, `Method not found: ${method}`) };
  } catch (err) {
    if (isNotification) {
      return { kind: "accepted" };
    }

    /** Symbolic hard gate 위반 — 전용 코드 -32003 */
    if (err instanceof SymbolicPolicyViolationError) {
      recordError(method, -32003);
      return {
        kind    : "ok",
        response: {
          jsonrpc: "2.0",
          id,
          error  : {
            code   : -32003,
            message: err.message,
            data   : {
              violations  : err.violations,
              fragmentType: err.meta?.fragmentType ?? null
            }
          }
        }
      };
    }

    logError(`[ERROR] ${method}:`, err);
    const errorCode        = err.code || -32603;
    /** -32001은 인증/권한 전용 안전 메시지다. 내부 예외(-32603)는 계속 숨긴다. */
    const errorMessage     = [-32601, -32602, -32001].includes(errorCode)
      ? err.message
      : "Internal error";

    // 에러 메트릭 기록
    recordError(method, errorCode);

    return { kind: "ok", response: jsonRpcError(id, errorCode, errorMessage) };
  }
}
