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
 * 일만 적고, 보낸 본문과 호출자 정보는 응답에 넣지 않는다. example은 받은 호출에서 문제가 된 인자만 바꾼 것이고, 서버가
 * 모르는 값은 <<…>> 빈자리로 둔다(echo-args.js). 빈자리를 채우지 않고 보낸 호출은 rejectPlaceholders가 거부한다.
 */

import { INVALID_PARAMS_CODE, inputError }                  from "../input-error.js";
import { MAX_EPISODE_FRAGMENT_LENGTH, MAX_FRAGMENT_LENGTH } from "../memory/contentGuard.js";
import { SymbolicPolicyViolationError }                     from "../symbolic/errors.js";
import { policyFix, TYPE_GUIDE }                            from "../symbolic/policy-fixes.js";
import { toolSchemas }                                      from "./tool-args.js";
import { missingWorkspaceProblems }                         from "./workspace-missing.js";
import { RESOLUTION_STATUSES }                              from "../memory/resolutionStatus.js";
import { echoArguments }                                    from "./echo-args.js";
import { DROP, findPlaceholder, placeholder }               from "./placeholder.js";

export const INVALID_ARGUMENT  = "INVALID_ARGUMENT";
export const POLICY_VIOLATION  = "SYMBOLIC_POLICY_VIOLATION";

/** 한 응답에 싣는 안내 수 상한. 넘는 위반은 problems에만 남는다. */
const FIX_MAX = 5;

/** 자주 들어오지만 이름만으로는 고칠 수 없는 인자 */
const KNOWN_MISTAKES = Object.freeze({
  "recall.types"           : recallTypes,
  "tool_feedback.fragments": () => ({
    fix: "평가할 파편의 id만 배열로 fragment_ids에 넣으세요.", didYouMean: "fragment_ids", set: { fragment_ids: placeholder("평가할 파편 id의 배열") }
  }),
  "context.about"          : () => ({
    fix    : "context는 주제로 골라 읽지 않습니다. 주제로 찾으려면 recall의 text에 넣으세요.",
    example: { tool: "recall", arguments: { text: placeholder("찾는 내용") } }
  })
});

/** recall은 유형을 하나만 받는다. 여러 유형 가운데 하나를 골라 주면 찾으려던 것과 다른 검색이 된다. */
function recallTypes({ prop, value }) {
  const asked = [value].flat().filter(type => prop?.enum?.includes(type));
  const calls = asked.map(type => `- recall(type="${type}", 나머지 인자는 그대로)`);
  return {
    fix: ["recall은 유형을 하나만 받습니다. types를 빼면 모든 유형에서 찾습니다. 유형을 좁히려면 유형마다 나눠 부르세요.", ...calls].join("\n"),
    didYouMean: "type"
  };
}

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

/** 도구 스키마에 적힌 허용 값 */
const enumOf = (tool, param) => propertyAt(tool, param)?.enum ?? [];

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

/** 다른 이름의 인자로 옮길 값. 허용 값, 숫자처럼 그대로 실어도 되는 값만 옮기고 글은 빈자리로 둔다. */
const movedValue = (tool, from, to, value) =>
  echoArguments(tool, { [to]: value })[to]?.toString().startsWith("<<") === false
    ? value
    : placeholder(`보낸 ${from}의 값을 ${to} 형식에 맞게`);

