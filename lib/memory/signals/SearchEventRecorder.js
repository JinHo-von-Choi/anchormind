/**
 * SearchEventRecorder - 검색 이벤트 영속화
 *
 * 작성자: 최진호
 * 작성일: 2026-03-25
 *
 * 검색 경로(L1/L2/L3/RRF) 파싱, 쿼리 타입 분류, 필터 키 추출,
 * ${SCHEMA}.search_events 테이블 INSERT를 담당한다.
 * recordSearchEvent는 fire-and-forget — 실패해도 호출자에게 예외를 전파하지 않는다.
 */

import { getPrimaryPool } from "../../tools/db.js";
import { logWarn }        from "../../logger.js";
import { SCHEMA } from "../schema.js";
import { resolveAgentScope } from "../read/AgentScope.js";

/**
 * 검색 쿼리 객체를 분석하여 쿼리 타입을 반환한다.
 *
 * 분류 기준:
 *  - text 전용  → "text"
 *  - keywords 전용 → "keywords"
 *  - topic 전용(keywords 없음) → "topic"
 *  - 복수 필드  → "mixed"
 *  - 모든 필드 없음 → "keywords" (폴백)
 *
 * @param {{ text?: string, keywords?: string[], topic?: string }} query
 * @returns {"text"|"keywords"|"topic"|"mixed"}
 */
export function classifyQueryType(query) {
  if (!query || typeof query !== "object") return "keywords";

  const hasText     = query.text     !== undefined && query.text     !== null && query.text !== "";
  const hasKeywords = query.keywords !== undefined && query.keywords !== null &&
                      (Array.isArray(query.keywords) ? query.keywords.length > 0 : true);
  const hasTopic    = query.topic    !== undefined && query.topic    !== null && query.topic !== "";

  const count = (hasText ? 1 : 0) + (hasKeywords ? 1 : 0) + (hasTopic ? 1 : 0);

  if (count === 0) return "keywords";
  if (count > 1)  return "mixed";

  if (hasText)     return "text";
  if (hasKeywords) return "keywords";
  return "topic";
}

/** 코드 식별자·경로·수치 등 표기 고정형 신호 */
const SYMBOL_PATTERNS = [
  /[a-z0-9]+(?:_[a-z0-9]+)+/i,          // snake_case
  /\b[a-z]+(?:[A-Z][a-z0-9]*)+\b/,      // camelCase / PascalCase
  /\b[A-Z][A-Z0-9]{3,}(?:_[A-Z0-9]+)*\b/, // ALL_CAPS 환경변수
  /\.[a-z]{2,4}\b/i,                     // 확장자
  /\//,                                  // 경로·URL
  /\b\d{3,}\b/,                          // 포트·크기 등 3자리 이상 수치
  /\b\d+(?:ms|s|m|h|mb|gb|kb)\b/i,       // 단위 수치
  /\bv?\d+\.\d+/,                        // 버전
  /[:=]/,                                // key:value 표기
];

/** 개념·의도·원인 추적형 신호 */
const CONCEPT_PATTERNS = [
  /(왜|어떻게|무엇|뭐|뭘|어디|언제|누가|어느|얼마)/,
  /(이유|원인|까닭|배경|목적|방법|절차|방식|기준|원칙)/,
  /(문제|현상|오류|장애|실패|증상)/,
  /(했더라|했지|했나|인가요|인가|일까|하나요|하지|한다면|해야)/,
];

/**
 * 질의 내용을 분석하여 검색 의도를 분류한다.
 *
 * classifyQueryType이 "어떤 필드가 채워졌는가"를 보는 것과 달리 이 함수는
 * "무엇을 찾으려 하는가"를 본다. 두 축은 독립이며 search_param_thresholds의
 * 학습 키는 classifyQueryType 쪽을 그대로 사용한다.
 *
 * @param {{text?: string, keywords?: string[], topic?: string}} query
 * @returns {"EXACT_SYMBOL"|"CONCEPT_INTENT"|"HYBRID"}
 */
