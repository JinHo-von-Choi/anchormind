/**
 * ConflictResolver — remember 시점 충돌 감지, 자동 링크, supersede 처리
 *
 * 작성자: 최진호
 * 작성일: 2026-03-12
 * 수정일: 2026-04-03 (Narrative Reconstruction: checkAssertionConsistency 추가)
 */

import { getPrimaryPool }            from "../../tools/db.js";
import { logWarn }                   from "../../logger.js";
import { noteIgnoredError }          from "../../ignored-errors.js";
import { writeLinksAtOnce }          from "../link/batchLinks.js";
import { quarantineAdjacentLinks }   from "../link/ReconsolidationEngine.js";
import { SYMBOLIC_CONFIG }           from "../../../config/symbolic.js";
import { ClaimConflictDetector }     from "../../symbolic/ClaimConflictDetector.js";
import { keyScopeScalar } from "../keyScope.js";
import { SCHEMA, DEINDEX_COLUMNS } from "../schema.js";
import { deindexRows } from "../FragmentIndex.js";
import { trackBackgroundWork } from "../../background-work.js";
import { queryScoped } from "../../tools/row-scope.js";
import { reconsolidationEnabled } from "../../config.js";
import { pairSimilarityFloor } from "../read/SimilaritySample.js";
import { semanticThresholds }  from "../read/SemanticThresholds.js";

/** 충돌로 알릴 유사도 하한(초과)과 최대 건수. 하한은 무관한 파편끼리의 유사도보다 낮아지지 않는다(pairSimilarityFloor).
 * 같은 주제의 서로 다른 사실은 무작위로 짝지은 파편보다 비슷하므로 모델 항목의 pairFloor도 함께 본다. */
const CONFLICT_SIMILARITY = 0.8;
const CONFLICT_LIMIT      = 10;

/** remember 한 번에 topic으로 잇는 링크 상한 */
const AUTO_LINK_MAX       = 3;

export class ConflictResolver {
  /**
   * @param {import("./FragmentStore.js").FragmentStore}   store
   * @param {import("../read/FragmentSearch.js").FragmentSearch} search
   * @param {Object} [deps] - 선택 의존성
   * @param {Object} [deps.linkChecker]            - LinkIntegrityChecker (advisory cycle 검증)
   * @param {Object} [deps.claimConflictDetector]  - polarity conflict 병기 (advisory)
   */
  constructor(store, search, deps = {}) {
    this.store                 = store;
    this.search                = search;
    this.linkChecker           = deps.linkChecker || null;
    this.claimConflictDetector = deps.claimConflictDetector || null;
  }

  /**
   * Lazy getter — ClaimConflictDetector 는 SYMBOLIC_CONFIG.polarityConflict 가 true 일
   * 때만 검사 경로에서 호출된다. 테스트에서 주입하지 않으면 첫 호출 시 생성한다.
   * @returns {ClaimConflictDetector}
   */
  _getClaimConflictDetector() {
    if (!this.claimConflictDetector) {
      this.claimConflictDetector = new ClaimConflictDetector();
    }
    return this.claimConflictDetector;
  }

  /**
   * advisory cycle 검사.
   * linkChecker와 SYMBOLIC_CONFIG.linkCheck가 모두 활성화된 경우에만 동작.
   * 위반 발견 시 warning 메트릭만 증가시키고 caller의 createLink는 차단하지 않는다.
   *
   * @param {string|number} fromId
   * @param {string|number} toId
   * @param {string}        relationType
   * @param {string}        agentId
   * @param {string|null}   keyId
   * @returns {Promise<void>}
   */
  async _advisoryCycleCheck(fromId, toId, relationType, agentId, keyId) {
    if (!SYMBOLIC_CONFIG.enabled || !SYMBOLIC_CONFIG.linkCheck) return;
    if (!this.linkChecker) return;
    try {
      await this.linkChecker.checkCycle(fromId, toId, relationType, agentId, keyId ?? null);
    } catch (err) {
      logWarn(`[ConflictResolver] advisory cycle check failed: ${err.message}`);
    }
  }

