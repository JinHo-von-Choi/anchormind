/**
 * OpenByIds - id로 지목한 기억의 본문 열기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * recall(ids=[...])가 쓴다. 검색이 아니므로 검색 이벤트를 남기지 않고, 이미 준 파편을 빼거나 다른 workspace에서 찾지
 * 않는다. 접근 기록은 남긴다. 결과는 요청한 순서이고, 찾지 못한 id는 missing_ids로 돌려준다. 읽을 권한이 없는 것과 없는
 * 것은 구분하지 않는다. 저장된 파편에 없는 id는 같은 세션의 작업 기억에서 찾는다.
 */

import { extractRequestCtx }     from "../keyId.js";
import { isShareReadable }       from "../groupGrants.js";
import { resolveAgentScope }     from "./AgentScope.js";
import { fragmentTokens }        from "./BudgetSelector.js";
import { recordInjectionTokens } from "./experience-metrics.js";
import { toReviewView }          from "./ReviewVisibility.js";
import { applyAccessEffects }    from "./SearchAccessEffects.js";
import { resolveWorkspaceScope } from "./WorkspaceScope.js";

/** recall이 id로 연 결과에 싣는 searchPath */
const OPEN_PATH = "ids";

async function readStored(store, ids, params, scope) {
  const { agentId, keyId, groupKeyIds } = extractRequestCtx(params, { groupKeyIdsFallback: "empty" });
  const rows = await store.getByIds(ids, agentId, keyId, groupKeyIds, {
    ...scope,
    viewerKeyId      : keyId,
    includePeerAgents: params.includePeerAgents === true,
    ...(params._isMaster === true ? { _isMaster: true } : {}),
    ...(params.includeSuperseded === true ? { includeSuperseded: true } : {})
  });
  const readable = rows.filter(row => isShareReadable(row, { keyId, groupShareScopes: params._groupShareScopes }));
  applyAccessEffects({ store, cache: () => {} }, { agentId, keyId, ...scope }, readable, [], false, "access");
  return readable.map(toReviewView);
}

/**
 * @param {{ store: Object, contextBuilder: Object, annotate: (fragment: Object) => void }} deps
 *   annotate는 확인한 지 오래된 기억과 다른 작업 공간 fact에 경고를 단다
 * @param {Object} params recall 인자. ids는 파편 id 배열이다
 * @returns {Promise<{ fragments: Object[], count: number, totalTokens: number, searchPath: string, missingIds: string[] }>}
 */
export async function openByIds({ store, contextBuilder, annotate }, params) {
  const ids                          = [...new Set(params.ids)];
  const { workspace, allWorkspaces } = resolveWorkspaceScope(params);
  const found = new Map((await readStored(store, ids, params, { workspace, allWorkspaces })).map(f => [f.id, f]));

  const rest = ids.filter(id => !found.has(id));
  if (rest.length > 0 && params.sessionId) {
    const items = await contextBuilder.visibleWorkingItems(params, resolveAgentScope(params));
    for (const item of items) if (rest.includes(item.id)) found.set(item.id, item);
  }

  const fragments = ids.filter(id => found.has(id)).map(id => found.get(id));
  fragments.forEach(annotate);
  const totalTokens = fragments.reduce((sum, f) => sum + fragmentTokens(f), 0);
  recordInjectionTokens("recall", totalTokens);
  return { fragments, count: fragments.length, totalTokens, searchPath: OPEN_PATH, missingIds: ids.filter(id => !found.has(id)) };
}
