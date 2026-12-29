/**
 * 설정 상수
 *
 * 작성자: 최진호
 * 작성일: 2026-01-30
 * 수정일: 2026-10-03
 */

import "./env-file-load.js";
import {
  classifyBool, classifyEnum, isLiteralTrue, isNotLiteralFalse, readFrameOptions,
  readAdminMetricsSampling, readCorsMode, readOauthRedirectCheck,
  readSseQueryKey, readToolArgsValidation, readVectorForceIndex,
  readSecurityProfile, securityDefault, readAllowLegacyUnboundAgentScope
} from "./env-parse.js";
import {
  DEFAULT_KEY_ROTATION_GRACE_HOURS, MAX_KEY_ROTATION_GRACE_HOURS,
  DEFAULT_KEY_LAST_USED_INTERVAL_SEC, MAX_KEY_LAST_USED_INTERVAL_SEC
} from "./admin/key-lifecycle-limits.js";
import { parseSealKeyRing, SealKeyError } from "./admin/admin-seal.js";
import { parseCidr } from "./http/cidr.js";
import { noteIgnoredError } from "./ignored-errors.js";

/**
 * 환경 변수 문자열을 쉼표 구분 배열로 파싱한다.
 * 빈 문자열, undefined, null 입력은 빈 배열을 반환한다.
 *
 * @param {string|undefined} raw  - 환경 변수 원시값
 * @returns {string[]}
 */
const parseEnvList = (raw) =>
  String(raw || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

/**
 * 환경 변수 값 검사에서 나온 문제 목록. 기동 시 getConfigIssues()로 한 번에 기록한다.
 * 항목: { name, value, problem, used, usedDefault }
 */
const CONFIG_ISSUES     = [];
const CONFIG_ISSUE_KEYS = new Set();

/**
 * 문제 하나를 기록한다. 같은 변수의 같은 문제는 한 번만 남기고, 값은 앞 32자만 남긴다.
 * 요청마다 읽는 변수도 목록이 늘지 않는다.
 */
function noteConfigIssue(name, raw, problem, used, usedDefault) {
  const key = `${name}:${problem}`;
  if (CONFIG_ISSUE_KEYS.has(key)) return;
  CONFIG_ISSUE_KEYS.add(key);
  CONFIG_ISSUES.push({ name, value: String(raw).slice(0, 32), problem, used, usedDefault });
}

/**
 * 지난 버전에서 처리를 지운 환경 변수. .env에 남아 있으면 기동할 때 알리고, MEMENTO_CONFIG_STRICT=true면 기동을 멈춘다.
 * 값을 지워도 동작은 같다.
 */
export const REMOVED_ENV_VARS = Object.freeze([
  "MEMENTO_STORAGE",
  "ENABLE_PATTERN_ABSTRACTION",
  "MEMENTO_SYMBOLIC_TIMEOUT_MS",
  "MEMENTO_SYMBOLIC_MAX_CANDIDATES",
  "MCP_REJECT_NONAPIKEY_OAUTH",
  "MEMENTO_ADMIN_LEGACY_ASSETS",
  "DB_QUERY_TIMEOUT",
  "MEMENTO_API_KEY_DELETE_GUARD"
]);

/**
 * 숫자 환경 변수를 읽는다.
 *
 * - 미설정 또는 공백: def
 * - Number()로 유한수가 아님: def를 쓰고 not_a_number로 기록
 * - integer 요구인데 정수가 아님: 값을 그대로 쓰고 not_integer로 기록
 * - min/max 밖: 값을 그대로 쓰고 below_min/above_max로 기록
 * - fallback이 true이면 정수 아님과 범위 밖에서도 def를 쓰고 같은 문제를 기록한다
 *
 * @param {string} name
 * @param {number|null} def
 * @param {{ min?: number, max?: number, integer: boolean, fallback?: boolean }} options
 * @returns {number|null}
 */
function parseEnvNumber(name, def, { min, max, integer, fallback = false }) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return def;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    noteConfigIssue(name, raw, "not_a_number", def, true);
    return def;
  }
  let problem = null;
  if (integer && !Number.isInteger(value))   problem = "not_integer";
  else if (min !== undefined && value < min) problem = "below_min";
  else if (max !== undefined && value > max) problem = "above_max";
  if (problem === null) return value;
  const used = fallback ? def : value;
  noteConfigIssue(name, raw, problem, used, fallback);
  return used;
}

/**
 * 정수 환경 변수. 규칙은 parseEnvNumber를 따른다.
 *
 * @param {string} name
 * @param {number|null} def
 * @param {{ min?: number, max?: number, fallback?: boolean }} [bounds]
 * @returns {number|null}
 */
export function envInt(name, def, { min, max, fallback } = {}) {
  return parseEnvNumber(name, def, { min, max, fallback, integer: true });
}

/**
 * 실수 환경 변수. 규칙은 parseEnvNumber를 따른다.
 *
 * @param {string} name
 * @param {number|null} def
 * @param {{ min?: number, max?: number, fallback?: boolean }} [bounds]
 * @returns {number|null}
 */
export function envFloat(name, def, { min, max, fallback } = {}) {
  return parseEnvNumber(name, def, { min, max, fallback, integer: false });
}

/**
 * boolean 환경 변수. "true", "false"만 값으로 본다.
 * 미설정 또는 공백은 def, 그 밖의 값은 def를 쓰고 not_boolean으로 기록한다.
 *
 * @param {string} name
 * @param {boolean} def
 * @returns {boolean}
 */
export function envBool(name, def) {
  const raw    = process.env[name];
  const parsed = classifyBool(raw);
  if (parsed.status === "valid") return parsed.value;
  if (parsed.status === "invalid") noteConfigIssue(name, raw, "not_boolean", def, true);
  return def;
}

/**
 * 열거형 환경 변수. allowed 밖의 값은 def를 쓰고 not_in_enum으로 기록한다.
 * emptyOnly이면 빈 문자열만 미설정으로 보고 공백만 있는 값도 allowed 밖의 값으로 기록한다.
 *
 * @param {string} name
 * @param {readonly string[]} allowed
 * @param {string} def
 * @param {{ emptyOnly?: boolean }} [options]
 * @returns {string}
 */
export function envEnum(name, allowed, def, { emptyOnly = false } = {}) {
  const raw    = process.env[name];
  const parsed = classifyEnum(raw, allowed, { emptyOnly });
  if (parsed.status === "valid") return parsed.value;
  if (parsed.status === "invalid") noteConfigIssue(name, raw, "not_in_enum", def, true);
  return def;
}

/**
 * 지금까지 기록된 환경 변수 문제의 사본.
 *
 * @returns {Array<{ name: string, value: string, problem: string, used: unknown, usedDefault: boolean }>}
 */
export function getConfigIssues() {
  return CONFIG_ISSUES.slice();
}

for (const name of REMOVED_ENV_VARS) {
  if (process.env[name] !== undefined) noteConfigIssue(name, process.env[name], "removed", null, false);
}

/** transformers.js provider 지원 모델별 임베딩 차원 수 */
const _TRANSFORMERS_MODEL_DIMS = {
  "Xenova/multilingual-e5-small":                   384,
  "Xenova/bge-m3":                                 1024,
  "Xenova/paraphrase-multilingual-MiniLM-L12-v2":   384,
  "Xenova/all-MiniLM-L6-v2":                        384,
};

export const PORT               = envInt("PORT", 57332, { min: 0, max: 65535 });

export { SUPPORTED_PROTOCOL_VERSIONS, DEFAULT_PROTOCOL_VERSION } from "./protocol-versions.js";

export const ACCESS_KEY         = process.env.MEMENTO_ACCESS_KEY || "";

/** GET /metrics만 통과하는 지표 전용 토큰. 비어 있으면 토큰 인증을 쓰지 않는다. */
export const METRICS_TOKEN      = process.env.MEMENTO_METRICS_TOKEN || "";

/** 리슨 주소. 비어 있으면 모든 인터페이스에 리슨한다. */
export const BIND_HOST          = process.env.MEMENTO_BIND_HOST || "";

/**
 * 빈 ACCESS_KEY의 fail-closed 동작을 우회하는 명시적 opt-in 플래그.
 * MEMENTO_AUTH_DISABLED=true 로만 활성화 가능.
 * 활성화 시 서버는 모든 요청을 master 권한으로 처리한다 (개발/테스트 전용).
 */
export const AUTH_DISABLED      = process.env.MEMENTO_AUTH_DISABLED === "true";
/** agent identity binding 도입 전 legacy API key의 기존 agentId 주장을 임시 허용. */
export const ALLOW_LEGACY_UNBOUND_AGENT_SCOPE = readAllowLegacyUnboundAgentScope(process.env);
const SESSION_TTL_MINUTES              = envInt("SESSION_TTL_MINUTES", 43200, { min: 1 });
export const SESSION_TTL_MS            = SESSION_TTL_MINUTES * 60 * 1000;
/** 접근 토큰 수명. OAUTH_ACCESS_TOKEN_TTL_SECONDS 미설정 시 세션 수명과 같다 */
const OAUTH_ACCESS_TOKEN_TTL_OVERRIDE  = envFloat("OAUTH_ACCESS_TOKEN_TTL_SECONDS", null, { min: 1, fallback: true });
export const OAUTH_TOKEN_TTL_SECONDS   = OAUTH_ACCESS_TOKEN_TTL_OVERRIDE !== null
  ? Math.floor(OAUTH_ACCESS_TOKEN_TTL_OVERRIDE)
  : SESSION_TTL_MINUTES * 60;
/** 갱신 토큰 수명. 세션 수명의 2배 */
export const OAUTH_REFRESH_TTL_SECONDS = SESSION_TTL_MINUTES * 60 * 2;

/**
 * 보안 프로파일. standard(기본)는 각 보안 스위치의 문서 기본값을 쓴다. strict는 개별 지정이 없는 보안 스위치
 * 7개를 enforce(MEMENTO_MISSING_WORKSPACE는 reject)로, MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE를 false로 둔다.
 * 표는 lib/env-parse.js의 SECURITY_PROFILE_STRICT에 있다.
 * @returns {"standard"|"strict"}
 */
export const securityProfile = () => readSecurityProfile(process.env);

/**
 * 예약 agentId 처리 방식. 호출 시점의 MEMENTO_RESERVED_AGENT_IDS를 읽는다.
 * @returns {"warn"|"enforce"}
 */
export function reservedAgentIdsMode() {
  return envEnum("MEMENTO_RESERVED_AGENT_IDS", ["warn", "enforce"], securityDefault(process.env, "MEMENTO_RESERVED_AGENT_IDS", "warn"));
}
reservedAgentIdsMode();

/**
 * 의미 쓰기 관문(WriteGate) 스위치. 호출 시점의 MEMENTO_WRITE_GATE를 읽는다.
 * off이면 진입점별 기본 단계만 수행한다(WriteGate의 LEGACY_STEPS).
 * @returns {boolean}
 */
export function writeGateEnabled() {
  return envEnum("MEMENTO_WRITE_GATE", ["on", "off"], "on") === "on";
}
writeGateEnabled();

/**
 * 민감 정보 탐지 방식. 호출 시점의 MEMENTO_SENSITIVE_SCAN을 읽는다.
 * mask는 탐지한 값을 가리고(저신뢰 탐지는 경고 없이, 그 밖은 규칙 이름 경고) hard gate 키는 고신뢰 탐지에서 거부한다.
 * reject는 모든 키가 고신뢰 탐지에서 거부한다. off는 레거시 규칙만 본문에 적용한다.
 * MEMENTO_WRITE_GATE=off이면 이 값과 관계없이 off로 본다(sensitiveScanEffectiveMode).
 * @returns {"mask"|"reject"|"off"}
 */
export function sensitiveScanMode() {
  return envEnum("MEMENTO_SENSITIVE_SCAN", ["mask", "reject", "off"], "mask");
}
sensitiveScanMode();

/**
 * 읽기 경로 workspace 허가 방식. 호출 시점의 MEMENTO_WORKSPACE_READ_AUTHZ를 읽는다.
 * warn(기본)은 API 키 allowed_workspaces 밖 읽기와 master가 아닌 세션의 master 전용 preset 요청을
 * 지표와 경고 로그로 남기고 그대로 처리한다. enforce는 같은 요청을 권한 오류(-32001)로 거부한다.
 * off는 판정하지 않는다.
 * @returns {"off"|"warn"|"enforce"}
 */
