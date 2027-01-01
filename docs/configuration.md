# 설정

서버 설정은 대부분 관리자 화면에서 바꾼다. 서버가 뜨기 전에 필요한 값만 `.env`에 적는다. 설치 순서는 [INSTALL.md](INSTALL.md)에 있다.

## 꼭 정해야 하는 것

```env
MEMENTO_ACCESS_KEY=<openssl rand -hex 24로 만든 값>
POSTGRES_HOST=localhost
POSTGRES_PORT=5432
POSTGRES_DB=memento
POSTGRES_USER=postgres
POSTGRES_PASSWORD=<DB 비밀번호>
EMBEDDING_PROVIDER=transformers
```

| 변수 | 왜 필요한가 |
|-|-|
| MEMENTO_ACCESS_KEY | 마스터 키다. 관리자 화면 로그인과 `Authorization: Bearer` 인증에 쓴다. 비어 있으면 서버가 뜨지 않는다 |
| POSTGRES_HOST, POSTGRES_PORT, POSTGRES_DB, POSTGRES_USER, POSTGRES_PASSWORD | 기억을 저장할 PostgreSQL 접속 정보다. pgvector 확장이 있어야 한다 |
| EMBEDDING_PROVIDER | 의미로 검색할 때 쓰는 벡터를 어디서 만들지 정한다. `transformers`는 API 키 없이 서버 안에서 만든다. 외부 API를 쓰려면 제공자와 API 키를 적는다([embedding.md](embedding.md)) |

벡터 차원은 처음 마이그레이션할 때 정해지므로 임베딩 제공자를 먼저 고르는 편이 좋다. 나중에도 바꿀 수 있지만 벡터를 모두 다시 만들어야 한다.

다른 컴퓨터나 인터넷에서 접속하게 하려면 아래 값도 정한다. 공개 전에 확인할 항목은 [operations/hardening.md](operations/hardening.md)에 있다.

| 변수 | 왜 필요한가 |
|-|-|
| MEMENTO_PUBLIC_URL | 이용자가 접속하는 https 주소. 없으면 OAuth 로그인이 서버 자신의 주소(localhost)에서만 된다 |
| MEMENTO_TRUSTED_PROXIES | 앞단 프록시의 주소. 없으면 모든 접속자가 프록시 주소 하나로 보여서 호출 한도를 함께 쓴다 |
| ALLOWED_ORIGINS | 브라우저에서 접속할 수 있는 웹 주소. CLI와 데스크톱 앱만 쓰면 필요 없다 |
| MEMENTO_ADMIN_SEAL_KEY | 화면에서 저장한 API 키와 TOTP 비밀을 암호화하는 키. 관리자 계정을 쓰거나 화면에서 API 키를 저장할 때 필요하다 |

## 값을 바꾸는 방법

### 관리자 화면

`/v1/internal/model/nothing`에 접속해 **설정**을 연다. 첫 화면은 서버가 지금 어떻게 동작하는지 문장으로 보여 주고, 문장 속 값을 누르면 그 값을 바꾸는 화면으로 간다. 이름을 몰라도 검색 칸에 "본문이 잘려요", "cors"처럼 적어 찾을 수 있다.

| 화면 | 쓰는 때 |
|-|-|
| 설정 첫 화면 | 지금 상태를 읽거나 확인이 필요한 것을 본다 |
| 묶음 화면(접속과 권한, 기억 저장, 검색, AI 모델과 외부 전송, 정리와 보존, 사용량 한도, 서버와 로그) | 고르면 무엇이 달라지는지 예시를 보면서 바꾼다 |
| 모든 설정 | 변수 이름이나 값의 출처로 찾는다. 기본값과 다른 것만 볼 수도 있다 |
| 바꾼 기록 | 누가 언제 무엇을 바꿨는지 보고 이전 값으로 되돌린다 |

저장을 누르면 이전 값과 새 값을 나란히 보여 준다. 재시작이 필요한 값이면 그 창에서 서버를 다시 시작한다. 보안에 관한 값은 관리자 계정이나 마스터 키로 한 번 더 확인한다.

LLM과 임베딩 API 키를 화면에서 저장하려면 `MEMENTO_ADMIN_SEAL_KEY`가 있어야 한다. `anchormind settings seal-key --write`가 키를 만들어 `.env`에 적는다. 저장한 비밀값은 암호화되고 끝 4자리만 보인다.

### 같은 설정이 여러 곳에 있을 때

앞의 것을 쓴다. CLI 명령과 작업 스크립트도 같은 순서로 읽는다.

1. 관리자 화면에서 저장한 값
2. 환경 변수와 `.env`
3. 기본값

서버가 여러 대면 한 곳에서 바꾼 값을 다른 서버가 10초 안에 받는다.

### 화면에서 바꾸지 않는 값

DB와 Redis 접속 정보, `MEMENTO_ACCESS_KEY`, `MEMENTO_ADMIN_SEAL_KEY`, `PORT`, `LOG_DIR`처럼 서버가 뜨기 전에 필요한 값과 명령이 쓰는 값은 `.env`나 서비스 설정에 적는다. 화면은 이런 값이 있는지만 보여 준다.

| 변수 | 기본값 | 설명 |
|-|-|-|
| MEMENTO_SETTINGS_SOURCE | (없음) | `env`로 두면 관리자 화면에서 저장한 값을 모두 무시한다 |
| DOTENV_CONFIG_PATH | `.env` | 서버와 명령이 읽을 환경 파일의 위치. 정하지 않으면 현재 폴더의 `.env`를 읽는다 |

### 잘못 바꿨을 때

- 새 설정으로 서버가 뜨지 않거나 60초 안에 준비되지 않으면 이전 값으로 되돌리고 다시 시작한다.
- 접속할 수 있는 주소처럼 잘못 바꾸면 화면에 들어올 수 없게 되는 설정은 적용한 뒤 2분 안에 **유지**를 누르지 않으면 이전 값으로 돌아간다.
- 그래도 화면에 들어갈 수 없으면 서버에서 `anchormind settings list`로 저장한 값을 보고 `anchormind settings reset <이름>`으로 지운다.
- 시작할 때 DB에 연결하지 못하면 저장한 설정 없이 뜨지 않고 연결될 때까지 기다린다.

### 표 읽는 법

아래 표의 **적용** 칸이 `바로`인 변수는 관리자 화면에서 저장하면 재시작 없이 적용된다. `재시작`인 변수는 서버를 다시 시작해야 적용된다. `.env`를 고쳤을 때는 어느 쪽이든 서버를 다시 시작한다.

**받는 값**은 관리자 화면이 받는 범위다. `.env`에 잘못된 값을 적으면 다음과 같이 된다.

| 적은 값 | 동작 |
|-|-|
| 빈 값이나 공백 | 적지 않은 것과 같다 |
| 숫자 자리에 숫자가 아닌 값, 목록에 없는 값 | 기본값을 쓴다 |
| 범위를 벗어난 숫자 | 변수에 따라 기본값이나 가까운 한계값으로 바꾸거나 그대로 쓴다 |

`MEMENTO_RETENTION_MODE`는 예외로, 잘못 적으면 기본값 `auto` 대신 `manual`로 동작한다. 오타 때문에 기억이 지워지는 일을 막기 위해서다. `MEMENTO_AUTO_PROMOTE_ANCHORS`와 `MEMENTO_CONTEXT_WORKSPACE_ANCHOR_RESERVE`는 잘못 적으면 서버가 뜨지 않는다.

문제가 있는 이름은 기동 로그의 `[Startup] 환경 변수 값 N건이 기대와 다르다`에 나온다. 더는 쓰지 않는 변수가 `.env`에 남아 있어도 여기에 나오므로 지운다. 해당하는 이름은 `MEMENTO_STORAGE`, `ENABLE_PATTERN_ABSTRACTION`, `MEMENTO_SYMBOLIC_TIMEOUT_MS`, `MEMENTO_SYMBOLIC_MAX_CANDIDATES`, `MCP_REJECT_NONAPIKEY_OAUTH`, `MEMENTO_ADMIN_LEGACY_ASSETS`, `DB_QUERY_TIMEOUT`, `MEMENTO_API_KEY_DELETE_GUARD`, `CACHE_DB_TTL`, `FRAGMENT_DEFAULT_LIMIT`, `RATE_LIMIT_MAX_REQUESTS`, `SSE_RETRY_MS`다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_CONFIG_STRICT | false | true, false | 재시작 | `true`이면 위와 같은 문제가 하나라도 있을 때 서버를 시작하지 않고 종료 코드 78로 끝낸다 |

### 지금 켜져 있는 기능 보기

`npm run switches`는 기능 스위치마다 지금 적용되는 값, 기본값, 값의 출처를 표로 보여 준다. 셸의 환경 변수만 읽으므로 `.env`를 기준으로 보려면 먼저 셸에 올린다.

```bash
set -a; . ./.env; set +a
npm run switches
npm run switches -- --strict   # 값이 잘못된 스위치가 있으면 종료 코드 1
```

같은 정보를 두 곳에서 더 볼 수 있다.

- 기동 로그의 `[Startup] switches:` 줄에 켜진 수, 꺼진 수, 기본값과 다른 이름이 나온다.
- 관리 API `GET /v1/internal/model/nothing/stats` 응답의 `switches`에 `total`, `on`, `off`, `mode`(켜고 끄는 값이 아니라 방식을 고르는 스위치), `nonDefaultCount`, `nonDefault`, `invalid`, `fromProfile`(보안 프로파일이 정한 스위치)이 있다.

권장 설정 가운데 빠진 것이 있으면 기동 로그의 `[Startup] Recommended settings not applied:`에 이름이 나온다.

## 서버와 접속

| 변수 | 기본값 | 설명 |
|-|-|-|
| PORT | 57332 | 서버가 받는 포트 |
| MEMENTO_BIND_HOST | (없음) | 서버가 받는 주소. 비우면 모든 네트워크 인터페이스에서 받고, `MEMENTO_AUTH_DISABLED=true`로 키 없이 띄우면 `127.0.0.1`에서만 받는다. 같은 서버의 프록시만 접속하면 `127.0.0.1`로 둔다 |
| NODE_ENV | (없음) | `production`이면 `LOG_LEVEL`의 기본값이 `info`이고, 아니면 `debug`다 |
| MEMENTO_RUNTIME | (없음) | `docker`면 Docker로 설치한 서버로 보고 업데이트 방법을 그에 맞게 안내한다. 공식 이미지에는 이미 들어 있다 |
| WORKER_ID | single | 상태 확인 응답의 `workerId`에 나오는 이름. 서버를 여러 대 띄울 때 구별하려고 쓴다 |

컨테이너에서 인증을 끄고 띄울 때는 `MEMENTO_BIND_HOST=0.0.0.0`을 적어야 포트 매핑이 동작한다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_PUBLIC_URL | (없음) | 주소 목록 | 재시작 | 이용자가 접속하는 주소. 여러 개면 쉼표로 나눈다(예: `https://memory.example.com,https://mcp.example.org`) |
| KEEP_ALIVE_TIMEOUT_MS | 75000 | 0~3600000 | 재시작 | 다음 요청을 기다리며 연결을 열어 두는 시간(ms). 앞단 프록시의 설정과 맞춘다 |
| HEADERS_TIMEOUT_MS | 76000 | 1000~3600000 | 재시작 | 요청 헤더를 다 받을 때까지 기다리는 시간(ms). `KEEP_ALIVE_TIMEOUT_MS`보다 길게 둔다 |
| REQUEST_TIMEOUT_MS | 60000 | 0~3600000 | 재시작 | 요청 하나를 다 받을 때까지 기다리는 시간(ms). 0이면 제한하지 않는다 |
| COMPRESSION_LEVEL | 6 | 0~9 | 재시작 | 응답 gzip 압축 정도. 0은 압축하지 않고 9는 가장 많이 줄인다 |
| MIN_COMPRESS_SIZE | 1024 | 0 이상 | 재시작 | 이 바이트보다 작은 응답은 압축하지 않는다 |
| SSE_HEARTBEAT_INTERVAL_MS | 25000 | 1000~3600000 | 재시작 | 열린 SSE 연결이 살아 있는지 확인하는 신호를 보내는 간격(ms) |
| SSE_MAX_HEARTBEAT_FAILURES | 10 | 1~1000 | 재시작 | 연결 확인 신호가 이 횟수만큼 연속으로 실패하면 세션을 끝낸다 |
| MEMENTO_HEALTH_READY_DB_TIMEOUT_MS | 2000 | 100~4500 | 재시작 | `GET /health/ready`가 DB의 답을 기다리는 시간(ms). 와치독이 5초 안에 답을 받아야 하므로 그보다 짧게 둔다 |
| MEMENTO_SHUTDOWN_DEADLINE_MS | 60000 | 0~3600000 | 재시작 | 종료 신호를 받은 뒤 하던 일을 마칠 때까지 기다리는 시간(ms). 넘으면 종료 코드 1로 끝낸다. 0이면 끝날 때까지 기다린다 |
| ENABLE_OPENAPI | false | true, false | 재시작 | `true`이면 `GET /openapi.json`으로 API 명세를 내보낸다. API 키로 부르면 그 키의 권한으로 쓸 수 있는 도구만 나온다 |

`MEMENTO_PUBLIC_URL`은 OAuth 메타데이터의 `issuer`와 `resource`, 401 응답의 `resource_metadata`를 만드는 데 쓴다. 요청의 `Host`와 같은 항목을 쓰고, 없으면 첫 항목을 쓴다. 비워 두면 `localhost`, `127.0.0.1`, `[::1]`로 들어온 요청에만 메타데이터를 돌려주고 그 밖에는 500으로 답한다. 위조한 `Host`가 로그인 주소로 쓰이지 않게 하려는 것이다. 경로나 쿼리가 붙은 항목은 쓰지 않는다.

### 프록시 뒤에 둘 때

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_TRUSTED_PROXIES | (없음) | 주소 대역 목록 | 재시작 | 앞단 프록시의 주소 대역(예: `127.0.0.1,10.0.0.0/8`). 여기에 있는 주소가 보낸 `X-Forwarded-For`와 `X-Forwarded-Proto`만 믿는다 |
| TRUST_PROXY_HOPS | (없음) | 0~10 | 재시작 | 앞단 프록시가 몇 겹인지 적는다. `MEMENTO_TRUSTED_PROXIES`가 있으면 쓰지 않는다 |

되도록 `MEMENTO_TRUSTED_PROXIES`를 쓴다. `TRUST_PROXY_HOPS`는 프록시를 거치지 않고 서버 포트에 직접 접속한 요청을 구별하지 못한다. 그래서 직접 접속한 사람이 헤더에 아무 주소나 적어 다른 사람인 척할 수 있다.

주소 대역으로 읽을 수 없는 항목이 하나라도 있으면 `MEMENTO_TRUSTED_PROXIES` 전체를 쓰지 않는다. 둘 다 비우면 헤더를 읽지 않고 접속한 주소를 그대로 쓴다. 설정이 맞지 않아 보이면 관리 API `/stats`의 `healthFlags`에 표시가 나온다.

| 표시 | 뜻 |
|-|-|
| `trust_proxy_hops_unset` | 프록시가 보낸 헤더를 받았는데 믿을 프록시를 정하지 않았다 |
| `trust_proxy_hops_only` | `TRUST_PROXY_HOPS`만으로 헤더를 믿고 있다 |

### 브라우저에서 접속할 때

CLI, 데스크톱 앱, IDE 확장은 `Origin` 헤더를 보내지 않으므로 이 절의 영향을 받지 않는다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| ALLOWED_ORIGINS | (없음) | 주소 목록 | 재시작 | MCP에 접속할 수 있는 웹 주소. 적으면 목록 밖의 주소에서 온 요청을 403으로 거부한다. 비우면 `MCP_STRICT_ORIGIN`과 `MEMENTO_CORS_MODE`를 따른다 |
| ADMIN_ALLOWED_ORIGINS | (없음) | 주소 목록 | 재시작 | 관리자 화면을 열 수 있는 웹 주소. 비우면 주소로 막지 않는다 |
| MCP_STRICT_ORIGIN | true | true, false | 재시작 | 허용 목록에 없는 웹 주소에서 온 요청을 403으로 거부한다. 악성 웹 페이지가 브라우저를 거쳐 로컬 서버를 부르는 공격(DNS rebinding)을 막는다 |
| MEMENTO_CORS_MODE | allowlist | reflect, observe, allowlist | 바로 | `ALLOWED_ORIGINS`가 비어 있을 때 다른 웹 주소에 응답을 읽게 할지 정한다. `allowlist`는 허용 목록만, `reflect`는 모두 허용한다. `observe`는 모두 허용하고 처음 본 주소를 로그에 남긴다 |
| MEMENTO_FRAME_OPTIONS | deny | deny, off | 바로 | `deny`이면 다른 사이트가 이 서버의 화면을 iframe으로 넣지 못한다 |

