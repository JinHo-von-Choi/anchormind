/**
 * AutoReflect - 세션 종료 시 자동 reflect 오케스트레이터
 *
 * 작성자: 최진호
 * 작성일: 2026-02-28
 *
 * 세션 종료/만료 시점에 SessionActivityTracker 로그를 기반으로
 * MemoryManager.reflect()를 자동 호출한다.
 *
 * Gemini CLI 가용 시: 활동 로그 기반 구조화 요약 생성 후 reflect
 * Gemini CLI 불가 시: 최소 fact 파편(세션 메타데이터)만 생성
 */

import { SessionActivityTracker } from "./SessionActivityTracker.js";
import { MemoryManager } from "../MemoryManager.js";
import { geminiCLIJson, isGeminiCLIAvailable } from "../../gemini.js";
import { logDebug, logInfo, logWarn } from "../../logger.js";
import { sessionRef } from "../../logging/session-ref.js";
import { MEMORY_CONFIG } from "../../../config/memory.js";
import { WRITE_ENTRIES } from "../write/WriteGate.js";
import { EgressSkippedError } from "../../llm/EgressPolicy.js";
import { checkPermission } from "../../rbac.js";
import { followAliases } from "../../keys/workspace-alias.js";

/** 빈 세션 판정 최소 지속시간 (밀리초) */
export const MIN_SESSION_DURATION_MS = 30_000;

/** Gemini CLI 호출 타임아웃 (밀리초)
 *
 * 외부 게이트웨이(claude.ai MCP 프록시) 60s 컷오프 대비 30s 마진 확보.
 * 40_000 → 30_000으로 단축. 회귀 방지용 export — tests/unit/auto-reflect.test.js가 이 값을 검증한다.
 * 절대 40_000 이상으로 되돌리지 말 것.
 */
export const GEMINI_TIMEOUT_MS = 30_000;

/**
 * 세션에 대한 자동 reflect 수행
 *
 * @param {string} sessionId
 * @param {string} [agentId="default"]
 * @param {{ keyId?: string|null, workspace?: string|null }} [context] - 외부 전송 정책 문맥(세션의 키와 기본 workspace).
 *        생략하면 키 문맥 없이 단계 기본값을 쓴다
 * @returns {Promise<Object|null>} reflect 결과 또는 null
 */
export async function autoReflect(sessionId, agentId = "default", context = {}) {
  if (!sessionId) return null;

  try {
    const activity = await SessionActivityTracker.getActivity(sessionId);

    /** 활동 로그가 없거나 이미 reflected 상태 */
    if (!activity || activity.reflected) return null;

    /** skip 판정: 빈 세션 또는 사용자가 이미 명시적 remember로 파편을 저장한 세션 */
    if (_shouldSkipReflect(activity)) {
      logDebug(`[AutoReflect] Skipping reflect for session: ${sessionRef(sessionId)}`);
      await SessionActivityTracker.markReflected(sessionId);
      return { count: 0, fragments: [], skipped: true, reason: "skip_gated" };
    }

    const mgr    = MemoryManager.getInstance();
    const egress = reflectEgressContext(context, activity);

    /** 요약은 세션 키로 저장한다. 비활성이거나 쓰기 권한이 없는 키의 세션은 요약하지 않는다. */
    if (!(await canReflectAs(egress.keyId))) {
      logDebug(`[AutoReflect] Key cannot write, skipping reflect for session: ${sessionRef(sessionId)}`);
      await SessionActivityTracker.markReflected(sessionId);
      return { count: 0, fragments: [], skipped: true, reason: "key_not_writable" };
    }

    if (await isGeminiCLIAvailable()) {
      const named = await currentWorkspaceNames(egress, activity);
      return await _reflectWithGemini(mgr, sessionId, agentId, named.activity, named.context);
    }

    /** Gemini 불가 시: 저품질 메타 요약 생성 방지를 위해 reflect 스킵 */
    logDebug(`[AutoReflect] Gemini CLI unavailable, skipping reflect for session: ${sessionRef(sessionId)}`);
    await SessionActivityTracker.markReflected(sessionId);
    return { count: 0, fragments: [], skipped: true, reason: "gemini_unavailable" };
  } catch (err) {
    logWarn(`[AutoReflect] Failed for session ${sessionRef(sessionId)}: ${err.message}`);
    return null;
  }
}

/**
 * AutoReflect의 외부 전송 문맥. 호출자가 키를 넘기지 않았으면(세션 레코드 없음) 세션 활동 기록에 남은 소유 키를 쓴다.
 *
 * @param {{ keyId?: string|null, workspace?: string|null }} context
 * @param {{ keyId?: string|null, workspace?: string|null }} activity
 * @returns {{ keyId?: string|null, workspace?: string|null }}
 */
