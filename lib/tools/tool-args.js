/**
 * tools/call 인자 점검
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 공개된 inputSchema와 호출 인자를 대조한다(최상위 필드, 배열 항목, 배열 항목의 필수 필드). 동작 모드는 호출 시점의
 * MEMENTO_TOOL_ARGS_VALIDATION(off|warn|enforce, 기본 enforce)으로 정한다.
 */

import { toolArgsAllowUnknown, toolArgsValidationMode } from "../config.js";
import { recordUnknownToolArg } from "../metrics.js";
import { logWarn }              from "../logger.js";
import { formatCallerRef }      from "../logging/caller-ref.js";
import { inputError }           from "../input-error.js";
import { getToolsDefinition }   from "./index.js";

let _schemaByTool = null;

/** oneOf 위반 문구에 붙이는 하위 사유 수 상한 */
const ONE_OF_DETAIL_MAX = 3;

/** 배열 항목의 필수 필드가 빠져도 나머지 항목을 저장하는 도구. 한 항목 때문에 호출 전체를 거부하지 않는다. */
const PARTIAL_ITEM_TOOLS = new Set(["reflect"]);

/** @returns {Map<string, object>} 도구 이름별 inputSchema */
export function toolSchemas() {
  _schemaByTool ??= new Map(getToolsDefinition(null, true).map(d => [d.name, d.inputSchema]));
  return _schemaByTool;
}

function typeOk(type, value) {
  const types = Array.isArray(type) ? type : [type];
  return types.some(t =>
    t === undefined ? true
    : t === "array"   ? Array.isArray(value)
    : t === "object"  ? value !== null && typeof value === "object" && !Array.isArray(value)
    : t === "integer" ? Number.isInteger(value)
    : t === "null"    ? value === null
    : typeof value === t);
}