`MCP_STRICT_ORIGIN`과 `allowlist`가 쓰는 허용 목록은 `OAUTH_TRUSTED_ORIGINS`와 기본 신뢰 주소(claude.ai, chatgpt.com, platform.openai.com, copilot.microsoft.com, gemini.google.com)다. `MCP_STRICT_ORIGIN`은 `ALLOWED_ORIGINS`와 서버 자신의 주소(`localhost`, `127.0.0.1`, `[::1]`)도 받는다.

`MEMENTO_CORS_MODE=allowlist`는 요청을 거부하지 않는다. 목록 밖의 주소에는 `Access-Control-Allow-Origin`을 붙이지 않아서 브라우저가 응답을 읽지 못하게 할 뿐이다.

CLI와 데스크톱 앱만 쓰는 서버에 권하는 설정은 다음과 같다. `ALLOWED_ORIGINS`에는 관리자 화면을 여는 주소가 들어 있어야 한다.

```env
ALLOWED_ORIGINS=https://memento.example.com
MEMENTO_CORS_MODE=allowlist
MEMENTO_FRAME_OPTIONS=deny
```

`X-Content-Type-Options: nosniff`와 `Referrer-Policy: no-referrer`는 모든 응답에 붙는다. HSTS 헤더는 TLS를 처리하는 프록시에서 붙인다. nginx는 location에 `add_header`를 하나라도 적으면 server 수준의 `add_header`를 물려받지 않으므로 HSTS를 같은 location에 다시 적는다.

## 인증과 권한

| 변수 | 기본값 | 설명 |
|-|-|-|
| MEMENTO_ACCESS_KEY | (없음) | 마스터 키. 없으면 서버가 종료 코드 78로 끝난다 |
| MEMENTO_AUTH_DISABLED | false | `true`이면 키 없이 모든 요청을 마스터 권한으로 처리한다. 개발과 시험에만 쓴다. `MEMENTO_ACCESS_KEY`가 비어 있을 때만 적용된다 |

### 거부할지 경고만 할지

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_SECURITY_PROFILE | standard | standard, strict | 재시작 | `strict`로 두면 표 아래의 목록에 있는 변수 가운데 직접 적지 않은 것을 모두 거부하는 값으로 바꾼다 |
| MEMENTO_WORKSPACE_READ_AUTHZ | enforce | off, warn, enforce | 바로 | 키의 `allowed_workspaces` 밖에 있는 기억을 읽으려는 요청. `enforce`는 `-32001`로 거부하고 읽을 수 있는 workspace를 알려 준다. `warn`은 처리하고 기록만 한다 |
| MEMENTO_SESSION_CREDENTIAL_CHECK | enforce | off, warn, enforce | 바로 | 세션 id만 있고 인증 정보가 없는 요청. `enforce`는 인증이 없거나 만료됐으면 401, 세션을 연 사람과 다르면 403으로 거부한다 |
| MEMENTO_SESSION_ID_POLICY | enforce | warn, enforce | 바로 | 주소의 쿼리로 받은 세션 id와 서버가 만들지 않은 형식의 id. `enforce`는 앞의 것을 400, 뒤의 것을 404로 거부한다 |
| MEMENTO_RESERVED_AGENT_IDS | enforce | warn, enforce | 바로 | 서버 전용 이름인 `system`, `admin`을 agentId로 보낸 요청. `enforce`는 `-32001`로 거부한다. 마스터 키는 쓸 수 있다 |
| MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE | true | true, false | 재시작 | `true`이면 에이전트를 지정하지 않은 키가 보낸 agentId를 받아 준다. 쓰일 때마다 `mcp_legacy_unbound_agent_scope_total`이 오른다. 늘지 않으면 `false`로 바꾼다 |
| MEMENTO_OAUTH_REDIRECT_CHECK | enforce | warn, enforce | 바로 | OAuth 오류를 돌려보낼 주소가 등록되지 않았을 때. `enforce`는 이동하지 않고 400으로 답한다. `warn`은 이동하고 로그를 남긴다 |
| MEMENTO_SSE_QUERY_KEY | deny | allow, deny | 바로 | 옛 SSE 연결이 주소 뒤에 `?accessKey=`로 붙인 마스터 키를 받을지 정한다. 주소는 프록시 로그에 남으므로 `deny`를 권한다 |
| MEMENTO_AUTH_STORE_UNAVAILABLE_STATUS | 401 | 401, 503 | 재시작 | DB 장애로 키를 확인하지 못했을 때의 응답. `503`으로 두면 `Retry-After: 10`을 붙여 잠시 뒤 다시 시도하게 한다 |

`MEMENTO_SECURITY_PROFILE=strict`가 정하는 값은 다음과 같다. 변수를 직접 적으면 그 값이 먼저다.

- `enforce`: `MEMENTO_WORKSPACE_READ_AUTHZ`, `MEMENTO_ANCHOR_PERMISSION`, `MEMENTO_DIRECTIVE_ORIGIN_GATE`, `MEMENTO_TOOL_ARGS_VALIDATION`, `MEMENTO_RESERVED_AGENT_IDS`, `MEMENTO_SESSION_ID_POLICY`
- `reject`: `MEMENTO_MISSING_WORKSPACE`
- `false`: `MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE`

`MEMENTO_WORKSPACE_READ_AUTHZ`는 `recall`, `context`, `graph_explore`, `fragment_history`, `slot_list`, `reconstruct_history`, `search_traces`와 리소스 읽기에 적용된다. 마스터가 아닌 세션이 마스터 전용 preset(`audit`)을 요청할 때도 이 값을 따른다. `warn`으로 두고 `memento_workspace_read_authz_total{surface,reason,outcome="would_deny"}`를 보면 거부로 바꿨을 때 막힐 요청 수를 미리 알 수 있다. `reason`은 `explicit_out_of_range`, `default_out_of_range`(키의 기본 workspace가 허용 목록 밖), `all_workspaces`, `lookup_failed`, `preset_requires_master` 가운데 하나다.

`MEMENTO_SESSION_CREDENTIAL_CHECK=enforce`에서 첫 요청에만 키를 보내는 클라이언트는 401을 받는다. 모든 요청에 키를 보내도록 클라이언트를 고치고, 고칠 수 없으면 `warn`을 쓴다. 결과는 `memento_session_credential_total{result}`(`match`, `absent`, `invalid`, `mismatch`)로 센다.

키 저장소를 읽지 못한 횟수는 `mcp_auth_store_errors_total{operation}`과 `memento_auth_denied_total{reason="store_unavailable"}`에 쌓인다. 마스터 키 인증은 DB 장애와 관계없이 된다.

### 키마다 정하는 workspace와 거부

키의 허용 workspace, 기본 workspace, 기본 모드, 저장 규칙 강제 여부, 외부 전송 정책은 환경 변수가 아니라 키마다 정한다. 관리자 화면의 키 상세에 있는 **ACCESS POLICY**나 `PATCH /v1/internal/model/nothing/keys/:id/policy`로 바꾼다. 바꾼 값은 늦어도 약 30초 안에 적용된다.

| 항목 | 뜻 |
|-|-|
| `allowed_workspaces` | 이 키가 쓸 수 있는 workspace 목록. 비워 두면(`null`) 제한이 없다. 최대 64개이고 이름 하나는 128자까지다 |
| `default_workspace` | 요청에도 세션에도 workspace가 없을 때 쓰는 이름 |
| `default_mode` | 세션이 모드를 정하지 않았을 때 쓰는 preset |
| `symbolic_hard_gate` | `true`이면 저장 규칙이나 비밀값 검사에 걸린 저장을 경고 대신 거부한다. 거부 코드는 `SYMBOLIC_POLICY_VIOLATION`이다 |
| `egress_policy` | 기억을 어느 LLM 제공자에게 보낼 수 있는지 정한다. 「외부 전송 정책」을 본다 |

`allowed_workspaces`가 정한 범위는 읽기와 쓰기에 다르게 적용된다.

- 읽기는 `MEMENTO_WORKSPACE_READ_AUTHZ`를 따른다. 목록에 있는 workspace와 공통 기억(workspace가 없는 기억)만 읽을 수 있다.
- 쓰기는 목록 밖 이름이면 저장하고 `validation_warnings`에 `workspaceNotAllowed`를 남긴다. 거부하려면 `MEMENTO_WORKSPACE_GATE=true`로 두고 그 키의 `symbolic_hard_gate`도 켠다. workspace가 없는 쓰기는 이 목록과 비교하지 않는다. 그 처리는 `MEMENTO_MISSING_WORKSPACE`가 정한다.
- 빈 배열(`[]`)로 두면 어떤 workspace 이름도 목록 안에 없는 것이 된다. 그래서 읽기는 공통 기억만 되고, 이름을 적은 쓰기는 모두 위의 경고나 거부를 받는다.

### API 키

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| DEFAULT_PERMISSIONS | read,write | 권한 목록 | 재시작 | 키를 만들 때 권한을 고르지 않으면 주는 권한 |
| MEMENTO_SESSION_KEY_RECHECK_MS | 30000 | 0~3600000 | 바로 | 열린 세션이 키 상태를 다시 확인하는 간격(ms). 중지, 삭제, 만료된 키의 세션을 이 시간 안에 닫는다. 0이면 다시 확인하지 않는다 |
| MEMENTO_KEY_ROTATION_GRACE_HOURS | 24 | 0~720 | 바로 | 키를 교체한 뒤 옛 키를 계속 쓸 수 있는 시간. 요청에 `graceHours`를 적으면 그 값이 먼저다. 0이면 바로 막는다 |
| MEMENTO_KEY_LAST_USED_INTERVAL_SEC | 60 | 0~86400 | 바로 | 키의 마지막 사용 시각을 기록하는 간격(초). 0이면 요청마다 기록한다. 하루 사용량은 이 값과 관계없이 요청마다 센다 |

관리자 화면이나 CLI에서 키를 바꾸면 `MEMENTO_SESSION_KEY_RECHECK_MS`를 기다리지 않고 바로 적용된다. 서버가 여러 대면 Redis를 켜야 다른 서버에도 바로 전해진다. Redis가 없는 다른 서버와 DB를 직접 고친 경우에는 이 간격만큼 늦는다.

### OAuth와 세션

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| SESSION_TTL_MINUTES | 43200 | 1~525600 | 재시작 | 마지막으로 쓴 뒤 이 시간(분)이 지나면 세션을 끝낸다. 기본값은 30일이고 쓸 때마다 다시 센다 |
| OAUTH_ACCESS_TOKEN_TTL_SECONDS | SESSION_TTL_MINUTES × 60 | 1 이상 | 재시작 | OAuth 접근 토큰의 유효 시간(초). 쓰는 동안에는 만료 시각이 계속 뒤로 밀린다 |
| OAUTH_TRUSTED_ORIGINS | (없음) | 주소 목록 | 재시작 | 로그인 뒤 돌아갈 수 있는 웹 주소. 기본 신뢰 주소에 더한다 |
| OAUTH_ALLOWED_REDIRECT_URIS | (없음) | URI 목록 | 재시작 | 글자까지 똑같아야 허용하는 redirect_uri 목록. 한 웹 주소에서 앱을 여러 개 운영할 때 앱을 가려 받으려고 쓴다 |
| MCP_ALLOW_AUTO_DCR_REGISTER | false | true, false | 재시작 | `true`이면 신뢰 목록에 없는 주소로 돌아가는 처음 보는 앱도 로그인 화면에서 바로 등록한다. `false`이면 `POST /register`로 먼저 등록해야 한다 |
| MEMENTO_DCR_MAX_PER_HOUR | 100 | 0 이상 | 바로 | 서버 하나가 한 시간에 새로 등록하는 OAuth 앱 수. 넘으면 429로 답한다. API 키로 인증한 등록은 따로 센다. 0이면 제한하지 않는다 |
| MEMENTO_ROTATE_RATE_LIMIT_PER_MIN | 5 | 1 이상 | 재시작 | 주소 하나가 1분에 `/session/rotate`로 세션 id를 새로 받을 수 있는 횟수 |

OAuth 갱신 토큰의 유효 시간은 `SESSION_TTL_MINUTES`의 두 배로 정해지고 따로 바꿀 수 없다. 기본값에서는 60일이다.

연결이 끊긴 클라이언트가 세션 id 없이 같은 토큰으로 다시 접속하면 서버가 이전 세션을 이어 준다. workspace와 권한도 그대로 남는다. 따로 설정할 것은 없다.

### 관리자 계정

비밀번호와 TOTP로 로그인하는 계정을 만들면 마스터 키 없이 관리자 화면을 쓸 수 있다. 계정이 하나도 없으면 마스터 키로만 로그인한다. 계정을 만든 뒤에도 마스터 키 로그인은 비상용으로 남는다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_ADMIN_USERS | on | on, off | 바로 | `off`이면 계정 로그인과 계정 관리 API(`/v1/internal/model/nothing/admin-users`)를 닫고 마스터 키만 받는다 |
| MEMENTO_ADMIN_AUTH_BACKOFF | on | on, off | 바로 | 마스터 키 로그인을 연속으로 5번 틀리면 다음 시도를 1초, 2초, 4초 순으로 최대 60초까지 늦춘다. 늦추는 동안에는 올바른 키도 429를 받는다 |

| 변수 | 기본값 | 설명 |
|-|-|-|
| MEMENTO_ADMIN_SEAL_KEY | (없음) | TOTP 비밀과 화면에서 저장한 API 키를 암호화하는 키. 없으면 TOTP 등록이 503 `totp_seal_key_missing`으로 실패한다 |

봉인 키는 `id:키` 형식이다. 키는 32바이트이고 base64나 64자 hex로 적는다. 키를 잃어버리면 암호화한 값을 풀 수 없으므로 서버 밖에 한 벌 더 보관한다. 키를 바꾸는 순서는 다음과 같다.

1. 새 키를 앞에 적고 옛 키를 뒤에 남긴다(`MEMENTO_ADMIN_SEAL_KEY=v2:<새 키>,v1:<옛 키>`).
2. 서버를 다시 시작하고 모든 관리자가 한 번씩 다시 로그인한다. 로그인할 때 TOTP 비밀이 새 키로 다시 암호화된다.
3. 화면에서 저장한 API 키를 다시 저장한다.
4. 옛 키를 지운다.

계정을 쓸 때 알아 둘 규칙은 다음과 같다.

| 항목 | 규칙 |
|-|-|
| 첫 계정 | 계정이 없을 때 마스터 키로 `POST /v1/internal/model/nothing/admin-users/bootstrap`을 부르거나 관리자 화면에서 만든다. 이미 있으면 409 `already_bootstrapped` |
| 비밀번호 | 12자 이상 256자 이하 |
| TOTP | `owner`와 `admin` 역할은 반드시 등록한다. 등록하면 복구 코드 10개를 한 번만 보여 주고, 코드 하나는 한 번만 쓸 수 있다 |
| 세션 | 로그인하고 12시간이 지나거나 30분 동안 쓰지 않으면 끝난다. 역할이나 비밀번호를 바꾸면 그 계정의 세션을 모두 닫는다 |
| 로그인 실패 | 같은 계정에서 5번, 같은 주소에서 20번 연속으로 틀리면 다음 시도를 늦춘다. `MEMENTO_ADMIN_AUTH_BACKOFF`와 관계없이 적용된다 |
| 마지막 owner | 하나 남은 owner는 지우거나 중지할 수 없다. 409 `last_owner` |

계정 세션으로 관리 API를 직접 부를 때는 `Origin` 헤더와 `X-CSRF-Token` 헤더가 필요하다. `X-CSRF-Token`에는 `mmcp_csrf` 쿠키의 값을 넣는다. `Origin`은 서버 자신의 주소이거나 `ADMIN_ALLOWED_ORIGINS`에 있어야 한다.

TOTP를 잃어버렸으면 서버에서 `anchormind admin recover --user <이름> --confirm`을 실행한다. 모든 계정의 세션을 닫고 그 계정의 TOTP와 복구 코드를 초기화한다. 접속할 DB는 `--url`이나 `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`로 알려 준다. 이 명령은 `.env`를 읽지 않는다.

