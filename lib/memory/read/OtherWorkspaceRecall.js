/**
 * 다른 workspace의 기억을 출처와 함께 꺼내기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * recall의 본 결과는 현재 workspace와 전역 파편만 쓴다. 다른 workspace의 결과는 본 목록에 섞지 않고 응답의
 * other_workspaces 칸에 workspace 이름과 함께 싣는다. 아래 두 경우에 찾는다.
 *
 *   explicit  recall 인자 workspaces(대상 지정)나 searchOtherWorkspaces=true(전체)
 *   auto      근거 상태가 no_evidence나 partial일 때(MEMENTO_RECALL_OTHER_WORKSPACES=auto)
 *
 * 볼 수 있는 것은 자기 키의 파편과 그룹 공유로 이미 읽을 수 있는 파편이다. 공유가 workspace로 제한된 멤버의 파편은 그
 * workspace의 것만, allowed_workspaces가 있는 키는 그 목록 안의 것만 싣는다. 찾은 파편의 접근 횟수와 검색 이벤트는
 * 남기지 않는다.
 */

import promClient                        from "prom-client";
import { register }                      from "../../metrics.js";
import { recallOtherWorkspacesMode }     from "../../config.js";
import { logWarn }                       from "../../logger.js";
import { canonicalWorkspace }            from "../../keys/workspace-alias.js";
import { getAllowedWorkspaces, WORKSPACE_LOOKUP_FAILED } from "../../keys/policy.js";
import { isShareReadable }               from "../groupGrants.js";
import { resolveWorkspaceScope }         from "./WorkspaceScope.js";
import { foreignFactWarning }            from "./WorkspaceBoundary.js";
import { recallWarningFields }           from "../processors/MemoryRecaller.js";

/** 싣는 파편 수 상한 */
export const OTHER_WORKSPACES_LIMIT  = 5;
/** workspaces 인자로 한 번에 지정할 수 있는 수 */
export const OTHER_WORKSPACES_TARGETS = 10;

/** 자동으로 더 찾는 근거 상태 */
const WEAK_EVIDENCE = new Set(["no_evidence", "partial"]);