export function reflectEgressContext(context, activity) {
  if (context?.keyId !== undefined) return context;
  if (!activity || !Object.hasOwn(activity, "keyId")) return context ?? {};
  return { keyId: activity.keyId ?? null, workspace: context?.workspace ?? activity.workspace ?? null };
}

/**
 * 세션이 적어 둔 workspace 이름을 지금의 별칭으로 바꾼다. 세션 도중에 workspace를 합치면 요약이 옛 이름으로 저장되기 때문이다.
 *
 * @param {{ keyId?: string|null, workspace?: string|null }} context
 * @param {{ workspaces?: string[] }} activity
 * @param {(keyId: string|null) => Promise<Map<string, string>>} [aliasesOf]
 * @returns {Promise<{ context: object, activity: object }>}
 */
export async function currentWorkspaceNames(context, activity, aliasesOf) {
  const keyId       = context?.keyId ?? null;
  const [workspace] = await followAliases(keyId, context?.workspace ? [context.workspace] : [], aliasesOf);
  return {
    context : workspace === undefined ? context : { ...context, workspace },
    activity: Array.isArray(activity?.workspaces)
      ? { ...activity, workspaces: await followAliases(keyId, activity.workspaces, aliasesOf) } : activity
  };
}

/**
 * 이 키로 reflect를 저장할 수 있는가. master(null)는 항상 된다. 키 저장소에 닿지 못하면 던져서 이번 회차를
 * 건너뛰고(reflected로 표시하지 않는다) 다음 주기에 다시 본다.
 *
 * @param {string|null|undefined} keyId
 * @returns {Promise<boolean>}
 */
async function canReflectAs(keyId) {
  if (keyId == null) return true;
  const { validateApiKeyById } = await import("../../admin/ApiKeyStore.js");
  const key = await validateApiKeyById(keyId);
  if (!key.valid && key.reason === "store_unavailable") throw new Error("api key store unavailable");
  return key.valid === true && checkPermission(key.permissions, "reflect", false).allowed;
}

/**
 * 자동 reflect 결과를 저장할 범위. 세션의 소유 키와 키 기본 workspace를 넘기고, 세션 요청이 workspace를
 * 하나만 썼으면 그 workspace에 저장한다. 여러 workspace를 쓴 세션은 키 기본값(없으면 전역)에 둔다.
 * 예전에는 키와 workspace를 넘기지 않아 모든 사용자의 자동 요약이 master 전역 파편이 됐다.
 *
 * @param {{ keyId?: string|null, workspace?: string|null }} context - 세션 키와 키 기본 workspace
 * @param {{ workspaces?: string[] }} activity
 * @returns {{ _keyId: string|null, _defaultWorkspace: string|null, workspace?: string }}
 */
export function reflectStorageScope(context, activity) {
  const used = Array.isArray(activity?.workspaces) ? activity.workspaces : [];
  return {
    _keyId           : context?.keyId ?? null,
    _defaultWorkspace: context?.workspace ?? null,
    ...(used.length === 1 ? { workspace: used[0] } : {})
  };
}

/**
 * 도구 활동만 서술한 문장. 자동 reflect의 입력은 도구 호출 수, 검색 키워드, 소요 시간뿐이라 요약 모델이 사실 대신
 * "forget 도구를 4회 실행했다", "관련 정보를 검색했다" 같은 문장을 만든다. 이런 문장은 프롬프트의 자기참조 금지
 * 규칙 위반이고, 저장되면 검색 결과에 섞인다. 자동 reflect 결과에만 적용한다(에이전트가 직접 부른 reflect는 대상이 아니다).
 */
const ACTIVITY_PATTERNS = Object.freeze([
  /(?:도구|recall|remember|forget|reflect|context|batch_remember|amend|link|리콜|컨텍스트)[^.]{0,30}?\d+\s*회씩?\s*(?:호출|사용|실행|시도)/i,
  /(?:recall|remember|forget|reflect|context|batch_remember|amend|link|memory_\w+|리콜|메모리)\s*(?:\S+\s*)?도구/i,
  /도구(?:를|가|와)\s*\S*\s*(?:\d+\s*회|호출|사용|실행)/,
  /(?:정보|기억|내용|파편|컨텍스트)(?:들)?(?:을|를)?\s*(?:검색|조회|리콜)(?:했|하였|함|을 시도|를 시도)/,
  /\d+\s*회(?:의|씩)?\s*(?:recall|remember|forget|reflect|context|batch_remember|amend|link)\b/i,
  /\b(?:recall|remember|forget|reflect|context|batch_remember|amend|link)\s*(?:호출|명령|조작)/i,
  /일치하는 (?:결과|파편)가 없/,
  /기억(?:으)?로 저장하지 않/,
  /\b(?:called|used|invoked|executed|ran|attempted)\b[^.]{0,60}\b\d+\s+times?\b/i,
  /\b(?:recall|remember|forget|reflect|context|batch_remember|amend|link)\s+(?:tools?|operations?|calls?)\b/i,
  /\bmemory fragments? (?:were|was) (?:created|accessed)\b/i,
  /\bno (?:stored )?memory (?:data|fragments?)\b/i
]);