export function workspaceReadAuthzMode() {
  return envEnum("MEMENTO_WORKSPACE_READ_AUTHZ", ["off", "warn", "enforce"], securityDefault(process.env, "MEMENTO_WORKSPACE_READ_AUTHZ", "warn"));
}
workspaceReadAuthzMode();

/**
 * 유효 세션 요청에 함께 온 자격 증명을 세션 주체와 대조하는 방식. 호출 시점의 MEMENTO_SESSION_CREDENTIAL_CHECK를 읽는다.
 * enforce(기본)는 무효한 자격 증명을 401, 다른 주체의 자격 증명을 403으로 거부한다.
 * warn은 지표와 경고 로그로 남기고 그대로 처리한다. off는 판정하지 않는다.
 * @returns {"off"|"warn"|"enforce"}
 */
export function sessionCredentialCheckMode() {
  return envEnum("MEMENTO_SESSION_CREDENTIAL_CHECK", ["off", "warn", "enforce"], "enforce");
}
sessionCredentialCheckMode();

/**
 * 저장 경로가 적용하는 민감 정보 탐지 방식. 관문 스위치가 off이면 MEMENTO_SENSITIVE_SCAN과 관계없이 off다.
 * @returns {"mask"|"reject"|"off"}
 */
export function sensitiveScanEffectiveMode() {
  return writeGateEnabled() ? sensitiveScanMode() : "off";
}

/**
 * 앵커 권한 집행 방식. 호출 시점의 MEMENTO_ANCHOR_PERMISSION을 읽는다.
 * warn은 anchor 권한이 없거나 상한에 이른 키의 앵커 요청을 일반 파편으로 저장하고 경고와 지표를 남긴다.
 * enforce는 같은 요청을 -32003으로 거부한다. off는 write 권한만으로 앵커를 지정하고 주입 줄 표지를 붙이지 않는다.
 * @returns {"off"|"warn"|"enforce"}
 */
export function anchorPermissionMode() {
  return envEnum("MEMENTO_ANCHOR_PERMISSION", ["off", "warn", "enforce"], securityDefault(process.env, "MEMENTO_ANCHOR_PERMISSION", "warn"));
}
anchorPermissionMode();

/** 키별 살아 있는 앵커 수 상한 기본값 */
export const DEFAULT_ANCHOR_LIMIT_PER_KEY = 1000;

/**
 * 키별 살아 있는 앵커 수 상한. 호출 시점의 MEMENTO_ANCHOR_LIMIT_PER_KEY를 읽는다.
 * 1 이상의 정수이고 그 밖의 값은 기본값을 쓴다. master 앵커(key_id 없음)에는 적용하지 않는다.
 * @returns {number}
 */
export function anchorLimitPerKey() {
  return envInt("MEMENTO_ANCHOR_LIMIT_PER_KEY", DEFAULT_ANCHOR_LIMIT_PER_KEY, { min: 1, fallback: true });
}
anchorLimitPerKey();

/** context에 주입되는 앵커의 토큰 예산 기본값. context 기본 tokenBudget(2000)의 절반이다. */
export const DEFAULT_CONTEXT_ANCHOR_TOKEN_BUDGET = 1000;

/**
 * context가 한 번에 주입하는 앵커 본문의 토큰 예산. 앵커는 tokenBudget 절삭에서 빠지므로 이 값으로 따로 본다.
 * 0이면 판정하지 않는다. 호출 시점의 MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET을 읽는다.
 * @returns {number}
 */
export function contextAnchorTokenBudget() {
  return envInt("MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET", DEFAULT_CONTEXT_ANCHOR_TOKEN_BUDGET, { min: 0, fallback: true });
}
contextAnchorTokenBudget();

/**
 * 앵커 지정이 context 앵커 토큰 예산을 넘길 때의 처리. warn(기본)은 앵커로 저장하고 경고와 내릴 후보를 싣는다.
 * reject는 앵커 지정을 거두고(일반 파편으로 저장) 같은 경고를 싣는다. off는 판정하지 않는다.
 * @returns {"off"|"warn"|"reject"}
 */
export function anchorTokenBudgetMode() {
  return envEnum("MEMENTO_ANCHOR_TOKEN_BUDGET_MODE", ["off", "warn", "reject"], "warn");
}
anchorTokenBudgetMode();

/**
 * Redis가 준비되지 않았을 때 scope=session 쓰기를 PostgreSQL 작업 기억 행으로 받을지 여부.
 * 호출 시점의 MEMENTO_WM_PG_FALLBACK을 읽는다.
 * @returns {boolean}
 */
export function wmPgFallbackEnabled() {
  return envEnum("MEMENTO_WM_PG_FALLBACK", ["on", "off"], "on") === "on";
}
wmPgFallbackEnabled();

/**
 * 키 하나가 가질 수 있는 작업 기억 행 수의 상한(대체 경로). 호출 시점의 MEMENTO_WM_FALLBACK_MAX_ROWS를
 * 읽으며 1 미만이거나 정수가 아니면 기본값이다.
 * @returns {number}
 */
export function wmFallbackMaxRows() {
  return envInt("MEMENTO_WM_FALLBACK_MAX_ROWS", 2000, { min: 1, fallback: true });
}
wmFallbackMaxRows();

/**
 * content_hash 중복 판정 범위. 호출 시점의 MEMENTO_DEDUP_SCOPE를 읽는다.
 * workspace는 키와 workspace 단위로, key는 키 단위로 같은 본문을 하나로 본다.
 * @returns {"workspace"|"key"}
 */
export function dedupScope() {
  return envEnum("MEMENTO_DEDUP_SCOPE", ["workspace", "key"], "workspace");
}
dedupScope();

/**
 * forget 삭제 연쇄 스위치. 호출 시점의 MEMENTO_FORGET_CASCADE를 읽는다.
 * on이면 forget이 파편을 지우는 트랜잭션에서 그 파편을 출처로 한 case_events 요약을 바꾸고 모순 해소
 * 기록 파편을 함께 지우며 응답에 purged 건수를 싣는다. 모순 해소 기록은 본문 대신 파편 id를 담는다.
 * @returns {boolean}
 */
/**
 * 확산 활성화(recall의 contextText) 스위치. 호출마다 읽어 런타임 토글을 반영한다.
 *
 * @returns {boolean}
 */
export function spreadingActivationEnabled() {
  return isLiteralTrue(process.env, "ENABLE_SPREADING_ACTIVATION");
}

export function forgetCascadeEnabled() {
  return envEnum("MEMENTO_FORGET_CASCADE", ["on", "off"], "on") === "on";
}
forgetCascadeEnabled();

/**
 * 행동 규칙 유형(preference, procedure)의 출처별 주입 제한. 호출 시점의 MEMENTO_DIRECTIVE_ORIGIN_GATE를 읽는다.
 * origin이 tool_output, agent_inferred, consolidation, import인 행동 규칙 파편을 warn은 context CORE와 Learning에
 * 그대로 넣고 지표만 남기며, enforce는 빼고 새 쓰기 중 명령형 문장을 검토 대기로 둔다. 검토 승인이나
 * quality_verified 파편은 언제나 넣는다.
 * @returns {"off"|"warn"|"enforce"}
 */
export function directiveOriginGateMode() {
  return envEnum("MEMENTO_DIRECTIVE_ORIGIN_GATE", ["off", "warn", "enforce"], securityDefault(process.env, "MEMENTO_DIRECTIVE_ORIGIN_GATE", "warn"));
}
directiveOriginGateMode();

/**
 * 세션 사이 정리 스위치. 호출 시점의 MEMENTO_SESSION_LESSONS를 읽는다. on이면 정리 주기의 session_lessons 단계가
 * 최근 사례 기록을 외부 LLM에 보내 교훈을 제안받고 검토 대기로 저장한다(lib/memory/consolidate/SessionLessons.js).
 * @returns {boolean}
 */
export function sessionLessonsEnabled() {
  return envEnum("MEMENTO_SESSION_LESSONS", ["on", "off"], "off") === "on";
}
sessionLessonsEnabled();

/**
 * workspace 없이 저장하는 호출(remember, batch_remember, reflect)의 처리. 인자에도 키 기본값에도
 * workspace가 없으면 파편은 전역(NULL)으로 저장되어 모든 workspace의 recall에 나온다.
 * reject(기본)이면 고치는 법과 함께 거부하고, warn이면 저장하고 응답 _meta.warnings에 workspace_missing을 실으며,
 * allow이면 아무것도 하지 않는다. 호출 시점의 MEMENTO_MISSING_WORKSPACE를 읽는다.
 * @returns {"warn"|"reject"|"allow"}
 */
export function missingWorkspacePolicy() {
  return envEnum("MEMENTO_MISSING_WORKSPACE", ["warn", "reject", "allow"], securityDefault(process.env, "MEMENTO_MISSING_WORKSPACE", "reject"));
}
missingWorkspacePolicy();

/**
 * 저장 상한(300자, episode 1000자)을 넘는 본문의 처리. reject이면 저장하지 않고 고치는 법을 돌려주고, truncate이면 상한까지
 * 잘라 저장하고 content_truncated를 싣는다. 호출 인자의 overflow가 이 값보다 먼저다.
 * @returns {"reject"|"truncate"}
 */
export function contentOverflowPolicy() {
  return envEnum("MEMENTO_CONTENT_OVERFLOW", ["reject", "truncate"], "reject");
}
contentOverflowPolicy();

/**
 * 세션 workspace를 쓰는 방식. 요청의 workspace는 요청 인자, 세션 workspace, 키 기본값 순서로 정한다.
 * warn이면 세션과 다른 workspace를 쓴 호출의 응답 _meta.warnings에 workspace_switched를 싣고, reject이면 -32602로
 * 거부하며, off이면 세션 workspace를 정하지도 쓰지도 않는다. 호출 시점의 MEMENTO_SESSION_WORKSPACE를 읽는다.
 * @returns {"warn"|"reject"|"off"}
 */
export function sessionWorkspacePolicy() {
  return envEnum("MEMENTO_SESSION_WORKSPACE", ["warn", "reject", "off"], "warn");
}
sessionWorkspacePolicy();

/**
 * recall이 근거를 찾지 못했을 때 다른 workspace에서 한 번 더 찾을지. 호출 시점의 MEMENTO_RECALL_OTHER_WORKSPACES를 읽는다.
 * @returns {"auto"|"off"}
 */
export function recallOtherWorkspacesMode() {
  return envEnum("MEMENTO_RECALL_OTHER_WORKSPACES", ["auto", "off"], "auto");
}
recallOtherWorkspacesMode();

/**
 * recall 적응형 최소 유사도 상한. 호출 시점의 MEMENTO_RECALL_MIN_SIM_CEIL을 읽는다.
 * 미설정이거나 숫자가 아니면 null이고, null이면 상한을 걸지 않는다.
 * @returns {number|null}
 */
export function recallMinSimCeil() {
  return envFloat("MEMENTO_RECALL_MIN_SIM_CEIL", null);
}

/**
 * reflect 연결 제안의 최소 키워드 겹침(0~1). 이 값보다 낮은 후보는 제안하지 않는다.
 * 0이면 겹침이 없어도 가장 높은 후보를 제안한다(이전 동작).
 * @returns {number}
 */
export function linkSuggestMinOverlap() {
  return envFloat("MEMENTO_LINK_SUGGEST_MIN_OVERLAP", 0.4, { min: 0, max: 1, fallback: true });
}
linkSuggestMinOverlap();

/**
 * reflect 연결 제안에서 1위와 2위 후보의 최소 점수 차이(0~1). 차이가 이보다 작으면 모호해서 제안하지 않는다.
 * 0이면 확인하지 않는다.
 * @returns {number}
 */
export function linkSuggestMinMargin() {
  return envFloat("MEMENTO_LINK_SUGGEST_MIN_MARGIN", 0, { min: 0, max: 1, fallback: true });
}
linkSuggestMinMargin();

/**
 * reflect 연결 제안의 그룹당 최대 개수. 0이면 제한하지 않는다.
 * @returns {number}
 */
export function linkSuggestMax() {
  return envInt("MEMENTO_LINK_SUGGEST_MAX", 3, { min: 0, max: 100, fallback: true });
}
linkSuggestMax();

/**
 * 만료 파편 GC 처리량 스위치. 호출 시점의 MEMENTO_GC_THROUGHPUT을 읽는다.
 * on이면 주기당 삭제 상한(MEMENTO_GC_MAX_DELETE_PER_CYCLE)까지 청크를 반복하고, off이면
 * MEMORY_CONFIG.gc.maxDeletePerCycle(50)건을 한 번에 지운다.
 * @returns {boolean}
 */