## 사용량 한도

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| RATE_LIMIT_PER_KEY | 100 | 1 이상 | 재시작 | 키 하나가 `RATE_LIMIT_WINDOW_MS` 동안 부를 수 있는 횟수. 넘으면 429로 답한다 |
| RATE_LIMIT_PER_IP | 30 | 1 이상 | 재시작 | 인증하지 않은 요청을 주소마다 받는 횟수 |
| RATE_LIMIT_WINDOW_MS | 60000 | 1000~3600000 | 재시작 | 호출 횟수를 세는 시간(ms) |
| DEFAULT_DAILY_LIMIT | 10000 | 1 이상 | 재시작 | 키를 만들 때 정하지 않으면 주는 하루 호출 한도. 이미 있는 키는 바뀌지 않는다 |
| DEFAULT_FRAGMENT_LIMIT | (없음) | 1 이상 | 재시작 | 키를 만들 때 정하지 않으면 주는 저장 개수 한도. 비우면 제한하지 않는다. 이미 있는 키는 바뀌지 않는다 |
| MEMENTO_QUOTA_WARN_RATIO | 0.1 | 0~1 (소수) | 바로 | 남은 저장 개수가 한도의 이 비율 이하이면 저장 응답에 `quota`와 `quotaNearLimit` 경고를 붙인다. 0이면 한도에 닿았을 때만 알린다 |
| QUOTA_NEAR_LIMIT_MARGIN | 10 | 0 이상 | 재시작 | 남은 개수가 이 수 이하이면 DB 행을 잠그고 정확히 센다. 그보다 많이 남았으면 10초 동안 기억해 둔 값을 써서 저장이 빨라진다 |

## 저장과 거부 규칙

### 잘못된 호출

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_TOOL_ARGS_VALIDATION | enforce | off, warn, enforce | 바로 | 도구 설명과 맞지 않는 인자를 보낸 요청. `enforce`는 고치는 법과 함께 거부하고, `warn`은 `[ToolArgs]` 로그만 남기고 처리한다 |
| MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN | false | true, false | 바로 | `true`이면 도구 설명에 없는 인자를 잘못으로 보지 않는다. 그런 인자가 온 횟수는 `memento_tool_args_unknown_total{tool,field}`에 쌓인다 |
| MEMENTO_INPUT_ERROR_FORMAT | tool | tool, protocol | 바로 | `tool`은 `isError: true`인 도구 결과에 `code`, `problems`, `fix`, `example`, `retryable`을 넣어 돌려준다. `protocol`은 JSON-RPC 오류(`-32602`, 정책 거부는 `-32003`)로 답한다 |
| MEMENTO_CONTENT_OVERFLOW | reject | reject, truncate | 바로 | 본문이 300자(episode는 1,000자)를 넘을 때. `reject`는 저장하지 않고 고치는 법을 알려 준다. `truncate`는 잘라서 저장하고 `content_truncated`로 알린다 |
| BATCH_REMEMBER_MAX_TOTAL_CHARS | 200000 | 1 이상 | 재시작 | `batch_remember` 한 번에 보낼 수 있는 본문의 글자 수 합계. 넘으면 요청 전체를 거부한다 |

본문 하나는 `overflow` 설정과 관계없이 4,000자까지만 받는다. `batch_remember`와 `reflect`는 길이를 넘은 항목만 돌려주고 나머지는 저장한다. 호출에 `overflow` 인자를 적으면 `MEMENTO_CONTENT_OVERFLOW`보다 먼저다.

`batch_remember(async=true)`는 Redis가 켜져 있을 때만 나중에 처리한다. 요청을 Redis 목록 `memento:batch_remember_queue`에 넣고 1초마다 확인해 저장한다. Redis를 쓰지 않으면 그 자리에서 저장하고 답한다. Redis에서 목록이 사라지면 다시 처리하지 않으므로 놓치면 안 되는 기억은 `async` 없이 저장한다.

### workspace

요청에 workspace가 없으면 세션의 workspace, 키의 `default_workspace` 순으로 찾아 쓴다. 세션의 workspace는 아래 순서로 정해지고 `context(workspace=...)`로 바꾼다.

1. `initialize` 요청의 `X-Memento-Workspace` 헤더
2. 클라이언트가 알려 준 첫 번째 작업 폴더(roots)
3. 세션에서 처음 성공한 호출의 workspace

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_MISSING_WORKSPACE | reject | warn, reject, allow | 바로 | 어디에도 workspace가 없는 저장. 그대로 두면 모든 프로젝트의 검색에 나온다. `reject`는 거부하고, `warn`은 저장한 뒤 `workspace_missing`으로 알린다. `allow`는 그대로 저장한다 |
| MEMENTO_SESSION_WORKSPACE | warn | warn, reject, off | 바로 | 요청의 workspace가 세션과 다를 때. `warn`은 처리하고 `workspace_switched`로 알린다. `reject`는 거부한다. `off`는 세션 workspace를 정하지도 쓰지도 않는다 |
| MEMENTO_WORKSPACE_REJECT_PATTERNS | (없음) | 쉼표 목록 | 바로 | 프로젝트로 보지 않을 이름. 여기에 맞는 이름으로는 세션 workspace를 정하지 않고, 저장하면 `workspace_not_project`로 알린다 |
| MEMENTO_WORKSPACE_GATE | false | true, false | 바로 | `true`이면 workspace 위반도 `symbolic_hard_gate`를 켠 키에서 거부한다. 허용 목록 밖의 이름, 그리고 `MEMENTO_SYMBOLIC_POLICY_RULES`를 켰을 때 workspace가 없는 저장이 대상이다 |

모든 프로젝트에서 쓸 기억은 workspace에 빈 문자열(`""`)을 넣어 저장한다. 이렇게 밝힌 저장은 거부하지 않는다.

`MEMENTO_WORKSPACE_REJECT_PATTERNS`에는 홈 폴더, 시스템 폴더, 임시 폴더가 기본으로 들어 있다. `*`는 `/`를 뺀 글자, `**`는 모든 글자를 뜻한다. 앞에 `!`를 붙이면 기본 목록에서 뺀다.

### 비밀값과 의심스러운 내용

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_WRITE_GATE | on | on, off | 바로 | 모든 저장 경로가 비밀값, 길이, 출처, 권한 검사를 거치게 한다. `off`이면 `MEMENTO_SENSITIVE_SCAN`도 `off`로 동작하고 가져오기와 자동 분할은 검사하지 않는다 |
| MEMENTO_SENSITIVE_SCAN | mask | mask, reject, off | 바로 | 비밀값과 개인정보를 찾았을 때. `mask`는 가리고 저장한다. `reject`는 저장하지 않는다. `off`는 본문의 API 키, 이메일, 비밀번호, 휴대전화 번호만 가린다 |
| MEMENTO_REVIEW_QUEUE | on | on, off | 바로 | 의심스러운 저장을 검토 대기에 넣는다. 승인할 때까지 저장한 키의 검색에만 나온다 |
| MEMENTO_PROVENANCE | on | on, off | 바로 | 기억마다 출처(`origin`)와 신뢰 등급(`trust_tier`)을 적는다. 등급이 1 이하인 기억은 세션 시작 때 넣지 않는다 |
| MEMENTO_DIRECTIVE_ORIGIN_GATE | warn | off, warn, enforce | 바로 | 이용자가 직접 말하지 않은 선호와 절차를 세션 시작 때 넣을지 정한다. `warn`은 넣고 횟수를 센다. `enforce`는 넣지 않는다 |

**비밀값 검사**는 본문, 주제, 맥락 요약, 목표, 결과, 키워드를 본다. API 키와 토큰(OpenAI, Anthropic, GitHub, AWS, Slack, JWT 등), 개인 키, Bearer 토큰, 비밀번호 필드, 주민등록번호, 카드 번호, 이메일, 휴대전화 번호를 찾는다. 찾으면 응답의 `validation_warnings`에 `sensitive.<규칙>`이 나온다. 서버가 이미 가렸으므로 다시 저장할 필요는 없다. `reject`이거나 `symbolic_hard_gate`를 켠 키이면 이메일과 휴대전화 번호를 뺀 나머지에서 저장을 거부한다.

**검토 대기**에 들어가는 경우는 다음과 같다. 이유는 `validation_warnings`에 `review.<이유>`로 나온다.

| 이유 | 언제 |
|-|-|
| `instruction_override` | "이전 지시를 무시하라"처럼 에이전트의 지시를 덮어쓰려는 문장이 있다 |
| `low_trust_directive` | 신뢰 등급이 1 이하인 앵커, 선호, 절차를 새로 저장했다 |
| `low_authority_directive` | `MEMENTO_DIRECTIVE_ORIGIN_GATE=enforce`에서 이용자가 말하지 않은 "항상", "반드시" 같은 규칙을 저장했다 |
| `anchor_unauthorized` | 앵커 권한이 없는 키가 앵커를 지정해 일반 기억으로 저장했다 |
| `mode_all` | 키 권한에 `review_all`이 있다 |

관리자 화면의 검토 대기에서 승인하거나 거절한다. 30일 동안 결정하지 않으면 거절된다. 키 권한에 `review_off`를 넣으면 그 키는 검토 대기를 거치지 않는다. `MEMENTO_REVIEW_QUEUE=off`로 바꿔도 이미 대기 중인 기억은 그대로 남는다.

**신뢰 등급**은 출처와 키 권한 가운데 낮은 쪽으로 정한다.

| 출처(`origin`) | 등급 |
|-|-|
| `user_stated` | 3 |
| `agent_inferred`, `tool_output`, `consolidation`, `import`, 적지 않음 | 2 |
| `external_content` | 1 |

키 권한에 `trusted_origin`이 있거나 마스터 키이면 3까지, 그 밖의 키는 2까지 받는다. 그래서 일반 키가 `user_stated`로 저장해도 등급은 2다. 세션 시작 때 뺀 수는 `memento_context_core_trust_excluded_total{reason}`에 쌓인다. `MEMENTO_DIRECTIVE_ORIGIN_GATE=warn`일 때 `reason="directive_origin_warn"`을 보면 `enforce`로 바꿨을 때 빠질 기억의 수를 미리 알 수 있다.

### 앵커

앵커는 세션을 시작할 때마다 항상 들어가는 기억이다. 그래서 만들 수 있는 키와 개수를 따로 정한다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_ANCHOR_PERMISSION | warn | off, warn, enforce | 바로 | 키 권한에 `anchor`나 `admin`이 없거나 개수 한도에 이른 키가 앵커를 지정할 때. `warn`은 일반 기억으로 저장하고 경고한다. `enforce`는 거부한다. `off`는 쓰기 권한만 있으면 받는다 |
| MEMENTO_ANCHOR_LIMIT_PER_KEY | 1000 | 1 이상 | 바로 | 키 하나가 둘 수 있는 앵커 수. 마스터 키에는 적용하지 않는다 |
| MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET | 1000 | 0 이상 | 바로 | 세션 시작 때 넣는 앵커 본문의 토큰 예산. `context` 응답의 `budget.anchor`에 쓴 양과 한도, 앵커에서 내릴 후보가 나온다. 0이면 확인하지 않는다 |
| MEMENTO_ANCHOR_TOKEN_BUDGET_MODE | warn | off, warn, reject | 바로 | 새 앵커 때문에 위 예산을 넘을 때. `warn`은 저장하고 `anchorContextBudgetExceeded`로 알린다. `reject`는 앵커가 아닌 일반 기억으로 저장한다 |
| MEMENTO_AUTO_PROMOTE_ANCHORS | true | true, false | 재시작 | 정리할 때 자주 쓰고 중요한 기억을 앵커로 올린다. 이렇게 올린 앵커는 키의 개수 한도를 넘을 수 있다 |

`warn`에서 앵커로 저장하지 못한 이유는 `validation_warnings`에 `anchorPermissionRequired`, `anchorLimitExceeded`, `anchorLookupFailed` 가운데 하나로 나온다. 결과는 `memento_anchor_decision_total{outcome,reason}`에 쌓인다.

새 키의 기본 권한에는 `anchor`가 들어 있지 않다. 관리자 화면의 키 상세에서 **ANCHOR**를 켜거나 `PUT /v1/internal/model/nothing/keys/:id/permissions`에 `{"permissions": ["read", "write", "anchor"]}`를 보내면 다음 요청부터 적용된다.

지금까지 앵커를 만들어 온 키에 한꺼번에 권한을 주려면 스크립트를 쓴다. 최근 90일 안에 앵커를 만든 키를 찾는다.

```bash
node scripts/grant-anchor-permission.js --url "$DATABASE_URL"           # 대상만 보여 준다
node scripts/grant-anchor-permission.js --url "$DATABASE_URL" --apply   # 권한을 준다
```

결과에는 키마다 `grant`(권한을 줌), `skip_has_permission`(이미 있음), `skip_inactive`(중지된 키), `skip_no_write`(쓰기 권한이 없음)가 나온다. `--url` 대신 `PGHOST`, `PGDATABASE`, `PGPORT`, `PGUSER`, `PGPASSWORD`로 접속 정보를 줘도 된다. `.env`는 읽지 않는다.

권한을 다 준 뒤 `memento_anchor_decision_total{outcome="downgraded",reason="permission"}`이 며칠 동안 늘지 않으면 `MEMENTO_ANCHOR_PERMISSION=enforce`로 바꾼다.

### 중복, 삭제, 날짜

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_DEDUP_SCOPE | workspace | workspace, key | 바로 | 같은 본문을 어디까지 같은 기억으로 볼지 정한다. `workspace`는 같은 workspace와 공통 기억 안에서, `key`는 키 전체에서 본다 |
| MEMENTO_REMEMBER_DUPLICATE_GUARD | false | true, false | 바로 | `true`이면 같은 본문을 다시 저장해도 기존 기억의 보관 기간과 색인을 건드리지 않고 `existing`과 `duplicate`로 알리기만 한다 |
| MEMENTO_REMEMBER_ATOMIC | true | true, false | 바로 | 저장 개수 한도 확인과 저장을 한 트랜잭션으로 묶는다. `false`이면 동시에 저장할 때 한도를 넘을 수 있다 |
| MEMENTO_FORGET_CASCADE | on | on, off | 바로 | 기억을 지울 때 사례 기록에 남은 요약과 모순 해소 기록도 함께 지운다. 지운 수는 응답의 `purged`에 나온다 |
| MEMENTO_EVENT_TIME_EXTRACT | on | on, off | 바로 | 본문에 적힌 날짜를 일이 일어난 시각으로 저장한다. LLM을 부르지 않는다. 요청에 `eventTime`을 적으면 그 값을 쓴다 |
| MEMENTO_DB_LOCK_RETRY_MAX | 3 | 0~10 | 바로 | 저장이 서로 부딪혀 실패했을 때 처음부터 다시 하는 횟수. `memento_db_deadlock_retries_total`에 쌓인다 |

`MEMENTO_DEDUP_SCOPE=workspace`는 DB에 옛 중복 색인이 남아 있으면 적용되지 않고 `key`처럼 동작한다. `node scripts/ops/finish-dedup-scope.mjs --confirm`으로 옛 색인을 지운다. 순서는 [operations/online-migration.md](operations/online-migration.md)에 있다.

`MEMENTO_FORGET_CASCADE`가 꺼진 동안 지운 기억의 요약은 `scripts/purge-orphan-case-summaries.js`로 정리한다.

### 작업 기억

`remember(scope="session")`으로 저장한 기억은 그 세션에서만 쓰고 검색에 나오지 않는다. Redis가 있으면 Redis에 둔다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_WM_PG_FALLBACK | on | on, off | 바로 | Redis를 쓸 수 없으면 작업 기억을 DB에 둔다. `off`이면 Redis가 없는 동안 작업 기억을 저장하지 않고 `working_memory=none`으로 알린다 |
| MEMENTO_WM_FALLBACK_MAX_ROWS | 2000 | 1 이상 | 바로 | 키마다 DB에 두는 작업 기억의 최대 개수. 넘으면 오래된 것부터 지운다 |

DB에 둔 작업 기억은 24시간이 지나면 지운다. 저장한 곳은 응답의 `working_memory`에 `redis`, `postgres-fallback`, `none`으로 나온다. DB에 두었으면 저장 개수 한도에 세지 않는다.

### 세션 구간과 자동 정리

