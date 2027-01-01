# 관리 콘솔 사용 안내

관리 콘솔은 저장된 기억, API 키, 세션, 로그, 서버 설정을 브라우저에서 보고 바꾸는 화면이다.

## 접속과 로그인

브라우저에서 아래 주소를 연다.

```
https://{도메인}/v1/internal/model/nothing/
```

로그인 방법은 두 가지다.

| 방법 | 입력하는 것 | 권한 |
|-|-|-|
| 마스터 키 | ACCESS_KEY 칸에 `MEMENTO_ACCESS_KEY` 값을 넣고 AUTHENTICATE | owner와 같다 |
| 관리자 계정 | ADMIN ACCOUNT에 USERNAME, PASSWORD, TOTP OR RECOVERY CODE를 넣고 SIGN IN | 계정의 역할을 따른다 |

마스터 키는 브라우저 메모리에만 있다. 페이지를 새로고침하거나 탭을 닫으면 다시 입력한다. 관리자 계정의 세션은 로그인한 지 12시간이 지나거나 30분 동안 쓰지 않으면 끝난다. 세션이 끝나면 로그인 화면으로 돌아가고, 다시 로그인하면 보던 화면이 열린다.

owner와 admin 역할의 계정은 처음 로그인할 때 TOTP를 등록한다. 화면에 나온 비밀을 인증 앱에 넣고 6자리 코드를 입력한 뒤 CONFIRM을 누른다. 이때 나오는 복구 코드 10개는 다시 볼 수 없으므로 바로 저장해 둔다. 서버에 `MEMENTO_ADMIN_SEAL_KEY`가 없으면 TOTP를 등록할 수 없다. 계정의 비밀번호 규칙과 세션 설정은 [configuration.md](configuration.md)에 있다.

로그인 실패가 연속 5번을 넘으면 다음 시도까지 1초, 2초, 4초로 늘어나 최대 60초를 기다린다. 기다리는 동안에는 올바른 키도 429와 `Retry-After`를 받는다. 마스터 키 로그인의 지연은 `MEMENTO_ADMIN_AUTH_BACKOFF`(기본 `on`)로 끌 수 있고, 관리자 계정 로그인의 지연은 항상 적용된다.

### 역할

로그인한 계정에 없는 능력이 필요한 단추는 나오지 않거나 403으로 거절된다.

| 역할 | 할 수 있는 일 |
|-|-|
| owner | 모든 일. 관리자 계정 관리, 보안에 관한 설정, 서버 재시작은 owner만 한다 |
| admin | owner만 하는 일을 뺀 나머지 |
| reviewer | 맡은 workspace의 기억 열람과 검토 결정 |
| auditor | 감사 기록과 사용량 열람. 기억은 본문 없이 메타데이터만 본다 |
| viewer | 맡은 workspace의 기억, 사용량, 품질 지표 열람 |

능력 이름과 관리 API마다 필요한 능력은 [api-reference.md](api-reference.md)에 있다.

## 화면 공통

| 묶음 | 메뉴 |
|-|-|
| 개요 | 개요, 메트릭 |
| 접근 관리 | API 키, 그룹, 관리자 계정 |
| 메모리 운영 | 메모리 운영, Workspace 정리, 작업과 휴지통, 검토 대기, 모순 처리, 검색 진단, 지식 그래프 |
| 세션과 로그 | 세션, 로그, 감사 로그 |
| 시스템 | 설정 |

상단 바에는 로그인한 주체(`MASTER KEY` 또는 `ADMIN · 계정 이름`), HEALTH, SYNCED(마지막으로 값을 받은 시각), 새로고침 단추가 있다. HEALTH는 문제가 없으면 OK이고, 있으면 `N FLAGS`로 나온다. 마우스를 올리면 이름이 보인다.

| HEALTH 표시 | 뜻 |
|-|-|
| `redis_disconnected` | Redis를 쓰도록 설정했는데 연결이 끊겼다 |
| `high_l1_miss_rate` | Redis 색인에서 찾지 못한 검색이 절반을 넘는다 |
| `db_pool_pressure` | DB 연결을 기다리는 요청이 있다 |
| `trust_proxy_hops_unset` | 프록시 설정 없이 `X-Forwarded-For`를 받았다 |
| `trust_proxy_hops_only` | 프록시 주소를 확인하지 않고 단계 수만으로 전달 헤더를 믿는다 |

- 메뉴와 조회 조건은 주소의 `#/` 뒤에 남는다. 주소를 복사하면 같은 화면을 다른 관리자에게 보여 줄 수 있다.
- 개요와 메트릭은 30초마다 갱신된다. 오른쪽 위에서 일시정지할 수 있고, 브라우저 탭이 가려져 있는 동안에는 갱신하지 않는다.
- 삭제와 비활성화는 확인 창을 거친다. 결과는 오른쪽 위 알림으로 나온다.
- 768px 이하 화면에서는 메뉴 단추로 사이드바를 연다.
- 사이드바 아래의 LOGOUT을 누르면 관리자 계정 세션이 서버에서도 폐기된다.

## 개요

위쪽 카드 7장에 총 파편 수, 활성 세션, 오늘 요청 수, 오늘 도구 호출, 활성 키, 저장 용량, Redis 상태가 나온다. 저장 용량은 AnchorMind 스키마의 크기이고, 아래 줄의 `DB 전체`는 같은 데이터베이스를 쓰는 다른 자료까지 더한 크기다.