function unknownField({ tool, problem, args }) {
  const name       = problem.param;
  const properties = toolSchemas().get(tool).properties;
  const value      = args[name];
  const known      = KNOWN_MISTAKES[`${tool}.${name}`];
  if (known) return known({ prop: properties.type, value });

  const parent = parentOf(name, properties);
  if (parent) {
    return { fix: `${name} 인자는 ${parent} 안에 넣으세요.`, didYouMean: `${parent}.${name}`, set: { [`${parent}.${name}`]: placeholder(`보낸 ${name} 그대로`) } };
  }

  const near = nearestParam(name, properties);
  if (near) return { fix: `${name} 인자는 없습니다. ${near} 인자를 쓰세요.`, didYouMean: near, set: args[near] === undefined ? { [near]: movedValue(tool, name, near, value) } : {} };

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

const oneOf = allowed => placeholder(`${allowed.join(", ")} 가운데 맞는 하나`);

function choices({ problem, prop }) {
  const allowed = problem.allowed ?? prop?.enum ?? [];
  const fill    = oneOf(allowed);
  if (leafParam(problem.param) === "type" && TYPE_GUIDE[allowed[0]]) return { fix: typeGuide(allowed), fill };
  return { fix: `${problem.param} 인자에는 ${allowed.join(", ")} 가운데 하나를 넣으세요.`, fill };
}

/** 빠진 인자의 빈자리 문구 */
function blankFor(name, prop) {
  if (prop?.enum) return oneOf(prop.enum);
  return prop?.type === "boolean" ? placeholder("true 또는 false") : placeholder(`${leafParam(name)}에 넣을 값`);
}

function missing({ problem, prop }) {
  const fill = blankFor(problem.param, prop);
  if (leafParam(problem.param) === "type" && prop?.enum) return { fix: `${problem.param} 인자가 빠졌습니다. ${typeGuide(prop.enum)}`, fill };
  const meaning = prop?.description?.split(/\.\s|\.$/)[0].replace(/\s*\(필수\)/, "");
  return { fix: `${problem.param} 인자${meaning ? `(${meaning})` : ""}가 빠졌습니다. 이 인자를 넣어 다시 부르세요.`, fill };
}

const TYPE_LABELS = Object.freeze({ array: "배열", object: "객체", string: "문자열", number: "숫자", integer: "정수", boolean: "true 또는 false" });

function wrongType({ problem, prop }) {
  const expected = [problem.expected ?? prop?.type ?? "string"].flat().map(type => TYPE_LABELS[type] ?? type).join(" 또는 ");
  return { fix: `${problem.param} 인자의 형식은 ${expected}입니다. 그 형식으로 바꿔 보내세요.`, fill: placeholder(`보낸 ${leafParam(problem.param)}의 값을 ${expected}로`) };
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
  return {
    fix : `본문은 ${problem.limit}자까지 저장합니다(보낸 본문 ${problem.actual}자). 다음 가운데 하나로 다시 보내세요.\n- ${ways.join("\n- ")}`,
    fill: placeholder(`보낸 본문을 ${problem.actual - problem.limit}자 이상 줄인 글`)
  };
}

/** 본문은 받는 길이가 아니라 저장하는 길이로 안내한다. 받는 길이에 맞춰 줄이면 다시 거부된다. */
function maxLength({ tool, problem }) {
  if (leafParam(problem.param) === "content") return contentTooLong({ tool, problem: { ...problem, limit: MAX_FRAGMENT_LENGTH } });
  const over = problem.actual - problem.limit;
  return {
    fix : `${problem.param} 인자는 ${problem.limit}자까지 받습니다. ${over}자 이상 줄여 다시 보내세요.`,
    fill: placeholder(`보낸 ${leafParam(problem.param)}에서 ${over}자 이상 줄인 글`)
  };
}

function masterOnly({ tool }) {
  const properties = toolSchemas().get(tool).properties;
  return properties.searchOtherWorkspaces
    ? { fix: "allWorkspaces는 관리자 키만 쓸 수 있습니다. 대신 searchOtherWorkspaces=true를 넣으면 이 키로 읽을 수 있는 다른 workspace에서도 찾습니다.", set: { searchOtherWorkspaces: true } }
    : { fix: "allWorkspaces는 관리자 키만 쓸 수 있습니다. 읽을 workspace 이름을 workspace에 넣으세요.", set: { workspace: placeholder("읽을 workspace 이름") } };
}

const NEEDS_PROJECT_NAME = "저장소의 git 최상위 폴더 이름을 workspace에 넣으세요. 모든 프로젝트에서 쓸 기억이면 workspace에 빈 문자열(\"\")을 넣으세요.";

const PROJECT_BLANK = placeholder("저장소의 git 최상위 폴더 이름");

/** 정책마다 예시에서 고칠 인자. 표에 없으면 문제가 된 인자를 빈자리로 둔다. */
const POLICY_SETS = Object.freeze({
  caseIdHasResolutionStatus  : { resolutionStatus: oneOf(RESOLUTION_STATUSES) },
  fragmentHasWorkspace       : { workspace: PROJECT_BLANK },
  workspaceNotAllowed        : { workspace: placeholder("이 키에 허용된 workspace") },
  anchorPermissionRequired   : { isAnchor: DROP },
  anchorLimitExceeded        : { isAnchor: DROP },
  anchorContextBudgetExceeded: { isAnchor: DROP }
});

function policyGuide({ problem }) {
  const set = POLICY_SETS[problem.policy] ?? { content: placeholder("규칙에 맞게 고친 본문") };
  return {
    fix : policyFix(problem.policy) ?? "error에 적힌 규칙에 맞게 고쳐 다시 저장하세요.",
    set : String(problem.policy).startsWith("sensitive.") ? { content: placeholder("비밀값을 지운 본문") } : set,
    keep: true
  };
}

/**
 * 규칙마다 고치는 법을 만드는 함수. 받는 값은 { tool, problem, prop, args }이고 돌려주는 값은 아래와 같다.
 *
 *   fix         할 일을 적은 문장
 *   fill        문제가 된 인자에 넣을 빈자리. 없으면 그 인자를 예시에서 뺀다
 *   set         그 밖에 예시에서 바꿀 인자
 *   keep        true면 문제가 된 인자를 예시에서 빼지 않는다
 *   example     받은 호출과 다른 도구를 불러야 할 때의 예시
 *   didYouMean  대신 쓸 인자 이름
 */
export const RULE_GUIDES = Object.freeze({
  unknown_field        : unknownField,
  required             : missing,
  type                 : wrongType,
  enum                 : choices,
  minimum              : ({ problem }) => ({ fix: `${problem.param} 인자는 ${problem.limit} 이상이어야 합니다.`, fill: placeholder(`${problem.limit} 이상의 값`) }),
  maximum              : ({ problem }) => ({ fix: `${problem.param} 인자는 ${problem.limit} 이하여야 합니다.`, fill: placeholder(`${problem.limit} 이하의 값`) }),
  max_length           : maxLength,
  max_items            : ({ problem }) => ({
    fix: `${problem.param} 인자는 한 번에 ${problem.limit}개까지 받습니다. 나눠서 여러 번 부르세요.`, fill: placeholder(`보낸 항목 가운데 ${problem.limit}개까지`)
  }),
  batch_too_large      : ({ problem }) => ({
    fix: `한 번에 보낼 수 있는 본문은 모두 합쳐 ${problem.limit}자입니다. 항목을 나눠 여러 번 부르세요.`, fill: placeholder(`본문 합계가 ${problem.limit}자를 넘지 않게 나눈 항목`)
  }),
  pattern              : ({ problem, prop }) => ({
    fix : `${problem.param} 인자의 형식이 맞지 않습니다.${prop?.examples?.length ? ` 맞는 형식의 예: ${prop.examples.slice(0, 2).join(", ")}` : ""}`,
    fill: placeholder(`형식에 맞게 고친 ${leafParam(problem.param)}`)
  }),
  one_of               : ({ problem }) => ({
    fix: `${problem.param} 인자의 형식이 맞지 않습니다. error에 적힌 항목을 고쳐 다시 보내세요.`, fill: placeholder(`error에 적힌 항목을 고친 ${topParam(problem.param)}`)
  }),
  invalid_value        : ({ problem }) => ({
    fix: `${problem.param ? `${problem.param} 인자` : "error에 적힌 인자"}의 값을 고쳐 다시 부르세요.`, fill: placeholder(`고친 ${leafParam(problem.param)}`)
  }),
  placeholder_value    : ({ problem }) => ({
    fix: `${problem.param} 인자에 서버가 예시에 비워 둔 자리(<<…>>)가 그대로 들어 있습니다. 실제 값으로 바꿔 보내세요. 넣을 값이 없으면 그 인자를 빼세요.`,
    fill: placeholder(`실제 ${problem.param} 값`)
  }),
  ids_with_search      : ({ problem }) => ({
    fix : `ids는 받은 id의 본문을 여는 인자라 검색과 함께 쓰지 않습니다. 본문을 열려면 ${problem.conflicts.join(", ")} 인자를 빼고, 새로 찾으려면 ids를 빼세요.`,
    set : Object.fromEntries(problem.conflicts.map(name => [name, DROP])),
    keep: true
  }),
  alias_conflict       : ({ problem }) => ({
    fix: `${problem.param} 인자와 ${problem.did_you_mean} 인자에 서로 다른 값이 들어 있습니다. 맞는 값을 ${problem.did_you_mean} 인자에만 넣으세요.`,
    set: { [problem.did_you_mean]: placeholder(`두 값 가운데 맞는 ${problem.did_you_mean}`) }
  }),
  one_required         : ({ problem }) => ({
    fix : `${problem.allowed.join(", ")} 가운데 하나는 있어야 합니다.`,
    set : { [problem.allowed[0]]: placeholder(problem.allowed.length > 1 ? `${problem.allowed[0]}의 값. ${problem.allowed.slice(1, 4).join(", ")} 인자로 바꿔도 됩니다` : `${problem.allowed[0]}의 값`) },
    keep: true
  }),
  content_too_long     : contentTooLong,
  content_too_short    : () => ({ fix: "본문이 너무 짧아 나중에 뜻을 알 수 없습니다. 무엇이 어떻다는 문장으로 적으세요.", fill: placeholder("무엇이 어떻다는 문장으로 적은 본문") }),
  content_url_only     : () => ({ fix: "링크만으로는 나중에 뜻을 알 수 없습니다. 무엇에 관한 링크인지 함께 적으세요.", fill: placeholder("무엇에 관한 링크인지 함께 적은 본문") }),
  workspace_missing    : () => ({ fix: NEEDS_PROJECT_NAME, fill: PROJECT_BLANK }),
  workspace_not_project: () => ({ fix: `홈, 시스템, 임시 폴더는 프로젝트가 아닙니다. ${NEEDS_PROJECT_NAME}`, fill: PROJECT_BLANK }),
  workspace_switched   : () => ({
    fix    : "다른 프로젝트로 옮겼으면 context(workspace=새 이름)를 먼저 부르세요. 옮긴 것이 아니면 workspace를 빼고 부르세요.",
    example: { tool: "context", arguments: { workspace: placeholder("새로 작업할 프로젝트 이름") } }
  }),
  dry_run_unsupported  : ({ tool }) => ({ fix: `${tool}에는 미리보기가 없습니다. dryRun을 빼고 부르면 실제로 실행합니다.` }),
  master_only          : masterOnly,
  policy               : policyGuide
});

/** 호출을 고쳐도 풀리지 않는 정책 거부 */
const SERVER_SIDE_RULES = new Set(["hardGateLookupFailed", "workspaceLookupFailed", "policyCheckFailed", "anchorLookupFailed"]);
const SERVER_SIDE_FIX   = "서버가 저장 규칙을 확인하지 못했습니다. 원래 작업을 계속하고, 저장하지 못한 사실을 사용자에게 알리세요.";

function guideFor(tool, problem, args) {
  const guide = RULE_GUIDES[problem.rule] ?? RULE_GUIDES.invalid_value;
  return guide({ tool, problem, prop: propertyAt(tool, problem.param), args });
}

/** 위반 하나가 예시에서 바꾸는 인자. pathOf는 항목별 거부의 인자 이름을 전체 호출의 경로로 바꾼다. */
function changesOf(guide, problem, pathOf) {
  const own = problem.param && !guide.keep ? { [pathOf(problem.param)]: guide.fill ?? DROP } : {};
  const set = Object.fromEntries(Object.entries(guide.set ?? {}).map(([name, value]) => [pathOf(name), value]));
  return { ...own, ...set };
}

/** 받은 호출에서 문제가 된 인자만 바꾼 예시 */
function exampleFor(tool, problems, guides, args) {
  const own = guides.find(guide => guide.example)?.example;
  if (own) return own;
  const set = Object.assign({}, ...problems.map((problem, i) => changesOf(guides[i], problem, name => name)));
  return { tool, arguments: echoArguments(tool, args, set) };
}

/**
 * problems가 있는 거부 본문에 fix, example, retryable을 붙인다. 호출을 고쳐도 풀리지 않는 거부에는 example이 없다.
 *
 * @param {string} tool
 * @param {{ code?: string, error: string, problems: object[] }} body
 * @param {object} [args] 받은 인자
 * @returns {object}
 */
export function guideRejection(tool, { code = INVALID_ARGUMENT, error, problems, ...rest }, args = {}) {
  const guides     = problems.map(problem => guideFor(tool, problem, args));
  const serverSide = problems.some(problem => SERVER_SIDE_RULES.has(problem.policy));
  const fixes      = [...new Set(guides.map(guide => guide.fix))].slice(0, FIX_MAX);
  return {
    success  : false,
    code,
    error,
    problems : problems.map((problem, i) => (guides[i].didYouMean ? { ...problem, did_you_mean: guides[i].didYouMean } : problem)),
    fix      : serverSide ? SERVER_SIDE_FIX : fixes.join("\n"),
    ...(serverSide ? {} : { example: exampleFor(tool, problems, guides, args) }),
    retryable: !serverSide,
    ...rest
  };
}

/**
 * 예시의 빈자리를 채우지 않고 보낸 호출을 거부한다. 인자 점검을 경고만 하도록 설정한 서버에서도 거부한다. 그대로 받으면
 * 빈자리 문구가 기억이나 세션의 workspace로 남는다.
 *
 * @param {string} tool
 * @param {object} args
 */
export function rejectPlaceholders(tool, args) {
  const param = findPlaceholder(args);
  if (param) throw inputError(`Invalid arguments for ${tool}: ${param}: placeholder was not filled in`, [{ param, rule: "placeholder_value" }]);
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
    }, args);
  }
  if (err?.code !== INVALID_PARAMS_CODE && err?.code !== "INVALID_PARAMS" && !Array.isArray(err?.problems)) return null;
  const problems = err.problems ?? [{ param: null, rule: "invalid_value" }];
  const missing  = missingWorkspaceProblems(tool, args, problems);
  const error    = missing.length > 0 ? `${err.message}; workspace: not set` : err.message;
  return guideRejection(tool, { error, problems: [...problems, ...missing] }, args);
}