export function gcThroughputEnabled() {
  return envEnum("MEMENTO_GC_THROUGHPUT", ["on", "off"], "on") === "on";
}
gcThroughputEnabled();

/** 만료 GC 주기당 삭제 상한의 기본값. 30일 일평균 파편 유입(약 1900건)의 두 배 이상이다. */
export const DEFAULT_GC_MAX_DELETE_PER_CYCLE = 4000;
/** 만료 GC 한 주기의 시간 예산 기본값(ms) */
export const DEFAULT_GC_TIME_BUDGET_MS       = 60000;

/**
 * 만료 GC 주기당 삭제 상한. 호출 시점의 MEMENTO_GC_MAX_DELETE_PER_CYCLE을 읽으며 100 이상
 * 100000 이하의 정수가 아니면 기본값이다.
 * @returns {number}
 */
export function gcMaxDeletePerCycle() {
  return envInt("MEMENTO_GC_MAX_DELETE_PER_CYCLE", DEFAULT_GC_MAX_DELETE_PER_CYCLE, { min: 100, max: 100000, fallback: true });
}
gcMaxDeletePerCycle();

/**
 * 만료 GC 한 주기의 시간 예산(ms). 호출 시점의 MEMENTO_GC_TIME_BUDGET_MS를 읽으며 1000 이상
 * 600000 이하의 정수가 아니면 기본값이다.
 * @returns {number}
 */
export function gcTimeBudgetMs() {
  return envInt("MEMENTO_GC_TIME_BUDGET_MS", DEFAULT_GC_TIME_BUDGET_MS, { min: 1000, max: 600000, fallback: true });
}
gcTimeBudgetMs();

/**
 * context 주입 줄 주석 스위치. 호출 시점의 MEMENTO_CONTEXT_ANNOTATE를 읽는다.
 * on이면 기억 줄 끝에 " (YYYY-MM-DD, assertion)"을 붙이고, off이면 본문으로 줄이 끝난다.
 * @returns {boolean}
 */
export function contextAnnotateEnabled() {
  return envEnum("MEMENTO_CONTEXT_ANNOTATE", ["on", "off"], "on") === "on";
}
contextAnnotateEnabled();

/**
 * 파편 출처와 신뢰 등급 스위치. 호출 시점의 MEMENTO_PROVENANCE를 읽는다.
 * on이면 쓰기 관문이 생성 파편에 origin, observed_client, trust_tier를 싣고, 등급 1 이하 파편을
 * ANCHOR와 CORE 주입에서 빼며, recall 응답과 답 꾸러미, context 주입 줄 주석에 출처를 싣는다.
 * off이면 세 열을 쓰지도 읽지도 않는다.
 * @returns {boolean}
 */
export function provenanceEnabled() {
  return envEnum("MEMENTO_PROVENANCE", ["on", "off"], "on") === "on";
}
provenanceEnabled();

/**
 * 비차단 검토 대기열 스위치. 호출 시점의 MEMENTO_REVIEW_QUEUE를 읽는다.
 * on이면 쓰기 관문이 검토 규칙에 걸린 쓰기를 review_state='pending'으로 저장한다. 키의 검토 방식
 * 표지(review_off, review_all)가 없으면 flagged 방식이다. off는 새 쓰기에 표지를 다는 일만 멈춘다.
 * 검토 대기와 거절 파편의 가시성 술어(쓴 키에게만 보이고 주입과 승격에서 빠짐)와 30일 자동 거절은
 * 스위치와 무관하게 동작한다.
 * @returns {boolean}
 */
export function reviewQueueEnabled() {
  return envEnum("MEMENTO_REVIEW_QUEUE", ["on", "off"], "on") === "on";
}
reviewQueueEnabled();

/**
 * EMA 감쇠 단계 스위치. 호출 시점의 MEMENTO_EMA_DECAY를 읽는다.
 * on이면 정리 주기의 ema_decay 단계가 60일 넘게 접근이 없는 파편의 ema_activation을 0으로, 30~60일 구간은 한 번
 * 절반으로 내린다(lib/memory/consolidate/FragmentGC.js decayEmaActivation). 바꾼 값은 주기 변경 기록에 남는다.
 * @returns {boolean}
 */
export function emaDecayEnabled() {
  return envEnum("MEMENTO_EMA_DECAY", ["on", "off"], "on") === "on";
}
emaDecayEnabled();

/** 보존 모드 값 목록. 대장(config/switches.js)도 이 목록을 쓴다. */
export const RETENTION_MODES = Object.freeze(["auto", "manual"]);

/**
 * 전역 보존 모드. 호출 시점의 MEMENTO_RETENTION_MODE와 MEMENTO_RETENTION_AUTO_AFTER를 읽는다.
 *   auto    정리 주기와 저장 경로가 지금처럼 자동 판단으로 파편을 지우고 닫는다(기본)
 *   manual  자동 판단으로 파편을 지우거나 닫거나 permanent를 해제하지 않는다(lib/memory/consolidate/RetentionGuard.js).
 *           보존 기간 만료(key_retention_policies)와 forget은 그대로 동작한다
 * MEMENTO_RETENTION_AUTO_AFTER(ISO 시각)가 미래이면 auto여도 그 시각까지 manual로 다룬다. manual을 auto로 되돌릴 때
 * 쌓인 정리 대상을 확인할 시간을 두기 위한 값이다.
 * 두 값 모두 잘못되면 manual로 읽고 환경 변수 문제로 기록한다. 오타 때문에 보존하려던 파편이 지워지지 않게 한다.
 *
 * @param {number} [now] 기준 시각(ms)
 * @returns {{ mode: "auto"|"manual", autoAfter: (number|null), pending: boolean, effective: "auto"|"manual" }}
 */
export function retentionModeSetting(now = Date.now()) {
  const raw    = process.env.MEMENTO_RETENTION_MODE;
  const parsed = classifyEnum(raw, RETENTION_MODES);
  let mode = "auto";
  if (parsed.status === "valid") mode = parsed.value;
  else if (parsed.status === "invalid") {
    noteConfigIssue("MEMENTO_RETENTION_MODE", raw, "not_in_enum", "manual", false);
    mode = "manual";
  }

  const rawAfter = process.env.MEMENTO_RETENTION_AUTO_AFTER;
  let autoAfter  = null;
  if (rawAfter !== undefined && rawAfter.trim() !== "") {
    const t = Date.parse(rawAfter.trim());
    if (Number.isFinite(t)) autoAfter = t;
    else {
      noteConfigIssue("MEMENTO_RETENTION_AUTO_AFTER", rawAfter, "not_a_time", "manual", false);
      mode = "manual";
    }
  }
  const pending = mode === "auto" && autoAfter !== null && autoAfter > now;
  return { mode, autoAfter, pending, effective: mode === "manual" || pending ? "manual" : "auto" };
}
retentionModeSetting();

/**
 * part_of 묶음 보호 스위치. 호출 시점의 MEMENTO_RETENTION_PROTECT_PART_OF를 읽는다(기본 true, "false"만 끈다).
 * 켜져 있으면 만료 삭제, permanent 강등, 오래된 파편 압축이 아직 살아 있는 part_of 묶음의 조각을 건드리지 않는다
 * (lib/memory/consolidate/RetentionGuard.js partOfGuardSql). 잘못된 값은 보호하는 쪽(true)으로 읽고 환경 변수 문제로 남긴다.
 *
 * @returns {boolean}
 */
export function retentionProtectPartOfEnabled() {
  const raw    = process.env.MEMENTO_RETENTION_PROTECT_PART_OF;
  const parsed = classifyBool(raw);
  if (parsed.status === "valid") return parsed.value;
  if (parsed.status === "invalid") {
    noteConfigIssue("MEMENTO_RETENTION_PROTECT_PART_OF", raw, "not_boolean", true, true);
  }
  return true;
}
retentionProtectPartOfEnabled();

/**
 * 사용 신호 방식. 호출 시점의 MEMENTO_USE_SIGNAL을 읽는다.
 *   off     사용 사건(fragment_use_events)을 기록하지 않고 비교 계산도 하지 않는다
 *   shadow  사용 사건을 기록하고, context 온도 정렬을 지금 방식, 사용 기준, 노출 가산점 없음으로 나란히 계산해
 *           차이만 지표에 남긴다. 주입 결과는 지금 방식이다
 *   on      context 온도 정렬의 최근 가산점과 빈도 가산점을 노출(accessed_at, access_count) 대신 사용 사건으로 준다
 * GC, 앵커 승격, 90일 하향은 어느 값에서도 노출 기준이다.
 * @returns {"off"|"shadow"|"on"}
 */
export function useSignalMode() {
  return envEnum("MEMENTO_USE_SIGNAL", ["off", "shadow", "on"], "shadow");
}
useSignalMode();

/**
 * context 교훈 색인 방식. 호출 시점의 MEMENTO_LESSON_INDEX를 읽는다.
 *   on   context에 같은 workspace 교훈의 cue 한 줄과 id 목록을 싣는다(상한 MEMENTO_LESSON_INDEX_LIMIT)
 *   off  싣지 않는다
 *   ab   세션 id 해시로 on과 off를 나눈다. 응답에 어느 쪽인지 적는다
 * @returns {"off"|"on"|"ab"}
 */
export function lessonIndexMode() {
  return envEnum("MEMENTO_LESSON_INDEX", ["off", "on", "ab"], "on");
}
lessonIndexMode();

/** context 교훈 색인 줄 수 상한 */
export const LESSON_INDEX_LIMIT = envInt("MEMENTO_LESSON_INDEX_LIMIT", 8, { min: 1, max: 30, fallback: true });

/** context 비교 계산(EMA 제외 선택, 온도 정렬 방식별 선택)을 하는 요청의 비율. 0이면 계산하지 않는다. */
export const CONTEXT_SHADOW_RATE = envFloat("MEMENTO_CONTEXT_SHADOW_RATE", 0.1, { min: 0, max: 1, fallback: true });

/**
 * 본문 어휘 채널 스위치. 호출 시점의 MEMENTO_LEXICAL_CHANNEL을 읽는다.
 * on이면 검색이 content_tokens 전문 검색 후보를 RRF에 더하고 저장 경로가 content_tokens를 채운다.
 * @returns {boolean}
 */
export function lexicalChannelEnabled() {
  return envEnum("MEMENTO_LEXICAL_CHANNEL", ["on", "off"], "on") === "on";
}
lexicalChannelEnabled();

/**
 * 내장 모델 작업 스레드 스위치. 호출 시점의 MEMENTO_MODEL_WORKER를 읽는다.
 * on이면 내장 NLI, 로컬 임베딩, 내장 재순위화가 모델 적재와 추론을 작업 스레드에서 한다(ModelWorker.js).
 * @returns {boolean}
 */
export function modelWorkerEnabled() {
  return envEnum("MEMENTO_MODEL_WORKER", ["on", "off"], "on") === "on";
}
modelWorkerEnabled();

/**
 * 내장 모델(NLI, 로컬 임베딩, 내장 재순위화) 하나가 추론에 쓰는 onnxruntime 스레드 수. 정하지 않으면
 * onnxruntime이 물리 코어 수만큼 띄우고, 코어가 많은 장비에서는 오히려 느려진다.
 */
export const MODEL_THREADS = envInt("MEMENTO_MODEL_THREADS", 4, { min: 1, fallback: true });

/** cl100k_base 토큰 수 계산 방식. */
export const TOKEN_COUNTER_BACKEND = envEnum("MEMENTO_TOKEN_COUNTER", ["js", "native"], "js");
/** 한글 구간의 Garu tokenize 실행 방식. */
export const GARU_BACKEND = envEnum("MEMENTO_GARU_BACKEND", ["wasm", "native"], "wasm");

/**
 * 사건 시각 추출 스위치. 호출 시점의 MEMENTO_EVENT_TIME_EXTRACT를 읽는다.
 * on이면 eventTime을 주지 않은 쓰기가 본문의 날짜 표현에서 event_time을 뽑아 저장한다(규칙 기반, LLM 없음).
 * off여도 클라이언트가 준 mentionTime과 eventTime은 저장한다.
 * @returns {boolean}
 */
export function eventTimeExtractEnabled() {
  return envEnum("MEMENTO_EVENT_TIME_EXTRACT", ["on", "off"], "on") === "on";
}
eventTimeExtractEnabled();