| 영역 | 보이는 것 |
|-|-|
| SYSTEM_HEALTH_MONITOR | CPU, 메모리, 디스크 사용률과 가동 시간. 85%를 넘으면 빨간색이다 |
| 운영 상태 | 정기 작업마다 마지막 성공 시각, 실행 수, 실패 수. 마지막 통합 실행 결과와 기본값과 다른 스위치, 잘못된 설정값도 나온다 |
| Memory Activity Timeline | 최근에 저장한 파편 10건과 유형 |
| 리스크 및 이상 징후 | 임베딩을 기다리는 파편 수(Embedding Backlog)와 품질 판정을 기다리는 파편 수(Quality Pending) |
| 빠른 작업 | Create Key, Create Group, Review Queue, Open Logs |
| Search Latency p50 (ms) | 검색 단계별 응답 시간의 중앙값. L1은 Redis 색인, L2는 PostgreSQL 키워드 검색, L3은 벡터 검색이다 |
| Quality Verified | 품질 판정을 통과한 파편의 비율과 수 |
| TOP TOPICS | 파편이 많은 주제 5개 |

운영 상태에서 마지막 실패가 마지막 성공보다 늦은 작업은 빨간색이고, 마우스를 올리면 오류 문구가 보인다. 통합 실행 줄에 `자동 정리 꺼짐(전역)`, `자동 정리 YYYY-MM-DD까지 대기(전역)`, `자동 정리 꺼진 범위 N곳`이 붙어 있으면 만료 삭제가 0건이어도 정상이다.

## 메트릭

서버가 시작된 뒤 쌓인 지표를 외부 도구 없이 바로 보는 화면이다. 기간을 정해 추세를 보거나 경보를 받으려면 Prometheus로 수집한다([monitoring.md](operations/monitoring.md)). `usage.read` 능력이 필요하다.

| 카드 | 값 | 주의 / 위험 | 지표 |
|-|-|-|-|
| ACTIVE SESSIONS | 지금 열린 세션 수 | | 서버에 열린 세션(`/metrics`에는 1분마다 `mcp_active_sessions_streamable`, `mcp_active_sessions_legacy`로 나온다) |
| RPC LATENCY P50 | RPC 응답 시간의 중앙값(ms) | 200 / 500 | `mcp_rpc_method_duration_seconds` |
| RPC LATENCY P99 | RPC 응답 시간의 99번째 백분위(ms) | 500 / 1000 | `mcp_rpc_method_duration_seconds` |
| TOOL ERRORS 5m | 최근 5분 동안 실패한 도구 호출 수 | 5 / 20 | `mcp_tool_executions_total{success="false"}` |
| AUTH DENIED 5m | 최근 5분 동안 인증을 거부한 수 | 10 / 50 | `memento_auth_denied_total` |
| RBAC DENIED 5m | 최근 5분 동안 권한이 없어 거부한 수 | 5 / 20 | `memento_rbac_denied_total` |
| TENANT BLOCKED | 다른 키의 자료 접근을 막은 누적 수 | 1 / 11 | `memento_tenant_isolation_blocked_total` |
| OAUTH TOKENS 1h | 최근 1시간 동안 발급한 OAuth 토큰 수 | | `mcp_oauth_tokens_issued_total` |
| SYMBOLIC BLOCKED | 정책 위반으로 저장을 거부한 누적 수 | 1 / 6 | `memento_symbolic_gate_blocked_total` |

앞의 카드 세 개에는 세션 수, 초당 HTTP 요청 수, 도구 응답 시간(95번째 백분위)의 추세 그래프가 붙는다. 5m과 30m 단추로 그래프의 기간을 바꾼다.

- TOOL STATISTICS는 도구마다 전체 호출 수, 성공 비율, 95번째 백분위 응답 시간을 보여 준다. 열 제목을 누르면 정렬된다.
- ERROR DISTRIBUTION은 오류 종류마다 누적 발생 수와 마지막으로 난 시각을 보여 준다.
- 서버가 응답을 10초 동안 재사용하므로 REFRESH를 눌러도 최대 10초 전 값이 나올 수 있다.

같은 값은 `GET /v1/internal/model/nothing/metrics-summary`로 받는다. `windowSec`은 오류와 거부를 셀 기간(초, 1~3600, 기본 300)이고 `include`는 받을 항목(`cards`, `tools`, `errors`, `timeseries`)이다.

## API 키

클라이언트가 서버에 접속할 때 쓰는 키를 만들고 권한과 한도를 정한다. 위쪽 카드에는 활성 키, 비활성 키, 그룹, 그룹에 속하지 않은 키의 수가 나온다.

목록은 GROUP과 STATUS로 좁힌다. 세 번째 필터로 `만료일도 허용 주소도 없는 키`나 `90일 넘게 쓰지 않은 키`만 볼 수 있다. 표에는 이름, 키의 앞 14자, 상태, 그룹, 만든 날, 오늘 사용량, 파편 수와 상한이 나온다. 파편 수는 상한의 80%부터 주황색이고 상한에 이르면 빨간색이다. 행은 클릭하거나 방향키와 Enter로 고른다.

### 키 만들기

1. CREATE API KEY를 누른다.
2. 이름, 하루 호출 한도(기본 10000), 파편 상한(비우면 무제한), 권한(Read, Write)을 정한다.
3. GENERATE AND VIEW SECRET을 누르고 나온 키를 복사한다. 키는 다시 볼 수 없다.