/** 처리기가 위반 목록 없이 돌려준 실패의 고치는 법. 값은 받은 인자와 실패 본문으로 만든다. */
const FAILURE_GUIDES = Object.freeze({
  not_owner: ({ tool }) => (tool === "amend"
    ? {
      fix    : "다른 키가 저장한 기억이라 이 키로는 고칠 수 없습니다. 확인한 사실이 다르면 새 기억으로 저장하세요.",
      example: { tool: "remember", arguments: { content: placeholder("확인한 사실"), topic: placeholder("프로젝트 이름"), type: oneOf(enumOf("remember", "type")) } }
    }
    : { fix: "다른 키가 저장한 기억의 링크는 공유 그룹에서 link 권한을 받은 키만 바꿀 수 있습니다. 원래 작업을 계속하세요." }),
  fragment_not_found: () => ({
    fix: "이 id의 기억이 없거나 이 키로 볼 수 없습니다. id를 다시 확인하려면 recall로 찾으세요.",
    example: { tool: "recall", arguments: { text: placeholder("고치려던 기억의 내용") } }
  }),
  fragment_expired: ({ args }) => ({
    fix: "이미 다른 기억으로 대체됐거나 닫힌 기억이라 고칠 수 없습니다. 무엇으로 대체됐는지 이력에서 확인하고 그 기억을 고치세요.",
    example: { tool: "fragment_history", arguments: echoArguments("fragment_history", { id: args.id }) }
  }),
  revision_conflict: ({ args }) => ({
    fix: "읽은 뒤에 다른 호출이 이 기억을 바꿨습니다. 지금 본문을 읽고 다시 고치세요.",
    example: { tool: "recall", arguments: echoArguments("recall", { ids: [args.id] }) }
  }),
  duplicate: ({ result }) => ({
    fix: "바꾸려는 본문과 같은 기억이 이미 있어 고치지 않았습니다. 그 기억(existingId)을 쓰세요.",
    example: { tool: "recall", arguments: echoArguments("recall", { ids: [result.existingId] }) }
  }),
  relation_protected: ({ args }) => ({
    fix: args.relationType === "contradicts"
      ? "contradicts 링크는 unlink로 지우지 않습니다. 두 기억을 읽고 어느 쪽이 맞는지 확인한 뒤, 맞는 내용을 remember(supersedes=[틀린 쪽 id])로 저장하면 모순이 닫힙니다."
      : "대체 이력을 나타내는 링크라 지울 수 없습니다. 원래 작업을 계속하세요.",
    ...(args.relationType === "contradicts" ? { example: { tool: "recall", arguments: echoArguments("recall", { ids: [args.fromId, args.toId] }) } } : {})
  }),
  invalid_relation: ({ tool, args }) => ({
    fix: `relationType에는 ${enumOf(tool, "relationType").join(", ")} 가운데 지금 걸린 관계를 넣으세요.`,
    example: { tool, arguments: echoArguments(tool, args, { relationType: oneOf(enumOf(tool, "relationType")) }) }
  }),
  fragment_limit_exceeded: () => ({
    fix: "이 키가 저장할 수 있는 기억 수가 상한에 이르러 저장하지 않았습니다. 원래 작업을 계속하고, 관리자에게 상한을 올려 달라고 사용자에게 알리세요."
  })
});