/**
 * 묶음 요약 스위치. 호출 시점의 MEMENTO_DIGEST를 읽는다.
 * on이면 정리 주기가 topic 시간선과 선호 목록(fragment_digest, migration-066)을 규칙으로 만들고,
 * recall이 집계, 시간, 상태, 선호 질문에 요약을 _meta.evidence.digests로 싣는다.
 * @returns {boolean}
 */
export function digestEnabled() {
  return envEnum("MEMENTO_DIGEST", ["on", "off"], "on") === "on";
}
digestEnabled();

/**
 * 본문 어휘 질의 하나의 시간 상한(ms). 호출 시점의 MEMENTO_LEXICAL_TIMEOUT_MS(기본 120, 10 이상 10000 이하, 벗어나면 기본값)를
 * 읽는다. 넘으면 그 요청에서 어휘 채널을 뺀다.
 * @returns {number}
 */
export function lexicalTimeoutMs() {
  return envInt("MEMENTO_LEXICAL_TIMEOUT_MS", 120, { min: 10, max: 10000, fallback: true });
}
lexicalTimeoutMs();

/**
 * 콘솔 로그를 표준 오류로 보낼지 여부. 호출 시점의 MEMENTO_LOG_STDERR를 읽는다.
 * CLI는 명령 모듈을 불러오기 전에 이 값을 켜 두어 표준 출력을 명령 결과에만 쓴다.
 * @returns {boolean}
 */
export function logToStderr() {
  return envBool("MEMENTO_LOG_STDERR", false);
}
logToStderr();

/**
 * workspace 위반을 hard gate 대상에 넣을지 여부. 호출 시점의 MEMENTO_WORKSPACE_GATE를 읽는다.
 * @returns {boolean}
 */
export function workspaceGateEnforced() {
  return envBool("MEMENTO_WORKSPACE_GATE", false);
}

/**
 * /register 시간당 등록 상한. 호출 시점의 MEMENTO_DCR_MAX_PER_HOUR(기본 100, 0이면 상한 없음)를 읽는다.
 * @returns {number}
 */
export function dcrHourlyCap() {
  return envInt("MEMENTO_DCR_MAX_PER_HOUR", 100, { min: 0, fallback: true });
}
dcrHourlyCap();

/**
 * outbox 스위치. 호출 시점의 MEMENTO_OUTBOX를 읽는다.
 * off이면 enqueue가 행을 쓰지 않고 null을 돌려주며 작업자도 기동하지 않는다.
 * @returns {boolean}
 */
export function outboxEnabled() {
  return envEnum("MEMENTO_OUTBOX", ["on", "off"], "on") === "on";
}
outboxEnabled();

/**
 * 이 프로세스에서 outbox 작업자를 돌릴지 여부. 호출 시점의 MEMENTO_OUTBOX_WORKER를 읽는다.
 * off여도 기록은 계속되고, 대기 행은 작업자를 돌리는 다른 프로세스나 다시 켠 뒤의 작업자가 처리한다.
 * @returns {boolean}
 */
export function outboxWorkerEnabled() {
  return envEnum("MEMENTO_OUTBOX_WORKER", ["on", "off"], "on") === "on";
}
outboxWorkerEnabled();

/**
 * 훅 엔드포인트 스위치. 호출 시점의 MEMENTO_HOOK_ENDPOINTS를 읽는다.
 * off이면 POST /hooks/{client}/{event}가 404로 응답한다. 이미 outbox에 기록된 회고 이벤트는 계속 처리한다.
 * @returns {boolean}
 */
export function hookEndpointsEnabled() {
  return envEnum("MEMENTO_HOOK_ENDPOINTS", ["on", "off"], "on") === "on";
}
hookEndpointsEnabled();

/**
 * outbox 이벤트 하나의 점유 횟수 상한(기본 12, 1 이상 100 이하, 그 밖은 기본값).
 * 상한에 이른 이벤트의 실패는 dead-letter로 기록한다.
 * @returns {number}
 */
export function outboxMaxAttempts() {
  return envInt("MEMENTO_OUTBOX_MAX_ATTEMPTS", 12, { min: 1, max: 100, fallback: true });
}
outboxMaxAttempts();

/**
 * 완료한 outbox 행의 보존 일수(기본 7, 1 이상 3650 이하, 그 밖은 기본값).
 * @returns {number}
 */
export function outboxRetentionDays() {
  return envInt("MEMENTO_OUTBOX_RETENTION_DAYS", 7, { min: 1, max: 3650, fallback: true });
}
outboxRetentionDays();

/**
 * 처리기가 없는 topic의 대기 행을 dead-letter로 옮기기까지의 일수(기본 7, 1 이상 3650 이하, 그 밖은 기본값).
 * 전달 예정 시각(available_at)부터 센다.
 * @returns {number}
 */
export function outboxUnhandledDays() {
  return envInt("MEMENTO_OUTBOX_UNHANDLED_DAYS", 7, { min: 1, max: 3650, fallback: true });
}
outboxUnhandledDays();

/**
 * LLM 외부 전송 정책 스위치. 호출 시점의 MEMENTO_EGRESS_POLICY를 읽는다.
 * off이면 정책 조회, 제공자 거르기, 전송 전 마스킹, 전송 감사를 하지 않고 구성된 체인을 그대로 쓴다.
 * @returns {boolean}
 */
export function egressPolicyEnabled() {
  return envEnum("MEMENTO_EGRESS_POLICY", ["on", "off"], "on") === "on";
}
egressPolicyEnabled();

/**
 * 키를 알 수 없는 LLM 호출(키 문맥 없음)의 외부 전송 판정. 호출 시점의 MEMENTO_EGRESS_UNKNOWN_KEY를 읽는다.
 * configured(기본)는 단계 기본값을 쓰고, local_only는 로컬 제공자만 쓴다. master 키는 키를 아는 호출이다.
 * @returns {"configured"|"local_only"}
 */
export function egressUnknownKeyMode() {
  return envEnum("MEMENTO_EGRESS_UNKNOWN_KEY", ["configured", "local_only"], "configured");
}
egressUnknownKeyMode();

/** URL hostname과 비교할 수 있는 호스트 표기: 이름 또는 IPv4, 대괄호로 감싼 IPv6 */
const MATCHABLE_HOST = /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:.]+\])$/i;

/**
 * 외부 전송 정책에서 로컬 제공자로 볼 호스트 이름(쉼표 구분, 소문자로 비교). 루프백 주소는 지정하지 않아도 로컬이다.
 * 포트, 스킴, 경로가 붙은 값과 대괄호 없는 IPv6처럼 URL hostname과 같아질 수 없는 항목은 기동 시 설정 문제 목록에
 * 한 번 올리고 비교에서 뺀다. DNS 이름은 적힌 그대로 믿는다(운영자 책임).
 */
export const EGRESS_LOCAL_HOSTS = Object.freeze((() => {
  const raw     = process.env.MEMENTO_EGRESS_LOCAL_HOSTS;
  const entries = parseEnvList(raw).map((h) => h.toLowerCase());
  const usable  = entries.filter((h) => MATCHABLE_HOST.test(h));
  if (usable.length !== entries.length) noteConfigIssue("MEMENTO_EGRESS_LOCAL_HOSTS", raw, "entry_never_matches", usable.join(","), false);
  return usable;
})());

/**
 * 감사 표 스위치. 호출 시점의 MEMENTO_AUDIT_DB를 읽는다.
 * off이면 감사 이벤트를 outbox에 기록하지 않고 감사 승격 처리기도 등록하지 않는다. 파일 감사 로그는 계속된다.
 * @returns {boolean}
 */
export function auditDbEnabled() {
  return envEnum("MEMENTO_AUDIT_DB", ["on", "off"], "on") === "on";
}
auditDbEnabled();

/**
 * admin_audit_events 행의 보존 일수(기본 400, 1 이상 3650 이하, 그 밖은 기본값).
 * @returns {number}
 */
export function auditRetentionDays() {
  return envInt("MEMENTO_AUDIT_RETENTION_DAYS", 400, { min: 1, max: 3650, fallback: true });
}
auditRetentionDays();
export const LOG_DIR            = process.env.LOG_DIR || "./logs";
/** 정리 주기가 만드는 보고서(tool-feedback-report.md)를 쓸 디렉터리. 상대 경로는 작업 디렉터리 기준이다. */
export const REPORT_DIR         = process.env.MEMENTO_REPORT_DIR || "docs/reports";

export const ALLOWED_ORIGINS    = new Set(parseEnvList(process.env.ALLOWED_ORIGINS));

export const ADMIN_ALLOWED_ORIGINS = new Set(parseEnvList(process.env.ADMIN_ALLOWED_ORIGINS));

/** 프레임 제한 스위치(MEMENTO_FRAME_OPTIONS). 호출 시점의 환경변수를 읽는다. 기본 deny이며 off만 끈다. */
export function frameOptionsMode() {
  return readFrameOptions(process.env);
}

/** 관리 인증 실패 지연 스위치. 호출 시점의 환경변수를 읽는다. 기본 on이며 off만 끈다. */
export function adminAuthBackoffMode() {
  return process.env.MEMENTO_ADMIN_AUTH_BACKOFF === "off" ? "off" : "on";
}

/**
 * 관리자 계정 스위치(기본 on). 호출 시점의 MEMENTO_ADMIN_USERS를 읽는다.
 * off이면 관리자 계정 로그인, 계정 세션, 계정 관리 API를 쓰지 않고 마스터 키만 받는다.
 * on이어도 관리자 계정이 하나도 없으면 마스터 키만 받는다.
 * @returns {boolean}
 */
export function adminUsersEnabled() {
  return envEnum("MEMENTO_ADMIN_USERS", ["on", "off"], "on") === "on";
}
adminUsersEnabled();

/**
 * 관리자 TOTP 비밀 봉인 키 목록(MEMENTO_ADMIN_SEAL_KEY, 쉼표로 나눈 "id:32바이트 키", 첫 항목이 현재 키).
 * 미설정이면 null이고 TOTP 등록과 검증을 하지 않는다. 형식이 틀리면 null을 쓰고 값 없이 문제를 기록한다.
 * @returns {{ currentId: string, keys: Map<string, Buffer> }|null}
 */
export function adminSealKeyRing() {
  const raw = process.env.MEMENTO_ADMIN_SEAL_KEY;
  if (raw === undefined || raw.trim() === "") return null;
  try {
    return parseSealKeyRing(raw);
  } catch (err) {
    if (!(err instanceof SealKeyError)) throw err;
    noteConfigIssue("MEMENTO_ADMIN_SEAL_KEY", "(hidden)", err.problem, null, true);
    return null;
  }
}
adminSealKeyRing();

/** Redis 설정 */
export const REDIS_ENABLED      = process.env.REDIS_ENABLED === "true" || false;
export const REDIS_SENTINEL_ENABLED = process.env.REDIS_SENTINEL_ENABLED === "true" || false;
export const REDIS_HOST         = process.env.REDIS_HOST || "localhost";
export const REDIS_PORT         = envInt("REDIS_PORT", 6379, { min: 1, max: 65535 });
export const REDIS_PASSWORD     = process.env.REDIS_PASSWORD || undefined;
export const REDIS_DB           = envInt("REDIS_DB", 0, { min: 0 });
/** Redis session write failure 시 in-memory fallback을 막는 명시적 보안 opt-in. */
export const REDIS_SESSION_FAIL_CLOSED = process.env.MEMENTO_REDIS_SESSION_FAIL_CLOSED === "true";

/** Redis Sentinel 설정 */
export const REDIS_MASTER_NAME  = process.env.REDIS_MASTER_NAME || "mymaster";
export const REDIS_SENTINELS    = process.env.REDIS_SENTINELS
  ? process.env.REDIS_SENTINELS.split(",").map(s => {
    const [host, port] = s.trim().split(":");
    return { host, port: Number(port || 26379) };
  })
  : [
    { host: "localhost", port: 26379 },
    { host: "localhost", port: 26380 },
    { host: "localhost", port: 26381 }
  ];

/** 캐싱 설정 */
export const CACHE_ENABLED      = process.env.CACHE_ENABLED === "true" || REDIS_ENABLED;
export const CACHE_DB_TTL       = envInt("CACHE_DB_TTL", 300, { min: 0 }); // 5분
export const CACHE_SESSION_TTL  = envInt("CACHE_SESSION_TTL", SESSION_TTL_MS / 1000, { min: 0 }); // 세션과 동일

