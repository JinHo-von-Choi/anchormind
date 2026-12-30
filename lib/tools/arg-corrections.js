/**
 * 뜻이 하나뿐인 인자를 고쳐서 받기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 인자 점검(tool-args.js)보다 먼저 부른다. 고치는 것은 아래와 같다.
 *
 *   alias       다른 이름으로 보낸 인자를 정식 이름으로 옮긴다. 별칭 표에 있거나, 대소문자와 밑줄만 다른 경우다
 *   json_array  배열 인자에 배열을 적은 JSON 문자열이 오면, 풀어낸 값이 스키마에 맞을 때만 배열로 바꾼다
 *   scalar_text 불리언이나 숫자 인자에 "true", "5" 같은 문자열이 오면 그 값으로 바꾼다
 *   fragment_id recall의 keywords에 파편 id만 있으면 본문을 열려는 호출이므로 ids로 옮긴다
 *   conflict    별칭과 정식 인자의 값이 다르면 어느 쪽이 맞는지 알 수 없으므로 고치지 않고 위반으로 돌려준다
 */

import { isDeepStrictEqual } from "node:util";
import { jsonType, matchesParam, toolSchemas } from "./tool-args.js";

/** 값이 하나인 배열이면 그 값, 아니면 그대로. 값이 둘 이상이면 undefined(고칠 수 없음) */
const onlyValue = value => (Array.isArray(value) ? (value.length === 1 ? value[0] : undefined) : value);

/**
 * 도구별 별칭. pick은 별칭의 값을 정식 인자의 값으로 바꾸고, 바꿀 수 없으면 undefined를 돌려준다.
 * 스키마에 공개된 별칭(recall.query, forget.fragment_id 등)은 처리기도 받으므로 고쳤다고 알리지 않는다.
 */
const ARG_ALIASES = Object.freeze({
  recall       : { types: { to: "type", pick: onlyValue }, query: { to: "text" }, limit: { to: "pageSize" } },
  forget       : { fragment_id: { to: "id" }, fragmentId: { to: "id" } },
  tool_feedback: { tool: { to: "tool_name" }, searchEventId: { to: "search_event_id" } }
});

const plainName = name => name.replace(/_/g, "").toLowerCase();

/** 대소문자와 밑줄만 다른 정식 인자 이름. 둘 이상이면 뜻이 하나가 아니므로 null이다. */
function sameNameParam(name, properties) {
  const same = Object.keys(properties).filter(key => plainName(key) === plainName(name));
  return same.length === 1 ? same[0] : null;
}

function aliasOf(tool, key, properties) {
  const listed = ARG_ALIASES[tool]?.[key];
  if (listed) return listed;
  if (key in properties) return null;
  const to = sameNameParam(key, properties);
  return to ? { to } : null;
}

/** 별칭 하나를 정식 인자로 옮긴다. */
function moveAlias(args, key, { to, pick = value => value }, published, out) {
  const value = pick(args[key]);
  if (value === undefined) return;
  if (args[to] !== undefined && !isDeepStrictEqual(args[to], value)) {
    out.problems.push({ param: key, rule: "alias_conflict", did_you_mean: to, text: `${key}: conflicts with ${to}` });
    return;
  }
  args[to] = value;
  delete args[key];
  if (!published) out.corrected.push({ from: key, to, rule: "alias" });
}

function parseArray(text) {
  if (!text.trimStart().startsWith("[")) return null;
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : null;
  // 배열을 적은 문자열이 아니면 고치지 않는다. 형식 위반은 인자 점검이 알린다
  } catch {
    return null;
  }
}

/** 배열만 받는 인자에 온 JSON 문자열을 배열로 바꾼다. 문자열도 받는 인자는 보낸 값의 뜻이 하나가 아니므로 두고 본다. */
function unwrapArray(args, key, prop, out) {
  if (prop?.type !== "array" || typeof args[key] !== "string") return;
  const parsed = parseArray(args[key]);
  if (parsed === null || !matchesParam(key, prop, parsed)) return;
  args[key] = parsed;
  out.corrected.push({ from: key, to: key, rule: "json_array" });
}

const BOOLEAN_TEXT = Object.freeze({ true: true, false: false });
const NUMBER_TEXT  = /^-?\d+(\.\d+)?$/;

/** 문자열로 온 불리언과 숫자를 그 값으로 바꾼다. 문자열도 받는 인자는 두고 본다. */
function unwrapScalar(args, key, prop, out) {
  const text = args[key];
  if (typeof text !== "string") return;
  let value;
  if (prop?.type === "boolean") value = BOOLEAN_TEXT[text.trim().toLowerCase()];
  if ((prop?.type === "number" || prop?.type === "integer") && NUMBER_TEXT.test(text.trim())) value = Number(text);
  if (value === undefined || !matchesParam(key, prop, value)) return;
  args[key] = value;
  out.corrected.push({ from: key, to: key, rule: "scalar_text" });
}

/** 저장할 때 서버가 붙인 파편 id */
const STORED_ID = /^frag-[0-9a-f]{16}$/;

/** keywords로 보낸 파편 id를 ids로 옮긴다. 키워드 검색으로는 id의 본문이 나오지 않는다. */
function idsFromKeywords(tool, args, out) {
  const { keywords } = args;
  if (tool !== "recall" || !Array.isArray(keywords) || keywords.length === 0) return;
  if (args.text || args.ids || args.cursor || args.caseMode || !keywords.every(word => STORED_ID.test(word))) return;
  args.ids = keywords;
  delete args.keywords;
  out.corrected.push({ from: "keywords", to: "ids", rule: "fragment_id" });
}

/**
 * 호출 인자를 제자리에서 고친다.
 *
 * @param {string} tool
 * @param {unknown} args
 * @returns {{ corrected: Array<{ from: string, to: string, rule: string }>, problems: Array<object> }}
 */
export function correctToolArgs(tool, args) {
  const out        = { corrected: [], problems: [] };
  const properties = toolSchemas().get(tool)?.properties;
  if (!properties || jsonType(args) !== "object") return out;

  for (const key of Object.keys(args)) {
    if (key.startsWith("_") || args[key] === undefined) continue;
    const alias = aliasOf(tool, key, properties);
    if (alias) moveAlias(args, key, alias, key in properties, out);
  }
  for (const key of Object.keys(args)) {
    unwrapArray(args, key, properties[key], out);
    unwrapScalar(args, key, properties[key], out);
  }
  idsFromKeywords(tool, args, out);
  return out;
}