관리 API `POST /v1/internal/model/nothing/keys`로 만들 때 `permissions`에는 `read`와 `write` 중 하나 이상이 있어야 한다. 생략하면 기본 권한이 적용되고, 빈 배열이나 `null`은 400이다.

### 권한과 한도

키를 고르면 오른쪽에 KEY INSPECTOR가 열리고 오늘 사용량, 마지막으로 쓴 시각, 파편 수가 나온다. DAILY RATE LIMIT과 FRAGMENT LIMIT은 값을 바꾸는 즉시 저장된다. PERMISSIONS는 누를 때마다 켜지거나 꺼진다.

| 권한 | 켜면 |
|-|-|
| READ | 기억을 조회하는 도구를 쓴다 |
| WRITE | 기억을 저장하고 고치고 지우는 도구를 쓴다 |
| TRUSTED_ORIGIN | `remember`의 `origin`을 `user_stated`로 보내면 신뢰 등급 3까지 기록한다. 끄면 2가 상한이다(`MEMENTO_PROVENANCE`) |
| ANCHOR | 앵커 파편을 지정한다. 권한이 없는 키의 앵커 요청은 `MEMENTO_ANCHOR_PERMISSION`에 따라 일반 파편으로 저장되거나 거부된다 |
| REVIEW_OFF | 이 키의 쓰기를 검토 대기로 보내지 않는다 |
| REVIEW_ALL | 이 키의 모든 쓰기를 검토 대기로 저장한다 |

REVIEW_OFF와 REVIEW_ALL은 하나만 켤 수 있다. 둘 다 끄면 검토 규칙에 걸린 쓰기만 검토 대기가 된다(`MEMENTO_REVIEW_QUEUE`).

### 접근 정책

[정책 저장]을 누르면 바뀐 항목만 `PATCH /v1/internal/model/nothing/keys/:id/policy`로 저장된다. 따로 정하지 않은 항목은 서버 설정을 따른다.

- 기본 모드 -- 이 키로 여는 세션에 노출할 도구 묶음이다. `recall-only`, `write-only`, `onboarding` 중에서 고르고, 정하지 않으면 모든 도구가 나온다. 바꾼 뒤에 여는 세션부터 적용된다. 클라이언트가 `X-Memento-Mode` 헤더나 `initialize`의 `params.mode`를 보내면 그 값이 우선한다. 마스터 전용 preset(`audit`)은 API 키에 지정할 수 없다.
- 허용 workspace -- 이 키가 읽을 수 있는 workspace를 한 줄에 하나씩 적는다. 최대 64개, 항목마다 128자까지다. 체크를 끄면 제한이 없고, 체크한 채 목록을 비우면 모든 workspace가 제한 밖이 되므로 한 번 더 눌러야 저장된다. 목록 밖 읽기는 거부된다(`MEMENTO_WORKSPACE_READ_AUTHZ=warn`이면 기록만 한다). 목록 밖 저장은 `workspaceNotAllowed` 경고만 남고, 서버가 `MEMENTO_WORKSPACE_GATE=true`이면서 이 키의 정책 위반 거부가 켜져 있을 때만 거부된다.
- 기본 workspace -- 요청과 세션에 workspace가 없을 때 쓸 이름이다. 옆의 SAVE로 따로 저장한다. 비우고 저장하면 해제된다.
- 정책 위반 거부 -- 켜면 정책 규칙에 어긋나는 저장을 거부한다. 꺼 두면 저장하고 경고만 남긴다.

접근 정책과 허용 workspace를 바꾸면 이 서버에는 바로 적용되고 Redis가 켜져 있으면 다른 서버에도 알려진다. 처리 중이던 요청이 이전 값을 다시 캐시에 넣을 수 있어 늦으면 약 30초가 걸린다.

#### 정책 위반 거부

기본은 꺼짐이고 키마다 켠다. 마스터 키로 보낸 저장은 대상이 아니다. 켜 두면 정책 규칙에 어긋나거나 비밀번호 같은 민감 정보가 확실하게 탐지된 `remember`가 저장되지 않는다. 예를 들어 `caseId`를 넣고 `resolutionStatus`를 빠뜨리면 `isError: true`인 도구 결과가 온다.

```json
{
  "success": false,
  "code": "SYMBOLIC_POLICY_VIOLATION",
  "error": "policy_violation: caseIdHasResolutionStatus",
  "problems": [{ "param": "resolutionStatus", "rule": "policy", "policy": "caseIdHasResolutionStatus" }],
  "fix": "caseId와 함께 resolutionStatus를 넣으세요. 진행 중이면 \"open\", 끝났으면 \"resolved\", 그만뒀으면 \"abandoned\"입니다.",
  "example": { "tool": "remember", "arguments": { "resolutionStatus": "<<open, resolved, abandoned 가운데 맞는 하나>>" } },
  "retryable": true,
  "violations": ["caseIdHasResolutionStatus"]
}
```

`violations`는 어긋난 규칙이고 `fix`는 고치는 방법이다. `example.arguments`에는 보낸 인자도 함께 들어 있다. `MEMENTO_INPUT_ERROR_FORMAT=protocol`이면 JSON-RPC 오류 `-32003`과 `error.data.violations`로 온다.

