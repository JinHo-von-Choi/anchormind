/**
 * 도구 응답에 싣는 오류 문구
 *
 * 작성자: 최진호
 * 작성일: 2026-10-03
 *
 * 도구 처리기가 잡은 예외를 클라이언트 응답의 error 필드로 바꾼다. 처리기가
 * 의도해 던진 업무 오류(입력 검증, 권한, 한도)는 문구를 그대로 쓰고, DB 드라이버
 * 오류, 운영체제 호출 오류, 자바스크립트 실행 오류는 고정 문구로 바꾼다. 원문은
 * 호출자가 감사 기록과 서버 로그에 남긴다. 저장소 CHECK 제약 위반은 해당 도구의 정의가
 * 그 파라미터를 선언한 경우에만 인자 값 오류로 보고, 파라미터 이름과 허용 값 목록을 담은
 * 안내 문구로 바꾼다. 정의가 없거나 파라미터를 선언하지 않은 도구는 고정 문구를 쓴다.
 */

import pg from "pg";
import {
  rememberDefinition, batchRememberDefinition, amendDefinition, toolFeedbackDefinition
} from "./memory-schemas.js";
import { linkDefinition } from "./link-schema.js";
import { INVALID_PARAMS_CODE } from "../input-error.js";

export const INTERNAL_TOOL_ERROR = "Internal error";

const RUNTIME_ERROR_TYPES = [TypeError, ReferenceError, RangeError, SyntaxError, EvalError, URIError];
const SQLSTATE            = /^[0-9A-Z]{5}$/;
const CHECK_VIOLATION     = "23514";

/** 저장소 CHECK 제약 이름과 도구 파라미터 이름의 대응 */
const CHECK_CONSTRAINT_PARAMS = Object.freeze({
  fragments_type_check                  : "type",
  fragments_resolution_status_check     : "resolutionStatus",
  fragments_assertion_status_check      : "assertionStatus",
  fragments_affect_check                : "affect",
  fragment_links_relation_type_check    : "relationType",
  tool_feedback_trigger_type_check      : "trigger_type",
  tool_feedback_irrelevance_reason_check: "irrelevance_reason",
  tool_feedback_insufficiency_reason_check: "insufficiency_reason"
});

/** 허용 값 목록을 가져올 도구 정의 */
const TOOL_DEFINITIONS = Object.freeze({
  remember      : rememberDefinition,
  batch_remember: batchRememberDefinition,
  amend         : amendDefinition,
  link          : linkDefinition,
  tool_feedback : toolFeedbackDefinition
});

/**
 * 도구 정의에서 파라미터 선언을 찾는다. 최상위 properties 와 batch_remember 의
 * fragments 항목 properties 를 본다.
 *
 * @param {string} [toolName]
 * @param {string} param
 * @returns {object|null}
 */
function declaredParam(toolName, param) {
  const properties = TOOL_DEFINITIONS[toolName]?.inputSchema?.properties;
  return properties?.[param] ?? properties?.fragments?.items?.properties?.[param] ?? null;
}

/**
 * @param {unknown} err
 * @param {string}  [toolName]
 * @returns {string|null} 도구가 선언한 인자 오류 파라미터 이름, 해당하지 않으면 null
 */
function violatedParam(err, toolName) {
  if (!(err instanceof pg.DatabaseError) || err.code !== CHECK_VIOLATION) return null;
  const param = CHECK_CONSTRAINT_PARAMS[err.constraint];
  return param && declaredParam(toolName, param) ? param : null;
}

/**
 * @param {unknown} err
 * @param {string}  [toolName] 인자 오류 안내에 허용 값을 싣을 도구 이름
 * @returns {string}
 */
export function toolErrorMessage(err, toolName) {
  const param = violatedParam(err, toolName);
  if (param) {
    const allowed = declaredParam(toolName, param).enum;
    const detail  = Array.isArray(allowed)
      ? `must be one of ${allowed.join("|")}`
      : "has a value outside the accepted set";
    return `Invalid arguments for ${toolName}: ${param}: ${detail}`;
  }
  if (!(err instanceof Error) || typeof err.message !== "string" || err.message === "") {
    return INTERNAL_TOOL_ERROR;
  }
  if (err instanceof pg.DatabaseError)                          return INTERNAL_TOOL_ERROR;
  if (RUNTIME_ERROR_TYPES.some((T) => err instanceof T))        return INTERNAL_TOOL_ERROR;
  if (typeof err.code === "string" && SQLSTATE.test(err.code))  return INTERNAL_TOOL_ERROR;
  if (err.severity !== undefined || err.routine !== undefined)  return INTERNAL_TOOL_ERROR;
  if (err.syscall !== undefined || err.errno !== undefined)     return INTERNAL_TOOL_ERROR;
  return err.message;
}

/**
 * 받아들이지 않은 인자의 위반 목록. 인자 문제가 아닌 오류면 null이다.
 *
 * @param {unknown} err
 * @param {string}  [toolName]
 * @returns {Array<import("../input-error.js").InputProblem>|null}
 */
function inputProblems(err, toolName) {
  const param = violatedParam(err, toolName);
  if (param) {
    const allowed = declaredParam(toolName, param).enum;
    return [Array.isArray(allowed) ? { param, rule: "enum", allowed } : { param, rule: "invalid_value" }];
  }
  if (Array.isArray(err?.problems)) return err.problems;
  return err?.code === INVALID_PARAMS_CODE || err?.code === "INVALID_PARAMS" ? [{ param: null, rule: "invalid_value" }] : null;
}

/**
 * 도구 응답 객체로 만든다. 인자 오류에는 code INVALID_ARGUMENT와 위반 목록을 싣는다. 고치는 법은 응답을 내보내기 직전에
 * 붙인다(rejection-guide.js).
 *
 * @param {unknown} err
 * @param {string}  [toolName]
 * @returns {{success: false, error: string, code?: string, problems?: object[]}}
 */
export function toolErrorResponse(err, toolName) {
  const response = { success: false, error: toolErrorMessage(err, toolName) };
  const problems = inputProblems(err, toolName);
  return problems ? { ...response, code: "INVALID_ARGUMENT", problems } : response;
}

/**
 * 처리기가 스스로 거부한 입력의 응답.
 *
 * @param {string} error
 * @param {string} param
 * @param {string} rule
 * @param {object} [detail]
 * @returns {{success: false, code: string, error: string, problems: object[]}}
 */
export const rejectedInput = (error, param, rule, detail = {}) =>
  ({ success: false, code: "INVALID_ARGUMENT", error, problems: [{ param, rule, ...detail }] });
