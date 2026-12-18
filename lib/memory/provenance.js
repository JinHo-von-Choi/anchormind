/**
 * provenance - 파편 출처와 신뢰 등급 판정
 *
 * 작성자: 최진호
 * 작성일: 2026-10-03
 *
 * 파편의 출처 열을 정한다.
 *   origin           클라이언트가 주장한 출처(ORIGINS). 서버 진입점(가져오기, 분할, 자동 회고)은 정해진 값
 *   observed_client  서버가 관측한 클라이언트 이름(initialize의 clientInfo.name)과 쓰기 진입점 이름
 *   observed_device  클라이언트가 알린 장비 이름(X-Memento-Device 헤더). 알리지 않은 파편에는 쓰지 않는다
 *   trust_tier       0 격리, 1 낮음, 2 보통, 3 높음. 주장 출처의 등급과 키 상한 중 작은 값
 *
 * 키 상한은 키 권한 목록의 trusted_origin 표지(lib/rbac.js)가 있거나 마스터 키이면 3, 그 밖은 2다.
 * 저장값이 NULL인 기존 행은 2로 해석하며 일괄 백필하지 않는다. 등급 1 이하는 ANCHOR와 CORE 주입에서
 * 빠진다. assertion_status(verified 포함)는 등급 판정에 쓰지 않는다. 갱신(amend)은 등급을 바꾸지 않지만, 그룹에서
 * amend 권한을 받은 다른 키가 본문을 고친 위임 amend는 등급을 한 단계 낮춘다(최저 1,
 * FragmentWriter.lowerTrustAfterDelegatedAmend).
 * recall 순위에서 다른 키가 쓴 공유 파편은 점수에 sharedRankFactor를 곱한다. 출처가 다른 키라는 사실을 내용보다
 * 먼저 본다(출처 기반 신뢰).
 *
 * DB, 설정, 환경 변수에 닿지 않는 순수 함수만 둔다.
 */

import { trustedOriginGranted }               from "../rbac.js";
import { keyReviewMode, reviewModeOrNull }    from "./reviewState.js";

/** fragments.origin이 가질 수 있는 값 */
export const ORIGINS = Object.freeze([
  "user_stated", "agent_inferred", "tool_output", "external_content", "consolidation", "import"
]);

/** 신뢰 등급 */
export const TRUST_TIER = Object.freeze({ QUARANTINED: 0, LOW: 1, NORMAL: 2, HIGH: 3 });

/** 주장이 없거나 저장값이 NULL일 때의 등급 */
export const DEFAULT_TRUST_TIER = TRUST_TIER.NORMAL;

/** ANCHOR와 CORE 주입에 들어가는 최소 등급 */
export const MIN_INJECTABLE_TIER = TRUST_TIER.NORMAL;

/** 출처별 주장 등급. 키 상한이 이 값을 더 낮출 수 있다. */
export const ORIGIN_TIERS = Object.freeze({
  user_stated     : TRUST_TIER.HIGH,
  agent_inferred  : TRUST_TIER.NORMAL,
  tool_output     : TRUST_TIER.NORMAL,
  external_content: TRUST_TIER.LOW,
  consolidation   : TRUST_TIER.NORMAL,
  import          : TRUST_TIER.NORMAL
});

/** 클라이언트의 origin 주장을 받는 쓰기 진입점 */
export const CLAIM_ENTRIES = Object.freeze(["remember", "batch_remember"]);

/** 서버가 출처를 정하는 쓰기 진입점. 클라이언트 주장을 쓰지 않는다. */
export const ENTRY_ORIGINS = Object.freeze({
  admin_import     : "import",
  cli_import       : "import",
  consolidate_split: "consolidation",
  consolidate_lessons: "consolidation",
  auto_reflect     : "consolidation"
});

/** 행동 규칙 유형. context가 지시처럼 주입하는 유형이다. */
export const DIRECTIVE_TYPES = Object.freeze(["preference", "procedure"]);

/**
 * 행동 규칙을 정할 권한이 낮은 출처. 사용자가 말한 내용이 아니라 도구 결과, 에이전트 추론, 서버 정리, 가져온 파일에서
 * 온 파편이다. 이 출처의 행동 규칙 파편은 MEMENTO_DIRECTIVE_ORIGIN_GATE가 주입을 제한한다.
 */
export const LOW_AUTHORITY_ORIGINS = Object.freeze(["tool_output", "agent_inferred", "consolidation", "import"]);

