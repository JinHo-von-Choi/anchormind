/**
 * 저장할 설정 값 검사
 *
 * 형식과 범위, 서로 맞지 않는 조합을 본다. 문제는 고치는 법과 함께 돌려준다. 설정 모듈을 실제로 불러와
 * 확인하는 단계는 probe.js가 맡는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { settingOf } from "../../config/settings.js";
import { parseCidr } from "../http/cidr.js";
import { LLM_PROVIDER_NAMES } from "../llm/provider-names.js";

const MAX_TEXT      = 4_000;
const MAX_FALLBACKS = 10;
const PERMISSIONS   = ["read", "write", "anchor"];
const TIME_PATTERN  = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const HAS_CONTROL   = /\p{Cc}/u;

const ok   = (value) => ({ value });
const fail = (message) => ({ message });

const listOf = (raw) => raw.split(/[\n,]/).map((v) => v.trim()).filter(Boolean);

/** 목록의 항목마다 검사하고 쉼표로 이어 붙인다. */
function checkList(raw, check) {
  const items = [];
  for (const item of listOf(raw)) {
    const result = check(item);
    if (result.message) return result;
    if (!items.includes(result.value)) items.push(result.value);
  }
  return items.length > 0 ? ok(items.join(",")) : fail("하나 이상 적거나, 저장한 값을 지운다");
}

function parseHttp(raw) {
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  return ["http:", "https:"].includes(url.protocol) ? url : null;
}

/** 경로가 없는 웹 주소 */
function checkOrigin(raw) {
  const url = parseHttp(raw);
  if (!url || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    return fail(`"${raw}"은 웹 주소가 아니다. https://example.com처럼 경로 없이 적는다`);
  }
  return ok(url.origin);
}

function checkUrl(raw) {
  const url = parseHttp(raw);
  if (!url) return fail("https:// 또는 http://로 시작하는 주소를 적는다");
  if (url.username || url.password) return fail("주소에 계정이나 비밀번호를 넣지 않는다. 키는 비밀값 칸에 넣는다");
  return ok(raw.replace(/\/+$/, ""));
}

function checkNumber(entry, raw) {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fail("숫자를 적는다");
  if (entry.type === "int" && !Number.isInteger(value)) return fail("소수점 없는 숫자를 적는다");
  if (entry.min !== undefined && value < entry.min) return fail(`${entry.min} 이상으로 적는다`);
  if (entry.max !== undefined && value > entry.max) return fail(`${entry.max} 이하로 적는다`);
  return ok(String(value));
}

function checkProvider(raw) {
  const name = raw.toLowerCase();
  if (name === "none") return ok(name);
  return LLM_PROVIDER_NAMES.includes(name) ? ok(name) : fail(`지원하는 제공자가 아니다: ${raw}`);
}

function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function checkConcurrency(raw) {
  const parsed = parseJson(raw);
  const valid  = parsed && typeof parsed === "object" && !Array.isArray(parsed)
    && Object.values(parsed).every((n) => Number.isInteger(n) && n >= 1);
  return valid ? ok(JSON.stringify(parsed)) : fail("{\"gemini-cli\": 2}처럼 제공자 이름과 1 이상의 숫자를 적는다");
}

/** 예비 LLM 한 줄 */
function fallbackProblem(item, index) {
  const row = `${index + 1}번째 모델`;
  if (!item || typeof item !== "object" || Array.isArray(item)) return `${row}의 형식이 틀렸다`;
  if (!LLM_PROVIDER_NAMES.includes(String(item.provider ?? "").toLowerCase())) return `${row}의 제공자를 고른다`;
  if (item.baseUrl && checkUrl(String(item.baseUrl)).message) return `${row}의 주소는 https:// 또는 http://로 시작해야 한다`;
  const timeout = item.timeoutMs;
  if (timeout !== undefined && timeout !== null && !(Number.isInteger(timeout) && timeout >= 1000)) return `${row}의 대기 시간은 1000ms 이상으로 적는다`;
  return null;
}

function checkFallbacks(raw) {
  const parsed = parseJson(raw);
  if (!Array.isArray(parsed)) return fail("예비 모델 목록의 형식이 틀렸다");
  if (parsed.length > MAX_FALLBACKS) return fail(`예비 모델은 ${MAX_FALLBACKS}개까지 넣는다`);
  const problem = parsed.map(fallbackProblem).find(Boolean);
  return problem ? fail(problem) : ok(JSON.stringify(parsed));
}