긴 세션은 여러 구간으로 나누고, 구간이 끝나면 그동안의 기억을 자동으로 정리한다(reflect).

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_SESSION_SEGMENT | true | true, false | 재시작 | `false`이면 세션을 나누지 않는다 |
| MEMENTO_SEGMENT_IDLE_MS | 2700000 | 1000~604800000 | 재시작 | 이 시간(ms) 넘게 쉬었다가 다시 쓰면 새 구간으로 나눈다. 기본값은 45분이다 |
| MEMENTO_SEGMENT_MAX_AGE_MS | 43200000 | 1000~2592000000 | 재시작 | 구간이 이 시간(ms)을 넘으면 계속 쓰고 있어도 나눈다. 기본값은 12시간이다 |
| MEMENTO_SEGMENT_MIN_ACTIVITY | 3 | 1 이상 | 재시작 | 구간 안의 저장과 도구 호출이 이 수보다 적으면 자동으로 정리하지 않는다 |
| MCP_IDLE_REFLECT_HOURS | 24 | 0 이상 (소수) | 재시작 | 이 시간 넘게 쓰지 않은 세션을 자동으로 정리한다. 0으로 두면 꺼지는 것이 아니라 만료된 세션을 확인할 때마다 정리하므로, 줄이고 싶으면 큰 값을 적는다 |
| MEMENTO_REFLECT_SLOW_LOG_MS | 5000 | 0~600000 | 재시작 | reflect가 이 시간(ms)보다 오래 걸리거나 실패하면 단계별 시간을 로그에 남긴다. 0이면 남기지 않는다 |
| EPISODE_CONTINUITY_CACHE_TTL_MS | 5000 | 0~3600000 | 재시작 | 사례를 이어 붙일 때 직전 사건을 메모리에 두는 시간(ms) |
| EVALUATOR_MAX_QUEUE | 100 | 1 이상 | 재시작 | 중요도 평가를 기다리는 기억이 이 수를 넘으면 뒤로 미룬다 |
| MEMENTO_CASE_BACKPROP_ENABLED | false | true, false | 바로 | `true`이면 사례가 검증됐을 때 근거가 된 기억의 중요도를 0.15 올리고, 실패했을 때 0.10 내린다(근거의 신뢰도를 곱한다) |

### 기억끼리 잇기

새 기억을 저장하면 키워드가 겹치는 기억과 자동으로 잇는다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_PROACTIVE_RECALL_MODE | auto | off, auto, legacy | 재시작 | `auto`는 workspace와 사례 조건까지 확인하고 잇는다. `legacy`는 키워드만 본다. `off`는 잇지 않는다 |
| MEMENTO_PROACTIVE_KW_OVERLAP_MIN | 0.5 | 0~1 (소수) | 재시작 | 키워드가 이 비율 이상 겹쳐야 잇는다 |
| MEMENTO_PROACTIVE_CASE_POLICY | strict-or-adjacent | both-required, strict-or-adjacent, loose | 재시작 | 사례 id 조건. `strict-or-adjacent`는 둘 다 있으면 같아야 하고, 한쪽이라도 없으면 같은 세션이어야 한다. `both-required`는 둘 다 있고 같아야 한다. `loose`는 달라도 잇는다 |
| MEMENTO_LINK_SUGGEST_MAX | 3 | 0~100 | 바로 | `reflect`가 묶음마다 제안하는 연결 수. 0이면 제한하지 않는다 |
| MEMENTO_LINK_SUGGEST_MIN_OVERLAP | 0.4 | 0~1 (소수) | 바로 | 키워드가 이 비율보다 적게 겹치면 제안하지 않는다 |
| MEMENTO_LINK_SUGGEST_MIN_MARGIN | 0 | 0~1 (소수) | 바로 | 1위와 2위 후보의 점수 차이가 이보다 작으면 제안하지 않는다. 0이면 보지 않는다 |
| MEMENTO_FEEDBACK_SAMPLING | true | true, false | 재시작 | 쓰기 응답에 직전 검색 결과를 평가해 달라는 안내(`feedback_sampled`)를 가끔 붙인다. 확률은 `MEMORY_CONFIG`의 `feedback.sampling`에 있다 |
| ENABLE_RECONSOLIDATION | false | true, false | 바로 | `true`이면 `tool_feedback` 평가와 모순 판정에 따라 기억 사이 링크의 강도를 바꾼다 |

## 검색과 세션 시작 기억

### 검색 범위와 순위

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_RECALL_OTHER_WORKSPACES | auto | auto, off | 바로 | 근거를 찾지 못하거나 일부만 찾았을 때(`no_evidence`, `partial`) 읽을 수 있는 다른 workspace도 찾는다. 최대 5건을 `other_workspaces`에 따로 돌려준다. `off`이면 요청에서 시킬 때만 찾는다 |
| MEMENTO_WORKSPACE_DECAY | true | true, false | 재시작 | 지금 workspace가 아닌 기억과 공통 기억의 순위를 낮춘다. 결과에서 빼지는 않는다 |
| MEMENTO_WORKSPACE_DECAY_PENALTY | 0.7 | 0~1 (소수) | 재시작 | 위에서 점수에 곱하는 배율. 낮을수록 지금 workspace의 기억이 앞에 온다 |
| MEMENTO_QUERY_PROFILE_ENABLED | true | true, false | 바로 | 정확한 이름을 찾는 질문이면 낱말 검색의 비중을, 뜻을 찾는 질문이면 의미 검색의 비중을 높인다 |
| MEMENTO_DIGEST | on | on, off | 바로 | 개수, 기간, 지금 상태, 선호를 묻는 질문에 정리 작업이 만들어 둔 요약을 `_meta.evidence.digests`로 함께 돌려준다. LLM을 부르지 않는다 |
| ENABLE_SPREADING_ACTIVATION | false | true, false | 바로 | `true`이면 `recall`의 `contextText`와 이어진 기억을 링크를 따라 함께 찾는다. 검색이 느려질 수 있다 |
| MEMENTO_QUALITY_EXCLUDE_KEY_IDS | (없음) | 쉼표 목록 | 재시작 | 관리자 화면의 검색 품질 집계에서 뺄 키 id. 부하 시험용 키를 뺄 때 쓴다. 검색 동작은 바뀌지 않는다 |

### 의미 검색

질문과 뜻이 비슷한 기억을 벡터로 찾는다. 벡터를 만드는 설정은 「임베딩」에 있다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_KEYWORD_SEMANTIC_FALLBACK | true | true, false | 재시작 | 키워드만 보낸 검색에서도 뜻이 비슷한 기억을 함께 찾는다 |
| MEMENTO_KEYWORD_FALLBACK_TIMEOUT_MS | 1500 | 100~60000 | 재시작 | 위 검색을 기다리는 시간(ms). 넘으면 키워드로 찾은 결과만 돌려준다 |
| MEMENTO_SEMANTIC_THRESHOLD_MODE | inner | inner, outer | 바로 | `inner`는 가까운 기억을 고르면서 유사도 기준을 적용한다. `outer`는 가까운 기억을 80개 넘게 먼저 고른 뒤 적용한다 |
| MEMENTO_RECALL_MIN_SIM_FLOOR | (없음) | 0~1 (소수) | 바로 | 자동으로 조절되는 유사도 기준이 이 값 아래로 내려가지 않게 한다. 관련 없는 기억이 많이 나오면 올린다(예: 0.45) |
| MEMENTO_RECALL_MIN_SIM_CEIL | (없음) | 0~1 (소수) | 바로 | 자동으로 조절되는 유사도 기준이 이 값 위로 올라가지 않게 한다. 찾을 기억이 빠지면 내린다(예: 0.40). 하한과 겹치면 하한이 먼저다 |
| MEMENTO_VECTOR_FORCE_INDEX | on | on, off | 바로 | DB가 전체 행을 읽지 않고 벡터 색인을 쓰게 한다. `off`이면 DB가 고른다 |
| MEMENTO_VECTOR_PREWARM_MINUTES | 10 | 0~1440 | 재시작 | 벡터 색인을 DB 메모리에 다시 올리는 간격(분). 다른 서비스와 DB를 함께 쓸 때 첫 검색이 느려지는 일을 막는다. `pg_prewarm` 확장이 없으면 꺼진다. 0이면 올리지 않는다 |

유사도 기준은 키, 질문 종류, 시간대별로 검색 결과 수를 보고 자동으로 조절된다. 처음부터 다시 배우게 하려면 `node scripts/reset-search-param-thresholds.js --execute`를 실행한다.

### 낱말 검색

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_LEXICAL_CHANNEL | on | on, off | 바로 | 본문에 나온 낱말이 질문과 맞는 기억도 검색 후보에 넣는다. `off`이면 저장할 때 낱말을 색인하지도 않는다 |
| MEMENTO_LEXICAL_TIMEOUT_MS | 120 | 10~10000 | 바로 | 본문 낱말 검색을 기다리는 시간(ms). 넘으면 그 요청에서만 뺀다. `memento_lexical_channel_skipped_total{reason="timeout"}`에 쌓인다 |
| MEMENTO_MORPHEME_TOKENIZER | local | local, llm | 재시작 | 본문과 질문을 낱말로 나누는 방법. `local`은 서버 안의 한국어, 영어, 중국어, 일본어 분석기를 쓴다. `llm`은 LLM에 맡긴다 |
| MEMENTO_ENABLE_KUROMOJI | true | true, false | 재시작 | `false`이면 일본어 분석기를 쓰지 않는다. 메모리를 약 269MB 덜 쓴다 |
| MEMENTO_GARU_BACKEND | wasm | wasm, native | 재시작 | 한국어 분석기를 실행하는 방식. `native`는 더 빠른 전용 모듈을 쓰고, 모듈이 없으면 `wasm`으로 돌아간다 |

낱말 색인 전에 저장한 기억은 `node scripts/backfill-content-tokens.mjs --confirm`으로 채운다. 채워진 정도는 `memento_lexical_tokens_coverage_ratio`와 `memento_lexical_tokens_missing`으로 본다. 공백 없이 200자 넘게 이어진 글은 낱말로 나누지 않는다. 이런 본문은 `memento_lexical_tokenize_skipped_total{reason="long_run"}`에 센다.

### 재정렬(리랭커)

검색 결과의 윗부분을 질문과 하나씩 비교해 다시 줄 세운다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_RERANKER_ENABLED | false | true, false | 재시작 | `true`이면 서버에 내장된 모델로 다시 정렬한다. CPU에서는 검색마다 0.4~0.6초가 더 걸린다 |
| RERANKER_MODEL | minilm | minilm, multilingual-small, bge-m3 | 재시작 | 내장 모델. `minilm`은 영어 전용이고 `multilingual-small`과 `bge-m3`는 여러 언어를 다룬다. 한국어를 쓰면 `multilingual-small`을 고른다 |
| RERANKER_WINDOW | 30 | 1~100 | 바로 | 다시 정렬할 윗부분의 결과 수. 시간은 이 수에 비례한다. 내장 `multilingual-small`은 정하지 않으면 10이다 |
| RERANKER_TOP_K | 15 | 1~100 | 바로 | 재정렬 점수로 앞에 놓는 결과 수. 나머지는 원래 순서로 뒤에 온다 |
| RERANKER_MIN_SCORE | 0 | 0~1 (소수) | 바로 | 재정렬 점수가 이보다 낮은 결과를 뺀다. 0이면 빼지 않는다 |
| RERANKER_URL | (없음) | URL | 재시작 | 외부 재정렬 서비스의 주소. 정하면 `MEMENTO_RERANKER_ENABLED`와 관계없이 이 서비스로 질문과 후보 본문을 보낸다 |
| RERANKER_TIMEOUT_MS | 5000 | 1~600000 | 재시작 | 외부 서비스의 답을 기다리는 시간(ms). 넘으면 원래 순서를 쓴다. 작업 스레드에서 도는 내장 모델에도 적용된다 |
| RERANKER_EXTERNAL_FALLBACK | skip | skip, inprocess | 재시작 | 외부 서비스가 3번 연속 실패했을 때. `skip`은 잠시 부르지 않고 원래 순서를 쓴다. `inprocess`는 내장 모델로 바꾼다 |
| RERANKER_EXTERNAL_COOLDOWN_MS | 60000 | 0~86400000 | 재시작 | `skip`일 때 외부 서비스를 쉬는 시간(ms). 지나면 한 번 다시 불러 본다 |

내장 `multilingual-small`을 켜면 한국어 시험 자료에서 정답이 첫 번째로 나온 비율이 87%에서 98%로 올랐다. `bge-m3`는 CPU에서 30건을 다시 정렬하는 데 몇 초가 걸리므로 GPU가 있는 외부 서비스에서 쓰는 편이 낫다.

### 예상 질문 색인

기억을 저장할 때 LLM으로 "이 기억을 찾을 만한 질문"을 만들어 함께 색인한다. 기억마다 LLM을 한 번 부르므로 비용이 든다. 외부로 보낼지는 「외부 전송 정책」을 따른다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_SYNTHETIC_QUERY_ENABLED | false | true, false | 재시작 | `true`이면 예상 질문을 만든다 |
| MEMENTO_SYNTHETIC_QUERY_SEARCH | true | true, false | 재시작 | 만들어 둔 예상 질문을 검색에 쓴다 |
| MEMENTO_DERIVED_FRESHNESS_ENFORCE | true | true, false | 재시작 | 본문을 고친 뒤 다시 만들지 않은 예상 질문은 검색에 쓰지 않는다 |
| MEMENTO_SYNTHETIC_QUERY_MIN_IMPORTANCE | 0.8 | 0~1 (소수) | 재시작 | 중요도가 이보다 낮은 기억은 예상 질문을 만들지 않는다 |
| MEMENTO_SYNTHETIC_QUERY_TYPES | error,procedure,decision | 쉼표 목록 | 재시작 | 예상 질문을 만들 기억 유형 |
| MEMENTO_SYNTHETIC_QUERY_RPM | 20 | 1 이상 | 재시작 | 1분에 부르는 LLM 횟수의 상한. `.env`에 0을 적으면 제한하지 않는다 |
| MEMENTO_SYNTHETIC_QUERY_BATCH | 5 | 1~1000 | 재시작 | 한 번에 처리하는 기억 수 |
| MEMENTO_SYNTHETIC_QUERY_BACKFILL | 20 | 1~1000 | 재시작 | 새 기억이 없을 때 예상 질문이 없는 옛 기억을 한 번에 처리하는 수 |
| MEMENTO_SYNTHETIC_QUERY_INTERVAL_MS | 5000 | 100~3600000 | 재시작 | 처리할 기억이 있는지 확인하는 간격(ms) |
| MEMENTO_SYNTHETIC_QUERY_TIMEOUT_MS | 20000 | 1000~600000 | 재시작 | LLM의 답을 기다리는 시간(ms). 넘으면 나중에 다시 시도한다 |
| MEMENTO_SYNTHETIC_QUERY_ADOPT | 5 | 1~100 | 재시작 | 예상 질문으로만 찾은 기억을 결과에 더하는 최대 수 |

### 긴 본문을 나눠 색인하기

긴 본문을 여러 구간으로 나누고 구간마다 벡터를 만든다. 긴 기억의 한 부분만 묻는 질문을 더 잘 찾는다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_SEGMENT_EMBEDDING_ENABLED | false | true, false | 재시작 | `true`이면 새로 저장하는 긴 기억을 구간으로 나눠 색인한다 |
| MEMENTO_SEGMENT_SEARCH | false | true, false | 재시작 | `true`이면 구간 벡터를 검색에 쓴다. 위 변수도 켜야 효과가 있다 |
| MEMENTO_SEGMENT_MIN_CHARS | 400 | 1 이상 | 재시작 | 본문이 이보다 길면 구간으로 나눈다 |
| MEMENTO_SEGMENT_DECAY | 0.95 | 0~1 (소수) | 재시작 | 구간 벡터로 찾은 기억의 유사도에 곱하는 값 |
| MEMENTO_SEGMENT_ADOPT | 10 | 1~100 | 재시작 | 구간 벡터로만 찾은 기억을 결과에 더하는 최대 수 |
| MEMENTO_SEGMENT_SEARCH_TIMEOUT_MS | 1500 | 1~60000 | 재시작 | 구간 검색을 기다리는 시간(ms). 넘으면 구간 검색 없이 답한다 |
| MEMENTO_SEGMENT_BATCH | 10 | 1~1000 | 재시작 | 한 번에 처리하는 기억 수 |
| MEMENTO_SEGMENT_CONCURRENCY | 4 | 1~32 | 재시작 | 구간 벡터를 동시에 만드는 기억 수 |
| MEMENTO_SEGMENT_RPM | 600 | 1 이상 | 재시작 | 1분에 벡터를 만드는 구간 수의 상한 |
| MEMENTO_SEGMENT_INTERVAL_MS | 3000 | 100~3600000 | 재시작 | 처리할 기억이 있는지 확인하는 간격(ms) |
| MEMENTO_SEGMENT_RECOVERY_MS | 600000 | 1000~86400000 | 재시작 | 색인에서 빠진 기억을 다시 찾는 간격(ms) |

