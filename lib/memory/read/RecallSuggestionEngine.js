/**
 * RecallSuggestionEngine - 되풀이한 검색과 예산에 잘린 결과를 알리는 recall 안내 후보
 *
 * 작성자: 최진호
 * 작성일: 2026-04-18
 * 수정일: 2026-12-30 (응답의 _meta.hints 후보로 돌려줌)
 *
 * 호출을 막지 않고 안내만 돌려준다. 실을 안내를 고르는 일은 lib/tools/guidance.js가 한다. 실패하면 안내 없이 응답한다.
 */

/** repeat_query가 호출을 세는 구간 */
const REPEAT_WINDOW_MS = 5 * 60 * 1000;
/** 구간 안에서 이 횟수에 이르면 반복으로 본다 */
const REPEAT_THRESHOLD = 3;
/** 기억해 둘 키와 keywords 조합의 상한. 넘으면 가장 오래 쓰지 않은 조합부터 지운다 */
const REPEAT_TRACK_MAX = 1000;
/** keywords와 함께 결과를 바꾸는 검색 조건. 모두 같아야 같은 질의로 센다 */
const REPEAT_QUERY_FIELDS = ["text", "topic", "type", "workspace", "caseId"];

/**
 * keywords 배열을 정렬된 쉼표 조인 문자열로 정규화한다.
 * 순서 무관 중복 감지에 사용.
 *
 * @param {string[]|undefined} keywords
 * @returns {string}
 */
function normalizeKeywords(keywords) {
  if (!Array.isArray(keywords) || keywords.length === 0) return "";
  return keywords.map(k => String(k).toLowerCase()).sort().join(",");
}

/**
 * 반복 판정에 쓰는 질의 식별 문자열.
 *
 * @param {Object} params
 * @param {string} normalizedKeywords
 * @returns {string}
 */
function repeatSignature(params, normalizedKeywords) {
  return JSON.stringify([normalizedKeywords, ...REPEAT_QUERY_FIELDS.map(f => params[f] ?? null)]);
}

export class RecallSuggestionEngine {
  /**
   * @param {Object}         [deps]
   * @param {() => number}   [deps.now] - 현재 시각(ms). 시험에서 주입한다
   */
  constructor(deps = {}) {
    this._now           = deps.now ?? Date.now;
    /** @type {Map<string, number[]>} 키와 keywords 조합별 최근 호출 시각 */
    this._recentQueries = new Map();
  }

  /**
   * 이번 호출을 기록하고 구간 안의 같은 질의 횟수를 돌려준다. search_events에 검색어가 없어 프로세스 메모리에서 센다.
   *
   * @param {string|number|null} keyId
   * @param {string}             signature
   * @returns {number}
   */
  _countRepeat(keyId, signature) {
    const entry = `${keyId ?? ""}\u0000${signature}`;
    const now   = this._now();
    const times = (this._recentQueries.get(entry) ?? []).filter(t => now - t < REPEAT_WINDOW_MS);
    times.push(now);
    this._recentQueries.delete(entry);
    this._recentQueries.set(entry, times);
    if (this._recentQueries.size > REPEAT_TRACK_MAX) {
      this._recentQueries.delete(this._recentQueries.keys().next().value);
    }
    return times.length;
  }

  /**
   * 반환된 fragments에서 가장 빈번한 case_id를 추출한다.
   *
   * @param {Array<{ case_id?: string }>} fragments
   * @returns {string|null}
   */
  _extractTopCaseId(fragments) {
    if (!Array.isArray(fragments) || fragments.length === 0) return null;

    /** @type {Map<string, number>} */
    const freq = new Map();
    for (const f of fragments) {
      if (f.case_id) freq.set(f.case_id, (freq.get(f.case_id) ?? 0) + 1);
    }
    if (freq.size === 0) return null;

    let topId    = null;
    let topCount = 0;
    for (const [id, count] of freq) {
      if (count > topCount) { topId = id; topCount = count; }
    }
    return topId;
  }

  /**
   * 우선순위 순으로 하나를 고른다.
   *
   *   repeat_query        5분 안에 같은 검색 조건으로 3회 이상 찾았다(다음 쪽 요청은 세지 않는다)
   *   page_cut_by_budget  건수를 지정했는데 tokenBudget 기본값에 잘려 덜 돌아왔다
   *
   * @param {Object} params - recall 호출 파라미터
   * @param {Object} result - recall 응답 (fragments 배열 포함)
   * @returns {Promise<Object|null>} 안내 후보(guidance.js)
   */
  async suggest(params, result) {
    return this._repeatHint(params, result) ?? budgetHint(params, result);
  }

  _repeatHint(params, result) {
    const normalized = normalizeKeywords(params.keywords);
    if (!normalized || params.cursor) return null;
    const repeats = this._countRepeat(params._keyId ?? null, repeatSignature(params, normalized));
    if (repeats < REPEAT_THRESHOLD) return null;

    const caseId = this._extractTopCaseId(Array.isArray(result?.fragments) ? result.fragments : []);
    return {
      signal    : "repeat_query",
      suggestion: `같은 조건의 검색을 5분 동안 ${repeats}번 받았습니다. 그 사이 새로 저장한 기억이 없으면 결과는 같습니다.` +
                  (caseId ? " 이 작업이 어떻게 진행됐는지 보려면 caseId로 이력을 여세요." : ""),
      ...(caseId ? { example: { tool: "reconstruct_history", arguments: { caseId } } } : {}),
      basis     : { repeats, threshold: REPEAT_THRESHOLD }
    };
  }
}

/** 건수를 직접 지정했는데 기본 예산 때문에 덜 돌아온 경우 */
function budgetHint(params, result) {
  const cut = result?._budgetCut;
  if (!cut || params.pageSize === undefined || params.tokenBudget || !result.nextCursor) return null;
  return {
    signal    : "page_cut_by_budget",
    suggestion: `${cut.requested}건을 요청했지만 본문 예산 ${cut.budget}토큰에 맞춰 ${cut.returned}건을 돌려줬습니다. ` +
                "나머지가 필요하면 cursor로 이어 읽으세요. 한 번에 받으려면 tokenBudget을 늘리세요.",
    resend    : { cursor: result.nextCursor },
    basis     : cut
  };
}
