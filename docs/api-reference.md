# API Reference

작성자: 최진호
수정일: 2026-10-03

MCP 도구 상세는 [SKILL.md](../SKILL.md) 참조.

---

## HTTP 엔드포인트

| 메서드 | 경로 | 설명 |
|--------|------|------|
| POST | /mcp | Streamable HTTP. JSON-RPC 요청 수신. MCP-Session-Id 헤더 필요 (초기 initialize 제외) |
| GET | /mcp | Streamable HTTP. SSE 스트림 열기. 서버 측 푸시용 |
| DELETE | /mcp | Streamable HTTP. 세션 명시적 종료 |
| GET | /sse | Legacy SSE. 세션 생성. `Authorization: Bearer` 헤더로 인증한다. `?accessKey=` 쿼리는 기본(`MEMENTO_SSE_QUERY_KEY=deny`)에서 401이고, `allow`로 두면 마스터 키에 한해 받는다. 클라이언트 IP별 요청 제한(`RATE_LIMIT_PER_IP`, 기본 분당 30)을 받으며 `/token`, `/register`, `/authorize`, `initialize`와 같은 버킷을 쓴다. 초과 시 429와 `Retry-After` |
| POST | /message?sessionId= | Legacy SSE. JSON-RPC 요청 수신. 응답은 SSE 스트림으로 전달 |
| GET | /health | 헬스 체크. DB 쿼리(SELECT 1), 세션 상태, Redis 연결을 확인하고 JSON으로 반환. `REDIS_ENABLED=false` 시 Redis는 `disabled`로 표시되며 200 반환. DB 장애 시 503. 마스터 키 인증이 없으면 `{status, timestamp}`만 반환하고, 인증 시 services·workers 상세를 포함한다 |
| GET | /health/live | 프로세스 생존 확인. 인증 없이 항상 200 `{status: "alive", uptime}`. DB와 Redis를 보지 않는다 |
| GET | /health/ready | 준비 확인. 주 DB가 `MEMENTO_HEALTH_READY_DB_TIMEOUT_MS`(기본 2000) 안에 응답하면 200 `{status: "ready"}`, 아니면 503 `{status: "not_ready", reason}`. `reason`은 `db_timeout` 또는 `db_error`. 인증 없음 |
| GET | /metrics | Prometheus 메트릭. prom-client가 수집한 HTTP 요청 카운터, 세션 게이지 등. `MEMENTO_ACCESS_KEY`가 설정되어 있으면 마스터 키 인증 필요(없으면 401) |
| GET | /openapi.json | OpenAPI 3.1.0 스펙. 인증 필수. master key는 Admin REST API 포함 전체 경로를 반환하며, API key는 해당 키의 `permissions` 배열에 맞게 도구 목록이 필터된 스펙을 반환. `ENABLE_OPENAPI=true` 환경변수로 활성화. 비활성 시 404 반환. |
| GET, HEAD | /.well-known/oauth-authorization-server | OAuth 2.0 인가 서버 메타데이터 |
| GET, HEAD | /.well-known/oauth-protected-resource | OAuth 2.0 보호 리소스 메타데이터 |
| GET | /authorize | OAuth 2.0 인가 엔드포인트. PKCE code_challenge 필요 |
| POST | /token | OAuth 2.0 토큰 엔드포인트. authorization_code 교환과 refresh_token 갱신 |
| POST | /authorize | OAuth 2.0 동의 화면 폼 제출 (allow/deny) |
| POST | /register | RFC 7591 동적 클라이언트 등록. IP 기준 rate limit과 프로세스당 시간당 등록 상한(`MEMENTO_DCR_MAX_PER_HOUR`, 기본 100, 0은 상한 없음)을 적용한다. 키에 묶인 등록과 그 밖의 등록은 따로 센다. 상한 초과 시 429와 `Retry-After`(현재 창의 남은 초) |
| POST | /session/rotate | 세션 ID 재발급. 아래 절 참조 |
| POST | /hooks/{client}/{event} | 하네스 훅. `client`는 `claude-code`, `codex`, `event`는 `SessionStart`(context를 `hookSpecificOutput.additionalContext`로 200), `Stop`, `SessionEnd`(요약 후보를 outbox에 기록하고 202). Bearer API 키 인증, `MEMENTO_HOOK_ENDPOINTS=off`이면 404. 상한과 응답 코드는 [configuration.md](configuration.md#훅-엔드포인트), 설정 예시는 [getting-started/hooks.md](getting-started/hooks.md) |
| GET | /v1/internal/model/nothing | Admin SPA. 마스터 키 인증 후 app shell HTML 제공. 미인증 요청은 401과 로그인 페이지를 반환. 데이터 API는 마스터 키 인증 필요 |
| GET | /v1/internal/model/nothing/assets/* | Admin 정적 파일 (admin.css, admin.js). 인증 불필요 |
| POST | /v1/internal/model/nothing/auth | 마스터 키 검증 엔드포인트(관리자 계정 로그인은 아래 「관리자 계정」). IP 기준 rate limit 적용(`/keys` POST, `/import` POST, `/me` GET, `/me/explain` GET도 같다). `MEMENTO_ADMIN_AUTH_BACKOFF=on`이면 연속 5회 실패 뒤 다음 시도를 1, 2, 4초 순으로 최대 60초까지 늦추고 지연 중에는 올바른 키도 429와 `Retry-After`를 받는다 |
| GET | /v1/internal/model/nothing/stats | 대시보드 통계 (파편 수, 오늘 요청 수 `apiCallsToday`, 오늘 도구 호출 수 `toolCallsToday`, 시스템 메트릭, searchMetrics, observability, queues, healthFlags, switches) |
| GET | /v1/internal/model/nothing/activity | 최근 파편 활동 로그 (10건) |
| GET | /v1/internal/model/nothing/metrics-summary | 대시보드 메트릭 요약 |
| GET | /v1/internal/model/nothing/keys | API 키 목록 조회. 정책 열(`default_mode`, `allowed_workspaces`, `symbolic_hard_gate`)과 수명 열(`expires_at`, `description`, `owner`, `kind`, `allowed_cidrs`, `revoked_at`, `revoked_by`, `revoke_reason`, `access_reviewed_at`, `access_reviewed_by`, 회전 겹침 종료 시각 `rotation_overlap_until`)을 포함한다. 질의 `ids`(쉼표로 구분한 키 id, 최대 100개)를 주면 그 키만 돌려주고 없는 id는 빠진다. 형식이 틀리면 400 |
| POST | /v1/internal/model/nothing/keys | API 키 생성. 원시 키는 응답에서 단 1회 반환. `permissions`는 `read`, `write` 중 하나 이상을 담은 배열이며 표지 권한(출처 신뢰 표지 `trusted_origin`, 앵커 지정 권한 `anchor`)을 함께 둘 수 있다. 생략하면 `DEFAULT_PERMISSIONS`. 빈 배열, `null`, 표지 권한만 있는 배열, 그 밖의 값은 400. 검토 대기열 방식 표지 `review_off`(그 키의 검토 표지 끔) 또는 `review_all`(그 키의 모든 쓰기를 검토 대기로 둠) 중 하나도 함께 둘 수 있다. 수명 열(`expires_at`, `description`, `owner`, `kind`, `allowed_cidrs`)을 함께 줄 수 있다(아래 키 수명 절의 규칙) |
| PUT | /v1/internal/model/nothing/keys/:id | API 키 상태 변경 (active ↔ inactive). 폐기한 키의 활성화는 409 `key_revoked` |
| PATCH | /v1/internal/model/nothing/keys/:id | API 키 수명 열 변경(`expires_at`, `description`, `owner`, `kind`, `allowed_cidrs`). 아래 키 수명 절 참조 |
| POST | /v1/internal/model/nothing/keys/:id/rotate | 새 원시 키 발급(응답에서 단 1회). 이전 키는 `graceHours` 동안 유효. 아래 키 수명 절 참조 |
| POST | /v1/internal/model/nothing/keys/:id/revoke | 키와 모든 비밀 폐기. 본문 `{ "reason": "..." }` 필수. 되돌릴 수 없다 |
| POST | /v1/internal/model/nothing/keys/:id/access-review | 접근 검토 서명(검토 시각과 행위자) 기록 |
| GET | /v1/internal/model/nothing/keys/:id/stats | API 키별 사용 통계. 파편 분포와 함께 `usage`(최근 30일 요청 수 `requests30d`, 도구 호출 수 `toolCalls7d`·`toolCalls30d`, 도구별 `byTool30d`, `lastToolCallDate`, 일별 `daily`)를 싣는다. 요청 수는 접속과 도구 목록 조회까지 세고, 도구 호출 수는 실제로 도구를 부른 횟수만 센다 |
| PUT | /v1/internal/model/nothing/keys/:id/daily-limit | API 키 일일 호출 제한 변경. 마스터 키 인증 필요 |
| PUT | /v1/internal/model/nothing/keys/:id/permissions | API 키 권한 변경. 허용 값은 POST와 같다(`read`, `write` 중 하나 이상, 선택 표지 권한 `trusted_origin`, `anchor`, `review_off`, `review_all`). 빈 배열과 표지 권한만 있는 배열은 400이다. `anchor`가 있는 키만 앵커를 지정할 수 있다(`MEMENTO_ANCHOR_PERMISSION`). `trusted_origin`이 있는 키는 remember의 `origin` 주장으로 신뢰 등급 3까지 쓸 수 있고, 없는 키는 2가 상한이다(`MEMENTO_PROVENANCE`). 검토 방식 표지 `review_off`, `review_all`은 둘 중 하나만 둘 수 있고 둘 다 있으면 400이다(`MEMENTO_REVIEW_QUEUE`). 변경 전후 권한을 감사 로그에 남긴다 |
| PUT | /v1/internal/model/nothing/keys/:id/fragment-limit | API 키 파편 할당량 변경. 본문 `{ fragment_limit: integer|null }`(0 이상, null은 상한 없음). 지금 쓰는 파편 수보다 작으면 400 `limit_below_usage`. 응답에 바뀐 `fragment_limit`을 싣고, 없는 키는 404 |
| GET | /v1/internal/model/nothing/keys/:id/access | 이 키의 그룹 접근. `readableKeyIds`(읽을 수 있는 다른 키), `groupGrants`(받은 link, amend, forget 대상 키), `groupShareScopes`(공유 workspace 제한이 있는 키와 그 목록), `sharedReads`(질의 `days` 1~90, 기본 7일 동안 다른 키의 recall 결과에 이 키 파편이 들어간 기록: 읽은 키, recall 수, 파편 수, 마지막 시각) |
| GET | /v1/internal/model/nothing/keys/:id/retention | 보존 정책 목록(`workspace` null은 키 전체, `max_age_days`) |
| PUT | /v1/internal/model/nothing/keys/:id/retention | 보존 정책 설정. `{ workspace: string|null, max_age_days: 1~36500|null }`(null은 삭제). 정리 주기의 `retention_expire` 단계가 created_at이 이 일수보다 오래된 파편을 지운다. workspace 정책이 키 전체 정책보다 우선하고 앵커는 지우지 않는다. 목록에는 일수가 있는 범위만 나오고, null로 일수를 지워도 그 범위의 자동 정리와 만료 없음 설정은 남는다 |
| GET | /v1/internal/model/nothing/keys/:id/retention/scopes | 범위별 자동 정리와 보존 기간. `scopes`(범위마다 저장한 `max_age_days`, `no_expiry`, `auto_lifecycle`, `auto_resume_at`과 실제 적용 값 `effective`: `mode`, `modeSource`, `expiry`, `expirySource`), `keyEffective`, `workspaces`(이 키의 workspace와 파편 수, 상위 50개), `quota`, `global`(`MEMENTO_RETENTION_MODE`, `MEMENTO_RETENTION_AUTO_AFTER` 판정) |
| PUT | /v1/internal/model/nothing/keys/:id/retention/scopes | 범위 하나의 설정. `{ workspace: string|null, autoLifecycle?: boolean, noExpiry?: boolean, resumeAfterDays?: 0~90 }`. `autoLifecycle: false`면 그 범위에서 자동 삭제, 병합, 대체, permanent 강등을 하지 않는다. 꺼진 범위를 `true`로 되돌리면 `resumeAfterDays`일 뒤(기본 7, 0은 바로)부터 정리하고 그 전에는 꺼진 것으로 다룬다. `noExpiry: true`면 그 범위는 보존 기간으로 지워지지 않는다. `autoLifecycle`을 보내면 `retention.manage` 능력이 더 필요하다(없으면 403). 감사 행위는 `admin.key.retention_scope_update`이고 detail에는 바뀐 필드만 담는다 |
| GET | /v1/internal/model/nothing/keys/:id/retention/preview | 질의 `workspace`(비우면 키 전체) 범위에서 자동 정리를 켜면 다음 주기에 손댈 파편 수. `counts`는 `expiredDelete`, `permanentDemote`, `reflectionPurge`, `reviewExpire`, `exactDuplicates`와, 모드와 무관한 보존 기간 만료 `retentionExpire`다. `expiredDelete`와 `permanentDemote`는 정리 주기와 같은 조건으로 세므로 part_of 묶음 보호(`MEMENTO_RETENTION_PROTECT_PART_OF`)로 빠지는 파편은 세지 않는다. 임베딩 비교나 LLM 판정이 필요한 단계는 `notCounted`에 적는다. 아무것도 바꾸지 않는다 |
| GET | /v1/internal/model/nothing/retention/scopes | 모든 키에서 자동 정리가 꺼졌거나 재개를 기다리거나 만료 없음인 범위(최대 500개, `manual`은 지금 꺼진 것으로 다루는지)와 `global` |
| GET | /v1/internal/model/nothing/keys/:id/workspace-aliases | workspace 별칭 목록 |
| PUT | /v1/internal/model/nothing/keys/:id/workspace-aliases | 별칭 설정. `{ alias, workspace|null }`(null은 삭제). 별칭으로 들어온 요청을 정식 이름으로 바꿔 처리한다. 정식 이름이 다른 별칭이거나 별칭이 다른 별칭의 정식 이름이면 400 |
| GET | /v1/internal/model/nothing/workspace-aliases/suggestions | 별칭 후보. 경로형 workspace 가운데 마지막 조각과 같은 일반 workspace가 같은 키에 이미 있는 것. 질의 `key_id`로 키 하나만 볼 수 있다 |
| PATCH | /v1/internal/model/nothing/keys/:id/workspace | API 키의 default_workspace 변경. `{ workspace: "name" }` 또는 `{ workspace: null }` (null=해제) |
| PATCH | /v1/internal/model/nothing/keys/:id/policy | API 키 정책 열 변경. 본문은 `default_mode`, `allowed_workspaces`, `symbolic_hard_gate`, `egress_policy` 중 하나 이상. 아래 절 참조 |
| DELETE | /v1/internal/model/nothing/keys/:id | API 키 삭제(성공 204). 파편(휴지통 포함), 링크 재통합 이력, 끝나지 않은 작업이 있는 키는 삭제하지 않고 409 `{ error: "key_in_use", fragments, trashed, reconsolidations, jobs }`를 돌려준다. 비활성화나 삭제 시 이 프로세스의 그 키 세션이 즉시 닫힌다 |
| GET | /v1/internal/model/nothing/keys/:id/workspaces | 키의 workspace별 파편 수(유효, 닫힘, 휴지통, 앵커, 검토 대기), 마지막 저장 시각, 상태(`global`, `key_default`, `not_project`, `alias`, `spelling`, `same_name`), 별칭. `:id`에 `master`를 쓰면 마스터 키의 파편이다 |
| GET | /v1/internal/model/nothing/keys/:id/workspace-moves | 같은 세션의 다른 파편이 쓴 workspace로 옮길 것을 추천한다. 질의 `from`은 지금 workspace이고, 비우면 전역 파편이 대상이다 |
| GET | /v1/internal/model/nothing/keys/:id/memory-usage | 키에 저장된 파편 수(`live`, `closed`, `trash`, `held`, `anchors`, `pending`), 재통합 이력 수, 끝나지 않은 작업 수 |
| GET | /v1/internal/model/nothing/review | 검토 대기 파편 목록(오래된 순). 질의 `key_id`(`master`는 마스터 키가 쓴 것), `workspace_mode`와 `workspace`(아래 「파편 목록의 조건」과 같다), `limit`(1~200, 기본 50), `cursor`(앞 응답의 `nextCursor`). 항목은 `id`, `key_id`, `key_name`, `agent_id`, `workspace`, `type`, `topic`, `content_preview`(500자), `review_reasons`, `origin`, `trust_tier`, `is_anchor`, `created_at`, `auto_reject_at`(만든 지 30일). 잘못된 값은 400과 `field` |
| POST | /v1/internal/model/nothing/review/:id/approve | 검토 대기 파편 승인. 본문 `note`(500자 이하, 민감 정보는 가려서 저장), `idempotencyKey`(또는 `Idempotency-Key` 헤더, 1~128자 `[A-Za-z0-9._:-]`), `applyAnchor`(불리언). `review_state`를 `approved`로 바꾼다. 보류한 앵커 지정 요청(`anchor_requested`)은 결정 시점 판정(쓰기 경로와 같은 규칙: 키 권한 목록의 `anchor` 또는 `admin`과 `MEMENTO_ANCHOR_LIMIT_PER_KEY` 미만의 살아 있는 앵커 수, 마스터 키 허용, `MEMENTO_ANCHOR_PERMISSION=off`이면 허용)을 통과할 때만 적용하고, 무권한 앵커 요청(`anchor_unauthorized`)은 `applyAnchor: true`일 때만 상한을 확인해 적용하며, `applyAnchor: false`이면 적용하지 않는다. 응답 `decisionId`, `fragmentId`, `decision`, `reviewer`, `keyId`, `decidedAt`, `replayed`(같은 멱등 키의 재요청이면 true, 동시 재요청 포함), `anchorApplied`, `anchorReason`(`not_requested`, `permitted`, `master`, `permission`, `limit`, `permission_off`, `explicit`, `explicit_required`, `declined`). 없는 파편 404, 검토 대기가 아닌 파편 409(`state`), 다른 결정에 쓰인 멱등 키 409(`field: idempotencyKey`). 질의 `key_ids`(쉼표로 구분, 최대 100개, `master`는 마스터 키가 쓴 파편)를 주면 그 키의 파편만 결정하고, 범위 밖 파편은 404로 거절하며 아무것도 바꾸지 않는다 |
| POST | /v1/internal/model/nothing/review/batch | 여러 건을 한 번에 결정한다. 본문 `{ decision: "approve" \| "reject", ids(최대 100), note? }`, 응답 `{ decided, skipped }`. 권한 없는 앵커 요청, 이미 결정한 파편, 없는 파편은 이유와 함께 `skipped`에 나온다 |
| POST | /v1/internal/model/nothing/review/:id/reject | 검토 대기 파편 거절. 본문, 질의 `key_ids`, 응답은 승인과 같다. `review_state`를 `rejected`로 바꾸고 `valid_to`를 설정해 만료 파편으로 만든다. 결정은 `memory_review_decisions`에 남고 감사 기록 `admin review_decision` 한 줄이 남는다 |
| GET | /v1/internal/model/nothing/consolidation/cycles | 최근 정리 주기 목록. 질의 `limit`(1~100, 기본 20). 항목은 `cycle_id`, `started_at`, `changes`(변경 기록 수), `rolled_back`, `by_stage`(`단계:동작`별 건수, 동작은 `closed`, `created`, `anchored`). 기록은 30일 보존한다 |
| POST | /v1/internal/model/nothing/consolidation/cycles/:id/rollback | 한 정리 주기를 되돌린다. 한 트랜잭션에서 닫힌 파편을 다시 열고(importance, ttl_tier 복원) 그 주기의 `superseded_by` 링크를 지우며, 그 주기가 만든 분할 자식을 지우고, 자동 승격한 앵커를 푼다. 승계자로 옮긴 링크와 합산한 access_count는 되돌리지 않는다. 응답 `cycle_id`, `reopened`, `deleted`, `unanchored`, `missing`(이미 없는 파편), `skipped`(이미 열렸거나 앵커가 아닌 파편). 기록이 없거나 이미 되돌린 주기는 404. 감사 기록 `consolidation.rollback` |
| GET | /v1/internal/model/nothing/groups | 키 그룹 목록(멤버 수, `fragment_limit`, 상한이 있으면 멤버 전체 파편 수 `fragment_count`). 그룹 범위 관리자는 자기 그룹만 본다 |
| POST | /v1/internal/model/nothing/groups | 키 그룹 생성 |
| DELETE | /v1/internal/model/nothing/groups/:id | 키 그룹 삭제 |
| GET | /v1/internal/model/nothing/groups/:id/members | 그룹 멤버 목록 |
| POST | /v1/internal/model/nothing/groups/:id/members | 키를 그룹에 추가(`{ key_id, permissions?, shared_workspaces? }`, `shared_workspaces` 생략은 전체 공유) |
| PATCH | /v1/internal/model/nothing/groups/:gid/members/:kid | 멤버 권한과 공유 workspace 변경(`{ permissions?, shared_workspaces? }`, 하나 이상) |
| GET | /v1/internal/model/nothing/groups/:id/effective-access | 멤버 쌍(읽는 키, 대상 키)별 실제 권한 표: `read`, `link`, `amend`, `forget`, 대상 키의 `sharedWorkspaces` |
| PUT | /v1/internal/model/nothing/groups/:id/fragment-limit | 그룹 파편 상한 변경(`{ fragment_limit: integer|null }`). 멤버 키 전체의 살아 있는 파편 수보다 작으면 400 `limit_below_usage`. 상한에 이르면 멤버 키의 저장이 `fragment_limit_exceeded`(`scope: "group"`)로 거부된다 |
| DELETE | /v1/internal/model/nothing/groups/:gid/members/:kid | 그룹에서 키 제거 |
| GET | /v1/internal/model/nothing/memory/overview | 메모리 전체 현황 (유형/토픽 분포, 품질 미검증, superseded, 최근 활동) |
| GET | /v1/internal/model/nothing/memory/search-events?days=N | 검색 이벤트 분석 (총 검색 수, 실패 쿼리, 피드백 통계) |
| GET | /v1/internal/model/nothing/memory/fragments | 파편 검색과 필터. 아래 「파편 목록의 조건」 참조 |
| POST | /v1/internal/model/nothing/memory/fragments | 파편 생성 |
| GET | /v1/internal/model/nothing/memory/fragments/:id | 파편 상세. `revision`은 수정할 때 쓰는 판 번호다 |
| GET | /v1/internal/model/nothing/memory/fragments/:id/history | 파편 변경 이력 |
| PATCH | /v1/internal/model/nothing/memory/fragments/:id | 파편 수정. 본문 `{ content?, topic?, type?, keywords?, importance?, is_anchor?, assertion_status?, revision?, dryRun? }`. `revision`이 지금 판과 다르면 저장하지 않고 409 `revision_conflict`와 지금 값(`current`)을 돌려준다. 본문이 다른 파편과 겹치면 409 `duplicate_content`, 없는 파편은 404 |
| DELETE | /v1/internal/model/nothing/memory/fragments/:id | 파편 삭제. `dryRun=true`는 미리보기, `force=true`는 permanent 파편도 삭제. permanent 보호로 못 지우면 409 `permanent_protected`, 없는 파편은 404 |
| POST | /v1/internal/model/nothing/memory/jobs/preview | 여러 파편 작업의 미리보기. 아래 「여러 파편 작업」 참조 |
| GET | /v1/internal/model/nothing/memory/jobs | 작업 목록(최근 순). 질의 `status`, `key_id`, `limit` |
| GET | /v1/internal/model/nothing/memory/jobs/:id | 작업 하나와 진행 수 |
| GET | /v1/internal/model/nothing/memory/jobs/:id/items | 작업의 파편별 결과. 질의 `state`(`planned`, `excluded`, `conflict`, `done`, `undone`, `undo_conflict`, `related`), `limit`(최대 200), `offset` |
| POST | /v1/internal/model/nothing/memory/jobs/:id/apply | 미리보기한 작업을 실행한다. 202 |
| POST | /v1/internal/model/nothing/memory/jobs/:id/pause | 실행을 멈춘다. 처리하던 묶음까지는 끝난다. 202 |
| POST | /v1/internal/model/nothing/memory/jobs/:id/resume | 멈췄거나 실패했거나 정리가 남은 작업을 이어서 처리한다. 202 |
| POST | /v1/internal/model/nothing/memory/jobs/:id/rollback | 처리한 파편을 되돌린다. 202 |
| GET | /v1/internal/model/nothing/memory/cross-links | 서로 다른 workspace의 파편을 잇는 링크. 질의 `key_id`, `workspace`, `limit`, `offset`. 링크마다 만든 방법(`producer`)이 나온다 |
| GET | /v1/internal/model/nothing/memory/orphaned-keys | 키 표에 없는 키의 파편 수 |
| GET | /v1/internal/model/nothing/memory/anomalies | 이상 징후 집계. `qualityUnverified`(품질 판정 전), `staleFragments`와 `staleDays`(30일 넘게 접근 없음), `openConflicts`(해소 기록이 없고 두 파편이 모두 유효한 같은 키 모순), `failedSearchCount`와 `failedSearchDays`(7일 동안 결과 0건 검색 수), `failedSearches`(결과 0건 검색 최근 10건) |
| GET | /v1/internal/model/nothing/memory/conflicts | 같은 키 파편 사이의 contradicts 링크 최근 100건. `status=open`이면 해소 기록이 없고 두 파편이 모두 유효한 것만. 항목은 `id`, 양쪽 `*_id`, `*_preview`(320자), `*_topic`, `*_valid_to`, `*_anchor`, `*_workspace`, 해소 결과 `decision`, `reason`, `resolved_at`. 질의 `key_id`, `workspace_mode`, `workspace`로 좁히며 어느 한쪽이라도 그 workspace에 있으면 나온다 |
| POST | /v1/internal/model/nothing/memory/conflicts/:id/resolve | 모순 해소 `{ decision: keep_left \| keep_right \| keep_both \| defer, reason? }`. 한쪽을 남기면 다른 쪽을 만료하고 `superseded_by` 링크를 만든다. 만료될 쪽이 앵커이면 409. 이미 해소한 모순은 처음 결정과 `replayed: true` |
| GET | /v1/internal/model/nothing/memory/as-of?as_of=&key_ids= | `as_of` 시각에 유효했던 파편을 중요도 순으로 최대 200개 |
| POST | /v1/internal/model/nothing/search | 키 범위 recall 프록시 (key_ids, keywords, text, type, topic, workspace_mode, workspace, pageSize, sideEffects). `sideEffects`는 `all`(기본), `access`, `none`이다. `none`이면 검색 기록, 학습, 접근 기록을 남기지 않고 응답의 `searchEventId`가 null이다. 그 밖의 값은 400 |
| GET | /v1/internal/model/nothing/search-events | 검색 이벤트 목록 |
| GET | /v1/internal/model/nothing/search-events/recent | 최근 검색 기록(최신 순). 질의 `key_ids`, `days`(1~30, 기본 7), `limit`(1~200, 기본 50), `cursor`(앞 응답의 `nextCursor`). 항목은 `id`, `key_id`, `created_at`, `result_count`, `search_path`, `latency_ms`, `query_type`이다. 잘못된 값은 400 |
| GET | /v1/internal/model/nothing/sessions | 세션 목록 (활동 enrichment, 미반영 세션 수). 세션 id 대신 참조값을 싣는다 |
| GET | /v1/internal/model/nothing/sessions/:id | 세션 상세 (검색 이벤트, 도구 피드백) |
| POST | /v1/internal/model/nothing/sessions/:id/reflect | 수동 reflect 실행 |
| DELETE | /v1/internal/model/nothing/sessions/:id | 세션 종료 |
| POST | /v1/internal/model/nothing/sessions/cleanup | 만료 세션 정리 |
| POST | /v1/internal/model/nothing/sessions/reflect-all | 미반영 세션 일괄 reflect |
| GET | /v1/internal/model/nothing/logs/files | 로그 파일 목록 (크기 포함) |
| GET | /v1/internal/model/nothing/logs/read | 로그 내용 조회 (file, tail, level, search 파라미터) |
| GET | /v1/internal/model/nothing/logs/stats | 로그 통계 (레벨별 카운트, 최근 에러, 디스크 사용량) |
| GET | /v1/internal/model/nothing/memory/graph?topic=&limit= | 지식 그래프 데이터 (nodes + edges). `limit`는 10~1000(기본 50)이고, 응답의 `limit`에 실제로 적용한 값을 싣는다 |
| GET | /v1/internal/model/nothing/export?key_id=&topic= | 파편 JSON Lines 스트림 내보내기(형식 버전 2, 링크와 선택 이력 포함). 아래 「내보내기와 가져오기」 참조 |
| POST | /v1/internal/model/nothing/import | 파편 가져오기(JSON 본문 또는 export 파일 그대로). 아래 「내보내기와 가져오기」 참조 |
| GET | /v1/internal/model/nothing/audit | 감사 기록 목록(최근 순). 아래 「감사」 참조 |
| GET | /v1/internal/model/nothing/audit/export?format=jsonl | 감사 기록 JSON Lines 내보내기(seq 오름차순, 줄마다 해시) |
| POST | /v1/internal/model/nothing/audit/verify | 감사 해시 체인 검증 |
| GET | /v1/internal/model/nothing/me | 요청 주체의 종류, 역할, 가진 능력과 범위. 아래 「관리 권한」 참조 |
| GET | /v1/internal/model/nothing/me/explain?cap=&workspace= | 능력 하나의 판정과 단계별 근거. 아래 「관리 권한」 참조 |
| POST | /v1/internal/model/nothing/auth/totp | 관리자 계정 TOTP 등록 완료 `{ enrollToken, code }`. 성공하면 복구 코드 10개(한 번만)와 세션 쿠키. 아래 「관리자 계정」 참조 |
| POST | /v1/internal/model/nothing/auth/logout | 관리자 계정 세션 계열 폐기와 쿠키 삭제. 마스터 키 주체는 바꾸는 것 없이 200 |
| GET | /v1/internal/model/nothing/admin-users | 관리자 계정 목록(능력 `admin_user.manage`) |
| POST | /v1/internal/model/nothing/admin-users/bootstrap | 첫 owner 생성(마스터 키 주체, 계정 0개일 때만) |
| POST | /v1/internal/model/nothing/admin-users | 계정 생성 `{ username, password, roles }` |
| PATCH | /v1/internal/model/nothing/admin-users/:id | 상태(`active`, `disabled`)와 비밀번호 변경 |
| DELETE | /v1/internal/model/nothing/admin-users/:id | 계정 삭제 |
| PUT | /v1/internal/model/nothing/admin-users/:id/roles | 역할 바인딩 교체 `{ roles: [{ role, workspace? }] }` |
| POST | /v1/internal/model/nothing/admin-users/:id/totp-reset | TOTP와 복구 코드 초기화, 세션 폐기 |
| DELETE | /v1/internal/model/nothing/admin-users/:id/sessions | 계정의 모든 세션 폐기 |
| GET | /v1/internal/model/nothing/settings | 서버 설정과 지금 값. `?brief=1`이면 첫 화면에 쓰는 값만 |
| GET | /v1/internal/model/nothing/settings/state | 적용 대기, 확인 대기, 마지막 기동 결과 |
| POST | /v1/internal/model/nothing/settings/check | 저장하지 않고 값만 검사 |
| POST | /v1/internal/model/nothing/settings | 설정 저장(`changes`, `reason`, `base`, `restart`, `proof`). 보안에 관한 값은 다시 인증이 필요하면 403 `step_up_required` |
| GET | /v1/internal/model/nothing/settings/revisions | 바꾼 기록. `before`로 더 오래된 기록 |
| POST | /v1/internal/model/nothing/settings/revisions/:id/undo | 그 변경을 이전 값으로 되돌리기 |
| POST | /v1/internal/model/nothing/settings/confirm | 확인을 기다리는 설정 유지 |
| POST | /v1/internal/model/nothing/settings/restart | 서버 다시 시작 |
| POST | /v1/internal/model/nothing/settings/test/llm | LLM 연결 시험 |
| POST, DELETE | /v1/internal/model/nothing/settings/attention/:item/keep | 확인이 필요한 항목을 이대로 두기, 다시 알리기 |
| GET, POST | /v1/internal/model/nothing/settings/embedding | 임베딩 모델 변경 작업 조회, 시작(`/preview`, `/:id/apply`, `/:id/:action`) |

키 그룹 멤버 권한: 멤버마다 `permissions` 배열을 둔다. 값은 `read`, `share`, `link`, `amend`, `forget`이고 기본값은 `["read", "share", "link"]`다. 함께 속한 그룹에서 A가 `read`를, B가 `share`를 가지면 A는 B의 파편을 읽는다. recall과 context를 비롯한 읽기 도구가 모두 이 규칙을 따른다. `link`, `amend`, `forget`을 받으면 그렇게 읽을 수 있는 파편에 링크를 걸고, 고치고, id로 지울 수 있다. topic을 지정한 forget은 권한과 상관없이 자기 파편만 지운다. 멤버 목록(`GET .../members`)에는 멤버마다 `permissions`와 `updated_at`이 실린다. 모르는 권한 이름은 400 `invalid_group_permissions`, 멤버가 아닌 키에 대한 `PATCH`는 404로 답한다. 응답은 `{ keyId, groupId, permissions, previous }`다. 감사 이벤트 `admin.group.member_permissions`에도 바뀌기 전과 뒤의 권한이 남는다. 같은 그룹이 아닌 키끼리는 workspace 이름이 같아도 서로의 파편을 읽지 못한다.

공유 workspace: 멤버의 `shared_workspaces`는 그 멤버의 `share`가 열어 주는 workspace 목록이고, NULL이면 전체다. 목록이 있으면 다른 멤버는 요청 workspace가 목록 안일 때만 그 workspace와 전역 파편을 읽는다. 요청 workspace는 명시한 `workspace`이고, 없으면 키의 기본 workspace다. id로 집는 amend, forget, link도 같은 범위 안에서만 된다. 두 그룹의 범위가 다르면 합치고, 한 그룹이라도 전체를 공유하면 제한이 없다.

다른 키의 공유 파편: recall 순위에서 점수에 0.9(`ranking.sharedFragmentFactor`)를 곱하므로 같은 내용이면 내 파편이 앞선다. `amend` 권한을 받은 다른 키가 본문을 고치면 그 파편의 `trust_tier`가 한 단계 내려가는데, 가장 낮게는 1이다. 등급 1인 파편은 context의 ANCHOR와 CORE에 들어가지 않는다.

### 파편 목록의 조건

`GET /memory/fragments`의 질의 매개변수다. 여러 파편 작업의 `selection.filter`에도 같은 이름을 쓴다.

| 이름 | 설명 |
|-|-|
| `key_id`, `key_ids`, `group_id` | 키(`master`는 마스터 키), 키 여러 개, 키 그룹 |
| `workspace_mode`, `workspace` | `all`(기본), `global`(workspace 없는 파편), `named`(`workspace` 값과 같은 파편). `workspace`만 주면 `named`다 |
| `status` | `active`(유효), `closed`(닫힘), `trash`(휴지통), `held`(보류함), `all` |
| `q`, `topic`, `type`, `session_id`, `client` | 본문과 topic은 부분 일치 |
| `created_from`, `created_to` | 만든 시각의 구간 |
| `is_anchor`, `min_access_count`, `ids` | 앵커 여부, 최소 접근 횟수, id 목록(쉼표) |
| `suggested_workspace` | 같은 세션의 다른 파편이 이 workspace만 쓴 파편 |
| `count_only` | `true`면 수만 돌려준다 |

### 여러 파편 작업

여러 파편을 한꺼번에 옮기거나 지우는 일은 미리보기, 실행, 되돌리기 순서로 한다. 서버는 파편마다 바꾸기 전 값을 저장해 두고 200개씩 나눠 처리한다.

1. `POST /memory/jobs/preview`에 `{ kind, params, selection }`을 보낸다. `selection`은 `{ ids: [...] }` 또는 `{ filter: {...} }`다. 응답(201)의 `id`가 작업 id이고, `planned`는 처리할 수, `summary`에는 빠지는 파편과 이유, 충돌, 끊기는 링크가 나온다.
2. `POST /memory/jobs/:id/apply`로 실행한다. 100개를 넘는 작업과 영구 삭제는 `confirmCount`에 `planned`를, 다른 키로 옮기는 작업은 `confirmName`에 대상 키 이름을 보낸다.
3. `GET /memory/jobs/:id`로 진행을 확인한다. 미리보기 뒤에 바뀐 파편은 처리하지 않고 충돌로 남긴다.
4. `POST /memory/jobs/:id/rollback`으로 되돌린다. 작업 뒤에 다시 바뀐 파편은 그대로 둔다.

| kind | 하는 일 | params | 필요한 능력 |
|-|-|-|-|
| `move` | 다른 workspace로 옮긴다 | `to`(null은 전역) | `mem.write` |
| `merge` | workspace 전체를 다른 workspace로 합친다. 닫힌 파편과 보존 정책도 옮긴다 | `keyId`, `from`, `to`, `createAlias` | `mem.merge` |
| `trash` | 휴지통으로 보낸다. `hold`가 true면 자동으로 지우지 않는 보류함으로 보낸다 | `hold` | `mem.delete.soft` |
| `restore` | 휴지통과 보류함에서 꺼낸다 | `workspace`(생략하면 원래 자리) | `mem.delete.soft` |
| `purge` | 영구 삭제한다. 되돌릴 수 없다 | `historyOfKey`(키 전체를 비울 때 재통합 이력도 지운다) | `mem.delete.hard` |
| `transfer` | 다른 키로 옮기거나 복사한다 | `toKey`, `copy`, `workspace`, `demoteAnchors` | `key.manage`, `mem.write` |
| `unlink` | 링크를 끊는다 | `selection`에 링크 id나 `GET /memory/cross-links`와 같은 조건 | `mem.write` |

미리보기에는 `job.dry_run`, 실행과 되돌리기에는 `job.apply`와 `mem.bulk`도 필요하다. 모든 라우트는 전역 범위를 요구한다. `move`, `trash`, `purge`, `transfer`는 앵커, 검토 대기, 자동 정리를 끈 범위의 파편을 기본으로 빼며 `includeAnchors`, `includePending`, `includeProtected`로 포함한다. 옮길 곳에 같은 본문의 파편이 있으면 그 파편을 남기고 옮기려던 파편을 닫는다. `transfer`를 해도 검색 기록, 피드백, 검토 결정은 원래 키에 남는다.

### 내보내기와 가져오기

형식 버전과 호환 규칙은 [API와 export 형식 버전 정책](api-versioning.md)이 정한다.

내보내기 `GET /export`

| 질의 매개변수 | 설명 |
|-|-|
| `key_id`, `key_ids`, `group_id` | 범위. 하나는 필수이며 전체는 `confirm=full`일 때만 내보낸다 |
| `topic`, `type` | 주제(부분 일치), 유형 필터 |
| `format_version` | `2`(기본) 또는 `1`. 없으면 `Accept`의 `version` 매개변수, 그것도 없으면 `2`. 읽을 수 없는 값은 406 `unsupported_export_version`과 지원 목록 |
| `include_links` | `false`이면 링크 줄을 싣지 않는다(버전 2) |
| `include_versions` | `true`이면 수정 이력 줄을 싣는다(버전 2) |

응답은 `application/x-ndjson`이며 `X-Memento-Export-Format-Version`과 `Vary: Accept` 헤더가 실린다. 버전 2의 첫 줄은 머리 줄, 마지막 줄은 끝 줄이다. 줄을 보낸 뒤 오류가 나면 끝 줄 없이 연결을 닫으며, 가져오기는 끝 줄이 없는 파일에 `trailer_missing` 경고를 낸다. 파편은 id 순 묶음으로 읽는다.

가져오기 `POST /import`

| 질의 매개변수 | 설명 |
|-|-|
| `key_id` | 기록 대상 키. 없으면 마스터 범위(`key_id` NULL). 없는 키는 404. 파일 행의 `key_id`는 읽지 않는다 |
| `dryRun` | `true`이면 같은 경로로 처리하고 끝에 되돌린다. 집계는 실제 실행과 같고 관문 지표는 남기지 않는다. 하나의 트랜잭션이라 기록한 행의 잠금을 끝날 때까지 쥐므로 같은 파편을 쓰는 작업과 겹치지 않을 때 파일당 파편 줄 5000개 안팎으로 나누어 실행한다 |
| `restore` | `trusted`이면 저장된 값을 되살리는 가져오기(형식 버전 2 파일만, 감사 로그에 기록). 다른 값은 400 |

본문은 JSON `{"fragments": [...], "links": [...], "versions": [...]}`(`links`와 `versions`는 선택, 있으면 버전 2 파일로 본다) 이거나, `Content-Type`이 `application/x-ndjson` 또는 `application/jsonl`인 export 파일 그대로다. JSON 본문 상한은 2 MiB이고 더 큰 가져오기는 64 MiB까지 받는 ndjson 본문을 쓴다. ndjson 본문은 전부 읽은 뒤 줄로 나누어 처리하므로 최대 크기에서 메모리를 본문 크기의 3배 안팎까지 쓴다. 응답은 가져오기가 끝난 뒤에 나가므로 앞단 프록시(nginx 등)의 읽기 제한 시간(`proxy_read_timeout`)을 파일 크기에 맞게 늘리거나 파일을 나누어 보낸다. 파편 줄은 `content`와 `topic`이 필요하고 `type`은 생략하면 `fact`다. 줄마다 의미 쓰기 관문을 거쳐 FragmentWriter로 기록하며 파편 줄마다 트랜잭션을 연다. 새로 기록한 파편은 임베딩 큐에 올린다.

응답 예(필드 구조):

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

- 최상위 `imported`, `duplicates`, `rejected`, `errors`는 파편 집계이고 `skipped`는 `duplicates`와 같은 값이다. 한 행은 imported, duplicates, rejected, errors 중 하나에만 들어간다.
- `rejected_by_reason`의 사유: `invalid_json`(줄이 JSON이 아님), `invalid_record`(알 수 없는 줄 종류나 버전 1 파일의 링크, 이력 줄), `invalid_row`(`content`나 `topic` 없음), `input_invalid`(관문 거부: 최소 품질 미달, 4000자 초과, 형식이 잘못된 키워드), `policy_violation`(hard gate 키의 정책 위반), `id_conflict`(같은 id에 다른 본문, 동시 가져오기로 방금 만들어진 같은 본문은 다시 확인해 duplicates로 센다), `idempotency_conflict`(다른 행이 쓰는 `idempotency_key`), `database_rejected`(값 때문에 DB가 거부), `link_invalid`, `link_endpoint_missing`, `version_fragment_missing`. 거부 건수는 모두 세고 `rejected_samples`에는 최대 20건만 싣는다.
- `duplicates`는 같은 본문이 이미 있는 행(키 범위)이다. 같은 파일을 다시 가져오면 모든 행이 `duplicates`다.
- `errors`는 행 문제가 아닌 DB 실패다. 이 경우 요청은 500이며 그때까지의 집계가 `partial`에 담긴다.
- `transformed`는 새로 기록한 행 중 값이 파일과 달라진 행 수이고 `transformed_by_reason`이 사유별 건수다. `content`는 관문이 본문을 바꾼 경우(저장 길이 절삭, 마스킹, 공백 제거), `importance`는 저장 시 유형별 상한이 값을 낮춘 경우다. 한 행이 두 사유에 해당하면 `transformed`에는 한 번, 사유마다 한 번 센다.
- `ignored`는 파일에 있었지만 반영하지 않은 `key_id`와 `is_anchor`(소유자 경로가 아닌 경우) 행 수다.
- 읽을 수 없는 형식 버전은 400 `unsupported_format_version`, 머리 줄도 끝 줄도 없고 알아볼 수 있는 기록이 하나도 없는 입력은 400 `no_valid_records`(집계는 `partial`), 깨진 JSON 본문은 400, 크기 초과는 413이다. `{"fragments": [...]}` 형태의 JSON 본문은 파일이 아니라 버전 2 구조의 요청 본문으로 처리하며 버전 1 폐지 표시를 붙이지 않고 `restore=trusted`는 받지 않는다.

### 감사

GET이 아닌 관리 요청, 관리 로그인, 기억 쓰기(remember, amend, forget, link), 앵커, 쓰기 관문 거부가 `admin_audit_events` 해시 체인에 기록된다. 기록 범위, detail 규칙, 체인 구조, 스위치는 [configuration.md](configuration.md#감사-표)에 있다.

목록 `GET /audit`

| 질의 매개변수 | 설명 |
|-|-|
| `action` | 행위 이름(`admin.key.policy_update`) 또는 `.*`로 끝나는 접두어(`admin.*`, `memory.*`) |
| `actor` | `master`, `anonymous`, `system` 또는 키 id |
| `target_type`, `target_id` | 대상 유형(`api_key`, `key_group`, `fragment`, `topic`, `session`)과 id |
| `outcome` | `success`, `failure`, `denied` |
| `workspace` | workspace 이름 |
| `from`, `to` | 발생 시각 구간(ISO 시각, `to`는 포함하지 않는다) |
| `before` | 이 seq보다 작은 행만(이어 보기 커서) |
| `limit` | 1~200, 기본 50 |

응답은 `{ "events": [...], "nextBefore": n | null }`이다. 행은 `seq`, `sourceEvent`, `occurredAt`, `recordedAt`, `action`, `outcome`, `actorKind`, `actorKeyId`, `actorSession`(앞 8자), `actorIp`, `targetType`, `targetId`, `workspace`, `detail`, `prevHash`, `rowHash`를 담는다. `nextBefore`는 쪽이 가득 찼을 때 다음 쪽의 `before` 값이다. 형식이 틀린 매개변수는 400과 `field`, 감사 표가 없으면(migration-056 미적용) 503이다.

내보내기 `GET /audit/export?format=jsonl`은 같은 조건(`limit` 제외)의 행을 seq 오름차순으로 한 줄에 하나씩 내려 준다(`application/x-ndjson`, `audit-events.jsonl`). `format`은 `jsonl`만 받는다. 줄마다 `prevHash`와 `rowHash`가 있어 조건 없이 내보낸 파일은 밖에서 같은 규칙으로 다시 검증할 수 있다.

검증 `POST /audit/verify`의 본문은 선택이다(`{ "fromSeq": n, "maxRows": n }`, `maxRows` 기본과 상한 1000000). 응답 예(필드 구조):

```json
{
  "ok": false, "checked": 41, "firstSeq": 1, "lastSeq": 41,
  "anchor": "genesis", "anchorHash": "000...0", "headHash": null,
  "complete": false, "broken": { "seq": 42, "reason": "row_hash_mismatch" }
}
```

`anchor`는 `genesis`(seq 1부터), `checkpoint`(보존 정리가 남긴 기준점 행의 경계 해시), `previous_row`(`fromSeq` 바로 앞 행)다. `broken.reason`은 `row_hash_mismatch`, `prev_hash_mismatch`, `seq_gap`, `prefix_mismatch`(기준점 없이 앞부분이 사라짐)이다. `complete`는 끝까지 확인했을 때 `true`이고 `maxRows`에서 멈추면 `false`다. 내보내기와 검증 요청도 각각 `admin.audit.export`, `admin.audit.verify`로 기록되고, 목록 조회(`GET /audit`)는 기록하지 않는다. 행은 seq(기록 순서) 기준이며 `occurredAt` 순서와 다를 수 있다.

### 관리 권한

관리 API 요청은 라우트마다 요구 능력을 선언한 라우트 표(`lib/admin/admin-route-table.js`)로 판정한다. 집행은 항상 켜져 있다. 마스터 키(Bearer 또는 마스터 키 로그인 세션)는 owner이며 모든 라우트를 통과한다. 라우트 표에 없는 경로는 owner 전용 능력(`system.update`)을 요구한다. 거부는 403 `{ "error": "Forbidden", "cap", "deniedAt", "reason" }`이고, GET이 아닌 요청의 거부는 감사 기록에 `denied`로 남는다.

능력은 `mem.read`, `mem.write`, `mem.anchor`, `mem.delete.soft`, `mem.delete.hard`, `mem.bulk`, `mem.merge`, `review.decide`, `export.data`, `import.data`, `key.manage`, `key.policy`, `egress.policy`, `ws.create`, `ws.quota`, `retention.manage`, `legal_hold.manage`, `erasure.request`, `erasure.execute`, `job.dry_run`, `job.apply`, `audit.read`, `audit.export`, `webhook.manage`, `usage.read`, `quality.read`, `logs.read`, `oauth_client.manage`, `admin_user.manage`, `system.update`, `settings.read`, `settings.write`, `settings.security`이다. `logs.read`는 서버 로그 파일(요청 경로, 클라이언트 주소, 원본 오류 문구를 담는다) 조회 능력이며 owner와 admin만 가진다. 역할은 능력 묶음(프리셋)이며 Core 프리셋은 6종이다. 방식 O는 바인딩 범위 전체, W는 바인딩 workspace 한정, M은 메타만(내용은 해시와 길이), S는 키 범위 한정이다.

| 프리셋 | 능력 |
|-|-|
| owner | 전부(O) |
| admin | `legal_hold.manage`, `erasure.execute`, `admin_user.manage`, `system.update`를 뺀 전부(O) |
| reviewer | `mem.read`(W), `review.decide`(W) |
| auditor | `mem.read`(M), `export.data`(M), `audit.read`, `audit.export`, `usage.read`, `quality.read`(O) |
| viewer | `mem.read`, `usage.read`, `quality.read`(W) |
| service | `mem.read`, `mem.write`, `mem.anchor`, `mem.delete.soft`(S) |

결정 표:

1. 주체: 마스터 키는 owner, 관리자 세션은 역할 바인딩의 합집합, API 키는 service 프리셋 안에서 `permissions` 변환이 준 능력(`read`는 `mem.read`, `write`는 `mem.write`와 `mem.delete.soft`, `anchor`는 `mem.anchor`).
2. 능력 집합은 바인딩 프리셋 능력의 합집합에서 명시 거부를 뺀 것이다. 거부가 앞선다.
3. workspace 범위는 그 능력을 주는 바인딩의 workspace(전역 바인딩은 전체)와 키 `allowed_workspaces`(API 키, NULL은 제한 없음)와 범위 행(행이 하나라도 있으면 행에 없는 조합은 거부)의 교집합이다.
4. 능력이 있고 대상 workspace가 범위 안이면 허용이다. 대상 workspace가 없는 요청(전역 대상)은 범위가 전체일 때만 허용이다. 거부는 멈춘 단계(`principal`, `capability`, `deny`, `workspace`)와 사유를 남긴다.

허용 판정의 방식은 대상을 덮는 바인딩(대상 workspace에 바인딩된 것과 전역 바인딩, 전역 대상이면 전역 바인딩만)에서 가장 넓은 것을 고른다. 질의 범위(`scope`)는 그 방식을 준 바인딩에 전역 바인딩이 있고 범위가 전체일 때만 전체이고, 그 밖에는 대상 workspace 하나다. 예를 들어 workspace A의 viewer이면서 전역 auditor인 주체는 `workspace=A` 목록을 A로만 걸러 그대로 받고, 다른 workspace와 전역 대상은 가린 값으로 받는다.

라우트의 요구 능력: `/stats`, `/metrics-summary`, `/sessions`, `/sessions/:id`는 `usage.read`, `/activity`, `/memory/overview`, `/memory/fragments`(목록, 상세, 이력), `/memory/graph`, `POST /search`는 `mem.read`, `/memory/search-events`, `/memory/anomalies`, `/search-events`는 `quality.read`, `/logs/*`는 `logs.read`, 파편 생성과 수정은 `mem.write`, 파편 삭제는 `mem.delete.hard`, 키와 그룹 목록, 생성, 상태 변경, 삭제, 키별 통계와 키 수명(수명 열 변경, 회전, 폐기, 접근 검토)은 `key.manage`, 일일 한도, 권한(앵커 권한 `anchor` 포함), 파편 할당량, workspace, 정책 변경은 `key.policy`(정책 변경이 `egress_policy`를 바꾸면 `egress.policy`도), `/review`와 그 승인, 거절은 `review.decide`(전역 대상), `/consolidation/cycles`는 `mem.read`, 그 되돌리기는 `mem.bulk`(전역 대상), `/review/batch`는 `review.decide`(전역 대상), `/memory/jobs` 조회와 `/memory/cross-links`, `/memory/orphaned-keys`, `/keys/:id/workspaces`, `/keys/:id/workspace-moves`, `/keys/:id/memory-usage`는 `mem.read`(전역 대상), 작업의 미리보기는 `job.dry_run`, 실행과 되돌리기는 `job.apply`와 작업 종류별 능력(전역 대상), 세션 정리, 일괄 reflect, 수동 reflect, 세션 종료는 `job.apply`, `/audit`, `POST /audit/verify`는 `audit.read`, `/audit/export`는 `audit.export`, `/export`는 `export.data`, `/import`는 `import.data`, `/settings` 조회는 `settings.read`, 변경은 `settings.write`, 보안에 관한 설정과 비밀값, 재시작, 연결 시험, 임베딩 모델 변경은 `settings.security`다. 범위 종류가 workspace인 라우트(`/memory/overview`, `/memory/fragments` 목록과 상세, `/memory/graph`)는 질의 매개변수 `workspace`를 대상으로 쓰고, 나머지(파편 이력, `/export` 포함)는 전역 대상이다. 관리 모듈 밖의 기억 경로(MemoryManager, 검색 집계, 내보내기, 가져오기, 세션 반영)를 부르는 처리기는 질의 범위가 전체가 아니면 403 `full_scope_required`다. 세션 경로(`/sessions/:id`, `/sessions/:id/reflect`)는 `/sessions` 목록이 돌려준 세션 참조값(16자리 16진수)만 받으며, 그 밖의 값은 라우트 표에 없는 경로(owner 전용)로 판정한다.

관리 처리기가 기억 표(fragments, fragment_links, search_events, tool_feedback 등)를 읽는 질의에는 판정 범위 술어가 붙는다(`lib/admin/ScopeFilter.js`). 범위 전체는 `TRUE`, workspace 목록은 `workspace = ANY($n)`, `fragment_links`는 양 끝 파편이 모두 목록 안인 링크만, workspace 열이 없는 그 밖의 표는 범위 전체일 때만 `TRUE`이고, 판정을 거치지 않은 요청은 `FALSE`(빈 결과)다. 메타만 판정(auditor의 `mem.read`, `export.data`)의 응답은 허용 목록에 있는 값만 남긴다. 숫자, 참거짓, null과 식별자 필드(`id`, `fragment_id`, `from_id`, `to_id`, `key_id`), 열거 필드(`type`, `kind`, `relation_type`, `direction`, `ttl_tier`, `assertion_status`, `resolution_status`, `query_type`), 시각 필드(`created_at` 등)의 형식에 맞는 값, 집계 필드의 숫자 문자열만 그대로이고 그 밖의 문자열은 `{ "redacted": true, "sha256", "length" }`, 식별자 형식이 아닌 객체 키는 `redacted_<해시 12자>`가 된다.

`GET /me`는 요청 주체 자신의 정보다.

```json
{
  "principal": { "kind": "api_key", "id": "<key id>", "roles": ["service"] },
  "capabilities": [ { "cap": "mem.read", "mode": "S", "range": { "all": false, "workspaces": ["team-a"] } } ]
}
```

`GET /me/explain?cap=<능력>&workspace=<이름>`은 결정 표의 판정을 돌려준다. 필드는 `allowed`, `cap`, `workspace`, `principal`, `mode`, `redact`, `range`, `deniedAt`, `reason`, `steps`(단계별 `ok`와 근거, API 키는 `permissions` 포함)다. `cap`이 없거나 모르는 능력이면 400 `field: "cap"`, `workspace`가 128자를 넘거나 제어 문자를 담으면 400 `field: "workspace"`다. 두 라우트는 마스터 키와 API 키 Bearer 모두 부를 수 있고 요청 주체 자신의 판정만 담는다. API 키 Bearer는 이 두 라우트에서만 관리 API 주체가 되며, 다른 관리 라우트에서는 401이다. 두 라우트는 관리 인증 지연(`MEMENTO_ADMIN_AUTH_BACKOFF`) 중이면 키 조회 없이 429이고, 토큰이 마스터 키든 아니든 API 키 조회를 한 번 하며, 틀린 Bearer는 다른 관리 라우트와 같이 관리 인증 실패로 센다. 활성 API 키 인증은 지연 집계를 지우지 않는다.

### 관리자 계정

`MEMENTO_ADMIN_USERS=on`(기본)이고 계정이 하나 이상 있으면 관리자 계정으로 로그인할 수 있다. 계정이 없거나 `off`이면 마스터 키만 받는다.

- 로그인: `POST /auth`, Authorization 헤더 없이 `Content-Type: application/json`과 `{ "username", "password", "totp" }`(또는 `"recoveryCode"`). 성공하면 200 `{ ok, user: { id, username }, csrf }`와 쿠키 `mmcp_admin`(HttpOnly, SameSite=Strict), `mmcp_csrf`. 실패는 원인과 관계없이 401 `{ "error": "Invalid credentials" }`, 지연 중이면 429와 `Retry-After`. owner나 admin 역할이 TOTP 등록 전이면 200 `{ enrollRequired: true, enrollToken, secret, otpauthUri, expiresInSec }`이고 `POST /auth/totp`로 마친다. 봉인 키가 없으면 503 `totp_seal_key_missing`. `Origin`이 있으면 허용 출처여야 한다(403 `csrf_origin_mismatch`).
- 세션 요청: 쿠키로 인증한다. GET, HEAD, OPTIONS 밖의 요청은 `Origin`(자기 출처 또는 `ADMIN_ALLOWED_ORIGINS`)과 `X-CSRF-Token: <mmcp_csrf 값>`이 필요하고, 어긋나면 403 `csrf_origin_missing`, `csrf_origin_mismatch`, `csrf_token_missing`, `csrf_token_mismatch`다.
- 주체: 계정 세션은 `GET /me`에서 `principal.kind = "admin_session"`, `roles`(바인딩의 역할), `username`이다. 능력과 범위는 역할 바인딩으로 「관리 권한」의 결정 표가 정한다(전역 바인딩은 전체, workspace 바인딩은 그 workspace).
- 계정 관리 오류: 입력 오류 400 `{ field, reason }`(`password`: `too_short`, `too_long`, `blank`, `control_char`; `username`: `format`; `roles`: `unknown_role`, `owner_must_be_global`, `workspace_format`), 409 `last_owner`, `username_taken`, `bootstrap_required`, `already_bootstrapped`, 404 없는 계정, 해시 대기열이 차면 503.
- 응답의 계정 값에는 비밀번호 해시와 TOTP 비밀이 없다(`id`, `username`, `status`, `roles`, `totpEnabled`, `createdAt`, `updatedAt`, `lastLoginAt`, `createdBy`). 설정과 운영 규칙은 [configuration.md](configuration.md#관리자-계정)에 있다.

### /health 엔드포인트 정책

| 의존성 | 분류 | down 시 응답 |
|--------|------|-------------|
| PostgreSQL | 필수 | 503 (unhealthy) |
| Redis | 선택 | 200 (degraded). `REDIS_ENABLED=false`면 200 (healthy, redis=disabled) |

Redis가 비활성화(`REDIS_ENABLED=false`)되면 healthy(200), 연결에 실패하면 degraded(200)를 반환합니다.
L1 캐시와 Working Memory가 비활성화되지만 핵심 기억 저장/검색은 PostgreSQL만으로 동작합니다.

인증 방식은 두 가지다. Streamable HTTP는 `initialize` 요청 시 `Authorization: Bearer <MEMENTO_ACCESS_KEY>` 헤더로 인증하며 이후 세션으로 유지된다. Legacy SSE도 `Authorization: Bearer` 헤더로 인증하는 것을 기본으로 한다. `/sse?accessKey=<MEMENTO_ACCESS_KEY>` 쿼리 파라미터는 기본에서 받지 않는다. `MEMENTO_SSE_QUERY_KEY=allow`로 두면 마스터 키에 한해 받는다. 쿼리 값은 프록시 접근 로그에 남는다.

### HTTP 응답 헤더 — Rate Limit

할당량(fragment_limit)이 설정된 API 키로 MCP 도구를 호출할 때 아래 헤더가 응답에 포함된다.

| 헤더 | 설명 |
|------|------|
| `X-RateLimit-Limit` | 키에 설정된 파편 총 허용 수 |
| `X-RateLimit-Remaining` | 현재 남은 파편 수 |
| `X-RateLimit-Resource` | 측정 대상 리소스 식별자 (`fragments`) |

master key (keyId=null) 또는 limit=null인 키는 헤더를 생략한다. 사용량 캐시 TTL은 10초이다.

클라이언트 소비 예시 (curl):
```
HTTP/1.1 200 OK
X-RateLimit-Limit: 5000
X-RateLimit-Remaining: 4880
X-RateLimit-Resource: fragments
```

### RBAC (Role-Based Access Control)

모든 MCP 도구 호출은 RBAC 검증을 통과해야 한다.

- master key (`MEMENTO_ACCESS_KEY`): 신뢰된 인증 결과의 명시적 `isMaster=true`로 판정하며 모든 도구를 호출할 수 있다. `permissions=null`이나 `keyId=null`만으로 master 권한을 추론하지 않는다.
- API key (`mmcp_xxx`): 키 생성 시 지정된 `permissions` 배열 기준으로 도구 접근이 제한된다. 배열에 필요한 권한이 없으면 즉시 거부된다.
- `TOOL_PERMISSIONS` 맵에 등록된 도구만 호출할 수 있다. 맵에 없는 도구명은 master key를 포함한 모든 호출에서 거부된다. 새 도구는 `TOOL_PERMISSIONS`에 반드시 등록해야 한다.
- 권한 레벨은 세 가지다: `read`(recall/context 등), `write`(remember/forget/amend 등), `admin`(memory_consolidate/apply_update 등). `admin` 권한만으로 master 전용 도구를 우회할 수는 없다.
- 권한이 없는 도구를 호출하면 JSON-RPC 오류 `-32001`이 반환되며 `message`에 사유(`Permission denied: '<도구>' requires '<레벨>' permission`)가 담긴다. master 전용 도구(memory_stats, memory_consolidate, check_update, apply_update)를 일반 키로 호출하면 `-32001`과 `Permission denied: '<도구>' requires master authentication`이 반환되며, 이 도구들은 일반 키의 tools/list에도 나타나지 않는다.
- API 키에 `allowed_workspaces`가 있으면 읽기 도구(recall, context, graph_explore, fragment_history, slot_list, reconstruct_history, search_traces)와 resources/read는 목록의 workspace와 전역(workspace 없음) 파편만 읽는다. 판정 대상은 요청의 effective workspace(명시 `workspace`, 없으면 키 기본 workspace, 둘 다 없으면 전역)이다. `MEMENTO_WORKSPACE_READ_AUTHZ`의 기본값 `enforce`에서 목록 밖 요청은 처리되지 않고 `-32001`과 `Permission denied: the requested workspace is outside the key's allowed_workspaces`(키 기본 workspace가 목록 밖이면 `the key's default workspace is outside ...`, 목록 조회 실패면 `... could not be determined`)로 끝난다. 뒤에 그 키가 읽을 수 있는 workspace와 고친 호출의 예가 붙는다. `warn`은 요청을 처리하고 `memento_workspace_read_authz_total{outcome="would_deny"}`와 경고 로그만 남긴다.
- 읽을 수 없는 다른 키의 파편을 amend나 link로 가리키면 `"Fragment not found or no permission"` 오류가 돌아온다. forget은 없는 파편과 같이 `deleted: 0`을 돌려준다. SQL에서 `key_id` 조건으로 걸러지므로 존재 여부도 드러나지 않는다.

보호된 리소스에 인증 없이 접근하면 `401 Unauthorized`와 함께 `WWW-Authenticate: Bearer resource_metadata="</.well-known/oauth-protected-resource URL>"` 헤더가 반환된다.

### Mode Preset

`X-Memento-Mode` 헤더 또는 `initialize` 요청의 `params.mode`로 세션 동작 모드를 지정할 수 있다. `PATCH /v1/internal/model/nothing/keys/:id/policy`(관리 콘솔의 키 상세 접근 정책 카드)로 `api_keys.default_mode`를 설정하면 키 단위 기본값을 고정할 수 있다. 마스터 전용 preset(`audit`)은 API 키에 지정할 수 없다. master가 아닌 세션이 master 전용 preset을 헤더, `params.mode`, 키 `default_mode`로 요청하면 `MEMENTO_WORKSPACE_READ_AUTHZ`의 기본값 `enforce`에서 세션을 만들지 않고 HTTP 403과 `-32001`(`Permission denied: mode preset 'audit' requires master authentication`)로 거부한다. `warn`은 preset을 무시해 전체 도구를 노출하고 would_deny로 기록한다.

| Preset | 설명 | tools/list에서 제외되는 도구 |
|--------|------|----------|
| `recall-only` | 읽기 전용 세션. 기억 저장·수정 도구 제외. 검색 전용 에이전트에 사용. | remember, batch_remember, amend, forget, link, reflect, memory_consolidate |
| `write-only` | 저장 전용 세션. recall, context 제외. 데이터 수집 파이프라인에 사용. | recall, context, reconstruct_history, graph_explore, fragment_history, slot_list, search_traces, memory_stats |
| `onboarding` | 사용자 안내 세션. 도구는 모두 노출하고 get_skill_guide가 초심자용 안내문을 반환한다. | 없음 |
| `audit` | 읽기·추적 세션. 쓰기 도구 제외. 감사·컴플라이언스 목적. master 세션에만 적용되며 일반 키 세션에서는 무시된다. | remember, batch_remember, amend, forget, link, reflect |

Preset은 tools/list 응답만 거른다. tools/call 경로는 preset을 검사하지 않으므로 호출 가능 여부는 RBAC 권한으로 정해진다.

HTTP 헤더로 설정:
```
X-Memento-Mode: recall-only
```

`initialize` 파라미터로 설정:
```json
{
  "method": "initialize",
  "params": {
    "mode": "recall-only",
    "protocolVersion": "2025-06-18"
  }
}
```

### 세션 재사용

토큰 기반 세션 재사용이 활성화되어 있다. 클라이언트가 `Mcp-Session-Id` 없이 재연결하더라도 동일 Bearer 토큰이면 서버가 기존 세션을 자동으로 복구한다. 클라이언트 측에는 투명하게 동작하며 별도 설정이 필요하지 않다. `X-Memento-Workspace` 헤더를 보내면 그 값마다 세션을 따로 두고, 작업 폴더를 알려 주는(`roots`) 클라이언트는 재연결할 때 새 세션을 쓴다.

### 세션 workspace

workspace를 보내지 않은 호출은 세션 workspace를 쓰고, 그것도 없으면 키의 `default_workspace`를 쓴다. 전역으로 저장하려면 `workspace`에 빈 문자열을 보낸다. 세션 workspace는 아래에서 먼저 정해진 것을 쓴다.

1. `initialize` 요청의 `X-Memento-Workspace` 헤더. 한글 같은 값은 퍼센트 인코딩으로 보낸다.
2. 클라이언트가 `roots` 기능을 알렸을 때 서버가 물어본 첫 폴더. 응답 스트림(`GET /mcp`)이 열려 있어야 한다.
3. 세션에서 처음으로 workspace를 넣어 성공한 호출의 값.

`context(workspace=...)`를 호출하면 세션 workspace가 그 값으로 바뀐다. 토큰 재사용으로 여러 클라이언트가 함께 쓰는 세션에서는 첫 호출과 `context`의 값을 세션에 적용하지 않으므로, 호출마다 workspace를 보내거나 헤더를 쓴다. 세션과 다른 workspace를 넣은 호출은 그 값으로 처리하고 `_meta.warnings`에 `workspace_switched`를 싣는다. 홈이나 임시 폴더처럼 프로젝트가 아닌 경로를 보내면 세션 workspace나 키 기본값을 대신 쓰고 `workspace_not_project`를 싣는다. 둘 다 없으면 보낸 이름을 그대로 쓰되 세션 workspace로 정하지는 않는다. 이 판정에 쓰는 경로는 `MEMENTO_WORKSPACE_REJECT_PATTERNS`로 더하고, `MEMENTO_SESSION_WORKSPACE=off`면 세션 workspace를 쓰지 않는다.

`X-Memento-Device` 헤더로 장비 이름을 보내면 저장하는 파편에 기록되고, recall이 다른 장비에서 저장한 fact에 `device_warning`을 붙인다. CLI와 훅은 호스트 이름을 보낸다.

세션 ID는 `MCP-Session-Id` 헤더로 보낸다. `MEMENTO_SESSION_ID_POLICY`(`warn`, `enforce`, 기본 `enforce`)는 쿼리스트링으로 받은 세션 ID와 서버 발급 형식(UUID)이 아닌 ID의 자동 복구를 다룬다. `warn`은 경고 로그를 남기고 정상 처리하며, `enforce`는 쿼리 ID에 400, UUID가 아닌 ID의 복구에 404를 돌려준다. 헤더로 보낸 UUID 세션과 `/message?sessionId=`는 영향이 없다.

세션 요청(`POST /mcp`, `GET /mcp`, `POST /message`)마다 `Authorization: Bearer <키>`를 함께 보낸다. 자격 증명이 없거나 무효이면 401과 `WWW-Authenticate`, 세션과 다른 키의 것이면 403을 받는다(`MEMENTO_SESSION_CREDENTIAL_CHECK`, 기본 `enforce`).

API 키로 연 세션은 사용할 때 키 상태를 `MEMENTO_SESSION_KEY_RECHECK_MS`(기본 30000ms, `0`이면 끔) 주기로 다시 읽는다. 비활성 또는 삭제된 키의 세션은 닫히고 404 `Session not found`(JSON-RPC `-32000`)를 받으며, 권한, 기본 workspace, 그룹 멤버십과 멤버 권한의 변경은 열린 세션에 반영된다. 재확인을 끄면(`0`) 그룹 멤버십과 멤버 권한은 세션을 만들 때의 값을 쓰고, amend와 forget 위임이 적용되지 않아 다른 멤버 파편에는 링크만 걸 수 있다. 관리 API로 키를 비활성화하거나 삭제하면 이 프로세스의 그 키 세션이 즉시 닫힌다. API 키 저장소 조회 실패로 인증을 판정하지 못한 `initialize`와 세션 자동 복구는 기본 401로 응답하고, `MEMENTO_AUTH_STORE_UNAVAILABLE_STATUS=503`이면 `Retry-After: 10`과 함께 503으로 응답한다. 같은 IP에서 `initialize`를 반복하면 IP 한도를 넘는 요청은 429와 `Retry-After`를 받는다.

세션 세그먼트가 활성화된 경우(`MEMENTO_SESSION_SEGMENT`, 기본 true), 파편의 `session_id`는 전송계층 `Mcp-Session-Id`가 아니라 유휴·수명 기준으로 회전하는 파생 ID `{전송세션ID}#{seq}` 형식일 수 있다. 회전이 발생하면 직전 세그먼트가 자동 reflect된다.

### POST /session/rotate

세션 ID 탈취 의심 시 진행 중 상태를 유지한 채 세션 식별자만 재발급한다. Redis에 저장된 세션 데이터는 그대로 보존되고 ID만 교체되므로 기억 파편과 MCP 연결 상태에 영향 없다.

요청:

```http
POST /session/rotate HTTP/1.1
Authorization: Bearer <API key or master key>
Mcp-Session-Id: <대상 sessionId>
Origin: https://example.com
Content-Type: application/json

{ "reason": "suspected_leak" }
```

응답 (200):

```json
{
  "oldSessionId": "aabbcc11-...-8899ddee",
  "newSessionId": "ffeedd22-...-3344ccbb",
  "expiresAt": 1776774896789,
  "reason": "suspected_leak"
}
```

정책:

- 인증: `Authorization: Bearer` 필수(실패 시 401). `Mcp-Session-Id` 누락 시 400, 세션 없음 404, 세션 만료 401, 소유권 불일치 403, 세션 영속화 불가 503
- Origin 확인: `Origin` 헤더가 없으면 루프백 소켓에서 온 요청만 받는다. localhost/127.0.0.1 Origin은 항상 허용한다. `ALLOWED_ORIGINS`와 `ADMIN_ALLOWED_ORIGINS`가 모두 비어 있으면 모든 Origin을 받고, 하나라도 설정되어 있으면 두 목록에 있는 Origin만 받는다. 그 밖은 403
- Rate limit: 클라이언트 주소당 분당 `MEMENTO_ROTATE_RATE_LIMIT_PER_MIN` 회 (기본 5). 초과 시 429와 `Retry-After`. 클라이언트 주소는 `MEMENTO_TRUSTED_PROXIES`(없으면 `TRUST_PROXY_HOPS`) 설정에 따라 정해진다
- `reason` 필드는 감사 로그용으로 최대 128자. 지정하지 않으면 `explicit_rotate`
- 메트릭: `mcp_session_rotation_total{outcome}` 카운터(outcome: `rotated`, `not_found`, `expired`, `forbidden`, `unavailable`, `error`) + `mcp_rotate_rate_limited_total` 카운터
- CLI: `memento-mcp session rotate <sessionId>` 서브명령으로 동일 기능 호출. 자세한 사용법은 `docs/cli.md` 참조

### tools/list 응답 필드

각 항목은 `name`, `title`, `annotations`, `description`, `inputSchema`를 담는다. `annotations`는 MCP 표준 힌트(`readOnlyHint`, `idempotentHint`, `destructiveHint`, `openWorldHint`)다. 서버 내부 레지스트리(`lib/tool-registry.js`)는 도구별 `riskLevel`(`safe`, `caution`, `destructive`)과 `requiresMaster`를 따로 관리하며 이 값은 tools/list 응답에 실리지 않는다.

도구는 `recall`, `context`, `remember` 순으로 앞에 오고 나머지는 이름 오름차순이다. 세션이나 키가 달라도 노출되는 도구의 상대 순서는 같다. 모든 도구가 네 힌트를 boolean으로 선언한다.

| 도구 | title | readOnlyHint | destructiveHint | idempotentHint | openWorldHint |
|-|-|-|-|-|-|
| `recall` | Recall: 저장 기억 회상(검색) | Y | N | Y | N |
| `context` | Context: 세션 시작 기억 주입 | Y | N | Y | N |
| `remember` | Remember: 기억 저장 | N | N | N | N |
| `amend` | Amend: 기억 갱신 | N | Y | N | N |
| `apply_update` | Apply Update: 업데이트 적용 | N | Y | N | Y |
| `batch_remember` | Batch Remember: 대량 기억 저장 | N | N | N | N |
| `batch_status` | Batch Status: 일괄 저장 상태 조회 | Y | N | Y | N |
| `check_update` | Check Update: 업데이트 확인 | Y | N | Y | Y |
| `forget` | Forget: 기억 삭제 | N | Y | Y | N |
| `fragment_history` | Fragment History: 파편 변경 이력 조회 | Y | N | Y | N |
| `get_skill_guide` | Get Skill Guide: 활용 가이드 조회 | Y | N | Y | N |
| `graph_explore` | Graph Explore: 인과 체인 추적 | Y | N | Y | N |
| `link` | Link: 파편 관계 설정 | N | N | Y | N |
| `memory_consolidate` | Memory Consolidate: 기억 유지보수 | N | Y | N | N |
| `memory_stats` | Memory Stats: 기억 통계 조회 | Y | N | Y | N |
| `reconstruct_history` | Reconstruct History: 작업 히스토리 재구성 | Y | N | Y | N |
| `reflect` | Reflect: 세션 학습 영속화 | N | N | N | N |
| `search_traces` | Search Traces: 정확 매칭 탐색 | Y | N | Y | N |
| `session_rotate` | Session Rotate: 세션 교체 | N | N | N | N |
| `slot_list` | Slot List: 현재 값 슬롯 목록 조회 | Y | N | Y | N |
| `unlink` | Unlink: 파편 관계 해제 | N | Y | Y | N |
| `tool_feedback` | Tool Feedback: 도구 유용성 피드백 | N | N | N | N |

- `readOnlyHint`가 `Y`인 도구는 저장된 기억의 내용을 바꾸지 않는다. `recall`은 `readOnlyHint`가 `Y`이지만 반환한 파편의 `access_count`, `accessed_at`, `ema_activation`을 갱신하고 함께 조회된 이웃 파편의 `accessed_at`을 갱신하며 검색 이벤트 한 건을 기록한다. 이는 기억 내용이 아닌 한정된 부수 기록이다. `check_update`는 로컬 확인 결과 캐시를 갱신한다.
- `destructiveHint`가 `Y`인 도구는 `forget`(파편 삭제), `amend`(내용과 메타데이터를 제자리에서 덮어쓴다. 이전 버전 보관 행에는 `is_anchor`와 `assertion_status`가 담기지 않고 버전을 되돌리는 도구가 없다), `memory_consolidate`(만료 삭제와 병합), `apply_update`(설치본 갱신)다.
- `remember`와 `batch_remember`는 `destructiveHint`가 `N`이다. 새 파편을 추가하는 것이 본래 용도이며, `supersedes`를 명시한 호출에서만 대상 파편의 `valid_to`를 닫고 `importance`를 절반으로 낮춘다. 이 변경은 보관 행을 남기지 않고, 만료된 파편은 `amend`로 고칠 수 없다. 이 효과는 호출자가 명시적으로 선택할 때만 일어난다.
- `openWorldHint`는 서버 밖 시스템에 접근하는 도구(`check_update`, `apply_update`)만 `Y`다.

### ping

`ping` 요청은 인증된 세션에서 빈 객체 `{}`를 결과로 돌려준다. 알림으로 보내면 응답 없이 수락된다.

### 도구 인자 점검과 오류 응답

`tools/call`의 인자는 해당 도구의 `inputSchema`와 대조된다. 점검은 최상위 필드와 배열 항목에 대해 타입, `enum`, 범위, `maxLength`, `maxItems`, `pattern`, `oneOf`, 필수 필드, 스키마에 없는 필드를 본다. `MEMENTO_TOOL_ARGS_VALIDATION`(`off`, `warn`, `enforce`, 기본 `enforce`)이 동작을 정한다. `enforce`는 맞지 않는 호출을 실행하지 않고 고치는 법을 돌려주며, `warn`은 경고 로그만 남기고 호출을 진행한다. `MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN=true`이면 스키마에 없는 필드를 위반으로 보지 않는다.

받아들이지 않은 호출은 `isError: true`인 도구 결과로 돌아온다. 본문은 다음 모양이다.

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
| `code` | `INVALID_ARGUMENT`(인자 형식, 길이, workspace 누락) 또는 `SYMBOLIC_POLICY_VIOLATION`(정책 규칙, 민감 정보, 앵커 권한) |
| `problems` | 어느 인자가 어떤 규칙에 걸렸는지. 위반이 여럿이면 모두 싣는다 |
| `violations` | 정책 거부일 때만. 위반한 정책 규칙 이름 |
| `fix` | 고치는 법 |
| `example` | 바로 부를 수 있는 호출 예시 |
| `retryable` | 고쳐서 다시 부를 수 있는지. 같은 세션에서 같은 인자로 세 번째 거부되면 `false`가 된다 |

`batch_remember`와 `reflect`는 문제가 있는 항목만 거부하고 나머지를 저장한다. 거부한 항목에도 같은 필드가 붙는다. JSON-RPC 오류를 직접 처리하는 클라이언트는 `MEMENTO_INPUT_ERROR_FORMAT=protocol`로 `-32602`(정책 거부는 `-32003`)를 받는다. 없는 도구, 인증, 권한 오류는 이 값과 관계없이 JSON-RPC 오류다.

뜻이 하나뿐인 인자는 고쳐서 받고, 무엇을 고쳤는지 `_meta.corrected_args`(`from`, `to`, `rule`)에 싣는다. 별칭(`recall`의 `types`에 값이 하나일 때 `type`), 대소문자와 밑줄만 다른 이름, JSON 문자열로 보낸 배열, `"true"`나 `"5"`처럼 문자열로 보낸 불리언과 숫자가 여기에 든다. 별칭과 정식 인자의 값이 서로 다르면 고치지 않고 거부한다.

도구 처리 중 내부 예외(DB 드라이버, 런타임 오류)는 응답에 `Internal error`로 나가고 원문은 서버 로그와 감사 기록에만 남는다. `MEMENTO_PROVENANCE=on`(기본)이면 허용 값 밖의 `origin`은 `MEMENTO_TOOL_ARGS_VALIDATION`과 관계없이 거부한다(일괄 저장은 그 항목만 거부).

내부 작업 전용 agentId(`system`, `admin`)는 `MEMENTO_RESERVED_AGENT_IDS`(`warn`, `enforce`, 기본 `enforce`)로 다룬다. `warn`은 API 키 요청에서 쓰면 경고 로그(키 앞 8자 포함)만 남기고, `enforce`는 FORBIDDEN(`-32001`)으로 거부한다. master 키는 두 방식 모두 허용한다.

도구 호출 감사 기록에는 행위자(`key=`, `sid=` 앞 8자, `ip=`)가 붙는다. 관리 API의 변경 요청(GET 제외)과 관리 인증의 성공과 실패는 `admin <METHOD> <path>`, `admin_auth` 기록으로 남는다.

---

## OAuth 2.0

RFC 7591 Dynamic Client Registration, Client ID Metadata Document, PKCE 기반 Authorization Code Flow를 지원한다.

### /.well-known/oauth-authorization-server

서버 메타데이터 응답에 `registration_endpoint`가 포함된다.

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

RFC 7591 동적 클라이언트 등록. 인증 불필요.

요청 본문:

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

> **API 키 바인딩**: `Authorization: Bearer <API 키>` 헤더를 함께 전송하면 `client_id = "<name>_<keyIdHex8>"` 형식의 URL-safe 이름으로 자동 등록되고 응답의 `token_endpoint_auth_method`는 `client_secret_post`다. 이후 `/authorize`에서 해당 API 키의 tenant 격리 컨텍스트가 복원된다. 헤더 없이 등록하면 랜덤 `client_id` 방식으로 fallback되고 `token_endpoint_auth_method`는 `none`이다. API 키 원문 형식의 `client_id`는 클라이언트 행으로 등록하지 않는다.
>
> `/register`는 `redirect_uris`가 없으면 400 `invalid_client_metadata`, 시간당 등록 상한(`MEMENTO_DCR_MAX_PER_HOUR`)을 넘으면 429 `too_many_requests`와 `Retry-After`(현재 창이 끝나기까지 남은 초, 올림, 최소 1)를 돌려준다.

### GET /authorize

OAuth 2.0 인가 엔드포인트. PKCE `code_challenge` 및 `code_challenge_method=S256` 필수.

쿼리 파라미터: `response_type=code`, `client_id`, `redirect_uri`, `code_challenge`, `code_challenge_method`, `state`(선택).

`redirect_uri`가 허용 목록(localhost, `OAUTH_TRUSTED_ORIGINS`, `OAUTH_ALLOWED_REDIRECT_URIS`)에 있으면 동의 화면 없이 바로 `code`를 담아 302로 이동한다. 그 밖에는 동의 화면을 렌더링하며, 동의 후 `redirect_uri`로 `code`를 포함한 302 리다이렉트를 반환한다. 등록 시점에 API 키에 묶인 클라이언트는 `redirect_uri`가 허용 목록에 있어도 항상 동의 화면을 거친다. 등록되지 않은 client_id는 허용 목록의 redirect_uri이거나 `MCP_ALLOW_AUTO_DCR_REGISTER=true`일 때만 자동 등록된다.

- **Client ID Metadata Document:** `client_id`가 경로가 있는 https URL이면 그 주소의 JSON 문서를 등록 정보로 쓴다. 문서의 `client_id`는 URL과 같아야 하고 `redirect_uris`는 `/register`와 같은 규칙으로 검사한다. 서버는 https만, 리다이렉트 없이, 공용 IP로 풀리는 호스트에만 연결하고(사설·루프백·링크 로컬 주소 거부) 응답 64KB와 5초로 제한한다. 문서는 `Cache-Control: max-age`(5분~24시간, 기본 1시간) 동안 캐시한다. 동의 화면에는 문서의 `client_name`과 실제 호스트를 함께 보인다. 이 클라이언트는 이름으로 API 키에 묶지 않으며, 키 범위 토큰이 필요하면 `/token`에 키를 `client_secret`으로 보낸다.
- **키 원문 `client_id`:** 마스터 키나 API 키 원문을 `client_id`로 보내면 `invalid_client`로 거부한다. 키는 `client_secret`으로 보낸다.

### POST /token

OAuth 2.0 토큰 엔드포인트. `application/x-www-form-urlencoded` 또는 `application/json` 본문을 받으며 `authorization_code` 교환(PKCE `code_verifier` 필수)과 `refresh_token` 갱신을 지원한다. IP 기준 rate limit이 적용된다.

- 등록 시점에 API 키에 묶인 클라이언트의 코드 교환은 같은 키를 `client_secret`(또는 `Authorization: Basic` 헤더의 비밀번호)으로 제시한 요청에서만 성립한다. 제시하지 않으면 401 `invalid_client`를 돌려준다.
- 인가 코드 교환에는 `client_id`(본문 또는 `Authorization: Basic`)가 필요하다. 없으면 코드를 소비하지 않고 400 `invalid_request`를 돌려준다.
- `invalid_client` 오류는 HTTP 401이고 그 밖의 OAuth 오류(`invalid_request`, `invalid_grant` 등)는 400이다. 응답에 `Cache-Control: no-store`가 붙는다.
- 접근 토큰 수명은 `OAUTH_ACCESS_TOKEN_TTL_SECONDS`(미설정이면 `SESSION_TTL_MINUTES * 60`), 리프레시 토큰 수명은 `SESSION_TTL_MINUTES * 60 * 2`초다.

### POST /authorize

동의 화면에서 사용자가 허용 또는 거부를 선택할 때 폼 데이터로 제출된다.

| 필드 | 값 |
|------|----|
| `decision` | `allow` 또는 `deny` |
| `response_type` | 원본 OAuth 파라미터 |
| `client_id` | 원본 OAuth 파라미터 |
| `redirect_uri` | 원본 OAuth 파라미터 |
| `code_challenge` | 원본 OAuth 파라미터 |
| `code_challenge_method` | 원본 OAuth 파라미터 |
| `state` | 원본 OAuth 파라미터 (존재 시) |

- `decision=allow`: `redirect_uri?code=<code>&state=<state>` 로 302 리다이렉트
- `decision=deny`: `redirect_uri?error=access_denied&error_description=User%20denied%20access&state=<state>`로 302 리다이렉트(`state`는 요청에 있을 때만 포함). 오류 응답 공통 규칙: redirect_uri가 없거나 URL이 아니면 400 JSON. 클라이언트에 등록되지 않은 redirect_uri는 `MEMENTO_OAUTH_REDIRECT_CHECK=enforce`(기본)이면 400 JSON, `warn`이면 경고를 남기고 302

### PUT /v1/internal/model/nothing/keys/:id/daily-limit

API 키의 일일 호출 제한을 변경한다. 마스터 키 인증 필요.

요청 본문:

```json
{ "daily_limit": 50000 }
```

응답:

```json
{ "success": true, "daily_limit": 50000 }
```

### PATCH /v1/internal/model/nothing/keys/:id/policy

API 키의 정책 열을 변경한다. 마스터 키 인증 필요. 전달한 필드만 한 문장으로 갱신하며, 알 수 없는 필드와 빈 객체는 400이다.

요청 본문:

```json
{ "default_mode": "recall-only", "allowed_workspaces": ["proj-a", "proj-b"], "symbolic_hard_gate": true }
```

| 필드 | 값 | 설명 |
|-|-|-|
| `default_mode` | `recall-only`, `write-only`, `onboarding` 또는 `null` | 키 단위 기본 mode preset. `null`은 해제(전체 도구 노출). 등록되지 않은 이름과 마스터 전용 preset(`audit`)은 400 |
| `allowed_workspaces` | 문자열 배열 또는 `null` | `null`은 제한 없음. 빈 배열은 모든 workspace 주장을 허가 집합 밖으로 판정해 `workspaceNotAllowed` 경고를 남기고, `MEMENTO_WORKSPACE_GATE=true`이며 hard gate가 켜진 키에서만 저장을 거부한다. workspace가 없는 쓰기는 항상 통과한다. 읽기는 목록의 workspace와 전역 파편으로 제한된다(`MEMENTO_WORKSPACE_READ_AUTHZ`). 항목은 최대 64개(중복 제거 후), 항목당 128자 이하이며 빈 문자열, 앞뒤 공백, 제어 문자는 400 |
| `symbolic_hard_gate` | boolean | `true`면 PolicyRules 위반 파편의 `remember`를 거부한다 |
| `egress_policy` | 객체 또는 `null` | LLM 외부 전송 정책 `{ "local_only": boolean, "approved_providers": [제공자 이름] 또는 null, "workspaces": { "<workspace>": { "local_only", "approved_providers" } } }`. 필드는 모두 생략할 수 있고 `null`은 정책 없음이다. 제공자 이름은 등록된 이름만(최대 32개), workspace 재정의는 최대 64개다. 알 수 없는 필드와 형식 오류는 400이며 오류 문구에 위치(예: `egress_policy.workspaces.a.local_only`)를 싣는다. 판정은 [configuration.md](configuration.md) 「외부 전송 정책」 |

`egress_policy`는 요청에 있을 때만 읽고 쓰며 응답에도 그때만 실린다. 열이 없는 설치(migration-055 이전)에서 `egress_policy`를 보내면 409다.

응답 200:

```json
{ "success": true, "default_mode": "recall-only", "allowed_workspaces": ["proj-a", "proj-b"], "symbolic_hard_gate": true }
```

오류: 400 `{ "error": "...", "field": "default_mode" }`(검증 실패), 404(키 없음), 409(`egress_policy` 열 없음), 413(본문 과대).

반영 시점: `symbolic_hard_gate`, `allowed_workspaces`, `egress_policy`는 이 프로세스의 조회 캐시를 비우지만, 변경 시점에 이미 진행 중이던 조회가 이전 값을 캐시에 쓸 수 있다. 그 항목은 TTL 30초 안에 만료되므로 늦어도 약 30초 안에 적용되며, 다른 인스턴스도 같다. `default_mode`는 변경 이후 열린 세션부터 적용된다. 변경은 감사 로그에 `admin key_policy` 한 줄(필드 이름과 이전, 이후 값)로 남는다.

### 키 수명: PATCH /keys/:id, POST /keys/:id/rotate, /revoke, /access-review

경로 접두는 `/v1/internal/model/nothing`이다. 모두 마스터 키 인증이 필요하며 요청마다 감사 이벤트를 남긴다(`admin.key.lifecycle_update`, `admin.key.rotate`, `admin.key.revoke`, `admin.key.access_review`. 키 생성은 `admin.key.create`). 원시 키와 설명 본문은 감사 detail에 남기지 않는다.

`PATCH /keys/:id` 본문은 다음 필드 중 하나 이상이다. 전달한 필드만 바꾸며 빈 문자열은 `null`과 같다.

| 필드 | 값 | 설명 |
|-|-|-|
| `expires_at` | `Z` 또는 명시 오프셋(`+09:00`)이 있는 ISO 8601 시각 또는 `null` | 이 시각부터 키를 거부한다(`memento_auth_denied_total{reason="key_expired"}`). `null`은 무기한. 오프셋 없는 시각(`2027-01-01T00:00:00`), 날짜만, 숫자, 그 밖의 표기는 400이다 |
| `description` | 500자 이하 문자열 또는 `null` | 관리 표시용 설명 |
| `owner` | 128자 이하 문자열 또는 `null` | 소유자 표기 |
| `kind` | `^[a-z][a-z0-9_-]{0,31}$` 또는 `null` | 키 종류 표기 |
| `allowed_cidrs` | IPv4/IPv6 대역 배열(최대 64개) 또는 `null` | 요청 주소가 대역 하나에 들어야 인증된다. 단일 주소는 `/32`, `/128`로 저장한다. `null`은 제한 없음, 빈 배열은 모든 주소 거부. 요청 주소는 신뢰 프록시 설정을 적용한 값이며 IPv4 매핑 IPv6 주소는 IPv4로 판정한다. 대역 밖 요청은 키 무효와 같은 401이고 `memento_auth_denied_total{reason="cidr_denied"}`로 센다. 열린 세션도 키 상태 재확인 때 대역 밖 주소면 닫힌다. 신뢰 설정이 없는 서버는 소켓 주소로, `MEMENTO_TRUSTED_PROXIES`가 있는 서버는 신뢰 프록시를 거친 요청만 전달 헤더로 판정하므로 클라이언트가 주소를 고를 수 없다. `TRUST_PROXY_HOPS`만 쓰는 서버는 hop 수가 실제보다 크거나 프록시를 거치지 않고 직접 닿는 요청에서 클라이언트가 `X-Forwarded-For`로 주소를 고를 수 있다 |

응답 200은 `{ "success": true, ...수명 열 }`이다. 만료와 허용 대역 변경은 이 프로세스의 세션 재확인 캐시를 바로 비운다.

`POST /keys/:id/rotate` 본문(선택)은 `{ "graceHours": 24 }`이다. `graceHours`는 0 이상 720 이하의 정수이며 생략하면 `MEMENTO_KEY_ROTATION_GRACE_HOURS`(기본 24)다. 새 원시 키를 만들어 응답 `raw_key`로 한 번만 돌려주고, 이전 키(이전 회전에서 아직 겹침 중인 키 포함)는 `previous_valid_until`까지만 새 요청을 인증한다. 겹침이 끝난 키는 `memento_auth_denied_total{reason="key_rotated"}`로 센다. 폐기한 키는 409 `key_revoked`다.

이미 열린 접근의 종료: 겹침 종료 시각(`previous_valid_until`)이 지나면 그 시각보다 먼저 만든 이 키의 MCP 세션(streamable, legacy SSE)과 이 키에 묶인 OAuth access token, refresh token이 끝난다. 겹침 동안 새 키로 만든 것도 포함된다. 세션은 다음 키 상태 재확인 때(최대 `MEMENTO_SESSION_KEY_RECHECK_MS`, 기본 30초 늦게) 닫히고, 클라이언트는 새 키로 다시 인증해 같은 세션 id로 복구한다. access token은 다음 요청에서 401(`key_rotated`), refresh token은 갱신에서 `invalid_grant`이다. 다만 갱신 요청의 `client_secret`이 현재 키이면 다시 묶어 발급한다. `graceHours`가 0이면 이전 키는 바로 거부되고, 이 프로세스의 그 키 세션은 응답 전에 닫히며(`closed_sessions`), 그 시각 이전에 발급된 토큰도 다음 사용에서 끝난다. `MEMENTO_SESSION_KEY_RECHECK_MS=0`이면 세션 재확인이 없으므로 겹침 회전은 열린 세션을 끝내지 않는다(겹침 0의 즉시 닫기와 폐기는 그대로다). 세션 닫기가 실패하면 회전은 그대로 성공으로 응답하고 `warning: "session_close_failed"`를 붙인다.

```json
{ "id": "...", "name": "ci-runner", "key_prefix": "mmcp_cirunner_", "raw_key": "mmcp_cirunner_...", "previous_valid_until": "2026-10-04T12:00:00.000Z", "retired_secrets": 1 }
```

`POST /keys/:id/revoke` 본문은 `{ "reason": "..." }`(1자 이상 500자 이하)다. `revoked_at`, `revoked_by`, `revoke_reason`을 남기고 상태를 `inactive`로 바꾸며 그 키의 모든 비밀을 폐기한다. 이 프로세스의 세션 재확인 캐시와 정책 캐시를 비우고 그 키의 세션을 즉시 닫는다. 폐기는 되돌리지 않으며 이미 폐기한 키는 409 `already_revoked`다. 커밋 뒤 세션 닫기가 실패해도 폐기는 성공으로 응답하고 `warning: "session_close_failed"`와 감사 detail(`sessionCloseFailed: true`)을 남긴다. 남은 세션은 다음 키 상태 재확인 때 닫힌다.

`POST /keys/:id/access-review`는 본문이 없다. `access_reviewed_at`과 `access_reviewed_by`(관리 행위자 표기, 예: `master:bearer`)를 남긴다.

오류: 400 `{ "error": "...", "field": "..." }`(검증 실패), 404(키 없음), 409 `{ "error": "...", "message": "..." }`(폐기 상태 충돌 `key_revoked`, `already_revoked`), 413(본문 과대).

시계: 만료, 회전 겹침, 퇴역 판정은 모두 애플리케이션 서버의 시계로 한다(`valid_until`도 회전 요청을 받은 서버의 시계로 정한다). DB가 쓰는 시각(`revoked_at`, `access_reviewed_at`, `last_used_at`)과 목록의 `rotation_overlap_until`, 이관 스크립트의 정합 보고는 DB 시계이며 판정에는 쓰지 않는다.

인증 조회 순서: 원시 키의 SHA-256 해시를 `api_key_secrets`에서 먼저 찾고, 그 해시가 없을 때만 `api_keys.key_hash`에서 찾는다. 찾은 행은 폐기, 비활성, 만료, 비밀 행 상태(폐기, 겹침 종료), 일일 한도 순으로 판정한다. 수명 열이 비어 있는 키는 비활성과 일일 한도만 판정한다. 찾은 출처는 `memento_api_key_lookup_total{source="secret"|"legacy"}`로 센다.

---

## 프롬프트 (Prompts)

미리 정의된 가이드라인으로 AI가 기억 시스템을 효율적으로 사용하도록 돕는다.

| 이름 | 설명 | 주요 역할 |
|------|------|----------|
| `analyze-session` | 세션 활동 분석 | 현재 대화에서 저장할 가치가 있는 결정, 에러, 절차를 자동으로 추출하도록 유도 |
| `retrieve-relevant-memory` | 관련 기억 검색 가이드 | 특정 주제에 대해 키워드와 시맨틱 검색을 병행하여 최적의 컨텍스트를 찾도록 보조 |
| `onboarding` | 시스템 사용법 안내 | AI가 AnchorMind의 도구들을 언제 어떻게 써야 하는지 스스로 학습 |

---

## 리소스 (Resources)

기억 시스템의 현재 상태를 실시간으로 조회할 수 있는 MCP 리소스.

| URI | 설명 | 데이터 소스 |
|-----|------|------------|
| `memory://stats` | 범위 내 통계 | 리소스의 key/workspace 범위에서 현재 유효한 default agent 파편의 유형별·계층별 카운트 및 유용성 평균 |
| `memory://topics` | 범위 내 주제 목록 | 같은 범위의 현재 유효한 default agent 파편에서 고유 topic 목록 |
| `memory://config` | 시스템 설정 | `MEMORY_CONFIG`에 정의된 가중치 및 TTL 임계값 |
| `memory://active-session` | 세션 활동 로그 | `SessionActivityTracker`(Redis)에 기록된 현재 세션의 도구 사용 이력 |

두 리소스에는 `includePeerAgents` 입력 경로가 없으므로 master도 전체 agent 집계를 요청할 수 없다. superseded 파편(`valid_to IS NOT NULL`)은 제외한다.

Agent 조회는 생략 시 `default`, 지정 시 해당 agent와 `default`를 포함한다. 전환 릴리즈는 `MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE=true`가 기본이며 일반 API key의 기존 specific-agent 주장을 경고·계수와 함께 허용한다. false로 설정한 strict 모드에서는 master만 specific agent를 지정할 수 있고, `includePeerAgents`는 설정과 무관하게 항상 master 전용이다. `search_traces`와 `reconstruct_history`도 이 기본 agent 필터 때문에 종전 관리 호출보다 결과가 줄어들 수 있다.

`fragment_history`와 `graph_explore`의 ID 조회에도 workspace 필터가 적용된다. 예를 들어 default_workspace 없는 일반 키로 proj에 저장한 파편의 이력은 `{ "id": "fragment-id", "workspace": "proj" }`로 조회한다. master는 `{ "id": "fragment-id", "allWorkspaces": true }`로 workspace 필터를 제거한다. `graph_explore`는 두 예시의 `id`를 `startId`로 바꿔 호출한다. workspace를 생략하고 세션 workspace와 키 기본값도 없으면 global-only가 되어 종전 ID-only 조회가 not found로 바뀔 수 있다.

---

## MCP 도구 — recall

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| keywords | string[] | - | 키워드 검색 (L1→L2). text 미지정 시 keywords를 이은 글로 L3 시맨틱 보조 검색이 병렬 수행되어 저장 keywords에 없는 용어도 content 기반 회수된다 (`semanticSearch.keywordFallback`으로 제어, searchPath에 `L3kw:N` 세그먼트). |
| text | string | - | 자연어 쿼리 (L3 시맨틱) |
| query | string | - | `text`의 별칭. 둘 다 주면 `text`를 쓴다 |
| topic | string | - | 주제 필터 |
| type | string | - | 타입 필터 (fact, decision, error, preference, procedure, relation, episode) |
| ids | string[] | - | 본문을 열 파편 id(최대 20개). 검색 인자와 함께 쓰면 거부한다. 열지 못한 id는 응답 `missing_ids`에 실린다. |
| tokenBudget | number | - | 한 응답(페이지)에서 고르는 파편 본문의 토큰 예산. 기본 1000. 연결 파편을 포함한 후보에 최종 점수를 매긴 뒤 이 예산 안에서 고르고, 연결 파편도 같은 예산을 쓴다. 필드 이름과 메타를 더한 응답 전체는 이보다 크다. 예산에 들지 못한 결과는 `nextCursor`로 이어 받는다. |
| includeLinks | boolean | - | 연결 파편 포함. 기본 true. true면 1-hop 연결 파편을 검색 후보에 더하고 각 파편의 `linked`에 나가는 링크 미리보기를 최대 3건 싣는다. false면 둘 다 하지 않는다. |
| linkRelationType | string | - | 연결 파편 관계 유형 필터 (related, caused_by, resolved_by, part_of, contradicts). 지정하면 후보 확장과 `linked` 미리보기 모두 그 관계만 쓴다. 미지정 시 둘 다 resolved_by, caused_by, 직접 만든 related를 쓰고 `linked`는 이 순서로 고른다. 같은 관계 안에서는 가중치 순이다. 내용이 비슷해 자동으로 이은 related는 이 값을 `related`로 지정했을 때만 쓴다. |
| threshold | number | - | similarity 임계값 (0~1) |
| includeSuperseded | boolean | - | 만료(superseded) 파편 포함. 기본 false. |
| slot | string | - | remember의 slot과 같은 이름. 그 자리의 현재 값을 찾는다. 슬롯 키워드를 `keywords`에 더하고, `intent`를 주지 않으면 `state`(`includeHistory` 기본 true)로 본다. |
| includeHistory | boolean | - | true면 결과 파편이 대체한 이전 값(`superseded_by` 링크로 이어진 닫힌 파편)을 그 파편 바로 뒤에 `state: "superseded"`로 끼우고, 대체한 파편에는 `state: "current"`를 단다. 한 recall에 최대 5건이며 토큰 예산과 `pageSize` 밖에서 더해진다. 기본 false. |
| intent | string | - | 질문 의도. `auto`(기본), `lookup`, `aggregate`, `temporal`, `state`. `auto`는 text(없으면 keywords)를 규칙으로 가린다(몇 번, 총, how many는 aggregate, 언제, 순서, before, after는 temporal, 지금, 바뀌, used to는 state). 직접 주면 기본값도 바뀐다: `aggregate`는 `pageSize` 하한 30, `temporal`은 `order: "chronological"`, `state`는 `includeHistory: true`. 직접 준 다른 인자가 우선한다. 결과는 `_meta.evidence`에 실린다(아래). |
| order | string | - | 결과 순서. `rank`(기본)는 관련도 순, `chronological`은 세계 시각(`event_time`, 없으면 `mention_time`, 없으면 `created_at`) 오름차순이다. 시각이 없는 파편은 뒤에 두고 같은 시각은 관련도 순을 지킨다. `format: "pack"`에도 적용된다. |
| includePeerAgents | boolean | - | master 전용. true 시 같은 키/workspace 스코프 내 다른 agentId 파편 포함. 일반 API 키는 권한 오류. 기본 false. |
| includeKeyName | boolean | - | true 시 각 파편에 key_id와 key_name(액세스 키 라벨)을 포함한다. 같은 키 그룹 스코프의 정보만 노출된다. 기본 false. |
| asOf | string | - | ISO 8601. 해당 시점에 가까운 파편을 상위로 올리는 시간 근접 랭킹 기준으로만 쓰인다. 그 시점에 유효했던 버전만 남기는 필터가 아니며, 기간을 한정하려면 `timeRange`를 쓴다. |
| excludeSeen | boolean | - | 같은 세션의 context()가 이미 주입한 파편은 본문을 빼고, 점수 순 최대 5개를 응답 `alreadySeen`(`id`, `type`, 첫 문장 `summary`)에 싣는다. 대화 압축으로 본문을 잃었으면 `recall(ids=[...])`로 열거나 `excludeSeen:false`로 본문을 받는다. 기본 true. |
| sessionId | string | - | context에 넘긴 것과 같은 세션 ID. excludeSeen은 이 세션에 주입된 파편을 빼고, 문맥 활성화와 함께 검색된 파편 링크, 검색 기록(`search_events.session_id`)도 이 세션으로 남긴다. 생략하면 연결 세션을 쓴다. |
| includeKeywords | boolean | - | 각 파편의 keywords 배열을 응답에 포함 |
| includeContext | boolean | - | context_summary + 인접 파편(`nearby_context`) 포함. 조합할 재료가 있는 상위 3건에는 `stitched_context`도 함께 반환 |
| timeRange | object | - | {from, to, basis} 시간 범위 필터 (ISO 8601 또는 자연어). `basis`가 `created`(기본)면 저장 시각, `event`면 세계 시각(`COALESCE(event_time, mention_time, created_at)`, 색인 `idx_fragments_world_time`)과 비교한다. |
| caseId | string | - | 케이스 ID 필터. 해당 케이스 파편만 반환. |
| resolutionStatus | string | - | 해결 상태 필터 (open / resolved / abandoned) |
| phase | string | - | 작업 단계 필터 (planning, debugging, verification 등) |
| caseMode | boolean | - | CBR 모드. 조건에 맞는 검색 결과 전체를 case_id별로 묶어 출현 빈도 상위 `maxCases`개 사례를 (goal, events, outcome) 트리플로 반환한다. 사례를 셀 때는 `pageSize`, `tokenBudget`, `cursor`로 자른 한 쪽이 아니라 순위 목록 전체를 쓴다. 과거 유사 작업 해결 사례 참조 시 사용. |
| maxCases | number | - | caseMode에서 반환할 최대 케이스 수. 기본 5, 상한 10. |
| depth | string | - | 검색 깊이 필터. "high-level" / "detail" / "tool-level". 상세 설명은 아래 참조. |
| workspace | string | - | 검색 범위 제한. 지정 시 해당 workspace + 전역(NULL), 미지정 시 세션 workspace나 key default + 전역(NULL), 모두 없으면 전역(NULL)만 반환. |
| allWorkspaces | boolean | - | master 전용 전체 workspace 조회. 일반 API key가 true를 요청하면 권한 오류. |
| workspaces | string[] | - | 함께 찾을 다른 workspace(최대 10개). 결과는 `fragments`가 아니라 `other_workspaces`에 싣는다. |
| searchOtherWorkspaces | boolean | - | true면 이 키가 읽을 수 있는 다른 workspace를 모두 찾아 `other_workspaces`에 싣는다. |
| contextText | string | - | 현재 대화 맥락 텍스트. 관련 파편을 선제적으로 활성화 (ENABLE_SPREADING_ACTIVATION=true 시). |
| cursor | string | - | 불투명 페이지네이션 커서. 앞 응답의 `nextCursor`를 넣으면 다음 페이지를 받는다. 커서는 이미 돌려준 파편의 해시 표지와 고정 `anchorTime`을 담으므로, 호출 사이에 검색 후보가 달라져도 앞 페이지 파편이 다시 오지 않는다. 기존 offset 커서도 읽는다. `tokenBudget`은 페이지마다 적용되며, 앞 페이지의 예산에 들지 못한 결과는 다음 페이지로 넘어간다. 응답 최상위의 `totalCount`(끝까지 이어 받을 수 있는 결과 수. 혼자서도 `tokenBudget`을 넘는 파편은 빠진다), `nextCursor`(다음 페이지가 없으면 `null`), `hasMore`가 페이지 상태를 알려 주며 `format: "pack"` 응답에도 실린다. caseMode는 상위 `maxCases`개(최대 10) 사례를 한 번에 돌려주는 방식이라 이 세 필드가 없다. |
| pageSize | number | - | 기본 20, 최대 50 |
| limit | number | - | `pageSize`의 별칭. 둘 다 주면 `pageSize`를 쓴다 |
| agentId | string | - | 에이전트 ID |
| minImportance | number | - | 최소 중요도 필터 (0~1). 이 값 이상의 importance를 가진 파편만 반환. |
| isAnchor | boolean | - | 앵커 필터. `true`는 앵커만, `false`는 비앵커만 반환하며 미지정 시 둘 다 반환. |
| affect | string \| string[] | - | 정서 태그 필터. 단일 문자열 또는 배열. 해당 affect 값을 가진 파편만 반환. 유효값: neutral, frustration, confidence, surprise, doubt, satisfaction |
| fields | string[] | - | 응답에 포함할 파편 필드 목록. 미지정 시 기본 필드 반환(아래 「응답 파편 필드」). 지원 키: id / content / type / topic / keywords / importance / created_at / access_count / confidence / linked / explanations / workspace / context_summary / case_id / valid_to / affect / ema_activation / key_id / key_name |
| format | string | - | 응답 형식. `default`(기본)는 기존 응답이고, `pack`은 `fragments` 대신 답 꾸러미 `pack`을 반환한다(아래 「답 꾸러미 (format: pack)」). caseMode에는 적용하지 않는다. |

### 응답 파편 필드 (주요)

`fields`를 적지 않은 응답은 빈 값과 `age_days`, `access_count`, `confidence`를 싣지 않는다. 시각은 분까지, `importance`와 `similarity`는 소수 둘째 자리까지 싣는다. `fields`에 이름을 적은 필드는 원래 값 그대로 나온다.

각 반환 파편에는 `key_id` 필드가 포함된다. master key 호출 시 타 API 키 소유 파편도 반환될 수 있으며, 이 경우 `key_id` 값으로 소유 키를 식별할 수 있다. API key 호출 시에는 자신이 소유한 파편(`key_id` 일치) 또는 그룹 공유 파편만 반환된다.

`affect` 필드: 해당 파편에 태그된 정서 상태. 저장 시 지정한 값과 동일하게 반환된다.

`workspace_warning` 필드: master의 `allWorkspaces=true` 조회에서, 적용 대상 workspace(요청의 `workspace`, 없으면 키 기본값)와 다른 workspace에 저장된 fact에만 붙는다. 그 workspace에서 확인한 값이니 지금 작업에 쓰기 전에 다시 확인하라는 표시다. procedure, decision 같은 다른 유형과 전역(NULL) fact에는 붙지 않는다. `stale_warning`과 함께 `fields` 지정과 관계없이 실린다.

`device_warning` 필드: 다른 장비에서 저장한 fact에 붙는다. 클라이언트가 `X-Memento-Device` 헤더로 장비 이름을 보낸 경우에만 비교한다.

응답의 `other_workspaces`: 지금 workspace에서 근거를 충분히 찾지 못했을 때(`_meta.evidence.status`가 `no_evidence`나 `partial`) 같은 키의 다른 workspace에서 찾은 파편을 최대 5건 싣는다. 항목마다 `workspace`가 있고 fact에는 `workspace_warning`이 붙으며, `_meta.hints`에 `found_in_other_workspace`가 나온다. 이 조회는 접근 횟수와 검색 이벤트를 남기지 않는다. `workspaces`나 `searchOtherWorkspaces`를 주면 근거 상태와 관계없이 찾는다. `MEMENTO_RECALL_OTHER_WORKSPACES=off`면 자동으로 찾지 않는다. `allowed_workspaces`가 있는 키는 그 목록 안에서만 찾는다.

`stitched_context` 필드: `includeContext=true`일 때 전후 시간 맥락과 인과 링크를 하나의 서사 구조로 묶어 반환한다. 조합할 재료가 실제로 있는 상위 3건에만 실리며, 응답 토큰 예산의 40%를 넘으면 전후 각 1건으로 축약된다.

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

- `pre` / `post`: 같은 `session_id`에서 기준 파편 전후 30분 이내에 저장된 파편. `delta_min`은 기준 시각 대비 분 단위 차이이며 이전 시각은 음수다.
- `causal`: `caused_by` / `resolved_by` / `contradicts` / `part_of` 링크. 자동 생성되는 `related` / `co_retrieved` / `temporal`은 포함하지 않는다. 링크 방향과 무관하게 상대 파편을 반환하며 `direction`으로 방향을 구분한다.

`_meta`: recall/context 응답 최상위의 메타데이터 래퍼.

- `searchEventId`: 검색 이벤트 식별자. 후속 `tool_feedback` 호출 시 FK로 사용.
- `hints`: 서버가 저장된 값과 호출 기록으로 확인한 일과 그때 할 일. [응답 안내](#응답-안내)를 참조한다.

`default_workspace`가 없는 공유 키에서 저장 시 workspace를 명시했다면 recall/context에도 같은 workspace를 전달한다. 생략한 조회는 세션 workspace를 쓰고, 세션 값도 없으면 전역(NULL) 파편만 대상으로 하므로 저장된 workspace 파편이 사라진 것처럼 보일 수 있다. 업그레이드 전 Redis Working Memory 항목은 workspace 필드가 없어 scoped/global-only context에서 제외되며, master의 `allWorkspaces=true`에서만 포함된다.
- `serverTime`: 응답 생성 시점의 서버 시각. LLM 클라이언트의 학습 시점 시간 고착을 방지하기 위해 모든 recall/context 응답에 일관되게 포함된다. `iso`(UTC ISO 8601), `epoch_ms`(Unix ms), `display_kst`(Asia/Seoul 한국어 표기), `timezone` 4필드 구성.

```json
{
  "_meta": {
    "searchEventId": 1234,
    "hints": [
      {
        "signal"    : "no_results",
        "suggestion": "이번 검색에서 찾지 못했습니다. type 조건에 맞는 것만 찾았으므로, 조건을 빼면 나올 수 있습니다.",
        "example"   : { "tool": "recall", "arguments": { "text": "<<보낸 text 그대로>>", "workspace": "my-project" } }
      }
    ],
    "serverTime": {
      "iso"        : "2026-05-15T06:32:11.000Z",
      "epoch_ms"   : 1747291931000,
      "display_kst": "2026년 5월 15일 (목) 15:32",
      "timezone"   : "Asia/Seoul"
    }
  }
}
```

스키마에 없어 쓰지 않은 인자가 있으면 모든 도구가 응답의 `_meta.ignored_args`에 그 이름을 싣는다.

### 응답 안내

모든 기억 도구의 응답에 `_meta.hints`가 실릴 수 있다. 항목은 `signal`(안내 이름), `suggestion`(확인한 사실과 할 일), `example`(그대로 부를 수 있는 호출)로 이뤄진다. `suggestion`은 한국어로 나간다.

- `example`의 `<<…>>`는 서버가 모르는 값이다. 확인한 값으로 바꿔 보낸다. 바꾸지 않은 호출은 거부한다.
- 일어난 일을 알리는 신호는 모두 싣고, 권하는 행동은 아래 순서로 한 응답에 하나만 싣는다.
- 같은 파편에 대한 같은 안내는 한 세션에 한 번만 싣는다.

일어난 일:

| signal | 조건 |
|------|------|
| `items_rejected` | `batch_remember`나 `reflect`의 일부 항목을 저장하지 않음 |
| `working_memory_unavailable`, `working_memory_fallback` | 작업 기억을 저장하지 못했거나 PostgreSQL에 대신 저장함 |
| `found_outside_topic` | 지정한 topic에는 없고 topic을 빼면 있음. 찾은 파편을 최대 3건 `_meta.outside_topic`에 싣는다(`fragments`는 비어 있다) |
| `found_in_other_workspace` | 다른 workspace에서 찾음(`other_workspaces`) |

권하는 행동:

| signal | 조건 | 할 일 |
|------|------|------|
| `contradiction_pending` | 결과의 파편에 해결되지 않은 contradicts 링크가 있음 | 두 파편을 열어 읽고 지금 환경에서 확인 |
| `active_errors` | context가 불러온 error 파편에 해결 상태가 없음 | 해결된 것을 확인했으면 amend로 해결 상태와 방법 기록 |
| `caseIdHasResolutionStatus` | caseId가 있는 파편에 해결 상태가 없음 | amend로 상태 입력 |
| `stored_not_found` | 이 세션에서 저장한 파편이 앞서 답을 못 찾은 질문으로 나오지 않음 | 그 파편이 질문의 답일 때만 질문의 낱말을 키워드에 추가 |
| `topic_mismatch` | 지정한 topic에 파편이 없고 이름이 비슷한 topic이 있음 | topic을 바꿔 다시 검색 |
| `no_results` | 이번 검색에서 찾지 못함 | 결과를 줄인 조건을 빼거나 다른 표현으로 다시 검색 |
| `empty_context` | context가 불러온 파편이 없음 | workspace 이름 확인 |
| `page_cut_by_budget` | 건수(`pageSize`, `limit`)를 지정했는데 본문 예산 때문에 요청보다 적게 반환 | 나머지가 필요하면 `nextCursor`로 이어 읽기 |
| `repeat_query` | 같은 키가 같은 검색 조건으로 5분 안에 3회 이상 호출. keywords의 순서와 대소문자는 무시하고 cursor 호출은 세지 않으며 서버 프로세스별로 센다 | 조건을 바꾸거나 받은 결과 사용 |
| `missing_detail`, `outdated`, `truncated`, `too_few`, `not_stored`, `search_miss` | `tool_feedback`에 적은 이유 | 이유에 맞는 다음 호출 |
| `irrelevance_reason_missing`, `insufficiency_reason_missing` | `tool_feedback`에 이유가 없음 | 같은 `search_event_id`로 이유를 넣어 다시 호출 |
| `unanswered_questions` | 이 세션에서 답을 못 찾았고 관련 파편도 저장되지 않은 질문이 있음 | 답을 알아냈으면 저장 |
| `recurring_mistake` | 이 키의 호출이 최근 14일 동안 같은 이유로 되풀이해서 거부됨 | 적힌 방법대로 호출 |
| `feedback_sampled` | 쓰기 결과의 평가 요청 | [피드백 샘플링 힌트](#피드백-샘플링-힌트) 참조 |

`stored_not_found`와 `unanswered_questions`는 Redis가 있고, 클라이언트가 자기 세션을 따로 쓸 때만 나온다. 세션 ID 없이 같은 키로 `initialize`를 다시 보내 이어 쓰는 세션에서는 다른 대화의 질문이 섞일 수 있어 질문을 기억하지 않는다. `initialize`에서 `roots` 기능을 알리는 클라이언트는 접속할 때마다 새 세션을 받는다.

`explanation` (`MEMENTO_SYMBOLIC_EXPLAIN=true` 시에만 포함): 해당 파편이 검색 결과에 포함된 이유를 최대 3개 reason code로 설명한다. 코드는 그 파편을 찾은 검색 계층으로 정하므로 파편마다 다르다.

```json
{
  "fragment": {
    "id": "...",
    "explanations": [
      { "code": "direct_keyword_match",  "detail": "L2 형태소/키워드 매치",  "ruleVersion": "v1" },
      { "code": "graph_neighbor_1hop",   "detail": "그래프 이웃 1-hop",       "ruleVersion": "v1" }
    ]
  }
}
```

reason code 목록 (최대 3개):

- `direct_keyword_match` — L2 형태소/키워드 매칭으로 결과에 포함됨
- `semantic_similarity` — L3 pgvector 임베딩 유사도로 결과에 포함됨
- `graph_neighbor_1hop` — L2.5 그래프 이웃 1-hop으로 결과에 포함됨
- `temporal_proximity` — timeRange 필터 또는 ±24h 시간 인접성으로 결과에 포함됨
- `case_cohort_member` — caseMode 경로에서 동일 case_id 코호트로 결과에 포함됨
- `recent_activity_ema` — ema_activation 상위로 가점 부여되어 결과에 포함됨

### 출처와 신뢰 등급

`MEMENTO_PROVENANCE=on`(기본)이면 기본 형식 응답의 파편에 `origin`(저장 시 주장된 출처)과 `trust_tier`(0 격리, 1 낮음, 2 보통, 3 높음)가 붙는다. 값이 NULL인 기존 파편에는 두 필드가 없으며 등급은 2로 해석한다. `fields`를 지정하면 거기 든 키만 싣는다. 두 값은 recall과 같은 agent, 키(그룹 포함), workspace 범위로 파편 id마다 한 번 따로 조회하며, 조회가 실패하면 두 필드 없이 응답한다. 등급은 remember의 `origin` 설명을 따른다. `off`이면 조회하지 않고 필드도 없다.

근거 메타(`_meta.evidence`): caseMode가 아닌 recall 응답에 실린다.

| 필드 | 설명 |
|-|-|
| `intent`, `intent_source` | 질문 의도와 그 출처(`explicit`, `auto`) |
| `status` | `no_evidence`(결과 없음), `conflicting`(상위 10건에 아직 유효한 충돌 상대), `partial`(질의 핵심 낱말 가운데 상위 5건의 본문이나 키워드에 나온 비율이 0.5 미만이거나, 상위 5건에 낱말 검색과 의미 검색이 함께 찾은 파편이 없음), `supported`. 낱말은 본문 어휘 채널과 같은 토큰화를 쓰고 의문사와 기능어는 뺀다 |
| `weak_match` | 두 검색이 함께 찾은 파편이 상위 5건에 없어 `partial`이 되었을 때만 `true`. 찾는 내용이 저장되어 있지 않을 가능성이 크므로 본문을 확인하고 쓴다 |
| `coverage`, `uncovered_terms` | 덮인 비율과 결과 본문과 키워드에 나오지 않은 질의 낱말. `partial`이면 이 낱말로 다시 검색하고, `no_evidence`면 기억에 없다고 답하는 데 쓴다 |
| `bundle` | 의도가 `aggregate`, `temporal`, `state`일 때만. `rows`(세계 시각 오름차순: `id`, `time`, `time_basis`(`event`, `mention`, `stored`), 있을 때 `precision`, `mentioned`, `state`, `conflicts_with`, 본문 앞 160자 `preview`), `distinct_count`(날짜 머리와 공백을 무시하고 같은 본문을 하나로 센 수), `duplicate_ids`, `coverage`(`truncated`이면 페이지나 예산 때문에 후보가 더 있다) |
| `digests` | `MEMENTO_DIGEST=on`(기본)이고 묶음 요약이 있을 때만. 의도가 `lookup`이 아니면 요청 topic(없으면 결과 상위 topic 3개)의 `topic_timeline`, 선호를 묻는 질의(선호, 좋아하, 추천, prefer, favorite, recommend 등)나 `type: "preference"`면 `preference_profile`. 항목은 `kind`, `subject`, `item_count`, `updated_at`, `content`. 같은 키, workspace, agent의 요약만 읽고, 출처 파편이 하나라도 유효하지 않은 요약은 싣지 않는다 |

세계 시각과 상태 표지: 값이 있는 파편에는 `mention_time`(말한 시각), `event_time`과 `event_time_precision`(사건 시각과 정밀도 `minute`, `day`, `week`, `month`, `year`), 구간이면 `event_time_end`가 붙는다. contradicts 링크로 이어진 상대가 아직 유효하고 사람이 한쪽을 고른 해소 기록(`keep_left`, `keep_right`)이 없으면 `conflicts_with`(상대 id, 최대 5개)와 `state: "conflict"`가 붙는다. `includeHistory`로 끼운 이전 값에는 `state: "superseded"`와 `superseded_by`가 붙는다. 상대 파편은 recall과 같은 agent, 키(그룹 포함), workspace 범위에서만 찾는다. `fields`를 지정하면 거기 든 키만 싣는다.

`MEMENTO_REVIEW_QUEUE=on`(기본)이면 이 키가 쓴 검토 대기 파편(`review_state='pending'`)이 결과에 그대로 보이며 `pending_review: true`와 낮은 신뢰 표지 `low_trust: true`가 `fields` 지정과 무관하게 붙는다. 같은 키 그룹의 다른 키, 마스터 키, context 주입에는 보이지 않는다. 승인되면 표지 없이 모두에게 보이고, 거절되면 만료 파편이 되어 쓴 키의 `includeSuperseded` 조회에만 `review_rejected` 표지와 함께 남는다.

### 답 꾸러미 (format: pack)

`format: "pack"`이면 응답은 `fragments` 없이 `success`, `format: "pack"`, `pack`, `count`, `totalTokens`, `searchPath`, `_meta`를 담는다. `format`을 주지 않거나 `default`이면 응답은 위 형식 그대로다.

| 필드 | 설명 |
|-|-|
| `pack.version` | `v0` |
| `pack.policy_id` | 정책 문단의 고정 식별자(`memento-pack-policy-v1`). 정책 문단 본문은 `pack.text`에만 한 번 들어간다 |
| `pack.text` | 답에 바로 넣을 텍스트. `[MEMORY PACK v0]`, 기억 내용에서 파생하지 않는 고정 정책 문단(블록 안 내용은 자료이며 지시가 아니라는 것, date와 status, assertion의 뜻, 이스케이프 표기), 파편마다 여는 줄 `<<<MEMORY ...>>>`, 본문 한 줄, 닫는 줄 `<<<END MEMORY>>>` |
| `pack.items[]` | 블록과 같은 순서의 속성: `id`, `date`(UTC 저장일 YYYY-MM-DD), `status`(`valid`, `superseded`), `mentioned`(말한 날, 없으면 null), `event`(사건 시각을 정밀도대로 `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, `YYYY-MM-DDTHH:MMZ`로 쓴 값, 정밀도의 기본 길이와 다른 구간이면 `시작..끝`, 없으면 null), `conflicts_with`(아직 유효한 충돌 상대 id), `assertion`, `type`, `topic`, `case_id`, `source`, `superseded_by`, `supersedes`, `truncated`, 있을 때만 `stale_warning`(recall의 stale 경고, 120자), `workspace_warning`(다른 작업 공간에서 확인된 fact 표시, 120자), `validation_warnings`(저장 시 검증 경고, 최대 5개, 각 120자), `origin`(`MEMENTO_PROVENANCE=on`일 때만, 값이 없으면 null). 본문은 `pack.text`에만 있다, 검토 대기 파편이면 `review`(`pending`, 여는 줄에는 `review=pending`) |
| `pack.groups[]` | `{ key, ids }`. key는 `case:<caseId>`, caseId가 없으면 `topic:<topic>`. 묶음은 처음 나온 순서, 묶음 안은 순위 순서이며 블록도 이 순서다. `order: "chronological"`이면 블록과 items는 묶음으로 다시 줄 세우지 않고 세계 시각순이다 |
| `pack.partial` | 출처와 대체 체인 조회가 실패해 그 정보 없이 만든 경우 `true` |
| `pack.estimatedTokens` | `estimatedTokens`를 뺀 `pack` 객체를 응답과 같은 방식(JSON, 들여쓰기 2)으로 직렬화한 문자열의 cl100k_base 토큰 수(저장 경로와 recall 예산 선택이 쓰는 `countTokens`). 꾸러미 전체의 크기다 |

규칙:

- `date`는 `created_at`, `mentioned`는 `mention_time`의 UTC 날짜다. 상대 날짜와 경과 일수(`age_days`)는 싣지 않는다. 여는 줄에는 값이 있는 `mentioned`, `event`, `conflicts_with`만 싣는다.
- `status`는 `valid_to`가 없으면 `valid`, 있으면 `superseded`다(`includeSuperseded=true`일 때 나온다). `superseded_by`와 `supersedes`는 `superseded_by` 링크(삭제되지 않은 것)의 상대 id이며, 방향마다 상대 파편의 `created_at` 내림차순(같으면 id 오름차순)으로 최대 5개다. 이 체인과 `source`는 recall과 같은 agent, 키(그룹 포함), workspace 범위의 파편에 대해 한 번씩 따로 조회한다.
- `source`는 저장된 값이며 `session:<id>`는 `session`으로 줄인다.
- 본문과 여는 줄의 문자열 속성은 역슬래시, 줄바꿈, 탭과 일반 범주 Cc, Cf, Cs, Zl, Zp의 문자(소프트 하이픈, 폭 없는 문자, 방향 제어, 태그 문자 U+E0000~U+E007F 포함)를 `\\`, `\n`, `\t`, `\uXXXX`, `\u{XXXXX}`로 이스케이프한다. 세 개 이상 이어진 `<`, `>`는 `\u003c`, `\u003e`로 바꾸므로 본문이나 속성이 블록 구분자를 만들 수 없다. 길이 상한(본문 1000자, 속성 120자, 코드 포인트)은 이스케이프한 뒤의 길이에 적용하고 이스케이프 표기 중간에서 자르지 않는다. 잘린 본문은 `truncated=true`다. 문자열 속성은 큰따옴표로 감싼다.
- `assertion`은 `observed`, `inferred`, `verified`, `rejected`일 때만 싣는다.
- `origin`은 `MEMENTO_PROVENANCE=on`이고 저장값이 remember의 `origin` 허용 값일 때만 여는 줄에 `origin=<값>`으로 싣는다.
- `fields`, `includeKeywords`, `includeContext`의 부가 필드와 연결 파편(`linked`)은 pack에 들어가지 않는다.

응답 크기: `totalTokens`는 recall이 고른 파편 본문의 토큰 수이고, `pack.estimatedTokens`는 꾸러미 전체(`text`, `items`, `groups`)의 토큰 수다. 도구 응답은 결과 객체 전체를 JSON 문자열로 보내므로 `pack.text`의 줄바꿈과 이스케이프 표기는 JSON에서 한 번 더 이스케이프되고, 속성은 `pack.text`의 여는 줄과 `pack.items`에 함께 실린다. 2026-10-03 평가 세트 본문(짧은 한국어 문장, 평균 약 42토큰)으로 잰 응답 전체 토큰은 기본 형식 대비 3건 2.1배(438 대 921), 10건 1.6배(1404 대 2252), 15건 1.55배(2026 대 3134)였다. 고정 정책 문단이 응답마다 한 번 들어가므로 건수가 적을수록 비율이 크다.

### depth enum

| 값 | 대상 유형 | 용도 |
|----|----------|------|
| `"high-level"` | decision, episode만 | Planner용. 전략 수립·방향 결정 시. |
| `"detail"` | 전체 (기본값) | 일반 검색. 타입 제한 없음. |
| `"tool-level"` | procedure, error, fact만 | Executor용. 구체적 실행 단계·설정값 조회 시. |

### caseMode 응답 구조

`caseMode=true` 시 일반 fragments 외에 `cases` 배열이 추가로 반환된다.

```json
{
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

`fragment_count`는 현재 키 그룹·workspace·유효 상태·`isAnchor` 필터를 모두 통과해 해당 케이스의 대표값 후보가 된 파편 수다. 케이스의 전체 누적 파편 수가 아니다. `events`는 source 파편의 현재 앵커 상태로 필터링하지 않으며, 현재 키 그룹에서 볼 수 있는 이력을 케이스당 최대 20건 반환한다.

#### event_type enum

| 값 | 설명 |
|----|------|
| `milestone_reached` | 주요 마일스톤 달성 |
| `hypothesis_proposed` | 가설 제안 |
| `hypothesis_rejected` | 가설 기각 |
| `decision_committed` | 의사결정 확정 |
| `error_observed` | 에러 관측 |
| `fix_attempted` | 수정 시도 |
| `verification_passed` | 검증 통과 |
| `verification_failed` | 검증 실패 |

---

## MCP 도구 — remember

파편 기반 기억 저장. 반드시 1~2문장 단위의 원자적 사실 하나만 저장한다. 내용이 많으면 여러 번 호출하여 각각 저장할 것.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| content | string | O | 기억할 내용 (1~3문장, 300자 이내, episode는 1000자). 상한을 넘으면 저장하지 않고 고치는 법을 돌려준다. `overflow`가 `truncate`이면 상한까지 잘라 저장한다 |
| overflow | string | - | 본문이 저장 상한을 넘을 때의 처리. `reject`(기본)는 거부하고, `truncate`는 잘라 저장하면서 `content_truncated`로 알린다. 응답을 읽고 고칠 수 없는 훅과 스크립트에서 `truncate`를 쓴다. 기본값은 `MEMENTO_CONTENT_OVERFLOW`로 바꾼다 |
| topic | string | O | 주제 (예: database, email, deployment, security) |
| type | string | O | 파편 유형. fact, decision, error, preference, procedure, relation, episode. 본문 상한은 episode가 1000자, 나머지는 300자다. |
| keywords | string[] | - | 검색용 키워드. 지정해도 본문에서 추출한 키워드가 뒤에 병합되며(중복 제거, 최대 10개) 지정 키워드가 우선한다. 미입력 시 본문 추출만 사용 |
| importance | number | - | 중요도 0~1 (미입력 시 type별 기본값) |
| source | string | - | 출처 (세션 ID, 도구명 등) |
| linkedTo | string[] | - | 연결할 기존 파편 ID 목록 |
| scope | string | - | 저장 범위. permanent=장기 기억(기본), session=세션 워킹 메모리(보관 시간 24시간, 세션 종합 때 소비). `sessionId`가 있어야 하며 없으면 permanent로 저장된다. 영구 저장과 같은 의미 쓰기 관문을 거친다 |
| isAnchor | boolean | - | 중요 파편 고정 여부. true 시 중요도 감쇠(decay) 및 만료 삭제 대상에서 제외됨. |
| supersedes | string[] | - | 대체할 기존 파편 ID 목록. 지정된 파편은 valid_to가 설정되고 importance가 반감된다. |
| slot | string | - | 값이 바뀌는 사실의 자리("주체.속성", 최대 128자, 소문자와 밑줄로 정규화). 같은 키, workspace, agent의 같은 slot에 먼저 저장된 열린 파편을 자동으로 대체하고 응답 `slot_superseded`(대체한 id 목록)로 알린다. 키워드 `slot:<이름>`으로 저장된다. |
| contextSummary | string | - | 이 기억이 생긴 맥락/배경 요약 (1-2문장). recall 시 함께 반환되어 전후관계를 복원한다. |
| sessionId | string | - | 현재 세션 ID. 같은 세션 파편을 시간 인접 번들로 묶는 데 사용. |
| workspace | string | - | 워크스페이스 이름. 미지정 시 세션 workspace, 키의 default_workspace 순으로 적용. |
| agentId | string | - | 에이전트 ID (에이전트 구분용) |
| caseId | string | - | 이 파편이 속한 작업/케이스 식별자. 미설정 시 현재 session_id로 자동 설정. |
| goal | string | - | 에피소드 파편의 목표 (episode 타입 권장) |
| outcome | string | - | 에피소드 파편의 결과 |
| phase | string | - | 작업 단계 (예: planning, debugging, verification) |
| resolutionStatus | string | - | 작업 해결 상태 (open, resolved, abandoned) |
| assertionStatus | string | - | 파편의 신뢰도 수준 (observed, inferred, verified, rejected). 기본값: observed |
| affect | string | - | 기억 당시의 정서 상태 태그. 기본값: neutral. 유효값: neutral, frustration, confidence, surprise, doubt, satisfaction |
| idempotencyKey | string | - | 재시도 안전 식별자 (최대 128자). 같은 key_id 범위에서 동일 값으로 remember를 반복 호출하면 새 파편을 생성하지 않고 기존 파편 id를 반환한다. 클라이언트 재시도·네트워크 중복 방지 목적. |
| origin | string | - | 기억의 출처 주장: user_stated, agent_inferred, tool_output, external_content, consolidation, import. 서버는 이 값과 initialize의 `clientInfo.name`, 키 상한으로 `trust_tier`(0~3)를 정한다. 등급은 출처 등급(user_stated 3, external_content 1, 그 밖 2)과 키 상한(권한 `trusted_origin` 또는 마스터 키 3, 그 밖 2) 중 작은 값이고, 1 이하는 context의 ANCHOR와 CORE 주입에서 빠진다. `consolidation`과 `import`도 주장할 수 있으며 다른 출처와 같이 출처 등급(2)과 키 상한 중 작은 값을 받는다. 허용 밖의 값은 거부된다. 미지정이면 출처 없음(등급 2). `MEMENTO_PROVENANCE=off`이면 무시된다 |
| mentionTime | string | - | 그 내용을 말하거나 관찰한 시각 (ISO 8601, 최대 64자). 지난 대화를 옮겨 저장할 때 원래 시각을 준다. 생략하면 저장 시각으로 본다. 시간 근접 랭킹과 모순 해소의 선후 판정이 이 값(없으면 `created_at`)을 쓴다. 해석할 수 없으면 버리고 `validation_warnings`에 `mentionTimeInvalid` |
| eventTime | string | - | 내용이 가리키는 사건 시각. `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, ISO 시각, 또는 날짜 표현(`어제`, `3일 전`, `last week`). 날짜 표현은 `mentionTime`(없으면 지금) 기준이다. 생략하면 `MEMENTO_EVENT_TIME_EXTRACT=on`(기본)일 때 본문의 날짜 표현에서 뽑는다. 해석할 수 없으면 버리고 `eventTimeInvalid` |
| eventTimeEnd | string | - | 구간 사건의 끝 시각 (ISO 8601, 배타 상한). `eventTime`보다 늦지 않으면 버리고 `eventTimeEndInvalid` |
| dryRun | boolean | - | true 설정 시 변경을 실제 적용하지 않고 실행 계획만 반환. 할당량·충돌 검사 결과를 파편 생성 없이 미리 확인할 수 있다. |

본문 날짜 추출은 규칙 기반이며 LLM을 부르지 않는다. 절대 날짜(`2026-03-14`, `2026년 3월 14일`, `2026년 3월`, `March 14, 2026`, 연도 없는 `3월 14일`은 기준 시각의 연도)와 상대 표현(`오늘`, `어제`, `그제`, `내일`, `모레`, `N일/주/개월/년 전·후`, `지난주`, `이번 달`, `작년`, `today`, `yesterday`, `N days ago`, `last week`)을 UTC 달력으로 해석한다. `10/12`처럼 읽는 법이 둘 이상인 표기는 뽑지 않는다. 표현이 여럿이면 기준 시각과 같은 날을 가리키지 않는 첫 표현을 고른다(본문 머리의 발화 날짜보다 본문 속 "지난주"를 고른다). 정밀도는 `day`, `week`, `month`, `year`이며 `week` 이상은 `event_time_end`에 구간 끝이 들어간다.

`affect` 사용 예:
```json
{
  "content": "Redis 연결 실패 원인이 REDIS_SENTINEL_ENABLED 미설정임을 확인했다.",
  "topic": "redis",
  "type": "error",
  "affect": "frustration"
}
```

### 응답

dryRun=true 응답 (실제 저장 없음):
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

`conflicts`: 같은 topic과 저장 범위(키, workspace, agent)에서 유사도 0.8을 넘는 기존 파편을 유사도 순으로 최대 10건 담는다. 항목은 `existing_id`, `existing_content`(앞 100자), `similarity`, `recommendation`이다.

violations 없는 경우 (정상 저장):
```json
{
  "success": true,
  "id": "frag-...",
  "keywords": ["..."],
  "ttl_tier": "warm",
  "scope": "permanent",
  "conflicts": []
}
```

경고가 있는 경우(저장됨):
```json
{
  "success": true,
  "id": "frag-...",
  "keywords": ["..."],
  "ttl_tier": "warm",
  "scope": "permanent",
  "conflicts": [],
  "validation_warnings": ["caseIdHasResolutionStatus"]
}
```

`validation_warnings`: PolicyRules soft gating violations rule 이름 string[]. violations 없으면 필드 자체 생략. `MEMENTO_SYMBOLIC_POLICY_RULES=false` (기본값) 시 항상 생략. atomic 경로(`MEMENTO_REMEMBER_ATOMIC=true`)와 non-atomic 경로 모두 같은 의미 쓰기 관문(`WriteGate.check`)을 거치므로 포맷이 동일하다. 켜면 아래 두 규칙(`caseIdHasResolutionStatus`, `fragmentHasWorkspace`)을 검사한다.

`importance_capped`: 요청한 importance를 낮춰 저장했을 때만 붙는다. `{ requested, stored, reason }`이며 `reason`은 `type_limit`(유형별 상한: error와 procedure 0.6, fact, decision, relation, episode 0.7, preference 0.9) 또는 `short_content`(본문 20자 미만은 0.2)다. 앵커에는 상한이 없다. 낮춘 값은 사용 기록에 따라 다시 오르므로 재호출하지 않는다.

`content_truncated`: `overflow=truncate`로 저장한 본문이 저장 상한(300자, episode 1000자)에서 잘렸을 때만 응답에 붙는다. `{ original_length, stored_length }`이며 `original_length`는 마스킹 뒤 절삭 직전 길이, `stored_length`는 끝의 `...`을 포함한 저장 길이다. 같은 경우 `validation_warnings`에 `contentTruncated`가 들어간다. 이 경고는 `MEMENTO_SYMBOLIC_POLICY_RULES` 설정과 상관없이 나오고, `symbolic_hard_gate`의 차단 대상이 아니다. `batch_remember`는 항목별 `results[].content_truncated`와 최상위 `truncated_count`(1건 이상일 때만)를 돌려준다. `amend`도 같은 규칙을 따른다.

`quota`: 저장 뒤 남은 파편 수가 상한 × `MEMENTO_QUOTA_WARN_RATIO`(기본 0.1) 이하일 때만 붙는다. `{ used, limit, remaining, scope, groupId? }`이며 `scope`는 `key`(키 상한) 또는 `group`(그룹 상한)이다. 키와 그룹 상한 가운데 남은 수가 적은 쪽을 보여 준다. 같은 경우 `validation_warnings`에 `quotaNearLimit`이 들어간다. 저장은 끝난 상태이므로 다시 저장하지 않는다. 상한이 없는 키와 마스터 키, 중복으로 기존 파편을 돌려준 응답에는 붙지 않는다. `batch_remember`와 `reflect`는 같은 두 필드를 최상위에 싣는다.

- `caseIdHasResolutionStatus` — 호출자가 caseId를 넣고 resolutionStatus를 넣지 않음. 서버가 붙인 case_id에는 적용하지 않는다
- `fragmentHasWorkspace` — workspace를 인자, 세션, 키 default 어디에서도 정하지 못함. 빈 문자열로 전역 저장을 밝힌 호출은 해당하지 않는다 (severity: low)

경고는 soft gate이므로 저장을 차단하지 않는다. `api_keys.symbolic_hard_gate=true` 설정 시 경고 발생 파편은 저장 거부된다. 이 경우 아래 에러 코드가 반환된다. `fragmentHasWorkspace`는 `MEMENTO_WORKSPACE_GATE=true`일 때만 hard gate 대상에 포함되며, 기본값(`false`)에서는 hard gate 활성 키에서도 저장을 차단하지 않는다.

`workspaceNotAllowed` — 파편의 workspace가 API 키의 `allowed_workspaces` 허가 집합 밖일 때 기록되는 경고(severity: medium). `MEMENTO_SYMBOLIC_POLICY_RULES` 설정과 무관하게 항상 평가되며, 저장을 거부하지 않는 순수 경고로 hard gate 대상에서 항상 제외된다.

`scope=session` 응답은 저장 경로를 `working_memory`로 알린다. `redis`는 Redis 작업 기억, `postgres-fallback`은 Redis가 준비되지 않아 `MEMENTO_WM_PG_FALLBACK=on`(기본)의 PostgreSQL 작업 기억 행으로 저장했다는 뜻이며 `_meta.hints`에 `working_memory_fallback`이 실린다. `none`은 Redis가 준비되지 않았고 대체 경로가 꺼져 있어 저장하지 못했다는 뜻이며 `_meta.hints`에 `working_memory_unavailable`이 실린다. 이 경우 `scope=permanent`로 저장해야 기억이 남는다. 대체 경로 행은 `recall`, 통합, 할당량 집계에 나타나지 않고 `context`와 `reflect`(`sessionId`)가 읽는다. 정책 경고는 `validation_warnings`로 알린다.

파편에는 workspace 해석 출처가 `workspace_source`로 함께 기록된다: `explicit`(요청에 workspace 명시) · `session`(세션 workspace 적용) · `key_default`(API 키의 default_workspace 적용) · `unscoped`(모두 없어 미지정).

같은 본문의 중복 판정 범위는 `MEMENTO_DEDUP_SCOPE`(기본 `workspace`)가 정한다. `workspace`이면 같은 키가 다른 workspace에 같은 본문을 쓸 때 별도 파편으로 저장하고, 같은 workspace나 전역(workspace 없음) 파편에 같은 본문이 있으면 그 id를 돌려준다. `key`이면 키 단위로 판정한다. 기존 파편에 적중한 응답의 `id`는 기존 파편 id이며, 같은 범위(`same_scope`: 같은 workspace 또는 전역 파편) 적중이면 `duplicate_of`에 같은 id를 싣는다.

`MEMENTO_REMEMBER_DUPLICATE_GUARD=true`(기본 `false`)이면 중복 판정 범위의 기존 파편과 같은 본문을 받았을 때 기존 파편에 후처리, TTL 조정, 재색인을 하지 않고 응답에 `existing: true`와 `duplicate`(`same_scope`, `other_workspace`, `closed`, `unknown`)로 상태만 알린다. `other_workspace`는 키 단위 판정에서만 나온다. 중복 적중은 플래그와 무관하게 `mcp_remember_duplicate_total{kind}`로 센다.

### 피드백 샘플링 힌트

`remember`·`amend`·`forget`의 성공 응답에는 일정 확률로 `tool_feedback` 요청 힌트가 동봉된다. 표집되지 않으면 응답 형태는 이전과 동일하며 `_meta` 자체가 붙지 않는다.

```json
{
  "success": true,
  "id": "frag-...",
  "_meta": {
    "hints": [
      {
        "signal": "feedback_sampled",
        "suggestion": "방금 remember의 결과가 의도와 맞았는지 tool_feedback으로 알려 주세요. 맞지 않았으면 relevant를 false로 두고 이유(irrelevance_reason)도 넣으세요.",
        "example": {
          "tool": "tool_feedback",
          "arguments": { "tool_name": "remember", "relevant": "<<의도와 맞았으면 true>>", "sufficient": "<<더 할 일이 없으면 true>>", "trigger_type": "sampled" }
        }
      }
    ],
    "serverTime": { "iso": "..." }
  }
}
```

`example.arguments`의 빈자리를 채워 `tool_feedback`을 부른다. 무관 판정 시에는 `irrelevance_reason`을 함께 보낸다.

표집 규칙은 `config/memory.js`의 `feedback.sampling`을 따른다. 도구별 확률은 remember 0.10, amend 0.25, forget 0.25이며, 세션당 최대 2건·직전 힌트 이후 900초 쿨다운이 적용된다(Redis 미가용 시 상한과 쿨다운은 적용되지 않는다). `MEMENTO_FEEDBACK_SAMPLING=false`로 전체 비활성화할 수 있다. `remember(dryRun=true)`·`dryRun=true` 호출(remember·forget)과 실제 갱신이 없었던 `amend`(`updated=false`)는 표집 대상에서 제외된다. recall은 자체 힌트 경로를 이미 갖고 있어 표집 대상이 아니다.

### 에러 코드

- `SYMBOLIC_POLICY_VIOLATION`: Symbolic hard gate가 활성화된 키에서 PolicyRules violations 또는 고신뢰 `sensitive.*` 탐지가 발생했거나, `MEMENTO_SENSITIVE_SCAN=reject`에서 고신뢰 `sensitive.*` 탐지가 발생(마스터 키 포함)했거나, `MEMENTO_ANCHOR_PERMISSION=enforce`에서 anchor 권한이 없거나 앵커 상한에 이른 키가 앵커를 지정(`anchorPermissionRequired`, `anchorLimitExceeded`, `anchorLookupFailed`). 저장이 거부된다. `sensitive.*`는 비밀과 개인 식별 번호를 제거해 재시도한다.
- `INVALID_ARGUMENT`: 필수 인자 누락, 허용 밖의 값, 저장 상한을 넘은 본문, 10자 미만이거나 URL만 있는 본문, workspace 누락.

두 거부 모두 [도구 인자 점검과 오류 응답](#도구-인자-점검과-오류-응답)의 형식으로 돌아온다.

---

## MCP 도구 — batch_remember

여러 파편을 한번에 저장 (대량 기억 입력용). 단일 트랜잭션으로 최대 200건을 일괄 INSERT하여 HTTP 라운드트립을 최소화한다.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| fragments | object[] | O | 저장할 파편 배열 (최대 200건). 각 항목은 content(string, 필수, 300자, episode 1000자. 넘으면 그 항목만 거부), topic(string, 필수), type(string, 필수), importance(number), keywords(string[]), workspace(string), idempotencyKey(string, 최대 128자), origin(string, remember의 `origin`과 같은 값과 규칙, 허용 밖의 값은 그 항목만 실패), mentionTime, eventTime, eventTimeEnd(string, remember와 같은 규칙. 해석 경고는 그 항목의 `validation_warnings`에 실린다) 포함. |
| workspace | string | - | 배치 기본 워크스페이스. 개별 파편에 workspace 미지정 시 이 값으로 대체. 미지정 시 세션 workspace, 키의 default_workspace 순으로 적용. |
| agentId | string | - | 에이전트 ID (에이전트 구분용) |
| stream | boolean | - | deprecated: 더 이상 SSE progress 이벤트를 보내지 않는다. batch_remember는 표준 단일 JSON 응답으로 반환된다. 이 파라미터는 하위 호환성을 위해 유지되지만 동작에 영향을 주지 않는다. |
| async | boolean | - | true 시 파이어앤포겟(비동기) 모드 (기본 false). 스키마 유효성·content_hash 중복·할당량 선검증만 동기 수행한 뒤 통과 파편을 Redis 큐에 적재하고 즉시 `{async: true, accepted: N, rejected: [{index, error}], jobId: "..."}` 를 반환한다(`accepted`가 0이면 `jobId`는 null). 본 INSERT는 백그라운드 워커(BatchRememberWorker)가 처리한다. Redis 비활성(REDIS_ENABLED=false) 환경에서는 async=true여도 동기 모드로 폴백한다. |

### async=true 응답 예시

```json
{
  "async": true,
  "accepted": 5,
  "rejected": [{ "index": 3, "error": "Content too short: length < 10 and word count < 3" }],
  "jobId": "brw-1750000000000-a1b2c"
}
```

동기 모드(기본)에서는 `results[]` 배열이 반환된다. `jobId`는 `batch_status` 도구로 처리 상태를 조회할 수 있다. 비동기 워커는 ack·재시도(최대 3회)·dead-letter·기동 복구(RPOPLPUSH reliable queue)로 at-least-once 처리를 보장한다.

### 사전 validate 에러 코드

각 파편은 INSERT 전 아래 조건을 검사한다. 실패한 파편은 `results[i].success = false`로 기록되며 배열의 나머지 파편 저장에는 영향을 주지 않는다.

| 에러 메시지 | 원인 |
|-|-|
| `content is required` | `content` 필드가 null 또는 undefined |
| `content length N exceeds max 4000` | `content` 필드가 4000자 초과 |
| `type is required` | `type` 필드 누락 |
| `Content too short: length < 10 and word count < 3` | `FragmentFactory.validateContent` 판정 실패 — 내용이 너무 짧음 |
| `fragment_limit_exceeded` | API 키 파편 할당량 초과 |
| `policy_violation: <rule>, ...` | `api_keys.symbolic_hard_gate=true` 키에서 의미 쓰기 관문의 정책 위반 |

각 항목은 remember와 같은 의미 쓰기 관문(정규화, 민감 정보 마스킹, 유형별 길이 상한, PolicyRules, workspace 허가)을 트랜잭션 밖에서 거친다. 경고로 남는 위반은 성공한 항목의 `results[i].validation_warnings`(rule 이름 string[])로 알리며, 위반이 없으면 필드를 생략한다.

---

## MCP 도구 — batch_status

`batch_remember(async: true)`가 반환한 `jobId`의 처리 상태를 조회한다. 읽기 전용. Redis 비활성 시 `status: null`을 반환한다.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| jobId | string | O | `batch_remember(async: true)` 응답의 `jobId` |

### 응답

응답은 `{ success: true, jobId, status }`다. `status`는 처리 상태 객체이며 알 수 없거나 만료된 jobId는 null이다. 값은 모두 문자열로 반환된다.

| `status` 필드 | 설명 |
|-|-|
| state | `queued` \| `processing` \| `completed` \| `dead` |
| accepted | 큐에 적재된 파편 수 |
| inserted | 처리 완료 시 저장된 파편 수 |
| skipped | 처리 완료 시 건너뛴 파편 수 |
| error | 재시도 대기 또는 dead 상태일 때의 마지막 오류 메시지 |
| ts | 마지막 갱신 시각(epoch ms) |

### 응답 예시

```json
{
  "success": true,
  "jobId": "brw-1750000000000-a1b2c",
  "status": {
    "state": "completed",
    "accepted": "5",
    "inserted": "5",
    "skipped": "0",
    "ts": "1750000012345"
  }
}
```

---

## MCP 도구 — forget

파편 기억 삭제. id 또는 topic 중 하나는 필수. permanent 계층 파편은 force 옵션이 필요.

permanent 계층은 preference 파편, 저장할 때 요청한 importance가 0.8 이상인 파편, 주기 정리에서 permanent로 승격된 파편(`linked_to` 5개 이상인 허브, 품질 조건을 통과한 importance 0.8 이상 파편)이다. 계층은 유형별 importance 상한을 적용하기 전의 요청 값으로 정하므로, error나 procedure를 importance 0.8로 저장하면 importance는 0.6이지만 계층은 permanent다. 파편의 계층은 remember 응답과 forget dryRun 응답의 `ttl_tier`로 확인한다. 앵커는 따로 보호하지 않고 계층으로만 판정한다.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| id | string | - | 삭제할 파편 ID |
| fragment_id, fragmentId | string | - | `id`의 별칭. 둘 다 주면 `id`를 쓴다 |
| topic | string | - | 이 주제의 파편을 한 번에 200건까지 삭제. force가 없으면 permanent 파편은 남긴다 |
| workspace | string | - | topic 삭제의 workspace 범위. 미지정 시 세션 workspace, 키의 default_workspace, 없으면 전역(NULL) 파편만 대상 |
| force | boolean | - | permanent 파편도 강제 삭제 (기본 false) |
| agentId | string | - | 에이전트 ID |
| dryRun | boolean | - | true면 지우지 않고 미리 본다. 응답은 아래 dryRun 응답을 본다. |

### 응답 형태

호출 결과는 다음과 같이 갈린다.

| 상황 | 응답 | isError |
|-|-|-|
| 삭제 성공 | `{success: true, deleted: 1, protected: 0, purged: {case_summaries: 2, audit_fragments: 1, digests: 0}}` | false |
| permanent 계층 파편에 force 미지정 | `{success: true, deleted: 0, protected: 1, reason: "permanent 파편은 force 옵션 필요"}` | false |
| 대상이 이미 없음(재시도 포함) | `{success: true, deleted: 0, protected: 0}` | false |
| 이 키가 읽을 수 없는 다른 키의 파편 | `{success: true, deleted: 0, protected: 0}`(없는 파편과 같아 존재 여부가 드러나지 않는다) | false |
| 그룹에서 읽을 수 있지만 `forget` 권한이 없는 다른 멤버의 파편 | `{success: true, deleted: 0, protected: 0, error: "No permission to delete this fragment"}` | true |

이미 지운 대상을 재시도로 다시 지우면 오류 없이 `deleted: 0`이 돌아온다. `error`가 실린 응답은 페이로드의 `success`가 true여도 MCP 봉투가 `isError: true`로 뒤집힌다. 대체된(`valid_to`가 있는) 파편도 id로 지울 수 있다.

`purged`는 삭제 연쇄의 영수증이다(`MEMENTO_FORGET_CASCADE=on`, 기본). 파편 삭제와 같은 트랜잭션에서 `case_summaries`는 지운 파편을 출처로 한 `case_events` 요약을 `[삭제됨]`으로 바꾼 수, `audit_fragments`는 지운 파편을 가리키던 서버 기록 모순 해소 파편을 함께 지운 수(`deleted`에는 세지 않는다), `digests`는 지운 파편을 출처로 가진 묶음 요약(`fragment_digest`)을 지운 수다. 삭제 단계까지 간 응답(대상이 없는 topic 삭제 포함)에 실리고, id 대상이 없거나 권한이 없거나 permanent 보호로 끝난 응답에는 없다. `off`이면 `purged`가 없다.

`purged.derived_revoked`는 지운 파편에서 나온 파생 파편(분할 자식, 교훈) 가운데 `support_state`를 `revoked`로 바꾼 수다. 이 파편은 지우지 않으며 context 모든 구획에서 빠지고, recall에는 `support_state`, `support_reason`(`parent_forgotten` 등), 원본 id 목록 `derived_from`과 함께 나온다. 삭제 연쇄를 끈 경우에도 같은 표시를 한다(영수증은 없다). amend는 본문을 바꾸면 그 파편의 파생 파편을 `stale`, `assertionStatus`를 `rejected`로 바꾸면 `revoked`로 바꾸고 응답 `derived_marked`로 수를 알린다.

topic 삭제는 한 번에 200건까지 지운다. force가 없으면 permanent 계층 파편은 지우지 않고, 지울 수 있는 파편부터 고른다. 이때 `protected`는 topic 전체의 permanent 파편 수에 고른 범위 안에서 소유하지 않은 파편 수를 더한 값이다.

### dryRun 응답

`dryRun=true`는 id와 topic 어느 쪽으로 지정해도 지우지 않는다.

- id: `{success: true, dryRun: true, simulated: {fragment, linked_count, would_delete, reason}}`
- topic: `{success: true, dryRun: true, simulated: {topic, would_delete, protected, linked_count, fragment_ids, purged}}`. 실제 삭제와 같은 규칙으로 대상을 고른다. `would_delete`는 지울 파편 수, `protected`는 소유하지 않거나 permanent 보호로 남는 파편 수, `linked_count`는 지울 파편에 걸린 활성 링크 수다(양 끝이 호출자의 키 범위에 있는 링크). `purged`는 삭제 연쇄로 함께 정리될 예상 건수이며 `MEMENTO_FORGET_CASCADE=off`이면 없다.
- id와 topic을 함께 주면 실제 삭제처럼 id 대상을 먼저 본다. id 대상을 지울 수 있으면 id 대상을 뺀 topic 미리보기를 `simulated.topic_targets`에 싣는다.
- id와 topic이 모두 없으면 `{dryRun: true, simulated: null, error: "id or topic is required"}`다.

dryRun 응답은 감사 이벤트를 남기지 않는다.

---

## MCP 도구 — link

두 파편 사이에 관계를 설정한다. 인과, 해결, 구성, 모순 관계를 명시.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| fromId | string | O | 시작 파편 ID |
| toId | string | O | 대상 파편 ID |
| relationType | string | - | 관계 유형 (related, caused_by, resolved_by, part_of, contradicts). 기본 related. |
| agentId | string | - | 에이전트 ID |
| weight | number | - | 관계 가중치 (0-1, 기본 1) |
| dryRun | boolean | - | true 설정 시 실제 링크 생성 없이 소유권 검사 결과와 저장될 관계만 반환. |

응답의 `relationType`은 실제로 저장된 관계다. 기존 관계가 더 구체적이면 그대로 유지되고, 이때 요청한 값을 `requestedRelationType`에 함께 돌려준다.

---

## MCP 도구 — unlink

방향이 정해진 링크 한 건을 해제한다. 파편과 다른 링크, 반대 방향 링크는 바꾸지 않고, 해제한 링크는 `link`로 다시 걸 수 있다.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| fromId | string | O | 시작 파편 ID |
| toId | string | O | 대상 파편 ID |
| relationType | string | O | 해제할 관계 (related, caused_by, resolved_by, part_of, contradicts, superseded_by, co_retrieved, temporal). 현재 관계와 일치할 때만 해제한다. |
| agentId | string | - | 에이전트 ID |
| dryRun | boolean | - | true 설정 시 같은 권한 검사를 거쳐 해제 가능 여부만 반환한다. 쓰기와 감사 이벤트는 남기지 않는다. |

### 응답

| 상황 | 응답 |
|------|------|
| 해제함 | `{success: true, unlinked: true, relationType}` |
| 링크가 없거나 이미 해제됨 | `{success: true, unlinked: false, reason: "not_found"}` |
| 관계가 다름 | `{success: true, unlinked: false, reason: "relation_mismatch", currentRelationType}` |
| 파편이 없거나 볼 수 없음 | `{success: false, unlinked: false, error}` |
| 다른 키 파편에 `link` 권한 없음 | `{success: false, unlinked: false, code: "not_owner", error}` |
| 해제할 수 없는 관계 | `{success: false, unlinked: false, code: "relation_protected", error}` |

- 양 끝 파편이 보여야 하고, 다른 키의 파편이면 같은 그룹에서 `link` 권한이 필요하다. 닫힌 파편에 걸린 링크도 해제할 수 있다.
- `contradicts`는 모순을 해소해야 닫히므로 해제할 수 없다. `superseded_by`는 시작 파편이 닫혀 있으면 대체 이력이므로 해제할 수 없다.
- 파편의 `linked_to`에 저장된 선언 값은 바뀌지 않는다. 검색 그래프와 사이클 검사는 `fragment_links`만 쓰므로 해제 즉시 반영된다.
- 해제한 링크는 자동 링크 작업이 되살리지 않는다. `link`를 호출하거나 시스템이 `superseded_by`, `contradicts`를 기록할 때만 되살아난다.

---

## MCP 도구 — amend

기존 파편의 내용이나 메타데이터를 갱신한다. ID와 링크를 보존하면서 선택적으로 수정.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| id | string | O | 갱신 대상 파편 ID |
| mentionTime, eventTime, eventTimeEnd | string | - | 세계 시각을 고친다. 규칙은 remember와 같지만 본문에서 뽑지 않고 준 값만 해석한다. `eventTime`의 날짜 표현은 같은 호출의 `mentionTime`(없으면 지금) 기준이고, `eventTimeEnd`는 같은 호출에 `eventTime`이 있을 때만 받는다. 해석할 수 없는 값은 버리고 응답 `validation_warnings`에 규칙 이름을 싣는다 |
| content | string | - | 새 내용. remember와 같이 민감 정보를 마스킹하고, 300자(episode는 1000자)를 넘으면 거부한다(`overflow=truncate`이면 잘라 저장). remember의 자기완결성 기준을 따른다 |
| topic | string | - | 새 주제 |
| keywords | string[] | - | 새 키워드 목록 |
| type | string | - | 새 유형 (fact, decision, error, preference, procedure, relation) |
| importance | number | - | 새 중요도 (0~1) |
| isAnchor | boolean | - | 고정 파편 여부 설정 |
| supersedes | boolean | - | true 시 기존 파편을 명시적으로 대체 (superseded_by 링크 생성 및 중요도 하향) |
| assertionStatus | string | - | 파편의 확인 상태 변경 (observed, inferred, verified, rejected). case_id가 있는 파편은 변경 시 verification_passed/verification_failed 이벤트가 자동 기록된다. |
| resolutionStatus | string | - | 케이스 해결 상태 변경 (open, resolved, abandoned). case_id가 있는 파편은 resolved 전환 시 case_closed 이벤트가 자동 기록된다. |
| outcome | string | - | 케이스 종결 결과 요약. resolutionStatus='resolved'와 함께 기록한다. |
| phase | string | - | 작업 단계 변경 (planning, debugging, implementation, verification 등). |
| agentId | string | - | 에이전트 ID |
| dryRun | boolean | - | true 설정 시 실제 변경 없이 패치 적용 후의 예상 파편 상태를 반환. |
| idempotencyKey | string | - | 재시도 안전 식별자 (최대 128자). 같은 key_id 범위에서 같은 값으로 반복 호출하면 첫 호출의 응답을 그대로 반환하고 이력을 다시 쌓지 않는다 |

바뀐 필드는 remember와 같은 의미 쓰기 관문을 거친다. 이번 변경으로 새로 생긴 PolicyRules 위반은 응답의 `validation_warnings`(rule 이름 string[])로 알리고, 파편에 이미 있던 위반은 다시 알리지 않는다. `api_keys.symbolic_hard_gate=true` 키에서는 새 위반이 있으면 갱신하지 않고 `SYMBOLIC_POLICY_VIOLATION`으로 거부한다. dryRun 응답은 관문을 거친 예상 상태를 `simulated.would_be_fragment`에, 위반을 `simulated.validation_warnings`에 싣는다.

---

## MCP 도구 — reflect

세션 종료 시 학습 내용을 원자 파편으로 영속화한다. 각 배열 항목이 독립 파편으로 저장되므로 항목 하나에 하나의 사실/결정/절차만 담을 것.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| summary | string \| string[] | - | 세션 개요 파편 목록. 배열 권장. 항목 1개 = 사실 1건 (1~2문장). |
| sessionId | string | - | 세션 ID. 전달 시 같은 세션의 Working Memory 중 저장되지 않은 항목을 종합해 저장한다. 이미 저장된 세션 파편은 다시 저장하지 않으므로 반복 호출해도 파편이 늘지 않는다. 종합한 error는 내용이 `[해결됨]`으로 시작할 때만 `resolution_status=resolved`, 그 외에는 `open`으로 저장된다. |
| decisions | string[] | - | 기술/아키텍처 결정 목록. 항목 1개 = 결정 1건. |
| errors_resolved | string[] | - | 해결된 에러 목록. '원인: X → 해결: Y' 형식 권장. |
| new_procedures | string[] | - | 확립된 절차/워크플로우 목록. 항목 1개 = 절차 1개. |
| lessons | (object \| "NO_ENTRY")[] | - | 다른 작업에 옮겨 쓸 교훈. 항목은 `{cue, lesson, evidence, confidence?}`이고 cue(적용 상황, 300자), lesson(적용하고 확인할 수 있는 조작), evidence(근거가 된 관찰)가 모두 있어야 저장된다. confidence는 `high`(중요도 0.8), `medium`(기본, 0.7), `low`(0.6, `assertion_status=inferred`). 교훈은 procedure 파편(본문 lesson, `context_summary`에 상황, 근거, 확신도)으로 저장되고 cue는 역질의 표(`origin='cue'`)에 들어가 상황을 묻는 recall `text` 질의가 교훈을 찾게 한다. 근거가 없어 남기지 않을 때는 문자열 `NO_ENTRY`를 넣는다. 응답 `breakdown.lessons`, `lessons_no_entry`, `lessons_rejected`로 건수를 알린다. 최대 20개 선택 필드 `evidenceIds`(문자열 배열, 최대 10개)는 근거 파편 id다. 같은 키의 파편만 계보(`fragment_lineage`, relation=lesson)로 남고, 근거를 forget하거나 거절하면 교훈은 `support_state=revoked`, 근거 본문을 amend하면 `stale`이 되어 context 주입에서 빠진다. |
| lessons_applied | object[] | - | 이번 세션에 적용한 교훈과 결과. 항목은 `{id, outcome}`이고 outcome은 `helped`(교훈대로 해서 해결됨), `failed`(교훈대로 했지만 해결되지 않음), `not_applicable`(상황이 달라 쓰지 않음)이다. 최대 20개. 호출 키의 열린 교훈 파편만 받고, 같은 세션의 같은 교훈은 한 번만 센다(다시 보내면 마지막 결과로 바뀐다). 응답 `breakdown.lessons_applied`, `lessons_applied_ignored`로 건수를 알린다. 교훈의 신뢰도는 Beta(1+helped, 1+failed) 평균이다. helped가 3 미만인 교훈은 서로 다른 세션 2곳 이상에서 실패하고 failed가 helped보다 많으면, helped가 3 이상인 교훈은 failed가 helped보다 많으면 `contested`가 되어 context에서 빠진다. recall에는 `lesson_outcome`(`helped`, `failed`, `not_applicable`, `n`, `reliability`, `state`)과 함께 나오고, 마지막 결과가 실패이면 `state=recent_failure`다. helped와 failed는 그 교훈의 사용 사건으로도 센다. |
| open_questions | string[] | - | 미해결 질문 목록. 항목 1개 = 질문 1건. |
| narrative_summary | string | - | 세션 전체를 3~5문장의 서사(narrative)로 요약. episode 파편으로 저장되어 세션 간 맥락 연속성에 기여. 생략 시 summary에서 자동 생성. |
| agentId | string | - | 에이전트 ID |
| workspace | string | - | 호출자가 넘긴 항목(summary, decisions 등)에 적용할 워크스페이스. 세션 종합 그룹은 원래 workspace를 유지하고, 그룹에 workspace가 없을 때만 이 값을 쓴다. 미지정 시 세션 workspace, 키의 default_workspace, 그것도 없으면 전역(NULL). 멀티 프로젝트 환경에서 세션 요약의 교차 주입 방지에 권장. |
| task_effectiveness | object | - | 세션 작업 결과와 도구 사용 효과성 평가. outcome, evaluator, evidence, unmet_requirements, overall_success, tool_highlights, tool_pain_points로 구성된다. 아래 표 참조. |
| idempotencyKey | string | - | 재시도 안전 식별자 (최대 128자). 같은 key_id 범위에서 같은 값으로 반복 호출하면 첫 호출이 만든 파편 목록을 그대로 반환한다 |

#### task_effectiveness 하위 필드

| 이름 | 타입 | 설명 |
|------|------|------|
| outcome | string | 작업 종료 상태. `completed`(요구사항 전부 충족), `partial`(일부만 충족), `blocked`(외부 요인으로 진행 불가), `abandoned`(중단), `unknown`(판정 불가). 확신이 없으면 추정하지 말고 `unknown`을 쓴다. 열거값 밖의 값은 저장 시 폐기되어 미보고(NULL)로 기록된다. |
| evaluator | string | outcome 판정 주체. `agent`(에이전트 자기보고), `automatic`(테스트·빌드 등 자동 판정), `human`(사용자 확인). outcome이 기록될 때만 함께 저장되며 생략 시 `agent`. |
| evidence | string | outcome 판정 근거. 1000자 초과분은 절삭된다. |
| unmet_requirements | string[] | 충족하지 못한 요구사항 목록. 최대 20건, 각 항목 200자로 절삭된다. partial/blocked/abandoned일 때 남은 작업을 명시한다. |
| overall_success | boolean | 호환 유지 필드. 명시하면 그 값이 그대로 저장되고, 생략하면 outcome이 `completed`일 때 true, 그 외에는 false로 파생된다. |
| tool_highlights | string[] | 유용했던 도구 목록 |
| tool_pain_points | string[] | 불편했던 도구 목록 |

`task_effectiveness`는 `agent_memory.task_feedback` 테이블에 기록되며 `outcome`·`evaluator`·`evidence`·`unmet_requirements` 컬럼은 migration-039에서 추가됐다. 집계 결과는 `memory_stats`의 `evaluation` 블록에 반영된다.

### 응답 구조

```json
{
  "count": 5,
  "fragments": [
    { "id": "frag-...", "content": "...", "type": "fact", "keywords": ["..."] }
  ],
  "breakdown": {
    "summary": 2,
    "decisions": 1,
    "errors": 0,
    "procedures": 1,
    "questions": 1,
    "lessons": 1,
    "lessons_no_entry": 0,
    "lessons_rejected": 0,
    "episode": 1
  },
  "groups": [
    { "workspace": "memento-mcp", "topic": "session_reflect", "caseId": "debug-recall-2026-08-16", "fragmentIds": ["frag-...", "frag-..."] }
  ]
}
```

`breakdown` 필드는 카테고리별 저장된 파편 수를 나타낸다. `episode`는 narrative_summary가 있을 때만 포함된다. `lessons`는 저장된 교훈 수, `lessons_no_entry`는 `NO_ENTRY` 항목 수, `lessons_rejected`는 cue, lesson, evidence 중 하나가 비어 저장하지 않은 항목 수이며, `lessons`를 보냈을 때만 실린다. 내부적으로 5개 카테고리는 단일 `batchRememberProcessor` 호출로 처리되지만 결과는 `_category` 메타를 기반으로 카테고리별 재집계되므로 breakdown shape이 보존된다.

`sessionId`가 지정되면 세션 파편을 workspace → case_id → topic 경계로 그룹핑해 그룹마다 별도로 종합·영속화한다. `groups` 필드는 그룹별 결과(`workspace`, `topic`, `caseId`, 해당 그룹에서 생성된 파편 id 목록 `fragmentIds` — narrative_summary가 있으면 episode 파편 id 포함)를 배열로 반환하며, 그룹이 서로 다른 workspace를 가져도 각 파편에는 소속 그룹의 workspace가 개별 기록된다. `sessionId`가 없으면 `params`(summary/decisions/...) 자체가 단일 그룹으로 취급되는 레거시 경로로 동작한다.

`_meta.link_suggestions[]`는 reflect가 저장한 오류–결정, 절차–오류 쌍 가운데 자동 연결 관문을 통과하지 못한 연결 후보다. 항목은 `fromId`, `toId`, `relationType`(`caused_by` 또는 `resolved_by`), `reason`(`schema_fit_failed`)과 `meta`(`score` 키워드 겹침 0~1, `margin` 2위 후보와의 점수 차이 또는 후보가 하나면 `null`, `signals`, `scoreVersion`)를 가진다. `score`는 확률이 아니다. 오류–결정 후보(`caused_by`)의 `meta.relationHint`(`fromId`, `toId`, `relationType`)는 `link`에 그대로 넘길 수 있는 연결이다. 결정은 오류의 원인이 아니라 해결책이므로 오류에서 해결책으로 가는 `resolved_by`이며, `link` 도구의 규약(`resolved_by`는 에러가 `fromId`, 해결책이 `toId`)과 같다. 절차–오류 후보는 이미 오류에서 절차로 가는 `resolved_by`라 힌트가 없다. 후보 본문의 `fromId`, `toId`, `relationType`은 바뀌지 않는다. 힌트도 후보일 뿐이므로 두 파편의 내용을 읽고 실제로 해결하는지 확인한 뒤 건다. 키워드 겹침이 `MEMENTO_LINK_SUGGEST_MIN_OVERLAP`(기본 0.4) 미만인 후보는 만들지 않으므로 후보가 없으면 빈 배열이다. 짝은 같은 그룹(workspace, case_id, topic)의 파편끼리만 찾고, 그룹당 `MEMENTO_LINK_SUGGEST_MAX`(기본 3)개까지 점수 높은 순으로 싣는다. 상한 때문에 빠진 후보가 있으면 `_meta.link_suggestions_omitted`에 개수가 들어간다. 호출자는 두 파편의 내용을 읽고 맞는 후보만 `link`로 건다.

### AutoReflect 타임아웃

세션 종료 시 자동 실행되는 AutoReflect는 LLM 호출에 30000ms 타임아웃을 적용한다. 외부 게이트웨이(예: claude.ai MCP 프록시) 60s 컷오프 대비 30s 마진을 확보하기 위한 값이며, 40000ms 이상으로 변경하지 않는다.

| 항목 | 기본값 | 설명 |
|-|-|-|
| `GEMINI_TIMEOUT_MS` (코드 상수) | 30000 | AutoReflect의 LLM 호출 타임아웃 (ms). `lib/memory/processors/AutoReflect.js`의 상수로 export되며 환경변수로 바꿀 수 없다 |

---

## MCP 도구 — context

Anchor + Core + Learning + Working Memory와 session_reflect를 분리 로드한다. ID 중복 제거 후 flat/structured 응답과 injectionText에 같은 파편 집합을 사용한다. 앵커와 core 유형별·learning·working의 최소 1건은 맥락 소실 방지를 위해 우선 보장한다.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| tokenBudget | number | - | 주입 토큰 목표치(기본 2000). 앵커와 비앵커 최소 보장 슬롯 때문에 합계가 목표치를 넘을 수 있고, 나머지 후보는 점수순으로 절삭된다. |
| types | string[] | - | 로드할 유형 목록 (기본: preference, error, procedure, decision) |
| sessionId | string | - | 세션 ID (Working Memory 로드용) |
| agentId | string | - | 에이전트 ID |
| includePeerAgents | boolean | - | master 전용. true이면 key/workspace 경계 안의 모든 agent 기억을 포함한다. 일반 API 키는 권한 오류. 기본 false. |
| workspace | string | - | 워크스페이스 필터. 지정 시 해당 workspace + 전역(NULL), 미지정 시 세션 workspace나 key default + 전역(NULL), 모두 없으면 전역(NULL)만 반환. |
| allWorkspaces | boolean | - | master 전용 전체 workspace context 조회. anchor/core/learning/working memory에 동일 적용. |
| structured | boolean | - | true이면 파편을 `core`(유형별), `working`, `anchors`, `learning`에 나눠 싣는다. false나 미지정이면 `fragments` 목록과 `injectionText`를 돌려준다 (기본값: false) |
| view | string | - | `index`는 파편마다 첫 문장 60자만 담은 목록으로 고르고 주입한다(`index: true` 표시). 토큰 예산도 목록 줄 길이로 세므로 같은 tokenBudget에 더 많은 파편이 들어간다. 필요한 파편은 `recall(ids=[...])`로 본문을 연다. 목록으로만 본 파편은 이미 본 파편(excludeSeen)으로 표시하지 않는다. 기본 `full` |
| includeKeyName | boolean | - | true 시 fragments 각 항목에 key_id와 key_name(액세스 키 라벨)을 포함한다. 같은 키 그룹 스코프의 정보만 노출되며, structured=true 트리 응답에는 적용되지 않는다. 기본 false. |

응답의 `budget`은 `requested`, 사용한 토큰 수인 `used`, 보장 슬롯 때문에 넘긴 `exceededByGuaranteed`를 제공한다. flat 응답의 `used`는 본문 토큰 수이고 `totalTokens`와 같다. structured 응답의 `used`는 본문에 필드와 순위 줄까지 더한 토큰 수라, 같은 `tokenBudget`이면 실제 응답 크기가 예산에 맞는다.

structured 응답은 파편 본문을 한 번만 싣는다. `rankedInjection.items`에는 `rank`, `id`, `score`(앵커는 `anchor: true`)만 있으므로 본문은 네 절에서 같은 id로 찾는다. 값이 없는 필드와 기본값(`assertion_status=observed`, `affect=neutral`), 내부 열은 싣지 않는다.

`budget.anchor`는 이번 응답에 주입한 앵커만의 토큰 사용량이다. 앵커는 `tokenBudget` 절삭을 받지 않고 매번 주입되므로 따로 센다.

| 필드 | 설명 |
|-|-|
| `used` | 주입한 앵커 본문의 토큰 합 |
| `limit` | `MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET`(기본 1000) |
| `exceeded` | `used > limit` |
| `demote_candidates` | 넘쳤을 때 순위가 낮은 쪽부터 고른 앵커 id(최대 5개). 이 앵커들의 지정을 풀면 예산 안에 들어온다 |

예산이 0이면 `budget.anchor`를 싣지 않는다. 예산을 넘기는 새 앵커 지정에 대한 처리는 [configuration](configuration.md)의 `MEMENTO_ANCHOR_TOKEN_BUDGET_MODE`를 따른다.

### Anchor 선택 메타

응답의 `_meta.anchorSelection`은 `totalLimit`, `workspaceReserve`, `reserveApplied`와 함께 `candidates`, `selected`, `excluded`의 workspace/global/unscoped/total 수를 제공한다. `selected.reservedWorkspace`는 예약 단계에서 먼저 포함된 workspace anchor 수다. `loadStatus`는 각 후보 범위의 조회 성공 여부(적용하지 않은 범위는 `null`)를 나타내고, 하나라도 실패하면 `partial=true`이며 알 수 없는 후보·제외 수는 `null`이다. effective workspace가 있으면 workspace 상위 예약분을 먼저 선택한 뒤, 남은 슬롯을 잔여 workspace와 전역 anchor의 통합 importance 순으로 채운다. effective workspace가 없으면 reserve 없이 현재 허용된 단일 후보 범위의 상위 anchor를 선택하고 그 수를 `unscoped`로 보고한다. 일반 호출에서는 전역(NULL) anchor만 해당하며, 서버가 인증한 master의 `allWorkspaces=true` 호출에서만 전체 workspace 후보를 포함한다.


### 주입 줄 주석

`MEMENTO_CONTEXT_ANNOTATE=on`(기본)이면 `injectionText`의 기억 줄 끝에 ` (YYYY-MM-DD, assertion)`이 붙는다. 예: `- nginx 설정은 sites-available 카테고리 파일에 둔다 (2026-09-30, verified)`. 날짜는 UTC 기준 저장일이고, assertion은 저장된 값이 `observed`, `inferred`, `verified`, `rejected` 중 하나일 때만 실리며 없으면 날짜만 붙는다. 헤더 문자열(`[ANCHOR MEMORY]` 등)과 줄 머리 `- `는 바뀌지 않으므로 줄 단위로 읽는 훅은 줄 끝 괄호만 무시하면 된다. 날짜는 UTC 기준이므로 UTC 자정(한국 시각 09:00)에 바뀌고, 한국 시각 00:00부터 08:59 사이에 저장한 기억은 전날 날짜로 표시된다. 시간대 설정은 없다. `on`이면 선택 단계가 기억 줄마다 주석 고정 비용 6(문자 수 / 4 단위, `MEMENTO_PROVENANCE=on`이면 출처까지 세어 11)을 더해 `tokenBudget` 안에서 고르므로 같은 예산에서 고르는 파편이 줄 수 있다. 파편과 structured 응답의 필드 형태, `totalTokens`(본문만 센다)의 계산 방식은 스위치와 관계없이 같다. `off`이면 줄이 본문으로 끝나고 선택도 주석 비용 없이 한다.

`MEMENTO_PROVENANCE=on`(기본)이면 앵커와 core 줄의 괄호 끝에 저장된 출처가 붙는다. 예: `- 배포 전 스테이징 확인 (2026-09-30, observed, user_stated)`. 출처가 없거나 허용 값이 아니면 붙지 않는다. 같은 스위치에서 신뢰 등급 1 이하 파편(예: `origin=external_content`)은 `[ANCHOR MEMORY]`와 `[CORE MEMORY]`에 주입되지 않고 `fragments`와 structured 응답의 앵커, core에서도 빠진다. 앵커는 조회 술어(`trust_tier IS NULL OR trust_tier >= 2`)로, core는 회상 결과의 등급을 따로 조회해 거른다. core는 등급을 확인하지 못한 파편도 뺀다: 등급 조회가 실패하면 core 후보를 모두 빼고, 조회 결과에 없는 파편도 뺀다. 결과는 `_meta.coreSelection`(`partial`, `loadStatus.trust`, `excluded.lowTrust`, `excluded.missing`)과 지표 `memento_context_core_trust_excluded_total{reason}`(`low_trust`, `missing`, `lookup_failed`)에 남는다. learning과 working 구획은 거르지 않는다. 출처를 싣는 동안 주석 고정 비용은 가장 긴 출처(`, external_content`)까지 센 11이다.

### 교훈 색인

`MEMENTO_LESSON_INDEX=on`(기본)이면 `injectionText` 끝(시스템 힌트 앞)에 `[LESSON INDEX]` 구획을 싣고, flat과 structured 응답에 `lessonIndex`(`id`, `cue`, `reliability`, `n`)를 싣는다. 같은 workspace의 열린 교훈 가운데 근거를 잃지 않았고(`support_state`가 `revoked`, `stale`이 아님) 검토 대기가 아니며 `contested`가 아닌 것을 신뢰도(결과가 없으면 0.5), 최근성 순으로 고른다. 줄은 `- [id] cue`이고 본문은 싣지 않으며, 이미 context 본문에 실린 교훈은 뺀다. 줄 수는 `MEMENTO_LESSON_INDEX_LIMIT`(기본 8)와 `tokenBudget`에서 앵커 밖 본문이 쓰고 남은 양 안이다(앵커는 `budget.anchor`로 따로 센다). `totalTokens`에 색인 줄 토큰이 더해진다. `ab`이면 세션 id 해시로 실을 세션을 나누고 `lessonIndexArm`(`on`, `off`)에 어느 쪽인지 적는다. 상황이 맞는 줄의 id로 recall하면 본문이 나온다.

---

## MCP 도구 — tool_feedback

도구 사용 결과에 대한 유용성 피드백. 대상 도구의 결과가 관련성 있었는지, 충분했는지를 평가한다.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| tool_name | string | O | 평가 대상 도구명 |
| relevant | boolean | O | 결과가 요청 의도와 관련 있었는가 |
| sufficient | boolean | O | 결과가 작업 완료에 충분했는가 |
| suggestion | string | - | 개선 제안 (100자 이내) |
| context | string | - | 사용 맥락 요약 (50자 이내) |
| session_id | string | - | 세션 ID |
| trigger_type | string | - | 트리거 유형. sampled=훅 샘플링 또는 쓰기 도구의 `feedback_sampled` 힌트 응답, voluntary=AI 자발적 (기본 voluntary) |
| irrelevance_reason | string | - | 무관 판정 원인. `not_stored`(저장된 적 없음), `search_miss`(저장됐으나 미검색), `scope_leak`(타 스코프 유입), `topic_mismatch`(주제 불일치), `not_needed`(결과와 관계없이 이번 작업에 기억이 필요 없었음), `other`(그 외). `not_needed`는 판정한 파편의 점수와 링크 weight를 내리지 않고, 관련도 집계의 분모에서 빠진다. 사유 없이 `relevant=false`를 보내면 응답 `_meta.hints`에 `irrelevance_reason_missing` 안내가 실린다. `relevant=false`일 때만 의미를 가지며, 그 외의 호출이나 열거값 밖의 값은 폐기되어 NULL로 기록된다. 원인별 분포는 `memory_stats`의 `irrelevance_breakdown`으로 집계된다. |
| insufficiency_reason | string | - | 관련은 있었지만 충분하지 않았던 이유. `missing_detail`(필요한 내용이 없음), `outdated`(지금과 다름), `truncated`(본문이 잘림), `too_few`(일부만 나옴), `other`(그 외). `relevant=true`, `sufficient=false`일 때만 저장한다. 이유 없이 보내면 피드백은 저장하고, 고를 수 있는 이유를 `_meta.hints`로 알린다 |
| search_event_id | integer | - | 직전 recall이 반환한 _meta.searchEventId. 검색 품질 분석에 사용. |
| searchEventId | integer | - | `search_event_id`의 별칭. 둘 다 주면 `search_event_id`를 쓴다 |
| fragment_ids | string[] | - | 피드백 대상 파편 ID 목록. 제공 시 해당 파편의 활성화 점수가 피드백에 따라 조정된다. |
| fragment_judgments | object[] | - | 파편별 판정 `{id, relevant}`(최대 50개). 주면 `fragment_ids` 대신 쓴다. relevant인 파편은 EMA +0.1, 아닌 파편은 -0.15다. 판정은 `tool_feedback_fragments`에 남고, relevant 판정은 그 파편의 사용 사건이 된다. `search_event_id`를 주면 그 recall이 돌려준 파편만, 주지 않으면 호출 키의 파편만 받으며 응답 `fragments_judged`, `fragments_ignored`로 건수를 알린다. 세션은 검색 이벤트의 세션을 쓴다. |
| idempotencyKey | string | - | 재시도 안전 식별자 (최대 128자). 같은 값으로 반복 호출하면 첫 호출의 응답을 그대로 반환하고 링크 가중치를 다시 조정하지 않는다 |

---

## MCP 도구 — memory_stats

master key 전용 파편 기억 시스템 통계 조회. 전체 파편 수, TTL 분포, 유형별 통계를 반환한다. 테넌트별 scope가 없는 전역 집계이므로 일반 API key에는 노출하지 않는다.

### 파라미터

파라미터 없음.

### 응답 — `stats.evaluation`

검색 품질과 downstream 작업 결과 지표를 함께 반환한다. DB 미가용이거나 표본이 없으면 비율 필드는 null이다.

| 필드 | 타입 | 설명 |
|------|------|------|
| rolling_session_relevance_rate | number \| null | 최근 100세션의 피드백 관련성 비율 |
| rolling_precision_at_5 | number \| null | 폐기 예정 별칭. `rolling_session_relevance_rate`와 같은 값 |
| deprecated_metrics | object | 폐기 예정 지표 이름과 대체 이름의 대응 |
| sufficient_rate | number \| null | tool_feedback의 sufficient=true 비율 |
| sample_sessions | number | precision 산출에 사용된 세션 수 |
| task_success_rate | number \| null | 최근 30일 `overall_success=true` 비율. 분모는 전체 task_feedback 행 |
| task_sessions | number | 최근 30일 task_feedback 행 수 |
| task_completed_rate | number \| null | 최근 30일 `outcome='completed'` 비율. 분모는 outcome을 실제로 보고한 세션만이다(미보고를 실패로 계산하지 않는다) |
| task_outcome_reported | number | outcome을 보고한 세션 수 |
| task_outcome_counts | object \| null | outcome 분포. `completed`·`partial`·`blocked`·`abandoned`·`unknown`·`unreported`(미보고) |
| irrelevance_breakdown | object \| null | `relevant=false` 피드백의 원인 분포. `total_irrelevant`(무관 판정 총건), `reported`(원인이 기록된 건), `counts`(`not_stored`·`search_miss`·`scope_leak`·`topic_mismatch`·`not_needed`·`other`·`unreported`) |

`irrelevance_breakdown.counts`에서 `not_stored` 우세는 저장 습관, `search_miss` 우세는 검색 리콜, `scope_leak` 우세는 스코프 격리 문제를 가리킨다.

### 응답 — `stats.workspaces`

workspace 기입 현황과 세션당 파편 분포를 반환한다.

| 필드 | 타입 | 설명 |
|------|------|------|
| distribution.top | array | 상위 workspace별 파편 수 `{workspace, count}` 목록 (내림차순) |
| distribution.top[].anchors, anchor_tokens | number | 그 workspace의 살아 있는 앵커 수와 앵커 본문 토큰 합 |
| distribution.null_count | number | workspace 미기입(NULL, 전역) 파편 수 |
| distribution.null_anchors, null_anchor_tokens | number | 전역(NULL) 앵커 수와 토큰 합 |
| distribution.distinct_count | number | 값이 있는 workspace의 고유 개수 |
| key_fill_rate | array | API 키별 workspace 기입률 `{key_id, key_name, total, with_workspace, fill_rate}`. `fill_rate`는 `with_workspace / total` |
| session_fragment_distribution | object | 최근 30일 세션당 파편 수 분포 `{p50, p90, max, sample_sessions}`. 표본이 없으면 `p50`·`p90`·`max`는 `null` |

---

## MCP 도구 — memory_consolidate

파편 기억 유지보수 실행. TTL 전환, 중요도 감쇠, 만료 삭제, 중복 병합을 수행한다.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| stream | boolean | - | deprecated. SSE progress 이벤트를 더 이상 보내지 않는다. 하위 호환을 위해 스키마에 남아 있으며 동작에 영향을 주지 않는다. |

### 실행 특성

master key 전용 도구다(`requiresMaster: true`). 일반 API 키 세션의 tools/list에는 나타나지 않으며, 호출하면 `-32001`과 `Permission denied: 'memory_consolidate' requires master authentication`이 반환된다.

전체 사이클은 32개 stage로 구성되며 파편 규모에 비례해 시간이 걸린다. 약 1만 3천 파편 규모에서 전 사이클 소요는 7분 안팎이다. 스케줄러가 기본 8시간 주기로 같은 경로를 실행하므로, 수동 호출은 점검 목적일 때만 쓴다.

시맨틱 중복 제거 단계에는 안전 게이트가 걸려 있다. 제거 대상의 변별 토큰이 승계자에 남지 않으면 해당 병합을 차단한다. 상세는 [configuration](configuration.md#consolidategate-정리-안전-게이트)을 참조한다.

---

## MCP 도구 — session_rotate

현재 세션을 종료하고 새 `sessionId`를 발급한다. 토큰 탈취 의심 시 또는 주기적 로테이션에 사용한다. 회전 시 현재 credential을 다시 검증하여 `bound_key_id` / key group / `permissions`를 최신 값으로 갱신하고, 기존 세션에서 선택된 `defaultWorkspace`와 `mode`는 그대로 유지한다.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| reason | string | - | 회전 사유 (감사 로그 기록, 최대 256자). 예: `scheduled_rotation`, `suspected_leak`, `user_request` |

---

## MCP 도구 — graph_explore

에러 파편 기점으로 인과 관계 체인을 추적한다. RCA(Root Cause Analysis) 전용. caused_by, resolved_by 관계를 1-hop 추적하여 에러 원인과 해결 절차를 연결한다.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| startId | string | O | 시작 파편 ID (error 파편 권장) |
| agentId | string | - | 에이전트 ID |
| includePeerAgents | boolean | - | master 전용. 같은 key/workspace 범위의 다른 agent 노드 포함. 기본 false. |
| workspace | string | - | 시작·이웃 파편의 범위. 생략 시 key 기본 workspace를 사용하며 둘 다 없으면 전역(NULL)만 조회. |
| allWorkspaces | boolean | - | master 전용. true이면 시작·이웃 파편의 workspace 필터를 제거한다. agent/key 경계는 유지. 기본 false. |

---

## MCP 도구 — fragment_history

파편의 전체 변경 이력 조회. amend로 수정된 이전 버전과 superseded_by 체인을 반환한다.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| id | string | O | 조회할 파편 ID |
| agentId | string | - | 에이전트 ID |
| includePeerAgents | boolean | - | master 전용. 같은 key/workspace 범위의 다른 agent 이력 포함. 일반 API 키는 권한 오류. 기본 false. |
| workspace | string | - | 현재 파편·버전·superseded chain의 범위. 생략 시 key 기본 workspace를 사용하며 둘 다 없으면 전역(NULL)만 조회. |
| allWorkspaces | boolean | - | master 전용. true이면 현재 파편·버전·superseded chain의 workspace 필터를 제거한다. agent/key 경계는 유지. 기본 false. |

---

## MCP 도구 — slot_list

호출 범위에 저장된 slot 목록을 돌려준다. remember의 slot(`주체.속성`)은 값이 바뀌는 사실의 자리이고, 이 도구로 어떤 slot이 있는지와 각 slot의 현재 값 파편 id를 확인한다. 현재 값의 내용은 `recall(slot=...)`이나 `fragment_history(id=currentId)`로 읽는다.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| prefix | string | - | 이 문자열로 시작하는 slot만 돌려준다. 대소문자를 가리지 않고, `%`와 `_`는 글자 그대로 비교한다. |
| workspace | string | - | 이 workspace와 전역(NULL) slot을 함께 돌려준다. 생략 시 key 기본 workspace를 사용하며 둘 다 없으면 전역만 조회. |
| agentId | string | - | 에이전트 ID |
| limit | integer | - | 한 번에 돌려줄 항목 수. 기본 100, 최대 500. |
| cursor | string | - | 직전 응답의 `nextCursor`. 생략하면 처음부터 읽는다. |

### 응답

`{ success, slots: [...], nextCursor }`. 항목은 slot 이름과 층(key, workspace, agentId)마다 하나이고, slot 이름과 층 순서로 정렬된다. `nextCursor`가 null이면 마지막 쪽이다.

| 필드 | 설명 |
|------|------|
| slot | slot 이름(`slot:` 접두어를 뗀 값) |
| keyId, workspace, agentId | 값이 저장된 층. 대체 판정도 이 층 안에서만 한다. |
| currentId | 열린 값 가운데 가장 늦게 저장된 파편 id. 열린 값이 없으면 null. |
| currentAt | currentId 파편의 저장 시각 |
| updatedAt | 이 층에서 가장 늦게 저장된 값의 시각 |
| openCount | 열린 값 개수. 보통 1이다. |
| pastCount | 대체되어 닫힌 지난 값 개수 |
| split | 같은 이름의 slot이 호출 범위 안의 여러 층에 따로 열려 있으면 true |

---

## MCP 도구 — get_skill_guide

AnchorMind 최적 활용 가이드를 반환한다. 기억 도구 사용법, 세션 생명주기, 키워드 규칙, 검색 전략, 경험적 기억 활용법 등 포괄적 스킬 레퍼런스.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| section | string | - | 특정 섹션만 조회. 미지정 시 전체 가이드 반환. 가능한 값: release, overview, lifecycle, keywords, search, episode, multiplatform, collaboration, codex, tools, importance, experiential, cbr, triggers, workspace, antipatterns |

---

## MCP 도구 — reconstruct_history

case_id 또는 entity 기반으로 작업 히스토리를 시간순으로 재구성한다. 인과 체인과 미해결 브랜치를 포함하여 서사를 복원한다.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| caseId | string | - | 재구성할 케이스 식별자 |
| entity | string | - | entity_key 필터 (caseId 없을 때 사용) |
| timeRange | object | - | ISO 8601 시간 범위. from(시작 시각), to(종료 시각) 포함. |
| query | string | - | 추가 키워드 필터 |
| limit | number | - | 기본 100, 최대 500 |
| workspace | string | - | 워크스페이스 필터. 지정 시 해당 workspace + 전역(NULL) 파편만 대상. |
| allWorkspaces | boolean | - | master 전용. true이면 timeline·event·evidence·인과 링크의 workspace 필터를 제거한다. |
| agentId | string | - | 생략 시 default 공유 범위. strict 모드에서 특정 agent 지정은 master 전용이며, 전환 릴리즈의 legacy 호환 기본 true는 일반 키의 기존 주장을 임시 허용. |
| includePeerAgents | boolean | - | master 전용. 같은 key/workspace 범위의 모든 agent 포함. 기본 false. |

### 반환값

- `ordered_timeline`: 시간순 파편 배열. 각 항목에 agent_id가 포함되어 멀티에이전트 케이스에서 기여 에이전트를 식별할 수 있다.
- `causal_chains`: 인과 체인 배열. `unresolved_branches`: 미해결 브랜치.

---

## MCP 도구 — search_traces

fragments를 정확 매칭으로 탐색한다 (recall의 시맨틱 검색과 달리 content/type/case_id 텍스트 매칭). event_type, entity, 키워드로 필터링하여 전체 히스토리를 grep하듯 조회.

### 파라미터

| 이름 | 타입 | 필수 | 설명 |
|------|------|------|------|
| event_type | string | - | 필터할 fragment type (fact, error, decision 등) |
| eventType | string | - | event_type의 camelCase alias |
| entity_key | string | - | topic ILIKE 필터 |
| entityKey | string | - | entity_key의 camelCase alias |
| keyword | string | - | content 내 키워드 검색 |
| case_id | string | - | 케이스 ID 필터 |
| caseId | string | - | case_id의 camelCase alias |
| session_id | string | - | 세션 ID 필터 |
| sessionId | string | - | session_id의 camelCase alias |
| time_range | object | - | 시간 범위 필터. from(시작 시각, ISO 8601), to(종료 시각, ISO 8601) 포함. |
| limit | number | - | 기본 20, 최대 100 |
| workspace | string | - | 워크스페이스 필터. 지정 시 해당 workspace + 전역(NULL) 파편만 대상. |
| allWorkspaces | boolean | - | master 전용. true이면 trace의 workspace 필터를 제거한다. |
| agentId | string | - | 생략 시 default 공유 범위. strict 모드에서 특정 agent 지정은 master 전용이며, 전환 릴리즈의 legacy 호환 기본 true는 일반 키의 기존 주장을 임시 허용. |
| includePeerAgents | boolean | - | master 전용. 같은 key/workspace 범위의 모든 agent 포함. 기본 false. |

---

## 사용 예시

### fields 파라미터로 sparse 응답

id, content, importance만 반환받아 토큰 절감:

```bash
curl -X POST https://anchormind.example.com/mcp \
  -H "Authorization: Bearer $MEMENTO_KEY" \
  -H "Mcp-Session-Id: $SESSION" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc":"2.0","id":1,"method":"tools/call",
    "params":{
      "name":"recall",
      "arguments":{
        "keywords":["nginx","502"],
        "fields":["id","content","importance","type"]
      }
    }
  }'
```

MCP JSON-RPC 동등 호출:
```json
{ "method": "tools/call", "params": { "name": "recall", "arguments": { "keywords": ["nginx","502"], "fields": ["id","content","importance","type"] } } }
```

### idempotencyKey로 재시도 안전 저장

네트워크 오류 후 동일 요청 재전송 시 중복 생성 없음:

```bash
curl -X POST https://anchormind.example.com/mcp \
  -H "Authorization: Bearer $MEMENTO_KEY" \
  -H "Mcp-Session-Id: $SESSION" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc":"2.0","id":2,"method":"tools/call",
    "params":{
      "name":"remember",
      "arguments":{
        "content":"nginx upstream 포트를 8080에서 15001로 변경하여 502 해결",
        "topic":"nginx",
        "type":"procedure",
        "importance":0.8,
        "idempotencyKey":"nginx-fix-2026-04-20-001"
      }
    }
  }'
```

동일 `idempotencyKey`로 재호출 시 응답(기존 파편의 `keywords`, `ttl_tier`와 함께 `existing: true`가 실린다):
```json
{ "success": true, "id": "frag-abc123", "idempotent": true, "existing": true }
```

### dryRun으로 저장 전 계획 확인

```bash
curl -X POST https://anchormind.example.com/mcp \
  -H "Authorization: Bearer $MEMENTO_KEY" \
  -H "Mcp-Session-Id: $SESSION" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc":"2.0","id":3,"method":"tools/call",
    "params":{
      "name":"remember",
      "arguments":{
        "content":"Redis Sentinel 연결 실패 — REDIS_SENTINEL_ENABLED 미설정",
        "topic":"redis",
        "type":"error",
        "dryRun":true
      }
    }
  }'
```

응답:
```json
{
  "dryRun": true,
  "simulated": {
    "fragment": { "content": "Redis Sentinel 연결 실패 — REDIS_SENTINEL_ENABLED 미설정", "type": "error", "topic": "redis" },
    "conflicts": [],
    "validation_warnings": [],
    "quota": { "limit": 5000, "current": 120, "remaining": 4880, "resetAt": null }
  }
}
```

### Rate Limit 헤더 소비 예시

```bash
# 응답 헤더 확인
curl -si -X POST https://anchormind.example.com/mcp \
  -H "Authorization: Bearer $API_KEY" \
  ... | grep X-RateLimit
# X-RateLimit-Limit: 5000
# X-RateLimit-Remaining: 4879
# X-RateLimit-Resource: fragments
```

---

## 권장 사용 흐름

1. 세션 시작 — `context()`로 핵심 기억을 로드한다. 선호, 에러 패턴, 절차가 복원된다. 미반영 세션이 있으면 힌트가 표시된다.
2. 작업 중 — 중요한 결정, 에러, 절차 발생 시 `remember()`로 저장한다. 저장 시 유사 파편과 자동으로 링크가 생성된다. 과거 경험이 필요하면 `recall()`로 검색한다. 에러를 해결하면 에러 파편을 `amend(resolutionStatus="resolved", outcome="해결한 방법")`로 닫는다. 다음에도 쓸 절차가 있으면 `remember(type="procedure")`로 따로 저장한다.
3. 세션 종료 — `reflect()`로 세션 내용을 구조화된 파편으로 영속화한다. 수동 호출 없이도 세션 종료/만료 시 AutoReflect가 자동으로 실행된다. 자동 요약은 그 세션의 API 키로 저장되고, 세션 요청이 workspace를 하나만 썼으면 그 workspace에, 아니면 키 기본 workspace에 들어간다. 비활성이거나 쓰기 권한이 없는 키의 세션은 요약하지 않는다.

---

## 주요 환경변수 — 도구 동작 영향

| 변수 | 기본값 | 영향 범위 |
|-|-|-|
| `MEMENTO_REMEMBER_ATOMIC` | `false` | `true` 시 remember 경로가 `_rememberAtomic`으로 전환. `SELECT api_keys FOR UPDATE` + 단일 BEGIN/COMMIT 트랜잭션으로 quota 재검증과 INSERT를 원자적으로 처리. 의미 쓰기 관문은 양 경로 모두 트랜잭션 전에 동일하게 실행되므로 `validation_warnings` 포맷에 차이 없음. |
| `MEMENTO_WRITE_GATE` | `on` | 의미 쓰기 관문 스위치. `on`이면 remember, amend, batch_remember, reflect 파생 쓰기, AutoReflect, 가져오기, CLI remember 로컬 모드가 같은 관문을 거친다. `off`이면 진입점별 기본 단계만 적용한다(remember는 전체, amend는 수신 상한과 키워드 정규화, batch_remember와 reflect와 CLI remember는 정규화, 마스킹, 길이 상한, 가져오기는 없음). |
| `MEMENTO_ANCHOR_PERMISSION` | `warn` | 앵커 지정 권한 집행(`off`, `warn`, `enforce`). remember, batch_remember 항목, amend의 `isAnchor`가 대상이다. master 키와 `anchor`(또는 `admin`) 권한 키만 앵커를 지정하고 키별 살아 있는 앵커 수는 `MEMENTO_ANCHOR_LIMIT_PER_KEY`(기본 1000)까지다. `warn`은 그 밖의 요청을 일반 파편으로 저장하고 `validation_warnings`에 `anchorPermissionRequired` 등을 남기며, `enforce`는 거부한다. context 앵커 줄에 비식별 주체 표지(`[k:xxxx]`, `[master]`)를 붙인다. |
| `MEMENTO_SENSITIVE_SCAN` | `mask` | 쓰기 값의 비밀과 개인정보 탐지 방식(`mask`, `reject`, `off`). `mask`는 일치한 값을 표식으로 바꿔 저장하고, 이메일과 전화번호를 뺀 탐지는 `validation_warnings`에 `sensitive.<규칙>` 이름만 남긴다(알림이며 재시도 불필요). hard gate 키는 고신뢰 규칙(비밀번호 필드, API 키 패턴, 토큰, 개인 키, 주민등록번호, 카드 번호) 탐지에서 저장을 거부하고, `reject`는 모든 키가 거부한다. `off`는 레거시 규칙만 content에 적용한다. |
| `MEMENTO_CASE_BACKPROP_ENABLED` | `false` | `true` 시 caseId가 있는 파편을 `amend(assertionStatus="verified"\|"rejected")`할 때 생기는 검증 이벤트마다, 그 이벤트의 근거 파편 importance를 +0.15 또는 -0.10에 근거 confidence를 곱해 조정한다. 사례의 다른 근거는 건드리지 않는다. `lib/config.js`의 `CASE_BACKPROP_ENABLED` 상수로 export. |
| `MEMENTO_SYMBOLIC_POLICY_RULES` | `false` | `true` 시 의미 쓰기 관문의 policy 단계가 PolicyRules soft gate를 평가하여 위반 rule 이름을 `validation_warnings`에 누적. |
| `MEMENTO_TOOL_ARGS_VALIDATION` | `enforce` | 도구 호출 인자의 `inputSchema` 점검 모드(`off`, `warn`, `enforce`). |
| `MEMENTO_INPUT_ERROR_FORMAT` | `tool` | 거부를 도구 결과(`tool`)로 알릴지 JSON-RPC 오류(`protocol`)로 알릴지 정한다. |
| `MEMENTO_CONTENT_OVERFLOW` | `reject` | 저장 상한을 넘는 본문을 거부(`reject`)하거나 잘라 저장(`truncate`)한다. |
| `MEMENTO_MISSING_WORKSPACE` | `reject` | workspace를 정하지 못한 저장을 거부(`reject`), 경고(`warn`), 허용(`allow`)한다. |
| `MEMENTO_REMEMBER_DUPLICATE_GUARD` | `false` | `true` 시 같은 키 범위의 기존 파편과 같은 본문을 받은 `remember`가 기존 파편에 후처리 없이 `existing`, `duplicate`로 상태만 알린다. |
| `MEMENTO_FEEDBACK_SAMPLING` | `true` | remember·amend·forget 성공 응답에 `feedback_sampled` 힌트를 확률적으로 동봉. `false` 시 힌트를 전혀 붙이지 않으며 응답 형태는 이전과 동일하다. |

---

## 관련 문서

- [로컬 임베딩 설정](embedding-local.md) — `EMBEDDING_PROVIDER=transformers` 전환 절차 상세
- [통합/E2E 테스트](../tests/integration/README.md) — 테스트 환경 구성 및 실행 방법
- [아키텍처](architecture.md) — 컴포넌트 의존성 및 검색 파이프라인
- [설정 레퍼런스](configuration.md) — 전체 환경변수 목록 및 MEMORY_CONFIG

## 프로토콜 버전 협상

서버는 아래 네 버전을 모두 광고하고, 클라이언트는 `initialize`에서 양쪽이 지원하는 가장 높은 버전으로 협상한다.

| 버전 | 주요 추가 사항 |
|---------|------------------|
| `2025-11-25` | Tasks 추상화, 장기 실행 작업 지원 |
| `2025-06-18` | 구조화된 도구 출력, 서버 주도 상호작용 |
| `2025-03-26` | OAuth 2.1, Streamable HTTP 전송 |
| `2024-11-05` | 최초 릴리즈, Legacy SSE 전송 |