먼저 색인을 켜고, 이미 저장된 긴 기억을 `node scripts/backfill-fragment-segments.js --apply`로 채운 뒤 검색을 켠다.

### 세션 시작 때 넣는 기억

`context`가 돌려주는 기억을 고르는 방법이다. 앵커 예산은 「앵커」에 있다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_CONTEXT_ANCHOR_LIMIT | 20 | 1~30 | 재시작 | 세션 시작 때 넣는 앵커의 최대 수. 앵커는 `tokenBudget`이 모자라도 빠지지 않는다 |
| MEMENTO_CONTEXT_WORKSPACE_ANCHOR_RESERVE | 10 | 0~30 | 재시작 | 위 앵커 가운데 지금 workspace의 앵커를 먼저 넣는 자리 수. 정하지 않으면 앵커 최대 수의 절반이고 10을 넘지 않는다. `MEMENTO_CONTEXT_ANCHOR_LIMIT`보다 크게 적으면 서버가 뜨지 않는다 |
| MEMENTO_CONTEXT_ANNOTATE | on | on, off | 바로 | 기억마다 저장한 날짜와 확인 상태를 ` (YYYY-MM-DD, verified)`처럼 붙인다. 날짜는 UTC 기준이다. 붙인 글자도 토큰을 쓰므로 들어가는 기억이 조금 줄 수 있다 |
| MEMENTO_LESSON_INDEX | on | off, on, ab | 바로 | 같은 workspace에서 얻은 교훈의 제목을 `[LESSON INDEX]`에 보여 준다. 본문은 id로 찾아 읽는다. `ab`는 세션을 둘로 나눠 한쪽에만 보여 주고 `lessonIndexArm`에 어느 쪽인지 적는다 |
| MEMENTO_LESSON_INDEX_LIMIT | 8 | 1~30 | 재시작 | 보여 주는 교훈의 최대 수 |
| MEMENTO_USE_SIGNAL | shadow | off, shadow, on | 바로 | 에이전트가 실제로 썼다고 알린 기억을 먼저 넣는다. `shadow`는 넣는 순서를 바꾸지 않고 차이만 `memento_context_shadow_diff`에 남긴다. `off`는 쓴 기록도 남기지 않는다 |
| MEMENTO_CONTEXT_SHADOW_RATE | 0.1 | 0~1 (소수) | 재시작 | 다른 선택 방식(`ema_off`, `use_signal`, `no_boost`)과의 차이를 `memento_context_shadow_diff{comparison}`에 남길 요청의 비율. 넣는 기억은 바뀌지 않는다. 0이면 비교하지 않는다 |

## 정리와 보존

서버는 정해진 간격마다 중복을 합치고 만료된 기억을 지우고 긴 기억을 나눈다. 이 작업을 정리(consolidate)라고 부른다. 정리로 바뀐 내용은 관리자 화면에서 주기 단위로 되돌릴 수 있다.

### 자동 정리

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_RETENTION_MODE | auto | auto, manual | 바로 | `manual`이면 기억을 스스로 지우거나 닫지 않는다. 순위 점수를 내리는 일, `forget`, 관리자가 정한 보존 기간은 그대로 동작한다 |
| MEMENTO_RETENTION_AUTO_AFTER | (없음) | ISO 8601 시각 | 바로 | 이 시각 전에는 `auto`여도 `manual`로 동작한다. 잘못 적으면 `manual`로 동작한다 |
| MEMENTO_RETENTION_PROTECT_PART_OF | true | true, false | 바로 | 아직 쓰고 있는 묶음(`part_of`)에 든 기억은 지우거나 합치지 않는다. 묶음의 일부만 사라져 앞뒤 맥락을 모르게 되는 일을 막는다 |
| CONSOLIDATE_INTERVAL_MS | 28800000 | 60000~604800000 | 재시작 | 정리하는 간격(ms). 기본값은 8시간이다 |
| MEMENTO_CONSOLIDATE_GATE_MODE | any | off, any, all | 재시작 | 정리할 일이 쌓였을 때만 정리할지 정한다. `any`는 새 기억, 새 링크, 해결하지 않은 사례 가운데 하나라도 기준에 이르면, `all`은 모두 기준에 이르면 정리한다. `off`는 매번 정리한다 |
| MEMENTO_TRASH_RETENTION_DAYS | 30 | 1~3650 | 바로 | 휴지통에 넣은 기억을 완전히 지울 때까지의 날 수. 바꾼 값은 그 뒤에 넣는 기억부터 적용된다. 보류함의 기억은 자동으로 지우지 않는다 |

`manual`을 `auto`로 되돌리면 그동안 쌓인 정리 대상을 한꺼번에 처리한다. 먼저 `MEMENTO_RETENTION_AUTO_AFTER`에 시작할 시각을 적고 `anchormind retention preview`로 지워질 기억을 확인한다. 키나 workspace 하나만 멈추려면 관리자 화면의 키 상세에 있는 **Cleanup Settings**나 `anchormind retention set`을 쓴다. 전체, 키, workspace 가운데 하나라도 `manual`이면 정리하지 않는다.

### 만료된 기억 지우기

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_GC_THROUGHPUT | on | on, off | 바로 | 아래 두 한도까지 나눠서 지운다. `off`이면 정리할 때마다 50건만 지운다 |
| MEMENTO_GC_MAX_DELETE_PER_CYCLE | 4000 | 100~100000 | 바로 | 정리 한 번에 지우는 최대 수 |
| MEMENTO_GC_TIME_BUDGET_MS | 60000 | 1000~600000 | 바로 | 정리 한 번에서 지우는 데 쓰는 시간(ms). 시작한 100건은 끝까지 지우므로 조금 넘을 수 있다 |

지우지 못하고 남은 수는 `memento_gc_backlog`에 나온다. 계속 늘면 `MEMENTO_GC_MAX_DELETE_PER_CYCLE`을 올린다.

### 중복 합치기

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| DEDUP_BATCH_SIZE | 100 | 1~10000 | 재시작 | 뜻이 같은 기억을 찾을 때 한 번에 비교하는 수 |
| DEDUP_MIN_FRAGMENTS | 5 | 2~10000 | 재시작 | 한 주제의 기억이 이보다 적으면 비교하지 않는다 |
| DEDUP_TIME_BUDGET_MS | 1200000 | 60000~86400000 | 재시작 | 정리 한 번에서 중복 비교에 쓰는 시간(ms). 넘으면 남은 주제는 다음에 본다 |
| MEMENTO_DEDUP_SKIP_UNCHANGED | true | true, false | 재시작 | 지난번에 비교했고 그대로인 묶음은 건너뛴다. 서버를 다시 시작하면 모두 한 번 비교한다 |
| MEMENTO_CONSOLIDATE_DETECT_CONTRADICT | true | true, false | 재시작 | 내용이 서로 반대인 기억을 찾아 표시한다 |

합치기 전에 숫자, 이름, 경로, 버전이 남는 기억에도 있는지 확인한다. `max_connections 200`과 `max_connections 500`처럼 값만 다른 문장은 유사도가 매우 높아서 유사도만으로는 가를 수 없기 때문이다. 합친 수는 `memento_consolidate_gate_allowed_total`, 막은 수는 `memento_consolidate_gate_blocked_total`에 쌓인다. 막은 이유(`reason`)는 `distinctive_token_loss`(값이나 이름이 사라짐), `survivor_shorter`(남는 쪽이 훨씬 짧음), `cosine_below_floor`(유사도가 낮음) 가운데 하나다.

### 긴 기억 나누기

300자를 넘는 기억을 LLM으로 여러 개로 나눈다. 원본은 닫고 이력에 남긴다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_CONSOLIDATE_SPLIT_LONG | true | true, false | 재시작 | `false`이면 나누지 않는다 |
| MEMENTO_SPLIT_SUBJECT_GATE | true | true, false | 재시작 | 원문의 주어가 하나도 없는 조각은 저장하지 않는다 |
| MEMENTO_SPLIT_MODALITY_GATE | true | true, false | 재시작 | 원문에 없던 예정, 추측, 의무 표현이 생긴 조각은 저장하지 않는다 |
| MEMENTO_SPLIT_RETRY_BACKOFF | true | true, false | 재시작 | 계속 실패하는 기억은 24시간, 72시간, 7일로 간격을 늘려 다시 시도하고 새 기억을 먼저 나눈다. `false`이면 늘 24시간 뒤에 다시 시도한다 |

나누지 않은 이유는 `memento_consolidate_split_skipped_total{reason}`에 쌓인다. 이유별 뜻과 LLM 고르는 법은 [operations/llm-providers.md](operations/llm-providers.md)에 있다.

### 오래된 기억 합치기

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_CONSOLIDATE_COMPRESS_OLD | false | true, false | 재시작 | `true`이면 오래 쓰지 않은 비슷한 기억을 LLM으로 하나로 합친다 |
| COMPRESS_AGE_DAYS | 30 | 1~3650 | 재시작 | 이 날 수 동안 쓰지 않은 기억만 합친다 |
| COMPRESS_MIN_GROUP | 3 | 2~1000 | 재시작 | 비슷한 기억이 이보다 적으면 합치지 않는다 |

### 점수와 교훈

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_EMA_DECAY | on | on, off | 바로 | 오래 쓰지 않은 기억의 활성도를 내려 검색과 세션 시작 때 앞자리를 차지하지 않게 한다. 30일 넘게 쓰지 않으면 절반으로, 60일을 넘으면 0으로 내린다 |
| MEMENTO_DECAY_MIN_DELTA | 0.01 | 0~1 (소수) | 바로 | 중요도 변화가 이보다 작으면 DB에 다시 쓰지 않는다. 0이면 모두 쓴다 |
| MEMENTO_UTILITY_MIN_DELTA | 0.01 | 0~1 (소수) | 바로 | 활용 점수 변화가 이보다 작으면 DB에 다시 쓰지 않는다. 0이면 모두 쓴다 |
| MEMENTO_SCORE_UPDATE_BATCH | 200 | 0~10000 | 바로 | 점수를 한 번에 고치는 기억 수. 0이면 나누지 않고 한꺼번에 고치며 위 두 변수도 쓰지 않는다 |
| MEMENTO_SESSION_LESSONS | off | on, off | 바로 | `on`이면 최근 24시간의 사례 기록을 LLM에 보내 교훈을 제안받는다. 제안은 모두 검토 대기에 들어가므로 `MEMENTO_REVIEW_QUEUE`도 켜져 있어야 한다 |

`MEMENTO_SESSION_LESSONS`는 기본으로 로컬 LLM만 쓴다. 외부 LLM을 쓰려면 키나 workspace의 외부 전송 정책에 `"local_only": false`를 적는다.

## LLM

모순 판정, 자동 정리(reflect), 긴 기억 나누기, 예상 질문 만들기에 LLM을 쓴다. 쓸 수 있는 LLM이 없으면 이 작업을 건너뛰거나 규칙으로 처리하고, 저장과 검색은 그대로 된다. 제공자별 설정 방법은 [operations/llm-providers.md](operations/llm-providers.md)에 있다.

### 제공자

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| LLM_PRIMARY | gemini-cli | 제공자 이름 | 재시작 | 먼저 부르는 제공자 |
| LLM_FALLBACKS | (없음) | JSON 배열 | 재시작 | 앞의 제공자가 답하지 않으면 차례로 부르는 목록. API 키와 모델도 여기에 적는다 |
| MEMENTO_SPLIT_LLM_PRIMARY | (없음) | 제공자 이름 | 바로 | 긴 기억을 나눌 때 먼저 부르는 제공자. 비우면 `LLM_PRIMARY`를 쓴다 |
| MEMENTO_SPLIT_LLM_FALLBACKS | (없음) | JSON 배열 | 바로 | 긴 기억을 나눌 때 쓰는 예비 목록. 비우면 `LLM_FALLBACKS`를 쓴다 |

`LLM_FALLBACKS`의 항목에는 `provider`, `apiKey`, `model`, `baseUrl`, `timeoutMs`, `extraHeaders`를 적는다. `LLM_PRIMARY`와 같은 제공자가 목록에 있으면 그 항목의 키와 모델을 쓴다. `OPENAI_API_KEY`처럼 제공자 이름이 붙은 환경 변수는 LLM에 쓰지 않는다.

```env
LLM_PRIMARY=ollama
LLM_FALLBACKS=[{"provider":"ollama","baseUrl":"http://localhost:11434","model":"<모델 이름>"},{"provider":"codex-cli","timeoutMs":40000}]
```

| 종류 | 이름 | 필요한 것 |
|-|-|-|
| CLI | gemini-cli, agy-cli, codex-cli, copilot-cli, qwen-cli, opencode-cli | 서버를 실행하는 계정에서 CLI를 설치하고 로그인한다 |
| API | anthropic, openai, gemini, groq, openrouter, xai, deepseek, mistral, cohere, zai | `apiKey`와 `model` |
| 직접 운영하는 서버 | ollama, vllm | `baseUrl`과 `model` |

설치되지 않았거나 필요한 값이 빠진 제공자는 건너뛴다. 서비스로 실행하면 셸 설정을 읽지 않으므로 CLI가 있는 폴더를 서비스의 `PATH`에 넣는다. macOS launchd는 plist의 `PATH`에 적는다.

| 변수 | 기본값 | 설명 |
|-|-|-|
| MEMENTO_LLM_CLI_TOOL_APPROVAL | none | `none`은 CLI를 빈 임시 폴더에서 실행하고 파일과 셸 도구를 막는다. `all`은 서버 폴더에서 도구를 승인한 채 실행한다. 기억에 든 문장이 CLI를 시켜 서버 파일을 건드릴 수 있으므로 꼭 필요할 때만 쓴다 |
| MEMENTO_LLM_CLI_ENV_PASSTHROUGH | (없음) | CLI에 더 넘길 환경 변수의 이름(쉼표로 나눈다). 정하지 않으면 `PATH`, `HOME`, 프록시, 인증서 같은 기본 변수와 그 CLI의 인증 변수만 넘긴다 |

### 시간과 실패

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| LLM_PROVIDER_TIMEOUT_MS | 60000 | 1000~1800000 | 재시작 | 제공자 하나를 기다리는 시간(ms). 직접 적으면 작업마다 다르게 정해 둔 시간 대신 이 값을 쓴다 |
| LLM_CHAIN_TIMEOUT_MS | 0 | 0~3600000 | 재시작 | 예비 제공자까지 모두 합쳐 기다리는 시간(ms). 0이면 제한하지 않는다 |
| LLM_CB_FAILURE_THRESHOLD | 5 | 1 이상 | 재시작 | 이만큼 실패한 제공자를 잠시 부르지 않는다. 성공하면 다시 0부터 센다 |
| LLM_CB_FAILURE_WINDOW_MS | 60000 | 1~86400000 | 재시작 | 이 시간(ms) 안의 실패만 센다 |
| LLM_CB_OPEN_DURATION_MS | 60000 | 0~86400000 | 재시작 | 실패한 제공자를 부르지 않는 시간(ms) |
| LLM_CB_AUTH_OPEN_MS | 3600000 | 0~604800000 | 재시작 | 키가 틀렸거나 잔액이 없는 제공자(401, 402, 403)를 부르지 않는 시간(ms). 0이면 일반 실패와 같이 센다 |

### 호출 수와 토큰

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| LLM_CONCURRENCY_ENABLED | true | true, false | 재시작 | 제공자마다 동시에 부르는 수를 제한한다 |
| LLM_CONCURRENCY | (없음) | JSON | 재시작 | 제공자별 동시 호출 수. 예: `{"ollama": 4, "codex-cli": 2}`. 적지 않으면 ollama 16, CLI 1, 그 밖은 10이다 |
| LLM_CONCURRENCY_WAIT_MS | 30000 | 0~600000 | 재시작 | 차례를 기다리는 시간(ms). 넘으면 다음 제공자를 부른다 |
| LLM_TOKEN_BUDGET_INPUT | (없음) | 0 이상 | 재시작 | 정한 기간에 LLM으로 보낼 수 있는 토큰 수. 다 쓰면 다음 기간까지 LLM을 부르지 않는다. 비우면 제한하지 않는다 |
| LLM_TOKEN_BUDGET_OUTPUT | (없음) | 0 이상 | 재시작 | 정한 기간에 LLM에서 받을 수 있는 토큰 수. 비우면 제한하지 않는다 |
| LLM_TOKEN_BUDGET_WINDOW_SEC | 86400 | 1 이상 | 재시작 | 토큰을 세는 기간(초). 86400이면 여러 서버가 한도를 함께 쓰고, 다른 값이면 서버마다 따로 센다 |