/** 같은 호출을 고쳐 다시 부르면 풀리는 실패 */
const RETRYABLE_FAILURES = new Set(["revision_conflict", "invalid_relation"]);

function guideFailure(tool, result, args) {
  const guide = Object.hasOwn(FAILURE_GUIDES, result.code ?? "") ? FAILURE_GUIDES[result.code]({ tool, args, result }) : null;
  return guide && result.fix === undefined ? { ...result, ...guide, retryable: RETRYABLE_FAILURES.has(result.code) } : result;
}

/** 항목별 결과를 싣는 응답 필드 */
const ITEM_FIELDS = Object.freeze(["results", "rejected", "rejected_items"]);

/** 항목 안의 인자 이름을 전체 호출의 경로로 바꾼다. reflect 항목은 field가, 일괄 저장 항목은 번호가 자리다. */
function pathOfItem(item) {
  if (item.field) return () => (item.index === undefined ? item.field : `${item.field}[${item.index}]`);
  return name => `fragments[${item.index}].${name}`;
}

/** 항목 하나가 받은 인자. 일괄 저장은 보낸 배열에서 읽고, reflect는 전체 인자를 쓴다. */
const argsOfItem = (item, args) => (item.field ? args : args.fragments?.[item.index] ?? {});

/**
 * 항목별 거부에 고치는 법을 붙이고, 거부된 항목만 담은 예시를 만든다.
 *
 * @returns {{ items: object[], set: Record<string, unknown>, rejected: number }}
 */
