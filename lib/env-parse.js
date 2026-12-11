/**
 * 환경 변수 원시값 판독
 *
 * lib/config.js의 envBool, envEnum과 스위치 대장(config/switches.js)이 같은 판독 규칙을 쓰도록
 * 원시 문자열을 분류하는 부분만 따로 둔다. 다른 모듈을 가져오지 않는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-10-03
 */

/**
 * 불리언 원시값 분류. 공백만 있는 값은 미설정과 같고, "true"와 "false"만 유효한 값이다.
 *
 * @param {string|undefined} raw
 * @returns {{ status: "unset" } | { status: "valid", value: boolean } | { status: "invalid" }}
 */
export function classifyBool(raw) {
  if (raw === undefined || raw.trim() === "") return { status: "unset" };
  if (raw === "true")  return { status: "valid", value: true };
  if (raw === "false") return { status: "valid", value: false };
  return { status: "invalid" };
}

/**
 * 열거 원시값 분류. 공백만 있는 값은 미설정과 같고, allowed와 정확히 같은 값만 유효하다.
 * emptyOnly이면 빈 문자열만 미설정이고 공백만 있는 값은 잘못된 값이다.
 *
 * @param {string|undefined} raw
 * @param {readonly string[]} allowed
 * @param {{ emptyOnly?: boolean }} [options]
 * @returns {{ status: "unset" } | { status: "valid", value: string } | { status: "invalid" }}
 */
export function classifyEnum(raw, allowed, { emptyOnly = false } = {}) {
  if (raw === undefined || (emptyOnly ? raw === "" : raw.trim() === "")) return { status: "unset" };
  if (allowed.includes(raw)) return { status: "valid", value: raw };
  return { status: "invalid" };
}

/**
 * 보안 프로파일(MEMENTO_SECURITY_PROFILE=strict)이 개별 지정이 없는 스위치에 주는 값. standard(기본)는 각 스위치의
 * 문서 기본값을 그대로 쓴다. 개별 지정(문서 값)은 프로파일보다 먼저다. lib/config.js의 판독 함수와 스위치 대장이
 * 이 표를 함께 쓴다.
 */
export const SECURITY_PROFILE_STRICT = Object.freeze({
  MEMENTO_WORKSPACE_READ_AUTHZ           : "enforce",
  MEMENTO_ANCHOR_PERMISSION              : "enforce",
  MEMENTO_DIRECTIVE_ORIGIN_GATE          : "enforce",
  MEMENTO_TOOL_ARGS_VALIDATION           : "enforce",
  MEMENTO_RESERVED_AGENT_IDS             : "enforce",
  MEMENTO_SESSION_ID_POLICY              : "enforce",
  MEMENTO_MISSING_WORKSPACE              : "reject",
  MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE: false
});

/**
 * 보안 프로파일. strict만 strict이고 그 밖의 값(미설정 포함)은 standard다.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {"standard"|"strict"}
 */
export function readSecurityProfile(env) {
  return env.MEMENTO_SECURITY_PROFILE === "strict" ? "strict" : "standard";
}

/**
 * 개별 지정이 없을 때 보안 스위치가 쓰는 값. strict 프로파일이면 SECURITY_PROFILE_STRICT의 값, 아니면 standardValue다.
 *
 * @param {Record<string, string|undefined>} env
 * @param {string} name
 * @param {string|boolean} standardValue
 * @returns {string|boolean}
 */
export function securityDefault(env, name, standardValue) {
  return readSecurityProfile(env) === "strict" && name in SECURITY_PROFILE_STRICT ? SECURITY_PROFILE_STRICT[name] : standardValue;
}

/**
 * agent 식별 결합 이전 키의 agentId 주장 허용. true와 false만 그대로 쓰고, 미설정과 그 밖의 값은 프로파일 기본값이다.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {boolean}
 */
export function readAllowLegacyUnboundAgentScope(env) {
  const raw = env.MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE;
  if (raw === "true")  return true;
  if (raw === "false") return false;
  return securityDefault(env, "MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE", true);
}

/**
 * 호출 시점에 환경을 읽는 열거 스위치의 판독. 사용처가 이 함수로 값을 얻고, 스위치 대장의 시험이
 * 같은 함수로 대장의 적용 값을 대조한다. env는 변수 이름을 키로 하는 문자열 사전이다.
 */

/**
 * tools/call 인자 점검 방식. 빈 문자열과 미설정은 warn(strict 프로파일은 enforce), off와 warn 외의 값(공백만 있는 값 포함)은 enforce.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {"off"|"warn"|"enforce"}
 */
export function readToolArgsValidation(env) {
  const mode = env.MEMENTO_TOOL_ARGS_VALIDATION || securityDefault(env, "MEMENTO_TOOL_ARGS_VALIDATION", "warn");
  return mode === "off" || mode === "warn" ? mode : "enforce";
}