`hardGateLookupFailed`가 나오면 서버가 이 키의 설정을 DB에서 읽지 못한 것이다. 설정을 모르는 채 저장하지 않도록 위반이 있는 저장만 거부한다. 거부된 수는 `memento_symbolic_gate_blocked_total{phase="policy"}`로 센다.

### 외부 전송

이 키의 기억을 외부 AI 서비스로 보낼지 정한다. 서버 설정을 따르거나, 외부 모델로 보내지 않거나, 고른 모델로만 보내게 할 수 있다. `workspace마다 다르게 정하기`를 켜면 workspace별로 나눈다. `egress.policy` 능력이 필요하다. 서버가 `MEMENTO_EGRESS_POLICY=off`이면 여기서 정한 값이 적용되지 않는다.

### LIFECYCLE

EXPIRES AT, OWNER, KIND, DESCRIPTION, RESTRICT ADDRESSES는 SAVE LIFECYCLE로 저장한다.

- EXPIRES AT은 `2027-01-01T00:00:00Z`처럼 `Z`나 오프셋이 있는 ISO 8601로 적는다. 비우면 만료되지 않는다.
- RESTRICT ADDRESSES를 켜면 적은 IPv4, IPv6 대역에서 온 요청만 받는다. 켠 채 비워 두면 모든 주소를 거부한다. `TRUST_PROXY_HOPS`가 없는 서버에서는 저장되지 않는다.
- ROTATE KEY는 두 번 눌러 새 키를 만든다. 새 키는 한 번만 보인다. ROTATION OVERLAP에 적은 시간(비우면 `MEMENTO_KEY_ROTATION_GRACE_HOURS`, 기본 24시간) 동안 이전 키도 쓸 수 있다. 0을 넣으면 이전 키와 열린 세션이 바로 끝난다.
- REVOKE PERMANENTLY는 사유를 적고 두 번 눌러 키를 폐기한다. 폐기한 키는 다시 활성화할 수 없다.
- SIGN ACCESS REVIEW는 접근 권한을 검토한 시각과 사람을 남긴다.

### GROUP ACCESS

이 키가 그룹을 거쳐 읽을 수 있는 다른 키와 받은 권한이 나온다. 아래에는 최근 7일 동안 이 키의 파편을 조회한 다른 키가 나온다.

### 저장된 기억

유효 파편, 앵커, 검토 대기, 닫힌 파편, 휴지통, 보류함의 수를 보여 준다.

- 파편 보기, Workspace 정리 -- 이 키로 좁힌 화면을 연다.
- 기억 옮기기 -- 키 전체, 전역 파편, workspace 하나 중에 골라 다른 키로 옮기거나 복사한다. 검색 기록, 피드백, 검토 결정은 원래 키에 남는다.
- 기억 비우기 -- 고른 범위를 휴지통으로 보내거나 바로 영구 삭제한다. 최근 7일 동안 이 기억을 읽은 다른 키가 있으면 이름이 나온다. 기본으로 키를 먼저 비활성화하며, 키 이름을 적어야 실행된다.

### RETENTION

[Set Policy]로 보존 기간을 정한다. 기간이 지난 파편은 정리 주기에 지워지고 앵커는 남는다.

| 입력 | 결과 |
|-|-|
| `90` | 키 전체를 90일 뒤에 지운다(1~36500) |
| `team-a=90` | workspace `team-a`만 90일 뒤에 지운다 |
| `team-a=`, `*=` | 그 정책을 없앤다. `*`는 키 전체다 |

[Cleanup Settings]에서는 키 전체나 workspace 하나를 골라 두 가지를 정한다. AUTOMATIC CLEANUP은 `retention.manage` 능력이 있어야 바꾼다.

- AUTOMATIC CLEANUP을 Off로 두면 자동 삭제, 병합, 대체, 등급 내리기를 하지 않는다. 파편이 계속 쌓여 상한에 더 빨리 닿는다. 보존 기간으로 지우는 것은 Off에서도 계속된다.
- No expiry를 켜면 그 범위에는 보존 기간을 적용하지 않는다.

자동 정리를 다시 켜거나 No expiry를 풀면 다음 주기에 지워지거나 닫힐 수가 먼저 나온다. 재개까지 기다릴 날(0~90일, 기본 7일)도 정한다. 그 사이에는 다시 Off로 돌릴 수 있다. `MEMENTO_RETENTION_MODE`가 `manual`이거나 `MEMENTO_RETENTION_AUTO_AFTER`가 아직 오지 않은 시각이면 모든 키의 자동 정리가 꺼진 상태라 이 항목이 잠긴다. Redis가 없으면 다른 서버에는 최대 1분 뒤에 반영된다.

### 그룹 지정과 삭제

ASSIGNED GROUPS의 ADD GROUP이나 GROUPS DIRECTORY의 ASSIGN으로 그룹에 넣고, 그룹 옆 X로 뺀다.

DANGER ZONE의 REVOKE KEY는 키를 비활성화하며 ACTIVATE KEY로 다시 켤 수 있다. DELETE PERMANENTLY는 키를 지운다. 파편(휴지통 포함), 링크 변경 이력, 끝나지 않은 작업이 남아 있으면 지워지지 않고, 남은 기억을 옮기거나 비우는 창이 열린다.

키를 비활성화하거나 지우면 이 서버에 열린 세션은 바로 닫힌다. 다른 서버의 세션은 `MEMENTO_SESSION_KEY_RECHECK_MS`(기본 30초) 안에 닫힌다.