/** 임베딩 Provider 설정
 *
 * EMBEDDING_PROVIDER 지원값:
 *   openai        — OpenAI API (기본값). OPENAI_API_KEY 또는 EMBEDDING_API_KEY 필요.
 *   gemini        — Google Gemini. GEMINI_API_KEY 또는 EMBEDDING_API_KEY 필요.
 *                   OpenAI 호환 엔드포인트 사용 (별도 SDK 불필요).
 *   ollama        — 로컬 Ollama 서버. API 키 불필요.
 *   localai       — 로컬 LocalAI 서버. API 키 불필요.
 *   cloudflare    — Cloudflare Workers AI. CF_ACCOUNT_ID + CF_API_TOKEN 필요.
 *                   OpenAI 호환 엔드포인트 사용 (별도 SDK 불필요).
 *   transformers  — @huggingface/transformers 로컬 실행. API 키 없이 동작.
 *                   기본 모델: Xenova/multilingual-e5-small (384차원).
 *                   API 키와 상호 배타 — 동시 설정 시 시작 실패.
 *   custom        — EMBEDDING_BASE_URL, EMBEDDING_MODEL, EMBEDDING_DIMENSIONS 직접 지정.
 */
export const EMBEDDING_PROVIDER   = (process.env.EMBEDDING_PROVIDER || "openai").toLowerCase();

/** Cloudflare Workers AI 계정 설정 (cloudflare provider 전용) */
const _CF_ACCOUNT_ID = process.env.CF_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || "";

/** Provider별 기본값 */
const _PROVIDER_DEFAULTS = {
  openai:       { model: "text-embedding-3-small",           dims: 1536, baseUrl: "",                                                        supportsDimensionsParam: true  },
  gemini:       { model: "gemini-embedding-001",              dims: 3072, baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", supportsDimensionsParam: false },
  ollama:       { model: "nomic-embed-text",                  dims: 768,  baseUrl: "http://localhost:11434/v1",                               supportsDimensionsParam: false },
  localai:      { model: "text-embedding-ada-002",            dims: 1536, baseUrl: "http://localhost:8080/v1",                                supportsDimensionsParam: false },
  cloudflare:   { model: "@cf/baai/bge-small-en-v1.5",        dims: 384,  baseUrl: _CF_ACCOUNT_ID ? `https://api.cloudflare.com/client/v4/accounts/${_CF_ACCOUNT_ID}/ai/v1` : "", supportsDimensionsParam: false },
  transformers: { model: "Xenova/multilingual-e5-small",      dims: 384,  baseUrl: "",                                                        supportsDimensionsParam: false },
  custom:       { model: "",                                   dims: 1536, baseUrl: "",                                                        supportsDimensionsParam: false },
};
const _defaults = _PROVIDER_DEFAULTS[EMBEDDING_PROVIDER] ?? _PROVIDER_DEFAULTS.custom;

/** 임베딩 API 키 (EMBEDDING_API_KEY 우선, GEMINI_API_KEY, CF_API_TOKEN, OPENAI_API_KEY 순 폴백) */
export const OPENAI_API_KEY              = process.env.OPENAI_API_KEY || "";
export const EMBEDDING_API_KEY           = process.env.EMBEDDING_API_KEY
                                        || process.env.GEMINI_API_KEY
                                        || process.env.CF_API_TOKEN
                                        || process.env.CLOUDFLARE_API_TOKEN
                                        || process.env.OPENAI_API_KEY
                                        || "";

/** Cloudflare Workers AI 계정 ID / API 토큰 */
export const CF_ACCOUNT_ID               = _CF_ACCOUNT_ID;
export const CF_API_TOKEN                = process.env.CF_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN || "";
/** OpenAI 호환 엔드포인트 URL (미설정 시 provider 기본값 사용) */
export const EMBEDDING_BASE_URL          = process.env.EMBEDDING_BASE_URL  || _defaults.baseUrl;
/** 임베딩 모델명 (미설정 시 provider 기본값 사용) */
export const EMBEDDING_MODEL             = process.env.EMBEDDING_MODEL     || _defaults.model;

/**
 * 임베딩 벡터 차원 수.
 * transformers provider + 알려진 모델이면 EMBEDDING_DIMENSIONS env 미지정 시 자동 매핑.
 */
const _resolvedDims = (() => {
  if (process.env.EMBEDDING_DIMENSIONS) return envInt("EMBEDDING_DIMENSIONS", Number.NaN, { min: 1 });
  if (EMBEDDING_PROVIDER === "transformers") {
    const resolvedModel = process.env.EMBEDDING_MODEL || _defaults.model;
    return _TRANSFORMERS_MODEL_DIMS[resolvedModel] ?? _defaults.dims;
  }
  return _defaults.dims;
})();
export const EMBEDDING_DIMENSIONS        = _resolvedDims;

/**
 * 임베딩 열 저장 형식. vector(float32, 기본) 또는 halfvec(float16). halfvec은 색인과 저장 크기가 약 절반이다.
 * 2000차원을 넘으면 HNSW 한계 때문에 이 값과 무관하게 halfvec이다. 바꾸면 기동 전에
 * scripts/post-migrate-flexible-embedding-dims.js로 열을 변환해야 한다(같은 차원이면 값을 그대로 옮긴다).
 */
export const EMBEDDING_STORAGE           = envEnum("EMBEDDING_STORAGE", ["vector", "halfvec"], "vector");

/**
 * 검색 품질 집계(관리 콘솔 /stats의 검색 관측과 경로별 성능)에서 뺄 API 키 id. 벤치마크나 부하 시험처럼 실제 사용이
 * 아닌 검색이 지표를 흐리지 않게 한다. 쉼표로 나눈다. 검색 자체와 search_events 기록에는 영향이 없다.
 */
export const QUALITY_EXCLUDE_KEY_IDS     = Object.freeze(parseEnvList(process.env.MEMENTO_QUALITY_EXCLUDE_KEY_IDS));

/** HNSW 벡터 색인을 pg_prewarm으로 버퍼에 다시 읽는 주기(분). 0이면 끈다(lib/memory/embedding/VectorPrewarm.js). */
export const VECTOR_PREWARM_MINUTES      = envInt("MEMENTO_VECTOR_PREWARM_MINUTES", 10, { min: 0, max: 1440, fallback: true });

/** dimensions 파라미터 지원 여부 (provider 자동 결정, EMBEDDING_SUPPORTS_DIMS_PARAM=true/false로 override) */
export const EMBEDDING_SUPPORTS_DIMS_PARAM = process.env.EMBEDDING_SUPPORTS_DIMS_PARAM !== undefined
  ? process.env.EMBEDDING_SUPPORTS_DIMS_PARAM === "true"
  : _defaults.supportsDimensionsParam;

/** transformers provider + API 키 동시 설정 시 데이터 혼합 방지 — 즉시 종료 */
if (EMBEDDING_PROVIDER === "transformers" && EMBEDDING_API_KEY) {
  throw new Error(
    "EMBEDDING_PROVIDER=transformers이면 API 키는 설정하지 마십시오. 데이터 혼합 방지를 위해 로컬과 API는 동시에 사용할 수 없습니다."
  );
}

/**
 * 로컬 모델 실행 모듈(@huggingface/transformers) 설치 여부. 이 모듈은 선택 설치라 기본 설치에는 없다.
 * 로컬 임베딩, 내장 재순위화, 내장 NLI가 이 모듈을 쓴다.
 */
export const TRANSFORMERS_INSTALLED = (() => {
  try {
    import.meta.resolve("@huggingface/transformers");
    return true;
  } catch {
    return false;
  }
})();

/** 로컬 모델 파일을 받아 둘 디렉터리. 비우면 사용자 캐시 디렉터리 아래(anchormind/models)를 쓴다. */
export const MODEL_CACHE_DIR = process.env.MEMENTO_MODEL_CACHE_DIR || "";
/** 사용자 캐시 디렉터리(XDG 규약). 비우면 ~/.cache를 쓴다. */
export const XDG_CACHE_HOME  = process.env.XDG_CACHE_HOME || "";

/** 임베딩 기능 활성화 여부. transformers provider는 실행 모듈이 설치돼 있어야 켜진다. */
export const EMBEDDING_ENABLED           = EMBEDDING_PROVIDER === "transformers"
  ? TRANSFORMERS_INSTALLED
  : !!(EMBEDDING_API_KEY || EMBEDDING_BASE_URL);

/** 임베딩 외부 호출 하드닝 (공개 서비스 안정성) */
export const EMBEDDING_TIMEOUT_MS  = envInt("EMBEDDING_TIMEOUT_MS", 8000, { min: 1 });
/** per-call AbortSignal이 전체 절대 데드라인이므로 재시도 기본 0 (타임아웃 중첩 무력화 방지) */
export const EMBEDDING_MAX_RETRIES = envInt("EMBEDDING_MAX_RETRIES", 0, { min: 0 });
export const EMBEDDING_CONCURRENCY = envInt("EMBEDDING_CONCURRENCY", 6, { min: 1 });
export const EMBEDDING_SEM_WAIT_MS = envInt("EMBEDDING_SEM_WAIT_MS", 3000, { min: 0 });

/** LLM Provider 설정 (v2.8.0)
 *
 * LLM_PRIMARY   — 주 provider 이름 (기본 "gemini-cli")
 * LLM_FALLBACKS — JSON 배열. 각 원소는 {provider, model, apiKey?, baseUrl?, timeoutMs?, extraHeaders?, ...providerOptions}
 *
 * 예시:
 *   LLM_PRIMARY=gemini-cli
 *   LLM_FALLBACKS='[{"provider":"anthropic","apiKey":"sk-ant-...","model":"claude-opus-4-6"}]'
 *
 * 개별 provider별 env var (ANTHROPIC_API_KEY, OPENAI_MODEL 등)는 선언하지 않는다.
 * 모든 provider 설정은 LLM_FALLBACKS JSON에 포함한다.
 */
export const LLM_PRIMARY = (process.env.LLM_PRIMARY || "gemini-cli").toLowerCase();

function parseLlmFallbacks() {
  const raw = process.env.LLM_FALLBACKS;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      console.warn("[config] LLM_FALLBACKS must be a JSON array, ignoring");
      return [];
    }
    return parsed.map(item => {
      const {
        provider,
        apiKey,
        model,
        baseUrl,
        timeoutMs,
        extraHeaders,
        ...providerOptions
      } = item;
      return {
        provider    : String(provider || "").toLowerCase(),
        apiKey      : apiKey       ?? null,
        model       : model        ?? null,
        baseUrl     : baseUrl      ?? null,
        timeoutMs   : timeoutMs    ?? null,
        extraHeaders: extraHeaders ?? null,
        ...providerOptions
      };
    }).filter(item => item.provider);
  } catch (err) {
    console.warn(`[config] LLM_FALLBACKS parse failed: ${err.message}, using empty chain`);
    return [];
  }
}

export const LLM_FALLBACKS = parseLlmFallbacks();

/** LLM Provider 동시성 제어 (v2.8.1+)
 *
 * LLM_CONCURRENCY_ENABLED  — false이면 세마포어 우회 (기본 true)
 * LLM_CONCURRENCY_WAIT_MS  — 슬롯 대기 타임아웃 ms (기본 30000)
 * LLM_CONCURRENCY          — JSON: chainKey 또는 provider 이름 기준 슬롯 한도
 */
export const LLM_CONCURRENCY_ENABLED = process.env.LLM_CONCURRENCY_ENABLED !== "false";
export const LLM_CONCURRENCY_WAIT_MS = envInt("LLM_CONCURRENCY_WAIT_MS", 30000, { min: 0 });

const DEFAULT_LLM_CONCURRENCY = {
  "ollama"                                                                  : 16,
  "openai|https://token-plan-sgp.xiaomimimo.com/v1|mimo-v2-pro"            : 8,
  "gemini-cli"                                                              : 1,
  "agy-cli"                                                                 : 1,
  "copilot-cli"                                                             : 1,
  "codex-cli"                                                               : 1,
  "qwen-cli"                                                                : 1,
  "opencode-cli"                                                            : 1
};

function parseLlmConcurrency() {
  const raw = process.env.LLM_CONCURRENCY;
  if (!raw) return DEFAULT_LLM_CONCURRENCY;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || Array.isArray(parsed)) {
      console.warn("[config] LLM_CONCURRENCY must be a JSON object, using defaults");
      return DEFAULT_LLM_CONCURRENCY;
    }
    return { ...DEFAULT_LLM_CONCURRENCY, ...parsed };
  } catch (err) {
    console.warn(`[config] LLM_CONCURRENCY parse failed: ${err.message}, using defaults`);
    return DEFAULT_LLM_CONCURRENCY;
  }
}