/**
 * OAuth 오류 리다이렉트 확인 방식. warn만 warn이고 그 밖의 값(미설정 포함)은 enforce.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {"warn"|"enforce"}
 */
export function readOauthRedirectCheck(env) {
  return env.MEMENTO_OAUTH_REDIRECT_CHECK === "warn" ? "warn" : "enforce";
}

/**
 * 허용 Origin 목록이 없을 때의 교차 출처 응답 방식. reflect와 observe만 인정하고 그 밖의 값(미설정 포함)은 allowlist.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {"reflect"|"observe"|"allowlist"}
 */
export function readCorsMode(env) {
  const mode = env.MEMENTO_CORS_MODE;
  return mode === "reflect" || mode === "observe" ? mode : "allowlist";
}

/**
 * X-Frame-Options 부착 여부. off만 off이고 그 밖의 값(미설정 포함)은 deny.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {"deny"|"off"}
 */
export function readFrameOptions(env) {
  return env.MEMENTO_FRAME_OPTIONS === "off" ? "off" : "deny";
}

/**
 * SSE 쿼리스트링 키 처리 방식. allow만 allow이고 그 밖의 값(미설정 포함)은 deny.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {"allow"|"deny"}
 */
export function readSseQueryKey(env) {
  return env.MEMENTO_SSE_QUERY_KEY === "allow" ? "allow" : "deny";
}

/**
 * 벡터 검색 인덱스 강제 힌트 사용 여부. off만 off이고 그 밖의 값은 on.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {"on"|"off"}
 */
export function readVectorForceIndex(env) {
  return env.MEMENTO_VECTOR_FORCE_INDEX === "off" ? "off" : "on";
}

/**
 * 관리 콘솔 메트릭 샘플링 여부. off만 off이고 그 밖의 값은 on.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {"on"|"off"}
 */
export function readAdminMetricsSampling(env) {
  return env.MEMENTO_ADMIN_METRICS_SAMPLING === "off" ? "off" : "on";
}

/**
 * prom-client 기본 메트릭 수집 여부. off만 off이고 그 밖의 값은 on.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {"on"|"off"}
 */
export function readMetricsDefault(env) {
  return env.MEMENTO_METRICS_DEFAULT === "off" ? "off" : "on";
}

/**
 * 호출 시점에 `=== "true"`로 읽는 불리언 스위치의 판독. 리터럴 "true"만 켜짐이고 그 밖의 값과 미설정은 꺼짐.
 *
 * @param {Record<string, string|undefined>} env
 * @param {string} name
 * @returns {boolean}
 */
export function isLiteralTrue(env, name) {
  return env[name] === "true";
}

/**
 * 호출 시점에 `!== "false"`로 읽는 불리언 스위치의 판독. 리터럴 "false"만 꺼짐이고 그 밖의 값과 미설정은 켜짐.
 *
 * @param {Record<string, string|undefined>} env
 * @param {string} name
 * @returns {boolean}
 */
export function isNotLiteralFalse(env, name) {
  return env[name] !== "false";
}

/**
 * 정수 설정 판독(config/memory.js). parseInt로 앞쪽 숫자만 읽고("12abc"는 12, "1.5"는 1), 읽지 못하면 def,
 * 읽으면 min~max 안으로 잘라 쓴다. lib/config.js의 envInt와 달리 범위 밖 값을 기본값으로 돌리지 않는다.
 *
 * @param {Record<string, string|undefined>} env
 * @param {string} name
 * @param {number} def
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function readClampedInt(env, name, def, min, max) {
  const raw = Number.parseInt(env[name] ?? "", 10);
  if (Number.isNaN(raw)) return def;
  return Math.min(max, Math.max(min, raw));
}

/**
 * 불리언 설정 판독(config/memory.js). 앞뒤 공백을 떼고 "true", "false"만 값으로 본다. 비었으면 def,
 * 그 밖의 값은 문자열 그대로 돌려줘 기동 검증기가 잘못된 값으로 보고하게 한다.
 *
 * @param {Record<string, string|undefined>} env
 * @param {string} name
 * @param {boolean} def
 * @returns {boolean|string}
 */
export function readBoolOrRaw(env, name, def) {
  const raw = env[name]?.trim();
  if (!raw) return def;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return raw;
}

/**
 * 정수 설정 판독(config/memory.js). 잘못된 값을 고치지 않고 넘긴다. 비었으면 def, 정수 꼴이 아니면 NaN이다.
 * 범위가 다른 설정과의 관계로 정해지는 값(예: reserve <= total)을 기동 검증기가 판정하게 할 때 쓴다.
 *
 * @param {Record<string, string|undefined>} env
 * @param {string} name
 * @param {number} def
 * @returns {number}
 */
export function readStrictInt(env, name, def) {
  const raw = env[name];
  if (raw == null || raw.trim() === "") return def;
  if (!/^[+-]?\d+$/.test(raw.trim())) return Number.NaN;
  return Number(raw.trim());
}

