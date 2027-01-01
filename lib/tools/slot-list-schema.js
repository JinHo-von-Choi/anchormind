/**
 * slot_list 도구 정의
 *
 * 작성자: 최진호
 * 작성일: 2026-12-06
 */

import { TOOL_HEAD }     from "./tool-head.js";
import { COMMON_PARAMS } from "./memory-schemas.js";

export const slotListDefinition = {
  ...TOOL_HEAD.slot_list,
  description: "호출 범위에 저장된 slot 목록을 돌려준다. remember의 slot(\"주체.속성\")은 값이 바뀌는 사실의 자리이고, " +
                 "이 도구로 어떤 slot이 있는지와 각 slot의 현재 값 파편 id를 확인한다. 항목은 slot 이름과 층(key, workspace, agentId)마다 하나다. " +
                 "currentId는 열린 값 가운데 가장 늦게 저장된 파편이고, pastCount는 대체된 지난 값 개수, openCount는 열린 값 개수다. " +
                 "split=true면 같은 이름의 slot이 여러 층에 따로 열려 있다. 현재 값의 내용은 recall(slot=...)이나 fragment_history(id=currentId)로 읽는다. " +
                 "응답은 { slots: [...], nextCursor } 구조이고, nextCursor가 있으면 cursor로 넘겨 다음 쪽을 읽는다.",
  inputSchema: {
    type      : "object",
    properties: {
      prefix: {
        type       : "string",
        maxLength  : 128,
        description: "이 문자열로 시작하는 slot만 돌려준다. 대소문자를 가리지 않는다.",
        examples   : ["user.", "project.memento"]
      },
      workspace: {
        type       : "string",
        description: "조회할 workspace. 이 workspace와 전역(workspace 없음) slot을 함께 돌려준다. 생략 시 세션 workspace, key 기본 workspace 순으로 쓰고 없으면 전역만 조회한다."
      },
      agentId: COMMON_PARAMS.agentId,
      limit: {
        type       : "integer",
        minimum    : 1,
        maximum    : 500,
        description: "한 번에 돌려줄 항목 수. 기본 100, 최대 500.",
        examples   : [100]
      },
      cursor: {
        type       : "string",
        description: "직전 응답의 nextCursor. 생략하면 처음부터 읽는다."
      }
    }
  }
};