const CHECKS = {
  text       : (raw) => ok(raw),
  url        : checkUrl,
  origins    : (raw) => checkList(raw, checkOrigin),
  uris       : (raw) => checkList(raw, (item) => (URL.canParse(item) ? ok(item) : fail(`"${item}"은 주소가 아니다`))),
  cidrs      : (raw) => checkList(raw, (item) => (parseCidr(item) ? ok(item) : fail(`"${item}"은 IP 주소나 대역이 아니다. 10.0.0.0/8처럼 적는다`))),
  names      : (raw) => checkList(raw, ok),
  permissions: (raw) => checkList(raw, (item) => (PERMISSIONS.includes(item) ? ok(item) : fail(`권한은 ${PERMISSIONS.join(", ")} 가운데 고른다`))),
  provider   : checkProvider,
  json       : checkConcurrency,
  providers  : checkFallbacks,
  time       : (raw) => (TIME_PATTERN.test(raw) && Number.isFinite(Date.parse(raw)) ? ok(raw) : fail("2027-01-31처럼 날짜를 적는다"))
};

/** 비워 두는 것도 뜻이 있는 항목인지. 환경 변수에 적힌 값을 화면에서 비울 때 쓴다. */
const blankAllowed = (entry) => entry.type !== "enum" && (entry.default === "" || entry.default === null);

/**
 * 값 하나를 검사한다.
 *
 * @param {string} name
 * @param {unknown} input
 * @returns {{ value: string }|{ message: string }}
 */
export function checkValue(name, input) {
  const entry = settingOf(name);
  if (!entry || !["edit", "secret"].includes(entry.exposure)) return fail("화면에서 바꿀 수 없는 설정이다");
  if (!["string", "number", "boolean"].includes(typeof input)) return fail("값의 형식이 틀렸다");
  const raw = String(input).trim();
  if (raw === "") return blankAllowed(entry) ? ok("") : fail("값을 적거나, 저장한 값을 지운다");
  if (raw.length > MAX_TEXT * (entry.type === "providers" ? 4 : 1)) return fail("값이 너무 길다");
  const multiline = entry.type === "providers" || ["origins", "uris", "cidrs", "names", "permissions"].includes(entry.type);
  if (HAS_CONTROL.test(multiline ? raw.replace(/[\r\n\t]/g, " ") : raw)) return fail("줄바꿈이나 제어 문자를 뺀다");
  if (entry.type === "enum") return entry.values.includes(raw) ? ok(raw) : fail("정해진 값 가운데 고른다");
  if (entry.type === "int" || entry.type === "float") return checkNumber(entry, raw);
  return CHECKS[entry.type](raw);
}

const numberOf = (values, name) => {
  const text = values.get(name)?.value;
  return text === undefined || text === "" ? null : Number(text);
};

/** 두 값의 크기 순서가 맞아야 하는 조합: [작아야 하는 이름, 커야 하는 이름, 안내] */
const ORDERED = [
  ["DB_MIN_CONNECTIONS", "DB_MAX_CONNECTIONS", "남겨 두는 DB 연결 수는 DB 연결 수보다 작아야 한다", false],
  ["KEEP_ALIVE_TIMEOUT_MS", "HEADERS_TIMEOUT_MS", "요청 헤더를 받는 시간 한도는 연결 유지 시간보다 길어야 한다", false],
  ["MEMENTO_RECALL_MIN_SIM_FLOOR", "MEMENTO_RECALL_MIN_SIM_CEIL", "유사도 기준의 하한은 상한을 넘을 수 없다", true],
  ["MEMENTO_CONTEXT_WORKSPACE_ANCHOR_RESERVE", "MEMENTO_CONTEXT_ANCHOR_LIMIT", "지금 workspace에 남겨 두는 자리는 앵커 수를 넘을 수 없다", true]
];

/**
 * 바꾼 뒤의 전체 값에서 서로 맞지 않는 조합을 찾는다. 바꾸는 항목이 낀 조합만 본다.
 *
 * @param {Map<string, { value: string }>} values effectiveValues의 결과
 * @param {Set<string>} touched 바꾸는 이름
 * @returns {Array<{ name: string, message: string }>}
 */
export function checkTogether(values, touched) {
  const problems = [];
  for (const [low, high, message, allowEqual] of ORDERED) {
    if (!touched.has(low) && !touched.has(high)) continue;
    const a = numberOf(values, low);
    const b = numberOf(values, high);
    if (a === null || b === null || a < b || (allowEqual && a === b)) continue;
    problems.push({ name: touched.has(low) ? low : high, message });
  }
  return problems;
}