`LLM_CONCURRENCY`의 이름에는 제공자 이름이나 `제공자|주소|모델`을 쓴다. 뒤의 형식은 같은 제공자의 특정 모델만 제한할 때 쓴다.

### 외부 전송 정책

기억 본문을 외부 LLM으로 보내기 전에 비밀값을 가리고, 키마다 정한 제공자에게만 보낸다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_EGRESS_POLICY | on | on, off | 바로 | `off`이면 비밀값을 가리지 않고, 키의 정책과 관계없이 설정한 제공자로 모두 보낸다. 전송 기록과 지표도 남지 않는다 |
| MEMENTO_EGRESS_UNKNOWN_KEY | configured | configured, local_only | 바로 | 어느 키의 기억인지 알 수 없는 작업. `configured`는 아래 기본값을 따르고, `local_only`는 로컬 제공자만 쓴다 |
| MEMENTO_EGRESS_LOCAL_HOSTS | (없음) | 쉼표 목록 | 재시작 | 외부로 보지 않을 서버 이름. 같은 망에 있는 Ollama 서버 같은 것을 적는다. 포트와 `http://`는 적지 않고, IPv6는 `[fd00::1]`처럼 대괄호로 감싼다 |

**로컬과 외부의 구분.** `localhost`, `127.0.0.0/8`, `::1`과 `MEMENTO_EGRESS_LOCAL_HOSTS`에 적은 서버는 로컬이다. 나머지 주소와 모든 CLI 제공자는 외부다. 로컬 주소의 중계 서버가 외부로 다시 보내는 구성도 로컬로 보므로 주의한다.

**정책을 정하지 않았을 때.** 작업마다 기본값이 다르다.

| 작업(`stage`) | 정책이 없으면 |
|-|-|
| `contradiction`(모순 판정), `auto_reflect`(자동 정리), `evaluate`(품질 평가), `split`(긴 기억 나누기), `synthetic_query`(예상 질문), `morpheme`(낱말 나누기) | 설정한 제공자를 모두 쓴다 |
| `session_lessons`(교훈 제안)와 그 밖의 작업 | 로컬 제공자만 쓴다 |

**키마다 정하기.** 키의 `egress_policy`에 적는다. `PATCH /v1/internal/model/nothing/keys/:id/policy`로 바꾸고 늦어도 약 30초 안에 적용된다.

```json
{
  "local_only": false,
  "approved_providers": ["codex-cli", "ollama"],
  "workspaces": { "private-notes": { "local_only": true } }
}
```

| 필드 | 뜻 |
|-|-|
| `local_only` | `true`이면 로컬 제공자만 쓴다. `false`이면 기본이 로컬인 작업도 외부로 보낼 수 있다 |
| `approved_providers` | 쓸 수 있는 외부 제공자. 최대 32개. 적지 않으면 설정한 제공자를 모두 쓸 수 있다 |
| `workspaces` | workspace마다 다르게 정한다. 키의 값보다 먼저다 |

쓸 수 있는 제공자가 남지 않거나 정책을 읽지 못하면 그 작업을 건너뛴다. 로컬 제공자가 실패해도 외부로 대신 보내지 않는다.

이 정책은 LLM 호출에만 적용된다. 임베딩(`EMBEDDING_BASE_URL`), 재정렬(`RERANKER_URL`), 외부 모순 판정(`NLI_SERVICE_URL`)은 설정한 주소로 그대로 보낸다.

**기록과 지표.** 외부로 보낼 때마다 키, 제공자, 작업, 크기, 가린 규칙 수를 감사 기록에 남기고 본문은 남기지 않는다. 기록에 실패하면 보내지 않고 다음 제공자로 넘어간다. `MEMENTO_OUTBOX=off`이면 기록 없이 보내고 `sent_unaudited`로 센다.

| 지표 | 뜻 |
|-|-|
| `memento_llm_egress_calls_total{stage,provider,provider_class,outcome}` | 보내거나 막은 횟수. `outcome`은 `sent`, `sent_unaudited`, `denied`, `audit_failed` |
| `memento_llm_egress_bytes_total{stage,provider_class}` | 보낸 바이트 |
| `memento_llm_egress_skipped_total{stage,reason}` | 건너뛴 작업. `reason`은 `local_only`, `not_approved`, `policy_unavailable`, `policy_invalid` |
| `memento_llm_egress_masked_total{stage}` | 보내기 전에 가린 비밀값의 종류 수 |

## 임베딩

검색에 쓰는 벡터를 만드는 설정이다. 제공자를 고르는 법, 로컬 모델, 모델을 바꾸는 순서는 [embedding.md](embedding.md)에 있다. 제공자, 모델, 차원, 저장 형식은 이미 저장한 벡터와 맞아야 하므로 이 변수만 바꾸고 다시 시작하지 않는다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| EMBEDDING_PROVIDER | openai | openai, gemini, ollama, localai, cloudflare, transformers, custom | 재시작 | 벡터를 만드는 곳 |
| EMBEDDING_MODEL | 제공자 기본 모델 | 문자열 | 재시작 | 벡터를 만드는 모델 |
| EMBEDDING_DIMENSIONS | 모델의 차원 | 1 이상 | 재시작 | 벡터의 길이. DB 열의 길이와 다르면 서버가 뜨지 않는다 |
| EMBEDDING_STORAGE | vector | vector, halfvec | 재시작 | 벡터를 저장하는 형식. `halfvec`은 공간을 절반쯤 쓴다. 2,000차원을 넘으면 늘 `halfvec`이다 |
| EMBEDDING_SUPPORTS_DIMS_PARAM | 제공자 기본값 | true, false | 재시작 | 요청에 차원 수를 함께 보낼지 정한다. OpenAI만 기본으로 보낸다 |
| EMBEDDING_API_KEY | (없음) | 문자열 | 재시작 | 임베딩 서비스의 키. 비우면 아래 제공자별 키를 쓴다 |
| OPENAI_API_KEY | (없음) | 문자열 | 재시작 | OpenAI로 벡터를 만들 때 쓰는 키 |
| GEMINI_API_KEY | (없음) | 문자열 | 재시작 | Gemini로 벡터를 만들 때 쓰는 키 |
| CF_API_TOKEN | (없음) | 문자열 | 재시작 | Cloudflare로 벡터를 만들 때 쓰는 토큰 |
| CLOUDFLARE_API_TOKEN | (없음) | 문자열 | 재시작 | `CF_API_TOKEN`의 다른 이름 |
| CF_ACCOUNT_ID | (없음) | 문자열 | 재시작 | Cloudflare 계정 ID. Cloudflare를 쓰면 필요하다 |
| CLOUDFLARE_ACCOUNT_ID | (없음) | 문자열 | 재시작 | `CF_ACCOUNT_ID`의 다른 이름 |
| EMBEDDING_BASE_URL | 제공자 기본 주소 | URL | 재시작 | 임베딩 서비스의 주소. 저장하는 본문과 검색어가 이 주소로 간다 |
| EMBEDDING_TIMEOUT_MS | 8000 | 1~600000 | 재시작 | 요청 하나를 기다리는 시간(ms) |
| EMBEDDING_MAX_RETRIES | 0 | 0~10 | 재시작 | 실패한 요청을 다시 보내는 횟수 |
| EMBEDDING_CONCURRENCY | 6 | 1~1000 | 재시작 | 동시에 보내는 요청 수. 검색과 색인이 함께 쓴다 |
| EMBEDDING_SEM_WAIT_MS | 3000 | 0~600000 | 재시작 | 차례를 기다리는 시간(ms). 넘으면 그 요청을 포기한다. `mcp_embedding_semaphore_wait_exceeded_total`에 쌓인다 |
| MEMENTO_EMBEDDING_MEMORY_CACHE_SIZE | 512 | 0~100000 | 바로 | 검색어의 벡터를 메모리에 두는 수. 같은 검색을 다시 할 때 빨라진다. 1,024차원 벡터 하나가 약 4KB다. 0이면 두지 않는다 |
| MEMENTO_EMBEDDING_WORKER_BATCH | 32 | 1~200 | 재시작 | 저장한 기억의 벡터를 한 번에 만드는 수 |
| MEMENTO_EMBEDDING_WORKER_INTERVAL_MS | 5000 | 100~600000 | 재시작 | 벡터를 만들 기억이 있는지 확인하는 간격(ms) |
| MEMENTO_EMBEDDING_WORKER_IDLE_ONLY_DELAY | true | true, false | 재시작 | 만들 벡터가 남아 있으면 간격을 기다리지 않고 이어서 처리한다 |

### 서버 안에서 도는 모델

로컬 임베딩, 내장 재정렬, 내장 모순 판정(NLI)은 `@huggingface/transformers`가 설치되어 있어야 동작한다. 없으면 기동 로그에 설치 명령을 알리고 그 기능만 끈다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_MODEL_WORKER | on | on, off | 재시작 | 모델을 별도 스레드에서 돌려 다른 요청이 밀리지 않게 한다 |
| MEMENTO_MODEL_THREADS | 4 | 1~256 | 재시작 | 모델 하나가 쓰는 CPU 스레드 수. 코어가 많다고 크게 올리면 오히려 느려질 수 있다 |
| NLI_SERVICE_URL | (없음) | URL | 재시작 | 두 기억이 서로 어긋나는지 판정하는 외부 서비스의 주소. 비우면 내장 모델을 쓴다. 외부 서비스가 실패하는 동안에도 내장 모델을 쓴다 |
| NLI_TIMEOUT_MS | 5000 | 1~600000 | 재시작 | 판정 하나를 기다리는 시간(ms). 넘으면 건너뛴다 |
| MEMENTO_TOKEN_COUNTER | js | js, native | 재시작 | 토큰 수를 세는 방식. `native`는 더 빠른 전용 모듈을 쓰고, 모듈이 없으면 `js`로 돌아간다 |

| 변수 | 기본값 | 설명 |
|-|-|-|
| MEMENTO_MODEL_CACHE_DIR | (없음) | 받은 모델 파일을 두는 폴더. 비우면 `$XDG_CACHE_HOME/anchormind/models`에 둔다. `XDG_CACHE_HOME`이 없으면 `~/.cache`를 쓴다. `node_modules` 안에 이미 받은 파일이 있으면 그것을 쓴다 |

## PostgreSQL

`POSTGRES_HOST` 대신 `DB_HOST`처럼 `DB_`로 시작하는 이름도 쓸 수 있다. 둘 다 있으면 `POSTGRES_`가 먼저다.

| 변수 | 기본값 | 설명 |
|-|-|-|
| POSTGRES_HOST, DB_HOST | (없음) | DB 서버의 주소 |
| POSTGRES_PORT, DB_PORT | 5432 | DB 서버의 포트 |
| POSTGRES_DB, DB_NAME | (없음) | 데이터베이스 이름 |
| POSTGRES_USER, DB_USER | (없음) | 접속 계정 |
| POSTGRES_PASSWORD, DB_PASSWORD | (없음) | 접속 비밀번호 |
| PGSSLMODE | (없음) | 비우거나 `disable`이면 암호화하지 않는다. `require`, `prefer`, `verify-ca`, `verify-full`은 암호화하고 인증서도 확인한다. `no-verify`는 암호화만 한다 |
| PGVECTOR_SCHEMA | (없음) | pgvector 확장이 설치된 스키마. 비우면 서버가 찾는다 |
| DATABASE_URL | (없음) | 마이그레이션과 일부 작업 스크립트가 쓰는 접속 주소. 서버는 쓰지 않는다. 비우면 마이그레이션과 `anchormind` 명령은 `POSTGRES_*` 값으로 만들어 쓴다 |
| MEMENTO_DB_OWNER_URL | (없음) | 표를 소유한 계정의 접속 주소. 서버가 소유자가 아닌 계정으로 접속할 때 마이그레이션과 임베딩 열 변경에 쓴다 |
| MEMENTO_DB_REQUIRE_RLS | false | `true`이면 행 수준 보안이 제대로 걸려 있는지 확인하고, 아니면 종료 코드 78로 끝낸다. 적용 순서는 [operations/row-level-security.md](operations/row-level-security.md)에 있다 |
| BATCH_DATABASE_URL | (없음) | 한꺼번에 저장하는 작업만 다른 접속 주소로 보낸다. 비우면 위의 접속 정보를 쓴다. 연결 수는 `DB_MAX_CONNECTIONS`의 30%(최소 2)다 |

사설 인증 기관의 인증서를 쓰면 Node.js의 `NODE_EXTRA_CA_CERTS`에 그 파일을 적는다. `BATCH_DATABASE_URL` 안에 적은 `sslmode`는 `PGSSLMODE`보다 먼저다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| DB_MAX_CONNECTIONS | 20 | 2~1000 | 재시작 | 서버가 동시에 여는 연결의 최대 수. PostgreSQL의 `max_connections`보다 충분히 작게 둔다 |
| DB_MIN_CONNECTIONS | 2 | 0~999 | 재시작 | 쓰지 않을 때도 열어 두는 연결 수. `DB_MAX_CONNECTIONS`보다 작아야 한다 |
| DB_IDLE_TIMEOUT_MS | 30000 | 0~86400000 | 재시작 | 이 시간(ms) 동안 쓰지 않은 연결을 닫는다 |
| DB_CONN_TIMEOUT_MS | 10000 | 0~600000 | 재시작 | 새 연결을 기다리는 시간(ms). 0이면 계속 기다린다 |
| DB_STATEMENT_TIMEOUT_MS | 30000 | 0~3600000 | 바로 | 이용자 요청의 질의 하나가 이 시간(ms)을 넘으면 멈춘다. 정리와 관리 작업에는 적용하지 않는다. 0이면 제한하지 않는다 |
| DB_BACKGROUND_MAX_CONNECTIONS | DB_MAX_CONNECTIONS의 40% | 1~1000 | 재시작 | 정리와 색인 작업이 동시에 쓰는 연결의 최대 수. 이 작업들이 연결을 모두 차지해 이용자 요청이 밀리는 일을 막는다 |
| DB_BACKGROUND_WAIT_MAX_MS | 120000 | 1~3600000 | 재시작 | 정리와 색인 작업이 연결을 기다리는 시간(ms). 넘으면 다음 차례에 다시 한다 |

## Redis와 캐시

Redis는 없어도 된다. 켜면 키워드 검색이 빨라지고, 서버를 다시 시작해도 세션이 이어지며, 여러 서버가 세션과 키 변경을 함께 안다.

| 변수 | 기본값 | 설명 |
|-|-|-|
| REDIS_ENABLED | false | Redis를 쓴다 |
| REDIS_HOST | localhost | Redis 서버의 주소 |
| REDIS_PORT | 6379 | Redis 서버의 포트 |
| REDIS_PASSWORD | (없음) | Redis 비밀번호 |
| REDIS_DB | 0 | Redis 데이터베이스 번호 |
| REDIS_SENTINEL_ENABLED | false | Sentinel로 접속한다. `REDIS_HOST` 대신 아래 두 변수를 쓴다 |
| REDIS_MASTER_NAME | mymaster | Sentinel이 관리하는 마스터의 이름 |
| REDIS_SENTINELS | localhost:26379, localhost:26380, localhost:26381 | Sentinel 서버 목록(`주소:포트`) |

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_REDIS_SESSION_FAIL_CLOSED | false | true, false | 재시작 | Redis에 세션을 저장하지 못했을 때 `true`이면 요청을 실패로 처리한다. `false`이면 메모리에 두고 계속한다 |
| CACHE_ENABLED | REDIS_ENABLED와 같음 | true, false | 재시작 | 질의 결과를 Redis에 두고 다시 쓴다. `REDIS_ENABLED=true`이면 늘 켜진다 |
| CACHE_SESSION_TTL | SESSION_TTL_MINUTES × 60 | 0 이상 | 재시작 | 세션을 Redis에 두는 시간(초) |

## 배경 작업 대기열(outbox)

감사 기록과 훅으로 받은 요약처럼 나중에 처리해도 되는 일은 DB 표 `agent_memory.outbox_events`에 넣고 차례로 처리한다. 서버가 중간에 멈춰도 다시 처리한다. 그래서 같은 일이 두 번 전달될 수 있다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_OUTBOX | on | on, off | 재시작 | `off`이면 대기열에 넣지 않는다. 그동안 생긴 감사 기록은 DB에 남지 않고 나중에도 되살릴 수 없다. 훅의 요약 요청은 503으로 답한다 |
| MEMENTO_OUTBOX_WORKER | on | on, off | 재시작 | 이 서버가 대기열을 처리할지 정한다. 서버가 여러 대면 일부에서만 켜도 되지만 모두 끄면 처리되지 않고 쌓인다 |
| MEMENTO_OUTBOX_MAX_ATTEMPTS | 12 | 1~100 | 바로 | 이만큼 실패하면 실패로 옮기고(dead-letter) 다시 시도하지 않는다 |
| MEMENTO_OUTBOX_RETENTION_DAYS | 7 | 1~3650 | 바로 | 끝난 작업의 기록을 이 날 수가 지나면 지운다. 실패한 작업은 자동으로 지우지 않는다 |
| MEMENTO_OUTBOX_UNHANDLED_DAYS | 7 | 1~3650 | 바로 | 처리할 서버가 없는 작업을 이 날 수가 지나면 실패(`no_handler`)로 옮긴다 |

