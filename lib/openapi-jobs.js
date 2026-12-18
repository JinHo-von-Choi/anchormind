/**
 * OpenAPI 문서의 여러 파편 작업과 workspace 정리 관리 경로
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * lib/admin/admin-jobs.js의 라우트를 OpenAPI 경로 객체로 만든다.
 * lib/openapi.js가 관리 경로에 합친다.
 */

/** 작업 종류(lib/admin/jobs/job-kinds.js의 JOB_KINDS) */
const JOB_KIND_NAMES = ["move", "merge", "trash", "restore", "purge", "transfer", "unlink"];

const query = (name, schema, description) => ({ name, in: "query", required: false, schema, ...(description ? { description } : {}) });
const idParam = { name: "id", in: "path", required: true, schema: { type: "string" } };
const json    = (properties, required = []) => ({
  required: required.length > 0,
  content : { "application/json": { schema: { type: "object", properties, ...(required.length > 0 ? { required } : {}) } } }
});

const JOB_ERRORS = {
  400: { description: "잘못된 본문이나 확인 값(code)" },
  403: { description: "작업 종류에 필요한 능력이 없다(capability)" },
  404: { description: "작업이 없다" },
  409: { description: "지금 상태에서 할 수 없다(status, blockers)" }
};

/**
 * @param {string} b - 관리 API 기준 경로
 * @param {{bearerAuth: Array}} bearer - 보안 요구 객체
 * @returns {Object}
 */
export function buildAdminJobPaths(b, bearer) {
  const get    = (summary, operationId, parameters, description) => ({
    get: { summary, operationId, security: [bearer], parameters, responses: { 200: { description }, 400: { description: "잘못된 질의(field)" } } }
  });
  const change = (summary, operationId, requestBody) => ({
    post: {
      summary, operationId, security: [bearer], parameters: [idParam], ...(requestBody ? { requestBody } : {}),
      responses: { 202: { description: "받아들인 작업. 진행은 GET /memory/jobs/{id}로 확인한다" }, ...JOB_ERRORS }
    }
  });
  const page = [query("limit", { type: "integer", minimum: 1, maximum: 200 }), query("offset", { type: "integer", minimum: 0 })];
  return {
    [`${b}/memory/jobs/preview`]: {
      post: {
        summary    : "여러 파편 작업의 미리보기",
        operationId: "adminPreviewJob",
        security   : [bearer],
        requestBody: json({
          kind     : { type: "string", enum: JOB_KIND_NAMES },
          params   : { type: "object", description: "작업 종류별 값" },
          selection: { type: "object", description: "{ ids: [...] } 또는 { filter: {...} }" }
        }, ["kind"]),
        responses  : { 201: { description: "미리보기 작업(id, planned, summary)" }, ...JOB_ERRORS }
      }
    },
    [`${b}/memory/jobs`]: get("작업 목록(최근 순)", "adminListJobs",
      [query("status", { type: "string" }), query("key_id", { type: "string" }), page[0]], "작업 목록"),
    [`${b}/memory/jobs/{id}`]         : get("작업 하나와 진행 수", "adminGetJob", [idParam], "작업"),
    [`${b}/memory/jobs/{id}/items`]   : get("작업의 파편별 결과", "adminListJobItems", [idParam, query("state", { type: "string" }), ...page], "파편별 결과"),
    [`${b}/memory/jobs/{id}/apply`]   : change("미리보기한 작업 실행", "adminApplyJob", json({
      confirmCount: { type: "integer", description: "100개를 넘는 작업과 영구 삭제에서 planned와 같은 값" },
      confirmName : { type: "string", description: "다른 키로 옮길 때 대상 키 이름" }
    })),
    [`${b}/memory/jobs/{id}/pause`]   : change("작업 멈추기", "adminPauseJob"),
    [`${b}/memory/jobs/{id}/resume`]  : change("작업 이어서 실행", "adminResumeJob"),
    [`${b}/memory/jobs/{id}/rollback`]: change("작업 되돌리기", "adminRollbackJob"),
    [`${b}/memory/cross-links`]       : get("서로 다른 workspace의 파편을 잇는 링크", "adminListCrossLinks",
      [query("key_id", { type: "string" }), query("workspace", { type: "string" }), ...page], "링크와 전체 수"),
    [`${b}/memory/orphaned-keys`]     : get("키 표에 없는 키의 파편 수", "adminListOrphanedKeys", [], "키별 파편 수"),
    [`${b}/keys/{id}/workspaces`]     : get("키의 workspace별 파편 수와 상태", "adminListKeyWorkspaces", [idParam], "workspace 목록과 별칭"),
    [`${b}/keys/{id}/workspace-moves`]: get("옮길 workspace 추천", "adminSuggestWorkspaceMoves",
      [idParam, query("from", { type: "string" }, "비우면 전역 파편")], "추천 목록"),
    [`${b}/keys/{id}/memory-usage`]   : get("키에 저장된 기억의 수", "adminKeyMemoryUsage", [idParam], "파편, 재통합 이력, 작업 수")
  };
}