function guideItems(tool, list, args) {
  const set      = {};
  let   rejected = 0;
  const items    = list.map(item => {
    if (!Array.isArray(item?.problems)) return item;
    rejected += 1;
    const sent   = argsOfItem(item, args);
    const guides = item.problems.map(problem => guideFor(tool, problem, sent));
    item.problems.forEach((problem, i) => Object.assign(set, changesOf(guides[i], problem, pathOfItem(item))));
    const { fix, code, problems } = guideRejection(tool, item, sent);
    return { ...item, code, problems, fix };
  });
  return { items, set, rejected };
}

/**
 * 처리기가 돌려준 거부에 고치는 법을 붙인다. 호출 전체의 거부와 항목별 거부(일괄 저장, reflect)를 함께 다룬다.
 *
 * @param {string} tool
 * @param {unknown} result
 * @param {object} [args] 받은 인자
 * @returns {unknown}
 */
export function guideResult(tool, result, args = {}) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return result;
  if (result.success === false) return Array.isArray(result.problems) ? guideRejection(tool, result, args) : guideFailure(tool, result, args);
  const set      = {};
  let   rejected = 0;
  for (const field of ITEM_FIELDS) {
    if (!Array.isArray(result[field])) continue;
    const guided  = guideItems(tool, result[field], args);
    result[field] = guided.items;
    rejected     += guided.rejected;
    Object.assign(set, guided.set);
  }
  return rejected === 0 ? result : withResendHint(tool, result, echoRejected(tool, args, set));
}

/** 거부된 항목만 담은 인자. 이미 저장한 항목과 호출 전체에 걸린 글은 싣지 않는다. */
function echoRejected(tool, args, set) {
  const names = new Set([...Object.keys(set).map(topParam), "workspace"]);
  return echoArguments(tool, Object.fromEntries(Object.entries(args).filter(([name]) => names.has(name))), set, { restSaved: true });
}

/** 일부만 저장한 호출에 다시 보내는 방법을 알린다. 같은 멱등 키로 보내면 앞선 응답이 그대로 돌아온다. */
function withResendHint(tool, result, resendArgs) {
  const hint = {
    signal    : "items_rejected",
    suggestion: "저장하지 않은 항목만 fix대로 고쳐 다시 보내세요. 저장한 항목은 다시 보내지 않습니다. idempotencyKey를 넣었으면 새 값으로 바꾸세요.",
    example   : { tool, arguments: resendArgs }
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
