/**
 * fragment_history 도구 정의
 *
 * 작성자: 최진호
 * 작성일: 2026-12-06
 */

import { TOOL_HEAD }     from "./tool-head.js";
import { COMMON_PARAMS } from "./memory-schemas.js";

export const fragmentHistoryDefinition = {
  ...TOOL_HEAD.fragment_history,
  description: "파편의 전체 변경 이력 조회. amend로 수정된 이전 버전과 superseded_by 체인을 반환한다. " +
                 "assertionStatus 변경 이력과 각 버전의 content 스냅샷도 포함된다. " +
                 "응답은 { current: fragment, history: [{ version, changed_at, diff }] } 구조다.",
  inputSchema: {
    type      : "object",
    properties: {
      id: {
        type       : "string",
        description: "조회할 파편 ID (필수). recall 응답의 id 필드 값을 사용한다.",
        examples   : ["frag-abc123", "frag-def456"]
      },
      agentId: COMMON_PARAMS.agentId,
      includePeerAgents: {
        type       : "boolean",
        description: "master key 전용. true 시 같은 key/workspace 스코프의 다른 agentId 이력도 조회한다. 일반 API key 요청은 권한 오류. 기본 false.",
        examples   : [false, true]
      },
      workspace: {
        type       : "string",
        description: "현재 파편, 버전, superseded chain에 함께 적용할 workspace 범위. 생략 시 key 기본 workspace, 없으면 전역(NULL)만 조회한다."
      },
      allWorkspaces: {
        type       : "boolean",
        description: "master key 전용. true 시 모든 workspace에서 현재 파편, 버전, superseded chain을 조회한다. agent/key 범위는 유지한다. 기본 false.",
        examples   : [false, true]
      }
    },
    required: ["id"]
  }
};