/**
 * 출처 권한이 낮은 행동 규칙 파편인지 본다. 검토 승인됐거나 quality_verified인 파편은 아니다.
 *
 * @param {{type?: unknown, origin?: unknown, quality_verified?: unknown, review_state?: unknown}|null|undefined} fragment
 * @returns {boolean}
 */
export function isLowAuthorityDirective(fragment) {
  if (!DIRECTIVE_TYPES.includes(fragment?.type) || !LOW_AUTHORITY_ORIGINS.includes(fragment?.origin)) return false;
  return fragment.quality_verified !== true && fragment.review_state !== "approved";
}

/** 파일 행의 출처를 이어받는 가져오기 진입점 */
export const IMPORT_ENTRIES = Object.freeze(["admin_import", "cli_import"]);

/** MCP 클라이언트 없이 서버나 운영 도구가 쓰는 진입점. 관측 클라이언트 이름이 없으면 internal로 적는다. */
const INTERNAL_ENTRIES = new Set([...Object.keys(ENTRY_ORIGINS), "cli_remember"]);

/** 관측 클라이언트 이름의 최대 길이 */
export const CLIENT_NAME_MAX = 64;

/** 출처 열 이름. INSERT 열 순서와 같다. */
export const PROVENANCE_COLUMNS = Object.freeze(["origin", "observed_client", "trust_tier"]);

const ORIGIN_SET          = new Set(ORIGINS);
const CLIENT_NAME_INVALID = /[^A-Za-z0-9 ._:+-]+/g;
const SQL_COLUMN          = /^(?:[a-z_][a-z0-9_]*\.)?[a-z_][a-z0-9_]*$/;

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isOrigin(value) {
  return typeof value === "string" && ORIGIN_SET.has(value);
}

/**
 * 알려진 출처 값만 돌려준다.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
export function originLabel(value) {
  return isOrigin(value) ? value : null;
}

/**
 * 진입점과 클라이언트 주장으로 저장할 출처를 정한다. 서버 진입점은 정해진 값, 주장을 받는 진입점은
 * 주장 값, 그 밖은 null이다. 주장 값의 허용 여부는 호출자가 먼저 확인한다.
 *
 * @param {string} entry
 * @param {unknown} claim
 * @returns {string|null}
 */
export function claimedOrigin(entry, claim) {
  if (Object.hasOwn(ENTRY_ORIGINS, entry)) return ENTRY_ORIGINS[entry];
  if (!CLAIM_ENTRIES.includes(entry)) return null;
  return isOrigin(claim) ? claim : null;
}

/**
 * 출처의 주장 등급. 출처가 없으면 기본 등급이다.
 *
 * @param {string|null} origin
 * @returns {number}
 */
export function originTier(origin) {
  return isOrigin(origin) ? ORIGIN_TIERS[origin] : DEFAULT_TRUST_TIER;
}

/**
 * 0~3 정수가 아니면 null이다.
 *
 * @param {unknown} value
 * @returns {number|null}
 */
function tierOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isInteger(n) && n >= TRUST_TIER.QUARANTINED && n <= TRUST_TIER.HIGH ? n : null;
}

/**
 * 키의 등급 상한. trusted_origin 표지가 있거나 마스터 키이면 3, 그 밖은 2다.
 *
 * @param {{isMaster?: boolean, permissions?: string[]|null}} key
 * @returns {number}
 */
export function keyTrustCap({ isMaster = false, permissions = null } = {}) {
  return trustedOriginGranted(permissions, isMaster === true) ? TRUST_TIER.HIGH : TRUST_TIER.NORMAL;
}

/**
 * 저장할 신뢰 등급. 주장 출처의 등급과 키 상한 중 작은 값이며, 상한이 정수 0~3이 아니면 기본 상한(2)을 쓴다.
 *
 * @param {string|null} origin
 * @param {unknown} cap
 * @returns {number}
 */
export function resolveTrustTier(origin, cap) {
  const limit = typeof cap === "number" ? tierOrNull(cap) : null;
  return Math.min(originTier(origin), limit ?? DEFAULT_TRUST_TIER);
}

/**
 * 저장된 등급을 해석한다. NULL과 범위 밖의 값은 기본 등급(2)이다.
 *
 * @param {unknown} stored
 * @returns {number}
 */
export function effectiveTrustTier(stored) {
  return tierOrNull(stored) ?? DEFAULT_TRUST_TIER;
}

/**
 * recall 순위 점수에 곱할 출처 배율. 요청 키와 다른 키가 쓴 파편(그룹 공유)이면 factor, 그 밖(자기 파편, 마스터
 * 요청, 키 없는 파편)은 1이다.
 *
 * @param {string|null|undefined} fragmentKeyId
 * @param {string|null|undefined} requesterKeyId
 * @param {number} factor
 * @returns {number}
 */
