/**
 * 거부 응답에 고치는 법과 예시 붙이기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 입력이나 정책 때문에 처리하지 않은 호출은 모두 한 형식으로 응답한다.
 *
 *   { success: false, code, error, problems: [{ param, rule, ... }], fix, example: { tool, arguments }, retryable }
 *
 * 허용 값, 상한, 인자 이름은 도구 스키마에서 읽어 문구와 동작이 갈라지지 않게 한다. fix에는 이 서버의 도구로 할 수 있는
 * 일만 적고, 보낸 본문과 호출자 정보는 응답에 넣지 않는다.
 */

import { INVALID_PARAMS_CODE }            from "../input-error.js";
import { MAX_EPISODE_FRAGMENT_LENGTH, MAX_FRAGMENT_LENGTH } from "../memory/contentGuard.js";
import { SymbolicPolicyViolationError }   from "../symbolic/errors.js";
import { policyFix, TYPE_GUIDE }          from "../symbolic/policy-fixes.js";
import { toolSchemas }                    from "./tool-args.js";
import { missingWorkspaceProblems }       from "./workspace-missing.js";

export const INVALID_ARGUMENT  = "INVALID_ARGUMENT";
export const POLICY_VIOLATION  = "SYMBOLIC_POLICY_VIOLATION";

/** 한 응답에 싣는 안내 수 상한. 넘는 위반은 problems에만 남는다. */
const FIX_MAX = 5;

/** 필수 인자의 예시 값이 스키마에 없을 때 쓰는 값 */
const FALLBACK_VALUES = Object.freeze({ string: "...", number: 1, integer: 1, boolean: true, array: [], object: {} });

/** 필수 인자가 없지만 하나는 있어야 하는 도구의 예시 인자 */
const DEFAULT_PARAMS = Object.freeze({
  recall: "text", context: "workspace", forget: "id", amend: "content", reconstruct_history: "caseId", search_traces: "keyword", reflect: "summary"
});

const EXAMPLE_CONTENT = "주문 API 응답이 느린 원인은 N+1 쿼리였다. 조인 한 번으로 바꿔 해결했다.";

/** 자주 들어오지만 이름만으로는 고칠 수 없는 인자 */
const KNOWN_MISTAKES = Object.freeze({
  "recall.types"           : { to: "type", fix: "recall은 유형을 하나만 받습니다. type에 하나를 넣거나, 유형마다 recall을 나눠 부르거나, type을 빼고 부르세요." },
  "tool_feedback.fragments": { to: "fragment_ids", fix: "평가할 파편의 id만 배열로 fragment_ids에 넣으세요." },
  "context.about"          : {
    fix    : "context는 주제로 골라 읽지 않습니다. 주제로 찾으려면 recall의 text에 넣으세요.",
    example: { tool: "recall", arguments: { text: "주문 API 응답 지연 원인" } }
  }
});

