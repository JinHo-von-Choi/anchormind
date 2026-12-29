/**
 * 저장한 설정을 프로세스 환경에 얹기
 *
 * 우선순위는 화면에서 저장한 값, 환경 변수와 .env, 기본값 순서다. 설정 모듈은 process.env를 읽으므로
 * 저장한 값을 process.env에 넣는 것으로 적용이 끝난다. 저장한 값을 지우면 원래 환경 변수 값으로 돌아간다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

/** 저장한 값을 얹기 전의 환경. 환경 변수와 .env에서 온 값만 담는다. */
let base = null;

/** 이 프로세스가 기동할 때 적용한 값. 재시작해야 바뀌는 항목이 지금 무엇으로 돌고 있는지 알려 준다. */
let running = null;

/** 저장한 값으로 지금 process.env를 덮어쓴 이름 */
const overlaid = new Set();

/** @returns {Record<string, string|undefined>} 환경 변수와 .env에서 온 값 */
export function baseEnv() {
  base ??= Object.freeze({ ...process.env });
  return base;
}

/** @returns {Record<string, string|undefined>} 기동할 때 적용한 환경 */
export function runningEnv() {
  return running ?? baseEnv();
}

/** @returns {Record<string, string|undefined>} 지금 적용된 환경 */
export function currentEnv() {
  return { ...process.env };
}

function setOne(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/**
 * 저장한 값을 process.env에 맞춘다. 목록에서 빠진 이름은 원래 환경 변수 값으로 돌린다.
 *
 * @param {Map<string, string>} values 이름과 평문 값
 * @param {(name: string) => boolean} [applies] 지금 바꿔도 되는 이름인지. 재시작 항목은 실행 중에 바꾸지 않는다
 * @returns {string[]} 값이 달라진 이름
 */
export function applyValues(values, applies = () => true) {
  const original = baseEnv();
  const changed  = [];
  for (const name of new Set([...overlaid, ...values.keys()])) {
    if (!applies(name)) continue;
    const next = values.has(name) ? values.get(name) : original[name];
    if (values.has(name)) overlaid.add(name);
    else overlaid.delete(name);
    if (process.env[name] === next) continue;
    setOne(name, next);
    changed.push(name);
  }
  return changed;
}

/** 기동 적용이 끝난 시점의 환경을 기억한다. */
export function markRunning() {
  running = Object.freeze({ ...process.env });
}

/** 시험에서 상태를 비운다. */
export function resetOverlay() {
  for (const name of overlaid) setOne(name, baseEnv()[name]);
  overlaid.clear();
  base    = null;
  running = null;
}