export function classifyQueryIntent(query) {
  if (!query || typeof query !== "object") return "HYBRID";

  const parts = [
    typeof query.text === "string" ? query.text : "",
    Array.isArray(query.keywords) ? query.keywords.join(" ") : "",
  ];
  const subject = parts.join(" ").trim();
  if (subject.length === 0) return "HYBRID";

  const symbolHits  = SYMBOL_PATTERNS.filter(re => re.test(subject)).length;
  const conceptHits = CONCEPT_PATTERNS.filter(re => re.test(subject)).length;

  if (symbolHits > 0 && conceptHits === 0) return "EXACT_SYMBOL";
  if (conceptHits > 0 && symbolHits === 0) return "CONCEPT_INTENT";
  if (conceptHits >= 2 && symbolHits <= 1) return "CONCEPT_INTENT";
  if (symbolHits >= 3 && conceptHits <= 1) return "EXACT_SYMBOL";
  return "HYBRID";
}

/**
 * 쿼리 객체에서 활성화된 필터 키 목록을 반환한다.
 *
 * 검사 대상 필드: topic, type, isAnchor, includeSuperseded, minImportance
 *  - isAnchor 존재 시 "is_anchor" 문자열로 출력
 *  - query.keyId가 존재하고 null이 아니면 "key_id" 추가
 *
 * @param {Object} query
 * @returns {string[]}
 */
export function extractFilterKeys(query) {
  if (!query || typeof query !== "object") return [];

  const keys = [];

  if (query.topic             !== undefined && query.topic             !== null) keys.push("topic");
  if (query.type              !== undefined && query.type              !== null) keys.push("type");
  if (query.isAnchor          !== undefined && query.isAnchor          !== null) keys.push("is_anchor");
  if (query.includeSuperseded !== undefined && query.includeSuperseded !== null) keys.push("includeSuperseded");
  if (query.minImportance     !== undefined && query.minImportance     !== null) keys.push("minImportance");
  if (query.keyId             !== undefined && query.keyId             !== null) keys.push("key_id");

  /** effective workspace 3상태를 감사 가능한 단일 표식으로 남긴다. */
  if (query.allWorkspaces === true) {
    keys.push("all_workspaces");
  } else if (query.workspace !== undefined && query.workspace !== null) {
    keys.push("workspace");
  } else {
    keys.push("global_only");
  }

  return keys;
}

/**
 * 0 이상의 정수만 그대로 두고 그 밖의 값은 null로 바꾼다.
 *
 * @param {*} value
 * @returns {number|null}
 */