export function sharedRankFactor(fragmentKeyId, requesterKeyId, factor) {
  if (requesterKeyId == null || fragmentKeyId == null || fragmentKeyId === requesterKeyId) return 1;
  return factor;
}

/**
 * ANCHOR와 CORE 주입 대상인지 본다. 등급 1 이하는 제외한다.
 *
 * @param {{trust_tier?: unknown}|null|undefined} fragment
 * @returns {boolean}
 */
export function isInjectable(fragment) {
  return effectiveTrustTier(fragment?.trust_tier) >= MIN_INJECTABLE_TIER;
}

/**
 * isInjectable과 같은 판정을 하는 SQL 술어. NULL은 2로 보아 포함한다.
 *
 * @param {string} column - 열 이름(별칭 하나 허용)
 * @returns {string}
 */
export function injectableTierSql(column) {
  if (!SQL_COLUMN.test(column)) throw new TypeError(`invalid column name: ${column}`);
  return `(${column} IS NULL OR ${column} >= ${MIN_INJECTABLE_TIER})`;
}

/**
 * 클라이언트 이름을 허용 문자(ASCII 영숫자, 공백, . _ : + -)로 줄이고 길이를 제한한다.
 * 허용하지 않는 문자(@, 제어문자, 비ASCII 포함)가 이어진 구간은 밑줄 하나로 바꾼다.
 *
 * @param {unknown} name
 * @returns {string|null} 비어 있으면 null
 */
export function sanitizeClientName(name) {
  if (typeof name !== "string") return null;
  const cleaned = name.trim().replace(CLIENT_NAME_INVALID, "_").slice(0, CLIENT_NAME_MAX).trim();
  return cleaned === "" ? null : cleaned;
}

/**
 * initialize 요청의 clientInfo.name. 그 밖의 요청이면 null이다.
 *
 * @param {object|null} msg - JSON-RPC 메시지
 * @returns {string|null}
 */
export function clientNameFromInitialize(msg) {
  if (msg?.method !== "initialize") return null;
  return sanitizeClientName(msg.params?.clientInfo?.name);
}

/**
 * 관측 클라이언트 표기. "클라이언트 이름/진입점 이름"이며 이름이 없으면 서버 진입점은 internal,
 * 그 밖은 unknown이다.
 *
 * @param {string} entry
 * @param {unknown} clientName
 * @returns {string}
 */
export function observedClient(entry, clientName) {
  const name = sanitizeClientName(clientName) ?? (INTERNAL_ENTRIES.has(entry) ? "internal" : "unknown");
  return `${name}/${entry}`;
}

/**
 * 서버가 주입한 호출 문맥에서 출처 판정 문맥을 만든다. 서버 내부 경로가 넘긴 _provenance가 있으면
 * 그 값을, 없으면 세션의 _clientName, _isMaster, _permissions를 쓴다. 키 권한 목록의 검토 방식 표지
 * (lib/memory/reviewState.js)가 있으면 reviewMode로 싣는다. 표지가 없으면 reviewMode가 없다(기본 방식).
 *
 * @param {object|null} params
 * @returns {{clientName: string|null, trustCap: number, reviewMode?: string}}
 */
export function provenanceContext(params) {
  const passed = params?._provenance;
  if (passed && typeof passed === "object") {
    return {
      clientName: sanitizeClientName(passed.clientName),
      ...withDeviceName(passed.deviceName),
      trustCap  : tierOrNull(typeof passed.trustCap === "number" ? passed.trustCap : null) ?? DEFAULT_TRUST_TIER,
      ...withReviewMode(reviewModeOrNull(passed.reviewMode))
    };
  }
  return {
    clientName: sanitizeClientName(params?._clientName),
    ...withDeviceName(params?._deviceName),
    trustCap  : keyTrustCap({ isMaster: params?._isMaster === true, permissions: params?._permissions ?? null }),
    ...withReviewMode(keyReviewMode(params?._permissions ?? null, params?._isMaster === true))
  };
}

/**
 * 장비 이름이 있을 때만 deviceName 필드를 싣는다.
 *
 * @param {unknown} name
 * @returns {{deviceName?: string}}
 */
function withDeviceName(name) {
  const device = sanitizeClientName(name);
  return device === null ? {} : { deviceName: device };
}

/**
 * 검토 방식 표지가 있을 때만 reviewMode 필드를 싣는다.
 *
 * @param {string|null} mode
 * @returns {{reviewMode?: string}}
 */