## 그룹

여러 키가 서로의 기억을 함께 쓰도록 묶는다. 위쪽 카드에는 그룹, 전체 멤버, 빈 그룹, 그룹에 속하지 않은 키의 수가 나온다. CREATE GROUP으로 만들고, 그룹을 고른 뒤 ADD MEMBER로 키를 넣는다. 처음 권한은 READ, SHARE, LINK다.

| 권한 | 뜻 |
|-|-|
| READ | SHARE가 켜진 다른 멤버의 파편을 읽는다 |
| SHARE | 이 키의 파편을 READ가 켜진 멤버가 읽게 한다 |
| LINK | 읽을 수 있는 다른 멤버의 파편에 링크를 건다 |
| AMEND | 읽을 수 있는 다른 멤버의 파편을 고친다. 이력의 `amended_by`에 `<agentId>@key:<수정한 키 id>`가 남는다 |
| FORGET | 읽을 수 있는 다른 멤버의 파편을 id로 지운다. topic 일괄 삭제는 자기 파편만 지운다 |

- SHARES에는 이 멤버가 공유할 workspace를 쉼표로 적는다. `all`은 전체이고, 비우면 어떤 workspace도 공유하지 않는다. 목록을 정하면 다른 멤버는 그 workspace로 요청할 때만 그 workspace의 파편과 전역 파편을 읽는다.
- EFFECTIVE ACCESS는 어느 키가 어느 키의 파편을 읽고 고치고 지울 수 있는지 표로 보여 준다. 두 키가 여러 그룹에 함께 있으면 권한을 합친다.
- Change Limit은 그룹의 파편 상한이다. 멤버 키의 파편 합계가 상한에 이르면 저장이 거부된다. 지금 파편 수보다 낮게 정할 수 없고, 비우면 상한이 없어진다.
- 자동 정리를 끈 키가 있으면 그룹 카드에 `N member keys with auto cleanup off`가 나온다. 공유한 파편에는 그 파편을 쓴 키의 보존 정책이 적용된다.

바꾼 권한은 같은 서버에서 다음 요청부터 적용된다. 다른 서버에는 Redis가 있으면 바로, 없으면 `MEMENTO_SESSION_KEY_RECHECK_MS` 안에 적용된다.

## 관리자 계정

owner만 계정을 관리한다. 표에는 USERNAME, ROLES, STATUS, TOTP, LAST LOGIN이 나온다.

첫 계정은 마스터 키로 로그인해 BOOTSTRAP OWNER로 만든다. 그 뒤에는 USERNAME, PASSWORD(12자 이상), ROLES(쉼표로 구분)를 넣고 CREATE를 누른다. 역할은 아래처럼 범위를 붙일 수 있다. owner는 범위 없이만 쓴다.

| 표기 | 범위 |
|-|-|
| `auditor` | 전체 |
| `viewer@g:<그룹 id>` | 그 그룹 멤버 키의 자료 |
| `reviewer@g:<그룹 id>/team-a` | 그 그룹 멤버 키의 workspace `team-a` |

| 단추 | 결과 |
|-|-|
| ROLES | 역할을 바꾼다 |
| DISABLE, ENABLE | 계정을 막거나 다시 연다 |
| RESET TOTP | TOTP와 복구 코드를 지우고 그 계정의 세션을 폐기한다 |
| REVOKE SESSIONS | 그 계정의 모든 세션을 폐기한다 |
| DELETE | 계정을 지운다 |

활성 owner가 한 명뿐이면 그 계정을 지우거나 막거나 owner에서 뺄 수 없다(409 `last_owner`). 모든 관리자가 TOTP를 쓸 수 없게 됐으면 서버에서 `anchormind admin recover --confirm`으로 복구한다([cli.md](cli.md)).

권한 확인에 능력 이름과 workspace를 넣으면 지금 로그인한 계정이 그 일을 할 수 있는지와 이유가 나온다.

## 메모리 운영

저장된 파편을 찾아 읽고 고친다.

### 찾기

CONTENT SEARCH(본문), TOPIC, TYPE, KEY, GROUP, workspace, 상태, 세션, 클라이언트, 만든 날로 좁히고 SEARCH를 누른다. 상태에서는 유효, 닫힘, 검토 대기, 앵커, 휴지통, 보류함, 주인 없는 기억을 고를 수 있다. 목록은 빨리 열리도록 총계 없이 나온다. "정확한 총계 및 페이지"를 누르면 전체 건수와 쪽 번호가 나온다.

EXPORT JSONL은 지금 조건에 맞는 파편을 파일로 내려받는다. KEY나 GROUP을 먼저 골라야 한다. 닫힌 파편과 휴지통의 파편은 체크해야 포함된다. IMPORT는 내보낸 파일(`.jsonl`, `.ndjson`)이나 `.json`을 읽어 들인다. 처음에는 시험 실행으로 새로 기록할 수, 중복, 거부 사유를 확인하고, 시험 실행을 끈 뒤 다시 RUN을 눌러 기록한다. 키 id를 비우면 마스터 키 소유로 기록된다.

### 파편 하나 보기와 고치기

행을 누르면 오른쪽에 전문, 메타데이터, 연결된 파편이 나온다.

