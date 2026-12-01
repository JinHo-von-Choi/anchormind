/**
 * Spreading Activation
 * 현재 대화 맥락(contextText)에서 관련 파편을 선제적으로 활성화한다.
 * ACT-R Spreading Activation 모델 기반.
 *
 * 작성자: 최진호
 * 작성일: 2026-04-03
 * 수정일: 2026-10-03 (활성화 갱신을 id 순 잠금 트랜잭션으로 실행하고 실패를 기록)
 */

import { getPrimaryPool, queryWithAgentVector } from "../../tools/db.js";
import { recordWriteFailure }    from "../../tools/lock-retry.js";
import { fragmentRowLock }       from "../write/rowLock.js";
import { fetchGraphNeighbors }   from "../read/GraphNeighborSearch.js";
import { FragmentFactory }       from "../write/FragmentFactory.js";
import { keyScopeScalar } from "../keyScope.js";
import { SCHEMA } from "../schema.js";
import { workspaceCondition } from "../read/WorkspaceScope.js";
import { queryScoped } from "../../tools/row-scope.js";
import { noteIgnoredError } from "../../ignored-errors.js";

const CACHE_TTL_MS  = 10 * 60 * 1000; // 10분
const ACTIVATION_CACHE = new Map();     // cacheKey → Set<fragId>

const activationQueue = [];
let   queueRunning    = false;

/**
 * 큐에 쌓인 ema_activation 증분 업데이트를 순차 실행한다.
 * fire-and-forget 패턴으로 호출되며, 실패는 지표와 경고 로그로 남기고 다음 항목으로 넘어간다.
 * 대상 행은 id 오름차순으로 먼저 잠그고 같은 트랜잭션의 다음 문장에서 갱신한다.
 */
async function drainQueue() {
  if (queueRunning) return;
  queueRunning = true;
  while (activationQueue.length) {
    const {
      ids,
      keyId = null,
      workspace = null,
      allWorkspaces = false
    } = activationQueue.shift();
    if (!ids?.length) continue;
    const params = [ids];
    const keyFilter = keyScopeScalar(params, "key_id", keyId).trimStart();
    const workspaceClause = workspaceCondition(
      params, { workspace, allWorkspaces }, "workspace"
    );
    const workspaceFilter = workspaceClause ? `AND ${workspaceClause}` : "";
    await queryWithAgentVector("system", `
      UPDATE ${SCHEMA}.fragments
      SET ema_activation   = LEAST(1.0, COALESCE(ema_activation, 0) + 0.1),
          ema_last_updated = NOW(),
          accessed_at      = NOW(),
          access_count     = COALESCE(access_count, 0) + 1
      WHERE id = ANY($1::text[])
    `, [], {
      lock: fragmentRowLock("activation", `id = ANY($1)
        ${keyFilter}
        ${workspaceFilter}`, params)
    }).catch(err => recordWriteFailure("activation", "[SpreadingActivation] activation update failed", err));
  }
  queueRunning = false;
}

/**
 * 대화 맥락 텍스트에서 키워드를 추출하고, seed 파편 → 1-hop 그래프 확산을 수행한다.
 *
 * @param {string}      contextText - 현재 대화 맥락 텍스트
 * @param {string}      agentId     - 에이전트 ID
 * @param {number|null} keyId       - API 키 ID (null = master)
 * @param {string|null} sessionId   - 세션 ID (캐시 키 분리)
 * @returns {Promise<Object[]>} 활성화된 이웃 파편 배열
 */
export async function activateByContext(
  contextText,
  agentId,
  keyId,
  sessionId = null,
  {
    workspace = null,
    allWorkspaces = false
  } = {}
) {
  if (!contextText?.trim()) return [];

  const workspaceKey = allWorkspaces
    ? "all"
    : (workspace === null ? "global" : `workspace:${workspace}`);
  const cacheKey = `${agentId}:${keyId ?? "master"}:${workspaceKey}:${sessionId ?? "anon"}`;
  if (!ACTIVATION_CACHE.has(cacheKey)) {
    ACTIVATION_CACHE.set(cacheKey, new Set());
    setTimeout(() => ACTIVATION_CACHE.delete(cacheKey), CACHE_TTL_MS);
  }
  const seen = ACTIVATION_CACHE.get(cacheKey);

  /** 키워드 추출 — FragmentFactory.extractKeywords 재사용 */
  const factory  = new FragmentFactory();
  const keywords = factory.extractKeywords(contextText, 8);
  if (!keywords.length) return [];

  /** seed 파편 조회: keywords GIN 매칭 */
  const pool       = getPrimaryPool();
  const seedParams = [keywords, agentId];
  const keyFilter = keyScopeScalar(seedParams, "f.key_id", keyId).trimStart();
  const workspaceClause = workspaceCondition(
    seedParams, { workspace, allWorkspaces }, "f.workspace"
  );
  const workspaceFilter = workspaceClause ? `AND ${workspaceClause}` : "";
  const seedR = await queryScoped(pool, `
    SELECT DISTINCT f.id
    FROM ${SCHEMA}.fragments f
    WHERE f.keywords && $1::text[]
      AND f.agent_id = $2
      ${keyFilter}
      ${workspaceFilter}
      AND f.valid_to IS NULL
    LIMIT 10
  `, seedParams);

  const seedIds = seedR.rows.map(r => r.id).filter(id => !seen.has(id));
  if (!seedIds.length) return [];
  seedIds.forEach(id => seen.add(id));

  /** 1-hop 그래프 확산 — fetchGraphNeighbors(seedIds, maxTotal, agentId, keyId) */
  let activated = [];
  try {
    activated = await fetchGraphNeighbors(seedIds, 10, agentId, keyId, {
      workspace,
      allWorkspaces
    });
  } catch (err) { noteIgnoredError("spreading_activation.graph", err); /* 그래프 확산 실패 시 seed만 반환 */ }

  const allIds = [...seedIds, ...activated.map(f => f.id).filter(Boolean)];
  if (allIds.length) {
    activationQueue.push({
      ids: allIds,
      keyId,
      workspace,
      allWorkspaces
    });
    setImmediate(drainQueue);
  }

  return activated;
}