/**
 * @param {unknown} text
 * @returns {boolean}
 */
export function isActivityStatement(text) {
  return typeof text === "string" && ACTIVITY_PATTERNS.some(re => re.test(text));
}

/**
 * 요약 결과에서 도구 활동 서술을 뺀다. 남은 사실이 없으면 모든 배열이 비고 narrative_summary가 null이다.
 *
 * @param {Object} result 요약 모델의 JSON
 * @returns {{ result: Object, dropped: number }}
 */
export function dropActivityStatements(result) {
  let dropped = 0;
  const keep  = (arr) => (Array.isArray(arr) ? arr : []).filter(item => {
    const isActivity = isActivityStatement(item);
    if (isActivity) dropped++;
    return !isActivity;
  });
  let narrative = result?.narrative_summary || null;
  if (isActivityStatement(narrative)) {
    narrative = null;
    dropped++;
  }
  const kept = {
    summary          : keep(result?.summary),
    decisions        : keep(result?.decisions),
    errors_resolved  : keep(result?.errors_resolved),
    new_procedures   : keep(result?.new_procedures),
    open_questions   : keep(result?.open_questions),
    narrative_summary: narrative
  };
  return { result: kept, dropped };
}

/**
 * dropActivityStatements 결과에 저장할 내용이 하나도 없는가.
 *
 * @param {Object} result
 * @returns {boolean}
 */
function isEmptyReflectResult(result) {
  const lists = [result.summary, result.decisions, result.errors_resolved, result.new_procedures, result.open_questions];
  return lists.every(list => list.length === 0) && !result.narrative_summary;
}

/**
 * Gemini CLI 기반 구조화 요약 reflect
 */
async function _reflectWithGemini(mgr, sessionId, agentId, activity, context = {}) {
  const { systemPrompt, userPrompt } = _buildReflectPrompts(sessionId, activity);

  try {
    const raw = await geminiCLIJson(userPrompt, {
      timeoutMs: GEMINI_TIMEOUT_MS,
      systemPrompt,
      egress   : { stage: "auto_reflect", keyId: context.keyId, workspace: context.workspace ?? null }
    });
    const { result, dropped } = dropActivityStatements(raw);
    if (dropped > 0) logDebug(`[AutoReflect] 도구 활동만 서술한 항목 ${dropped}건 제외: ${sessionRef(sessionId)}`);

    /** 모든 배열이 비고 서사도 없으면 skip (프롬프트가 빈 배열 반환을 명시적으로 허용하므로) */
    if (isEmptyReflectResult(result)) {
      logDebug(`[AutoReflect] Gemini returned all-empty arrays for session: ${sessionRef(sessionId)}`);
      await SessionActivityTracker.markReflected(sessionId);
      return { count: 0, fragments: [], skipped: true, reason: "gemini_empty_result" };
    }

    const reflectResult = await mgr.reflect({
      ...reflectStorageScope(context, activity),
      sessionId,
      agentId,
      summary:             result.summary,
      decisions:           result.decisions || [],
      errors_resolved:     result.errors_resolved || [],
      new_procedures:      result.new_procedures || [],
      open_questions:      result.open_questions || [],
      narrative_summary:   result.narrative_summary || null
    }, { writeEntry: WRITE_ENTRIES.AUTO_REFLECT });

    /** LEARNING: 접두사 항목은 ReflectProcessor가 저장 전에 접두사를 떼고 source를 learning_extraction으로 둔다. */

    await SessionActivityTracker.markReflected(sessionId);
    logInfo(`[AutoReflect] Gemini-based reflect completed for ${sessionRef(sessionId)}: ${reflectResult.count} fragments`);
    return reflectResult;

  } catch (err) {
    if (err instanceof EgressSkippedError) {
      logDebug(`[AutoReflect] Skipped by egress policy for ${sessionRef(sessionId)}: ${err.reason}`);
      await SessionActivityTracker.markReflected(sessionId);
      return { count: 0, fragments: [], skipped: true, reason: "egress_skipped" };
    }
    logWarn(`[AutoReflect] Gemini summarization failed, skipping reflect: ${err.message}`);
    await SessionActivityTracker.markReflected(sessionId);
    return { count: 0, fragments: [], skipped: true, reason: "gemini_error" };
  }
}

