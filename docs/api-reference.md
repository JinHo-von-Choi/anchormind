# API 레퍼런스

[English](api-reference.en.md)

MCP 도구와 HTTP 엔드포인트, 관리 API의 인자와 응답을 찾아보는 곳이다. 환경 변수의 뜻과 기본값은 [설정](configuration.md), 버전이 바뀔 때 지키는 호환 규칙은 [버전 정책](api-versioning.md)에 있다.

## 연결과 인증

MCP 클라이언트는 `/mcp`로 JSON-RPC 요청을 보낸다.

1. `POST /mcp`로 `initialize`를 보낸다. 응답의 `MCP-Session-Id` 헤더가 세션 ID다.
2. 이후 요청에는 `Authorization: Bearer <키>`와 `MCP-Session-Id`를 함께 보낸다.
3. 연결을 끝낼 때 `DELETE /mcp`를 보낸다.

키는 두 가지다.

| 키 | 만드는 곳 | 할 수 있는 일 |
|-|-|-|
| 마스터 키 | 환경 변수 `MEMENTO_ACCESS_KEY` | 모든 도구와 관리 API |
| API 키(`mmcp_...`) | 관리 콘솔이나 [관리 API](#api-키) | 키의 `permissions`와 `allowed_workspaces`가 허용하는 도구 |

`Authorization` 헤더를 넣을 수 없는 클라이언트는 `memento-access-key` 헤더나 `initialize`의 `params.accessKey`로 키를 보낸다. 브라우저 로그인을 쓰는 클라이언트는 [OAuth](#oauth-20)로 연결한다.

인증 없이 요청하면 401과 함께 `WWW-Authenticate: Bearer resource_metadata="<주소>"` 헤더가 온다. OAuth 클라이언트는 이 주소에서 로그인할 곳을 찾는다.

### 프로토콜 버전

서버가 지원하는 MCP 버전은 네 가지다.

| 버전 | 추가된 것 |
|-|-|
| `2025-11-25` | Tasks 추상화, 장기 실행 작업 |
| `2025-06-18` | 구조화된 도구 출력, 서버 주도 상호작용 |
| `2025-03-26` | OAuth 2.1, Streamable HTTP |
| `2024-11-05` | 첫 버전, Legacy SSE |

클라이언트가 `initialize`에서 보낸 버전이 목록에 있으면 그 버전을 쓴다. 없으면 그보다 오래된 버전 중 가장 새것을, 그런 버전도 없으면 `2024-11-05`를 쓴다.

## HTTP 엔드포인트

관리 API(`/v1/internal/model/nothing/...`)는 [따로](#관리-api) 있다.

| 메서드 | 경로 | 하는 일 |
|-|-|-|
| POST | /mcp | JSON-RPC 요청을 받는다. `initialize`가 아니면 `MCP-Session-Id` 헤더가 필요하다 |
| GET | /mcp | 서버가 클라이언트로 보내는 SSE 스트림을 연다 |
| DELETE | /mcp | 세션을 끝낸다 |
| GET | /sse | Legacy SSE 세션을 연다 |
| POST | /message?sessionId= | Legacy SSE 세션에 JSON-RPC 요청을 보낸다. 응답은 SSE 스트림으로 온다 |
| POST | /session/rotate | 세션 ID를 새로 발급한다. [세션 ID 교체](#post-sessionrotate) |
| GET | /health | 서버와 DB, Redis의 상태 |
| GET | /health/live | 프로세스가 살아 있으면 200 |
| GET | /health/ready | 요청을 처리할 수 있으면 200, 아니면 503 |
| GET | /metrics | Prometheus 지표. 마스터 키가 설정되어 있으면 마스터 키로 인증한다 |
| GET | /openapi.json | OpenAPI 3.1.0 명세. `ENABLE_OPENAPI=true`일 때만 켜지고 아니면 404 |
| GET, HEAD | /.well-known/oauth-authorization-server | OAuth 인가 서버 메타데이터 |
| GET, HEAD | /.well-known/oauth-protected-resource | OAuth 보호 리소스 메타데이터 |
| GET, POST | /authorize | OAuth 인가와 동의 화면 |
| POST | /token | OAuth 토큰 발급과 갱신 |
| POST | /register | OAuth 클라이언트 등록 |
| POST | /hooks/{client}/{event} | 코딩 에이전트의 훅 요청을 받는다. [훅 연결](getting-started/hooks.md) |

- `/sse`는 `Authorization` 헤더로 인증한다. `MEMENTO_SSE_QUERY_KEY=allow`로 두면 `/sse?accessKey=<마스터 키>`도 받는다. 주소에 넣은 키는 프록시 접근 로그에 남으므로 기본값은 `deny`(401)다.
- SSE 스트림에는 25초마다 `: ping`이 온다. 10번 연속으로 보내지 못하면 서버가 세션을 닫는다. 간격은 `SSE_HEARTBEAT_INTERVAL_MS`로 바꾼다.
- `/openapi.json`은 인증이 필요하다. 마스터 키로 부르면 관리 API까지 모두, API 키로 부르면 그 키가 쓸 수 있는 도구만 나온다.
- `/hooks/{client}/{event}`의 `client`는 `claude-code`나 `codex`, `event`는 `SessionStart`, `Stop`, `SessionEnd`다. `SessionStart`는 200과 함께 주입할 기억을 `hookSpecificOutput.additionalContext`로 돌려준다. 나머지 둘은 세션 요약을 대기열에 넣고 202를 돌려준다. `MEMENTO_HOOK_ENDPOINTS=off`면 404다.

### 상태 확인

| 경로 | 인증 | 응답 |
|-|-|-|
| `/health` | 선택 | 인증이 없으면 `status`와 `timestamp`만, 마스터 키로 부르면 서비스와 워커의 상태까지 나온다 |
| `/health/live` | 없음 | 항상 200 `{status: "alive", uptime}`. DB와 Redis는 보지 않는다 |
| `/health/ready` | 없음 | 200 `{status: "ready"}` 또는 503 `{status: "not_ready", reason}` |

`/health`는 PostgreSQL에 연결하지 못하면 503이다. Redis에 연결하지 못하면 200과 `degraded`로 답한다. 캐시와 작업 기억만 멈추고 저장과 검색은 계속되기 때문이다. `REDIS_ENABLED=false`로 끈 Redis는 `disabled`로 나오고 정상으로 본다.

`/health/ready`는 DB가 `MEMENTO_HEALTH_READY_DB_TIMEOUT_MS`(기본 2000) 안에 답하는지 본다. `reason`은 `db_timeout` 또는 `db_error`다.

## 요청 한도

| 한도 | 걸리는 곳 | 넘으면 |
|-|-|-|
| IP별 분당 요청 수(`RATE_LIMIT_PER_IP`, 기본 30) | `/sse`, `/token`, `/register`, `/authorize`, `initialize`가 함께 쓴다 | 429와 `Retry-After` |
| 시간당 OAuth 클라이언트 등록 수(`MEMENTO_DCR_MAX_PER_HOUR`, 기본 100, 0은 상한 없음) | `/register`. API 키를 함께 보낸 등록과 아닌 등록을 따로 센다 | 429 `too_many_requests`와 `Retry-After` |
| 세션 ID 교체 횟수(`MEMENTO_ROTATE_RATE_LIMIT_PER_MIN`, 기본 분당 5) | `/session/rotate` | 429와 `Retry-After` |
| 키의 일일 호출 수(`daily_limit`) | API 키로 보낸 요청 | 401 |
| 키나 그룹의 파편 수(`fragment_limit`) | 저장 도구 | `fragment_limit_exceeded` |

파편 수 상한이 있는 키로 도구를 호출하면 남은 양이 응답 헤더로 온다. 사용량은 10초 동안 캐시한 값이다. 상한이 없는 키와 마스터 키에는 이 헤더가 없다.

| 헤더 | 값 |
|-|-|
| `X-RateLimit-Limit` | 저장할 수 있는 파편 수 |
| `X-RateLimit-Remaining` | 더 저장할 수 있는 파편 수 |
| `X-RateLimit-Resource` | 항상 `fragments` |

## 세션

### 세션 재사용

`MCP-Session-Id` 없이 다시 연결해도 같은 키를 보내면 쓰던 세션으로 이어진다. `X-Memento-Workspace` 헤더를 보내는 클라이언트는 헤더 값마다 세션이 따로 있다. 작업 폴더를 알려 주는(`roots`) 클라이언트는 다시 연결할 때마다 새 세션을 받는다.

### 세션 workspace

`workspace`를 넣지 않은 호출은 세션 workspace를 쓴다. 세션 workspace도 없으면 키의 `default_workspace`를 쓴다. 모든 프로젝트에서 볼 기억을 저장하려면 `workspace`에 빈 문자열을 보낸다.

세션 workspace는 다음 가운데 먼저 정해진 값이다.

1. `initialize` 요청의 `X-Memento-Workspace` 헤더. 한글처럼 ASCII가 아닌 값은 퍼센트 인코딩으로 보낸다.
2. 클라이언트가 `roots` 기능을 알렸을 때 서버가 물어본 첫 폴더. `GET /mcp` 스트림이 열려 있어야 한다.
3. 세션에서 처음으로 `workspace`를 넣어 성공한 호출의 값.

작업할 프로젝트를 바꿀 때는 `context(workspace=...)`를 부른다. 세션 workspace가 그 값으로 바뀐다.

- 여러 클라이언트가 같은 키로 세션 하나를 함께 쓰면 첫 호출과 `context`의 값이 세션에 적용되지 않는다. 이때는 호출마다 `workspace`를 넣거나 헤더를 보낸다.
- 세션과 다른 workspace를 넣은 호출은 넣은 값으로 처리하고 `_meta.warnings`에 `workspace_switched`가 나온다.
- 홈이나 임시 폴더처럼 프로젝트가 아닌 경로를 보내면 세션 workspace나 키 기본값을 대신 쓰고 `workspace_not_project`가 나온다. 둘 다 없으면 보낸 이름을 그대로 쓴다. 프로젝트가 아닌 경로는 `MEMENTO_WORKSPACE_REJECT_PATTERNS`로 더 지정한다.
- `MEMENTO_SESSION_WORKSPACE=off`면 세션 workspace를 쓰지 않는다.

### 장비 이름

`X-Memento-Device` 헤더로 보낸 장비 이름은 저장하는 파편에 기록된다. 다른 장비에서 저장한 `fact`를 recall로 받으면 `device_warning`이 붙는다. CLI와 훅은 호스트 이름을 자동으로 보낸다.

### 세션이 끊기는 경우

| 상황 | 응답 | 설정 |
|-|-|-|
| 요청에 키가 없거나 키가 틀렸다 | 401과 `WWW-Authenticate` | `MEMENTO_SESSION_CREDENTIAL_CHECK` |
| 다른 키로 만든 세션이다 | 403 | `MEMENTO_SESSION_CREDENTIAL_CHECK` |
| 키를 끄거나 지웠다 | 404 `Session not found`(JSON-RPC `-32000`) | `MEMENTO_SESSION_KEY_RECHECK_MS`(기본 30000) |
| 세션 ID를 주소에 넣었다 | 400 | `MEMENTO_SESSION_ID_POLICY` |
| 없는 세션 ID이고 UUID 형식이 아니다 | 404 | `MEMENTO_SESSION_ID_POLICY` |
| 키 저장소를 읽지 못해 인증을 판정하지 못했다 | 401 또는 503과 `Retry-After: 10` | `MEMENTO_AUTH_STORE_UNAVAILABLE_STATUS` |

키의 상태와 권한, 기본 workspace, 그룹은 `MEMENTO_SESSION_KEY_RECHECK_MS`마다 다시 읽으므로 바꾼 내용이 열린 세션에도 적용된다. 이 값을 `0`으로 두면 그룹 권한은 세션을 만들 때의 값에 머물고, 다른 멤버의 파편을 `amend`하거나 `forget`할 수 없다.

파편의 `session_id`는 `<세션 ID>#<순번>` 모양일 수 있다. 세션이 오래 쉬거나 길어지면 서버가 구간을 나누고 앞 구간을 자동으로 reflect하기 때문이다(`MEMENTO_SESSION_SEGMENT`).

### POST /session/rotate

세션 ID가 새어 나간 것 같을 때 연결 상태는 그대로 두고 ID만 바꾼다. 도구로 바꾸려면 [`session_rotate`](#mcp-도구-session_rotate)를 쓴다.

```http
POST /session/rotate HTTP/1.1
Authorization: Bearer <API 키 또는 마스터 키>
Mcp-Session-Id: <바꿀 세션 ID>
Content-Type: application/json

{ "reason": "suspected_leak" }
```

```json
{
  "oldSessionId": "aabbcc11-...-8899ddee",
  "newSessionId": "ffeedd22-...-3344ccbb",
  "expiresAt": 1776774896789,
  "reason": "suspected_leak"
}
```

`reason`은 감사 기록에 남는 256자 이하의 글이고 생략하면 `explicit_rotate`다.

| 상태 | 이유 |
|-|-|
| 400 | `Mcp-Session-Id` 헤더가 없다 |
| 401 | 키가 없거나 틀렸다. 또는 세션이 만료됐다 |
| 403 | 허용하지 않은 `Origin`이거나 다른 키의 세션이다 |
| 404 | 없는 세션이다 |
| 429 | 분당 횟수를 넘었다 |
| 503 | 새 세션을 저장하지 못했다 |

`Origin` 헤더가 없는 요청은 서버와 같은 장비에서 보냈을 때만 받는다. `Origin`이 있으면 localhost는 항상 허용한다. 그 밖의 출처는 `ALLOWED_ORIGINS`와 `ADMIN_ALLOWED_ORIGINS`를 모두 비워 두었거나 둘 중 하나에 들어 있을 때 허용한다.

결과는 `mcp_session_rotation_total{outcome}`(`rotated`, `not_found`, `expired`, `forbidden`, `unavailable`, `error`), 횟수 초과는 `mcp_rotate_rate_limited_total` 지표로 센다.

## 도구 권한

도구마다 필요한 권한이 정해져 있다. 마스터 키는 모든 도구를 부른다. API 키는 `permissions`에 있는 권한의 도구만 부른다.

| 권한 | 도구 |
|-|-|
| `read` | recall, context, graph_explore, fragment_history, slot_list, reconstruct_history, search_traces, batch_status, get_skill_guide, session_rotate |
| `write` | remember, batch_remember, amend, forget, link, unlink, reflect, tool_feedback |
| 마스터 전용 | memory_stats, memory_consolidate, check_update, apply_update |

권한이 없는 도구를 부르면 JSON-RPC 오류 `-32001`과 이유가 온다. 마스터 전용 도구는 API 키의 `tools/list`에 나오지 않는다.

키에 `allowed_workspaces`가 있으면 읽기 도구와 `resources/read`는 그 workspace와 전역 파편만 읽는다. 목록 밖의 workspace를 요청하면 `-32001`로 거부하고, 읽을 수 있는 workspace와 고친 호출의 예를 알려 준다. `MEMENTO_WORKSPACE_READ_AUTHZ=warn`이면 거부하지 않고 `memento_workspace_read_authz_total{outcome="would_deny"}` 지표와 경고 로그만 남긴다.

읽을 수 없는 다른 키의 파편을 `amend`나 `link`로 가리키면 `Fragment not found or no permission`이 온다. `forget`은 없는 파편과 똑같이 `deleted: 0`을 돌려준다. 그래서 그 파편이 있는지 없는지는 드러나지 않는다.

`agentId`에 `system`이나 `admin`은 서버 내부용이라 API 키로는 쓸 수 없다(`-32001`). `MEMENTO_RESERVED_AGENT_IDS=warn`이면 경고만 남긴다.

### Mode preset

세션에서 `tools/list`에 보일 도구를 줄인다. 검색만 하는 에이전트에 저장 도구를 숨기는 식으로 쓴다.

| Preset | 쓰는 곳 | 빠지는 도구 |
|-|-|-|
| `recall-only` | 검색 전용 에이전트 | remember, batch_remember, amend, forget, link, unlink, reflect, memory_consolidate |
| `write-only` | 데이터 수집 | recall, context, reconstruct_history, graph_explore, fragment_history, slot_list, search_traces, memory_stats |
| `onboarding` | 처음 쓰는 사용자 | 없음. `get_skill_guide`가 초심자용 안내문을 돌려준다 |
| `audit` | 감사. 마스터 키만 쓸 수 있다 | remember, batch_remember, amend, forget, link, unlink, reflect |

지정하는 방법은 세 가지다.

- `X-Memento-Mode: recall-only` 헤더
- `initialize`의 `params.mode`
- 키의 `default_mode`([키 정책](#patch-v1internalmodelnothingkeysidpolicy))

Preset은 목록에서 숨기기만 한다. 숨긴 도구도 이름을 알면 부를 수 있으므로, 쓰기를 막으려면 키 권한을 `read`로 둔다.

API 키로 `audit`을 요청하면 세션을 만들지 않고 403과 `-32001`로 거부한다. `MEMENTO_WORKSPACE_READ_AUTHZ=warn`이면 preset을 무시하고 전체 도구를 보여 준다.

## 도구 목록과 호출

### tools/list

항목마다 `name`, `title`, `annotations`, `description`, `inputSchema`가 있다. `recall`, `context`, `remember`가 앞에 오고 나머지는 이름순이다. `annotations`는 MCP 표준 힌트이고, 클라이언트는 이 값으로 실행 전에 사용자에게 물을지 정한다.

| 도구 | readOnlyHint | destructiveHint | idempotentHint | openWorldHint |
|-|-|-|-|-|
| `recall` | Y | N | Y | N |
| `context` | Y | N | Y | N |
| `remember` | N | N | N | N |
| `amend` | N | Y | N | N |
| `apply_update` | N | Y | N | Y |
| `batch_remember` | N | N | N | N |
| `batch_status` | Y | N | Y | N |
| `check_update` | Y | N | Y | Y |
| `forget` | N | Y | Y | N |
| `fragment_history` | Y | N | Y | N |
| `get_skill_guide` | Y | N | Y | N |
| `graph_explore` | Y | N | Y | N |
| `link` | N | N | Y | N |
| `memory_consolidate` | N | Y | N | N |
| `memory_stats` | Y | N | Y | N |
| `reconstruct_history` | Y | N | Y | N |
| `reflect` | N | N | N | N |
| `search_traces` | Y | N | Y | N |
| `session_rotate` | N | N | N | N |
| `slot_list` | Y | N | Y | N |
| `tool_feedback` | N | N | N | N |
| `unlink` | N | Y | Y | N |

- `recall`은 기억의 내용을 바꾸지 않지만 접근 횟수와 접근 시각, 검색 기록을 남긴다.
- `remember`와 `batch_remember`는 `supersedes`를 넣었을 때만 기존 파편을 닫는다. 닫힌 파편은 `amend`로 고칠 수 없다.
- `openWorldHint`가 `Y`인 두 도구는 서버 밖의 저장소에 접속한다.

### 인자가 틀렸을 때

서버는 인자의 타입과 허용 값, 길이, 필수 여부, 모르는 이름을 확인한다. 맞지 않으면 실행하지 않고 고치는 법을 `isError: true`인 도구 결과로 돌려준다.

```json
{
  "success": false,
  "code": "INVALID_ARGUMENT",
  "error": "content length 398 exceeds the stored limit 300",
  "problems": [{ "param": "content", "rule": "content_too_long", "limit": 300, "actual": 398 }],
  "fix": "본문은 300자까지 저장합니다(보낸 본문 398자). 다음 가운데 하나로 다시 보내세요.\n- 98자 이상 줄이기\n- 사실별로 나눠 batch_remember로 보내기\n- 작업 경과라면 type=\"episode\"로 보내기(1000자까지)",
  "example": { "tool": "remember", "arguments": { "content": "...", "topic": "...", "type": "fact" } },
  "retryable": true
}
```

| 필드 | 설명 |
|-|-|
| `code` | `INVALID_ARGUMENT`(형식, 길이, workspace 누락) 또는 `SYMBOLIC_POLICY_VIOLATION`(정책 규칙, 민감 정보, 앵커 권한) |
| `problems` | 걸린 인자와 규칙. 여럿이면 모두 나온다 |
| `violations` | 정책 때문에 거부했을 때 걸린 정책 이름 |
| `fix` | 고치는 법 |
| `example` | 고친 호출의 예 |
| `retryable` | 고쳐서 다시 부를 수 있는지. 같은 세션에서 같은 인자가 세 번째 거부되면 `false`다 |

- `batch_remember`와 `reflect`는 문제가 있는 항목만 거부하고 나머지를 저장한다. 거부한 항목에도 같은 필드가 붙는다.
- `MEMENTO_TOOL_ARGS_VALIDATION=warn`이면 경고 로그만 남기고 호출을 진행한다. `MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN=true`면 모르는 이름이 있어도 실행하고, 쓰지 않은 이름을 `_meta.ignored_args`로 알려 준다. 허용 값이 아닌 `origin`은 두 설정과 관계없이 거부한다.
- `MEMENTO_INPUT_ERROR_FORMAT=protocol`이면 같은 오류를 JSON-RPC 오류 `-32602`로 보낸다. 정책 거부는 `-32003`이다.
- 없는 도구, 인증, 권한 오류는 항상 JSON-RPC 오류로 온다.
- 서버 내부 오류는 `Internal error`로만 나오고 자세한 내용은 서버 로그에 남는다.

뜻이 하나뿐인 인자는 고쳐서 받고, 고친 내용을 `_meta.corrected_args`(`from`, `to`, `rule`)로 알려 준다. `recall`의 `types`에 값이 하나일 때의 `type`, 대소문자나 밑줄만 다른 이름, JSON 문자열로 보낸 배열, `"true"`나 `"5"`처럼 문자열로 보낸 불리언과 숫자가 그렇다. 별칭과 정식 이름의 값이 서로 다르면 거부한다.

### 같은 요청을 다시 보낼 때

응답을 받지 못해 다시 보낼 수 있는 쓰기에는 `idempotencyKey`(128자 이하)를 넣는다. 같은 키로 다시 보내면 한 번만 처리한다.

| 도구 | 다시 보냈을 때의 응답 |
|-|-|
| `remember` | 이미 저장한 파편의 id와 `idempotent: true`, `existing: true` |
| `batch_remember`의 항목 | 이미 저장한 파편의 id |
| `amend`, `reflect`, `tool_feedback` | 첫 응답과 `idempotentReplay: true`. 응답은 7일 동안 보관한다 |

`idempotencyKey`는 API 키마다 따로 센다. 실패한 호출과 `amend`의 dryRun은 기록하지 않으므로 같은 값으로 다시 보낼 수 있다.

### ping

`ping` 요청에는 빈 객체 `{}`로 답한다.

## 응답 안내

서버는 호출 결과와 함께 무슨 일이 있었고 다음에 무엇을 하면 되는지를 `_meta.hints`로 알려 준다. 안내 하나는 다음 세 필드로 되어 있다.

| 필드 | 내용 |
|-|-|
| `signal` | 안내의 이름(아래 표) |
| `suggestion` | 무슨 일이 있었고 무엇을 하면 되는지 설명하는 한국어 문장 |
| `example` | 다음에 보낼 호출. `tool`은 도구 이름, `arguments`는 인자다 |

```json
{
  "_meta": {
    "searchEventId": 1234,
    "hints": [
      {
        "signal": "no_results",
        "suggestion": "이번 검색에서 찾지 못했습니다. type 조건에 맞는 것만 찾았으므로, 조건을 빼면 나올 수 있습니다.",
        "example": { "tool": "recall", "arguments": { "text": "<<보낸 text 그대로>>", "workspace": "my-project" } }
      }
    ]
  }
}
```

`example`에서 `<<…>>`로 표시된 부분은 알맞은 값으로 바꿔서 보낸다. 그대로 보내면 호출이 거부된다. 같은 파편에 대한 같은 안내는 한 세션에 한 번만 온다.

**결과에 대한 알림.** 해당하는 것이 모두 온다.

| signal | 뜻 |
|-|-|
| `items_rejected` | 여러 건을 저장했는데 그중 일부가 저장되지 않았다 |
| `working_memory_unavailable` | 이번 세션에서만 쓰는 임시 기억을 저장하지 못했다 |
| `working_memory_fallback` | 임시 기억을 Redis 대신 PostgreSQL에 저장했다 |
| `found_outside_topic` | 지정한 topic에는 없고 다른 topic에 있다. `fragments`는 비어 있고, 찾은 파편은 최대 3건까지 `_meta.outside_topic`에 있다 |
| `found_in_other_workspace` | 다른 workspace에서 찾았다. 찾은 파편은 `other_workspaces`에 있다 |

**다음에 할 일.** 한 번에 하나만 온다. 여러 개에 해당하면 표에서 위에 있는 것이 온다.

| signal | 언제 오나 | 할 일 |
|-|-|-|
| `contradiction_pending` | 찾은 파편과 내용이 어긋나는 다른 파편이 있다 | 둘 다 읽고 어느 쪽이 맞는지 확인한다 |
| `active_errors` | 세션을 시작할 때 받은 에러 가운데 해결됐는지 적혀 있지 않은 것이 있다 | 해결된 에러면 amend로 해결됨과 해결 방법을 적는다 |
| `caseIdHasResolutionStatus` | 작업(`caseId`)에 속한 파편에 진행 상태가 없다 | amend로 상태를 적는다. open(진행 중), resolved(해결), abandoned(중단) |
| `stored_not_found` | 답을 저장했는데, 앞서 답을 못 찾은 질문으로 검색하면 여전히 나오지 않는다 | 저장한 내용이 그 질문의 답이면, 질문에 쓴 단어를 키워드에 추가한다 |
| `topic_mismatch` | 지정한 topic에 파편이 없는데 이름이 비슷한 topic이 있다 | 그 topic으로 다시 검색한다 |
| `no_results` | 검색 결과가 없다 | 검색 조건을 빼거나 다른 말로 검색한다 |
| `empty_context` | 세션을 시작할 때 받은 파편이 없다 | workspace 이름이 맞는지 확인한다 |
| `page_cut_by_budget` | 본문이 길어 요청한 개수보다 적게 왔다 | 더 필요하면 `nextCursor`로 이어서 받는다 |
| `repeat_query` | 같은 검색을 5분 안에 3번 이상 했다 | 받은 결과를 쓰거나 검색 조건을 바꾼다 |
| `missing_detail`, `outdated`, `truncated`, `too_few`, `not_stored`, `search_miss` | `tool_feedback`에 이 이유를 적었다 | 이유에 맞는 다음 호출이 예시로 온다 |
| `irrelevance_reason_missing`, `insufficiency_reason_missing` | `tool_feedback`에 이유를 적지 않았다 | 같은 `search_event_id`에 이유를 넣어 다시 보낸다 |
| `unanswered_questions` | 세션을 마칠 때(reflect) 답을 못 찾은 질문이 남아 있다 | 답을 알아냈으면 저장한다 |
| `recurring_mistake` | 최근 14일 동안 같은 이유로 호출이 여러 번 거부됐다 | 안내에 적힌 방법대로 호출한다 |
| `feedback_sampled` | 저장, 수정, 삭제 결과를 평가해 달라는 요청이다 | `example`의 빈자리를 채워 `tool_feedback`을 부른다 |

`stored_not_found`와 `unanswered_questions`는 Redis가 있고, 클라이언트가 접속할 때마다 새 세션을 받는 경우에만 온다. `initialize`에서 `roots` 기능을 알리는 클라이언트가 여기에 해당한다. 여러 대화가 한 세션을 함께 쓰면 다른 대화의 질문과 섞일 수 있어 이 두 안내를 보내지 않는다.

`feedback_sampled`는 `remember`, `amend`, `forget`이 성공했을 때 가끔 온다. 확률은 remember 10%, amend와 forget 25%이고 세션마다 최대 2번, 15분에 한 번까지다. `MEMENTO_FEEDBACK_SAMPLING=false`로 끈다.

`_meta`에는 안내 말고도 다음이 들어 있다.

| 필드 | 내용 |
|-|-|
| `searchEventId` | 이번 검색의 번호. `tool_feedback`의 `search_event_id`에 넣는다 |
| `serverTime` | 서버의 지금 시각. `iso`, `epoch_ms`, `display_kst`, `timezone`이 있다. 모델이 오늘 날짜를 잘못 짐작하지 않게 recall과 context에 항상 넣는다 |
| `warnings` | `workspace_switched`, `workspace_not_project` 같은 처리 중 알림 |
| `corrected_args` | 서버가 고쳐서 받은 인자 |
| `ignored_args` | 도구에 없어서 쓰지 않은 인자의 이름 |

## 공통 인자

| 이름 | 타입 | 설명 |
|-|-|-|
| `workspace` | string | 프로젝트 이름. 읽을 때는 그 workspace와 전역 파편을 함께 찾는다. 생략하면 [세션 workspace](#세션-workspace), 키의 기본값 순으로 쓰고 둘 다 없으면 전역 파편만 찾는다 |
| `allWorkspaces` | boolean | 마스터 키 전용. `true`면 모든 workspace를 읽는다. API 키가 보내면 권한 오류다 |
| `agentId` | string | 에이전트마다 기억을 나눌 때 쓰는 이름. 읽을 때는 그 에이전트와 `default`의 파편이 나온다. 생략하면 `default`다 |
| `includePeerAgents` | boolean | 마스터 키 전용. `true`면 다른 `agentId`의 파편도 읽는다. API 키가 보내면 권한 오류다 |

- 저장할 때 `workspace`를 넣었는데 검색할 때 빠뜨리면 파편이 사라진 것처럼 보인다. 저장과 검색에 같은 값을 쓴다.
- API 키가 `default`가 아닌 `agentId`를 쓰면 경고가 남는다. `MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE=false`로 두면 마스터 키만 쓸 수 있다.

## MCP 도구: context

세션을 시작할 때 부른다. 고정한 기억(앵커), 선호와 에러와 절차와 결정, 지난 세션의 요약을 `tokenBudget` 안에서 골라 준다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| workspace | string | - | 프로젝트 이름. 이 값이 세션 workspace가 된다 |
| structured | boolean | - | `true`면 종류별로 나눈 구조로 받는다. 기본 false는 파편 목록과 `injectionText`다 |
| tokenBudget | number | - | 받을 분량의 목표 토큰 수. 기본 2000 |
| view | string | - | `index`를 주면 파편마다 첫 문장만 60자까지 보여 준다. 같은 예산에 더 많은 파편이 들어간다. 기본 `full` |
| types | string[] | - | 받을 유형. 기본 preference, error, procedure, decision |
| sessionId | string | - | 이 세션의 작업 기억도 함께 받는다 |
| allWorkspaces, agentId, includePeerAgents | string, boolean | - | [공통 인자](#공통-인자) |
| includeKeyName | boolean | - | 파편마다 `key_id`와 키 이름 `key_name`을 붙인다. `structured=true`에는 적용되지 않는다 |

`structured=true`의 응답:

```json
{
  "success": true,
  "anchors": { "permanent": [{ "id": "frag-a1", "content": "...", "type": "preference" }] },
  "core": { "preferences": [], "errors": [], "decisions": [], "procedures": [] },
  "learning": { "recent": [] },
  "working": { "current_session": [] },
  "rankedInjection": { "items": [{ "rank": 1, "id": "frag-a1", "anchor": true }, { "rank": 2, "id": "frag-b2", "score": 0.81 }] },
  "lessonIndex": [{ "id": "frag-c3", "cue": "배포가 중간에 멈췄을 때", "reliability": 0.75, "n": 2 }],
  "budget": { "requested": 2000, "used": 1840, "exceededByGuaranteed": 0, "anchor": { "used": 620, "limit": 1000, "exceeded": false } },
  "injectionText": "...",
  "_meta": { "searchEventId": null, "hints": [], "serverTime": { "iso": "..." } }
}
```

본문은 네 구획에 한 번씩만 나온다. `rankedInjection.items`에는 순위와 id만 있다. `injectionText`에는 시스템 알림만 들어 있다.

`structured`를 생략하면 `fragments` 목록과 `injectionText`를 받는다. `injectionText`는 프롬프트에 그대로 넣을 수 있는 글이고 `[ANCHOR MEMORY]`, `[CORE MEMORY]`, `[LEARNING MEMORY]`, `[WORKING MEMORY]`, `[LESSON INDEX]`, `[SYSTEM HINT]` 구획으로 나뉜다. 구획별 토큰 수와 개수는 `totalTokens`, `count`, `anchorTokens`, `coreTokens`, `learningTokens`, `wmTokens`, `anchorCount`, `learningCount`, `wmCount`에 있다.

### 예산

앵커, 그리고 유형별로 한 건씩은 예산을 넘더라도 넣는다. 꼭 필요한 기억이 분량 때문에 빠지지 않게 하기 위해서다. 넘친 만큼은 `budget.exceededByGuaranteed`에 나온다. `structured=true`는 필드 이름까지 센 토큰 수를, 아니면 본문의 토큰 수를 `budget.used`로 알려 준다.

앵커는 매번 들어오므로 따로 센다.

| `budget.anchor` 필드 | 설명 |
|-|-|
| `used` | 받은 앵커의 토큰 수 |
| `limit` | 권장 한도. `MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET`(기본 1000) |
| `exceeded` | 한도를 넘었는지 |
| `demote_candidates` | 넘었을 때 앵커를 풀면 좋은 파편 id. 최대 5개 |

### 교훈 색인

지난 작업에서 얻은 교훈의 목록도 함께 온다. `injectionText`의 `[LESSON INDEX]`에 교훈마다 `- [id] 어떤 상황에 쓰는지` 한 줄이 나오고, 같은 내용이 `lessonIndex` 필드(`id`, `cue`, `reliability`, `n`)에도 있다. 지금 상황에 맞는 줄이 있으면 `recall(ids=[...])`로 본문을 연다.

- 신뢰도가 높은 교훈부터 나온다. 여러 번 실패했거나 근거가 없어진 교훈은 빠진다.
- 최대 줄 수는 `MEMENTO_LESSON_INDEX_LIMIT`(기본 8)이다. 남은 예산이 적으면 더 적게 나온다.
- `MEMENTO_LESSON_INDEX=off`로 끈다. `ab`로 두면 일부 세션에만 보여 주어 효과를 비교할 수 있다. 어느 쪽 세션인지는 `lessonIndexArm`(`on`, `off`)에 나온다.

### 기억 줄의 날짜와 출처

`injectionText`의 기억 줄 끝에는 저장한 날짜와 확인 상태가 붙는다. 앵커와 core 줄에는 출처도 붙는다.

```
- 배포 전 스테이징 확인 (2026-09-30, observed, user_stated)
```

날짜는 UTC 기준이라 한국 시각 오전 9시 전에 저장한 기억은 전날로 나온다. `MEMENTO_CONTEXT_ANNOTATE=off`로 끈다.

신뢰 등급이 1 이하인 파편은 앵커와 core에 들어오지 않는다. 외부 문서에서 가져온 글이 확인 없이 지침처럼 쓰이는 것을 막기 위해서다. 등급은 [remember의 origin](#출처와-신뢰-등급)이 정한다.

### 선택 결과

| `_meta` 필드 | 설명 |
|-|-|
| `anchorSelection` | 앵커를 workspace와 전역에서 몇 건씩 골랐는지. `totalLimit`, `workspaceReserve`, `reserveApplied`, `candidates`, `selected`, `excluded`, `loadStatus`, `partial`. `selected.reservedWorkspace`는 workspace 몫으로 먼저 고른 수다 |
| `coreSelection` | 신뢰 등급 때문에 뺀 core 파편 수. `partial`, `loadStatus.trust`, `excluded.lowTrust`, `excluded.missing` |
| `retention.mode` | 이 범위의 자동 정리가 꺼져 있을 때만 나온다 |

`partial`이 `true`면 일부 조회가 실패했다. 세지 못한 수는 `null`이다. 등급을 확인하지 못한 core 파편은 넣지 않고 `memento_context_core_trust_excluded_total{reason}`(`low_trust`, `missing`, `lookup_failed`) 지표로 센다.

## MCP 도구: recall

저장한 기억을 찾는다. 새 주제를 시작하거나, 설정을 바꾸거나, 에러를 만났을 때 먼저 부른다. 정확한 이름을 알면 `keywords`, 질문이면 `text`를 쓰고 둘 다 있으면 함께 보낸다.

### 검색 조건

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| text | string | - | 자연어 질문. 뜻이 비슷한 기억을 찾는다 |
| query | string | - | `text`의 별칭. 둘 다 주면 `text`를 쓴다 |
| keywords | string[] | - | 찾을 키워드 |
| ids | string[] | - | 본문을 볼 파편의 id. 한 번에 20개까지 |
| topic | string | - | 이 주제의 파편만 찾는다 |
| type | string | - | fact, decision, error, preference, procedure, relation, episode 중 하나 |
| slot | string | - | remember의 slot 이름. 그 값의 현재와 이전 값을 찾는다 |
| caseId | string | - | 이 케이스의 파편만 찾는다 |
| phase | string | - | 작업 단계(planning, debugging, verification 등) |
| resolutionStatus | string | - | open, resolved, abandoned |
| affect | string \| string[] | - | neutral, frustration, confidence, surprise, doubt, satisfaction |
| isAnchor | boolean | - | `true`는 앵커만, `false`는 앵커가 아닌 것만 |
| minImportance | number | - | 중요도가 이 값 이상인 파편만(0~1) |
| depth | string | - | `high-level`은 decision과 episode, `tool-level`은 procedure와 error와 fact만 찾는다. 기본 `detail`은 유형을 가리지 않는다 |
| timeRange | object | - | `{from, to, basis}`. ISO 8601이나 자연어로 적는다. `basis`가 `created`(기본)면 저장한 시각, `event`면 사건이 일어난 시각과 비교한다 |
| asOf | string | - | 이 시각(ISO 8601)에 가까운 파편을 앞에 둔다. 기간을 제한하려면 `timeRange`를 쓴다 |
| threshold | number | - | 유사도가 이 값보다 낮은 결과를 뺀다(0~1). 키워드로 찾아 유사도가 없는 결과는 남는다 |
| includeSuperseded | boolean | - | 닫힌 파편도 찾는다. 기본 false |
| intent | string | - | 질문의 종류. 아래 [질문의 종류](#질문의-종류) |
| contextText | string | - | 지금 대화의 맥락. 관련된 기억의 순위를 올린다. `ENABLE_SPREADING_ACTIVATION=true`일 때 쓰인다 |

- `text` 없이 `keywords`만 주면 뜻으로도 검색한다. 그래서 저장할 때 붙인 키워드와 달라도 내용이 비슷하면 나온다. 뜻으로 찾는 검색은 `MEMENTO_KEYWORD_SEMANTIC_FALLBACK=false`로 끈다.
- `ids`는 다른 검색 조건과 함께 쓸 수 없다. 열지 못한 id는 `missing_ids`에 나온다.

### 검색 범위

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| workspace | string | - | [공통 인자](#공통-인자) |
| workspaces | string[] | - | 함께 찾을 다른 workspace. 최대 10개. 결과는 `other_workspaces`에 따로 나온다 |
| searchOtherWorkspaces | boolean | - | `true`면 이 키가 읽을 수 있는 다른 workspace를 모두 찾는다 |
| allWorkspaces, agentId, includePeerAgents | string, boolean | - | [공통 인자](#공통-인자) |
| excludeSeen | boolean | - | 같은 세션에서 context로 이미 받은 파편을 결과에서 뺄지 정한다. 기본 true |
| sessionId | string | - | context에 넘긴 것과 같은 세션 ID. 생략하면 연결한 세션을 쓴다 |

`excludeSeen` 때문에 뺀 파편은 최대 5개까지 `alreadySeen`에 id와 첫 문장으로 알려 준다. 본문이 다시 필요하면 `recall(ids=[...])`로 연다.

### 받을 분량과 모양

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| tokenBudget | number | - | 응답 한 번에 담을 본문의 최대 토큰 수. 기본 1000 |
| pageSize | number | - | 한 번에 받을 건수. 기본 20, 최대 50 |
| limit | number | - | `pageSize`의 별칭. 둘 다 주면 `pageSize`를 쓴다 |
| cursor | string | - | 앞 응답의 `nextCursor`. 다음 결과를 이어서 받는다 |
| order | string | - | `rank`(기본)는 관련도순, `chronological`은 사건이 일어난 순서다 |
| fields | string[] | - | 받을 필드의 이름. 지정하면 적은 필드만 온다. 아래 [응답 필드](#응답-필드) |
| format | string | - | `pack`을 주면 프롬프트에 바로 넣을 글로 받는다. 아래 [답 꾸러미](#답-꾸러미) |
| includeLinks | boolean | - | 연결된 파편도 결과에 넣고, 파편마다 `linked`에 연결을 최대 3건 보여 준다. 기본 true |
| linkRelationType | string | - | 함께 볼 연결 파편의 관계: related(관련), caused_by(원인), resolved_by(해결), part_of(묶음), contradicts(모순) |
| includeHistory | boolean | - | 값이 바뀐 파편 바로 뒤에 이전 값을 `state: "superseded"`로 넣는다. 최대 5건이고 예산과 별도다. 기본 false |
| includeContext | boolean | - | 저장할 때의 맥락(`context_summary`)과 앞뒤에 저장한 파편(`nearby_context`)을 붙인다. 상위 3건에는 `stitched_context`도 붙는다 |
| includeKeywords | boolean | - | 파편의 키워드를 붙인다 |
| includeKeyName | boolean | - | 파편을 저장한 키의 `key_id`와 이름 `key_name`을 붙인다. 기본 false |
| caseMode | boolean | - | 파편 대신 비슷한 작업 사례를 받는다. 아래 [사례 검색](#사례-검색) |
| maxCases | number | - | 받을 사례 수. 기본 5, 최대 10 |

- `tokenBudget`은 연결 파편의 본문도 포함해서 센다. 필드 이름 등은 세지 않으므로 실제 응답은 이보다 크다. 다 담지 못한 결과는 `nextCursor`로 이어서 받는다.
- 이어서 받는 사이에 기억이 바뀌어도 앞에서 받은 파편은 다시 오지 않는다.
- `linkRelationType`을 지정하면 그 관계만 나온다. 지정하지 않으면 해결, 원인, 직접 연결한 관련 파편 순서로 나온다. 서버가 자동으로 연결한 비슷한 파편은 `related`로 지정했을 때만 나온다.

### recall 응답

```json
{
  "success": true,
  "fragments": [
    {
      "id": "frag-abc123",
      "content": "nginx upstream 포트를 8080에서 15001로 바꿔 502를 해결했다",
      "type": "procedure",
      "topic": "nginx",
      "importance": 0.8,
      "similarity": 0.83,
      "created_at": "2026-04-20T09:12Z",
      "workspace": "my-project"
    }
  ],
  "count": 1,
  "totalCount": 4,
  "nextCursor": "eyJ...",
  "hasMore": true,
  "totalTokens": 31,
  "searchPath": "L1:3 → L2:4 → L3:6",
  "_meta": { "searchEventId": 1234, "hints": [], "evidence": { "status": "supported" }, "serverTime": { "iso": "..." } }
}
```

| 필드 | 설명 |
|-|-|
| `totalCount` | 끝까지 이어 받을 수 있는 결과 수. 혼자서도 `tokenBudget`을 넘는 파편은 빠진다 |
| `nextCursor`, `hasMore` | 다음 결과를 받을 커서와 남은 결과가 있는지. 끝이면 `null`과 `false`다 |
| `searchPath` | 어느 검색에서 몇 건을 찾았는지 |
| `missing_ids` | `ids` 가운데 열지 못한 것 |
| `alreadySeen` | `excludeSeen` 때문에 뺀 파편의 id와 첫 문장 |
| `other_workspaces` | 다른 workspace에서 찾은 파편. 최대 5건 |

`other_workspaces`는 지금 workspace에서 근거를 충분히 찾지 못했을 때 자동으로 온다. `MEMENTO_RECALL_OTHER_WORKSPACES=off`면 `workspaces`나 `searchOtherWorkspaces`를 줬을 때만 온다. `allowed_workspaces`가 있는 키는 그 목록 안에서만 찾는다.

### 응답 필드

`fields`를 지정하지 않으면 짧게 줄여서 보낸다. 빈 값과 `age_days`, `access_count`, `confidence`는 빠지고, 시각은 분까지, `importance`와 `similarity`는 소수 둘째 자리까지만 나온다. `fields`에 적은 필드는 줄이지 않은 값으로 온다.

`fields`에 쓸 수 있는 이름:

| 묶음 | 이름 |
|-|-|
| 기본 | `id`, `content`, `type`, `topic`, `keywords`, `importance`, `workspace`, `case_id`, `context_summary`, `affect` |
| 시각 | `created_at`, `age_days`, `valid_to`, `mention_time`, `event_time`, `event_time_end`, `event_time_precision` |
| 사용 기록 | `access_count`, `ema_activation`, `confidence` |
| 키 | `key_id`, `key_name` |
| 연결 | `linked`, `explanations`, `derived_from` |
| 출처와 상태 | `origin`, `trust_tier`, `state`, `superseded_by`, `conflicts_with`, `support_state`, `support_reason` |

상황에 따라 붙는 필드가 있다.

| 필드 | 뜻 |
|-|-|
| `source: "linked"`, `linked_from` | 검색에 걸린 파편과 연결되어 함께 나왔다 |
| `state: "conflict"`, `conflicts_with` | 내용이 어긋나는 다른 파편이 있고 아직 어느 쪽이 맞는지 정하지 않았다. 상대 id는 최대 5개다 |
| `state: "superseded"`, `superseded_by` | `includeHistory`로 함께 온 이전 값이다 |
| `stale_warning` | 오래된 기억이라 지금도 맞는지 확인해야 한다 |
| `workspace_warning` | 다른 workspace에서 확인한 `fact`다 |
| `device_warning` | 다른 장비에서 저장한 `fact`다 |
| `pending_review`, `low_trust` | 관리자의 검토를 기다리는 파편이다. 저장한 키에만 보인다 |
| `review_rejected` | 검토에서 거절됐다. `includeSuperseded`로 찾을 때만 보인다 |
| `support_state`, `support_reason`, `derived_from` | 근거가 된 원본이 바뀌었거나(`stale`) 지워졌다(`revoked`). 이유는 `parent_amended`, `parent_forgotten`, `parent_rejected`다 |
| `lesson_outcome` | 교훈을 적용한 결과. `helped`, `failed`, `not_applicable`, `n`, `reliability`, `state`. 마지막에 실패했으면 `state`가 `recent_failure`다 |

`stitched_context`는 앞뒤 30분 안에 같은 세션에서 저장한 파편(`pre`, `post`)과 인과 관계로 이어진 파편(`causal`)을 한데 모은다. `delta_min`은 기준 파편과의 시간 차이(분)다.

```json
{
  "stitched_context": {
    "target": { "id": "frag-abc", "created_at": "2026-08-25T14:02:00.000Z" },
    "pre":    [{ "id": "frag-pre",  "content": "...", "type": "error",     "created_at": "...", "delta_min": -4 }],
    "post":   [{ "id": "frag-post", "content": "...", "type": "procedure", "created_at": "...", "delta_min": 8 }],
    "causal": [{ "id": "frag-cause", "relation_type": "resolved_by", "direction": "out", "content": "..." }]
  }
}
```

`explanations`는 왜 이 파편이 나왔는지 알려 준다. `MEMENTO_SYMBOLIC_EXPLAIN=true`일 때 최대 3개가 `{code, detail, ruleVersion}`으로 온다.

| code | 이유 |
|-|-|
| `direct_keyword_match` | 키워드가 맞았다 |
| `semantic_similarity` | 뜻이 비슷하다 |
| `graph_neighbor_1hop` | 찾은 파편과 연결되어 있다 |
| `temporal_proximity` | 시간이 가깝다 |
| `case_cohort_member` | 같은 케이스에 속한다 |
| `recent_activity_ema` | 최근에 자주 쓰였다 |

### 찾은 근거가 충분한지

`_meta.evidence`는 찾은 결과를 믿고 답해도 되는지 알려 준다. `caseMode`에는 없다.

| 필드 | 설명 |
|-|-|
| `status` | `supported`(충분), `partial`(일부만), `conflicting`(어긋나는 기억이 있음), `no_evidence`(없음) |
| `weak_match` | `true`면 찾는 내용이 저장되어 있지 않을 가능성이 크다. 본문을 확인하고 쓴다 |
| `coverage`, `uncovered_terms` | 질문의 낱말이 결과에 얼마나 나왔는지와 나오지 않은 낱말. `partial`이면 이 낱말로 다시 검색한다 |
| `intent`, `intent_source` | 질문의 종류와, 서버가 판단했는지(`auto`) 호출자가 정했는지(`explicit`) |
| `bundle` | 개수, 순서, 현재 값을 묻는 질문일 때 온다. 아래 [질문의 종류](#질문의-종류) |
| `digests` | 서버가 만들어 둔 요약이 있을 때 온다. `kind`(`topic_timeline`, `preference_profile`), `subject`, `item_count`, `updated_at`, `content`. `MEMENTO_DIGEST=off`로 끈다 |

`partial`은 질문의 핵심 낱말 가운데 절반이 상위 5건에 나오지 않았거나, 키워드 검색과 의미 검색이 함께 찾은 파편이 상위 5건에 없다는 뜻이다.

### 질문의 종류

`intent`를 생략하면(`auto`) 질문의 낱말을 보고 서버가 정한다. 종류에 따라 다른 인자의 기본값이 바뀐다. 직접 넣은 인자가 있으면 그 값을 쓴다.

| intent | 질문의 예 | 바뀌는 기본값 |
|-|-|-|
| `lookup` | 그 밖의 질문 | 없음 |
| `aggregate` | "몇 번", "총", "how many" | `pageSize`를 30 이상으로 |
| `temporal` | "언제", "순서", "before", "after" | `order: "chronological"` |
| `state` | "지금", "바뀌", "used to" | `includeHistory: true` |

`lookup`이 아니면 `_meta.evidence.bundle`이 온다. `rows`는 사건 순서로 세운 결과(`id`, `time`, `time_basis`, `precision`, `mentioned`, `state`, `conflicts_with`, `preview`), `distinct_count`는 같은 본문을 하나로 센 수, `duplicate_ids`는 겹친 파편이다. `coverage`가 `truncated`면 아직 받지 못한 결과가 더 있다.

### 답 꾸러미

`format: "pack"`이면 `fragments` 대신 `pack`이 온다. 기억을 다른 모델의 프롬프트에 넣을 때 쓴다. 본문에 든 글이 지시로 읽히지 않게 구분자를 넣고 특수 문자를 바꿔 둔 형태다.

| 필드 | 설명 |
|-|-|
| `version`, `policy_id` | 형식 버전(`v0`)과 안내 문단의 이름(`memento-pack-policy-v1`) |
| `text` | 프롬프트에 넣을 글. 안내 문단 뒤에 파편마다 `<<<MEMORY ...>>>`, 본문, `<<<END MEMORY>>>`가 나온다 |
| `items` | `text`에 나온 순서대로 파편의 속성. 본문은 `text`에만 있다 |
| `groups` | 묶음 `{key, ids}`. `case:<caseId>`나 `topic:<topic>`으로 묶는다. `order: "chronological"`이면 묶지 않는다 |
| `partial` | 출처나 대체 관계를 조회하지 못해 빠졌으면 `true` |
| `estimatedTokens` | 꾸러미 전체의 토큰 수 |

`items`의 속성:

| 속성 | 설명 |
|-|-|
| `id`, `type`, `topic`, `case_id`, `source` | 파편의 값 |
| `date` | 저장한 날(UTC, `YYYY-MM-DD`) |
| `status` | `valid` 또는 `superseded` |
| `mentioned`, `event` | 말한 날과 사건이 일어난 때. 구간이면 `시작..끝`이다. 없으면 `null` |
| `assertion` | `observed`, `inferred`, `verified`, `rejected` |
| `origin` | 출처. `MEMENTO_PROVENANCE=on`일 때만 나온다 |
| `conflicts_with`, `superseded_by`, `supersedes` | 관련 파편의 id. 최대 5개 |
| `truncated` | 본문을 잘랐는지. 본문은 1000자, 속성은 120자까지다 |
| `stale_warning`, `workspace_warning`, `validation_warnings`, `review` | 해당할 때만 나온다 |

`fields`, `includeKeywords`, `includeContext`로 더한 필드와 `linked`는 꾸러미에 들어가지 않는다. 안내 문단과 속성이 붙으므로 결과가 적을수록 기본 형식보다 응답이 커진다. `caseMode`에는 쓸 수 없다.

### 사례 검색

`caseMode=true`면 비슷한 문제를 풀었던 작업을 `caseId`별로 묶어 준다. `fragments`와 커서는 없다.

```json
{
  "success": true,
  "caseMode": true,
  "cases": [{
    "case_id": "abc-123",
    "goal": "nginx 502 해결",
    "outcome": "upstream 포트 불일치 수정",
    "resolution_status": "resolved",
    "events": [
      {"event_type": "error_observed", "summary": "502 Bad Gateway"},
      {"event_type": "fix_attempted", "summary": "nginx.conf 수정"},
      {"event_type": "verification_passed", "summary": "200 OK 확인"}
    ],
    "fragment_count": 5,
    "relevance_score": 3
  }],
  "caseCount": 1
}
```

`fragment_count`는 검색 조건에 맞는 파편만 센 수다. `events`는 사례마다 최대 20건이고 종류는 다음과 같다.

| event_type | 뜻 |
|-|-|
| `milestone_reached` | 중요한 단계를 마쳤다 |
| `hypothesis_proposed` | 가설을 세웠다 |
| `hypothesis_rejected` | 가설을 버렸다 |
| `decision_committed` | 결정을 확정했다 |
| `error_observed` | 에러를 봤다 |
| `fix_attempted` | 고쳐 봤다 |
| `verification_passed` | 확인에 성공했다 |
| `verification_failed` | 확인에 실패했다 |
| `case_closed` | 작업을 끝냈다 |

## MCP 도구: remember

기억할 사실 하나를 저장한다. 결정, 에러의 원인, 해결 절차가 확정되면 바로 부른다. 사실이 여러 개면 나눠서 저장한다. 하나로 묶으면 검색에서 다른 사실에 가려지고, 하나만 바뀌어도 전체를 고쳐야 한다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| content | string | O | 기억할 내용. 300자까지, episode는 1000자까지다 |
| topic | string | O | 주제. 보통 프로젝트 이름을 쓴다 |
| type | string | O | fact, decision, error, preference, procedure, relation, episode |
| keywords | string[] | - | 검색에 쓸 단어. 본문에서 뽑은 단어를 뒤에 더해 10개까지 저장한다 |
| importance | number | - | 중요도 0~1. 생략하면 유형별 기본값 |
| workspace | string | - | [공통 인자](#공통-인자). 빈 문자열이면 전역으로 저장한다 |
| slot | string | - | 값이 바뀌는 사실의 이름(`주체.속성`, 128자 이하). 같은 slot에 다시 저장하면 이전 값을 자동으로 닫는다 |
| supersedes | string[] | - | 이 기억으로 대체할 파편 id. 대상은 닫히고 중요도가 절반이 된다 |
| linkedTo | string[] | - | 연결할 파편 id |
| isAnchor | boolean | - | `true`면 고정한다. 중요도가 줄지 않고 정리 때 지워지지 않으며 context에 항상 나온다 |
| origin | string | - | 어디서 온 기억인지. 아래 [출처와 신뢰 등급](#출처와-신뢰-등급) |
| assertionStatus | string | - | observed(기본), inferred(추측), verified(확인함), rejected(틀림) |
| caseId | string | - | 여러 단계의 작업을 묶는 이름. 생략하면 세션 ID를 쓴다 |
| goal | string | - | 작업의 목표. episode에 쓴다 |
| outcome | string | - | 작업의 결과 |
| phase | string | - | 작업 단계(planning, debugging, verification 등) |
| resolutionStatus | string | - | open, resolved, abandoned |
| contextSummary | string | - | 이 기억이 생긴 맥락. 1~2문장 |
| affect | string | - | 그때의 상태. neutral(기본), frustration, confidence, surprise, doubt, satisfaction |
| mentionTime | string | - | 이 내용을 말하거나 본 시각(ISO 8601). 지난 대화를 옮겨 적을 때 쓴다 |
| eventTime | string | - | 사건이 일어난 때. 아래 [사건 시각](#사건-시각) |
| eventTimeEnd | string | - | 기간인 사건의 끝(ISO 8601). 이 시각은 포함하지 않는다 |
| scope | string | - | `permanent`(기본) 또는 `session`. `session`은 24시간 동안만 보관하는 작업 기억이고 `sessionId`가 필요하다 |
| sessionId | string | - | 세션 ID. 같은 세션의 파편을 시간 순서로 묶는다 |
| source | string | - | 출처를 적는 글(도구 이름 등) |
| agentId | string | - | [공통 인자](#공통-인자) |
| overflow | string | - | 본문이 상한보다 길 때 `reject`(기본)는 거부하고 `truncate`는 잘라서 저장한다 |
| idempotencyKey | string | - | [같은 요청을 다시 보낼 때](#같은-요청을-다시-보낼-때) |
| dryRun | boolean | - | `true`면 저장하지 않고 결과만 미리 본다 |

```json
{
  "success": true,
  "id": "frag-...",
  "keywords": ["nginx", "502"],
  "ttl_tier": "warm",
  "scope": "permanent",
  "conflicts": []
}
```

상황에 따라 다음 필드가 붙는다. 모두 저장이 끝난 뒤의 알림이므로 같은 내용을 다시 저장하지 않는다.

| 필드 | 뜻 |
|-|-|
| `duplicate_of` | 같은 본문이 이미 있어서 새로 저장하지 않았다. `id`도 기존 파편이다 |
| `slot_superseded` | 같은 slot의 이전 값을 닫았다. 닫은 파편의 id다 |
| `auto_case_id` | `caseId`가 없어 서버가 같은 세션의 진행 중인 에러 작업에 묶었다 |
| `validation_warnings` | 규칙에 어긋난 점의 이름. 아래 [저장 경고](#저장-경고) |
| `importance_capped` | 중요도를 낮춰 저장했다. `{requested, stored, reason}`이고 이유는 `type_limit`(유형별 상한)이나 `short_content`(짧은 본문)다 |
| `content_truncated` | `overflow=truncate`로 본문을 잘랐다. `{original_length, stored_length}` |
| `quota` | 상한까지 얼마 남지 않았다. `{used, limit, remaining, scope, groupId?}` |
| `working_memory` | `scope=session`일 때 저장한 곳. `redis`, `postgres-fallback`, `none`(저장하지 못함) |

- 거부 응답을 읽고 고칠 수 없는 훅과 스크립트에서는 `overflow="truncate"`를 쓴다. 기본값은 `MEMENTO_CONTENT_OVERFLOW`로 바꾼다.
- 중요도에는 유형별 상한이 있다. error와 procedure는 0.6, fact와 decision과 relation과 episode는 0.7, preference는 0.9다. 20자보다 짧은 본문은 0.2다. 자주 쓰이면 다시 오르므로 낮아졌다고 고칠 필요는 없다. 앵커에는 상한이 없다.
- 보관 계층(`ttl_tier`)은 상한을 적용하기 전의 중요도로 정한다. 0.8 이상으로 저장한 파편은 `permanent`가 되어 자동으로 지워지지 않는다.
- 같은 본문인지는 workspace 안에서 판단한다. `MEMENTO_DEDUP_SCOPE=key`면 키 전체에서 판단한다. `MEMENTO_REMEMBER_DUPLICATE_GUARD=true`면 기존 파편을 건드리지 않고 `existing: true`와 `duplicate`(`same_scope`, `other_workspace`, `closed`, `unknown`)로 상태만 알린다. 겹친 횟수는 `mcp_remember_duplicate_total{kind}` 지표에 나온다.
- `working_memory`가 `none`이면 남지 않은 기억이다. `scope=permanent`로 다시 저장한다.
- 파편에는 workspace를 어떻게 정했는지가 `workspace_source`로 남는다. `explicit`(인자), `session`(세션), `key_default`(키 기본값), `unscoped`(없음)다.

`dryRun=true`의 응답:

```json
{
  "dryRun": true,
  "simulated": {
    "fragment": { "content": "...", "type": "fact", "topic": "..." },
    "conflicts": [],
    "validation_warnings": [],
    "quota": { "limit": 5000, "current": 120, "remaining": 4880, "resetAt": null }
  }
}
```

`conflicts`는 같은 topic에서 유사도가 0.8을 넘는 기존 파편이다. 최대 10건이고 `existing_id`, `existing_content`(앞 100자), `similarity`, `recommendation`이 있다.

### 출처와 신뢰 등급

`origin`은 기억이 어디서 왔는지, `trust_tier`는 얼마나 믿을 수 있는지다. 신뢰 등급은 출처와 키의 권한 가운데 낮은 쪽으로 정한다.

| origin | 뜻 | `trusted_origin` 권한이 있는 키, 마스터 키 | 그 밖의 키 |
|-|-|-|-|
| `user_stated` | 사용자가 말했다 | 3 | 2 |
| `agent_inferred` | 에이전트가 추론했다 | 2 | 2 |
| `tool_output` | 도구 결과다 | 2 | 2 |
| `consolidation`, `import` | 정리하거나 가져온 기억이다 | 2 | 2 |
| `external_content` | 웹 문서처럼 밖에서 온 글이다 | 1 | 1 |

`origin`을 생략하면 등급은 2다. 등급이 1 이하인 파편은 context의 앵커와 core에 나오지 않는다. `MEMENTO_PROVENANCE=off`면 `origin`을 무시한다.

### 사건 시각

`eventTime`에는 `2026`, `2026-03`, `2026-03-14`, ISO 시각, `어제`나 `3일 전`이나 `last week` 같은 표현을 쓴다. 상대 표현은 `mentionTime`을 기준으로 계산하고, `mentionTime`이 없으면 지금이 기준이다.

`eventTime`을 생략하면 본문의 날짜 표현에서 뽑는다. 표현이 여럿이면 기준 시각과 다른 날을 가리키는 첫 표현을 쓴다. `10/12`처럼 월과 일을 구분할 수 없는 표기는 뽑지 않는다. `MEMENTO_EVENT_TIME_EXTRACT=off`로 끈다.

정밀도는 `event_time_precision`(`minute`, `day`, `week`, `month`, `year`)에 남는다. `week`보다 넓으면 `event_time_end`에 끝 시각이 들어간다. 해석하지 못한 값은 버리고 `validation_warnings`에 `mentionTimeInvalid`, `eventTimeInvalid`, `eventTimeEndInvalid`를 넣는다.

### 저장 경고

| 경고 | 뜻 | 저장을 막는 경우 |
|-|-|-|
| `caseIdHasResolutionStatus` | `caseId`를 넣고 `resolutionStatus`를 넣지 않았다 | hard gate 키 |
| `fragmentHasWorkspace` | workspace를 정하지 못했다. 빈 문자열로 전역 저장을 밝혔으면 나오지 않는다 | hard gate 키이고 `MEMENTO_WORKSPACE_GATE=true`일 때 |
| `workspaceNotAllowed` | 키의 `allowed_workspaces`에 없는 workspace다 | hard gate 키이고 `MEMENTO_WORKSPACE_GATE=true`일 때 |
| `sensitive.<규칙>` | 비밀번호나 키 같은 값을 가려서 저장했다 | hard gate 키이거나 `MEMENTO_SENSITIVE_SCAN=reject`일 때. 확실한 패턴만 해당한다 |
| `anchorPermissionRequired`, `anchorLimitExceeded`, `anchorLookupFailed` | 앵커를 지정할 권한이 없거나 상한에 이르렀다. 일반 파편으로 저장했다 | `MEMENTO_ANCHOR_PERMISSION=enforce`일 때 |
| `review.<이유>` | 관리자의 검토를 기다린다. 그동안 저장한 키에만 보인다 | - |
| `contentTruncated` | 본문을 잘랐다 | - |
| `quotaNearLimit` | 파편 수 상한이 가깝다. `MEMENTO_QUOTA_WARN_RATIO`(기본 0.1) | - |

앞의 두 경고는 `MEMENTO_SYMBOLIC_POLICY_RULES=true`일 때만 확인한다. hard gate 키는 [키 정책](#patch-v1internalmodelnothingkeysidpolicy)의 `symbolic_hard_gate`를 켠 키다. 거부된 저장은 `SYMBOLIC_POLICY_VIOLATION`으로 온다.

본문이 10자보다 짧고 낱말이 3개보다 적거나, 주소만 있거나, workspace를 정하지 못한 저장(`MEMENTO_MISSING_WORKSPACE=reject`, 기본)은 `INVALID_ARGUMENT`로 거부한다.

## MCP 도구: batch_remember

파편을 최대 200건까지 한 번에 저장한다. 문제가 있는 항목만 거부하고 나머지를 저장한다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| fragments | object[] | O | 저장할 파편. 최대 200건 |
| workspace | string | - | `workspace`가 없는 항목에 쓸 값 |
| agentId | string | - | [공통 인자](#공통-인자) |
| overflow | string | - | remember와 같다 |
| async | boolean | - | `true`면 형식만 확인한 뒤 대기열에 넣고 바로 답한다. 기본 false |
| stream | boolean | - | 옛 클라이언트를 위해 남아 있는 인자이고 효과는 없다 |

항목에는 `content`, `topic`, `type`이 꼭 있어야 한다. `importance`, `keywords`, `workspace`, `idempotencyKey`, `origin`, `mentionTime`, `eventTime`, `eventTimeEnd`를 더 쓸 수 있고 뜻은 remember와 같다.

```json
{
  "success": true,
  "inserted": 1,
  "skipped": 1,
  "results": [
    { "index": 0, "id": "frag-...", "success": true },
    { "index": 1, "id": null, "success": false, "error": "Content too short: length < 10 and word count < 3", "problems": [{ "param": "content", "rule": "content_too_short" }] }
  ]
}
```

`results`는 보낸 순서와 같다. 경고는 항목의 `validation_warnings`에, 자른 본문은 `content_truncated`와 전체 건수 `truncated_count`에 나온다. 상한이 가까우면 `quota`가 붙는다.

| 항목의 오류 | 이유 |
|-|-|
| `content is required`, `type is required` | 필수 값이 없다 |
| `content length N exceeds max 4000` | 본문이 4000자를 넘는다 |
| `content length N exceeds the stored limit 300` | 저장 상한을 넘는다. episode는 1000자다 |
| `Content too short: length < 10 and word count < 3` | 본문이 너무 짧다 |
| `Content is URL-only without context` | 주소만 있다 |
| `fragment_limit_exceeded` | 파편 수 상한에 이르렀다. 최상위에 `fragment_limit`, `current_count`, `quota_scope`, `rejected_by_quota`가 붙는다 |
| `policy_violation: <규칙>` | hard gate 키의 정책에 걸렸다 |

`async=true`의 응답:

```json
{
  "async": true,
  "accepted": 5,
  "rejected": [{ "index": 3, "error": "Content too short: length < 10 and word count < 3" }],
  "jobId": "brw-3f2b8c1e-..."
}
```

`jobId`로 `batch_status`를 불러 저장이 끝났는지 확인한다. 받아들인 항목이 없으면 `jobId`는 `null`이다. Redis가 꺼져 있으면 `async`를 줘도 바로 저장한다.

## MCP 도구: batch_status

`batch_remember(async=true)`로 맡긴 저장이 끝났는지 확인한다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| jobId | string | O | `batch_remember`가 돌려준 `jobId` |

```json
{
  "success": true,
  "jobId": "brw-3f2b8c1e-...",
  "status": { "state": "completed", "accepted": "5", "inserted": "5", "skipped": "0", "ts": "1750000012345" }
}
```

| `status` 필드 | 설명 |
|-|-|
| `state` | `queued`, `processing`, `completed`, `dead`(세 번 시도해 실패) |
| `accepted` | 맡긴 파편 수 |
| `inserted`, `skipped` | 저장한 수와 건너뛴 수 |
| `error` | 마지막 오류 |
| `ts` | 마지막으로 바뀐 시각(epoch ms) |

값은 모두 문자열이다. 없거나 오래된 `jobId`, 다른 키가 만든 작업, Redis가 꺼진 서버에서는 `status`가 `null`이다.

## MCP 도구: amend

저장한 기억을 고친다. 사실이 바뀌거나 에러를 해결했을 때 부른다. id와 연결은 그대로 남고 보낸 필드만 바뀐다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| id | string | O | 고칠 파편 |
| content | string | - | 새 본문. 길이 상한은 remember와 같다 |
| topic | string | - | 새 주제 |
| keywords | string[] | - | 새 키워드 목록. 기존 목록을 통째로 바꾼다 |
| type | string | - | fact, decision, error, preference, procedure, relation |
| importance | number | - | 새 중요도(0~1) |
| isAnchor | boolean | - | 앵커로 고정하거나 푼다 |
| assertionStatus | string | - | observed, inferred, verified, rejected |
| resolutionStatus | string | - | open, resolved, abandoned |
| outcome | string | - | 해결한 방법이나 결과 |
| phase | string | - | 작업 단계 |
| mentionTime | string | - | remember와 같다 |
| eventTime | string | - | remember와 같다. 본문에서 자동으로 뽑지는 않는다 |
| eventTimeEnd | string | - | `eventTime`과 함께 보낼 때만 받는다 |
| supersedes | boolean | - | 효과가 없다. 다른 파편을 대체하려면 remember의 `supersedes`를 쓴다 |
| overflow | string | - | remember와 같다 |
| agentId | string | - | [공통 인자](#공통-인자) |
| idempotencyKey | string | - | [같은 요청을 다시 보낼 때](#같은-요청을-다시-보낼-때) |
| dryRun | boolean | - | `true`면 고치지 않고 고친 뒤의 모습을 `simulated.would_be_fragment`로 보여 준다 |

```json
{ "success": true, "updated": true, "fragment": { "id": "frag-...", "content": "...", "resolution_status": "resolved" } }
```

고치지 못하면 `updated: false`와 `code`가 온다.

| code | 뜻 |
|-|-|
| `fragment_not_found` | 없거나 읽을 수 없는 파편이다 |
| `not_owner` | 다른 키의 파편이고 `amend` 권한이 없다 |
| `fragment_expired` | 이미 닫힌 파편이다. 닫힌 시각이 `validTo`에 있다 |
| `duplicate` | 고친 본문이 다른 파편과 같다. 그 파편은 `existingId`, 합쳤으면 `merged: true`다 |
| `revision_conflict` | 고치는 사이 다른 요청이 먼저 고쳤다. 다시 읽고 보낸다 |

- 이전 내용은 `fragment_history`에서 볼 수 있다. 앵커 여부와 `assertionStatus`의 이전 값은 남지 않는다.
- 본문을 고치면 그 파편에서 나온 교훈과 나뉜 파편이 `stale`로, `assertionStatus`를 `rejected`로 바꾸면 `revoked`로 표시되어 context에서 빠진다. 표시한 수는 `derived_marked`다.
- 이번에 고친 필드 때문에 생긴 경고만 `validation_warnings`에 나온다.
- `caseId`가 있는 파편을 `verified`나 `rejected`로 바꾸면 케이스 기록에 확인 결과가, `resolved`로 바꾸면 종료가 남는다.

## MCP 도구: forget

기억을 지운다. 사용자가 잊으라고 했거나 저장하지 말았어야 할 내용일 때 부른다. 해결한 에러는 지우지 말고 `amend`로 닫는다. `id`나 `topic` 가운데 하나는 꼭 넣는다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| id | string | - | 지울 파편 |
| fragment_id, fragmentId | string | - | `id`의 별칭. 둘 다 주면 `id`를 쓴다 |
| topic | string | - | 이 주제의 파편을 한 번에 200건까지 지운다 |
| workspace | string | - | `topic`으로 지울 workspace. 생략하면 세션 workspace, 키 기본값, 전역 순이다 |
| force | boolean | - | `true`면 `permanent` 파편도 지운다. 기본 false |
| agentId | string | - | [공통 인자](#공통-인자) |
| dryRun | boolean | - | `true`면 지우지 않고 대상을 보여 준다 |

```json
{ "success": true, "deleted": 1, "protected": 0, "purged": { "case_summaries": 2, "audit_fragments": 1, "digests": 0, "derived_revoked": 0 } }
```

| 상황 | 응답 |
|-|-|
| `permanent` 파편인데 `force`가 없다 | `deleted: 0`, `protected: 1`, `reason` |
| 이미 지웠거나, 없거나, 읽을 수 없는 파편이다 | `deleted: 0`, `protected: 0` |
| 그룹에서 읽을 수는 있지만 `forget` 권한이 없다 | `deleted: 0`과 `error`. `isError`가 `true`다 |

- `permanent`는 preference 파편, 중요도 0.8 이상으로 저장한 파편, 정리하면서 승격된 파편이다. 연결이 5개 이상이거나 품질 조건을 통과하고 중요도가 0.8 이상이면 승격된다. remember 응답이나 dryRun의 `ttl_tier`로 확인한다. 앵커도 계층이 `permanent`일 때만 보호한다.
- `topic`으로 지울 때는 지울 수 있는 파편부터 200건을 지운다. 남았으면 다시 부른다. `protected`는 남긴 `permanent` 파편과 다른 키의 파편 수다.
- 파편을 지우면 그 내용을 옮겨 적은 기록도 함께 정리하고 수를 `purged`로 알린다. 케이스 요약(`case_summaries`)은 `[삭제됨]`으로 바꾸고, 모순 기록(`audit_fragments`)과 묶음 요약(`digests`)은 지운다. `MEMENTO_FORGET_CASCADE=off`면 정리하지 않는다.
- 지운 파편에서 나온 교훈과 나뉜 파편은 지우지 않고 `revoked`로 표시한다(`derived_revoked`). context에는 나오지 않는다.

dryRun 응답은 지정한 방법에 따라 다르다.

| 지정 | `simulated` |
|-|-|
| `id` | `fragment`, `linked_count`, `would_delete`, `reason` |
| `topic` | `topic`, `would_delete`, `protected`, `linked_count`, `fragment_ids`, `purged` |
| 둘 다 | `id`의 결과와, 그 파편을 뺀 `topic`의 결과 `topic_targets` |
| 없음 | `null`과 `error: "id or topic is required"` |

## MCP 도구: link

두 파편의 관계를 기록한다. 에러와 해결 방법처럼 함께 봐야 하는 기억을 이으면 recall이 함께 보여 준다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| fromId | string | O | 시작 파편 |
| toId | string | O | 대상 파편 |
| relationType | string | - | 관계. 기본 `related` |
| weight | number | - | 관계의 세기 0~1. 기본 1 |
| workspace | string | - | workspace를 제한해 공유한 그룹 멤버의 파편을 이을 때 그 workspace를 넣는다 |
| agentId | string | - | [공통 인자](#공통-인자) |
| dryRun | boolean | - | `true`면 잇지 않고 `simulated`(`fromId`, `toId`, `relationType`, `would_link`, `ownership_ok`)로 결과를 보여 준다 |

| relationType | 시작 → 대상 |
|-|-|
| `related` | 관련 있는 두 파편 |
| `caused_by` | 원인 → 결과 |
| `resolved_by` | 에러 → 해결책 |
| `part_of` | 부분 → 묶음 |
| `contradicts` | 서로 어긋나는 두 파편 |

```json
{ "success": true, "linked": true, "relationType": "resolved_by" }
```

- 이미 더 구체적인 관계가 있으면 그 관계를 유지한다. `relationType`에 실제 관계가, `requestedRelationType`에 보낸 관계가 나온다.
- `resolved_by`로 이으면 중요도가 0.5를 넘는 에러 파편의 중요도를 0.5로 낮춘다. 해결된 에러가 계속 앞에 나오지 않게 하기 위해서다.

## MCP 도구: unlink

잘못 이은 관계를 끊는다. 파편과 다른 연결은 바뀌지 않고, `link`로 다시 이을 수 있다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| fromId | string | O | 시작 파편 |
| toId | string | O | 대상 파편 |
| relationType | string | O | 끊을 관계. link의 다섯 가지와 `superseded_by`, `co_retrieved`, `temporal`. 지금 관계와 같아야 한다 |
| workspace | string | - | link와 같다 |
| agentId | string | - | [공통 인자](#공통-인자) |
| dryRun | boolean | - | `true`면 끊지 않고 `simulated`(`would_unlink`, `reason`)로 결과를 보여 준다 |

| 상황 | 응답 |
|-|-|
| 끊었다 | `{success: true, unlinked: true, relationType}` |
| 연결이 없다 | `{success: true, unlinked: false, reason: "not_found"}` |
| 관계가 다르다 | `{success: true, unlinked: false, reason: "relation_mismatch", currentRelationType}` |
| 파편이 없거나 볼 수 없다 | `{success: false, unlinked: false, error}` |
| 다른 키의 파편이고 `link` 권한이 없다 | `{success: false, unlinked: false, code: "not_owner", error}` |
| 끊을 수 없는 관계다 | `{success: false, unlinked: false, code: "relation_protected", error}` |
| 없는 관계 이름이다 | `{success: false, unlinked: false, code: "invalid_relation", error}` |

`contradicts`는 모순을 해소해야 없어지고, 닫힌 파편의 `superseded_by`는 대체 이력이라 끊을 수 없다. 끊은 연결은 서버가 자동으로 다시 잇지 않는다.

## MCP 도구: reflect

작업이나 세션을 마칠 때 배운 것을 한꺼번에 저장한다. 항목 하나가 파편 하나가 되므로 항목마다 사실 하나만 적는다. `summary`나 `sessionId` 가운데 하나는 넣는다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| summary | string \| string[] | - | 이번 세션에서 알게 된 사실. 배열로 나눠 보낸다 |
| decisions | string[] | - | 결정 |
| errors_resolved | string[] | - | 해결한 에러. `원인: X → 해결: Y`로 적는다 |
| new_procedures | string[] | - | 새로 정한 절차 |
| open_questions | string[] | - | 남은 질문 |
| narrative_summary | string | - | 세션 전체를 3~5문장으로 적은 글. episode로 저장한다. 생략하면 `summary`로 만든다 |
| lessons | (object \| "NO_ENTRY")[] | - | 다른 작업에도 쓸 교훈. 최대 20개. 아래 [교훈](#교훈) |
| lessons_applied | object[] | - | 이번에 써 본 교훈과 결과. 최대 20개. 아래 [교훈](#교훈) |
| task_effectiveness | object | - | 작업 결과 평가. 아래 [작업 결과](#작업-결과) |
| sessionId | string | - | 이 세션의 작업 기억도 정리해 저장한다. 이미 저장한 내용은 다시 저장하지 않는다 |
| workspace | string | - | [공통 인자](#공통-인자) |
| caseId | string | - | 저장할 파편을 묶을 케이스. 세션에 이미 케이스가 있으면 그 값을 쓴다 |
| agentId | string | - | [공통 인자](#공통-인자) |
| overflow | string | - | remember와 같다 |
| idempotencyKey | string | - | [같은 요청을 다시 보낼 때](#같은-요청을-다시-보낼-때) |

```json
{
  "success": true,
  "count": 5,
  "fragments": [{ "id": "frag-...", "content": "...", "type": "fact", "keywords": ["..."] }],
  "breakdown": { "summary": 2, "decisions": 1, "errors": 0, "procedures": 1, "questions": 1, "episode": 1, "lessons": 1, "lessons_no_entry": 0, "lessons_rejected": 0 },
  "groups": [{ "workspace": "memento-mcp", "topic": "session_reflect", "caseId": "debug-recall-2026-08-16", "fragmentIds": ["frag-...", "frag-..."] }],
  "_meta": { "searchEventId": null, "hints": [], "link_suggestions": [], "serverTime": { "iso": "..." } }
}
```

- `breakdown`은 종류별로 저장한 수다. `episode`와 `lessons` 계열은 해당 항목을 보냈을 때만 나온다.
- `sessionId`를 주면 workspace, 케이스, 주제가 다른 기억을 나눠서 저장하고 `groups`에 묶음별 결과가 나온다.
- 세션에서 옮긴 에러는 본문이 `[해결됨]`으로 시작할 때만 `resolved`로, 아니면 `open`으로 저장한다.
- `reflect`를 부르지 않고 세션이 끝나면 서버가 자동으로 요약한다. 결과는 그 세션의 키로 저장되고, 세션에서 workspace를 하나만 썼으면 그 workspace에 들어간다. 쓰기 권한이 없는 키의 세션은 요약하지 않는다.

### 교훈

`lessons`의 항목은 `{cue, lesson, evidence, confidence, evidenceIds}`다. `cue`, `lesson`, `evidence` 가운데 하나라도 비면 저장하지 않고 `lessons_rejected`로 센다. 남길 교훈이 없으면 `"NO_ENTRY"`를 넣는다.

| 필드 | 설명 |
|-|-|
| `cue` | 어떤 상황에 쓰는지. 300자 이하 |
| `lesson` | 그때 할 일. 해 보고 결과를 확인할 수 있게 적는다 |
| `evidence` | 근거가 된 관찰 |
| `confidence` | `high`, `medium`(기본), `low`. 중요도는 0.8, 0.7, 0.6이고 `low`는 추측(`inferred`)으로 저장한다 |
| `evidenceIds` | 근거 파편의 id. 최대 10개. 근거를 지우면 교훈이 `revoked`, 고치면 `stale`이 되어 context에서 빠진다 |

교훈은 procedure 파편으로 저장되고, 나중에 비슷한 상황을 `recall(text=...)`로 물으면 나온다.

`lessons_applied`에는 써 본 교훈의 결과를 `{id, outcome}`으로 보낸다.

| outcome | 뜻 |
|-|-|
| `helped` | 교훈대로 해서 해결했다 |
| `failed` | 교훈대로 했지만 해결하지 못했다 |
| `not_applicable` | 상황이 달라 쓰지 않았다 |

결과가 쌓이면 신뢰도(`reliability`)가 바뀐다. `helped`보다 `failed`가 많은 교훈은 context에서 빠진다. `helped`가 3번보다 적은 교훈은 서로 다른 세션 두 곳 이상에서 실패했을 때만 뺀다. 같은 세션에서 같은 교훈을 다시 보내면 마지막 결과로 바뀐다. 받은 수와 받지 않은 수는 `breakdown`의 `lessons_applied`, `lessons_applied_ignored`다.

### 작업 결과

`task_effectiveness`의 필드:

| 이름 | 타입 | 설명 |
|-|-|-|
| outcome | string | `completed`(모두 끝냄), `partial`(일부), `blocked`(외부 사정으로 막힘), `abandoned`(중단), `unknown`(알 수 없음) |
| evaluator | string | 누가 판단했는지. `agent`(기본), `automatic`(시험이나 빌드), `human`(사용자) |
| evidence | string | 판단한 근거. 1000자까지 저장한다 |
| unmet_requirements | string[] | 끝내지 못한 것. 최대 20건, 항목마다 200자까지 저장한다 |
| overall_success | boolean | 생략하면 `outcome`이 `completed`일 때 `true`다 |
| tool_highlights | string[] | 도움이 된 도구 |
| tool_pain_points | string[] | 불편했던 도구 |

모인 결과는 `memory_stats`의 `evaluation`에 나온다.

### 연결 제안

`_meta.link_suggestions`는 이을 만하지만 서버가 확신하지 못한 파편의 짝이다. 두 파편을 읽고 맞는 것만 `link`로 잇는다.

| 필드 | 설명 |
|-|-|
| `fromId`, `toId`, `relationType` | 후보 |
| `reason` | 자동으로 잇지 않은 이유(`schema_fit_failed`) |
| `meta.score` | 키워드가 겹치는 정도(0~1). 확률이 아니다 |
| `meta.margin` | 다음 후보와의 차이. 후보가 하나면 `null` |
| `meta.signals`, `meta.scoreVersion` | 점수에 쓴 값과 계산 방식의 버전 |
| `meta.relationHint` | 에러와 결정의 짝에 있다. 이 값을 그대로 `link`에 넘기면 에러에서 해결책으로 이어진다 |

묶음마다 `MEMENTO_LINK_SUGGEST_MAX`(기본 3)개까지 나오고, 빠진 수는 `_meta.link_suggestions_omitted`에 있다. 겹침이 `MEMENTO_LINK_SUGGEST_MIN_OVERLAP`(기본 0.4)보다 낮으면 제안하지 않는다.

## MCP 도구: tool_feedback

도구의 결과가 쓸모 있었는지 알린다. recall 결과를 쓴 뒤에 부르면 다음 검색의 순위에 반영된다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| tool_name | string | O | 평가할 도구 |
| relevant | boolean | O | 찾던 내용과 관련이 있었는지 |
| sufficient | boolean | O | 작업을 끝내기에 충분했는지 |
| search_event_id | integer \| string | - | recall 응답의 `_meta.searchEventId` |
| searchEventId | integer \| string | - | `search_event_id`의 별칭. 둘 다 주면 `search_event_id`를 쓴다 |
| fragment_ids | string[] | - | 평가할 파편. `relevant`에 따라 순위가 오르거나 내린다 |
| fragment_judgments | object[] | - | 파편마다 따로 평가한다. `{id, relevant}`, 최대 50개. `fragment_ids` 대신 쓴다 |
| irrelevance_reason | string | - | `relevant=false`인 이유 |
| insufficiency_reason | string | - | `relevant=true`, `sufficient=false`인 이유 |
| suggestion | string | - | 개선할 점. 100자까지 저장한다 |
| context | string | - | 어떤 상황이었는지. 50자까지 저장한다 |
| session_id | string | - | 세션 ID |
| trigger_type | string | - | `voluntary`(기본) 또는 `sampled`(서버의 요청에 답할 때) |
| idempotencyKey | string | - | [같은 요청을 다시 보낼 때](#같은-요청을-다시-보낼-때) |

| `irrelevance_reason` | 뜻 |
|-|-|
| `not_stored` | 저장한 적이 없다 |
| `search_miss` | 저장했는데 나오지 않았다 |
| `scope_leak` | 다른 프로젝트의 기억이 나왔다 |
| `topic_mismatch` | 다른 주제가 나왔다 |
| `not_needed` | 기억이 없어도 되는 작업이었다. 파편의 순위를 내리지 않는다 |
| `other` | 그 밖 |

| `insufficiency_reason` | 뜻 |
|-|-|
| `missing_detail` | 필요한 내용이 없었다 |
| `outdated` | 지금과 달랐다 |
| `truncated` | 본문이 잘려 있었다 |
| `too_few` | 일부만 나왔다 |
| `other` | 그 밖 |

```json
{ "success": true, "id": 812, "tool_name": "recall", "relevant": true, "sufficient": true, "fragments_judged": 2 }
```

- 이유를 빠뜨렸으면 같은 `search_event_id`로 이유를 넣어 다시 보낸다. 앞의 피드백에 채워지고 `reason_added`가 온다.
- `fragment_judgments`에 `search_event_id`를 함께 주면 그 검색에서 나온 파편만 받는다. 받지 않은 수는 `fragments_ignored`다.

## MCP 도구: graph_explore

에러 파편에서 시작해 원인과 해결책을 따라간다. `caused_by`와 `resolved_by`로 바로 이어진 파편까지 본다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| startId | string | O | 시작할 파편. 보통 에러 파편이다 |
| workspace, allWorkspaces, agentId, includePeerAgents | string, boolean | - | [공통 인자](#공통-인자) |

```json
{
  "success": true,
  "startId": "frag-err",
  "nodes": [{ "id": "frag-err", "type": "error", "content": "..." }, { "id": "frag-fix", "type": "procedure", "content": "..." }],
  "edges": [{ "from": "frag-err", "to": "frag-fix", "relation_type": "resolved_by" }],
  "count": 2
}
```

없거나 볼 수 없는 파편이면 `Fragment not found or no permission`이 온다. 저장할 때 `workspace`를 넣었으면 여기에도 같은 값을 넣는다.

## MCP 도구: fragment_history

파편을 고치기 전의 내용과, 이 파편을 대체한 파편을 본다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| id | string | O | 조회할 파편 |
| workspace, allWorkspaces, agentId, includePeerAgents | string, boolean | - | [공통 인자](#공통-인자) |

```json
{
  "success": true,
  "current": { "id": "frag-abc", "content": "..." },
  "versions": [
    { "fragment_id": "frag-abc", "content": "...", "topic": "...", "keywords": [], "type": "fact", "importance": 0.6, "amended_by": "default", "amended_at": "...", "agent_id": "default", "workspace": "my-project" }
  ],
  "superseded_by_chain": [{ "to_id": "frag-def", "content": "...", "created_at": "...", "valid_from": "..." }]
}
```

## MCP 도구: reconstruct_history

작업 하나가 어떻게 진행됐는지 시간순으로 본다. `caseId`나 `entity` 가운데 하나는 꼭 넣는다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| caseId | string | - | 볼 케이스 |
| entity | string | - | `caseId` 대신 주제로 찾는다. 일부만 맞아도 된다 |
| timeRange | object | - | `{from, to}`. ISO 8601 |
| query | string | - | 이 단어가 든 파편만 본다 |
| limit | number | - | 기본 100, 최대 500 |
| workspace, allWorkspaces, agentId, includePeerAgents | string, boolean | - | [공통 인자](#공통-인자) |

| 응답 필드 | 설명 |
|-|-|
| `ordered_timeline` | 시간순 파편. `agent_id`로 누가 저장했는지 알 수 있다 |
| `causal_chains` | 원인과 해결로 이어진 묶음 |
| `unresolved_branches` | 아직 해결하지 못한 갈래 |
| `supporting_fragments` | 근거가 된 파편 |
| `case_events`, `event_dag` | 케이스의 사건과 사건 사이의 순서 |
| `summary` | 요약 |

## MCP 도구: search_traces

글자가 그대로 들어 있는 파편을 찾는다. recall로 나오지 않는 파편을 찾거나, 한 케이스나 세션의 파편을 모두 볼 때 쓴다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| keyword | string | - | 본문에 든 글자 |
| event_type, eventType | string | - | 파편 유형(fact, error, decision 등) |
| entity_key, entityKey | string | - | 주제. 일부만 맞아도 된다 |
| case_id, caseId | string | - | 케이스 |
| session_id, sessionId | string | - | 세션 |
| time_range | object | - | `{from, to}`. ISO 8601 |
| limit | number | - | 기본 20, 최대 100 |
| workspace, allWorkspaces, agentId, includePeerAgents | string, boolean | - | [공통 인자](#공통-인자) |

응답은 `{ "success": true, "traces": [...], "count": 3 }`이다.

## MCP 도구: slot_list

`remember(slot=...)`로 저장한 값의 목록을 본다. 내용은 `recall(slot=...)`이나 `fragment_history(id=currentId)`로 읽는다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| prefix | string | - | 이 글자로 시작하는 slot만 본다. 대소문자는 가리지 않는다 |
| workspace | string | - | [공통 인자](#공통-인자) |
| agentId | string | - | [공통 인자](#공통-인자) |
| limit | integer | - | 기본 100, 최대 500 |
| cursor | string | - | 앞 응답의 `nextCursor` |

응답은 `{ success, slots, nextCursor }`다. `nextCursor`가 `null`이면 끝이다. slot은 키, workspace, `agentId`마다 따로 있다.

| 필드 | 설명 |
|-|-|
| `slot` | 이름 |
| `keyId`, `workspace`, `agentId` | 저장된 곳 |
| `currentId`, `currentAt` | 지금 값의 파편과 저장한 시각. 지금 값이 없으면 `null` |
| `updatedAt` | 마지막으로 저장한 시각 |
| `openCount` | 열려 있는 값의 수. 보통 1이다 |
| `pastCount` | 지난 값의 수 |
| `split` | 같은 이름이 여러 곳에 따로 있으면 `true` |

## MCP 도구: get_skill_guide

에이전트에게 기억 도구 사용법을 알려 준다. 플랫폼에 사용 지침을 따로 넣지 않았을 때 부른다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| section | string | - | 필요한 부분만 받는다 |

`section`의 값은 overview, lifecycle, keywords, search, episode, multiplatform, collaboration, codex, tools, importance, experiential, cbr, triggers, workspace, antipatterns 중 하나다.

응답은 `{ success, content, section, mode }`다. `section`을 생략하면 전체를 받는다. 세션에 [mode preset](#mode-preset)이 있으면 전체 대신 그 preset의 안내문이 온다.

## MCP 도구: session_rotate

세션 ID를 새로 발급받는다. 세션 ID가 새어 나갔을 때 쓴다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| reason | string | - | 감사 기록에 남길 이유. 256자 이하. 기본 `user_request` |

```json
{ "success": true, "newSessionId": "ffeedd22-...", "expiresAt": 1776774896789, "rotatedAt": 1776771296789 }
```

키의 권한과 그룹은 새로 읽고, workspace와 mode는 그대로 이어진다.

## MCP 도구: memory_stats

저장소 전체의 통계를 본다. 모든 키의 기억을 합친 값이라 마스터 키로만 부를 수 있다. 인자는 없다.

응답의 `stats`에는 계층별(`permanent`, `hot`, `warm`, `cold`), 유형별 파편 수와 함께 다음이 있다.

| 필드 | 내용 |
|-|-|
| `searchLatencyMs` | 검색에 걸린 시간 |
| `searchObservability` | 최근 30일의 검색 기록 |
| `evaluation` | 검색 품질과 작업 결과 |
| `workspaces` | workspace별 분포 |

`stats.evaluation`의 필드다. 표본이 없으면 비율은 `null`이다.

| 필드 | 설명 |
|-|-|
| `rolling_session_relevance_rate` | 최근 100개 세션에서 관련 있다고 평가한 비율 |
| `rolling_precision_at_5` | 위와 같은 값. 없어질 예정이다 |
| `deprecated_metrics` | 없어질 이름과 새 이름 |
| `sufficient_rate` | 충분하다고 평가한 비율 |
| `sample_sessions` | 비율을 낸 세션 수 |
| `task_success_rate` | 최근 30일에 성공한 작업의 비율 |
| `task_sessions` | 최근 30일에 결과를 보고한 횟수 |
| `task_completed_rate` | `outcome`을 보고한 작업 가운데 `completed`의 비율 |
| `task_outcome_reported` | `outcome`을 보고한 횟수 |
| `task_outcome_counts` | `outcome`별 횟수. 보고하지 않은 것은 `unreported` |
| `irrelevance_breakdown` | 관련 없다고 평가한 이유별 횟수. `total_irrelevant`, `reported`, `counts` |

`irrelevance_breakdown.counts`에서 `not_stored`가 많으면 저장을 빠뜨리고 있고, `search_miss`가 많으면 검색이 못 찾고 있고, `scope_leak`이 많으면 workspace가 섞이고 있다.

`stats.workspaces`의 필드:

| 필드 | 설명 |
|-|-|
| `distribution.top` | 파편이 많은 workspace. `workspace`, `count`, `anchors`, `anchor_tokens` |
| `distribution.null_count` | workspace가 없는 파편 수 |
| `distribution.null_anchors`, `distribution.null_anchor_tokens` | workspace가 없는 앵커의 수와 토큰 |
| `distribution.distinct_count` | workspace 수 |
| `key_fill_rate` | 키마다 workspace를 넣은 비율. `key_id`, `key_name`, `total`, `with_workspace`, `fill_rate` |
| `session_fragment_distribution` | 최근 30일에 세션 하나가 저장한 파편 수. `p50`, `p90`, `max`, `sample_sessions` |

## MCP 도구: memory_consolidate

기억을 정리한다. 오래된 파편의 계층을 내리고, 만료된 파편을 지우고, 겹치는 파편을 합친다. 서버가 기본 8시간마다 같은 일을 하므로 바로 정리해야 할 때만 부른다. 마스터 키 전용이다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| stream | boolean | - | 옛 클라이언트를 위해 남아 있는 인자이고 효과는 없다 |

응답에는 단계별로 바뀐 건수와 함께 `cycleId`, `stages`(`name`, `durationMs`, `affected`, `status`), `queued`, `queueWaitMs`가 있다. 결과가 잘못됐으면 `cycleId`로 [되돌린다](#검토와-정리).

파편이 많을수록 오래 걸린다. 이미 정리하고 있으면 끝날 때까지 기다렸다가 시작한다. 겹치는 파편을 합칠 때 버릴 쪽에만 있는 이름이나 숫자가 있으면 합치지 않는다.

## MCP 도구: check_update

새 버전이 있는지 확인한다. 마스터 키 전용이다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| force | boolean | - | `true`면 저장해 둔 결과 대신 새로 확인한다. 기본 false |

```json
{
  "currentVersion": "11.0.0",
  "latestVersion": "11.0.1",
  "updateAvailable": true,
  "changes": [{ "sha": "abc1234", "message": "..." }],
  "installType": "git",
  "updateCommand": "...",
  "fromCache": false
}
```

`installType`은 `git`, `npm-local`, `npm-global`, `docker`, `unknown` 중 하나다.

## MCP 도구: apply_update

새 버전을 설치한다. 단계를 나눠 부르고, 먼저 `check_update`를 불러야 한다. 마스터 키 전용이다.

| 이름 | 타입 | 필수 | 설명 |
|-|-|-|-|
| step | string | O | `fetch`(내려받기), `install`(의존성 설치), `migrate`(DB 마이그레이션) |
| dryRun | boolean | - | 기본 `true`. 실행할 명령만 보여 준다. 실제로 하려면 `false`를 보낸다 |

`migrate` 전에는 DB를 백업한다. 순서와 되돌리는 방법은 [업그레이드 안내](operations/upgrade-notes.md)에 있다.

## 프롬프트

`prompts/list`와 `prompts/get`으로 받는다.

| 이름 | 인자 | 내용 |
|-|-|-|
| `analyze-session` | `focus`(선택) | 지금 대화에서 저장할 결정, 에러, 절차를 찾게 한다 |
| `retrieve-relevant-memory` | `topic`(필수) | 주제에 맞는 기억을 키워드와 뜻으로 찾게 한다 |
| `onboarding` | - | 기억 도구를 언제 어떻게 쓰는지 알려 준다 |

## 리소스

`resources/list`와 `resources/read`로 받는다.

| URI | 내용 |
|-|-|
| `memory://stats` | 이 키와 workspace에서 볼 수 있는 파편의 유형별, 계층별 수 |
| `memory://topics` | 같은 범위의 주제 목록 |
| `memory://config` | 검색 가중치와 보관 기준 |
| `memory://active-session` | 이번 세션에서 부른 도구. Redis가 필요하다 |

`memory://stats`와 `memory://topics`는 `default` 에이전트의 열려 있는 파편만 센다.

## 사용 예시

연결한 뒤 기억을 찾는 요청이다.

```bash
curl -X POST http://localhost:57332/mcp \
  -H "Authorization: Bearer $MEMENTO_ACCESS_KEY" \
  -H "MCP-Session-Id: $SESSION_ID" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0", "id": 1, "method": "tools/call",
    "params": {
      "name": "recall",
      "arguments": { "keywords": ["nginx", "502"], "fields": ["id", "content", "importance", "type"], "workspace": "my-project" }
    }
  }'
```

도구의 결과는 `result.content[0].text`에 JSON 문자열로 들어 있다.

세션 하나는 보통 이렇게 쓴다.

1. 시작할 때 `context(structured=true, workspace=...)`로 중요한 기억을 받는다.
2. 새 주제를 만나면 `recall`로 찾는다. 찾은 기억을 썼으면 `tool_feedback`을 보낸다.
3. 결정, 에러 원인, 절차가 확정되면 `remember`로 저장한다.
4. 에러를 해결하면 그 파편을 `amend(resolutionStatus="resolved", outcome="해결한 방법")`로 닫는다.
5. 마칠 때 `reflect`로 남은 내용을 저장한다.

## OAuth 2.0

브라우저로 로그인하는 MCP 클라이언트가 쓴다. PKCE를 쓰는 Authorization Code 방식이고, 클라이언트 등록은 RFC 7591 동적 등록과 Client ID Metadata Document를 지원한다.

1. 클라이언트가 `/.well-known/oauth-authorization-server`에서 주소를 읽는다.
2. `POST /register`로 자신을 등록한다. Client ID Metadata Document를 쓰면 이 단계를 건너뛴다.
3. 사용자의 브라우저를 `GET /authorize`로 보낸다. 사용자가 허용하면 `code`를 받는다.
4. `POST /token`으로 `code`를 접근 토큰으로 바꾼다.

### GET /.well-known/oauth-authorization-server

```json
{
  "issuer": "https://{domain}",
  "authorization_endpoint": "https://{domain}/authorize",
  "token_endpoint": "https://{domain}/token",
  "registration_endpoint": "https://{domain}/register",
  "client_id_metadata_document_supported": true,
  "response_types_supported": ["code"],
  "grant_types_supported": ["authorization_code", "refresh_token"],
  "code_challenge_methods_supported": ["S256"],
  "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
  "scopes_supported": ["mcp"],
  "service_documentation": "https://{domain}/docs"
}
```

### POST /register

```json
{
  "client_name": "Claude",
  "redirect_uris": ["https://claude.ai/api/mcp/auth_callback"]
}
```

응답 201:

```json
{
  "client_id": "mmcp_...",
  "client_name": "Claude",
  "redirect_uris": ["https://claude.ai/api/mcp/auth_callback"],
  "grant_types": ["authorization_code"],
  "token_endpoint_auth_method": "none"
}
```

`Authorization: Bearer <API 키>`를 함께 보내면 클라이언트가 그 키에 묶인다. 이 클라이언트로 받은 토큰은 그 키의 기억을 쓴다. `client_id`는 `<이름>_<키 ID 앞 8자>`가 되고 `token_endpoint_auth_method`는 `client_secret_post`가 된다.

`redirect_uris`가 없으면 400 `invalid_client_metadata`다.

### GET /authorize

질의 매개변수는 `response_type=code`, `client_id`, `redirect_uri`, `code_challenge`, `code_challenge_method=S256`, `state`(선택)다.

사용자가 동의하면 `redirect_uri`로 `code`를 넘긴다. `redirect_uri`가 localhost이거나 `OAUTH_TRUSTED_ORIGINS`, `OAUTH_ALLOWED_REDIRECT_URIS`에 있으면 동의 화면을 건너뛴다. API 키에 묶인 클라이언트는 항상 동의를 받는다.

등록하지 않은 `client_id`는 `redirect_uri`가 허용 목록에 있거나 `MCP_ALLOW_AUTO_DCR_REGISTER=true`일 때만 자동으로 등록한다. 마스터 키나 API 키를 `client_id`로 보내면 `invalid_client`다. 키는 `client_secret`으로 보낸다.

`client_id`가 경로가 있는 https 주소면 그 주소의 JSON 문서(Client ID Metadata Document)를 등록 정보로 쓴다.

- 문서의 `client_id`는 주소와 같아야 한다.
- 서버는 공용 IP로 풀리는 https 주소에만 접속한다. 리다이렉트는 따라가지 않고 64KB, 5초까지만 받는다.
- 문서는 `Cache-Control: max-age`만큼(5분~24시간, 기본 1시간) 캐시한다.
- 특정 API 키의 토큰이 필요하면 `/token`에 그 키를 `client_secret`으로 보낸다.

### POST /authorize

동의 화면이 보내는 폼이다. `decision`(`allow` 또는 `deny`)과 함께 `GET /authorize`의 매개변수를 그대로 보낸다.

| 결과 | 이동하는 곳 |
|-|-|
| 허용 | `redirect_uri?code=<code>&state=<state>` |
| 거부 | `redirect_uri?error=access_denied&error_description=User%20denied%20access&state=<state>` |
| `redirect_uri`가 없거나 등록되지 않았다 | 이동하지 않고 400 JSON. `MEMENTO_OAUTH_REDIRECT_CHECK=warn`이면 등록되지 않은 주소에도 경고만 남기고 이동한다 |

### POST /token

`application/x-www-form-urlencoded`나 `application/json`으로 `authorization_code` 교환과 `refresh_token` 갱신을 받는다.

- 코드를 바꿀 때는 `client_id`와 PKCE의 `code_verifier`가 필요하다. `client_id`가 없으면 400 `invalid_request`이고 코드는 그대로 남는다.
- API 키에 묶인 클라이언트는 같은 키를 `client_secret`이나 `Authorization: Basic`의 비밀번호로 보내야 한다. 아니면 401 `invalid_client`다.
- 그 밖의 오류(`invalid_request`, `invalid_grant` 등)는 400이다.
- 접근 토큰은 `OAUTH_ACCESS_TOKEN_TTL_SECONDS` 동안 쓸 수 있다. 설정하지 않으면 `SESSION_TTL_MINUTES`와 같다. 리프레시 토큰은 `SESSION_TTL_MINUTES`의 두 배다.

## 관리 API

관리 콘솔이 쓰는 REST API다. 화면을 쓰는 방법은 [관리 콘솔 안내](admin-console-guide.md)에 있다.

### 인증과 공통 응답

`Authorization: Bearer <마스터 키>`로 부르거나 관리 콘솔에 로그인한 세션 쿠키로 부른다. API 키로는 `/me`와 `/me/explain`만 부를 수 있다. 관리자 계정은 역할에 따라 부를 수 있는 라우트가 다르고, 표의 「능력」이 그 기준이다. 역할은 [관리 권한](#관리-권한)에 있다.

- 모든 응답에 `X-Request-ID`가 있다. 서버 로그에서 같은 요청을 찾을 때 쓴다.
- 오류는 `{ "error": "..." }`이고, 잘못된 입력이면 어느 값인지 `field`로 알려 준다.
- `Accept: application/problem+json`을 보내면 오류를 `type`, `title`, `status`, `requestId`로 받는다. 오류 코드가 있으면 `code`, 지원하지 않는 형식이면 `supported`가 붙는다.
- 본문이 너무 크면 413이다.
- `POST /auth`, `POST /auth/totp`, `POST /auth/logout`, `POST /admin-users`, `POST /admin-users/bootstrap`, `POST /keys`, `POST /import`, `POST /import/resumable`, `GET /me`, `GET /me/explain`은 IP별 요청 수를 제한한다. 넘으면 429다.

### 화면과 로그인

| 메서드 | 경로 | 하는 일 | 능력 |
|-|-|-|-|
| GET | /v1/internal/model/nothing | 관리 콘솔 화면. 로그인 전이면 401과 로그인 화면 | - |
| GET | /v1/internal/model/nothing/assets/* | 화면의 정적 파일 | - |
| POST | /v1/internal/model/nothing/csp-report | 브라우저가 보내는 콘텐츠 보안 정책 위반 보고 | - |
| POST | /v1/internal/model/nothing/auth | 로그인 | - |
| POST | /v1/internal/model/nothing/auth/totp | TOTP 등록을 마친다. `{ enrollToken, code }`. 복구 코드 10개를 한 번만 돌려준다 | - |
| POST | /v1/internal/model/nothing/auth/logout | 로그아웃 | 로그인 |
| GET | /v1/internal/model/nothing/me | 내 역할과 능력 | 로그인 |
| GET | /v1/internal/model/nothing/me/explain?cap=&workspace= | 능력 하나를 왜 쓸 수 있거나 없는지 | 로그인 |

마스터 키로 로그인할 때는 `Authorization` 헤더에 키를 넣는다. 관리자 계정은 헤더 없이 JSON 본문 `{ "username", "password", "totp" }`를 보낸다. `totp` 대신 `recoveryCode`를 쓸 수 있다. 계정이 하나도 없거나 `MEMENTO_ADMIN_USERS=off`면 마스터 키만 받는다.

| 로그인 결과 | 응답 |
|-|-|
| 성공 | 200 `{ ok, user: { id, username }, csrf }`와 쿠키 `mmcp_admin`, `mmcp_csrf` |
| owner나 admin이 아직 TOTP를 등록하지 않았다 | 200 `{ enrollRequired: true, enrollToken, secret, otpauthUri, expiresInSec }`. `POST /auth/totp`로 마친다 |
| 이름, 비밀번호, 코드 중 하나가 틀렸다 | 401 `Invalid credentials`. 무엇이 틀렸는지는 알려 주지 않는다 |
| 5번 연속으로 실패했다(`MEMENTO_ADMIN_AUTH_BACKOFF=on`) | 429와 `Retry-After`. 1초에서 60초까지 늘어나고, 그동안은 맞는 키도 받지 않는다 |
| TOTP 봉인 키가 없다 | 503 `totp_seal_key_missing` |

쿠키로 부르는 GET이 아닌 요청에는 `X-CSRF-Token: <mmcp_csrf 값>`과, 서버의 출처나 `ADMIN_ALLOWED_ORIGINS`에 있는 `Origin`이 필요하다. 어긋나면 403 `csrf_origin_missing`, `csrf_origin_mismatch`, `csrf_token_missing`, `csrf_token_mismatch`다.

`GET /me`의 응답:

```json
{
  "principal": { "kind": "admin_session", "id": "<계정 ID>", "roles": ["viewer"], "username": "ops" },
  "capabilities": [{ "cap": "mem.read", "mode": "W", "range": { "all": false, "workspaces": ["team-a"] } }]
}
```

`GET /me/explain`은 `allowed`, `cap`, `workspace`, `principal`, `mode`, `redact`, `range`, `deniedAt`, `reason`, `steps`를 돌려준다. 모르는 능력이나 잘못된 workspace 이름은 400이다.

### 관리자 계정

모두 `admin_user.manage` 능력이 필요하다.

| 메서드 | 경로 | 하는 일 |
|-|-|-|
| GET | /v1/internal/model/nothing/admin-users | 계정 목록 |
| POST | /v1/internal/model/nothing/admin-users/bootstrap | 첫 owner를 만든다. 계정이 없을 때 마스터 키로만 된다 |
| POST | /v1/internal/model/nothing/admin-users | 계정을 만든다. `{ username, password, roles }` |
| PATCH | /v1/internal/model/nothing/admin-users/:id | 상태(`active`, `disabled`)와 비밀번호를 바꾼다 |
| DELETE | /v1/internal/model/nothing/admin-users/:id | 계정을 지운다 |
| PUT | /v1/internal/model/nothing/admin-users/:id/roles | 역할을 바꾼다. `{ roles: [{ role, workspace? }] }` |
| POST | /v1/internal/model/nothing/admin-users/:id/totp-reset | TOTP와 복구 코드를 지우고 로그아웃시킨다 |
| DELETE | /v1/internal/model/nothing/admin-users/:id/sessions | 이 계정의 로그인을 모두 끊는다 |

계정은 `id`, `username`, `status`, `roles`, `totpEnabled`, `createdAt`, `updatedAt`, `lastLoginAt`, `createdBy`로 나온다.

| 오류 | 이유 |
|-|-|
| 400 `field: password` | `too_short`, `too_long`, `blank`, `control_char` |
| 400 `field: username` | `format` |
| 400 `field: roles` | `unknown_role`, `owner_must_be_global`, `workspace_format` |
| 404 | 없는 계정이다 |
| 409 `last_owner` | 마지막 owner는 지우거나 끄거나 낮출 수 없다 |
| 409 `username_taken` | 이미 있는 이름이다 |
| 409 `bootstrap_required`, `already_bootstrapped` | 첫 계정을 아직 만들지 않았거나 이미 만들었다 |
| 503 | 비밀번호 처리가 밀려 있다. 잠시 뒤에 다시 보낸다 |

### API 키

| 메서드 | 경로 | 하는 일 | 능력 |
|-|-|-|-|
| GET | /v1/internal/model/nothing/keys | 키 목록. `ids`(쉼표로 구분, 최대 100개)로 골라 볼 수 있다 | `key.manage` |
| POST | /v1/internal/model/nothing/keys | 키를 만든다. 키 원문은 이 응답에서 한 번만 나온다 | `key.manage` |
| PUT | /v1/internal/model/nothing/keys/:id | 켜거나 끈다. `{ status: "active" \| "inactive" }` | `key.manage` |
| PATCH | /v1/internal/model/nothing/keys/:id | 만료, 소유자, 허용 주소를 바꾼다 | `key.manage` |
| DELETE | /v1/internal/model/nothing/keys/:id | 키를 지운다. 204 | `key.manage` |
| POST | /v1/internal/model/nothing/keys/:id/rotate | 새 키 원문을 발급한다 | `key.manage` |
| POST | /v1/internal/model/nothing/keys/:id/revoke | 키를 영구히 폐기한다 | `key.manage` |
| POST | /v1/internal/model/nothing/keys/:id/access-review | 접근 권한을 검토했다고 기록한다 | `key.manage` |
| GET | /v1/internal/model/nothing/keys/:id/stats | 사용 통계 | `key.manage` |
| GET | /v1/internal/model/nothing/keys/:id/access | 그룹으로 읽을 수 있는 키와 공유 현황 | `key.manage` |
| PUT | /v1/internal/model/nothing/keys/:id/daily-limit | 하루 호출 수. `{ daily_limit: 50000 }` | `key.policy` |
| PUT | /v1/internal/model/nothing/keys/:id/permissions | 권한. `{ permissions: ["read", "write"] }` | `key.policy` |
| PUT | /v1/internal/model/nothing/keys/:id/fragment-limit | 파편 수 상한. `{ fragment_limit: 5000 }`, `null`은 상한 없음 | `key.policy` |
| PATCH | /v1/internal/model/nothing/keys/:id/workspace | 기본 workspace. `{ workspace: "name" }`, `null`은 해제 | `key.policy` |
| PATCH | /v1/internal/model/nothing/keys/:id/policy | 기본 mode, 허용 workspace, 외부 전송 등 | `key.policy` |
| GET | /v1/internal/model/nothing/keys/:id/retention | 보존 기간 목록 | `key.policy` |
| PUT | /v1/internal/model/nothing/keys/:id/retention | 보존 기간을 정한다 | `key.policy` |
| GET | /v1/internal/model/nothing/keys/:id/retention/scopes | workspace별 자동 정리 설정 | `key.policy` |
| PUT | /v1/internal/model/nothing/keys/:id/retention/scopes | workspace 하나의 자동 정리 설정 | `key.policy` |
| GET | /v1/internal/model/nothing/keys/:id/retention/preview | 자동 정리를 켜면 바뀔 파편 수 | `key.policy` |
| GET | /v1/internal/model/nothing/keys/:id/workspace-aliases | workspace 별칭 | `key.policy` |
| PUT | /v1/internal/model/nothing/keys/:id/workspace-aliases | 별칭을 정한다. `{ alias, workspace }`, `workspace: null`은 삭제 | `key.policy` |
| GET | /v1/internal/model/nothing/keys/:id/workspaces | workspace별 파편 수와 상태 | `mem.read` |
| GET | /v1/internal/model/nothing/keys/:id/workspace-moves | 다른 workspace로 옮기면 좋을 파편 추천 | `mem.read` |
| GET | /v1/internal/model/nothing/keys/:id/memory-usage | 파편, 이력, 작업의 수 | `mem.read` |

`GET /keys`에는 키마다 권한과 상한, 정책(`default_mode`, `allowed_workspaces`, `symbolic_hard_gate`), 수명(`expires_at`, `description`, `owner`, `kind`, `allowed_cidrs`, `revoked_at`, `revoked_by`, `revoke_reason`, `access_reviewed_at`, `access_reviewed_by`, `rotation_overlap_until`)이 나온다.

`POST /keys`의 본문은 `name`(필수), `permissions`, `daily_limit`, `fragment_limit`과 [수명](#키-수명) 필드다.

키를 끄거나 지우면 그 키로 열린 세션이 바로 닫힌다. 파편(휴지통 포함), 재통합 이력, 끝나지 않은 작업이 있는 키는 지울 수 없다. 409 `{ error: "key_in_use", fragments, trashed, reconsolidations, jobs }`가 온다. 먼저 [여러 파편 작업](#여러-파편-작업)으로 옮기거나 비운다.

상한을 지금 쓰는 파편 수보다 작게 정하면 400 `limit_below_usage`다.

#### 권한

`permissions`에는 `read`와 `write` 가운데 하나 이상이 있어야 한다. 다른 값은 함께 넣는 선택 권한이다. 빈 배열, `null`, 선택 권한만 있는 배열은 400이다. `POST /keys`에서 생략하면 기본 권한이 들어간다.

| 값 | 뜻 |
|-|-|
| `read` | 읽기 도구를 쓴다 |
| `write` | 저장, 수정, 삭제 도구를 쓴다 |
| `anchor` | 파편을 앵커로 고정한다(`MEMENTO_ANCHOR_PERMISSION`) |
| `trusted_origin` | `origin: "user_stated"`로 저장한 기억이 신뢰 등급 3을 받는다. 없으면 2까지다(`MEMENTO_PROVENANCE`) |
| `review_off` | 이 키가 저장한 기억을 검토 대기로 보내지 않는다(`MEMENTO_REVIEW_QUEUE`) |
| `review_all` | 이 키가 저장한 기억을 모두 검토 대기로 보낸다. `review_off`와 함께 쓸 수 없다 |

#### 키 수명

`PATCH /keys/:id`와 `POST /keys`에서 정한다. 보낸 필드만 바뀌고 빈 문자열은 `null`과 같다.

| 필드 | 값 | 설명 |
|-|-|-|
| `expires_at` | 시간대가 있는 ISO 8601 시각 또는 `null` | 이 시각부터 키를 받지 않는다. `Z`나 `+09:00`이 없으면 400이다 |
| `description` | 500자 이하 | 설명 |
| `owner` | 128자 이하 | 소유자 |
| `kind` | `^[a-z][a-z0-9_-]{0,31}$` | 키의 종류 |
| `allowed_cidrs` | IP 대역 배열(최대 64개) 또는 `null` | 이 주소에서 온 요청만 받는다. 빈 배열은 모든 주소를 막는다 |

`allowed_cidrs` 밖에서 온 요청은 틀린 키와 똑같이 401이다. 열려 있던 세션도 다음 확인 때 닫힌다. 프록시 뒤에서 운영한다면 `MEMENTO_TRUSTED_PROXIES`를 먼저 설정한다. `TRUST_PROXY_HOPS`만 쓰면 클라이언트가 `X-Forwarded-For`로 주소를 속일 수 있다.

거부한 이유는 `memento_auth_denied_total{reason}` 지표에 `key_expired`, `key_revoked`, `key_rotated`, `cidr_denied` 등으로 나온다. 키를 새 저장 방식(`secret`)과 옛 방식(`legacy`) 가운데 어디에서 찾았는지는 `memento_api_key_lookup_total{source}`로 센다. 만료와 회전은 애플리케이션 서버의 시계로 판단한다.

#### 키 회전

`POST /keys/:id/rotate`는 새 키를 만들고 이전 키를 잠시 함께 쓸 수 있게 둔다. 그동안 클라이언트의 키를 바꾼다.

1. `{ "graceHours": 24 }`를 보낸다. 0에서 720까지의 정수이고 생략하면 `MEMENTO_KEY_ROTATION_GRACE_HOURS`(기본 24)다.
2. 응답의 `raw_key`를 클라이언트에 넣는다. 이 값은 한 번만 나온다.
3. `previous_valid_until`이 지나면 이전 키는 401을 받는다.

```json
{ "id": "...", "name": "ci-runner", "key_prefix": "mmcp_cirunner_", "raw_key": "mmcp_cirunner_...", "previous_valid_until": "2026-10-04T12:00:00.000Z", "retired_secrets": 1 }
```

- `previous_valid_until`이 지나면 그 전에 연 세션과 OAuth 토큰도 끝난다. 새 키로 연 세션도 한 번 끊기지만, 클라이언트가 새 키로 다시 인증하면 같은 세션으로 이어진다.
- 리프레시 토큰은 `invalid_grant`가 된다. 갱신할 때 `client_secret`으로 새 키를 보내면 계속 쓸 수 있다.
- `graceHours: 0`이면 이전 키와 세션이 바로 끝난다. 닫은 세션 수는 `closed_sessions`다.
- `MEMENTO_SESSION_KEY_RECHECK_MS=0`이면 겹치는 기간이 끝나도 열린 세션은 닫히지 않는다.
- 폐기한 키는 409 `key_revoked`다.

#### 키 폐기와 접근 검토

`POST /keys/:id/revoke`는 `{ "reason": "..." }`(1~500자)를 받는다. 키를 바로 막고 세션을 닫는다. **되돌릴 수 없다.** 이미 폐기한 키는 409 `already_revoked`다. 폐기한 키를 `PUT /keys/:id`로 켜려고 해도 409 `key_revoked`다.

회전이나 폐기는 됐는데 세션을 닫지 못하면 응답에 `warning: "session_close_failed"`가 붙는다. 남은 세션은 다음 확인 때 닫힌다.

`POST /keys/:id/access-review`는 본문 없이 부른다. 지금 시각과 부른 사람이 `access_reviewed_at`, `access_reviewed_by`에 남는다.

#### 보존 기간과 자동 정리

`PUT /keys/:id/retention`은 `{ workspace, max_age_days }`를 받는다. 만든 지 `max_age_days`(1~36500)일이 지난 파편을 다음 정리 때 지운다. `workspace: null`은 키 전체이고, workspace에 정한 값이 우선한다. `max_age_days: null`은 기간을 없앤다. 앵커는 지우지 않는다.

`PUT /keys/:id/retention/scopes`는 workspace 하나의 자동 정리를 바꾼다.

| 필드 | 설명 |
|-|-|
| `workspace` | `null`은 키 전체 |
| `autoLifecycle` | `false`면 자동으로 지우거나 합치거나 계층을 내리지 않는다. `retention.manage` 능력이 더 필요하다 |
| `resumeAfterDays` | 자동 정리를 다시 켤 때 며칠 뒤부터 할지. 0~90, 기본 7. 그 사이에 바뀔 파편을 확인할 수 있다 |
| `noExpiry` | `true`면 보존 기간이 지나도 지우지 않는다 |

`GET /keys/:id/retention/scopes`의 응답:

| 필드 | 설명 |
|-|-|
| `scopes` | 저장한 값(`max_age_days`, `no_expiry`, `auto_lifecycle`, `auto_resume_at`)과 실제로 적용되는 `effective`(`mode`, `modeSource`, `expiry`, `expirySource`) |
| `keyEffective`, `global` | 키 전체와 서버 전체에 적용되는 값 |
| `workspaces` | 이 키의 workspace와 파편 수. 상위 50개 |
| `quota` | 파편 수 상한과 사용량 |

자동 정리를 켜기 전에 `GET /keys/:id/retention/preview?workspace=`로 바뀔 수를 확인한다. 아무것도 바꾸지 않는다. `counts`에는 `expiredDelete`, `permanentDemote`, `reflectionPurge`, `reviewExpire`, `exactDuplicates`, `retentionExpire`가 있다. 미리 셀 수 없는 단계는 `notCounted`에 나온다.

| 메서드 | 경로 | 하는 일 | 능력 |
|-|-|-|-|
| GET | /v1/internal/model/nothing/retention/scopes | 모든 키에서 자동 정리를 껐거나, 다시 켜지기를 기다리거나, 만료하지 않게 한 workspace. 최대 500개 | `key.policy` |
| GET | /v1/internal/model/nothing/workspace-aliases/suggestions | 별칭으로 묶으면 좋을 workspace. `key_id`로 키를 고른다 | `key.policy` |

#### workspace와 사용량

- 별칭을 정하면 그 이름으로 온 요청을 정식 이름으로 바꿔 처리한다. 별칭의 별칭은 만들 수 없다(400).
- `GET /keys/:id/workspaces`는 workspace마다 파편 수(열림, 닫힘, 휴지통, 앵커, 검토 대기), 마지막 저장 시각, 상태(`global`, `key_default`, `not_project`, `alias`, `spelling`, `same_name`)를 보여 준다. `:id`에 `master`를 넣으면 마스터 키의 파편이다.
- `GET /keys/:id/workspace-moves?from=`은 같은 세션의 다른 파편이 쓴 workspace로 옮기도록 추천한다. `from`을 비우면 전역 파편이 대상이다.
- `GET /keys/:id/memory-usage`는 `live`, `closed`, `trash`, `held`, `anchors`, `pending`과 재통합 이력, 끝나지 않은 작업의 수를 돌려준다.
- `GET /keys/:id/stats`의 `usage`에는 `requests30d`, `toolCalls7d`, `toolCalls30d`, `byTool30d`, `lastToolCallDate`, `daily`가 있다. 요청 수에는 접속과 도구 목록 조회까지 들어간다.
- `GET /keys/:id/access`에는 `readableKeyIds`(읽을 수 있는 다른 키), `groupGrants`(고칠 수 있는 다른 키), `groupShareScopes`(workspace를 제한해 공유한 키), `sharedReads`(다른 키가 이 키의 파편을 읽은 기록)가 있다. `sharedReads`의 기간은 `days`(1~90, 기본 7)로 정한다.

### PATCH /v1/internal/model/nothing/keys/:id/policy

키의 정책을 바꾼다. 보낸 필드만 바뀐다. 모르는 필드와 빈 객체는 400이다.

```json
{ "default_mode": "recall-only", "allowed_workspaces": ["proj-a", "proj-b"], "symbolic_hard_gate": true }
```

| 필드 | 값 | 설명 |
|-|-|-|
| `default_mode` | `recall-only`, `write-only`, `onboarding`, `null` | 세션이 mode를 정하지 않았을 때 쓸 [preset](#mode-preset). 마스터 전용인 `audit`은 400이다 |
| `allowed_workspaces` | 문자열 배열 또는 `null` | 쓸 수 있는 workspace. `null`은 제한 없음 |
| `symbolic_hard_gate` | boolean | `true`면 [저장 경고](#저장-경고)가 있는 파편을 저장하지 않는다 |
| `egress_policy` | 객체 또는 `null` | 기억을 외부 LLM으로 보낼지. `null`은 정책 없음. `egress.policy` 능력이 더 필요하다 |

`allowed_workspaces`는 중복을 빼고 최대 64개, 항목마다 128자까지다. 빈 문자열, 앞뒤 공백, 제어 문자는 400이다. 읽기는 목록의 workspace와 전역 파편으로 제한된다. 목록 밖에 저장하면 `workspaceNotAllowed` 경고가 남고, `MEMENTO_WORKSPACE_GATE=true`이면서 `symbolic_hard_gate`를 켠 키에서만 거부한다. 빈 배열을 넣으면 모든 workspace가 목록 밖이 된다. workspace가 없는 저장은 항상 통과한다.

`egress_policy`의 모양은 다음과 같다. 모든 필드를 생략할 수 있다. `approved_providers`는 최대 32개, `workspaces`는 최대 64개다. 판정 방법은 [설정](configuration.md)의 「외부 전송 정책」에 있다.

```json
{
  "local_only": false,
  "approved_providers": ["gemini-cli"],
  "workspaces": { "secret-project": { "local_only": true } }
}
```

응답은 바뀐 정책이다.

```json
{ "success": true, "default_mode": "recall-only", "allowed_workspaces": ["proj-a", "proj-b"], "symbolic_hard_gate": true }
```

바꾼 정책은 늦어도 약 30초 안에 적용된다. 서버가 키 정보를 30초 동안 캐시하고, 바꾸는 순간 진행 중이던 조회가 이전 값을 캐시에 남길 수 있기 때문이다. `default_mode`는 그 뒤에 여는 세션부터 적용된다.

없는 키는 404, 마이그레이션을 적용하지 않은 DB에 `egress_policy`를 보내면 409다.

### 키 그룹

여러 키가 기억을 함께 쓰게 한다. 같은 그룹이 아닌 키끼리는 workspace 이름이 같아도 서로의 파편을 읽지 못한다.

| 메서드 | 경로 | 하는 일 | 능력 |
|-|-|-|-|
| GET | /v1/internal/model/nothing/groups | 그룹 목록과 멤버 수, 파편 수 상한 | `key.manage` |
| POST | /v1/internal/model/nothing/groups | 그룹을 만든다. `{ name, description? }` | `key.manage` |
| DELETE | /v1/internal/model/nothing/groups/:id | 그룹을 지운다 | `key.manage` |
| GET | /v1/internal/model/nothing/groups/:id/members | 멤버와 권한 | `key.manage` |
| POST | /v1/internal/model/nothing/groups/:id/members | 키를 넣는다. `{ key_id, permissions?, shared_workspaces? }` | `key.manage` |
| PATCH | /v1/internal/model/nothing/groups/:gid/members/:kid | 멤버의 권한과 공유할 workspace를 바꾼다. `{ permissions?, shared_workspaces? }` | `key.manage` |
| DELETE | /v1/internal/model/nothing/groups/:gid/members/:kid | 키를 뺀다 | `key.manage` |
| GET | /v1/internal/model/nothing/groups/:id/effective-access | 멤버끼리 실제로 할 수 있는 일(`read`, `link`, `amend`, `forget`, `sharedWorkspaces`) | `key.manage` |
| PUT | /v1/internal/model/nothing/groups/:id/fragment-limit | 그룹 전체의 파편 수 상한. `{ fragment_limit }` | `key.policy` |

| 멤버 권한 | 뜻 | 기본 |
|-|-|-|
| `read` | 다른 멤버가 공유한 파편을 읽는다 | O |
| `share` | 내 파편을 다른 멤버가 읽게 한다 | O |
| `link` | 읽을 수 있는 파편에 연결을 건다 | O |
| `amend` | 읽을 수 있는 파편을 고친다 | - |
| `forget` | 읽을 수 있는 파편을 id로 지운다 | - |

- A에게 `read`가, B에게 `share`가 있어야 A가 B의 파편을 읽는다. `topic`으로 지우는 `forget`은 권한과 관계없이 자기 파편만 지운다.
- `shared_workspaces`를 정하면 그 workspace를 지정한 요청에만 그 workspace와 전역 파편을 보여 준다. 생략하면 모두 공유한다. 두 그룹에 함께 속하면 범위를 합친다.
- 같은 내용이면 내 파편이 공유받은 파편보다 앞에 나온다.
- 다른 키가 본문을 고친 파편은 신뢰 등급이 한 단계 내려간다. 1보다 낮아지지는 않는다.
- 상한을 정하면 멤버 전체의 파편 수를 세고 목록의 `fragment_count`에 보여 준다. 상한에 이르면 저장이 `fragment_limit_exceeded`(`scope: "group"`)로 거부된다. 지금 쓰는 수보다 작게 정하면 400 `limit_below_usage`다.
- 멤버의 권한을 바꾸면 `{ keyId, groupId, permissions, previous }`가 온다. `previous`는 바꾸기 전 권한이다.
- 모르는 권한 이름은 400 `invalid_group_permissions`, 멤버가 아닌 키를 바꾸면 404다.

### 파편

| 메서드 | 경로 | 하는 일 | 능력 |
|-|-|-|-|
| GET | /v1/internal/model/nothing/memory/overview | 전체 파편 수, 유형별·주제별 분포, 최근 활동 | `mem.read` |
| GET | /v1/internal/model/nothing/activity | 최근 활동 10건 | `mem.read` |
| GET | /v1/internal/model/nothing/memory/fragments | 파편 목록 | `mem.read` |
| POST | /v1/internal/model/nothing/memory/fragments | 파편을 만든다. 201 | `mem.write` |
| GET | /v1/internal/model/nothing/memory/fragments/:id | 파편 하나. `revision`은 고칠 때 보내는 번호다 | `mem.read` |
| GET | /v1/internal/model/nothing/memory/fragments/:id/history | 바뀐 이력 | `mem.read` |
| PATCH | /v1/internal/model/nothing/memory/fragments/:id | 파편을 고친다 | `mem.write` |
| DELETE | /v1/internal/model/nothing/memory/fragments/:id | 영구히 지운다. `dryRun=true`는 미리보기, `force=true`는 `permanent` 파편도 지운다 | `mem.delete.hard` |
| GET | /v1/internal/model/nothing/memory/graph?topic=&limit= | 파편과 연결(`nodes`, `edges`). `limit`는 10~1000, 기본 50 | `mem.read` |
| GET | /v1/internal/model/nothing/memory/as-of?as_of=&key_ids= | 그 시각에 열려 있던 파편. 중요한 순서로 최대 200개 | `mem.read` |
| GET | /v1/internal/model/nothing/memory/cross-links | 서로 다른 workspace를 잇는 연결. `key_id`, `workspace`, `limit`, `offset`. 연결을 만든 방법은 `producer`에 있다 | `mem.read` |
| GET | /v1/internal/model/nothing/memory/orphaned-keys | 지워진 키로 저장된 파편 수 | `mem.read` |

`POST`의 본문은 `{ key_id, content, topic, type, keywords?, importance? }`다. 상한을 넘으면 409다.

`PATCH`의 본문은 `{ content?, topic?, type?, keywords?, importance?, is_anchor?, assertion_status?, revision?, dryRun? }`다. 읽을 때 받은 `revision`을 함께 보내면 그사이 다른 사람이 고친 내용을 덮어쓰지 않는다.

| 오류 | 이유 |
|-|-|
| 404 | 없는 파편이다 |
| 409 `revision_conflict` | 그사이 바뀌었다. 지금 값이 `current`에 있다 |
| 409 `duplicate_content` | 같은 본문의 파편이 있다 |
| 409 `permanent_protected` | `permanent` 파편을 `force` 없이 지우려 했다 |

#### 파편 목록의 조건

`GET /memory/fragments`의 질의 매개변수다. [여러 파편 작업](#여러-파편-작업)의 `filter`와 [내보내기](#내보내기)에도 같은 이름을 쓴다.

| 이름 | 설명 |
|-|-|
| `key_id`, `key_ids`, `group_id` | 키 하나, 여러 키(쉼표), 그룹. 마스터 키는 `master`다 |
| `workspace_mode`, `workspace` | `all`(기본), `global`(workspace가 없는 파편), `named`(`workspace`와 같은 파편). `workspace`만 보내면 `named`다 |
| `status` | `active`(열림), `closed`(닫힘), `trash`(휴지통), `held`(보류함), `pending`(검토 대기), `anchor`(앵커), `orphaned`(지워진 키), `all`. 생략하면 휴지통과 보류함을 뺀 전부다 |
| `q`, `topic`, `client` | 본문, 주제, 저장한 클라이언트. 일부만 맞아도 된다 |
| `type`, `case_id`, `assertion_status`, `ttl_tier` | 값이 같은 파편 |
| `session_id` | 세션 ID나 세션 목록의 참조값 |
| `created_from`, `created_to` | 저장한 기간 |
| `is_anchor`, `min_access_count` | 앵커 여부, 최소 접근 횟수 |
| `ids` | 파편 id(쉼표) |
| `suggested_workspace` | 같은 세션의 다른 파편이 이 workspace만 쓴 파편 |

받는 방식은 다음으로 정한다.

| 이름 | 설명 |
|-|-|
| `page`, `limit` | 쪽 번호(기본 1)와 건수(1~100, 기본 20) |
| `cursor` | `cursor=`로 시작하고 다음부터 응답의 `nextCursor`를 보낸다 |
| `include_total=false` | 전체 수를 세지 않고 `total` 대신 `hasMore`를 받는다 |
| `count_only=true` | 수만 받는다 |
| `detail=true` | `assertion_status`, `ttl_tier`, `is_anchor`, `case_id`, `accessed_at`, `valid_to`, `affect`, `workspace`, `workspace_source`, `session_id`, `observed_client`, `review_state`, `trash_kind`, `trash`도 받는다 |

기본 응답은 `items`, `total`, `page`, `limit`이다. 항목에는 `id`, `topic`, `type`, `key_id`, `agent_id`, `content`(앞 200자), `keywords`, `access_count`, `importance`, `created_at`이 있다.

목록이 길면 `cursor`를 쓴다. 응답은 `items`, `hasMore`, `nextCursor`, `limit`이고, 이어 받을 때는 같은 조건을 보낸다. 조건이나 내 권한이 바뀌면 400 `invalid_cursor`가 오므로 `cursor=`로 다시 시작한다. 커서는 `MEMENTO_ACCESS_KEY`로 서명하므로 이 값이 없는 서버는 503 `cursor_unavailable`로 답한다.

### 여러 파편 작업

여러 파편을 한꺼번에 옮기거나 지울 때는 미리보기, 실행, 되돌리기 순서로 한다. 서버는 파편마다 바꾸기 전 값을 저장해 두고 200개씩 처리한다.

| 메서드 | 경로 | 하는 일 | 능력 |
|-|-|-|-|
| POST | /v1/internal/model/nothing/memory/jobs/preview | 작업을 만들고 대상을 센다. 201 | `job.dry_run` |
| GET | /v1/internal/model/nothing/memory/jobs | 작업 목록. `status`, `key_id`, `limit` | `mem.read` |
| GET | /v1/internal/model/nothing/memory/jobs/:id | 작업 하나와 진행 수 | `mem.read` |
| GET | /v1/internal/model/nothing/memory/jobs/:id/items | 파편별 결과. `state`, `limit`(최대 200), `offset` | `mem.read` |
| POST | /v1/internal/model/nothing/memory/jobs/:id/apply | 실행한다. 202 | `job.apply` |
| POST | /v1/internal/model/nothing/memory/jobs/:id/pause | 멈춘다. 처리하던 묶음은 끝낸다. 202 | `job.apply` |
| POST | /v1/internal/model/nothing/memory/jobs/:id/resume | 멈췄거나 실패한 작업을 이어서 한다. 202 | `job.apply` |
| POST | /v1/internal/model/nothing/memory/jobs/:id/rollback | 처리한 파편을 되돌린다. 202 | `job.apply` |

1. `preview`에 `{ kind, params, selection }`을 보낸다. `selection`은 `{ ids: [...] }`나 `{ filter: {...} }`다. 응답의 `id`가 작업 ID, `planned`가 처리할 수다. `summary`에서 빠지는 파편과 이유, 충돌, 끊기는 연결을 확인한다.
2. `apply`를 부른다. 100개가 넘거나 영구 삭제면 `confirmCount`에 `planned`를, 다른 키로 옮기면 `confirmName`에 받을 키의 이름을 넣는다.
3. `GET /memory/jobs/:id`로 진행을 본다. 미리보기 뒤에 바뀐 파편은 건드리지 않고 충돌로 남긴다.
4. 잘못됐으면 `rollback`을 부른다. 그 뒤에 다시 바뀐 파편은 그대로 둔다.

파편별 결과의 `state`는 `planned`, `excluded`, `conflict`, `done`, `undone`, `undo_conflict`, `related`다.

| kind | 하는 일 | params | 더 필요한 능력 |
|-|-|-|-|
| `move` | 다른 workspace로 옮긴다 | `to`(`null`은 전역) | `mem.bulk`, `mem.write` |
| `merge` | workspace 전체를 합친다. 닫힌 파편과 보존 기간도 옮긴다 | `keyId`, `from`, `to`, `createAlias` | `mem.bulk`, `mem.merge` |
| `trash` | 휴지통으로 보낸다. `hold: true`면 자동으로 지우지 않는 보류함으로 보낸다 | `hold` | `mem.bulk`, `mem.delete.soft` |
| `restore` | 휴지통과 보류함에서 꺼낸다 | `workspace`(생략하면 원래 자리) | `mem.bulk`, `mem.delete.soft` |
| `purge` | 영구히 지운다. **되돌릴 수 없다** | `historyOfKey`(키를 비울 때 재통합 이력도 지운다) | `mem.bulk`, `mem.delete.hard` |
| `transfer` | 다른 키로 옮기거나 복사한다 | `toKey`, `copy`, `workspace`, `demoteAnchors` | `mem.bulk`, `mem.write`, `key.manage` |
| `unlink` | 연결을 끊는다. `selection`에 연결 id나 `/memory/cross-links`의 조건을 넣는다 | - | `mem.bulk`, `mem.write` |

- `move`, `trash`, `purge`, `transfer`는 앵커, 검토 대기, 자동 정리를 끈 workspace의 파편을 뺀다. `includeAnchors`, `includePending`, `includeProtected`로 포함한다.
- 옮길 곳에 같은 본문이 있으면 그 파편을 남기고 옮기려던 파편을 닫는다.
- `transfer`를 해도 검색 기록, 피드백, 검토 결정은 원래 키에 남는다.

### 검토와 정리

| 메서드 | 경로 | 하는 일 | 능력 |
|-|-|-|-|
| GET | /v1/internal/model/nothing/review | 검토를 기다리는 파편. 오래된 것부터 | `review.decide` |
| POST | /v1/internal/model/nothing/review/:id/approve | 승인한다 | `review.decide` |
| POST | /v1/internal/model/nothing/review/:id/reject | 거절한다. 파편이 닫힌다 | `review.decide` |
| POST | /v1/internal/model/nothing/review/batch | 한 번에 결정한다. `{ decision: "approve" \| "reject", ids(최대 100), note? }` → `{ decided, skipped }` | `review.decide` |
| GET | /v1/internal/model/nothing/memory/conflicts | 서로 어긋나는 파편의 짝. 최근 100건 | `mem.read` |
| POST | /v1/internal/model/nothing/memory/conflicts/:id/resolve | 어느 쪽이 맞는지 정한다 | `mem.write` |
| GET | /v1/internal/model/nothing/consolidation/cycles | 최근 자동 정리와 바뀐 수. `limit`(1~100, 기본 20) | `mem.read` |
| POST | /v1/internal/model/nothing/consolidation/cycles/:id/rollback | 자동 정리 한 번을 되돌린다 | `mem.bulk` |

**검토.** 목록은 `key_id`, `workspace_mode`, `workspace`, `limit`(1~200, 기본 50), `cursor`로 좁힌다. 항목에는 `id`, `key_id`, `key_name`, `agent_id`, `workspace`, `type`, `topic`, `content_preview`(500자), `review_reasons`, `origin`, `trust_tier`, `is_anchor`, `created_at`, `auto_reject_at`이 있다. 30일 동안 결정하지 않으면 자동으로 거절한다.

| `review_reasons` | 검토로 온 이유 |
|-|-|
| `instruction_override` | 에이전트의 지침을 바꾸려는 글이 들어 있다 |
| `low_trust_directive`, `low_authority_directive` | 믿기 어렵거나 권한이 낮은 출처에서 온 지시문이다 |
| `consolidation_proposal` | 자동 정리가 제안한 변경이다 |
| `anchor_unauthorized`, `anchor_requested` | 앵커 지정 권한이 없는 키의 요청이거나, 함께 온 앵커 지정 요청이다 |
| `mode_all` | 저장한 키에 `review_all`이 있다 |

승인과 거절의 본문은 모두 선택이다.

| 필드 | 설명 |
|-|-|
| `note` | 남길 말. 500자 이하 |
| `idempotencyKey` | 같은 결정을 두 번 처리하지 않게 하는 값. `Idempotency-Key` 헤더로도 보낸다 |
| `applyAnchor` | 승인하면서 앵커로 고정할지. 생략하면 저장한 키에 앵커 권한이 있을 때만 고정한다 |

질의에 `key_ids`를 넣으면 그 키의 파편만 결정한다. 응답은 `decisionId`, `fragmentId`, `decision`, `reviewer`, `keyId`, `decidedAt`, `replayed`, `anchorApplied`, `anchorReason`이다. `anchorReason`은 `not_requested`, `permitted`, `master`, `permission`, `limit`, `permission_off`, `explicit`, `explicit_required`, `declined` 중 하나다. 없는 파편은 404, 이미 결정한 파편과 다른 결정에 쓴 `idempotencyKey`는 409다.

**모순.** 목록은 `status=open`, `key_id`, `workspace_mode`, `workspace`로 좁힌다. 항목에는 `id`와 양쪽 파편의 `*_id`, `*_preview`, `*_topic`, `*_valid_to`, `*_anchor`, `*_workspace`, 결정한 결과 `decision`, `reason`, `resolved_at`이 있다. `resolve`에는 `{ decision, reason? }`을 보낸다. `decision`은 `keep_left`, `keep_right`, `keep_both`, `defer`다. 한쪽을 남기면 다른 쪽은 닫힌다. 닫힐 쪽이 앵커면 409이므로 먼저 앵커를 푼다. 이미 결정한 짝은 처음 결정과 `replayed: true`가 온다.

**자동 정리.** 목록의 항목은 `cycle_id`, `started_at`, `changes`, `rolled_back`, `by_stage`이고 30일 동안 남는다. 되돌리면 닫힌 파편을 다시 열고, 나뉘어 생긴 파편을 지우고, 자동으로 고정한 앵커를 푼다. 합친 파편으로 옮겨 간 연결과 접근 횟수는 돌아오지 않는다. 응답은 `cycle_id`, `reopened`, `deleted`, `unanchored`, `missing`, `skipped`다. 이미 되돌렸거나 없는 기록은 404다.

### 검색

| 메서드 | 경로 | 하는 일 | 능력 |
|-|-|-|-|
| POST | /v1/internal/model/nothing/search | 고른 키의 기억을 recall처럼 검색한다 | `mem.read` |
| GET | /v1/internal/model/nothing/search-events | 최근 `days`일(1~365, 기본 30)의 검색 요약 | `quality.read` |
| GET | /v1/internal/model/nothing/search-events/recent | 최근 검색 기록. `key_ids`, `days`(1~30, 기본 7), `limit`(1~200, 기본 50), `cursor` | `quality.read` |
| GET | /v1/internal/model/nothing/search-events/:id | 검색 하나의 기록 | `quality.read` |
| POST | /v1/internal/model/nothing/search-events/:id/feedback | 그 검색을 평가한다. `{ relevant, sufficient, reason }` | `quality.read` |
| POST | /v1/internal/model/nothing/search-events/:id/replay | 그때 고른 파편이 지금도 있는지 본다. `{ memory: "off" \| "current" }` | `quality.read` |
| GET | /v1/internal/model/nothing/memory/search-events | 최근 `days`일(1~365, 기본 7)의 검색 품질 | `quality.read` |
| GET | /v1/internal/model/nothing/memory/anomalies | 확인이 필요한 파편과 검색 | `quality.read` |

`POST /search`의 본문은 `key_ids`, `keywords`, `text`, `type`, `topic`, `workspace_mode`, `workspace`, `pageSize`, `include_peer_agents`, `sideEffects`다. `sideEffects: "none"`이면 검색 기록과 접근 횟수를 남기지 않고 `searchEventId`는 `null`이다. `access`는 접근 기록만, `all`(기본)은 모두 남긴다. 응답은 `{ fragments, searchPath, searchEventId, count, totalCount }`다.

| 경로 | 응답 |
|-|-|
| `/search-events` | 검색 수, 평균 결과 수, 결과가 없던 비율, 지연 시간(p50, p95), 피드백 수 |
| `/search-events/recent` | `events`(`id`, `key_id`, `created_at`, `result_count`, `search_path`, `latency_ms`, `query_type`)와 `nextCursor` |
| `/search-events/:id` | `event`(`recent`의 필드와 `candidate_count`, `budget_kept`, `selected_fragment_ids`, `selection_reasons`, `filter_keys`) |
| `/search-events/:id/feedback` | `feedback`과 `replayed`. 이미 평가했으면 처음 값이 온다 |
| `/search-events/:id/replay` | `replay`(`eventId`, `mode`, `sideEffects`, `replayKind`, `originalSelectedCount`, `selected`, `unavailableIds`, `searchPath`, `recordedAt`) |
| `/memory/search-events` | `totalSearches`, `avgRelevance`, `avgSufficiency`, `failedQueries`(최근 10건), `searchMetrics`, `pathDistribution`, `latency`, `topKeywords`, `zeroResultRate` |
| `/memory/anomalies` | `qualityUnverified`, `staleFragments`, `staleDays`, `openConflicts`, `failedSearchCount`, `failedSearchDays`, `failedSearches` |

없는 검색 기록은 404다. 다시 보기(`replay`)는 저장해 둔 id와 이유만 쓰고 검색을 새로 하지 않는다. 질문의 원문은 저장하지 않는다.

### 세션과 로그

| 메서드 | 경로 | 하는 일 | 능력 |
|-|-|-|-|
| GET | /v1/internal/model/nothing/stats | 대시보드 통계 | `usage.read` |
| GET | /v1/internal/model/nothing/metrics-summary | 지표 요약 | `usage.read` |
| GET | /v1/internal/model/nothing/sessions | 세션 목록과 아직 reflect하지 않은 세션 수 | `usage.read` |
| GET | /v1/internal/model/nothing/sessions/:id | 세션의 검색과 피드백 | `usage.read` |
| POST | /v1/internal/model/nothing/sessions/:id/reflect | 세션을 지금 reflect한다 | `job.apply` |
| DELETE | /v1/internal/model/nothing/sessions/:id | 세션을 끝낸다 | `job.apply` |
| POST | /v1/internal/model/nothing/sessions/cleanup | 만료된 세션을 정리한다 | `job.apply` |
| POST | /v1/internal/model/nothing/sessions/reflect-all | 남은 세션을 모두 reflect한다 | `job.apply` |
| GET | /v1/internal/model/nothing/logs/files | 로그 파일 목록 | `logs.read` |
| GET | /v1/internal/model/nothing/logs/read | 로그의 끝부분. `file`(필수), `tail`(1~1000, 기본 200), `level`, `search` | `logs.read` |
| GET | /v1/internal/model/nothing/logs/stats | 수준별 건수, 최근 에러, 디스크 사용량 | `logs.read` |

`/stats`에는 파편 수, `apiCallsToday`, `toolCallsToday`, 시스템 사용량, `searchMetrics`, `observability`, `queues`, `healthFlags`, `switches`가 있다.

세션 경로의 `:id`에는 세션 ID가 아니라 목록에 나온 참조값(16자리 16진수)을 넣는다. 세션 ID는 그것만으로 세션을 가로챌 수 있는 값이라 목록에 보여 주지 않는다.

### 서버 설정

설정을 바꾸면 기록이 남고 이전 값으로 되돌릴 수 있다. 항목별 설명은 [관리 콘솔 안내](admin-console-guide.md)에 있다.

| 메서드 | 경로 | 하는 일 | 능력 |
|-|-|-|-|
| GET | /v1/internal/model/nothing/settings | 설정과 지금 값, 최근 기록, 확인이 필요한 항목. `brief=1`이면 설정과 값만 | `settings.read` |
| GET | /v1/internal/model/nothing/settings/state | 적용을 기다리는 변경과 마지막 시작 결과. `{ revision, servers, open, last }` | `settings.read` |
| POST | /v1/internal/model/nothing/settings/check | 저장하지 않고 검사한다. `{ changes }` → `names`, `problems`, `impacts`, `stepUp` | `settings.write` |
| POST | /v1/internal/model/nothing/settings | 저장한다 | `settings.write` |
| GET | /v1/internal/model/nothing/settings/revisions | 바꾼 기록 30건. `before`로 더 오래된 기록. `{ revisions, more }` | `settings.read` |
| POST | /v1/internal/model/nothing/settings/revisions/:id/undo | 그 변경을 되돌린다. `{ id, status, skipped }` | `settings.write` |
| POST | /v1/internal/model/nothing/settings/confirm | 화면 접속에 영향을 주는 변경을 확정한다. `{ kept }` | `settings.security` |
| POST | /v1/internal/model/nothing/settings/restart | 서버를 다시 시작한다. 202 | `settings.security` |
| POST | /v1/internal/model/nothing/settings/test/llm | LLM에 연결해 본다. `{ provider, proof }` | `settings.security` |
| POST | /v1/internal/model/nothing/settings/attention/:item/keep | 확인이 필요한 항목을 이대로 둔다. `{ reason, count }` | `settings.write` |
| DELETE | /v1/internal/model/nothing/settings/attention/:item/keep | 다시 알리게 한다 | `settings.write` |
| GET | /v1/internal/model/nothing/settings/embedding | 임베딩 모델을 바꾸는 작업. `{ rebuild }` | `settings.read` |
| POST | /v1/internal/model/nothing/settings/embedding/preview | 다시 만들 벡터 수와 걸릴 시간. `{ values, proof }` | `settings.security` |
| POST | /v1/internal/model/nothing/settings/embedding | 새 모델로 벡터를 만들기 시작한다. 202 | `settings.security` |
| POST | /v1/internal/model/nothing/settings/embedding/:id/apply | 다 만든 벡터로 바꾼다. `{ id, restarting }` | `settings.security` |
| POST | /v1/internal/model/nothing/settings/embedding/:id/:action | `pause`, `resume`, `cancel`, `drop-previous`(이전 벡터 삭제) | `settings.security` |

`POST /settings`의 본문:

| 필드 | 설명 |
|-|-|
| `changes` | 바꿀 설정과 값 |
| `reason` | 바꾸는 이유. 300자 이하 |
| `base` | 화면을 열 때 받은 `revision`. 그사이 다른 사람이 바꿨으면 저장하지 않는다 |
| `restart` | `true`면 저장하고 다시 시작한다. `settings.security` 능력이 필요하다 |
| `proof` | 다시 인증할 값. `{ masterKey }`, `{ totp }`, `{ recoveryCode }`, `{ password }` 중 하나 |

응답은 `{ saved, id, status, needsRestart, restarting }`이다.

보안에 관한 설정을 바꾸거나 다시 시작할 때는 다시 인증한다. 필요한데 `proof`가 없으면 403 `step_up_required`와 `method`(`master_key`, `totp`, `password`)가 온다. 한 번 인증하면 5분 동안 다시 묻지 않는다. API에서 마스터 키를 직접 보낸 요청에는 묻지 않는다.

| 오류 | 이유 |
|-|-|
| 400 `invalid_settings` | 값이 틀렸다. 항목별 이유가 `problems`에 있다 |
| 400 `no_changes`, `invalid_value` | 바꾼 설정이 없거나 형식이 틀렸다 |
| 400 `key_required` | 모델의 제공자나 주소를 바꿔서 키를 다시 넣어야 한다 |
| 400 `reason_required` | `keep`에 이유가 없다 |
| 403 `step_up_failed` | 다시 인증하지 못했다 |
| 404 `not_found` | 없는 기록, 항목, 작업이다 |
| 409 `stale` | 그사이 다른 사람이 바꿨다. 새 값을 불러온 뒤 저장한다 |
| 409 `applying` | 서버가 새 설정으로 다시 시작하는 중이다 |
| 409 `settings_disabled` | `MEMENTO_SETTINGS_SOURCE=env`라 저장한 설정을 쓰지 않는다 |
| 409 `already_undone`, `changed_since` | 이미 되돌렸거나, 그 뒤에 모두 다시 바뀌었다 |
| 409 `restart_unsupported` | 스스로 다시 시작할 수 없는 환경이다 |
| 409 `already_running`, `wrong_state` | 임베딩 작업이 이미 있거나 지금 할 수 없는 동작이다 |
| 429 `step_up_throttled` | 다시 인증에 여러 번 실패했다 |
| 503 `migration_required` | 설정 표가 없다. 마이그레이션을 적용한다 |
| 503 `step_up_unavailable` | TOTP 봉인 키가 없다 |

### 내보내기

`GET /v1/internal/model/nothing/export`는 파편을 JSON Lines(`application/x-ndjson`)로 내려 준다. `export.data` 능력이 필요하다. 파일 형식은 [버전 정책](api-versioning.md)에 있다.

| 매개변수 | 설명 |
|-|-|
| `key_id`, `key_ids`, `group_id` | 내보낼 키. 하나는 꼭 넣는다 |
| `confirm=full` | 키를 정하지 않고 전체를 내보낸다 |
| `topic`, `type` 등 | [파편 목록의 조건](#파편-목록의-조건). `status`를 생략하면 열린 파편만 나온다 |
| `format_version` | `2`(기본) 또는 `1`. 없으면 `Accept`의 `version`을 쓴다 |
| `include_links` | `false`면 연결을 뺀다 |
| `include_versions` | `true`면 바뀐 이력도 넣는다 |

| 메서드 | 경로 | 하는 일 | 능력 |
|-|-|-|-|
| GET | /v1/internal/model/nothing/export | 내보낸다 | `export.data` |
| POST | /v1/internal/model/nothing/import | 가져온다 | `import.data` |
| POST | /v1/internal/model/nothing/import/resumable?resume_id= | 끊겨도 이어서 할 수 있게 가져온다 | `import.data` |
| GET | /v1/internal/model/nothing/import/resumable?resume_id= | 이어서 하는 가져오기의 상태 | `import.data` |

응답의 `X-Memento-Export-Format-Version` 헤더가 실제 형식 버전이다. 지원하지 않는 버전은 406 `unsupported_export_version`이다. 도중에 오류가 나면 끝 줄 없이 연결이 끊긴다. 끝 줄이 없는 파일을 가져오면 `trailer_missing` 경고가 나온다.

### 가져오기

`POST /import`의 매개변수:

| 매개변수 | 설명 |
|-|-|
| `key_id` | 저장할 키. 생략하면 마스터 키의 파편이 된다 |
| `dryRun` | `true`면 저장하지 않고 결과만 센다 |
| `restore` | `trusted`면 중요도, 계층, 품질 판정까지 파일 값 그대로 되살린다. 형식 버전 2 파일만 되고 JSON 본문에는 쓸 수 없다 |

본문은 두 가지로 보낸다.

| `Content-Type` | 본문 | 상한 |
|-|-|-|
| `application/x-ndjson`, `application/jsonl` | 내보낸 파일 그대로 | 64 MiB |
| `application/json` | `{"fragments": [...], "links": [...], "versions": [...]}`. `links`와 `versions`는 선택이다 | 2 MiB |

파편에는 `content`와 `topic`이 꼭 있어야 한다. `type`을 생략하면 `fact`다.

- 파일에 적힌 `key_id`는 쓰지 않는다. 매개변수의 `key_id`가 없는 키면 404다.
- 응답은 다 끝난 뒤에 온다. 파일이 크면 앞에 있는 프록시의 제한 시간(nginx는 `proxy_read_timeout`)을 늘리거나 [이어서 가져오기](#이어서-가져오기)를 쓴다.
- 메모리를 파일 크기의 3배쯤 쓴다.
- `dryRun`은 끝날 때까지 파편을 잠근다. 다른 작업과 겹치지 않는 시간에 파일당 5000건 안팎으로 나눠서 한다.
- 파일의 어느 값을 그대로 쓰고 무엇을 다시 계산하는지는 [버전 정책](api-versioning.md)에 있다.

```json
{
  "dryRun": false,
  "restore": false,
  "format": { "version": 2 },
  "lines": 12,
  "imported": 9, "duplicates": 2, "skipped": 2, "rejected": 1, "errors": 0,
  "rejected_by_reason": { "input_invalid": 1 },
  "fragments": { "imported": 9, "duplicates": 2, "rejected": 1, "errors": 0 },
  "links": { "imported": 5, "duplicates": 0, "rejected": 0, "errors": 0 },
  "versions": { "imported": 0, "duplicates": 0, "rejected": 0, "errors": 0 },
  "transformed": 0,
  "transformed_by_reason": {},
  "ignored": { "key_id": 0, "is_anchor": 0 },
  "embedding_queued": 9,
  "warnings": [],
  "rejected_samples": [{ "entity": "fragments", "reason": "input_invalid", "line": 4, "detail": "..." }],
  "error_samples": []
}
```

| 필드 | 설명 |
|-|-|
| `imported`, `duplicates`, `rejected`, `errors` | 새로 저장한 수, 이미 있던 수, 거부한 수, 서버 오류로 실패한 수. 파편 하나는 한 곳에만 센다 |
| `skipped` | `duplicates`와 같은 값 |
| `transformed` | 값이 바뀌어 저장된 수. 이유는 `transformed_by_reason`의 `content`(가리거나 자름)와 `importance`(유형별 상한) |
| `ignored` | 파일에 있었지만 쓰지 않은 `key_id`, `is_anchor`의 수 |
| `embedding_queued` | 검색용 벡터를 만들 파편 수 |
| `rejected_samples`, `error_samples` | 거부와 오류의 예. 거부는 최대 20건 |

| 거부 이유 | 뜻 |
|-|-|
| `invalid_json` | 줄이 JSON이 아니다 |
| `invalid_record` | 모르는 종류의 줄이다 |
| `invalid_row` | `content`나 `topic`이 없다 |
| `input_invalid` | 본문이 너무 짧거나 4000자를 넘거나 키워드 형식이 틀렸다 |
| `policy_violation` | hard gate 키의 정책에 걸렸다 |
| `id_conflict` | 같은 id에 다른 본문이 있다 |
| `idempotency_conflict` | 같은 `idempotency_key`를 다른 파편이 쓴다 |
| `database_rejected` | DB가 받지 않는 값이다 |
| `link_invalid`, `link_endpoint_missing` | 연결의 값이 틀렸거나 양 끝 파편이 없다 |
| `version_fragment_missing` | 이력의 파편이 없다 |

| 요청 전체의 오류 | 뜻 |
|-|-|
| 400 `unsupported_format_version` | 읽을 수 없는 형식 버전이다 |
| 400 `no_valid_records` | 알아볼 수 있는 줄이 하나도 없다 |
| 400 | JSON 본문이 깨졌거나 `restore` 값이 틀렸다 |
| 413 | 본문이 너무 크다 |
| 500 | 도중에 실패했다. 그때까지의 결과가 `partial`에 있다 |

같은 파일을 다시 가져와도 이미 있는 파편은 `duplicates`로 세고 넘어간다.

#### 이어서 가져오기

큰 파일을 가져오다 연결이 끊겨도 처음부터 다시 하지 않는다.

1. UUID를 하나 만들어 `POST /import/resumable?resume_id=<UUID>`로 내보낸 파일을 보낸다. `dryRun`은 쓸 수 없다.
2. 끊기면 같은 UUID, 같은 파일, 같은 대상으로 다시 보낸다. 저장한 곳 다음부터 이어진다.
3. 이미 끝난 작업이면 저장된 결과가 온다.

`GET /import/resumable?resume_id=<UUID>`는 `{ status, line, report? }`로 상태를 알려 준다. `running`은 진행 중, `pending`은 파일을 다시 보내면 이어지는 상태, `completed`는 끝난 상태다.

| 오류 | 할 일 |
|-|-|
| 404 `import_job_not_found` | UUID를 확인한다. 여러 버전의 서버를 함께 운영 중이면 이 기능이 있는 서버로 보낸다 |
| 409 `import_in_progress` | 먼저 시작한 요청이 끝난 뒤 다시 보낸다 |
| 409 `import_resume_mismatch` | 파일, 대상 키, 로그인한 계정이 처음과 같은지 확인한다 |

### 감사

관리 API의 변경 요청과 로그인, 기억의 저장·수정·삭제·연결, 앵커 지정, 저장 거부가 감사 기록에 남는다. 기록마다 앞 기록의 해시가 들어 있어 중간을 고치거나 지우면 검증에서 드러난다. 무엇을 기록하고 얼마나 보관하는지는 [설정](configuration.md)에서 정한다.

| 메서드 | 경로 | 하는 일 | 능력 |
|-|-|-|-|
| GET | /v1/internal/model/nothing/audit | 최근 기록부터 | `audit.read` |
| GET | /v1/internal/model/nothing/audit/export?format=jsonl | 오래된 것부터 JSON Lines로 내려받는다 | `audit.export` |
| POST | /v1/internal/model/nothing/audit/verify | 해시가 이어지는지 검증한다 | `audit.read` |

| 매개변수 | 설명 |
|-|-|
| `action` | 행위 이름(`admin.key.policy_update`)이나 `.*`로 끝나는 앞부분(`memory.*`) |
| `actor` | `master`, `anonymous`, `system` 또는 키 ID |
| `target_type`, `target_id` | 대상의 종류(`api_key`, `key_group`, `fragment`, `topic`, `session`)와 ID |
| `outcome` | `success`, `failure`, `denied` |
| `workspace` | workspace 이름 |
| `from`, `to` | 기간(ISO 시각). `to`는 포함하지 않는다 |
| `before` | 이 `seq`보다 앞선 기록. 다음 쪽을 볼 때 응답의 `nextBefore`를 넣는다 |
| `limit` | 1~200, 기본 50. 내보내기에는 쓰지 않는다 |

관리 API의 행위 이름은 앞부분과 동작을 점으로 이은 것이다(예: `admin.key.rotate`).

| 앞부분 | 동작 |
|-|-|
| `admin.auth`, `admin.auth.*` | `totp_enroll`, `logout` |
| `admin.user.*` | `bootstrap`, `create`, `update`, `delete`, `roles_update`, `sessions_revoke`, `totp_reset` |
| `admin.key.*` | `create`, `delete`, `status_update`, `lifecycle_update`, `rotate`, `revoke`, `access_review`, `permissions_update`, `policy_update`, `daily_limit_update`, `fragment_limit_update`, `workspace_update`, `workspace_alias_update`, `retention_update`, `retention_scope_update` |
| `admin.group.*` | `create`, `delete`, `member_add`, `member_remove`, `member_permissions`, `fragment_limit_update` |
| `admin.memory.*` | `fragment_create`, `fragment_update`, `fragment_delete`, `conflict_resolve`, `search`, `search_feedback`, `search_replay`, `job_preview`, `job_start`, `job_pause`, `job_resume`, `job_rollback` |
| `admin.session.*` | `reflect`, `reflect_all`, `close`, `cleanup` |
| `admin.settings.*` | `check`, `change`, `undo`, `confirm`, `restart`, `test_llm`, `attention_keep`, `attention_reopen`, `embedding_preview`, `embedding_start`, `embedding_apply`, `embedding_action` |
| `admin.export`, `admin.import`, `admin.import.resume`, `admin.audit.*` | `export`, `verify` |
| `review.*`, `consolidation.*` | `approve`, `reject`, `batch`, `rollback` |

응답은 `{ events, nextBefore }`다. 기록에는 `seq`, `sourceEvent`, `occurredAt`, `recordedAt`, `action`, `outcome`, `actorKind`, `actorKeyId`, `actorSession`(앞 8자), `actorIp`, `targetType`, `targetId`, `workspace`, `detail`, `prevHash`, `rowHash`가 있다. 감사 표가 없으면 503이므로 마이그레이션을 적용한다.

검증은 처음부터 하거나 `{ "fromSeq": n, "maxRows": n }`으로 나눠서 한다. `maxRows`는 최대 1000000이다.

```json
{
  "ok": false, "checked": 41, "firstSeq": 1, "lastSeq": 41,
  "anchor": "genesis", "anchorHash": "000...0", "headHash": null,
  "complete": false, "broken": { "seq": 42, "reason": "row_hash_mismatch" }
}
```

| 필드 | 설명 |
|-|-|
| `ok` | 어긋난 기록이 없으면 `true` |
| `complete` | 끝까지 확인했으면 `true`. `maxRows`에서 멈추면 `false` |
| `anchor` | 어디서 시작했는지. `genesis`(처음), `checkpoint`(보관 기간이 지나 정리한 곳), `previous_row`(`fromSeq` 바로 앞) |
| `broken` | 처음 어긋난 곳. `reason`은 `row_hash_mismatch`, `prev_hash_mismatch`, `seq_gap`, `prefix_mismatch`(앞부분이 사라짐) |

### 관리 권한

관리자 계정에는 역할을 준다. 역할은 능력의 묶음이고, 전체나 workspace 하나에 줄 수 있다. 역할이 여럿이면 능력을 합친다. 마스터 키는 owner와 같다.

| 역할 | 능력 |
|-|-|
| owner | 전부 |
| admin | `legal_hold.manage`, `erasure.execute`, `admin_user.manage`, `system.update`, `settings.security`를 뺀 전부 |
| reviewer | `mem.read`, `review.decide` |
| auditor | `mem.read`와 `export.data`(본문은 가린다), `audit.read`, `audit.export`, `usage.read`, `quality.read` |
| viewer | `mem.read`, `usage.read`, `quality.read` |
| service | `mem.read`, `mem.write`, `mem.anchor`, `mem.delete.soft`. API 키가 `/me`를 부를 때의 역할이다 |

능력은 다음과 같다.

| 묶음 | 능력 |
|-|-|
| 기억 | `mem.read`, `mem.write`, `mem.anchor`, `mem.delete.soft`, `mem.delete.hard`, `mem.bulk`, `mem.merge`, `review.decide`, `quality.read` |
| 데이터 | `export.data`, `import.data`, `retention.manage`, `legal_hold.manage`, `erasure.request`, `erasure.execute` |
| 키와 workspace | `key.manage`, `key.policy`, `egress.policy`, `ws.create`, `ws.quota`, `oauth_client.manage` |
| 작업 | `job.dry_run`, `job.apply`, `webhook.manage` |
| 운영 | `audit.read`, `audit.export`, `usage.read`, `logs.read`, `admin_user.manage`, `system.update`, `settings.read`, `settings.write`, `settings.security` |

- workspace에 역할을 받은 계정은 `/memory/overview`, `/memory/fragments` 목록과 상세, `/memory/graph`를 `workspace` 매개변수와 함께 부른다. 그룹에 역할을 받은 계정은 자기 그룹과 멤버를 본다. 나머지 라우트는 전체에 역할을 받은 계정만 부를 수 있다. 아니면 403 `full_scope_required`나 아래의 거부가 온다.
- 거부는 403 `{ "error": "Forbidden", "cap", "deniedAt", "reason" }`이다. `deniedAt`은 막힌 단계(`principal`, `capability`, `deny`, `workspace`)다. `GET /me/explain`으로 이유를 자세히 본다.
- auditor에게는 글자로 된 값이 `{ "redacted": true, "sha256", "length" }`로 나온다. id, 유형, 시각, 숫자는 그대로 보인다.
- `GET /me`의 `mode`는 능력의 범위다. `O`는 받은 범위 전체, `W`는 받은 workspace, `M`은 본문을 가림, `S`는 자기 키다.

## 관련 문서

- [설정](configuration.md): 환경 변수와 기본값
- [버전 정책](api-versioning.md): 호환 규칙과 내보내기 파일의 형식
- [관리 콘솔 안내](admin-console-guide.md): 관리 화면 사용법
- [아키텍처](architecture.md): 검색과 정리가 동작하는 방식
- [임베딩](embedding.md): 임베딩 모델 고르기와 바꾸기
- [시험](testing.md): 시험 환경과 실행 방법
