/**
 * SearchAccessEffects - 검색 결과의 접근 기록과 Hot Cache 저장
 *
 * 작성자: 최진호
 * 작성일: 2026-10-31
 *
 * 검색 이벤트 영속화와 임계값 학습(SearchSideEffects)과 따로 둔다. 주입 조회(sideEffects: "access")는
 * 이 모듈만 쓰고, 내부 조회(sideEffects: "none")는 둘 다 쓰지 않는다.
 */

import { logWarn } from "../../logger.js";
import { trackBackgroundWork } from "../../background-work.js";
import { searchAccessEffectDuration } from "../../metrics.js";

/**
 * 배경 작업 하나의 시간을 단계 이름으로 잰다. 실패해도 시간은 남기고 오류는 그대로 넘긴다.
 *
 * @param {"access"|"linked"} stage
 * @param {Promise<unknown>} work
 * @returns {Promise<unknown>}
 */
function timed(stage, work) {
  const end = searchAccessEffectDuration.startTimer({ stage });
  return Promise.resolve(work).then(
    value => { end({ outcome: "ok" }); return value; },
    err   => { end({ outcome: "error" }); throw err; }
  );
}

/**
 * 검색 결과의 접근 기록과 Hot Cache 저장을 띄운다(기다리지 않음). 접근 횟수·EMA, 연결 파편 접근 시각,
 * Hot Cache가 대상이다. L1 대체 경로에서 온 결과는 EMA를 올리지 않는다.
 *
 * @param {{store: Object, cache: (rows: Object[], keyId: *) => Promise<void>}} deps
 * @param {Object}   sq          - 정규화된 쿼리(agentId, keyId, workspace, allWorkspaces)
 * @param {Object[]} clean       - 응답에 실을 결과
 * @param {Object[]} cacheable   - 캐시에 넣을 결과(content_hash 포함)
 * @param {boolean}  l1IsFallback
 * @param {"all"|"access"|"none"} [mode] - none이면 아무것도 하지 않는다
 */
export function applyAccessEffects({ store, cache }, sq, clean, cacheable, l1IsFallback, mode = "all", collector = null) {
  if (clean.length === 0 || mode === "none") return;
  const accessIds = clean.map(f => f.id);
  if (collector) {
    collector.entries.push({ store, sq, ids: accessIds, noEma: l1IsFallback });
  } else {
    writeAccess(store, sq, l1IsFallback ? [] : accessIds, l1IsFallback ? accessIds : [], accessIds);
  }
  cache(cacheable, sq.keyId);
}

/**
 * 접근 기록 두 단계를 띄운다. EMA를 올리는 파편과 올리지 않는 파편을 따로 센다.
 *
 * @param {Object}   store
 * @param {Object}   sq
 * @param {string[]} emaIds    - 접근 횟수와 EMA를 올릴 파편
 * @param {string[]} noEmaIds  - 접근 횟수만 올릴 파편(L1 대체 경로 결과)
 * @param {string[]} linkedIds - 연결 파편 접근 시각을 갱신할 기준 파편
 */
function writeAccess(store, sq, emaIds, noEmaIds, linkedIds) {
  for (const [ids, noEma] of [[emaIds, false], [noEmaIds, true]]) {
    if (ids.length > 0) trackBackgroundWork(timed("access", store.incrementAccess(ids, sq.agentId, { noEma })));
  }
  trackBackgroundWork(timed("linked", store.touchLinked(linkedIds, sq.agentId, sq.keyId, {
    workspace    : sq.workspace,
    allWorkspaces: sq.allWorkspaces
  })).catch(err => logWarn(`[SearchAccessEffects] touchLinked failed: ${err.message}`)));
}

/**
 * 여러 검색의 접근 기록을 모아 한 번에 쓰기 위한 그릇. 같은 범위(agent, 키, workspace)의 검색에만 쓴다.
 * context처럼 한 요청 안에서 검색을 여러 번 하는 호출자가 만들어 검색 질의의 _accessCollector로 넘기고,
 * 검색이 모두 끝나면 flushAccessEffects를 부른다.
 *
 * @returns {{entries: Object[]}}
 */
export function createAccessCollector() {
  return { entries: [] };
}

/**
 * 모은 접근 기록을 합쳐 쓴다. 파편마다 접근 횟수는 한 번만 올린다. 한 검색이라도 EMA를 올리는 경로로
 * 그 파편을 돌려줬으면 EMA를 올린다.
 *
 * @param {{entries: Object[]}} collector
 */
export function flushAccessEffects(collector) {
  const entries = collector?.entries ?? [];
  if (entries.length === 0) return;
  collector.entries = [];
  const { store, sq } = entries[0];
  const ema   = new Set();
  const all   = new Set();
  for (const e of entries) {
    for (const id of e.ids) {
      all.add(id);
      if (!e.noEma) ema.add(id);
    }
  }
  const noEma = [...all].filter(id => !ema.has(id));
  writeAccess(store, sq, [...ema], noEma, [...all]);
}

/** 검색 부수 효과 범위 */
export const SEARCH_SIDE_EFFECTS = Object.freeze(["all", "access", "none"]);

/**
 * 검색 질의의 부수 효과 범위. 지정하지 않았거나 모르는 값이면 all이다.
 *
 * @param {{sideEffects?: string}} query
 * @returns {"all"|"access"|"none"}
 */
export function searchSideEffects(query) {
  return SEARCH_SIDE_EFFECTS.includes(query?.sideEffects) ? query.sideEffects : "all";
}

/**
 * Hot Cache를 저장할 namespace의 키. 조회는 검색 범위(키 그룹 배열)의 각 namespace를 차례로 보므로, 저장은
 * 파편을 쓴 키의 namespace에 한다. 행에 key_id가 없으면 단일 키 범위일 때만 그 키를 쓰고, 정할 수 없으면
 * 저장하지 않는다(undefined).
 *
 * @param {{key_id?: string|null}} fragment
 * @param {string|string[]|null} keyId - 검색 범위
 * @returns {string|null|undefined}
 */
export function hotCacheOwner(fragment, keyId) {
  if (Object.hasOwn(fragment, "key_id")) return fragment.key_id ?? null;
  if (!Array.isArray(keyId)) return keyId ?? null;
  return keyId.length === 1 ? keyId[0] : undefined;
}