/**
 * 빈 세션 판정
 *
 * 다음 조건 중 하나라도 해당하면 빈 세션으로 간주:
 * - 세션 활동 로그(toolCalls)가 0건
 * - 생성된 파편이 0개
 * - 세션 지속시간 < 30초
 */
function _isEmptySession(activity) {
  const hasNoToolCalls = !activity.toolCalls || Object.keys(activity.toolCalls).length === 0;
  const hasNoFragments = !activity.fragments || activity.fragments.length === 0;

  let isTooShort;
  if (activity.startedAt && activity.lastActivity) {
    const durationMs = new Date(activity.lastActivity) - new Date(activity.startedAt);
    isTooShort       = durationMs < MIN_SESSION_DURATION_MS;
  } else {
    /** startedAt 또는 lastActivity 누락 시 지속시간 판정 불가 → 초단 세션 취급 */
    isTooShort = true;
  }

  return hasNoToolCalls || hasNoFragments || isTooShort;
}

/** 세션에 새로 남길 사실이 생겼을 수 있는 도구 */
const WRITE_TOOLS = ["remember", "batch_remember", "amend", "forget", "link", "unlink"];

/**
 * reflect 스킵 판정 (빈 세션 OR 사용자가 이미 명시적 remember로 파편을 저장한 세션)
 *
 * 다음 중 하나라도 해당하면 skip:
 * - activity가 null/undefined
 * - _isEmptySession이 true (toolCalls 없음 OR duration 부족)
 * - 기억을 쓰거나 고치거나 지운 호출이 없음 (조회만 한 세션에는 요약할 새 사실이 없다)
 * - fragments 배열 길이 >= 1 (이미 의미 있는 기록이 있으므로 중복 요약 불필요)
 * - 세그먼트 활동량(도구 호출 수 + 파편 수)이 minActivityForReflect 미만
 *   (세그먼트마다 AutoReflect가 발동해 산물·외부 LLM 호출이 폭증하는 것을 방지)
 *
 * 주의: _isEmptySession의 hasNoFragments 조건은 여기서 재사용하지 않는다.
 * fragments=0인 세션은 Gemini 요약 대상이므로 skip false를 반환해야 한다.
 *
 * @param {Object|null} activity
 * @returns {boolean}
 */
function _shouldSkipReflect(activity) {
  if (!activity) return true;

  /** toolCalls 없음 → 의미 없는 세션 */
  const hasNoToolCalls = !activity.toolCalls || Object.keys(activity.toolCalls).length === 0;
  if (hasNoToolCalls) return true;
  if (!WRITE_TOOLS.some(tool => activity.toolCalls[tool] > 0)) return true;

  /** duration < 30초 → 초단 세션 */
  let isTooShort;
  if (activity.startedAt && activity.lastActivity) {
    const durationMs = new Date(activity.lastActivity) - new Date(activity.startedAt);
    isTooShort       = durationMs < MIN_SESSION_DURATION_MS;
  } else {
    isTooShort = true;
  }
  if (isTooShort) return true;

  /** 사용자가 이미 명시적 remember로 파편을 저장한 세션 → 중복 요약 불필요 */
  const explicitCount = Array.isArray(activity.fragments) ? activity.fragments.length : 0;
  if (explicitCount >= 1) return true;

  /** 세그먼트당 활동량(도구 호출 수 + 파편 수)이 임계값 미만이면 skip */
  const toolCallTotal = Object.values(activity.toolCalls || {})
    .reduce((sum, n) => sum + (Number(n) || 0), 0);
  const activityTotal = toolCallTotal + explicitCount;
  if (activityTotal < MEMORY_CONFIG.sessionSegment.minActivityForReflect) return true;

  return false;
}

/**
 * 세션 소요 시간 계산
 */
function _calcDuration(startedAt, lastActivity) {
  if (!startedAt || !lastActivity) return "알 수 없음";

  const ms   = new Date(lastActivity) - new Date(startedAt);
  const mins = Math.floor(ms / 60000);

  if (mins < 1) return "1분 미만";
  if (mins < 60) return `${mins}분`;

  const hours = Math.floor(mins / 60);
  const rem   = mins % 60;
  return `${hours}시간 ${rem}분`;
}