export const otherWorkspaceRecallDuration = new promClient.Histogram({
  name      : "memento_recall_other_workspaces_duration_seconds",
  help      : "다른 workspace에서 한 번 더 찾은 검색의 지연(trigger: auto, explicit; outcome: found, empty, error)",
  labelNames: ["trigger", "outcome"],
  buckets   : [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  registers : [register]
});

/**
 * 이 recall이 다른 workspace를 찾을지와 그 계기를 정한다.
 *
 * @param {object} args recall 인자
 * @param {{ caseMode?: boolean, _evidence?: { status?: string } }} result
 * @returns {"explicit"|"auto"|null}
 */
export function otherWorkspaceTrigger(args, result) {
  if (args.allWorkspaces === true || result.caseMode || args.cursor) return null;
  if (args.searchOtherWorkspaces === true || (Array.isArray(args.workspaces) && args.workspaces.length > 0)) return "explicit";
  if (args.searchOtherWorkspaces === false || recallOtherWorkspacesMode() !== "auto") return null;
  return WEAK_EVIDENCE.has(result._evidence?.status) ? "auto" : null;
}

/** 근거가 일부만 있을 때, 본 결과가 덮지 못한 낱말이 하나라도 나오는 파편만 쓴다 */
function coversMissing(fragment, terms) {
  const text = `${fragment.content ?? ""} ${(fragment.keywords ?? []).join(" ")}`.toLowerCase();
  return terms.some((term) => text.includes(term));
}

/**
 * 찾을 workspace를 정한다. null이면 읽을 수 있는 전체다.
 *
 * @returns {Promise<string[]|null>}
 */
async function targetsOf(args) {
  if (!Array.isArray(args.workspaces) || args.workspaces.length === 0) return null;
  const names = args.workspaces.filter((name) => typeof name === "string").slice(0, OTHER_WORKSPACES_TARGETS);
  const found = await Promise.all(names.map((name) => canonicalWorkspace(args._keyId ?? null, name)));
  return [...new Set(found.map((entry) => entry.workspace).filter(Boolean))];
}

/**
 * 다른 workspace에서 찾은 파편. 찾지 않았으면 null이다. 실패해도 recall을 막지 않는다.
 *
 * @param {{ searchOtherWorkspaces: Function }} recaller MemoryRecaller
 * @param {object} args recall 인자
 * @param {object} result recall 결과(근거 상태까지 채운 뒤)
 * @returns {Promise<{ trigger: string, fragments: object[] }|null>}
 */
export async function recallOtherWorkspaces(recaller, args, result) {
  const trigger = otherWorkspaceTrigger(args, result);
  if (trigger === null) return null;

  const end = otherWorkspaceRecallDuration.startTimer({ trigger });
  try {
    const keyId   = args._keyId ?? null;
    const allowed = args._isMaster === true ? null : await getAllowedWorkspaces(keyId);
    if (allowed === WORKSPACE_LOOKUP_FAILED) throw new Error("allowed_workspaces lookup failed");

    const { workspace: current } = resolveWorkspaceScope(args);
    const missing = trigger === "auto" && result._evidence.status === "partial" ? result._evidence.uncovered_terms ?? [] : [];
    const share   = { keyId, groupShareScopes: args._groupShareScopes };
    const found   = await recaller.searchOtherWorkspaces(args, {
      targets  : await targetsOf(args),
      readRange: Array.isArray(allowed) ? allowed : null,
      limit    : OTHER_WORKSPACES_LIMIT,
      accept   : (f) => f.workspace != null && f.workspace !== current && isShareReadable(f, share)
        && (missing.length === 0 || coversMissing(f, missing))
    });
    for (const f of found) {
      const warning = foreignFactWarning(f, current);
      if (warning) f.metadata = { ...(f.metadata ?? {}), workspace_warning: warning };
    }
    end({ outcome: found.length > 0 ? "found" : "empty" });
    return { trigger, fragments: found };
  } catch (err) {
    end({ outcome: "error" });
    logWarn(`[OtherWorkspaceRecall] search failed: ${err.message}`);
    return null;
  }
}

/**
 * 응답의 _meta.hints에 넣는 신호.
 *
 * @param {object[]} fragments
 * @returns {{ signal: string, suggestion: string, trigger: string }|null}
 */
export function otherWorkspaceHint(fragments) {
  if (fragments.length === 0) return null;
  const names = [...new Set(fragments.map((f) => f.workspace))];
  return {
    signal    : "found_in_other_workspace",
    suggestion: `다른 workspace(${names.map((n) => `"${n}"`).join(", ")})에서 ${fragments.length}건을 찾아 other_workspaces에 실었습니다. ` +
                "경로, 포트, 설정값 같은 fact는 지금 환경에서 다시 확인한 뒤 쓰세요.",
    trigger   : "recall"
  };
}

/**
 * 다른 workspace에서 찾은 파편을 응답에 따로 싣는다. 명시로 찾았으면 결과가 없어도 빈 목록을 싣는다.
 *
 * @param {Object} response
 * @param {{ trigger: string, fragments: Object[] }|null} others
 * @param {Object} args
 * @returns {Object}
 */
export function withOtherWorkspaces(response, others, args) {
  if (!others || (others.fragments.length === 0 && others.trigger === "auto")) return response;
  const hint = otherWorkspaceHint(others.fragments);
  return {
    ...response,
    other_workspaces: others.fragments.map(f => ({
      id        : f.id,
      workspace : f.workspace,
      content   : f.content,
      topic     : f.topic,
      type      : f.type,
      importance: f.importance,
      created_at: f.created_at,
      ...(f.similarity !== undefined ? { similarity: f.similarity } : {}),
      ...(f.pending_review === true ? { pending_review: true } : {}),
      ...(f.assertion_status && f.assertion_status !== "observed" ? { assertion_status: f.assertion_status } : {}),
      ...(args.includeKeyName === true && f.key_id !== undefined ? { key_id: f.key_id } : {}),
      ...recallWarningFields(f.metadata)
    })),
    _meta: { ...response._meta, hints: [...(response._meta?.hints ?? []), ...(hint ? [hint] : [])] }
  };
}