export function jsonType(value) {
  if (value === null)       return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** 위반 하나를 더한다. text는 error 첫 줄에 들어가는 문구다. */
function report(problems, param, rule, text, detail = {}) {
  problems.push({ param, rule, text: `${param}: ${text}`, ...detail });
}

/**
 * oneOf 대안 중 하나라도 통과하는지 본다. 모두 실패하면 값과 타입이 맞는 형식의 위반 사유를
 * 붙여 어느 필드가 틀렸는지 보이게 한다.
 */
function checkOneOf(path, alternatives, value, problems, opts) {
  const typed   = [];
  const matches = alternatives.some((alt) => {
    const found = [];
    checkValue(path, alt, value, found, opts);
    if (found.length > 0 && alt.type && typeOk(alt.type, value)) typed.push(...found);
    return found.length === 0;
  });
  if (matches) return;
  const detail = typed.slice(0, ONE_OF_DETAIL_MAX).map(p => p.text).join("; ");
  report(problems, path, "one_of", `matches none of the allowed forms (got ${jsonType(value)})${detail ? `: ${detail}` : ""}`);
}

function checkNumber(path, prop, value, problems) {
  if (prop.minimum !== undefined && value < prop.minimum) report(problems, path, "minimum", `< ${prop.minimum}`, { limit: prop.minimum });
  if (prop.maximum !== undefined && value > prop.maximum) report(problems, path, "maximum", `> ${prop.maximum}`, { limit: prop.maximum });
}

function checkString(path, prop, value, problems) {
  if (prop.maxLength !== undefined && value.length > prop.maxLength) {
    report(problems, path, "max_length", `length ${value.length} > ${prop.maxLength}`, { limit: prop.maxLength, actual: value.length });
  }
  if (prop.pattern !== undefined && !new RegExp(prop.pattern, "u").test(value)) {
    report(problems, path, "pattern", "does not match pattern");
  }
}

function checkArray(path, prop, value, problems, opts) {
  if (prop.maxItems !== undefined && value.length > prop.maxItems) {
    report(problems, path, "max_items", `${value.length} items > ${prop.maxItems}`, { limit: prop.maxItems, actual: value.length });
  }
  if (prop.items) value.forEach((item, i) => checkValue(`${path}[${i}]`, prop.items, item, problems, opts));
}

function checkObject(path, prop, value, problems, opts) {
  for (const [key, child] of Object.entries(value)) {
    checkValue(`${path}.${key}`, prop.properties?.[key], child, problems, opts);
  }
  if (!opts.itemRequired) return;
  for (const required of prop.required ?? []) {
    if (value[required] === undefined) report(problems, `${path}.${required}`, "required", "required");
  }
}

function checkValue(path, prop, value, problems, opts) {
  if (!prop || value === undefined) return;
  if (prop.type && !typeOk(prop.type, value)) {
    report(problems, path, "type", `expected ${prop.type} (got ${jsonType(value)})`, { expected: prop.type });
    return;
  }
  if (Array.isArray(prop.oneOf)) checkOneOf(path, prop.oneOf, value, problems, opts);
  if (Array.isArray(prop.enum) && !prop.enum.includes(value)) {
    report(problems, path, "enum", `must be one of ${prop.enum.join("|")}`, { allowed: prop.enum });
  }
  if (typeof value === "number") checkNumber(path, prop, value, problems);
  if (typeof value === "string") checkString(path, prop, value, problems);
  if (Array.isArray(value))      checkArray(path, prop, value, problems, opts);
  if (jsonType(value) === "object" && (prop.properties || prop.required)) checkObject(path, prop, value, problems, opts);
}

/**
 * 값이 인자 정의에 맞는지 본다.
 *
 * @param {string} param
 * @param {object} prop
 * @param {unknown} value
 * @returns {boolean}
 */
export function matchesParam(param, prop, value) {
  const problems = [];
  checkValue(param, prop, value, problems, { itemRequired: true });
  return problems.length === 0;
}

/**
 * 호출 인자의 위반 목록. 스키마에 없는 인자는 지표에 세고, MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN이면 위반으로 보지 않는다.
 *
 * @param {string} name
 * @param {object} args
 * @returns {Array<import("../input-error.js").InputProblem & { text: string }>}
 */
function findProblems(name, args) {
  const schema   = toolSchemas().get(name);
  const problems = [];
  const opts     = { itemRequired: !PARTIAL_ITEM_TOOLS.has(name) };
  for (const [key, value] of Object.entries(args)) {
    if (key.startsWith("_")) continue;
    const prop = schema.properties[key];
    if (prop) {
      checkValue(key, prop, value, problems, opts);
      continue;
    }
    /** 허용하는 설치에서도 세어 둔다. 0건이 확인되면 MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN을 끌 수 있다. */
    const first = recordUnknownToolArg(name, key);
    if (!toolArgsAllowUnknown()) report(problems, key, "unknown_field", "unknown field");
    else if (first) logWarn(`[ToolArgs] ${name}: ${key}: unknown field accepted by MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN (${formatCallerRef(args)})`);
  }
  for (const required of schema.required ?? []) {
    if (args[required] === undefined) report(problems, required, "required", "required");
  }
  return problems;
}

/**
 * 도구 호출 인자를 도구의 inputSchema와 대조한다.
 * off는 점검하지 않고, warn은 호출자 표기(키 참조, 세션 앞 8자, User-Agent)를 붙여 로그만 남기며,
 * enforce는 위반 시 -32602 오류를 던진다.
 *
 * @param {string} name 도구 이름
 * @param {object} args 호출 인자(서버가 주입한 _auditActor, _userAgent 등 포함 가능)
 * @param {Array<object>} [found] 인자를 고쳐 받는 단계(arg-corrections.js)가 이미 찾은 위반
 */
export function validateToolArgs(name, args, found = []) {
  if (!toolSchemas().get(name)?.properties) return;

  const problems = [...found, ...findProblems(name, args)];
  if (problems.length === 0) return;

  const mode = toolArgsValidationMode();
  if (mode === "off") return;
  const text = problems.map(p => p.text).join("; ");
  if (mode === "warn") {
    logWarn(`[ToolArgs] ${name}: ${text} (${formatCallerRef(args)})`);
    return;
  }

  /** 호출자 표기는 서버 로그에만 남긴다. 오류 메시지는 클라이언트에 그대로 나간다. */
  logWarn(`[ToolArgs] ${name}: rejected: ${text} (${formatCallerRef(args)})`);
  throw inputError(`Invalid arguments for ${name}: ${text}`, problems.map(({ text: _text, ...problem }) => problem));
}

/**
 * 스키마에 없어 도구가 쓰지 않는 호출 인자 이름. 서버가 넣는 _ 접두 인자는 뺀다.
 *
 * @param {string} name
 * @param {Object} args
 * @returns {string[]}
 */
export function ignoredToolArgs(name, args) {
  const properties = toolSchemas().get(name)?.properties;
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
export function dropIgnoredContextArgs(name, params) {
  const args       = params?.arguments;
  const properties = toolSchemas().get(name)?.properties;
  if (!properties || jsonType(args) !== "object") return [];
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
export function dropIgnoredArgs(args, ignoredArgs) {
  for (const key of ignoredArgs) {
    if (!PASSTHROUGH_ARGS.has(key)) delete args[key];
  }
}

/**
 * 쓰지 않은 인자와 고쳐서 받은 인자를 도구 응답의 _meta에 싣는다.
 *
 * @param {unknown} toolResult
 * @param {{ ignored?: string[], corrected?: Array<{ from: string, to: string }> }} notes
 */
export function attachArgNotes(toolResult, { ignored = [], corrected = [] }) {
  if ((ignored.length === 0 && corrected.length === 0) || jsonType(toolResult) !== "object") return;
  toolResult._meta = {
    ...toolResult._meta,
    ...(ignored.length > 0 ? { ignored_args: ignored } : {}),
    ...(corrected.length > 0 ? { corrected_args: corrected } : {})
  };
}
