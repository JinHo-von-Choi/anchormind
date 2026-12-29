/**
 * SearchScope - 검색 결과 정합 필터 계약
 *
 * 작성자: 최진호
 * 작성일: 2026-05-13
 *
 * agent, workspace, caseId, resolutionStatus, phase, affect, isAnchor 필드를
 * 각 검색 레이어(HotCache, L3, Graph 호출 사이트)에서 fragment 단위로
 * 일관되게 필터링하기 위한 단일 계약 객체.
 *
 * applyTo(fragment) → boolean
 *   false를 반환하면 해당 fragment를 결과에서 제외한다.
 *   workspace가 null이면 전역 fragment(workspace == null)만 포함한다.
 *   allWorkspaces=true일 때만 workspace 조건을 적용하지 않는다.
 *   readRange(키의 허가 범위)가 있으면 범위 밖 workspace 파편을 추가로 제외한다.
 *
 * fromQuery(sq) 정적 팩토리
 *   _buildSearchQuery()가 반환한 정규화된 sq에서 SearchScope를 생성한다.
 */
import { isFragmentInAgentScope, resolveAgentScope } from "./AgentScope.js";
import { isWorkspaceReadable }                       from "./workspace-read-policy.js";
import { timeRangeValueMs } from "../WorldTime.js";

/**
 * JSON Schema를 우회한 호출도 문자열 "false"를 truthy 값으로 오해하지 않도록
 * isAnchor를 명시적인 3상태로 정규화한다.
 *
 * null은 JSON/직접 호출에서 흔히 쓰는 "필터 없음" 표현이므로 undefined와
 * 동일하게 취급한다.
 *
 * @param {boolean|string|null|undefined} value
 * @returns {boolean|undefined}
 */
export function normalizeIsAnchor(value) {
  if (value == null) return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  const err = new Error("isAnchor must be null, a boolean, or the string 'true'/'false'");
  err.code  = -32602;
  err.problems = [{ param: "isAnchor", rule: "type", expected: "boolean" }];
  throw err;
}

export class SearchScope {
  /**
   * @param {Object} opts
   * @param {string|null}           opts.workspace
   * @param {string|undefined}      opts.caseId
   * @param {string|undefined}      opts.resolutionStatus
   * @param {string|undefined}      opts.phase
   * @param {string|string[]|undefined} opts.affect
   * @param {string|null}           opts.keyId
   * @param {string|null}           opts.agentId
   * @param {boolean}               opts.includePeerAgents
   * @param {boolean|string|null|undefined} opts.isAnchor
   * @param {string[]|null}         opts.readRange  읽기 허가 범위. null이면 제한 없음
   * @param {{from: Date|null, to: Date|null, basis?: string}|null} opts.timeRange 정규화된 기간([from, to)).
   *   SQL 조건이 닿지 않는 레이어(Hot Cache, 그래프, 연결 확장)의 최종 방어선이다.
   */
  constructor({
    workspace = null,
    allWorkspaces = false,
    caseId,
    resolutionStatus,
    phase,
    affect,
    type,
    topic,
    keyId = null,
    agentId = null,
    includePeerAgents = false,
    _isMaster = false,
    isAnchor,
    readRange = null,
    timeRange = null
  } = {}) {
    this.workspace         = workspace;
    this.allWorkspaces     = allWorkspaces;
    this.caseId            = caseId;
    this.resolutionStatus  = resolutionStatus;
    this.phase             = phase;
    this.type              = type;
    this.topic             = topic;
    /** affect는 배열로 정규화하여 보관. 미지정이면 null. */
    this.affectSet         = affect
      ? new Set(Array.isArray(affect) ? affect : [affect])
      : null;
    this.keyId             = keyId;
    this.agentId           = agentId;
    this.includePeerAgents = includePeerAgents;
    this._isMaster = _isMaster === true;
    resolveAgentScope({ agentId, includePeerAgents, _isMaster });
    this.isAnchor          = normalizeIsAnchor(isAnchor);
    this.readRange         = Array.isArray(readRange) ? readRange : null;
    this.timeRange         = timeRange && (timeRange.from || timeRange.to) ? timeRange : null;
  }

