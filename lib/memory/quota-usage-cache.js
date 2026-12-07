/**
 * 할당량 사용량 캐시(QuotaChecker.getUsage 결과)
 *
 * 작성자: 최진호
 * 작성일: 2026-11-04
 *
 * 키 정책을 바꾼 쪽(관리 API, CLI 알림을 받은 서버)이 DB 계층을 불러오지 않고 지울 수 있도록 캐시만 따로 둔다.
 * Map<keyId, { value: UsageResult, expiresAt: number }>, 최대 1000개, TTL 10초. 다른 모듈을 가져오지 않는다.
 */

const usageCache = new Map();
const CACHE_TTL_MS = 10_000;
const CACHE_MAX    = 1000;

/**
 * 캐시에서 유효한 값을 돌려준다. 만료된 항목은 지우고 null이다.
 *
 * @param {string} keyId
 * @returns {object|null}
 */
export function usageCacheGet(keyId) {
  const entry = usageCache.get(keyId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    usageCache.delete(keyId);
    return null;
  }
  return entry.value;
}

/**
 * 캐시에 넣는다. 상한을 넘으면 가장 오래된 항목을 뺀다(Map은 삽입 순서를 지킨다).
 *
 * @param {string} keyId
 * @param {object} value
 */
export function usageCacheSet(keyId, value) {
  if (usageCache.size >= CACHE_MAX) usageCache.delete(usageCache.keys().next().value);
  usageCache.set(keyId, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

/**
 * 키 하나의 캐시를 지운다. 정밀 검사를 통과했을 때와 키 정책이 바뀌었을 때 부른다.
 *
 * @param {string|null} keyId
 */
export function invalidateUsageCache(keyId) {
  if (keyId) usageCache.delete(keyId);
}

/**
 * 저장으로 늘어난 행 수를 캐시한 사용량에 더한다. 캐시가 없거나 상한이 없으면 아무것도 하지 않는다.
 * 지우지 않고 고치는 이유는, 지우면 다음 저장마다 사용량을 다시 세는 트랜잭션이 돌기 때문이다.
 * 고치지 않으면 10초 동안 저장한 수만큼 사용량이 적게 보여 상한 임박 경고가 늦게 나온다.
 *
 * @param {string|null} keyId
 * @param {number}      added
 */
export function usageCacheAdd(keyId, added) {
  const entry = keyId ? usageCache.get(keyId) : null;
  if (!entry || !(added > 0) || entry.value?.limit === null || entry.value?.limit === undefined) return;
  const v = entry.value;
  entry.value = { ...v, current: v.current + added, remaining: Math.max(0, (v.remaining ?? 0) - added) };
}

/** 시험용: 전체 캐시 초기화 */
export function clearUsageCache() {
  usageCache.clear();
}