  /**
   * 새 파편과 의미가 매우 가까운 기존 파편을 유사도 순으로 최대 CONFLICT_LIMIT건 돌려준다.
   * 같은 topic과 저장 범위(키, 워크스페이스, 에이전트)에서 벡터 질의 한 번으로 찾는다. 접근 횟수·검색
   * 이벤트를 남기지 않는다.
   *
   * @param {string}      content
   * @param {string}      topic
   * @param {string|null} newId     - 결과에서 뺄 새 파편 id
   * @param {string}      agentId
   * @param {string|null} keyId
   * @param {string|null} workspace
   * @returns {Promise<Array<{existing_id: string, existing_content: string, similarity: number, recommendation: string}>>}
   */
  async detectConflicts(
    content, topic, newId, agentId = "default", keyId = null, workspace = null
  ) {
    try {
      const floor   = Math.max(await pairSimilarityFloor(CONFLICT_SIMILARITY, { keyId, agentId }), semanticThresholds().pairFloor);
      const similar = await this.search.similarFragments(
        { text: content, topic, agentId, keyId, workspace },
        { minSimilarity: floor, limit: CONFLICT_LIMIT + 1 }
      );

      return similar
        .filter(frag => frag.id !== newId && (frag.similarity || 0) > floor)
        .slice(0, CONFLICT_LIMIT)
        .map(frag => ({
          existing_id     : frag.id,
          existing_content: (frag.content || "").substring(0, 100),
          similarity      : frag.similarity,
          recommendation  : `기존 파편(${frag.id})을 amend 또는 forget 후 재저장 권장`
        }));
    } catch (err) {
      logWarn(`[ConflictResolver] detectConflicts failed: ${err.message}`);
      return [];
    }
  }

  /**
   * remember() 시점 topic 기반 구조적 링크 생성.
   *
   * 임베딩이 아직 없는 시점이므로 pgvector 유사도 대신 동일 topic 파편을 DB에서 조회하여
   * `related` 링크를 즉시 생성한다. 이후 embedding_ready → GraphLinker 경로가
   * semantic 유사도 기반 링크를 추가하여 두 레이어를 보완한다.
   *
   * 최대 3개 링크 생성 (과도한 그래프 밀도 방지).
   *
   * @param {Object} newFragment - 방금 생성된 파편 (id, topic, type, key_id 포함)
   * @param {string} agentId
   * @returns {Promise<number>} 생성된 링크 수
   */
  async autoLinkOnRemember(newFragment, agentId) {
    if (!newFragment.topic || !newFragment.id) return 0;

    try {
      const related = await this.store.searchByTopic(newFragment.topic, {
        minImportance    : 0.3,
        limit            : 4,
        agentId,
        keyId            : newFragment.key_id ?? null,
        workspace        : newFragment.workspace ?? null,
        includeSuperseded: false
      });

      /** 같은 소유 키 파편끼리만 잇는다. 마스터(key_id 없음)의 topic 조회는 모든 키를 보므로 걸러야 한다. */
      const targets = related.filter(frag =>
        frag.id !== newFragment.id && (frag.key_id ?? null) === (newFragment.key_id ?? null));

      /** 앞의 세 건을 한 번에 쓴다. related는 무방향이라 사이클 검사 대상이 아니다. 실패하면 아래에서 한 건씩 쓴다. */
      const pairs = targets.slice(0, AUTO_LINK_MAX)
        .map(frag => ({ fromId: newFragment.id, toId: frag.id, relationType: "related" }));
      if (await writeLinksAtOnce(this.store, pairs, agentId, "auto_link")) return pairs.length;

      let linkCount = 0;
      for (const frag of targets) {
        if (linkCount >= AUTO_LINK_MAX) break;
        try {
          /** advisory cycle check — related는 non_directional이라 early return */
          await this._advisoryCycleCheck(newFragment.id, frag.id, "related", agentId, newFragment.key_id ?? null);
          await this.store.createLink(newFragment.id, frag.id, "related", agentId, 1, { producer: "auto_link" });
          linkCount++;
        } catch (err) {
          /** 후보가 동시에 지워졌거나 잠금 대기가 끝난 경우다. 자동 링크는 보조 연결이라 다음 후보로 넘어간다. */
          noteIgnoredError("conflict.auto_link", err);
        }
      }

      return linkCount;
    } catch (err) {
      logWarn(`[ConflictResolver] autoLinkOnRemember failed: ${err.message}`);
      return 0;
    }
  }