- VIEW IN GRAPH -- 그 파편의 topic으로 지식 그래프를 연다.
- 편집 -- 본문, topic, 유형, 키워드, 중요도, 검증 상태, 앵커를 고친다. 저장하기 전에 바뀌는 값을 보여 주고, 그 사이 다른 곳에서 고쳤으면 저장하지 않는다.
- 변경 이력 -- "지금과 비교"로 이전 판을 나란히 보고 "이 판으로 되돌리기"로 되돌린다. 앵커와 검증 상태는 지금 값을 유지한다.
- Workspace 옮기기, 휴지통으로 -- 휴지통에 있는 파편에는 복원과 영구 삭제가 나온다.

### 여러 파편 한꺼번에 바꾸기

1. 체크 상자, "이 쪽 선택", "검색 결과 전체 선택"으로 고른다.
2. Workspace 옮기기, 다른 키로, 보류함으로, 휴지통으로, 영구 삭제 중 하나를 누른다.
3. 미리보기에서 처리할 수, 빠지는 파편과 이유, 끊기는 링크를 확인하고 실행한다.

앵커, 검토 대기, 자동 정리를 끈 범위의 파편은 체크해야 포함된다. 100개를 넘거나 영구 삭제이면 건수를 적고, 다른 키로 옮길 때는 대상 키의 이름을 적는다. 실수로 큰 범위를 바꾸지 않게 하기 위해서다. 영구 삭제가 아니면 [작업과 휴지통](#작업과-휴지통)에서 되돌릴 수 있다.

### 지표

- Retrieval Analytics (7d) -- 최근 7일의 검색 수, 결과 0건 비율, 응답 시간, 피드백 품질
- Anomaly Insights -- 결과 0건 검색, 미해결 모순, 품질 판정 전, 30일 넘게 접근 없음. 앞의 둘은 누르면 검색 진단과 모순 처리로 간다.
- Search Activity (7d) -- 검색 경로별 건수와 많이 찾은 키워드

## Workspace 정리

키 하나를 골라 workspace마다 파편 수, 마지막 저장 시각, 상태를 보고 섞이거나 갈라진 기억을 옮긴다.

| 상태 | 뜻 |
|-|-|
| 전역 | workspace 없이 저장되어 모든 프로젝트의 조회에 나온다 |
| 프로젝트가 아닌 경로 | 홈이나 임시 폴더 이름으로 저장됐다 |
| 키 기본값 | 키의 기본 workspace다. workspace를 보내지 않은 저장이 모인다 |
| 다른 표기 | 대소문자, 구분자, 끝의 `/`만 다른 workspace가 함께 있다 |
| 같은 이름 | 경로의 마지막 폴더 이름과 같은 workspace가 함께 있다 |
| 별칭 | 다른 workspace로 바꿔 처리하는 이름이다 |

- 합치기 -- 두 개를 체크하면 단추가 나온다. 닫힌 파편과 보존 정책까지 옮기고, 원하면 옛 이름을 별칭으로 남긴다.
- 파편 옮기기 -- 같은 세션의 다른 파편이 한 workspace만 썼으면 그 workspace를 추천한다. topic, 세션, 유형, 날짜로 직접 고를 수도 있다.
- 정리 도우미 -- 진단, 이름 맞추기, 추천대로 옮기기, 남은 파편 순서로 안내한다. 어느 프로젝트의 것인지 모르는 파편은 보류함에 두었다가 나중에 꺼낸다.
- 주인 없는 기억 -- 지워진 키가 남긴 파편을 보여 준다. 다른 키로 옮기거나 지운다.

## 작업과 휴지통

- 작업 -- 여러 파편을 한꺼번에 바꾼 기록이다. 행을 누르면 처리한 파편, 충돌한 이유, 함께 바뀐 링크가 나온다. 실행 중이면 멈추기와 이어서 실행을 쓸 수 있고, 서버 재시작으로 끊긴 작업은 서버가 이어서 처리한다.
- 이 작업 되돌리기 -- 파편을 작업 전 값으로 돌린다. 작업 뒤에 다시 바뀐 파편은 그대로 두고 그 수를 알려 준다. 영구 삭제는 되돌릴 수 없다.
- 휴지통 -- 휴지통과 보류함의 파편은 조회에 나오지 않는다. 휴지통의 파편은 `MEMENTO_TRASH_RETENTION_DAYS`(기본 30일)가 지나면 지워지고, 보류함의 파편은 자동으로 지워지지 않는다. 복원할 때 workspace를 바꿀 수 있다.
- 자동 정리 -- 정리 주기마다 병합하거나 닫은 수를 보고 주기 하나를 통째로 되돌린다. 병합하면서 옮긴 링크와 접근 횟수는 돌아오지 않는다.

## 검토 대기

검토 규칙에 걸린 쓰기를 오래된 순으로 보여 준다. 승인하기 전에는 그 파편을 쓴 키에만 보이고, 세션을 시작할 때 자동으로 주입되지도 않는다. 지시를 덮어쓰려는 문구, 믿을 수 없는 출처의 지시문, 권한 없는 앵커 요청이 여기에 걸린다. `review.decide` 능력이 필요하다.

- 결정하지 않은 파편은 30일이 지나면 자동으로 거절된다. 자동 정리가 꺼진 범위의 파편은 `자동 만료 꺼짐`으로 나오고 결정할 때까지 남는다.
- 체크한 파편은 한 번에 100건까지 승인하거나 거절한다. 결정마다 메모를 500자까지 남길 수 있다.
- 권한 없는 앵커 요청은 하나씩 결정한다. "승인하면서 앵커 적용"을 고르면 앵커로 저장된다.

## 모순 처리

같은 키의 두 파편이 서로 어긋난다고 판정된 쌍을 보여 준다. 미해결은 두 파편이 모두 유효하고 아직 결정하지 않은 쌍이고, 전체는 해소한 것까지 최근 100건이다.

| 결정 | 결과 |
|-|-|
| 왼쪽 유지, 오른쪽 유지 | 다른 쪽은 만료되고 `superseded_by` 링크가 생긴다. 만료될 쪽이 앵커이면 고를 수 없다 |
| 둘 다 유지, 보류 | 파편은 그대로 두고 결정만 기록한다 |

## 검색 진단

기억이 왜 나오거나 나오지 않는지 확인한다.

- 키 범위 검색 -- 특정 키와 workspace로 일하는 에이전트가 받을 결과를 본다. 키를 비우면 전체에서 찾고, 결과는 최대 50개다. 검색 기록과 접근 횟수는 "검색 이벤트와 접근 기록 남기기"를 체크했을 때만 남는다.
- 검색 이벤트 -- 이벤트 id(`recall` 응답의 `_meta.searchEventId`)나 "최근 결과 0건 검색" 목록으로 기록을 연다. 검색 경로, 후보 수, 선택된 파편과 근거가 나온다. "지금 상태로 확인"은 그때 선택된 파편이 지금도 유효한지 비교한다. 관련 있음과 관련 없음으로 피드백을 남길 수 있다.
- 시점 조회 -- 지정한 시각에 유효했던 파편을 중요도 순으로 최대 200개 보여 준다.

## 지식 그래프

파편 사이의 관계를 그림으로 본다. topic, 그룹, 키, workspace로 좁히고 Limit(10~1000, 기본 200)으로 파편 수를 정한 뒤 LOAD를 누른다. 관리 API `GET /memory/graph`의 `limit`도 같은 수를 정한다.

- 같은 topic의 파편은 태양계 하나로 모이고, 앵커나 가장 중요한 파편이 가운데 항성이 된다. 크기는 중요도, 선의 두께는 연결 강도다.
- COLOR로 색의 기준을 파편 유형(TYPE)과 저장한 에이전트(AGENT) 사이에서 바꾼다.
- 휠로 확대하고 빈 곳을 끌어 이동한다. 마우스를 올리면 내용이 나오고, 파편을 끌면 그 자리에 고정된다.
- 파편이 700개 이상이거나 링크가 5,000개 이상이면 Canvas로 그리고 멀리서는 세부를 줄인다. 링크는 중요한 순서로 최대 60,000개까지 받으며, 잘렸으면 통계의 링크 수에 `+`가 붙는다.

"Workspace가 다른 링크"를 누르면 서로 다른 workspace나 소유자의 파편을 잇는 링크가 표로 나온다. 고른 링크나 자동으로 만들어진 링크 전체를 끊을 수 있다. 끊은 링크는 자동으로 다시 생기지 않고, [작업과 휴지통](#작업과-휴지통)에서 되돌릴 수 있다.

## 세션

지금 연결된 클라이언트를 본다. UNREFLECTED는 요약(`reflect`)을 남기지 않고 끝난 세션 수다. Redis의 세션 기록을 최대 1,000개가량만 훑어 세므로 세션이 많으면 실제보다 적게 나온다. 표에는 세션 참조값, 연결 방식, 키, 만든 시각, 마지막 활동, 도구 호출 수, 요약 여부가 나온다. 세션 id는 접속 권한으로 쓰이므로 화면과 관리 API에 나오지 않고, 대신 되돌릴 수 없는 참조값을 쓴다.

| 단추 | 결과 |
|-|-|
| REFLECT ALL | 요약 없이 끝난 세션을 한 번에 100개까지 요약한다 |
| CLEANUP | 만료된 세션을 정리한다 |
| FORCE REFLECT | 고른 세션을 지금 요약한다 |
| TERMINATE SESSION | 고른 세션을 끊는다 |

세션을 고르면 도구별 호출 수, 키워드, 파편 수, 최근 검색과 도구 피드백이 나온다.

## 로그

서버 로그 파일을 읽는다. 위쪽 카드에는 오늘의 INFO, WARN, ERROR 건수와 파일 수가 나온다. 파일, 레벨, 검색어, 파일 끝에서 읽을 줄 수(100, 200, 500, 1000)를 고르고 돋보기 단추를 누른다. 오른쪽에는 날짜별 파일 목록, 오늘의 최근 오류 5건, 로그 전체 용량과 보관 기간이 나온다.

## 감사 로그

관리 작업과 인증 기록을 최근 순으로 본다. 어떤 일을 기록하는지는 [configuration.md](configuration.md)에 있다.

- ACTION, ACTOR, TARGET TYPE, TARGET ID, WORKSPACE, OUTCOME, FROM, TO로 좁히고 APPLY를 누른다. ACTION은 `admin.*`처럼 끝에 `.*`를 붙이면 앞부분이 같은 것을 모두 찾는다. ACTOR는 `master`, `anonymous`, `system` 또는 키 id이고, OUTCOME은 `success`, `failure`, `denied`다.
- 행을 누르면 전체 내용이 나온다. 파편 본문 대신 `contentSha256`과 `contentLength`만 기록되어 있다.
- EXPORT JSONL은 지금 조건에 맞는 기록을 `audit-events.jsonl`로 내려받는다.
- VERIFY는 기록이 중간에 바뀌거나 빠지지 않았는지 전체를 다시 계산해 확인한다. 끊긴 곳이 있으면 번호와 이유가 나온다. 서버에서는 `anchormind audit verify`로 같은 검사를 한다.

## 설정

서버 설정을 보고 바꾼다. 읽기는 `settings.read`, 바꾸기는 `settings.write`, 보안에 관한 값과 비밀값과 재시작은 `settings.security` 능력이 필요하다.

첫 화면은 서버가 지금 어떻게 동작하는지를 문장으로 보여 준다. 문장 속 값을 누르면 바꾸는 자리로 간다. 설정 찾기에는 변수 이름뿐 아니라 하려는 일이나 겪은 증상을 넣어도 된다.

"확인이 필요한 것"에는 만료일도 허용 주소도 없는 키, 90일 넘게 쓰지 않은 키, 소유자가 다른 링크, TOTP를 등록하지 않은 관리자, 권장보다 느슨한 접속 설정처럼 살펴볼 일이 나온다. 해당 화면으로 가서 고치거나, 이유를 적고 "이대로 둔다"를 누른다. 그대로 둔 항목은 90일이 지나거나 건수가 늘면 다시 나온다.

바꾸는 순서는 다음과 같다.

1. 고른 값은 아래쪽 띠에 모인다. 저장을 누르면 이전 값과 새 값이 나란히 나온다. 바꾼 이유를 함께 적을 수 있다.
2. 보안에 관한 값은 TOTP 코드, 비밀번호, 마스터 키 중 로그인 방법에 맞는 것을 다시 묻는다. 한 번 확인하면 5분 동안 묻지 않는다.
3. 재시작해야 적용되는 값이 있으면 지금 재시작할지 고른다. Redis가 있으면 재시작해도 세션이 이어진다.
4. 접속 주소처럼 잘못 바꾸면 화면에 들어올 수 없는 값은 적용한 뒤 2분 안에 [유지]를 눌러야 남는다.

새 설정으로 서버가 뜨지 않으면 이전 값으로 돌아가고 첫 화면에 이유가 나온다.

- AI 모델 -- 예비 모델을 순서대로 넣고 저장하기 전에 연결을 시험한다. 임베딩 모델을 바꾸면 벡터를 다시 만드는 동안 지금 모델로 검색하고, 다 만든 뒤 재시작해 새 모델을 쓴다.
- 모든 설정 -- 변수 이름, 지금 값, 값의 출처를 표로 보고 기본값과 다른 것, `.env`에 적힌 것, 재시작해야 적용되는 것만 추릴 수 있다.
- 바꾼 기록 -- 누가 언제 무엇을 바꿨는지 보고 이전 값으로 되돌린다. 비밀값은 바뀌었다는 사실만 남는다.

LLM과 임베딩 API 키를 화면에서 저장하려면 봉인 키(`MEMENTO_ADMIN_SEAL_KEY`)가 있어야 한다. `anchormind settings seal-key --write`로 만든다. 값의 우선순위와 서버에서 되돌리는 방법은 [configuration.md](configuration.md)에 있다.

## 관리 API의 요청 제한

인증 전이거나 부담이 큰 관리 API는 주소마다 `RATE_LIMIT_WINDOW_MS`(기본 1분) 동안 `RATE_LIMIT_PER_IP`(기본 30건)까지 받는다. 넘으면 429와 `Retry-After`가 온다. 로그인과 로그아웃(`/auth`, `/auth/totp`, `/auth/logout`), 관리자 계정 만들기, 키 만들기, 가져오기, 내 정보와 권한 확인(`/me`, `/me/explain`)이 여기에 든다. 많은 파편을 가져올 때는 파편마다 요청하지 말고 한 파일로 묶어 보낸다.

관리 API의 전체 목록과 요청, 응답 형식은 [api-reference.md](api-reference.md)에 있다.

## 콘솔 코드를 고칠 때

- 진입점은 `assets/admin/admin.js`이고 화면마다 `assets/admin/modules/`에 모듈이 있다. 번들러 없이 브라우저의 ES 모듈로 동작하며 화면 모듈은 메뉴를 처음 열 때 받는다.
- 타이머나 애니메이션처럼 화면을 떠날 때 멈춰야 하는 것은 `state.js`의 정리 함수(`onViewCleanup`)로 등록한다. 요청에는 렌더 문맥의 `signal`을 넘겨 늦게 온 응답이 다른 화면에 그려지지 않게 한다.
- 스크립트와 글꼴은 `assets/admin/vendor/`와 `assets/admin/fonts/`에서 제공한다. 외부 접속이 막힌 곳에서도 콘솔이 동작하게 하기 위해서다. CSP가 인라인 스크립트와 외부 주소를 막고, 위반은 `memento_admin_csp_violation_total{directive}`로 센다. 사본의 출처와 sha256은 `assets/admin/vendor/PROVENANCE.md`에 있다.
- 아이콘 글꼴에는 화면에서 쓰는 아이콘만 들어 있다. 새 아이콘을 쓰면 `python3 scripts/build-admin-fonts.py`(Python 패키지 `fonttools`, `brotli` 필요)로 글꼴을 다시 만든다. 다시 만들지 않으면 아이콘 대신 이름이 글자로 보인다.