/**
 * Reflect 프롬프트 쌍 생성 (순수 함수)
 *
 * memory-schemas.js의 remember 도구 가이드와 동일한 자기완결성 5원칙을 user prompt에 주입한다.
 * system prompt는 영어로 JSON-only 출력을 엄격히 지시한다.
 *
 * @param {string} sessionId
 * @param {Object} activity - SessionActivityTracker.getActivity 반환값
 * @returns {{ systemPrompt: string, userPrompt: string }}
 */
function _buildReflectPrompts(sessionId, activity) {
  const toolEntries = Object.entries(activity.toolCalls || {});
  const toolSummary = toolEntries.length > 0
    ? toolEntries.map(([tool, count]) => `${tool}: ${count}회`).join(", ")
    : "없음";

  const kwList    = (activity.keywords || []).slice(0, 20).join(", ") || "없음";
  const fragCount = (activity.fragments || []).length;
  const duration  = _calcDuration(activity.startedAt, activity.lastActivity);

  /** System prompt — 외부 LLM이 JSON 객체만 출력하도록 엄격히 지시 */
  const systemPrompt =
    "You are a JSON object generator for AI agent session summarization. " +
    "Your ONLY output MUST be a valid JSON object matching the exact schema specified by the user. " +
    "Do NOT include markdown fences, explanations, reasoning, preambles, or ANY other text. " +
    "Output must be directly parseable by JSON.parse(). " +
    "All string values must follow the self-containment rules stated in the user prompt. " +
    "If any field has no concrete content, return an empty array for that field rather than inventing data.";

  /** User prompt — 기존 한국어 프롬프트 + 자기완결성 5원칙 그대로 유지 */
  const userPrompt = `다음 AI 에이전트 세션 활동 로그를 분석하여 구조화된 기억 파편을 생성하라.

세션 ID: ${sessionRef(sessionId)}
소요 시간: ${duration}
도구 사용: ${toolSummary}
검색 키워드: ${kwList}
생성/접근한 파편 수: ${fragCount}

다음 JSON 형식으로 응답하라:
{
  "summary": ["세션에서 수행한 작업을 1~2문장짜리 항목으로 쪼갠 배열. 항목 1개 = 사실 1건"],
  "decisions": ["결정 1건만 서술"],
  "errors_resolved": ["원인: X → 해결: Y 형식으로 에러 1건만 서술"],
  "new_procedures": ["절차 1개만 서술"],
  "open_questions": ["미해결 질문 1건만 서술"],
  "narrative_summary": "이 세션에서 무슨 일이 있었는지 3~5문장의 서사로 작성. 사실 나열이 아니라 이야기로 써라."
}

자기완결성 5원칙 (모든 배열 항목과 narrative_summary가 모두 준수해야 함):
1) 대명사·지시어 해소 — '그것', '이 에러', '이전에', '위에서 말한' 금지. 항상 구체 고유명으로 대체한다.
2) 구체 엔티티·수치 포함 — '포트 바꿨다' 금지, '인증 서비스 포트를 8080에서 15000으로 변경' 허용.
3) 메타·자기참조 금지 — '세션 요약', '자동 요약', '도구 N회 사용', '이번 대화에서', '현재 작업 중' 같은 자기참조 문자열 생성 금지. 시스템 상태가 아니라 사실 자체만 남긴다.
4) 원자성 — 독립 주제 두 개 이상이면 배열 항목을 각각 나눈다. 한 항목에 여러 사실 나열 금지.
5) 인과 결합 예외 — 분리하면 의미가 손상되는 원인-결과, 조건-결정은 한 항목에 유지한다.

판단 테스트: 각 항목을 생성하기 전에 스스로 물어라. '이 문장을 6개월 후 처음 보는 다른 AI가 읽어도 무슨 프로젝트의 무슨 문제인지 특정할 수 있는가?' 아니라면 해당 항목을 생성하지 말고 빈 배열로 반환한다.

중요 규칙:
- 입력 로그에 구체 사실이 없으면 해당 배열을 빈 배열([])로 반환. 억지로 채우지 말 것.
- 모든 배열이 빈 배열이어도 괜찮다. 품질 없는 요약보다 빈 응답이 낫다.
- 내용이 많으면 축약하지 말고 항목 수를 늘릴 것.
- 검색 패턴이나 도구 사용 패턴에서 학습할 수 있는 인사이트가 있다면, 해당 항목 앞에 "LEARNING:" 접두사를 붙여라.`;

  return { systemPrompt, userPrompt };
}

export {
  _isEmptySession,
  _shouldSkipReflect,
  _buildReflectPrompts,
  _buildReflectPrompts as _buildGeminiPrompt
};