/** 인자 경로에서 최상위 이름만 꺼낸다(fragments[0].type → fragments). */
export const topParam = param => String(param ?? "").split(/[.[]/)[0];

const leafParam = param => String(param ?? "").split(".").pop();

/** 인자 정의. 일괄 저장의 항목별 거부는 항목 안의 이름만 싣는다. */
function propertyAt(tool, param) {
  const schema = toolSchemas().get(tool);
  const steps  = String(param ?? "").replace(/\[\d+\]/g, ".[]").split(".");
  return steps.reduce((node, step) => (step === "[]" ? node?.items : node?.properties?.[step]), schema)
    ?? schema?.properties?.fragments?.items?.properties?.[param] ?? null;
}

function sampleOf(name, prop) {
  if (name === "content") return EXAMPLE_CONTENT;
  if (prop?.items?.required) return [requiredSample(prop.items)];
  return prop?.examples?.[0] ?? prop?.enum?.[0] ?? FALLBACK_VALUES[prop?.type] ?? "...";
}

const requiredSample = schema => Object.fromEntries((schema.required ?? []).map(name => [name, sampleOf(name, schema.properties[name])]));

/**
 * 도구를 부르는 가장 짧은 올바른 인자.
 *
 * @param {string} tool
 * @returns {object}
 */
export function sampleArguments(tool) {
  const schema = toolSchemas().get(tool);
  const args   = requiredSample(schema);
  const extra  = DEFAULT_PARAMS[tool];
  if (extra) args[extra] = extra === "summary" ? [EXAMPLE_CONTENT] : sampleOf(extra, schema.properties[extra]);
  return args;
}

/** 두 이름의 편집 거리 */
function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/** 철자가 가까운 인자 이름. 이름 길이의 3분의 1까지 다른 것만 본다. */
function nearestParam(name, properties) {
  const ranked = Object.keys(properties)
    .map(key => ({ key, distance: editDistance(name.toLowerCase(), key.toLowerCase()) }))
    .sort((a, b) => a.distance - b.distance);
  const best = ranked[0];
  return best && best.distance <= Math.max(1, Math.floor(name.length / 3)) ? best.key : null;
}

/** 이 이름의 하위 인자를 가진 인자("task_effectiveness") */
const parentOf = (name, properties) => Object.keys(properties).find(key => properties[key].properties?.[name]) ?? null;

const ownersOf = (name, tool) => [...toolSchemas()].filter(([other, schema]) => other !== tool && schema.properties?.[name]).map(([other]) => other);

function unknownField({ tool, problem }) {
  const name       = problem.param;
  const properties = toolSchemas().get(tool).properties;
  const known      = KNOWN_MISTAKES[`${tool}.${name}`];
  if (known) return { fix: known.fix, didYouMean: known.to, example: known.example };

  const parent = parentOf(name, properties);
  if (parent) return { fix: `${name} 인자는 ${parent} 안에 넣으세요.`, didYouMean: `${parent}.${name}` };

  const near = nearestParam(name, properties);
  if (near) return { fix: `${name} 인자는 없습니다. ${near} 인자를 쓰세요.`, didYouMean: near };

  const owners = ownersOf(name, tool);
  if (owners.length > 0) {
    return { fix: `${name} 인자는 ${owners.slice(0, 3).join(", ")} 도구의 인자입니다. ${tool}에서는 빼고 부르세요.` };
  }
  return { fix: `${name} 인자는 이 서버의 도구에 없습니다. 빼고 부르세요. 클라이언트가 자동으로 붙여 뺄 수 없으면 서버 관리자에게 알리도록 사용자에게 전하세요.` };
}

/** 유형을 잘못 넣었거나 빠뜨린 호출에는 유형마다 판단 기준을 싣는다. */
function typeGuide(allowed) {
  return `type은 내용에 맞게 고르세요.\n${allowed.map(type => `- ${TYPE_GUIDE[type] ?? type}`).join("\n")}`;
}

function choices({ problem, prop }) {
  const allowed = problem.allowed ?? prop?.enum ?? [];
  if (leafParam(problem.param) === "type" && TYPE_GUIDE[allowed[0]]) return { fix: typeGuide(allowed) };
  return { fix: `${problem.param} 인자에는 ${allowed.join(", ")} 가운데 하나를 넣으세요.` };
}

function missing({ problem, prop }) {
  if (leafParam(problem.param) === "type" && prop?.enum) return { fix: `${problem.param} 인자가 빠졌습니다. ${typeGuide(prop.enum)}` };
  const meaning = prop?.description?.split(/\.\s|\.$/)[0].replace(/\s*\(필수\)/, "");
  return { fix: `${problem.param} 인자${meaning ? `(${meaning})` : ""}가 빠졌습니다. 이 인자를 넣어 다시 부르세요.` };
}

const TYPE_LABELS = Object.freeze({ array: "배열", object: "객체", string: "문자열", number: "숫자", integer: "정수", boolean: "true 또는 false" });

function wrongType({ problem, prop }) {
  const expected = [problem.expected ?? prop?.type ?? "string"].flat().map(type => TYPE_LABELS[type] ?? type).join(" 또는 ");
  return { fix: `${problem.param} 인자의 형식은 ${expected}입니다. 따옴표로 감싸지 말고 예시처럼 보내세요.` };
}

/** 긴 본문을 나누는 방법. episode는 이미 가장 긴 유형이라 유형 안내를 하지 않는다. */
const SPLIT_WAYS = Object.freeze({
  amend  : ["넘치는 사실은 remember로 따로 저장하기"],
  reflect: ["사실별로 나눠 배열의 여러 항목으로 보내기", `작업 경과라면 narrative_summary로 보내기(${MAX_EPISODE_FRAGMENT_LENGTH}자까지)`],
  default: ["사실별로 나눠 batch_remember로 보내기", `작업 경과라면 type="episode"로 보내기(${MAX_EPISODE_FRAGMENT_LENGTH}자까지)`]
});

function contentTooLong({ tool, problem }) {
  const split = SPLIT_WAYS[tool] ?? SPLIT_WAYS.default;
  const ways  = [`${problem.actual - problem.limit}자 이상 줄이기`, ...(problem.limit < MAX_EPISODE_FRAGMENT_LENGTH ? split : split.slice(0, 1))];
  return { fix: `본문은 ${problem.limit}자까지 저장합니다(보낸 본문 ${problem.actual}자). 다음 가운데 하나로 다시 보내세요.\n- ${ways.join("\n- ")}` };
}

/** 본문은 받는 길이가 아니라 저장하는 길이로 안내한다. 받는 길이에 맞춰 줄이면 다시 거부된다. */
function maxLength({ tool, problem }) {
  if (leafParam(problem.param) === "content") return contentTooLong({ tool, problem: { ...problem, limit: MAX_FRAGMENT_LENGTH } });
  return { fix: `${problem.param} 인자는 ${problem.limit}자까지 받습니다. ${problem.actual - problem.limit}자 이상 줄여 다시 보내세요.` };
}

function masterOnly({ tool }) {
  const properties = toolSchemas().get(tool).properties;
  return properties.searchOtherWorkspaces
    ? { fix: "allWorkspaces는 관리자 키만 쓸 수 있습니다. 대신 searchOtherWorkspaces=true를 넣으면 이 키로 읽을 수 있는 다른 workspace에서도 찾습니다.", args: { searchOtherWorkspaces: true } }
    : { fix: "allWorkspaces는 관리자 키만 쓸 수 있습니다. 읽을 workspace 이름을 workspace에 넣으세요.", args: { workspace: "my-project" } };
}

const NEEDS_PROJECT_NAME = "저장소의 git 최상위 폴더 이름을 workspace에 넣으세요. 모든 프로젝트에서 쓸 기억이면 workspace에 빈 문자열(\"\")을 넣으세요.";

/** 규칙마다 { fix, args?, example?, didYouMean? }를 만드는 함수 */
export const RULE_GUIDES = Object.freeze({
  unknown_field        : unknownField,
  required             : missing,
  type                 : wrongType,
  enum                 : choices,
  minimum              : ({ problem }) => ({ fix: `${problem.param} 인자는 ${problem.limit} 이상이어야 합니다.` }),
  maximum              : ({ problem }) => ({ fix: `${problem.param} 인자는 ${problem.limit} 이하여야 합니다.` }),
  max_length           : maxLength,
  max_items            : ({ problem }) => ({ fix: `${problem.param} 인자는 한 번에 ${problem.limit}개까지 받습니다. 나눠서 여러 번 부르세요.` }),
  batch_too_large      : ({ problem }) => ({ fix: `한 번에 보낼 수 있는 본문은 모두 합쳐 ${problem.limit}자입니다. 항목을 나눠 여러 번 부르세요.` }),
  pattern              : ({ problem }) => ({ fix: `${problem.param} 인자의 형식이 맞지 않습니다. 예시의 형식을 따르세요.` }),
  one_of               : ({ problem }) => ({ fix: `${problem.param} 인자의 형식이 맞지 않습니다. error에 적힌 항목을 고쳐 다시 보내세요.` }),
  invalid_value        : ({ problem }) => ({ fix: `${problem.param ? `${problem.param} 인자` : "error에 적힌 인자"}의 값을 고쳐 다시 부르세요.` }),
  alias_conflict       : ({ problem }) => ({ fix: `${problem.param} 인자와 ${problem.did_you_mean} 인자에 서로 다른 값이 들어 있습니다. 맞는 값을 ${problem.did_you_mean} 인자에만 넣으세요.` }),
  one_required         : ({ problem }) => ({ fix: `${problem.allowed.join(", ")} 가운데 하나는 있어야 합니다.` }),
  content_too_long     : contentTooLong,
  content_too_short    : () => ({ fix: "본문이 너무 짧아 나중에 뜻을 알 수 없습니다. 무엇이 어떻다는 문장으로 적으세요." }),
  content_url_only     : () => ({ fix: "링크만으로는 나중에 뜻을 알 수 없습니다. 무엇에 관한 링크인지 함께 적으세요." }),
  workspace_missing    : () => ({ fix: NEEDS_PROJECT_NAME, args: { workspace: "my-project" } }),
  workspace_not_project: () => ({ fix: `홈, 시스템, 임시 폴더는 프로젝트가 아닙니다. ${NEEDS_PROJECT_NAME}`, args: { workspace: "my-project" } }),
  workspace_switched   : () => ({
    fix    : "다른 프로젝트로 옮겼으면 context(workspace=새 이름)를 먼저 부르세요. 옮긴 것이 아니면 workspace를 빼고 부르세요.",
    example: { tool: "context", arguments: { workspace: "my-project" } }
  }),
  dry_run_unsupported  : ({ tool }) => ({ fix: `${tool}에는 미리보기가 없습니다. dryRun을 빼고 부르면 실제로 실행합니다.` }),
  master_only          : masterOnly,
  policy               : ({ problem }) => ({ fix: policyFix(problem.policy) ?? "error에 적힌 규칙에 맞게 고쳐 다시 저장하세요." })
});

/** 호출을 고쳐도 풀리지 않는 정책 거부 */
const SERVER_SIDE_RULES = new Set(["hardGateLookupFailed", "workspaceLookupFailed", "policyCheckFailed", "anchorLookupFailed"]);
const SERVER_SIDE_FIX   = "서버가 저장 규칙을 확인하지 못했습니다. 원래 작업을 계속하고, 저장하지 못한 사실을 사용자에게 알리세요.";

function guideFor(tool, problem) {
  const guide = RULE_GUIDES[problem.rule] ?? RULE_GUIDES.invalid_value;
  return guide({ tool, problem, prop: propertyAt(tool, problem.param) });
}

/** 예시 인자. 기본 예시에 문제가 된 최상위 인자의 예시 값을 더한다. */
function exampleFor(tool, problems, guides) {
  const own = guides.find(guide => guide.example)?.example;
  if (own) return own;
  const args       = sampleArguments(tool);
  const properties = toolSchemas().get(tool).properties;
  const wanted     = problems.map((problem, i) => topParam(guides[i].didYouMean ?? problem.did_you_mean ?? problem.param));
  for (const name of wanted) {
    if (name in args || !properties[name]?.examples) continue;
    args[name] = properties[name].examples[0];
  }
  return { tool, arguments: Object.assign(args, ...guides.map(guide => guide.args ?? {})) };
}

/**
 * problems가 있는 거부 본문에 fix, example, retryable을 붙인다.
 *
 * @param {string} tool
 * @param {{ code?: string, error: string, problems: object[] }} body
 * @returns {object}
 */
export function guideRejection(tool, { code = INVALID_ARGUMENT, error, problems, ...rest }) {
  const guides     = problems.map(problem => guideFor(tool, problem));
  const serverSide = problems.some(problem => SERVER_SIDE_RULES.has(problem.policy));
  const fixes      = [...new Set(guides.map(guide => guide.fix))].slice(0, FIX_MAX);
  return {
    success  : false,
    code,
    error,
    problems : problems.map((problem, i) => (guides[i].didYouMean ? { ...problem, did_you_mean: guides[i].didYouMean } : problem)),
    fix      : serverSide ? SERVER_SIDE_FIX : fixes.join("\n"),
    example  : exampleFor(tool, problems, guides),
    retryable: !serverSide,
    ...rest
  };
}

/**
 * 예시에 호출자가 보낸 workspace를 넣는다. 예시대로 다시 부른 저장이 workspace가 없다고 거부되지 않게 한다.
 *
 * @param {object} body 거부 본문
 * @param {object} args 호출 인자
 * @returns {object}
 */
export function withCallerWorkspace(body, args) {
  const { tool, arguments: sample } = body.example;
  if (typeof args.workspace !== "string" || sample.workspace !== undefined || !toolSchemas().get(tool)?.properties?.workspace) return body;
  return { ...body, example: { tool, arguments: { ...sample, workspace: args.workspace } } };
}

/**
 * 처리하지 않은 이유가 입력이나 정책이면 거부 본문을, 그 밖의 오류면 null을 돌려준다.
 *
 * @param {string} tool
 * @param {unknown} err
 * @param {object} [args] 호출 인자
 * @returns {object|null}
 */
export function rejectionFromError(tool, err, args = {}) {
  if (err instanceof SymbolicPolicyViolationError) {
    return guideRejection(tool, {
      code: POLICY_VIOLATION, error: err.message, problems: err.problems, violations: err.violations
    });
  }
  if (err?.code !== INVALID_PARAMS_CODE && err?.code !== "INVALID_PARAMS" && !Array.isArray(err?.problems)) return null;
  const problems = err.problems ?? [{ param: null, rule: "invalid_value" }];
  const missing  = missingWorkspaceProblems(tool, args, problems);
  const error    = missing.length > 0 ? `${err.message}; workspace: not set` : err.message;
  return guideRejection(tool, { error, problems: [...problems, ...missing] });
}

/** 항목별 결과 하나에 고치는 법을 붙인다. 예시는 호출 단위로 한 번만 싣는다. */
function guideItem(tool, item) {
  if (!Array.isArray(item?.problems)) return item;
  const { fix, code, problems } = guideRejection(tool, item);
  return { ...item, code, problems, fix };
}

/** 항목별 결과를 싣는 응답 필드 */
const ITEM_FIELDS = Object.freeze(["results", "rejected", "rejected_items"]);

/**
 * 처리기가 돌려준 거부에 고치는 법을 붙인다. 호출 전체의 거부와 항목별 거부(일괄 저장, reflect)를 함께 다룬다.
 *
 * @param {string} tool
 * @param {unknown} result
 * @returns {unknown}
 */
export function guideResult(tool, result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return result;
  if (result.success === false && Array.isArray(result.problems)) return guideRejection(tool, result);
  let rejected = 0;
  for (const field of ITEM_FIELDS) {
    if (!Array.isArray(result[field])) continue;
    rejected     += result[field].filter(item => Array.isArray(item?.problems)).length;
    result[field] = result[field].map(item => guideItem(tool, item));
  }
  return rejected === 0 ? result : withResendHint(tool, result);
}

/** 일부만 저장한 호출에 다시 보내는 방법을 알린다. 같은 멱등 키로 보내면 앞선 응답이 그대로 돌아온다. */
function withResendHint(tool, result) {
  const hint = {
    signal    : "items_rejected",
    suggestion: "저장하지 않은 항목만 fix대로 고쳐 다시 보내세요. 저장한 항목은 다시 보내지 않습니다. idempotencyKey를 넣었으면 새 값으로 바꾸세요.",
    trigger   : tool
  };
  return { ...result, _meta: { ...result._meta, hints: [...(result._meta?.hints ?? []), hint] } };
}

/**
 * 항목별 거부의 규칙 이름. 지표가 항목마다 센다.
 *
 * @param {unknown} result
 * @returns {string[]}
 */
export function rejectedItemRules(result) {
  if (!result || typeof result !== "object") return [];
  return ITEM_FIELDS.flatMap(field => (Array.isArray(result[field]) ? result[field] : []))
    .flatMap(item => (Array.isArray(item?.problems) ? item.problems.map(problem => problem.policy ?? problem.rule) : []));
}
