/**
 * context 응답의 안내 후보
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 해결 표시가 없는 에러 기억과 빈 결과를 알린다. 에러 기억은 이 키가 고칠 수 있는 것만 id와 함께 알린다. 실을 안내를
 * 고르는 일은 lib/tools/guidance.js가 한다.
 */

import { DROP, placeholder } from "../../tools/placeholder.js";

/** 안내에 적는 에러 기억 수 */
const ERRORS_MAX = 5;

/** 해결 표시가 있는 error인가. resolution_status=resolved와 reflect의 [해결됨] 접두사(예전 기록은 상태가 비어 있다)를 모두 본다. */
const isResolvedError = f => f.resolution_status === "resolved" || String(f.content ?? "").startsWith("[해결됨]");

/** 소유 키를 확인한 파편 가운데 이 키의 것. 소유 키가 실리지 않은 파편은 고칠 수 있는지 알 수 없어 뺀다. */
const isOwn = (f, keyId) => Object.hasOwn(f, "key_id") && (f.key_id ?? null) === keyId;

function activeErrors(errors) {
  const ids = errors.slice(0, ERRORS_MAX).map(f => f.id);
  return {
    signal    : "active_errors",
    suggestion: `해결 표시가 없는 에러 기억이 있습니다: ${ids.join(", ")}. 해결된 것을 확인했으면 amend로 해결 상태와 해결 방법을 넣으세요. ` +
                "해결되지 않았거나 확인하지 못했으면 그대로 두세요.",
    example   : {
      tool     : "amend",
      arguments: {
        id              : ids.length === 1 ? ids[0] : placeholder("해결된 에러 기억의 id"),
        resolutionStatus: "resolved",
        outcome         : placeholder("해결한 방법")
      }
    },
    targets   : ids,
    basis     : { unresolved: errors.length }
  };
}

function emptyContext(mode, types) {
  const base = { signal: "empty_context", basis: { mode, types: types ?? null } };
  if (mode === "global_only") {
    return {
      ...base,
      suggestion: "workspace를 넣지 않아 전역 기억에서만 찾았고, 불러온 기억이 없습니다. 프로젝트의 기억을 불러오려면 workspace를 넣으세요.",
      resend    : { workspace: placeholder("프로젝트 이름") }
    };
  }
  if (types?.length > 0) {
    return { ...base, suggestion: `types(${types.join(", ")})에 맞는 기억이 없습니다. types를 빼면 다른 유형도 불러옵니다.`, resend: { types: DROP } };
  }
  return { ...base, suggestion: "이 workspace에서 불러온 기억이 없습니다. 예전에 다른 이름으로 저장한 프로젝트면 그 이름을 workspace에 넣으세요." };
}

/**
 * @param {{ anchor?: object[], core?: object[], learning?: object[], working?: object[] }} sections 응답에 실은 파편
 * @param {{ mode?: string, keyId?: string|null, types?: string[] }} request
 * @returns {object[]}
 */
export function contextHints({ anchor = [], core = [], learning = [], working = [] }, { mode, keyId = null, types }) {
  const stored = [...anchor, ...core, ...learning];
  const errors = stored.filter(f => f.type === "error" && f.id && !isResolvedError(f) && isOwn(f, keyId));
  if (errors.length > 0) return [activeErrors(errors)];
  return stored.length + working.length === 0 ? [emptyContext(mode, types)] : [];
}