export const LLM_CONCURRENCY_LIMITS = parseLlmConcurrency();

/**
 * chainKey 또는 providerName으로 동시 슬롯 한도를 반환한다.
 *
 * @param {string} chainKey    - "provider|baseUrl|model" 형식
 * @param {string} providerName - provider 이름만 (fallback 조회용)
 * @returns {number}
 */
export function getConcurrencyLimit(chainKey, providerName) {
  if (Object.prototype.hasOwnProperty.call(LLM_CONCURRENCY_LIMITS, chainKey)) {
    return LLM_CONCURRENCY_LIMITS[chainKey];
  }
  if (Object.prototype.hasOwnProperty.call(LLM_CONCURRENCY_LIMITS, providerName)) {
    return LLM_CONCURRENCY_LIMITS[providerName];
  }
  return 10;
}

/** Circuit breaker 튜닝 */
export const LLM_CB_FAILURE_THRESHOLD = envInt("LLM_CB_FAILURE_THRESHOLD", 5, { min: 1 });
export const LLM_CB_OPEN_DURATION_MS  = envInt("LLM_CB_OPEN_DURATION_MS", 60000, { min: 0 });
export const LLM_CB_FAILURE_WINDOW_MS = envInt("LLM_CB_FAILURE_WINDOW_MS", 60000, { min: 1 });
/** 인증 실패(401, 403)나 잔액 부족(402)을 받은 제공자를 쉬게 하는 시간(ms). 이런 실패는 시간이 지나도 저절로 풀리지 않는다. */
export const LLM_CB_AUTH_OPEN_MS      = envInt("LLM_CB_AUTH_OPEN_MS", 3_600_000, { min: 0 });

/** LLM timeout 튜닝 */
const LLM_PROVIDER_TIMEOUT_MS_RAW = process.env.LLM_PROVIDER_TIMEOUT_MS;
export const LLM_PROVIDER_TIMEOUT_CONFIGURED = LLM_PROVIDER_TIMEOUT_MS_RAW !== undefined && LLM_PROVIDER_TIMEOUT_MS_RAW !== "";
export const LLM_PROVIDER_TIMEOUT_MS         = envInt("LLM_PROVIDER_TIMEOUT_MS", 60_000, { min: 0 });
export const LLM_CHAIN_TIMEOUT_MS            = envInt("LLM_CHAIN_TIMEOUT_MS", 0, { min: 0 });

/** Token usage cap (enforcement) */
export const LLM_TOKEN_BUDGET_INPUT      = envInt("LLM_TOKEN_BUDGET_INPUT", null, { min: 0 });
export const LLM_TOKEN_BUDGET_OUTPUT     = envInt("LLM_TOKEN_BUDGET_OUTPUT", null, { min: 0 });
export const LLM_TOKEN_BUDGET_WINDOW_SEC = envInt("LLM_TOKEN_BUDGET_WINDOW_SEC", 86400, { min: 1 });

/** NLI 서비스 설정 (미설정 시 in-process ONNX 모델 로드) */
export const NLI_SERVICE_URL    = process.env.NLI_SERVICE_URL || "";
export const NLI_TIMEOUT_MS     = envInt("NLI_TIMEOUT_MS", 5000, { min: 1 });

/**
 * Case event 검증 결과(verification_passed/failed)를 증거 파편 importance에 역전파할지 여부.
 * 기본 off. true로 설정하면 CaseRewardBackprop.backprop이 실제 UPDATE를 수행하고,
 * false면 호출 자체가 no-op으로 처리되어 DB·메트릭 영향이 없다.
 */
export const CASE_BACKPROP_ENABLED = process.env.MEMENTO_CASE_BACKPROP_ENABLED === "true";

/** Reranker 설정
 *
 * 인프로세스 리랭커는 기본 비활성이다. 기본 모델
 * Xenova/ms-marco-MiniLM-L-6-v2는 영어 MS MARCO 전용 교차 인코더로 한국어
 * 학습 데이터가 없다. 임베딩을 다국어 모델(bge-m3)로 바꾼 뒤 측정하면,
 * 이 리랭커를 끄는 쪽이 격리 모드 Recall@5 67%→88%, 코퍼스 모드 Recall@1
 * 74%→83.5%, MRR 0.827→0.881로 모든 지표에서 낫고 지연도 561ms→123ms로
 * 줄어든다. 상류 벡터 순위가 정확해지자 그 위에서 순위를 다시 쓰는 것이
 * 순손실로 바뀌었다.
 *
 * 다국어 모델 multilingual-small은 한국어에서도 순위를 올린다. 대신 CPU에서 후보 10건에 0.5초쯤 걸려 기본은 끈다.
 * 켜는 방법은 두 가지다.
 *   MEMENTO_RERANKER_ENABLED=true  — 인프로세스 리랭커 사용
 *   RERANKER_URL=<주소>            — 외부 리랭커 서비스 사용 (별도 스위치 불필요)
 *
 * RERANKER_MODEL 지원값:
 *   minilm  — Xenova/ms-marco-MiniLM-L-6-v2 (기본값, ~80MB, 영어 전용)
 *   multilingual-small — Horizon-Labs/multilingual-reranker-small (q8, ~270MB, 다국어). 창 기본값이 10건이다.
 *   bge-m3  — onnx-community/bge-reranker-v2-m3-ONNX (q4, ~280MB, 다국어)
 *             현재 장비에서 30건 재정렬에 7.1초. 인프로세스로는 쓸 수 없다.
 */
export const RERANKER_URL        = process.env.RERANKER_URL || "";
/** 인프로세스 리랭커 명시 활성 스위치. 외부 리랭커를 쓰면 이 값과 무관하게 동작한다. */
export const RERANKER_ENABLED    = process.env.MEMENTO_RERANKER_ENABLED === "true";
export const RERANKER_TIMEOUT_MS = envInt("RERANKER_TIMEOUT_MS", 5000, { min: 1 });
export const RERANKER_MODEL      = (process.env.RERANKER_MODEL || "minilm").toLowerCase();
/** external 리랭커 3연속 실패 시 정책: "skip"(쿨다운 진입·원점수 유지, 기본) | "inprocess"(ONNX 전환, opt-in) */
export const RERANKER_EXTERNAL_FALLBACK    = (process.env.RERANKER_EXTERNAL_FALLBACK || "skip").toLowerCase();
/** skip 정책에서 쿨다운 유지 시간(ms). 이 창 동안 external 호출을 생략하고 원점수를 반환한다. */
export const RERANKER_EXTERNAL_COOLDOWN_MS = envInt("RERANKER_EXTERNAL_COOLDOWN_MS", 60000, { min: 0 });

/**
 * 리랭커가 다시 줄 세우는 RRF 상위 후보 수와, 재정렬 점수로 앞에 세우는 개수. 나머지 후보는 원래 순서로 그 뒤에
 * 남는다. 호출 시점의 환경변수를 읽는다. 내장 multilingual-small은 CPU에서 도는 것을 전제로 창 기본값이 10이다.
 * 재정렬 시간은 후보 수에 비례한다(bge-reranker-v2-m3 CPU에서 30건 약 5초). 지연이 문제면 RERANKER_WINDOW를 줄인다.
 */
export function rerankerWindow() {
  const defaultWindow = !RERANKER_URL && RERANKER_MODEL === "multilingual-small" ? 10 : 30;
  return envInt("RERANKER_WINDOW", defaultWindow, { min: 1, max: 100, fallback: true });
}
export function rerankerTopK() {
  return envInt("RERANKER_TOP_K", 15, { min: 1, max: 100, fallback: true });
}

/**
 * 재정렬 점수 하한(0~1, 기본 0은 끔). 0보다 크면 재정렬 뒤 rerankerScore(sigmoid 점수 × 최신성 보정)가 이 값보다
 * 낮은 후보를 결과에서 뺀다. 관련 없는 후보가 리더를 추측으로 이끄는 것을 줄인다. 호출 시점에 읽는다.
 * @returns {number}
 */
export function rerankerMinScore() {
  return envFloat("RERANKER_MIN_SCORE", 0, { min: 0, max: 1, fallback: true });
}

/** Fragment 쿼터 기본값 */
export const FRAGMENT_DEFAULT_LIMIT = envInt("FRAGMENT_DEFAULT_LIMIT", 5000, { min: 1 });

/** API 키 생성 기본값 */
export const DEFAULT_DAILY_LIMIT    = envInt("DEFAULT_DAILY_LIMIT", 10000, { min: 1 });
export const DEFAULT_FRAGMENT_LIMIT = envInt("DEFAULT_FRAGMENT_LIMIT", null, { min: 1 });
export const DEFAULT_PERMISSIONS    = parseEnvList(process.env.DEFAULT_PERMISSIONS || "read,write");

/** Quota 정밀(FOR UPDATE) 검사를 트리거하는 한도 임박 마진 (remaining 이 이 값 이하일 때만 락) */
export const QUOTA_NEAR_LIMIT_MARGIN = envInt("QUOTA_NEAR_LIMIT_MARGIN", 10, { min: 0 });

/**
 * 저장 응답에 상한 임박 경고(quotaNearLimit)를 싣는 남은 비율. 저장 뒤 남은 수가 상한 × 이 값 이하이면 싣는다.
 * 0이면 남은 수가 0일 때만 싣는다. 범위 밖이면 0.1을 쓴다.
 */
export function quotaWarnRatio() {
  return envFloat("MEMENTO_QUOTA_WARN_RATIO", 0.1, { min: 0, max: 1, fallback: true });
}

/** 데이터베이스 설정 (PostgreSQL) - POSTGRES_* 우선, DB_* 호환 */
export const DB_HOST            = process.env.POSTGRES_HOST || process.env.DB_HOST || "";
export const DB_PORT            = envInt("POSTGRES_PORT", null, { min: 1, max: 65535 }) ?? envInt("DB_PORT", 5432, { min: 1, max: 65535 });
export const DB_NAME            = process.env.POSTGRES_DB || process.env.DB_NAME || "";
export const DB_USER            = process.env.POSTGRES_USER || process.env.DB_USER || "";
export const DB_PASSWORD        = process.env.POSTGRES_PASSWORD || process.env.DB_PASSWORD || "";
export const DB_MAX_CONNECTIONS = envInt("DB_MAX_CONNECTIONS", 20, { min: 2 });
export const DB_IDLE_TIMEOUT_MS = envInt("DB_IDLE_TIMEOUT_MS", 30000, { min: 0 });
/**
 * Primary 풀이 유휴 상태에서도 열어 두는 연결 수. 요청 사이 간격이 DB_IDLE_TIMEOUT_MS보다 길어도 연결을 새로 맺지 않는다.
 * DB_MAX_CONNECTIONS보다 작아야 하며, 넘으면 기본값을 쓰고 설정 문제로 기록한다.
 */
export const DB_MIN_CONNECTIONS = envInt("DB_MIN_CONNECTIONS", Math.min(2, DB_MAX_CONNECTIONS - 1),
  { min: 0, max: DB_MAX_CONNECTIONS - 1, fallback: true });
export const DB_CONN_TIMEOUT_MS = envInt("DB_CONN_TIMEOUT_MS", 10000, { min: 0 });

/** GET /health/ready의 DB 확인 상한(ms). 와치독 curl 상한 5초보다 짧아야 한다. */
export const HEALTH_READY_DB_TIMEOUT_MS = envInt("MEMENTO_HEALTH_READY_DB_TIMEOUT_MS", 2000, { min: 100, max: 4500, fallback: true });
/** SIGTERM/SIGINT 종료 절차 전체 상한(ms). 0이면 상한 없음. 워커 배수 상한 30초보다 길고 systemd 기본 정지 상한 90초보다 짧다. */
export const SHUTDOWN_DEADLINE_MS = envInt("MEMENTO_SHUTDOWN_DEADLINE_MS", 60000, { min: 0, fallback: true });

/** 설정 값 문제가 있을 때 기동을 멈출지 여부(종료 코드 78). 기본은 경고만 남긴다. */
export const CONFIG_STRICT = envBool("MEMENTO_CONFIG_STRICT", false);
export const DB_REQUIRE_RLS = envBool("MEMENTO_DB_REQUIRE_RLS", false);