function countOrNull(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * 응답에 실은 파편을 실은 순서대로 모은다. 검색 결과에 없는 연결 파편도 넣어야 에이전트가 그 파편을 썼다고 답한 판정을
 * 받을 수 있다.
 *
 * @param {Object[]} found 검색 결과
 * @param {Object[]|null} [page] 응답에 실을 파편 전체
 * @returns {Object[]}
 */
function returnedFragments(found, page) {
  if (!Array.isArray(page)) return found;
  const byId = new Map(found.map(item => [item?.id, item]));
  return page.map(item => (item._source === "linked" ? item : byId.get(item.id))).filter(Boolean);
}

/**
 * 검색 결과와 메타데이터로부터 DB INSERT용 이벤트 객체를 생성한다.
 *
 * searchPath 파싱 규칙:
 *  - "L1:N"  패턴에서 l1_count 추출
 *  - "L2:N"  패턴에서 l2_count 추출
 *  - "L3:N"  패턴에서 l3_count 추출
 *  - "RRF" 포함 여부로 used_rrf 결정
 *
 * @param {Object}  query                   - 원본 검색 쿼리 객체
 * @param {Array}   result                  - 검색 결과 배열
 * @param {Object}  meta                    - 메타데이터
 * @param {string}  [meta.searchPath]       - 검색 경로 문자열 (예: "L1:5 → L2:10 → RRF")
 * @param {string}  [meta.sessionId]        - 세션 ID
 * @param {string}  [meta.keyId]            - API 키 ID
 * @param {number}  [meta.latencyMs]        - 전체 검색 지연(ms)
 * @param {boolean} [meta.l1IsFallback]     - L1이 폴백으로 사용됐는지 여부
 * @param {number}  [meta.l1LatencyMs]      - L1 레이어 소요시간(ms)
 * @param {number}  [meta.l2LatencyMs]      - L2 레이어 소요시간(ms)
 * @param {number}  [meta.l3LatencyMs]      - L3 레이어 소요시간(ms)
 * @param {boolean} [meta.graphUsed]        - L2.5 Graph 사용 여부
 * @param {number}  [meta.candidateCount]   - recall 예산 선택에 들어간 후보 수
 * @param {number}  [meta.budgetKept]       - recall 예산 선택이 고른 수
 * @param {Object[]} [meta.page]            - 응답에 실을 파편 전체(연결 파편 포함, 순위 순서)
 * @returns {Object}  ${SCHEMA}.search_events INSERT용 객체
 */
export function buildSearchEvent(query, result, meta = {}) {
  const searchPath  = meta.searchPath || "";
  const resultArray = Array.isArray(result) ? result : [];

  const l1Match = searchPath.match(/L1:(\d+)/);
  const l2Match = searchPath.match(/L2:(\d+)/);
  /** text 경로는 "L3:N", keywords 폴백 보조 경로는 "L3kw:N" 세그먼트를 남긴다 */
  const l3Match = searchPath.match(/L3(?:kw)?:(\d+)/);

  const l1Count  = l1Match ? parseInt(l1Match[1], 10) : 0;
  const l2Count  = l2Match ? parseInt(l2Match[1], 10) : 0;
  const l3Count  = l3Match ? parseInt(l3Match[1], 10) : 0;
  const usedRrf  = searchPath.includes("RRF");
  const agentScope = resolveAgentScope(query);
  const selected            = returnedFragments(resultArray, meta.page);
  const selectedFragmentIds = selected
    .map(item => item?.id)
    .filter(id => typeof id === "string" && id.length > 0);
  const selectionReasons = selected.reduce((acc, item) => {
    if (typeof item?.id !== "string" || item.id.length === 0) return acc;
    const codes = Array.isArray(item.explanations)
      ? item.explanations.map(reason => reason?.code).filter(code => typeof code === "string")
      : item._source === "linked" ? ["linked"] : [];
    acc[item.id] = {
      codes,
      ...(Number.isFinite(item.similarity) ? { similarity: Math.round(item.similarity * 1000) / 1000 } : {}),
      ...(typeof item.origin === "string" ? { origin: item.origin } : {}),
      ...(typeof item.trust_tier === "string" ? { trustTier: item.trust_tier } : {})
    };
    return acc;
  }, {});

  return {
    session_id    : meta.sessionId    ?? null,
    key_id        : meta.keyId        ?? null,
    search_path   : searchPath,
    l1_count      : l1Count,
    l2_count      : l2Count,
    l3_count      : l3Count,
    result_count  : resultArray.length,
    l1_is_fallback: meta.l1IsFallback ?? false,
    used_rrf      : usedRrf,
    latency_ms    : meta.latencyMs    ?? null,
    query_type    : classifyQueryType(query),
    filter_keys   : extractFilterKeys(query),
    l1_latency_ms : meta.l1LatencyMs  ?? null,
    l2_latency_ms : meta.l2LatencyMs  ?? null,
    l3_latency_ms : meta.l3LatencyMs  ?? null,
    graph_used    : meta.graphUsed    ?? false,
    effective_agent_scope: agentScope.auditLabel,
    include_peer_agents : agentScope.includePeerAgents,
    candidate_count     : countOrNull(meta.candidateCount),
    budget_kept         : countOrNull(meta.budgetKept),
    selected_fragment_ids: selectedFragmentIds,
    selection_reasons    : selectionReasons
  };
}

/** 기본 열(18개). 예산 선택 열은 마이그레이션 051이 더한다. */
const BASE_COLUMNS = [
  "session_id", "key_id", "search_path", "l1_count", "l2_count", "l3_count",
  "result_count", "l1_is_fallback", "used_rrf", "latency_ms", "query_type", "filter_keys",
  "l1_latency_ms", "l2_latency_ms", "l3_latency_ms", "graph_used",
  "effective_agent_scope", "include_peer_agents"
];
const BUDGET_COLUMNS = ["candidate_count", "budget_kept"];
const PROJECTION_COLUMNS = ["selected_fragment_ids", "selection_reasons"];

/** 예산 선택 열이 없다고 판단한 뒤 다시 확인하기까지의 간격(ms) */
export const BUDGET_COLUMN_REPROBE_MS = 5 * 60 * 1000;

/**
 * 예산 선택 열의 상태. unknown과 present이면 20열로 기록하고, absent이면 확인 간격이 지날 때까지
 * 18열로 기록한다. 경고는 처음 absent가 될 때 한 번만 남긴다.
 */
const budgetColumns = { status: "unknown", checkedAt: 0, warned: false };
const projectionColumns = { status: "unknown", warned: false };

/**
 * 예산 선택 열 상태(시험과 진단용 사본).
 *
 * @returns {{status: "unknown"|"present"|"absent", checkedAt: number}}
 */
export function budgetColumnState() {
  return { status: budgetColumns.status, checkedAt: budgetColumns.checkedAt };
}

/** 예산 선택 열 상태를 처음으로 되돌린다(시험용). */
export function resetBudgetColumnState() {
  budgetColumns.status    = "unknown";
  budgetColumns.checkedAt = 0;
  budgetColumns.warned    = false;
  projectionColumns.status = "unknown";
  projectionColumns.warned = false;
}

/**
 * INSERT 문. 열 목록에 맞춰 자리표시자를 만든다.
 *
 * @param {string[]} columns
 * @returns {string}
 */
function insertSql(columns) {
  return `
    INSERT INTO ${SCHEMA}.search_events
      (${columns.join(", ")})
    VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})
    RETURNING id
  `;
}

/**
 * 예산 선택 열이 없어서 난 오류인지(undefined_column 42703, 열 이름 포함).
 *
 * @param {Error & {code?: string}} err
 * @returns {boolean}
 */
function isMissingBudgetColumn(err) {
  return err?.code === "42703" && BUDGET_COLUMNS.some(column => String(err.message ?? "").includes(column));
}

function isMissingProjectionColumn(err) {
  return err?.code === "42703" && PROJECTION_COLUMNS.some(column => String(err.message ?? "").includes(column));
}

/**
 * 검색 이벤트를 ${SCHEMA}.search_events 테이블에 INSERT한다.
 *
 * fire-and-forget 설계: 실패해도 logWarn만 남기고 null을 반환한다.
 * 호출자의 검색 응답 경로에 예외를 전파하지 않는다.
 * 예산 선택 열(candidate_count, budget_kept)이 없는 DB(마이그레이션 051 이전)에서는 경고를 한 번 남기고
 * 같은 이벤트를 18열로 다시 기록한다. 그 뒤 BUDGET_COLUMN_REPROBE_MS 동안은 18열로 기록하고, 간격이 지나면
 * 20열을 다시 시도하므로 마이그레이션을 나중에 적용해도 재시작 없이 반영된다.
 *
 * @param {Object} event - buildSearchEvent()가 반환한 이벤트 객체
 * @param {number} [now] - 현재 시각(ms)
 * @returns {Promise<number|null>} 삽입된 row의 id, 실패 시 null
 */
/** buildSearchEvent()의 이벤트를 기본 열 값 배열로 만든다. */
function baseParamsOf(event) {
  return [
    event.session_id,
    event.key_id,
    event.search_path,
    event.l1_count,
    event.l2_count,
    event.l3_count,
    event.result_count,
    event.l1_is_fallback,
    event.used_rrf,
    event.latency_ms,
    event.query_type,
    event.filter_keys,
    event.l1_latency_ms  ?? null,
    event.l2_latency_ms  ?? null,
    event.l3_latency_ms  ?? null,
    event.graph_used     ?? false,
    event.effective_agent_scope,
    event.include_peer_agents === true
  ];
}

/** 기본 열만으로 기록한다. */
async function insertBaseOnly(pool, baseParams) {
  const res = await pool.query(insertSql(BASE_COLUMNS), baseParams);
  return res.rows[0]?.id ?? null;
}

/** 예산 열이 없는 DB를 만났을 때 상태를 바꾸고 경고는 한 번만 남긴다. */
function markBudgetColumnAbsent(now) {
  budgetColumns.status    = "absent";
  budgetColumns.checkedAt = now;
  if (!budgetColumns.warned) {
    budgetColumns.warned = true;
    logWarn("SearchEventRecorder: search_events에 candidate_count, budget_kept 열이 없어 두 값 없이 기록한다 (마이그레이션 051 적용 필요)");
  }
}

/** 설명 프로젝션 열이 없는 DB: 상태를 바꾸고 경고는 한 번만 남긴 뒤 예산 열까지만 기록한다. */
async function insertWithoutProjection(pool, event, baseParams) {
  projectionColumns.status = "absent";
  if (!projectionColumns.warned) {
    projectionColumns.warned = true;
    logWarn("SearchEventRecorder: 설명 프로젝션 열이 없어 선택 근거 없이 기록한다 (마이그레이션 062 적용 필요)");
  }
  const res = await pool.query(
    insertSql([...BASE_COLUMNS, ...BUDGET_COLUMNS]),
    [...baseParams, event.candidate_count ?? null, event.budget_kept ?? null]
  );
  budgetColumns.status = "present";
  return res.rows[0]?.id ?? null;
}

/** 예산 열(과 가능하면 프로젝션 열)까지 기록한다. 열이 없으면 한 단계씩 내려가 다시 기록한다. */
async function insertWithBudget(pool, event, baseParams, now) {
  try {
    const budgetParams = [...baseParams, event.candidate_count ?? null, event.budget_kept ?? null];
    const wantsProjection = projectionColumns.status !== "absent";
    const res = await pool.query(
      insertSql([...BASE_COLUMNS, ...BUDGET_COLUMNS, ...(wantsProjection ? PROJECTION_COLUMNS : [])]),
      [...budgetParams, ...(wantsProjection
        ? [event.selected_fragment_ids ?? [], event.selection_reasons ?? {}]
        : [])]
    );
    budgetColumns.status = "present";
    if (wantsProjection) projectionColumns.status = "present";
    return res.rows[0]?.id ?? null;
  } catch (err) {
    if (isMissingProjectionColumn(err)) return insertWithoutProjection(pool, event, baseParams);
    if (!isMissingBudgetColumn(err)) throw err;
    markBudgetColumnAbsent(now);
    return insertBaseOnly(pool, baseParams);
  }
}

export async function recordSearchEvent(event, now = Date.now()) {
  const baseParams = baseParamsOf(event);
  const withBudget = budgetColumns.status !== "absent" || now - budgetColumns.checkedAt >= BUDGET_COLUMN_REPROBE_MS;

  try {
    const pool = getPrimaryPool();
    if (!withBudget) return await insertBaseOnly(pool, baseParams);
    return await insertWithBudget(pool, event, baseParams, now);
  } catch (err) {
    logWarn("SearchEventRecorder: INSERT 실패", { error: err.message });
    return null;
  }
}
