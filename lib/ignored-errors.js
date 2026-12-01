/**
 * 의도해서 무시하는 오류의 집계
 *
 * 작성자: 최진호
 * 작성일: 2026-12-01
 *
 * 정리 단계의 실패, 캐시 실패, 부가 기능 실패처럼 응답을 막지 않으려고 버리는 오류를 여기로 모은다.
 * 위치(site)별 건수는 /metrics의 memento_ignored_errors_total{site}로 나가고, 내용은 debug 로그로 남는다.
 * 어느 모듈에도 기대지 않아서 lib/config.js를 포함한 모든 모듈이 쓸 수 있다.
 */

const _counts = new Map();
let   _sink   = null;

/**
 * 무시한 오류 하나를 센다.
 * @param {string}  site - 위치 이름(모듈.동작)
 * @param {unknown} err
 */
export function noteIgnoredError(site, err) {
  _counts.set(site, (_counts.get(site) ?? 0) + 1);
  if (_sink) _sink(site, err);
}

/**
 * Promise.catch에 넘길 처리기를 만든다. 오류를 센 뒤 fallback을 돌려준다.
 * fallback이 함수면 호출 결과를 돌려준다(배열처럼 호출마다 새 값이 필요할 때).
 *
 * @template T
 * @param {string} site
 * @param {T | (() => T)} [fallback]
 * @returns {(err: unknown) => T}
 */
export function ignoreError(site, fallback) {
  return (err) => {
    noteIgnoredError(site, err);
    return typeof fallback === "function" ? fallback() : fallback;
  };
}

/** 위치별 누적 건수. 지표 수집기가 읽는다. */
export function ignoredErrorCounts() {
  return _counts;
}

/** 무시한 오류를 받아 기록할 함수를 정한다. 로거가 적재될 때 debug 로그로 연결한다. */
export function setIgnoredErrorSink(fn) {
  _sink = fn;
}