/**
 * 사용처가 호출 시점에 읽는 변수. 사용처는 같은 도우미와 같은 인자로 읽고,
 * 여기서는 모듈 적재 때 한 번 읽어 값 문제를 기동 검사 목록에 올린다.
 */
export const DEFAULT_SCORE_UPDATE_BATCH      = 200;
export const DEFAULT_SESSION_KEY_RECHECK_MS  = 30_000;
export const DEFAULT_DB_STATEMENT_TIMEOUT_MS = 30000;
export const DEFAULT_DB_LOCK_RETRY_MAX       = 3;
export const MAX_DB_LOCK_RETRY_MAX           = 10;
envInt("MEMENTO_SCORE_UPDATE_BATCH", DEFAULT_SCORE_UPDATE_BATCH, { min: 0, fallback: true });
envInt("MEMENTO_DB_LOCK_RETRY_MAX", DEFAULT_DB_LOCK_RETRY_MAX, { min: 0, max: MAX_DB_LOCK_RETRY_MAX, fallback: true });
envInt("MEMENTO_SESSION_KEY_RECHECK_MS", DEFAULT_SESSION_KEY_RECHECK_MS, { min: 0, fallback: true });
envInt("MEMENTO_KEY_ROTATION_GRACE_HOURS", DEFAULT_KEY_ROTATION_GRACE_HOURS, { min: 0, max: MAX_KEY_ROTATION_GRACE_HOURS, fallback: true });
envInt("MEMENTO_KEY_LAST_USED_INTERVAL_SEC", DEFAULT_KEY_LAST_USED_INTERVAL_SEC, { min: 0, max: MAX_KEY_LAST_USED_INTERVAL_SEC, fallback: true });
envInt("DB_STATEMENT_TIMEOUT_MS", DEFAULT_DB_STATEMENT_TIMEOUT_MS, { min: 0 });
envEnum("MEMENTO_SEMANTIC_THRESHOLD_MODE", ["inner", "outer"], "inner");
envEnum("MEMENTO_LLM_CLI_TOOL_APPROVAL", ["none", "all"], "none");

/**
 * 사용처가 값을 직접 비교하는 스위치. 사용처의 해석은 그대로 두고, 값이 있으면서 문서에 적힌 값이
 * 아닌 경우만 기동 검사 목록에 올린다. 세 번째 인자는 그 경우 사용처가 적용하는 값이다.
 */
envEnum("MEMENTO_SECURITY_PROFILE", ["standard", "strict"], "standard");
envEnum("MEMENTO_SESSION_ID_POLICY", ["warn", "enforce"], securityDefault(process.env, "MEMENTO_SESSION_ID_POLICY", "warn"));
envEnum("MEMENTO_ADMIN_AUTH_BACKOFF", ["on", "off"], "on");
envEnum("MEMENTO_REMEMBER_DUPLICATE_GUARD", ["true", "false"], "false");
envEnum("MEMENTO_TOOL_ARGS_VALIDATION", ["off", "warn", "enforce"], "enforce", { emptyOnly: true });
envEnum("MEMENTO_OAUTH_REDIRECT_CHECK", ["warn", "enforce"], "enforce");
envEnum("MEMENTO_CORS_MODE", ["reflect", "observe", "allowlist"], "allowlist");
envEnum("MEMENTO_FRAME_OPTIONS", ["deny", "off"], "deny");
envEnum("MEMENTO_SSE_QUERY_KEY", ["allow", "deny"], "deny");

/**
 * true와 false만 값으로 정한 논리 스위치. 사용처의 비교는 그대로 두고, 두 값이 아닌 값은 기동 검사 목록에 올린다.
 * 두 번째 인자는 그 경우 사용처가 적용하는 값이다.
 */
for (const name of [
  "MEMENTO_WORKSPACE_GATE", "MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN",
  "ENABLE_RECONSOLIDATION", "ENABLE_SPREADING_ACTIVATION", "UPDATE_REQUIRE_SIGNED_TAG",
  "MEMENTO_AUTH_DISABLED", "REDIS_ENABLED", "REDIS_SENTINEL_ENABLED", "MEMENTO_REDIS_SESSION_FAIL_CLOSED",
  "EMBEDDING_SUPPORTS_DIMS_PARAM", "MEMENTO_RERANKER_ENABLED", "MEMENTO_CASE_BACKPROP_ENABLED",
  "UPDATE_CHECK_DISABLED", "ENABLE_OPENAPI", "MCP_ALLOW_AUTO_DCR_REGISTER"
]) envBool(name, false);
envBool("MEMENTO_REMEMBER_ATOMIC", true);
envBool("CACHE_ENABLED", REDIS_ENABLED);
for (const name of ["LLM_CONCURRENCY_ENABLED", "MCP_STRICT_ORIGIN"]) envBool(name, true);
envBool("MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE", securityDefault(process.env, "MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE", true));

/**
 * 스케줄러·워커 같은 백그라운드 작업이 동시에 점유할 수 있는 Primary 풀 연결 상한.
 * 기본값은 DB_MAX_CONNECTIONS 의 40% 이며, 나머지는 요청 경로(remember/recall/health) 몫으로
 * 남긴다. 상한을 넘는 백그라운드 획득은 실패하지 않고 FIFO 큐에서 슬롯이 빌 때까지 기다린다.
 */
export const DB_BACKGROUND_MAX_CONNECTIONS = (() => {
  const fallback  = Math.max(1, Math.floor(DB_MAX_CONNECTIONS * 0.4));
  const parsed    = Number.parseInt(process.env.DB_BACKGROUND_MAX_CONNECTIONS ?? "", 10);
  const requested = Number.isInteger(parsed) && parsed >= 1 ? parsed : fallback;
  const ceiling   = Math.max(1, DB_MAX_CONNECTIONS - 1);
  return Math.min(ceiling, requested);
})();