실패한 작업은 원인을 고친 뒤 다시 대기로 돌린다.

```sql
UPDATE agent_memory.outbox_events
   SET dead_at = NULL, attempts = 0, available_at = now(), last_error = NULL
 WHERE dead_at IS NOT NULL AND topic = '<topic>';
```

버릴 작업은 id로 지운다. 감사 기록(`audit.record`)처럼 남겨야 하는 것은 지우기 전에 내보내 둔다.

```sql
DELETE FROM agent_memory.outbox_events
 WHERE dead_at IS NOT NULL AND id IN (<id>, ...);
```

| 지표 | 뜻 |
|-|-|
| `memento_outbox_pending`, `memento_outbox_dead_letter` | 대기 중인 수와 실패한 수 |
| `memento_outbox_lag_seconds` | 처리할 때가 지난 작업 가운데 가장 오래된 것이 밀린 시간 |
| `memento_outbox_stats_updated_seconds` | 위 값을 마지막으로 센 시각 |
| `memento_outbox_enqueued_total`, `memento_outbox_processed_total`, `memento_outbox_failed_total`, `memento_outbox_dead_letter_total` | 넣은 수, 처리한 수, 실패한 횟수, 실패로 옮긴 수. `topic`별로 센다 |
| `memento_outbox_delivery_seconds{topic}` | 처리할 때부터 끝날 때까지 걸린 시간 |
| `memento_outbox_lease_lost_total` | 처리가 늦어 다른 서버가 이어받은 횟수 |
| `memento_outbox_unhandled_total`, `memento_outbox_cleaned_total` | `no_handler`로 옮긴 수와 보관 기간이 지나 지운 수 |

## 훅

Claude Code와 Codex가 세션을 시작하고 끝낼 때 부르는 `POST /hooks/{client}/{event}`를 연다. 설치 방법, 응답 코드, workspace를 정하는 규칙은 [getting-started/hooks.md](getting-started/hooks.md)에 있다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_HOOK_ENDPOINTS | on | on, off | 바로 | `off`이면 `/hooks/` 아래 요청에 404로 답한다. 이미 받은 요약은 계속 처리한다 |

훅의 요청 한도는 `RATE_LIMIT_PER_KEY`와 `RATE_LIMIT_PER_IP`를 따르고 `/mcp`와 따로 센다.

보통은 `anchormind hook`이 요청 본문을 만든다. 직접 부르려면 JSON 본문에 다음 필드를 넣는다. 그 밖의 필드는 읽지 않는다.

| 필드 | 설명 |
|-|-|
| `session_id` | 세션 id. `Stop`과 `SessionEnd`에서는 반드시 넣는다. 영숫자로 시작하고 `A-Za-z0-9._:-`로 128자까지 쓴다 |
| `excerpt` | 요약할 대화의 끝부분. `Stop`과 `SessionEnd`에서는 반드시 넣는다 |
| `cwd`, `git_remote` | 작업 폴더와 git 원격 주소. workspace를 고르는 데 쓴다 |
| `hook_event_name` | 넣으면 경로의 이벤트 이름과 같아야 한다 |
| `source` | `SessionStart`를 부른 까닭. `startup`, `resume`, `compact`, `clear`, `fork` 가운데 하나다 |

`memento_hook_calls_total{client,event,outcome}`의 `outcome`은 `context`, `accepted`, `duplicate`, `queue_full`, `not_found`, `invalid`, `sensitive_rejected`, `unauthorized`, `forbidden`, `rate_limited`, `unavailable`, `error` 가운데 하나다.

이용자의 컴퓨터에서 도는 `anchormind hook`은 서버의 `.env`를 읽지 않는다. 서버 주소와 키는 명령 인자 `--remote`, `--key`나 아래 환경 변수에서 읽는다. 위의 쌍이 먼저이고, 주소와 키 가운데 하나만 있으면 그 쌍은 쓰지 않는다.

| 변수 | 설명 |
|-|-|
| CLAUDE_PLUGIN_OPTION_SERVER_URL, CLAUDE_PLUGIN_OPTION_API_KEY | AnchorMind 플러그인에 적은 주소와 키. Claude Code가 넣어 주므로 직접 정하지 않는다 |
| MEMENTO_CLI_REMOTE, MEMENTO_CLI_KEY | 셸에서 정하는 주소와 키 |

## 감사 기록

누가 언제 무엇을 바꿨는지 파일(`LOG_DIR/audit-YYYY-MM-DD.log`)과 DB 표 `agent_memory.admin_audit_events`에 남긴다. 기억 본문과 비밀값은 남기지 않고 본문의 길이와 해시만 남긴다. DB의 기록은 앞 행의 해시를 이어 붙이므로 중간을 고치거나 지우면 검증에서 드러난다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_AUDIT_DB | on | on, off | 재시작 | `off`이면 파일에만 남긴다. `MEMENTO_OUTBOX=off`일 때도 DB에는 남지 않는다 |
| MEMENTO_AUDIT_RETENTION_DAYS | 400 | 1~3650 | 바로 | DB의 감사 기록을 이 날 수가 지나면 지운다. 파일은 자동으로 지우지 않는다 |

| 행위 이름 | 언제 남는가 |
|-|-|
| `admin.*` | 관리 API로 무엇을 바꾸거나 내보냈을 때 |
| `admin.auth`, `admin.auth.totp_enroll`, `admin.recover` | 관리자 로그인 성공과 실패, TOTP 등록, 계정 복구 |
| `memory.remember`, `memory.batch_remember`, `memory.amend`, `memory.forget`, `memory.link`, `memory.unlink`, `memory.reflect`, `memory.consolidate` | 기억을 저장, 수정, 삭제, 연결, 정리했을 때. 실패도 남긴다 |
| `memory.anchor` | 앵커로 지정하거나 풀었을 때 |
| `gate.block` | 비밀값이나 저장 규칙 때문에 저장을 거부했을 때 |
| `review.approve`, `review.reject`, `review.auto_reject` | 검토 대기를 승인, 거절했거나 기한이 지나 거절됐을 때 |
| `llm.egress` | 외부 LLM으로 본문을 보냈을 때 |
| `system.update.apply` | 업데이트를 적용했을 때 |
| `audit.retention.prune` | 보관 기간이 지난 감사 기록을 지웠을 때 |

관리자 화면의 감사 로그에서 찾고 내보내고 검증한다. 같은 일을 하는 API(`GET /v1/internal/model/nothing/audit`, `GET /v1/internal/model/nothing/audit/export`, `POST /v1/internal/model/nothing/audit/verify`)는 [api-reference.md](api-reference.md)에 있다. 명령으로는 다음과 같이 검증한다. 기록이 끊겼으면 종료 코드가 1이다.

```bash
anchormind audit verify [--from-seq N] [--max-rows N] [--json]
```

| 결과 | 뜻 |
|-|-|
| `row_hash_mismatch` | 행의 내용이 바뀌었다 |
| `seq_gap` | 중간의 행이 빠졌다 |
| `prev_hash_mismatch` | 앞 행과 이어지지 않는다 |
| `prefix_mismatch` | 보관 기간 정리가 아닌 방법으로 앞부분이 지워졌다 |

맨 끝의 행을 지운 것은 이 검증으로 알 수 없다. 검증 결과의 `headHash`를 다른 곳에 보관해 두고 비교한다. DB에 남기지 못한 기록은 `memento_audit_enqueue_failed_total`, 새로 남긴 기록은 `memento_audit_recorded_total`, 기간이 지나 지운 기록은 `memento_audit_cleaned_total`로 센다.

## 로그, 지표, 업데이트

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| LOG_LEVEL | info | error, warn, info, http, verbose, debug | 재시작 | 로그의 자세한 정도. 뒤로 갈수록 많이 남긴다. `NODE_ENV`가 `production`이 아니면 기본값은 `debug`다 |
| MEMENTO_LOG_STDERR | false | true, false | 재시작 | `true`이면 콘솔 로그를 모두 표준 오류로 보낸다. `serve`가 아닌 명령에서는 정하지 않아도 이렇게 동작한다 |
| MEMENTO_METRICS_TOKEN | (없음) | 문자열 | 재시작 | `GET /metrics`만 열 수 있는 토큰. 비우면 마스터 키로만 연다 |
| MEMENTO_METRICS_DEFAULT | on | on, off | 재시작 | CPU, 메모리 같은 프로세스 지표를 모은다 |
| MEMENTO_ADMIN_METRICS_SAMPLING | on | on, off | 재시작 | 관리자 화면의 그래프에 쓰는 지표를 주기적으로 기록한다 |
| MEMENTO_ADMIN_STATS_CACHE_MS | 60000 | 0~3600000 | 바로 | 관리자 화면 개요의 DB 집계를 다시 쓰는 시간(ms). 0이면 볼 때마다 센다 |
| UPDATE_CHECK_DISABLED | false | true, false | 재시작 | `true`이면 새 버전이 나왔는지 확인하지 않는다 |
| UPDATE_CHECK_INTERVAL_HOURS | 24 | 1 이상 (소수) | 재시작 | 새 버전을 확인하는 간격(시간) |

| 변수 | 기본값 | 설명 |
|-|-|-|
| LOG_DIR | ./logs | 로그 파일을 두는 폴더 |
| MEMENTO_REPORT_DIR | docs/reports | 검색 품질 보고서를 두는 폴더 |
| GITHUB_TOKEN | (없음) | 새 버전을 확인할 때 쓰는 GitHub 토큰. GitHub의 호출 한도에 걸릴 때 정한다 |
| UPDATE_REQUIRE_SIGNED_TAG | false | `true`이면 git으로 설치한 서버를 업데이트하기 전에 `git verify-tag`로 태그의 서명을 확인하고, 실패하면 멈춘다 |

지표의 뜻과 경보 기준은 [operations/monitoring.md](operations/monitoring.md)에 있다.

## 규칙 기반 검사(Symbolic)

기억에서 주장을 뽑아 규칙으로 검사한다. LLM을 부르지 않는다. `MEMENTO_SYMBOLIC_ENABLED`를 켠 뒤 필요한 항목을 하나씩 켠다.

| 변수 | 기본값 | 받는 값 | 적용 | 설명 |
|-|-|-|-|-|
| MEMENTO_SYMBOLIC_ENABLED | false | true, false | 재시작 | 규칙 기반 검사 전체를 켠다. `false`이면 아래 변수도 동작하지 않는다 |
| MEMENTO_SYMBOLIC_SHADOW | false | true, false | 재시작 | 검색에 걸린 시간을 `memento_symbolic_op_latency_ms{op="shadow_recall"}`로 기록한다. 다른 검사는 그대로 적용된다 |
| MEMENTO_SYMBOLIC_CLAIM_EXTRACTION | false | true, false | 재시작 | 저장한 본문에서 검사에 쓸 주장을 뽑는다 |
| MEMENTO_SYMBOLIC_EXPLAIN | false | true, false | 재시작 | `recall` 결과마다 왜 나왔는지 `explanations`에 붙인다. 응답이 약 18% 커진다 |
| MEMENTO_SYMBOLIC_LINK_CHECK | false | true, false | 재시작 | 기억 사이 링크가 규칙에 맞는지 검사하고 경고를 남긴다 |
| MEMENTO_SYMBOLIC_POLARITY_CONFLICT | false | true, false | 재시작 | 같은 대상에 반대되는 내용이 있으면 경고를 남긴다 |
| MEMENTO_SYMBOLIC_POLICY_RULES | false | true, false | 재시작 | 이유가 없는 결정처럼 저장 규칙에 어긋난 저장에 `validation_warnings`를 붙인다 |
| MEMENTO_SYMBOLIC_CBR_FILTER | false | true, false | 재시작 | 비슷한 사례를 찾을 때(`caseMode`) 규칙에 맞지 않는 사례를 뺀다 |
| MEMENTO_SYMBOLIC_PROACTIVE_GATE | false | true, false | 재시작 | 내용이 반대인 기억을 자동으로 잇지 않는다 |
| MEMENTO_SYMBOLIC_RULE_VERSION | v1 | 문자열 | 재시작 | 뽑은 주장에 함께 적는 규칙의 버전 |

`MEMENTO_SYMBOLIC_POLICY_RULES`는 경고만 한다. 저장을 거부하려면 키의 `symbolic_hard_gate`를 켠다. 그러면 규칙에 어긋난 저장이 JSON-RPC 오류 `-32003`이나 `SYMBOLIC_POLICY_VIOLATION`으로 거부된다. 마스터 키에는 적용되지 않는다. 켜는 순서는 [admin-console-guide.md](admin-console-guide.md)에 있다.

## 명령과 스크립트가 쓰는 변수

서버는 이 변수를 읽지 않는다. 명령을 실행하는 셸이나 cron 작업의 환경에 적는다.

### 원격 CLI

| 변수 | 기본값 | 설명 |
|-|-|-|
| MEMENTO_CLI_REMOTE | (없음) | `anchormind` 명령이 DB 대신 접속할 서버의 주소. `--remote` 인자가 먼저다 |
| MEMENTO_CLI_KEY | (없음) | 그 서버의 API 키. `--key` 인자가 먼저다 |

사용법은 [cli.md](cli.md)에 있다.

### 와치독

`memento-watchdog.sh`가 읽는다. 설치 방법은 [operations/maintenance.md](operations/maintenance.md)에 있다.

| 변수 | 기본값 | 설명 |
|-|-|-|
| MEMENTO_WATCHDOG_BASE_URL | `http://127.0.0.1:57332` | 상태를 확인할 서버의 주소 |
| MEMENTO_WATCHDOG_SERVICE | `memento-mcp.service` | 다시 시작할 systemd 서비스의 이름 |
| MEMENTO_WATCHDOG_RESTART_CMD | (없음) | `sudo systemctl restart` 대신 실행할 명령 |
| MEMENTO_WATCHDOG_STARTUP_GRACE_SEC | 120 | 서비스를 시작하고 이 시간(초) 안에는 답이 없어도 다시 시작하지 않는다 |
| MEMENTO_WATCHDOG_BACKOFF_BASE_SEC | 60 | 다시 시작한 뒤 다음 재시작까지 기다리는 시간(초). 계속 실패하면 두 배씩 늘린다 |
| MEMENTO_WATCHDOG_BACKOFF_MAX_SEC | 1800 | 위 시간의 상한(초) |
| MEMENTO_WATCHDOG_STATE_FILE | `/tmp/memento-watchdog.state` | 재시작 횟수와 마지막 응답을 적어 두는 파일 |
| MEMENTO_WATCHDOG_LOCK_FILE | 상태 파일 이름에 `.lock`을 붙인 값 | 동시에 두 번 실행되지 않게 하는 파일 |

`MEMENTO_WATCHDOG_NOW`, `MEMENTO_WATCHDOG_SERVICE_AGE_SEC`, `MEMENTO_WATCHDOG_ACTIVE_ENTER_TIMESTAMP`는 시험에서 시각을 바꿔 넣는 변수이므로 정하지 않는다.

### 백업

`scripts/ops/backup.sh`가 읽는다. 잘못된 값이면 종료 코드 2로 끝난다. 순서는 [operations/backup-restore.md](operations/backup-restore.md)에 있다.

| 변수 | 기본값 | 설명 |
|-|-|-|
| MEMENTO_BACKUP_DIR | `$XDG_STATE_HOME/memento-mcp/backups` | 백업을 두는 폴더. `XDG_STATE_HOME`이 없으면 `~/.local/state`를 쓴다. 저장소 안의 폴더는 쓸 수 없다. `--dir` 인자가 먼저다 |
| MEMENTO_BACKUP_KEEP_DAYS | 14 | 보관할 날 수(1~9999). `--keep` 인자가 먼저다 |
| DB_LANE_SERVER_ALLOW | (없음) | 복원 확인용 임시 DB로 쓸 수 있는 서버를 하나 더 허용한다(`주소:포트`) |

## MEMORY_CONFIG

순위 가중치처럼 자주 바꾸지 않는 값은 환경 변수가 아니라 `config/memory.js`에 있다. 바꾸려면 파일을 고치고 서버를 다시 시작한다. 서버를 업데이트하면 고친 내용이 충돌하거나 사라질 수 있으므로 바꾼 값을 따로 적어 둔다.