function withReviewMode(mode) {
  return mode === null ? {} : { reviewMode: mode };
}

/**
 * 원본 파편들에서 만든 파생 파편의 키 상한. 원본 등급 중 가장 낮은 값이며, 등급을 모르는 원본
 * (조회되지 않은 id, undefined)은 낮음(1)으로 본다. 저장값 NULL은 2다.
 *
 * @param {Array<unknown>} parentTiers - 원본의 저장된 trust_tier(NULL 허용), 조회 실패는 undefined
 * @returns {number}
 */
export function derivedTrustCap(parentTiers) {
  if (!Array.isArray(parentTiers) || parentTiers.length === 0) return TRUST_TIER.LOW;
  return Math.min(...parentTiers.map(t => (t === undefined ? TRUST_TIER.LOW : effectiveTrustTier(t))));
}

/**
 * 생성 파편에 실을 출처 값. 장비 이름은 알 때만 싣는다. assertion_status는 판정에 쓰지 않는다.
 *
 * @param {{entry: string, claim?: unknown, clientName?: unknown, trustCap?: unknown}} input
 * @returns {{origin: string|null, observed_client: string, trust_tier: number}}
 */
export function provenanceStamp({ entry, claim = null, clientName = null, deviceName = null, trustCap = DEFAULT_TRUST_TIER }) {
  const origin = claimedOrigin(entry, claim);
  return {
    origin,
    observed_client: observedClient(entry, clientName),
    trust_tier     : resolveTrustTier(origin, trustCap),
    ...(deviceName ? { observed_device: deviceName } : {})
  };
}

/**
 * 가져오기 행의 출처 세 값. 파일 행에 알려진 origin이 있으면 그 값을 이어받고, 없으면 진입점 출처(import)다.
 * 등급은 진입점 판정 등급(가져오기 등급과 키 상한 중 작은 값)보다 높아지지 않는다. 파일 행에 등급이 있으면
 * 그 값으로, 등급 없이 origin만 있으면 그 origin의 주장 등급으로 더 낮출 수 있다. 출처 열이 없는 옛 파일 행은
 * 진입점 판정 그대로다. 관측 클라이언트는 이 서버가 본 값이다.
 *
 * @param {{entry: string, fileOrigin?: unknown, fileTier?: unknown, clientName?: unknown, trustCap?: unknown}} input
 * @returns {{origin: string|null, observed_client: string, trust_tier: number}}
 */
export function importedProvenance({ entry, fileOrigin = null, fileTier = null, clientName = null, trustCap = DEFAULT_TRUST_TIER }) {
  const stamp  = provenanceStamp({ entry, clientName, trustCap });
  const origin = isOrigin(fileOrigin) ? fileOrigin : stamp.origin;
  const stated = tierOrNull(fileTier) ?? (isOrigin(fileOrigin) ? originTier(fileOrigin) : null);
  return { ...stamp, origin, trust_tier: stated === null ? stamp.trust_tier : Math.min(stamp.trust_tier, stated) };
}

/**
 * 파편이 출처 값을 가졌는지 본다. 관문이 MEMENTO_PROVENANCE=on에서 생성 파편에 싣는다.
 *
 * @param {object|null} fragment
 * @returns {boolean}
 */
export function hasProvenance(fragment) {
  return fragment != null && Object.hasOwn(fragment, "trust_tier");
}

/**
 * INSERT 문에 덧붙일 출처 열 조각. 출처 값이 없고 force가 아니면 빈 조각이라 문장이 바뀌지 않는다.
 *
 * @param {object} fragment
 * @param {number} startIndex - 첫 자리표시자 번호
 * @param {{force?: boolean, withDevice?: boolean}} [options] - 같은 문장의 다른 행이 출처 값이나 장비 이름을 가질 때 NULL로 채운다
 * @returns {{columns: string, placeholders: string, values: Array}}
 */
export function provenanceInsertParts(fragment, startIndex, { force = false, withDevice = fragment?.observed_device != null } = {}) {
  if (!force && !hasProvenance(fragment)) return { columns: "", placeholders: "", values: [] };
  return {
    columns     : `, ${PROVENANCE_COLUMNS.join(", ")}${withDevice ? ", observed_device" : ""}`,
    placeholders: `, $${startIndex}, $${startIndex + 1}, $${startIndex + 2}::smallint${withDevice ? `, $${startIndex + 3}` : ""}`,
    values      : [
      fragment?.origin ?? null,
      fragment?.observed_client ?? null,
      tierOrNull(fragment?.trust_tier),
      ...(withDevice ? [fragment?.observed_device ?? null] : [])
    ]
  };
}