/** 백그라운드 슬롯 대기 상한(ms). 넘기면 해당 작업만 실패하고 다음 회차에 재시도한다. */
export const DB_BACKGROUND_WAIT_MAX_MS = (() => {
  const parsed = Number.parseInt(process.env.DB_BACKGROUND_WAIT_MAX_MS ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 120000;
})();

/** pgvector 익스텐션이 설치된 스키마 (public이 아닌 경우 지정, 미설정 시 서버 시작 시 자동 감지) */
export let PGVECTOR_SCHEMA      = process.env.PGVECTOR_SCHEMA || "";

/**
 * SET search_path 문자열 생성
 * @param {string} schema - 주 스키마 (예: "agent_memory")
 * @returns {string} "SET search_path TO agent_memory, <pgvector_schema>, public"
 */
export function buildSearchPath(schema) {
  const parts = [schema];
  if (PGVECTOR_SCHEMA) parts.push(PGVECTOR_SCHEMA);
  parts.push("public");
  return `SET search_path TO ${parts.join(", ")}`;
}

/** 진행 중이거나 끝난 pgvector 스키마 감지. 실패하면 비워 다음 연결이 다시 감지한다. */
let _pgvectorDetection = null;

/**
 * 넘겨받은 연결로 pgvector 익스텐션 스키마를 한 번 감지한다.
 *
 * PGVECTOR_SCHEMA 환경변수가 미설정이고 pgvector가 public이 아닌 스키마에 설치된 경우,
 * pg_extension 카탈로그에서 실제 스키마를 감지하여 PGVECTOR_SCHEMA를 갱신한다.
 * 연결 풀의 onConnect가 search_path를 걸기 전에 부르므로, 풀을 거치지 않고 받은 연결에 직접 질의한다.
 *
 * @param {{ query: Function }} client - 연결 하나(pg.Client)
 * @returns {Promise<void>}
 */
export function ensurePgvectorSchema(client) {
  if (PGVECTOR_SCHEMA) return Promise.resolve();
  if (!_pgvectorDetection) {
    _pgvectorDetection = client.query(
      `SELECT n.nspname
       FROM pg_extension e
       JOIN pg_namespace n ON e.extnamespace = n.oid
       WHERE e.extname = 'vector'`
    ).then((result) => {
      const detected = result.rows[0]?.nspname;
      if (detected && detected !== "public") PGVECTOR_SCHEMA = detected;
    }, (err) => {
      _pgvectorDetection = null;
      noteIgnoredError("config.pgvector_schema", err);
      // pgvector 미설치 또는 쿼리 실패 시 무시 — 빈 문자열 유지
    });
  }
  return _pgvectorDetection;
}

/**
 * pgvector 익스텐션 스키마 자동 감지. 서버 시작 시 1회 호출.
 *
 * 풀에서 연결 하나를 빌려 감지한다. 새 연결이면 풀의 onConnect가 이미 감지를 시작했으므로 같은 결과를 기다린다.
 *
 * @param {import("pg").Pool} pool - PostgreSQL 연결 풀
 */
export async function detectPgvectorSchema(pool) {
  if (PGVECTOR_SCHEMA) return;   // 명시 설정 있으면 스킵

  let client;
  try {
    client = await pool.connect();
    await ensurePgvectorSchema(client);
  } catch (err) {
    noteIgnoredError("config.pgvector_schema", err);
  } finally {
    client?.release();
  }
}

/** Rate Limiting */
export const RATE_LIMIT_WINDOW_MS    = envInt("RATE_LIMIT_WINDOW_MS", 60_000, { min: 1 });
export const RATE_LIMIT_MAX_REQUESTS = envInt("RATE_LIMIT_MAX_REQUESTS", 120, { min: 1 });
export const RATE_LIMIT_PER_IP       = envInt("RATE_LIMIT_PER_IP", 30, { min: 1 });
export const RATE_LIMIT_PER_KEY      = envInt("RATE_LIMIT_PER_KEY", 100, { min: 1 });

/**
 * 신뢰 가능한 리버스 프록시 hop 수. MEMENTO_TRUSTED_PROXIES가 있으면 쓰지 않는다.
 * 미설정 시(undefined) X-Forwarded-For를 읽지 않고 소켓 주소를 쓴다.
 * 0 설정 시 XFF 무시. N≥1 설정 시 XFF 체인의 우측에서 N번째 항목 채택.
 * hop 수 방식은 프록시를 거치지 않은 직접 접속을 구별하지 못한다.
 */
export const TRUST_PROXY_HOPS = process.env.TRUST_PROXY_HOPS !== undefined
  ? envInt("TRUST_PROXY_HOPS", 0, { min: 0 })
  : undefined;

/**
 * 신뢰 리버스 프록시의 주소 대역(쉼표 구분, 단일 주소 허용).
 * 소켓 상대 주소가 이 목록에 들 때만 X-Forwarded-For와 X-Forwarded-Proto를 읽는다.
 * 항목 하나라도 대역 표기가 아니면 목록 전체를 쓰지 않고 not_cidr_list로 기록한다.
 *
 * @type {readonly string[]|null}
 */
export const TRUSTED_PROXIES = (() => {
  const raw  = process.env.MEMENTO_TRUSTED_PROXIES;
  const list = parseEnvList(raw);
  if (list.length === 0) return null;
  if (list.some((entry) => parseCidr(entry) === null)) {
    noteConfigIssue("MEMENTO_TRUSTED_PROXIES", raw, "not_cidr_list", null, true);
    return null;
  }
  return Object.freeze(list);
})();

/**
 * 공개 주소 목록(쉼표 구분, 예: https://memory.example.com,https://mcp.example.org). OAuth issuer, resource,
 * resource_metadata를 요청 Host와 같은 항목으로 만들고, 같은 항목이 없으면 첫 항목을 쓴다.
 * http(s) origin만 받으며, 경로가 붙은 항목은 쓰지 않고 not_origin으로 기록한다.
 * 비어 있으면 루프백 Host 요청만 요청 헤더로 주소를 만들고, 그 밖의 Host에는 OAuth 메타데이터를 내지 않는다.
 */
export const PUBLIC_URLS = Object.freeze(parseEnvList(process.env.MEMENTO_PUBLIC_URL).flatMap((raw) => {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (url && (url.protocol === "https:" || url.protocol === "http:") && url.pathname === "/"
      && !url.search && !url.hash && !url.username && !url.password) {
    return [url.origin];
  }
  noteConfigIssue("MEMENTO_PUBLIC_URL", raw, "not_origin", null, true);
  return [];
}));

const DEFAULT_TRUSTED_ORIGINS = [
  "https://claude.ai",
  "https://chatgpt.com",
  "https://platform.openai.com",
  "https://copilot.microsoft.com",
  "https://gemini.google.com",
];

export const OAUTH_TRUSTED_ORIGINS = [
  ...DEFAULT_TRUSTED_ORIGINS,
  ...parseEnvList(process.env.OAUTH_TRUSTED_ORIGINS),
];

/** 하위 호환: 정확한 URI 허용 목록 (기존 환경변수 지원) */
export const OAUTH_ALLOWED_REDIRECT_URIS = parseEnvList(process.env.OAUTH_ALLOWED_REDIRECT_URIS);

/** 업데이트 체크 설정 */
export const UPDATE_CHECK_DISABLED       = process.env.UPDATE_CHECK_DISABLED === "true";
export const UPDATE_CHECK_INTERVAL_HOURS = envFloat("UPDATE_CHECK_INTERVAL_HOURS", 24, { min: 0 });

/** OpenAPI 스펙 엔드포인트 활성화 (GET /openapi.json) */
export const ENABLE_OPENAPI = process.env.ENABLE_OPENAPI === "true";


/**
 * api_keys 조회 실패로 인증을 판정하지 못한 MCP 요청의 응답 상태.
 * 401(기본)은 키 무효와 같은 응답을, 503은 Retry-After와 함께 일시 장애 응답을 보낸다.
 */
export const AUTH_STORE_UNAVAILABLE_STATUS = Number(envEnum("MEMENTO_AUTH_STORE_UNAVAILABLE_STATUS", ["401", "503"], "401"));

/**
 * MCP 세션 ID 수신 처리 방식. 호출 시점의 MEMENTO_SESSION_ID_POLICY를 읽는다.
 * warn(기본)은 쿼리스트링 수신과 서버 발급 형식이 아닌 ID의 복구를 기록만 하고 통과시킨다.
 * enforce는 쿼리 ID에 400, 서버 발급 형식이 아닌 ID의 복구에 404로 응답한다.
 *
 * @returns {"warn"|"enforce"}
 */
export function sessionIdPolicy() {
  const raw = process.env.MEMENTO_SESSION_ID_POLICY;
  if (raw === "enforce" || raw === "warn") return raw;
  return securityDefault(process.env, "MEMENTO_SESSION_ID_POLICY", "warn");
}

/**
 * OAuth Dynamic Client Registration 자동 등록 허용 (기본 false)
 *
 * false(기본): /authorize에서 미등록 client_id의 자동 등록 차단 → invalid_client 반환
 * true: 기존 자동 등록 허용 (개발/테스트 환경 전용)
 */
export const ALLOW_AUTO_DCR_REGISTER = process.env.MCP_ALLOW_AUTO_DCR_REGISTER === "true";

/** SSE 연결 설정 */
export const SSE_HEARTBEAT_INTERVAL_MS   = envInt("SSE_HEARTBEAT_INTERVAL_MS", 25000, { min: 1000 });
export const SSE_MAX_HEARTBEAT_FAILURES  = envInt("SSE_MAX_HEARTBEAT_FAILURES", 10, { min: 1 });
export const SSE_RETRY_MS                = envInt("SSE_RETRY_MS", 5000, { min: 0 });

/** 장기 세션 idle reflect 설정 */
export const IDLE_REFLECT_HOURS          = envFloat("MCP_IDLE_REFLECT_HOURS", 24, { min: 0 });

/**
 * Origin 헤더 엄격 검증 (DNS rebinding 방어). 기본 true이고 false로 둘 때만 끈다.
 * 켜져 있으면 허용 목록(claude.ai, chatgpt.com, OAUTH_TRUSTED_ORIGINS, ALLOWED_ORIGINS, 루프백)에 없는 Origin의 요청을 403으로 거부한다.
 * Origin 헤더가 없는 요청(CLI, 서버 간 호출)은 검사하지 않는다.
 */
export const STRICT_ORIGIN               = process.env.MCP_STRICT_ORIGIN !== "false";

/**
 * 분할(splitLongFragments) 전용 LLM 체인 설정을 해석한다.
 * 전역 LLM_PRIMARY/LLM_FALLBACKS와 독립적으로 provider를 선택할 수 있게 한다.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {Array<object>|null} 엔트리 배열, 또는 미설정/파싱실패 시 null
 */
export function resolveSplitChainConfig(env = process.env) {
  const primary = env.MEMENTO_SPLIT_LLM_PRIMARY;
  const rawFb   = env.MEMENTO_SPLIT_LLM_FALLBACKS;
  if (!primary && !rawFb) return null;

  let fallbacks = [];
  if (rawFb) {
    try {
      const parsed = JSON.parse(rawFb);
      if (!Array.isArray(parsed)) {
        console.warn("[config] MEMENTO_SPLIT_LLM_FALLBACKS must be a JSON array, ignoring split chain");
        return null;
      }
      fallbacks = parsed;
    } catch (err) {
      console.warn(`[config] MEMENTO_SPLIT_LLM_FALLBACKS parse failed: ${err.message}, ignoring split chain`);
      return null;
    }
  }

  const entries = [];
  if (primary) entries.push({ provider: String(primary).toLowerCase() });
  for (const fb of fallbacks) {
    if (typeof fb === "string") entries.push({ provider: fb.toLowerCase() });
    else if (fb && typeof fb === "object" && fb.provider) entries.push(fb);
  }
  return entries.length > 0 ? entries : null;
}

/**
 * remember 중복 적중 시 기존 파편을 고치지 않고 상태만 알릴지 여부. 기본 false.
 * 호출 시점의 환경 값을 읽는다.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {boolean}
 */
export function isRememberDuplicateGuardEnabled(env = process.env) {
  return env.MEMENTO_REMEMBER_DUPLICATE_GUARD === "true";
}

const SCORE_MIN_DELTA_ENV_NAMES = new Set(["MEMENTO_DECAY_MIN_DELTA", "MEMENTO_UTILITY_MIN_DELTA"]);

/**
 * 감쇠, utility 갱신의 최소 변화량 원본 값. 통합 실행마다 다시 읽으므로 호출 시점의 값을 돌려준다.
 *
 * @param {string} name MEMENTO_DECAY_MIN_DELTA 또는 MEMENTO_UTILITY_MIN_DELTA
 * @returns {string|undefined}
 */
export function scoreMinDeltaEnv(name) {
  if (!SCORE_MIN_DELTA_ENV_NAMES.has(name)) throw new RangeError(`지원하지 않는 최소 변화량 환경 변수: ${name}`);
  return process.env[name];
}

/* ─────────────────────────────────────────────────────────────
 * 모듈 적재 때 한 번 읽는 값
 * ───────────────────────────────────────────────────────────── */

/** NODE_ENV. production이 아니면 로그 기본 레벨이 debug다. */
export const NODE_ENV  = process.env.NODE_ENV || "";
/** 로그 레벨. 비우면 NODE_ENV에 따라 debug 또는 info다. */
export const LOG_LEVEL = process.env.LOG_LEVEL || "";

/** 응답 압축을 시작할 최소 바이트(기본 1KB)와 gzip 압축 수준(0~9, 기본 6). 범위 밖이면 기본값을 쓴다. */
export const MIN_COMPRESS_SIZE = envInt("MIN_COMPRESS_SIZE", 1024, { min: 0, fallback: true });
export const COMPRESSION_LEVEL = envInt("COMPRESSION_LEVEL", 6, { min: 0, max: 9, fallback: true });

/** 관리 콘솔 지표 표본 수집의 시작 상태 */
export const ADMIN_METRICS_SAMPLING_MODE = readAdminMetricsSampling(process.env);

/** 에피소드 연속성 조회 캐시 유지 시간(ms) */
export const EPISODE_CONTINUITY_CACHE_TTL_MS = envInt("EPISODE_CONTINUITY_CACHE_TTL_MS", 5000, { min: 0, fallback: true });
/** 품질 평가 대기열 상한 */
export const EVALUATOR_MAX_QUEUE = envInt("EVALUATOR_MAX_QUEUE", 100, { min: 1, fallback: true });
/** batch_remember 한 요청의 본문 합계 상한(문자) */
export const BATCH_REMEMBER_MAX_TOTAL_CHARS = envInt("BATCH_REMEMBER_MAX_TOTAL_CHARS", 200_000, { min: 1, fallback: true });

/* ─────────────────────────────────────────────────────────────
 * 호출할 때마다 읽는 값. 운영 중 환경을 바꾸면 다음 호출부터 반영된다.
 * ───────────────────────────────────────────────────────────── */

/** 세션 회전 요청의 IP당 분당 허용 횟수. 양의 정수가 아니면 5다. */
export function rotateRateLimitPerMin() {
  return envInt("MEMENTO_ROTATE_RATE_LIMIT_PER_MIN", 5, { min: 1, fallback: true });
}
/** /health 상세 응답의 작업자 식별자 */
export const workerId = () => process.env.WORKER_ID || "single";
/** CORS 처리 방식 */
export const corsMode = () => readCorsMode(process.env);
/** OAuth redirect_uri 검사 방식 */
export const oauthRedirectCheckMode = () => readOauthRedirectCheck(process.env);
/** 레거시 SSE의 쿼리스트링 키 허용 방식 */
export const sseQueryKeyMode = () => readSseQueryKey(process.env);
/** 도구 인자 검사 방식 */
export const toolArgsValidationMode = () => readToolArgsValidation(process.env);
/** 입력과 정책 거부를 도구 결과(isError)로 돌려줄지, JSON-RPC 오류로 돌려줄지 */
export function inputErrorFormat() {
  return envEnum("MEMENTO_INPUT_ERROR_FORMAT", ["tool", "protocol"], "tool");
}
inputErrorFormat();
/** 도구 인자 검사에서 모르는 인자를 오류 대신 무시할지 여부 */
export const toolArgsAllowUnknown   = () => isLiteralTrue(process.env, "MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN");
/** remember 할당량 확인과 저장을 한 트랜잭션으로 할지 여부. false로 둘 때만 꺼진다. */
export const rememberAtomicEnabled = () => isNotLiteralFalse(process.env, "MEMENTO_REMEMBER_ATOMIC");
/** 질의 프로파일 스위치의 원본 값("true", "false", 미설정) */
export const queryProfileSetting = () => process.env.MEMENTO_QUERY_PROFILE_ENABLED;
/** 사례 보상 역전파 스위치 */
export const caseBackpropEnabled = () => process.env.MEMENTO_CASE_BACKPROP_ENABLED === "true";
/** recall 최소 유사도 하한. 미설정이거나 숫자가 아니면 null이고 하한을 걸지 않는다. */
export const recallMinSimFloor = () => envFloat("MEMENTO_RECALL_MIN_SIM_FLOOR", null);
/** 재통합(링크 가중치 조정) 스위치 */
export const reconsolidationEnabled = () => isLiteralTrue(process.env, "ENABLE_RECONSOLIDATION");
/** 배치 작업 전용 DB 주소. 비우면 주 DB를 쓴다. */
export const batchDatabaseUrl = () => process.env.BATCH_DATABASE_URL || null;
/** 벡터 색인 강제 사용 방식 */
export const vectorForceIndexMode = () => readVectorForceIndex(process.env);
/** 업데이트 확인에 쓰는 GitHub 토큰 */
export const githubToken = () => process.env.GITHUB_TOKEN;
/** 업데이트 적용 전에 git 태그 서명을 확인할지 여부 */
export const updateRequireSignedTag = () => isLiteralTrue(process.env, "UPDATE_REQUIRE_SIGNED_TAG");
/** 실행 환경 표시(docker 등). 설치 방식 판정에 쓴다. */
export const installRuntime = () => process.env.MEMENTO_RUNTIME;

/** 휴지통에 넣은 파편을 완전히 지우기까지의 기본 일수 */
export const DEFAULT_TRASH_RETENTION_DAYS = 30;

/**
 * 휴지통 보관 일수. 호출 시점의 MEMENTO_TRASH_RETENTION_DAYS를 읽는다.
 *
 * @returns {number}
 */
export function trashRetentionDays() {
  return envInt("MEMENTO_TRASH_RETENTION_DAYS", DEFAULT_TRASH_RETENTION_DAYS, { min: 1, max: 3650, fallback: true });
}
trashRetentionDays();

/** 프로젝트로 보지 않을 workspace 패턴의 원문. 호출 시점의 MEMENTO_WORKSPACE_REJECT_PATTERNS를 읽는다. */
export const workspaceRejectPatterns = () => process.env.MEMENTO_WORKSPACE_REJECT_PATTERNS ?? "";
