/**
 * RecallProjection - recall 응답에 싣는 파편의 필드
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * fields를 적지 않은 응답은 줄여서 싣는다. 빈 값과 거의 쓰이지 않는 필드(age_days, access_count, confidence)를 빼고,
 * 시각은 분까지, 점수는 소수 둘째 자리까지 싣는다. fields로 이름을 적은 필드는 뺀 것도 포함해 원래 값 그대로 싣는다.
 * 경고 표지는 fields와 무관하게 붙인다.
 */

import { computeConfidence }    from "../consolidate/UtilityBaseline.js";
import { recallWarningFields }  from "./RecallWarnings.js";
import { worldTimeStateFields } from "./FragmentStateLoader.js";
import { storedWarningFields }  from "../write/WriteGate.js";

const DAY_MS = 86_400_000;

/** fields로 요청할 때만 싣는 필드 */
const ON_REQUEST = Object.freeze({
  age_days      : f => Math.floor((Date.now() - new Date(f.created_at).getTime()) / DAY_MS),
  access_count  : f => f.access_count || 0,
  confidence    : f => computeConfidence(f.utility_score),
  valid_to      : f => f.valid_to ?? null,
  affect        : f => f.affect ?? null,
  ema_activation: f => f.ema_activation ?? null
});

const TIME_FIELDS  = Object.freeze(["created_at", "mention_time", "event_time", "event_time_end"]);
const SCORE_FIELDS = Object.freeze(["importance", "similarity"]);

/** 값이 있을 때만 싣는 필드. stitched_context는 시간 인접 파편과 인과 링크를 묶은 것으로 includeContext=true에서만 생긴다. */
const WHEN_PRESENT = Object.freeze(["context_summary", "stitched_context", "case_id", "goal", "outcome", "phase", "resolution_status"]);

/** fields 인자. 적지 않았으면 null */
export const requestedFields = args => (Array.isArray(args.fields) && args.fields.length > 0 ? args.fields : null);

const isBlank = value => value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

/** 분까지 자른 ISO 8601 시각. 시각으로 읽을 수 없는 값은 그대로 둔다. */
function toMinute(value) {
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? value : `${at.toISOString().slice(0, 16)}Z`;
}

const toHundredths = value => (typeof value === "number" ? Math.round(value * 100) / 100 : value);

/**
 * 응답에 싣는 모양으로 줄인다. 시각 순서로 달라고 한 호출에는 같은 분의 순서가 보이도록 시각을 자르지 않는다.
 *
 * @param {Object} values
 * @param {{ order?: string }} args
 * @param {string[]} [keep] 비어 있어도 남길 필드
 * @returns {Object}
 */
function compact(values, args, keep = []) {
  const out = {};
  for (const [key, value] of Object.entries(values)) {
    if (isBlank(value) && !keep.includes(key)) continue;
    if (SCORE_FIELDS.includes(key)) out[key] = toHundredths(value);
    else if (TIME_FIELDS.includes(key) && args.order !== "chronological") out[key] = toMinute(value);
    else out[key] = value;
  }
  return out;
}

const pick = (values, names) => Object.fromEntries(Object.entries(values).filter(([key]) => names.includes(key)));

function keyNameFields(f, args) {
  if (args.includeKeyName !== true) return {};
  return { ...(f.key_id !== undefined ? { key_id: f.key_id } : {}), ...(f.key_name !== undefined ? { key_name: f.key_name } : {}) };
}

/** 본 결과의 파편이 가진 필드 */
function fragmentValues(f, args, linked, names) {
  return {
    id               : f.id,
    content          : f.content,
    topic            : f.topic,
    type             : f.type,
    importance       : f.importance,
    created_at       : f.created_at,
    linked,
    ...(f.similarity !== undefined ? { similarity: f.similarity } : {}),
    ...recallWarningFields(f.metadata),
    ...(args.includeKeywords || names?.includes("keywords") ? { keywords: f.keywords ?? [] } : {}),
    ...(f.nearby_context?.length ? { nearby_context: f.nearby_context } : {}),
    ...(f.workspace !== undefined ? { workspace: f.workspace } : {}),
    ...Object.fromEntries(WHEN_PRESENT.filter(name => f[name]).map(name => [name, f[name]])),
    ...(f.assertion_status && f.assertion_status !== "observed" ? { assertion_status: f.assertion_status } : {}),
    ...worldTimeStateFields(f),
    /** 검색 이유. MEMENTO_SYMBOLIC_EXPLAIN=true이면 FragmentSearch가 넣는다 */
    ...(Array.isArray(f.explanations) && f.explanations.length > 0 ? { explanations: f.explanations } : {}),
    ...storedWarningFields(f.validation_warnings),
    ...keyNameFields(f, args),
    ...Object.fromEntries((names ?? []).filter(name => Object.hasOwn(ON_REQUEST, name)).map(name => [name, ON_REQUEST[name](f)]))
  };
}

/**
 * recall 본 결과의 파편 하나를 응답 모양으로 바꾼다.
 *
 * @param {Object} f
 * @param {Object} args recall 인자
 * @param {Object[]} [linked] 1-hop 연결 미리보기
 * @returns {Object}
 */
export function projectFragment(f, args, linked = []) {
  const names  = requestedFields(args);
  const values = fragmentValues(f, args, linked, names);
  if (names) return { ...pick(values, names), ...recallWarningFields(f.metadata) };
  /** 관계를 지정해 물었으면 그 관계의 링크를 찾았지만 없다는 것도 답이다. */
  return compact(values, args, args.linkRelationType ? ["linked"] : []);
}

/**
 * 다른 workspace에서 찾은 파편 하나를 응답 모양으로 바꾼다. 어느 workspace의 기억인지는 fields와 무관하게 싣는다.
 *
 * @param {Object} f
 * @param {Object} args recall 인자
 * @returns {Object}
 */
export function projectOtherWorkspace(f, args) {
  const names  = requestedFields(args);
  const values = {
    id        : f.id,
    workspace : f.workspace,
    content   : f.content,
    topic     : f.topic,
    type      : f.type,
    importance: f.importance,
    created_at: f.created_at,
    ...(f.similarity !== undefined ? { similarity: f.similarity } : {}),
    ...(f.assertion_status && f.assertion_status !== "observed" ? { assertion_status: f.assertion_status } : {}),
    ...(args.includeKeyName === true && f.key_id !== undefined ? { key_id: f.key_id } : {})
  };
  return {
    ...(names ? { workspace: f.workspace, ...pick(values, names) } : compact(values, args)),
    ...(f.pending_review === true ? { pending_review: true } : {}),
    ...recallWarningFields(f.metadata)
  };
}