  /**
   * 동일 topic + 시간 대역 내 기존 파편과 assertion 충돌 검사.
   * 충돌 감지 시 assertionStatus='inferred', supersedeCandidates 반환.
   * write-time 동기화 없음 (레이턴시 보호).
   *
   * 판정 기준:
   *   - Jaccard 유사도 > 0.3인 파편이 존재하면 충돌 후보
   *   - assertion_status='rejected' 파편과 유사 → 신규도 'inferred' (의심 내용 중첩)
   *   - assertion_status='verified' 파편과 유사 → 신규도 'inferred' (기존 검증 내용과 중첩)
   *   - 충돌 없으면 'observed' 유지
   *
   * @param {Object}      fragment - { id, content, topic, created_at, key_id, workspace }
   * @param {string}      agentId
   * @param {number|null} keyId
   * @returns {Promise<{ assertionStatus: string, supersedeCandidates: string[] }>}
   */
  async checkAssertionConsistency(fragment, agentId, keyId) {
    const pool = getPrimaryPool();
    if (!pool || !fragment.topic || !fragment.content) {
      return { assertionStatus: "observed", supersedeCandidates: [] };
    }

    try {
      const params   = [fragment.topic, fragment.id];
      const keyFilter = keyScopeScalar(params, "key_id", keyId).trimStart();
      /** 프로젝트가 다른 사실끼리는 어긋나도 모순이 아니다. 같은 workspace이거나 한쪽이 전역일 때만 비교한다 */
      params.push(fragment.workspace);
      const wsParam   = `$${params.length}::text`;
      const { rows } = await queryScoped(pool,
        `SELECT id, content, assertion_status
         FROM ${SCHEMA}.fragments
         WHERE topic = $1
           AND created_at BETWEEN NOW() - INTERVAL '7 days' AND NOW() + INTERVAL '7 days'
           AND id != $2
           ${keyFilter}
           AND (workspace = ${wsParam} OR workspace IS NULL OR ${wsParam} IS NULL)
           AND valid_to IS NULL
         ORDER BY created_at DESC
         LIMIT 10`,
        params
      );

      if (rows.length === 0) {
        return { assertionStatus: "observed", supersedeCandidates: [] };
      }

      const JACCARD_THRESHOLD  = 0.3;
      const supersedeCandidates = [];
      let   downgrade           = false;

      for (const row of rows) {
        const similarity = this._jaccardSimilarity(fragment.content, row.content);
        if (similarity > JACCARD_THRESHOLD) {
          supersedeCandidates.push(row.id);
          if (row.assertion_status === "rejected" || row.assertion_status === "verified") {
            downgrade = true;
          }
        }
      }

      if (downgrade && supersedeCandidates.length > 0 && reconsolidationEnabled()) {
        for (const candidateId of supersedeCandidates) {
          trackBackgroundWork(quarantineAdjacentLinks(fragment.id, candidateId, keyId).catch(err => {
            logWarn(`[ConflictResolver] quarantine adjacent links failed (${fragment.id}<->${candidateId}): ${err.message}`);
          }));
        }
      }

      /**
       * symbolic polarity 충돌 검사.
       * 기존 Jaccard 결과를 대체하지 않고 병합한다. SYMBOLIC_CONFIG.polarityConflict
       * 가 false 면 호출하지 않고, detector 에서 예외가 나도 caller 에 전파하지 않는다.
       */
      const validationWarnings = [];
      if (SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.polarityConflict) {
        try {
          const detector    = this._getClaimConflictDetector();
          const polarity    = await detector.detectPolarityConflicts(fragment.id, keyId);
          const polarityArr = (polarity && polarity.conflicts) || [];
          for (const c of polarityArr) {
            if (c.conflictWith && !supersedeCandidates.includes(c.conflictWith)) {
              supersedeCandidates.push(c.conflictWith);
            }
            validationWarnings.push({
              rule        : "polarity_conflict",
              conflictWith: c.conflictWith,
              subject     : c.subject,
              predicate   : c.predicate,
              ruleVersion : c.ruleVersion
            });
          }
        } catch (err) {
          logWarn(`[ConflictResolver] symbolic polarity check failed: ${err.message}`);
        }
      }

      return {
        assertionStatus    : downgrade ? "inferred" : "observed",
        supersedeCandidates,
        validationWarnings
      };
    } catch (err) {
      logWarn(`[ConflictResolver] checkAssertionConsistency failed: ${err.message}`);
      return { assertionStatus: "observed", supersedeCandidates: [], validationWarnings: [] };
    }
  }

