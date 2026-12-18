/**
 * 작업 종류마다의 입력 검사, 대상 판정, 바뀐 뒤의 모습
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 *   move      파편을 다른 workspace로 옮긴다
 *   merge     키 하나의 workspace 전체를 다른 workspace로 합친다(닫힌 파편, 보존 정책 포함)
 *   trash     휴지통이나 보류함(hold)으로 옮긴다
 *   restore   휴지통과 보류함에서 꺼낸다. workspace를 정해 꺼낼 수도 있다
 *   purge     완전히 지운다. 되돌릴 수 없다
 *   transfer  다른 키로 옮기거나 복사한다
 *   unlink    파편 사이의 링크를 끊는다
 *
 * caps는 job.apply와 mem.bulk 말고도 필요한 능력이다. defaultExclusions가 참이면 앵커, 검토 대기, 자동 정리를 끈 범위의
 * 파편을 기본으로 뺀다.
 */

import { JobError }                          from "./job-store.js";
import { isWorkspaceName, WORKSPACE_MAX }    from "../../memory/workspaceName.js";

/** 옮길 workspace 이름을 검사한다. null은 전역(workspace 없음)이다. */
function workspaceParam(value, field) {
  if (value === null) return null;
  if (typeof value !== "string" || !isWorkspaceName(value.trim())) {
    throw new JobError("invalid_workspace", `${field} must be null (global) or a 1-${WORKSPACE_MAX} character workspace name`, 400, { field });
  }
  return value.trim();
}

/** 키 id를 검사한다. */
function keyParam(value, field) {
  if (typeof value !== "string" || value.trim() === "") throw new JobError("invalid_key", `${field} is required`, 400, { field });
  return value.trim();
}

/** 작업 종류 공통 선택 항목 */
function inclusion(params) {
  return {
    includeAnchors  : params.includeAnchors === true,
    includePending  : params.includePending === true,
    includeProtected: params.includeProtected === true
  };
}

export const JOB_KINDS = Object.freeze({
  move: {
    caps: ["mem.write"], undoable: true, defaultExclusions: true,
    normalize: (p) => ({ to: workspaceParam(p.to, "to"), ...inclusion(p) }),
    place    : (row, p) => ({ ...row, workspace: p.to, workspace_source: "admin" }),
    action   : "move"
  },
  merge: {
    caps: ["mem.merge"], undoable: true, defaultExclusions: false,
    normalize: (p) => {
      const out = {
        keyId: keyParam(p.keyId, "keyId"), from: workspaceParam(p.from, "from"), to: workspaceParam(p.to, "to"),
        createAlias: p.createAlias === true
      };
      if (out.from === null || out.to === null || out.from === out.to) {
        throw new JobError("invalid_workspace", "from and to must be different workspace names", 400, { field: "to" });
      }
      return out;
    },
    selection: (p) => ({ filter: { key_id: p.keyId, workspace_mode: "named", workspace: p.from, status: "all" } }),
    place    : (row, p) => ({ ...row, workspace: p.to, workspace_source: "admin" }),
    action   : "move"
  },
  trash: {
    caps: ["mem.delete.soft"], undoable: true, defaultExclusions: true,
    normalize: (p) => ({ hold: p.hold === true, ...inclusion(p) }),
    action   : "trash"
  },
  restore: {
    caps: ["mem.delete.soft"], undoable: true, defaultExclusions: false,
    normalize: (p) => (p.workspace === undefined ? {} : { workspace: workspaceParam(p.workspace, "workspace") }),
    place    : (row, p) => (Object.hasOwn(p, "workspace")
      ? { ...row, workspace: p.workspace, workspace_source: "admin" } : { ...row }),
    action   : "restore"
  },
  purge: {
    caps: ["mem.delete.hard"], undoable: false, defaultExclusions: true,
    normalize: (p) => ({ ...inclusion(p), ...(p.historyOfKey ? { historyOfKey: keyParam(p.historyOfKey, "historyOfKey") } : {}) }),
    action   : "purge"
  },
  transfer: {
    caps: ["key.manage", "mem.write"], undoable: true, defaultExclusions: true,
    normalize: (p) => ({
      toKey: keyParam(p.toKey, "toKey"), copy: p.copy === true, demoteAnchors: p.demoteAnchors === true,
      ...(p.workspace === undefined ? {} : { workspace: workspaceParam(p.workspace, "workspace") }), ...inclusion(p)
    }),
    place    : (row, p) => ({
      ...row, key_id: p.toKey,
      ...(Object.hasOwn(p, "workspace") ? { workspace: p.workspace, workspace_source: "admin" } : {}),
      ...(p.demoteAnchors ? { is_anchor: false } : {})
    }),
    action   : "transfer"
  },
  unlink: {
    caps: ["mem.write"], undoable: true, defaultExclusions: false, links: true,
    normalize: () => ({}),
    action   : "unlink"
  }
});

/**
 * @param {unknown} kind
 * @returns {typeof JOB_KINDS[keyof typeof JOB_KINDS]}
 */
export function jobKind(kind) {
  if (typeof kind !== "string" || !Object.hasOwn(JOB_KINDS, kind)) {
    throw new JobError("invalid_kind", `kind must be one of ${Object.keys(JOB_KINDS).join(", ")}`, 400, { field: "kind" });
  }
  return JOB_KINDS[kind];
}

/**
 * 항목 하나를 실행한 뒤의 스냅숏.
 *
 * @param {{ id: string, kind: string, params: object }} job
 * @param {{ action: string, before: object }} item
 * @param {{ now: string, purgeAfter: string, actor: string }} ctx
 * @returns {object}
 */
export function afterOf(job, { action, before }, { now, purgeAfter, actor }) {
  if (action === "close_duplicate") return { ...before, valid_to: now, trash: null };
  if (action === "trash") {
    const hold = job.params.hold === true;
    return {
      ...before, valid_to: before.valid_to ?? now,
      trash: {
        kind: hold ? "held" : "trash", job_id: job.id, trashed_by: actor, trashed_at: now, purge_after: hold ? null : purgeAfter,
        previous_valid_to: before.trash ? before.trash.previous_valid_to : before.valid_to
      }
    };
  }
  const kind  = JOB_KINDS[job.kind];
  const after = kind.place ? kind.place(before, job.params) : { ...before };
  if (action === "restore") return { ...after, valid_to: before.trash?.previous_valid_to ?? null, trash: null };
  return after;
}