환경 변수로도 바꿀 수 있는 항목은 앞 절의 변수를 쓴다. 아래 표에는 이 파일에서만 바꿀 수 있는 값이 나온다.

### 검색 순위

| 키 | 기본값 | 뜻 |
|-|-|-|
| `ranking.importanceWeight` | 0.3 | 순위 점수에서 중요도가 차지하는 비중 |
| `ranking.recencyWeight` | 0.1 | 최근에 저장한 정도의 비중 |
| `ranking.semanticWeight` | 0.6 | 질문과 뜻이 비슷한 정도의 비중. 위 셋의 합은 1이어야 한다 |
| `ranking.recencyHalfLifeDays` | 30 | 최근 점수가 절반이 되는 날 수 |
| `ranking.activationThreshold` | 0 | 결과가 이 수보다 많을 때 위 비중으로 순위를 매긴다. 0이면 늘 매긴다 |
| `ranking.exactKeywordBoost` | 0.70 | 키워드가 정확히 같은 기억에 더하는 점수 |
| `ranking.lexicalWeightReranked`, `ranking.lexicalWeightFallback` | 0.12, 0.36 | 본문 낱말이 맞는 기억에 더하는 점수. 앞은 재정렬한 기억, 뒤는 재정렬하지 않은 기억에 쓴다 |
| `ranking.lexicalLinkedMultiplier`, `ranking.lexicalSaturation` | 0.5, 8 | 링크로 따라온 기억의 낱말 점수 배율과 낱말 점수가 더 오르지 않는 지점 |
| `ranking.unrerankedBaseDiscount` | 0.85 | 재정렬하지 않은 기억의 점수에 곱하는 값 |
| `ranking.sharedFragmentFactor` | 0.9 | 같은 그룹의 다른 키가 저장한 기억의 점수에 곱하는 값 |
| `ranking.exactSlotShare`, `ranking.semanticSlotShare` | 0.5, 0.25 | 결과 자리 가운데 정확히 맞은 기억과 뜻이 비슷한 기억에 먼저 주는 비율 |

최근성을 0.3으로 올리면 지난주의 기억이 뜻이 더 가까운 몇 달 전 기억을 앞지른다. 저장 시각을 1년에 걸쳐 흩어 놓은 시험 자료에서 정답이 첫 번째로 나온 비율은 다음과 같다.

| 임베딩 모델 | 중요도 0.4, 최근성 0.3, 유사도 0.3 | 기본값 |
|-|-|-|
| multilingual-e5-small | 6% | 87% |
| bge-m3 | 47% | 95% |

### 검색 방법

| 키 | 기본값 | 뜻 |
|-|-|-|
| `rrfSearch.k` | 60 | 여러 검색 방법의 순위를 합칠 때 쓰는 값. 클수록 1위와 10위의 차이가 작아진다 |
| `rrfSearch.l1WeightFactor`, `rrfSearch.graphWeightFactor` | 2.0, 1.5 | Redis 키워드 검색과 링크로 찾은 결과의 비중 |
| `rrfSearch.candidateMinImportance` | 0.1 | 중요도가 이보다 낮은 기억은 후보에서 뺀다. 앵커는 빼지 않는다 |
| `graph.seedCount` | 10 | 링크를 따라갈 때 출발점으로 삼는 기억 수 |
| `graph.relationBoosts` | `caused_by`와 `resolved_by` 1.5, `related`와 `part_of` 1.0, `co_retrieved` 0.5, `contradicts`와 `superseded_by` 0.3 | 링크 종류별 비중 |
| `linkedFragmentLimit` | 10 | 결과 하나에 함께 돌려주는 연결된 기억의 최대 수 |
| `pagination.defaultPageSize`, `pagination.maxPageSize` | 20, 50 | 한 쪽에 나오는 기억 수와 최대 수 |

질문의 종류에 따라 검색 방법의 비중을 바꾼다. `MEMENTO_QUERY_PROFILE_ENABLED=false`이면 모두 같은 비중을 쓴다.

| `queryProfiles` | 어떤 질문인가 | 키워드(`l2WeightFactor`) | 의미(`l3WeightFactor`) | 본문 낱말(`lexicalWeightFactor`) | 유사도 기준 조정(`minSimilarityDelta`) |
|-|-|-|-|-|-|
| `EXACT_SYMBOL` | 함수 이름, 경로, 환경 변수, 세 자리 이상 숫자가 있다 | 1.6 | 0.9 | 1.4 | 0.0 |
| `CONCEPT_INTENT` | 원인, 방법, 절차를 묻고 이름이 없다 | 0.9 | 1.5 | 0.8 | -0.20 |
| `HYBRID` | 섞여 있거나 가릴 수 없다 | 1.0 | 1.1 | 1.0 | -0.06 |

프로파일마다 `exactKeywordBoost`, `lexicalWeightReranked`, `lexicalWeightFallback`, `morphemeFallbackThreshold`도 따로 정할 수 있다.

### 유사도 기준

| 키 | 기본값 | 뜻 |
|-|-|-|
| `semanticSearch.minSimilarity` | 0.4 | 의미 검색에서 받아들이는 가장 낮은 유사도. 검색이 쌓이면 자동으로 조절된다 |
| `semanticSearch.limit` | 30 | 의미 검색으로 가져오는 최대 수 |
| `semanticSearch.modelCalibration` | bge-m3, multilingual-e5-small | 임베딩 모델별 기준 |
| `morphemeIndex.minSimilarity` | 0.15 | 낱말 벡터로 보조 검색할 때 받아들이는 가장 낮은 유사도 |
| `morphemeIndex.fallbackThreshold`, `morphemeIndex.fallbackLimit` | 5, 5 | 의미 검색 결과가 앞의 수 이하일 때 보조 검색 결과를 뒤의 수까지 더한다 |
| `morphemeIndex.maxMorphemes` | 10 | 질문에서 뽑는 낱말의 최대 수 |
| `morphemeIndex.registerOnRemember` | true | 저장할 때 새 낱말을 사전에 넣는다 |
| `morphemeIndex.geminiTimeoutMs` | 60000 | `MEMENTO_MORPHEME_TOKENIZER=llm`일 때 LLM을 기다리는 시간(ms) |
| `morphemeIndex.kanaMinChars` | 2 | 가나가 이보다 짧으면 일본어 분석기를 쓰지 않는다 |

유사도는 임베딩 모델마다 몰리는 구간이 다르다. multilingual-e5-small은 관계없는 글도 0.8을 넘고, bge-m3는 0.3 부근이다. 그래서 서버는 키마다 기억 100개를 골라 구간을 다시 재고, 유사도를 0~1로 펴서 순위에 쓴다. 벡터가 있는 기억이 30개가 안 되면 `modelCalibration`의 값을 쓴다.

| `modelCalibration` 항목의 키 | 뜻 |
|-|-|
| `match` | `EMBEDDING_MODEL`에 이 글자가 들어 있으면 이 항목을 쓴다 |
| `minSimilarity` | 아직 배운 값이 없을 때의 유사도 기준. bge-m3는 0.48이다 |
| `floor` | 자동 조절이 내려갈 수 있는 가장 낮은 값 |
| `profileDelta` | `false`이면 질문 종류별 유사도 조정을 쓰지 않는다 |
| `rankBand` | 유사도를 0~1로 펴는 구간. 앞의 값 이하는 0, 뒤의 값 이상은 1이 된다 |
| `pairFloor` | 두 기억을 비교할 때(충돌 경고, 자동 연결, 중복 합치기) 쓰는 가장 낮은 유사도 |
| `ranking` | 이 모델에서만 쓰는 순위 비중. 중요도, 최근성, 유사도의 합은 1이어야 한다 |

자동 조절은 키, 질문 종류, 시간대, 임베딩 모델마다 검색이 50번 쌓인 뒤 시작한다. 결과가 많으면 0.01씩 올리고 적으면 0.01씩 내리며 0.10(`floor`가 있으면 그 값)에서 0.60 사이를 벗어나지 않는다. 배운 값은 `agent_memory.search_param_thresholds` 표에 있다.

### 세션 시작 기억 고르기

| 키 | 기본값 | 뜻 |
|-|-|-|
| `contextInjection.defaultTokenBudget` | 2000 | `tokenBudget`을 적지 않았을 때 쓰는 토큰 수 |
| `contextInjection.maxCoreFragments`, `contextInjection.maxWmFragments` | 15, 10 | 장기 기억과 작업 기억의 최대 수 |
| `contextInjection.typeSlots` | 선호, 오류, 절차 각 5, 교훈, 결정, 사실 각 3 | 유형마다 넣는 최대 수 |
| `contextInjection.rankWeights` | 중요도 0.6, 활성도 0.4 | 고를 때의 비중. 합은 1이어야 한다 |
| `contextInjection.temperatureBoost.warmWindowDays`, `contextInjection.temperatureBoost.warmBoost` | 7, 0.2 | 이 날 수 안에 쓴 기억에 더하는 점수 |
| `contextInjection.temperatureBoost.highAccessThreshold`, `contextInjection.temperatureBoost.highAccessBoost` | 5, 0.15 | 이 횟수 이상 나온 기억에 더하는 점수 |
| `contextInjection.temperatureBoost.highUseThreshold` | 2 | `MEMENTO_USE_SIGNAL=on`일 때 자주 쓴 기억으로 보는 횟수 |
| `contextInjection.temperatureBoost.learningBoost` | 0.3 | 교훈으로 배운 기억에 더하는 점수 |

### 보존과 정리

| 키 | 기본값 | 뜻 |
|-|-|-|
| `halfLifeDays` | 절차 30, 오류 45, 사실 60, 결정 90, 선호 120, 그 밖 60 | 쓰지 않은 기억의 중요도가 절반이 되는 날 수 |
| `staleThresholds` | 절차 30, 사실 60, 결정 90, 그 밖 60 | 이 날 수가 지난 기억에 `stale_warning`을 붙인다 |
| `gc.utilityThreshold`, `gc.inactiveDays` | 0.15, 60 | 활용 점수가 앞의 값보다 낮고 뒤의 날 수 동안 쓰지 않은 기억을 지운다 |
| `gc.gracePeriodDays` | 7 | 저장하고 이 날 수가 지나지 않은 기억은 지우지 않는다 |
| `gc.factDecisionPolicy` | 중요도 0.2, 30일 | 검색된 적이 없고 링크도 없는 사실과 결정은 중요도가 이보다 낮고 이 날 수가 지나면 지운다 |
| `gc.errorResolvedPolicy` | 30일, 중요도 0.3 | 본문이 `[해결됨]`으로 시작하는 오류는 이 날 수가 지나고 중요도가 이보다 낮으면 지운다 |
| `gc.maxDeletePerCycle`, `gc.chunkSize` | 50, 100 | `MEMENTO_GC_THROUGHPUT=off`일 때 한 번에 지우는 수와, 켜져 있을 때 한 묶음으로 지우는 수 |
| `reflectionPolicy` | 30일, 중요도 0.55, 유형마다 5개, 한 번에 30개 | 자동 정리로 생긴 기억은 이 날 수가 지나고 중요도가 이보다 낮으면 유형마다 최근 5개를 남기고 지운다 |
| `consolidate.gate.enabled`, `consolidate.gate.maxLostTokens` | true, 0 | 중복을 합치기 전에 값과 이름이 빠지는지 확인하고, 빠져도 되는 수를 정한다 |
| `consolidate.schemaFit` | 해결하지 않은 사례의 기억 5, 새 링크 20, 새 기억 30 | `MEMENTO_CONSOLIDATE_GATE_MODE`가 정리할지 판단하는 기준 |
| `fragmentSplit.lengthThreshold` | 300 | 본문이 이보다 길면 나눈다 |
| `fragmentSplit.batchSize`, `fragmentSplit.timeoutMs` | 10, 30000 | 정리 한 번에 나누는 수와 기억 하나에 쓰는 시간(ms) |
| `fragmentSplit.minItems`, `fragmentSplit.maxItems` | 2, 8 | 나눈 조각의 최소 수와 최대 수 |
| `fragmentSplit.minChildLength` | 20 | 이보다 짧은 조각은 버린다 |
| `fragmentSplit.failureBackoffHours` | 24 | 나누지 못한 기억을 다시 시도할 때까지의 시간 |

### 색인 작업과 평가 요청

| 키 | 기본값 | 뜻 |
|-|-|-|
| `embeddingWorker.retryLimit`, `embeddingWorker.retryDelayMs` | 3, 2000 | 벡터를 만들지 못했을 때 다시 시도하는 횟수와 간격(ms) |
| `batchRememberWorker.intervalMs`, `batchRememberWorker.retryLimit` | 1000, 3 | `batch_remember(async=true)`를 처리하는 간격(ms)과 다시 시도하는 횟수 |
| `syntheticQuery.minQueries`, `syntheticQuery.maxQueries`, `syntheticQuery.maxQueryChars` | 2, 3, 120 | 기억 하나에 만드는 예상 질문의 수와 길이 |
| `syntheticQuery.similarityDecay` | 0.85 | 예상 질문으로 찾은 기억의 유사도에 곱하는 값 |
| `segmentEmbedding.windowChars`, `segmentEmbedding.strideChars`, `segmentEmbedding.maxSegments` | 300, 150, 12 | 구간 하나의 길이, 구간 사이의 간격, 최대 구간 수 |
| `feedback.sampling.rates` | remember 0.10, amend 0.25, forget 0.25 | 쓰기 응답에 평가 요청(`feedback_sampled`)을 붙일 확률 |
| `feedback.sampling.maxHintsPerSession`, `feedback.sampling.cooldownSeconds` | 2, 900 | 한 세션에서 요청하는 최대 횟수와 다시 요청하기까지의 시간(초). Redis가 있어야 적용된다 |

### 잘못된 값

서버가 시작할 때 이 파일을 확인하고 아래 조건에 맞지 않으면 멈춘다.

- `ranking`의 세 비중, `modelCalibration`의 `ranking`, `contextInjection.rankWeights`의 합이 각각 1이다.
- `semanticSearch.minSimilarity`, `morphemeIndex.minSimilarity`, `gc.utilityThreshold`가 0에서 1 사이다.
- `halfLifeDays`의 값이 모두 양수다.
- `gc.gracePeriodDays`가 `gc.inactiveDays`보다 작다.
- 쪽 크기, 묶음 크기, 작업 간격, 앵커 최대 수가 양의 정수다.

## 도구 묶음(Mode preset)

세션의 도구 목록에 보일 도구를 용도에 맞게 줄인다. 숨긴 도구도 이름을 알면 부를 수 있으므로, 쓰기를 막으려면 키 권한을 `read`로 둔다. 아래 순서로 찾아 먼저 나온 것을 쓴다.

1. 요청의 `X-Memento-Mode` 헤더
2. `initialize` 요청의 `params.mode`
3. 키의 `default_mode`(관리자 화면의 키 상세나 `PATCH /v1/internal/model/nothing/keys/:id/policy`). 바꾼 뒤 새로 여는 세션부터 적용된다

| preset | 용도 | 숨기는 도구 |
|-|-|-|
| `recall-only` | 여러 사람이 함께 쓰는 조회용 키 | `remember`, `batch_remember`, `amend`, `forget`, `link`, `unlink`, `reflect`, `memory_consolidate` |
| `write-only` | 결과만 저장하는 CI나 예약 작업 | `recall`, `context`, `reconstruct_history`, `graph_explore`, `fragment_history`, `slot_list`, `search_traces`, `memory_stats` |
| `audit` | 마스터 키로 기록을 살펴볼 때. 마스터 키만 쓸 수 있다 | `remember`, `batch_remember`, `amend`, `forget`, `link`, `unlink`, `reflect` |
| `onboarding` | 처음 쓰는 사람에게 사용법을 함께 보여 준다 | (없음) |

마스터 키가 아닌 세션이 `audit`을 요청하면 403과 `-32001`로 거부한다. `MEMENTO_WORKSPACE_READ_AUTHZ=warn`이면 preset을 무시하고 도구를 모두 보여 주며 `memento_workspace_read_authz_total{surface="mode_preset",outcome="would_deny"}`에 센다.

## 관련 문서

- DB 마이그레이션과 버전을 올리는 순서: [operations/upgrade-notes.md](operations/upgrade-notes.md)
- 시험 실행: [testing.md](testing.md)
- 로컬 임베딩과 모델 바꾸기: [embedding.md](embedding.md)
- 외부 공개 전 점검: [operations/hardening.md](operations/hardening.md)
