/**
 * 파편 편집 (PATCH /memory/fragments/:id)
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 본문은 { content?, topic?, type?, keywords?, importance?, is_anchor?, assertion_status?, revision?, dryRun? }이다.
 *
 *   dryRun    true이면 저장하지 않고 저장될 값, 쓰기 검사 경고, 근거 상태가 바뀔 파생 파편 수를 돌려준다
 *   revision  파편 상세가 준 판 번호. 그 뒤에 파편이 바뀌었으면 저장하지 않고 409(code=revision_conflict)와 지금 값을 돌려준다
 *
 * 앵커를 바꾸면 mem.write에 더해 mem.anchor 능력이 있어야 한다. workspace는 여러 파편 작업으로 옮긴다(admin-jobs.js).
 */

import { readJsonBody }      from "../utils.js";
import { logError }          from "../logger.js";
import { contentFingerprint } from "../logging/audit-event.js";
import { noteAdminAudit }    from "./admin-audit-actions.js";
import { adminPrincipalOf, decide, requireFullScope } from "./AdminAuthz.js";
import { amendRejection, rejectFragmentWrite } from "./fragment-write-rejection.js";
import { findTargetFragment, FRAGMENT_NOT_FOUND, getManager, respondWriteError } from "./fragment-target.js";

/** PATCH 본문에서 감사할 필드 이름 */
const FRAGMENT_PATCH_FIELDS = Object.freeze(["content", "topic", "type", "keywords", "importance", "is_anchor", "assertion_status"]);

/**
 * 파편 갱신의 감사 detail. 보낸 필드 이름, 본문 지문, 앵커와 단언 상태 값을 담는다.
 *
 * @param {object|null} body
 * @returns {object}
 */
export function fragmentPatchAuditDetail(body) {
  const changed = FRAGMENT_PATCH_FIELDS.filter((f) => body?.[f] !== undefined);
  const fp      = contentFingerprint(body?.content);
  return {
    changed,
    contentSha256  : fp?.sha256,
    contentLength  : fp?.length,
    isAnchor       : typeof body?.is_anchor === "boolean" ? body.is_anchor : undefined,
    assertionStatus: typeof body?.assertion_status === "string" ? body.assertion_status : undefined
  };
}

/** 판 번호가 다를 때의 거절. 화면이 견줄 수 있게 지금 값을 함께 돌려준다. */
async function rejectRevision(res, url, fragId, mgr) {
  const latest = await findTargetFragment(url, fragId);
  const { current } = await mgr.fragmentHistory({ id: fragId, allWorkspaces: true, _isMaster: true, includePeerAgents: true });
  return rejectFragmentWrite(res, 409, "PATCH", fragId, {
    error: "Fragment was changed after it was read", code: "revision_conflict",
    current: current ? { ...current, revision: latest?.revision ?? null } : null
  });
}

/**
 * PATCH /memory/fragments/:id. 키 인자가 고른 범위에 없는 파편은 404다.
 *
 * @returns {Promise<boolean>}
 */
export async function handleFragmentPatch(req, res, url, fragId) {
  if (!requireFullScope(req, res)) return true;
  try {
    const body = (await readJsonBody(req)) ?? {};
    if (body.is_anchor !== undefined && !decide(adminPrincipalOf(req), "mem.anchor").allowed) {
      return rejectFragmentWrite(res, 403, "PATCH", fragId, { error: "capability required: mem.anchor", code: "forbidden", capability: "mem.anchor" });
    }
    const target = await findTargetFragment(url, fragId);
    if (!target) return rejectFragmentWrite(res, 404, "PATCH", fragId, FRAGMENT_NOT_FOUND);

    const mgr = await getManager();
    if (body.revision !== undefined && body.revision !== target.revision) return await rejectRevision(res, url, fragId, mgr);
    const result = await mgr.amend({
      id             : fragId,
      content        : body.content,
      topic          : body.topic,
      type           : body.type,
      keywords       : body.keywords,
      importance     : body.importance,
      isAnchor       : body.is_anchor,
      assertionStatus: body.assertion_status,
      agentId        : target.agent_id,
      ...(body.dryRun === true ? { dryRun: true } : {}),
      ...(body.revision !== undefined ? { _expectedRevision: body.revision } : {}),
      _isMaster      : true
    });

    if (result?.dryRun === true) {
      noteAdminAudit(res, { detail: { ...fragmentPatchAuditDetail(body), dryRun: true } });
      res.statusCode = 200;
      res.end(JSON.stringify({ ...result, revision: target.revision }));
      return true;
    }
    if (result?.code === "revision_conflict") return await rejectRevision(res, url, fragId, mgr);
    if (!result || result.updated === false) {
      const { status, body: rejection } = amendRejection(result);
      return rejectFragmentWrite(res, status, "PATCH", fragId, rejection);
    }

    noteAdminAudit(res, { detail: fragmentPatchAuditDetail(body) });
    res.statusCode = 200;
    res.end(JSON.stringify(result));
  } catch (err) {
    logError("[Admin] PATCH /memory/fragments/:id error:", err);
    respondWriteError(res, err);
  }
  return true;
}