  /**
   * 토큰 기반 Jaccard 유사도 계산.
   * 소문자 변환 후 공백 분리 토큰 집합 간 교집합/합집합 비율 반환.
   * NLP 라이브러리 불필요 — O(n) 시간 복잡도.
   *
   * @param {string} textA
   * @param {string} textB
   * @returns {number} 0.0 ~ 1.0
   */
  _jaccardSimilarity(textA, textB) {
    const tokenize  = (t) => new Set((t || "").toLowerCase().split(/\s+/).filter(Boolean));
    const setA      = tokenize(textA);
    const setB      = tokenize(textB);

    if (setA.size === 0 && setB.size === 0) return 1.0;
    if (setA.size === 0 || setB.size === 0) return 0.0;

    let intersectionSize = 0;
    for (const token of setA) {
      if (setB.has(token)) intersectionSize++;
    }

    const unionSize = setA.size + setB.size - intersectionSize;
    return intersectionSize / unionSize;
  }

  /**
   * 기존 파편을 새 파편으로 대체한다.
   * - 구 파편이 호출 키 소유의 유효 파편일 때만 진행한다(키 조건을 건 UPDATE가 행을 돌려줄 때)
   * - 구 파편의 valid_to를 현재 시각으로 설정하고 importance를 반감
   * - superseded_by 링크 생성
   *
   * @param {string} oldId   - 대체될 파편 ID
   * @param {string} newId   - 대체하는 파편 ID
   * @param {string} agentId
   * @param {string|null} keyId
   * @returns {Promise<{ superseded: boolean }>}
   */
  async supersede(oldId, newId, agentId = "default", keyId = null) {
    const pool = getPrimaryPool();
    if (!pool) return { superseded: false };

    const params    = [oldId];
    const keyFilter = keyScopeScalar(params, "key_id", keyId).trimStart();

    const { rows } = await queryScoped(pool,
      `UPDATE ${SCHEMA}.fragments
       SET valid_to   = NOW(),
           importance = GREATEST(0.05, importance * 0.5)
       WHERE id = $1 AND valid_to IS NULL ${keyFilter} RETURNING ${DEINDEX_COLUMNS}`,
      params
    );
    if (rows.length === 0) {
      logWarn(`[ConflictResolver] supersede skipped: target is not a live fragment of the caller (${String(oldId).slice(0, 24)})`);
      return { superseded: false };
    }
    await deindexRows(rows);

    /** advisory cycle check: superseded_by는 방향성 관계 */
    await this._advisoryCycleCheck(oldId, newId, "superseded_by", agentId, keyId);
    await this.store.createLink(oldId, newId, "superseded_by", agentId);
    return { superseded: true };
  }
}