  /**
   * 기간 조건. 시각을 알 수 없는 행은 기간 안이라고 볼 수 없으므로 뺀다.
   *
   * @param {Object} fragment
   * @returns {boolean}
   */
  #admitsTime(fragment) {
    if (this.timeRange === null) return true;
    const ms = timeRangeValueMs(fragment, this.timeRange.basis);
    if (!Number.isFinite(ms)) return false;
    if (this.timeRange.from && ms < new Date(this.timeRange.from).getTime()) return false;
    if (this.timeRange.to && ms >= new Date(this.timeRange.to).getTime()) return false;
    return true;
  }

  /**
   * workspace 조건. allWorkspaces=true만 전체 허용한다. null scope는 명시 NULL만, non-null은 동일
   * workspace와 명시 NULL을 허용한다. workspace 필드가 없는 구형 cache entry는 NULL로 추정하지 않고
   * 차단한다. 허가 범위가 있으면 범위 밖 workspace를 함께 차단한다.
   *
   * @param {Object} fragment
   * @returns {boolean}
   */
  #admitsWorkspace(fragment) {
    if (!isWorkspaceReadable(this.readRange, fragment.workspace)) return false;
    if (this.allWorkspaces) return true;
    if (this.workspace === null) return fragment.workspace === null;
    return fragment.workspace === this.workspace || fragment.workspace === null;
  }

  /**
   * fragment가 이 scope 조건을 모두 통과하면 true를 반환한다.
   *
   * @param {Object} fragment - 파편 객체
   * @returns {boolean}
   */
  applyTo(fragment) {
    if (!fragment) return false;

    /** agent: effective-agent 공통 계약. */
    if (this.agentId !== null) {
      const scope = resolveAgentScope({
        agentId          : this.agentId,
        includePeerAgents: this.includePeerAgents,
        _isMaster: this._isMaster
      });
      if (!isFragmentInAgentScope(fragment, scope)) return false;
    }

    if (!this.#admitsWorkspace(fragment)) return false;

    if (this.caseId !== undefined && fragment.case_id !== this.caseId) {
      return false;
    }

    if (this.resolutionStatus !== undefined && fragment.resolution_status !== this.resolutionStatus) {
      return false;
    }

    if (this.phase !== undefined && fragment.phase !== this.phase) {
      return false;
    }

    if (this.affectSet !== null && !this.affectSet.has(fragment.affect)) {
      return false;
    }

    /** type/topic: SQL 필터가 닿지 않는 레이어(graph 등)의 최종 방어선. */
    if (this.type !== undefined && fragment.type !== this.type) {
      return false;
    }

    if (this.topic !== undefined && fragment.topic !== this.topic) {
      return false;
    }

    /** isAnchor 3상태 계약: true=앵커만, false=비앵커만, undefined=혼합. */
    if (this.isAnchor !== undefined && fragment.is_anchor !== this.isAnchor) {
      return false;
    }

    return this.#admitsTime(fragment);
  }

  /**
   * 아무 조건도 지정되지 않아 applyTo가 항상 true를 반환하는 no-op scope 여부.
   * 불필요한 filter 루프를 건너뛰는 데 활용할 수 있다.
   *
   * @returns {boolean}
   */
  isNoop() {
    return (
      this.agentId           === null &&
      this.allWorkspaces     === true &&
      this.caseId            === undefined &&
      this.resolutionStatus  === undefined &&
      this.phase             === undefined &&
      this.affectSet         === null &&
      this.type              === undefined &&
      this.topic             === undefined &&
      this.isAnchor          === undefined &&
      this.readRange         === null &&
      this.timeRange         === null
    );
  }

  /**
   * 정규화된 sq (FragmentSearch._buildSearchQuery 반환값) 에서 SearchScope 생성.
   *
   * @param {Object} sq
   * @returns {SearchScope}
   */
  static fromQuery(sq) {
    return new SearchScope({
      workspace       : sq.workspace        ?? null,
      allWorkspaces   : sq.allWorkspaces    === true,
      caseId          : sq.caseId,
      resolutionStatus: sq.resolutionStatus,
      phase           : sq.phase,
      affect          : sq.affect,
      type            : sq.type,
      topic           : sq.topic,
      keyId           : sq.keyId            ?? null,
      agentId         : sq.agentId          ?? "default",
      ...(sq._isMaster === true ? { _isMaster: true } : {}),
      includePeerAgents: sq.includePeerAgents === true,
      isAnchor        : sq.isAnchor,
      readRange       : sq.readRange,
      timeRange       : sq.timeRange ?? null
    });
  }
}
