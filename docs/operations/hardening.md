# 외부에 공개하기 전 점검

서버를 인터넷이나 팀 네트워크에 열기 전에 할 일을 순서대로 적었다. 자기 컴퓨터에서만 쓰면 첫 단계만 하면 된다.

## 할 일

1. **서버가 듣는 주소를 정한다.** `MEMENTO_BIND_HOST`를 비워 두면 모든 인터페이스에서 접속을 받는다. 자기 컴퓨터에서만 쓰거나 같은 호스트의 프록시만 접속하면 `127.0.0.1`로 정한다.
2. **마스터 키를 길고 무작위인 값으로 만든다.** `openssl rand -hex 32`로 만들어 `MEMENTO_ACCESS_KEY`에 넣는다. 이 값이 비어 있으면 서버가 뜨지 않는다. 키 없이 쓰는 `MEMENTO_AUTH_DISABLED=true`는 모든 요청을 마스터 권한으로 처리하므로 개발할 때만 쓴다.
3. **TLS를 처리하는 리버스 프록시 뒤에 둔다.** HSTS 헤더도 프록시에서 붙인다.
4. **프록시 주소를 알려 준다.** `MEMENTO_TRUSTED_PROXIES`에 프록시 주소(예: `127.0.0.1`)를 넣는다. 그러면 프록시를 거친 요청만 `X-Forwarded-For`로 주소를 정하고, 서버 포트에 바로 들어온 요청은 소켓 주소로 판단한다. 비워 두면 모든 요청이 프록시의 주소로 보여 IP별 제한이 제대로 나뉘지 않는다. 프록시가 없으면 비워 둔다. `TRUST_PROXY_HOPS`도 쓸 수 있지만 직접 접속을 구별하지 못하므로, 그때는 서버 포트에 프록시만 닿게 한다.
5. **공개 주소를 적는다.** `MEMENTO_PUBLIC_URL`에 클라이언트가 접속하는 주소(예: `https://memory.example.com`)를 넣는다. 비어 있으면 OAuth 정보를 루프백 접속에만 돌려주므로 외부 클라이언트가 로그인하지 못한다.
6. **브라우저 접속을 제한한다.** 아래 「Origin 설정」을 본다.
7. **경고만 하는 보호를 거부로 바꾼다.** 아래 「거부할지 기록만 할지 정하는 설정」을 본다.
8. **관리자 계정을 만든다.** 비밀번호와 TOTP로 로그인하는 계정을 쓰면 마스터 키를 여러 사람이 나눠 갖지 않아도 된다. 만드는 방법은 [관리 콘솔 안내](../admin-console-guide.md)에 있다.
9. **서버를 다시 시작하고 노출 상태를 확인한다.** 아래 「공개 상태 확인」의 명령을 실행한다.

## Origin 설정

데스크톱 앱, CLI, IDE 확장(Claude Code, Cursor, Windsurf, Continue, Cline, Zed, gemini CLI 등)은 `Origin` 헤더를 보내지 않는다. 이런 클라이언트만 쓰면 `ADMIN_ALLOWED_ORIGINS`만 정한다.

| 변수 | 기본 | 역할 |
|-|-|-|
| `ALLOWED_ORIGINS` | 없음 | 접속을 허용할 브라우저 Origin. 정하면 모든 경로에서 목록 밖 Origin의 요청이 403을 받으므로 관리 콘솔의 주소도 함께 적는다 |
| `MCP_STRICT_ORIGIN` | `true` | `/mcp`에 신뢰 도메인, `ALLOWED_ORIGINS`, 루프백 밖의 Origin이 접속하면 403으로 거부한다 |
| `ADMIN_ALLOWED_ORIGINS` | 없음 | 관리 콘솔에 접속할 수 있는 Origin. 비어 있으면 Origin을 확인하지 않으므로 콘솔 주소를 적거나 프록시와 방화벽에서 막는다 |
| `OAUTH_TRUSTED_ORIGINS` | 없음 | 신뢰 도메인에 더할 Origin. 동의 화면 없이 승인하므로 한 Origin에 앱이 여러 개면 `OAUTH_ALLOWED_REDIRECT_URIS`에 전체 URI를 적는다 |
| `MEMENTO_CORS_MODE` | `allowlist` | `ALLOWED_ORIGINS`가 비었을 때 CORS 헤더를 붙이는 방식. `allowlist`는 신뢰 도메인에만, `reflect`는 모든 Origin에 붙인다. `observe`는 `reflect`처럼 붙이고 처음 본 Origin을 로그에 남긴다 |

신뢰 도메인은 claude.ai, chatgpt.com, platform.openai.com, copilot.microsoft.com, gemini.google.com과 `OAUTH_TRUSTED_ORIGINS`에 적은 Origin이다.

`ALLOWED_ORIGINS`에는 실제로 쓰는 것만 `https://`를 붙여 넣는다. 흔히 쓰는 후보는 claude.ai, claude.com, chatgpt.com, chat.openai.com, copilot.microsoft.com, gemini.google.com, aistudio.google.com, www.perplexity.ai, cursor.com, codeium.com, windsurf.com, sourcegraph.com, typingmind.com이다.

## 거부할지 기록만 할지 정하는 설정

`warn`은 경고를 남기고 통과시키며 `enforce`는 거부한다. 기본이 `warn`인 것은 `MEMENTO_ANCHOR_PERMISSION`과 `MEMENTO_DIRECTIVE_ORIGIN_GATE`다. 관리 콘솔의 설정 화면에서도 바꿀 수 있다.

| 변수 | 기본 | 거부할 때의 동작 |
|-|-|-|
| `MEMENTO_ANCHOR_PERMISSION` (`off`, `warn`, `enforce`) | `warn` | `anchor` 권한이 없거나 앵커 수 상한에 이른 키의 앵커 지정을 거부한다. `warn`이면 일반 파편으로 저장한다 |
| `MEMENTO_DIRECTIVE_ORIGIN_GATE` (`off`, `warn`, `enforce`) | `warn` | 도구 출력, 에이전트 추론, 통합, 가져오기로 생긴 선호와 절차를 `context`의 CORE와 Learning에서 뺀다. 외부 글이 행동 규칙처럼 들어오는 것을 막는다 |
| `MEMENTO_TOOL_ARGS_VALIDATION` (`off`, `warn`, `enforce`) | `enforce` | 도구 인자가 `tools/list`의 스키마와 맞지 않으면 실행하지 않고 고치는 방법을 돌려준다 |
| `MEMENTO_SESSION_ID_POLICY` (`warn`, `enforce`) | `enforce` | 쿼리스트링에 든 세션 ID는 400, 서버가 발급한 형식(UUID)이 아닌 세션 ID는 404로 거부한다 |
| `MEMENTO_RESERVED_AGENT_IDS` (`warn`, `enforce`) | `enforce` | API 키 요청이 내부용 agentId(`system`, `admin`)를 쓰면 -32001로 거부한다. 마스터 키는 쓸 수 있다 |
| `MEMENTO_WORKSPACE_READ_AUTHZ` (`off`, `warn`, `enforce`) | `enforce` | 키의 `allowed_workspaces` 밖을 읽거나 API 키 세션이 마스터 전용 preset을 요청하면 -32001로 거부한다. 오류에 그 키가 읽을 수 있는 workspace가 나온다 |
| `MEMENTO_SESSION_CREDENTIAL_CHECK` (`off`, `warn`, `enforce`) | `enforce` | 세션 요청에 유효한 키나 토큰이 없으면 401, 세션을 연 것과 다른 키이면 403으로 거부한다. 세션 ID만 알아서는 그 세션을 쓸 수 없다 |
| `MEMENTO_OAUTH_REDIRECT_CHECK` (`warn`, `enforce`) | `enforce` | `/authorize` 오류가 났을 때 등록되지 않은 `redirect_uri`로 보내지 않고 400 JSON을 돌려준다 |
| `MEMENTO_SSE_QUERY_KEY` (`allow`, `deny`) | `deny` | 옛 SSE의 `?accessKey=`로 보낸 키를 401로 거부한다. 주소에 든 키는 프록시 로그에 남을 수 있다 |
| `MEMENTO_ADMIN_AUTH_BACKOFF` (`on`, `off`) | `on` | 관리 인증이 연속 5회 넘게 실패하면 다음 시도를 최대 60초 늦춘다. 그동안은 올바른 키도 429(`Retry-After`)를 받는다 |
| `MEMENTO_FRAME_OPTIONS` (`deny`, `off`) | `deny` | 다른 사이트가 화면을 프레임에 넣지 못하게 `X-Frame-Options: DENY`를 붙인다 |

`MEMENTO_ADMIN_AUTH_BACKOFF`는 실패한 주소의 시도만 늦춘다. `TRUST_PROXY_HOPS`만 쓰는 설치에서는 주소를 믿을 수 없으므로 모든 시도를 늦춘다.

### 한 번에 바꾸기: `MEMENTO_SECURITY_PROFILE=strict`

`MEMENTO_SECURITY_PROFILE=strict`이면 따로 정하지 않은 다음 설정이 거부하는 값으로 바뀐다. 기본값(`standard`)과 달라지는 것은 앞의 세 가지다.

| 변수 | `strict`의 값 |
|-|-|
| `MEMENTO_ANCHOR_PERMISSION`, `MEMENTO_DIRECTIVE_ORIGIN_GATE` | `enforce` |
| `MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE` | `false`(기본 `true`). 일반 API 키가 다른 agentId를 내세우는 요청을 거부한다 |
| `MEMENTO_WORKSPACE_READ_AUTHZ`, `MEMENTO_TOOL_ARGS_VALIDATION`, `MEMENTO_RESERVED_AGENT_IDS`, `MEMENTO_SESSION_ID_POLICY` | `enforce` |
| `MEMENTO_MISSING_WORKSPACE` | `reject` |

직접 적은 값은 프로파일보다 먼저다. `strict`에 `MEMENTO_ANCHOR_PERMISSION=warn`을 함께 적으면 그 설정만 `warn`으로 남는다. 어떤 값이 쓰이는지는 `npm run switches`의 값 출처 칸과 서버 시작 로그의 `profile=strict (N from profile)`에서 확인한다.

## 공개 상태 확인

서버가 어느 주소에서 접속을 받는지와 관련 변수를 정했는지 확인한다. 두 번째 명령은 값 대신 `<set>`을 출력한다.

```bash
ss -ltnp | grep ':57332'
grep -E '^(MEMENTO_ACCESS_KEY|MEMENTO_BIND_HOST|MEMENTO_PUBLIC_URL|MEMENTO_TRUSTED_PROXIES|TRUST_PROXY_HOPS|ALLOWED_ORIGINS|ADMIN_ALLOWED_ORIGINS|MCP_STRICT_ORIGIN|MEMENTO_CORS_MODE|MEMENTO_SSE_QUERY_KEY|MEMENTO_OAUTH_REDIRECT_CHECK|MEMENTO_FRAME_OPTIONS)=' .env | sed -E 's/=.*/=<set>/'
```

`*:57332`나 `0.0.0.0:57332`가 나오면 모든 인터페이스에서 접속을 받는 상태다. 프록시만 접속하게 하려던 것이면 1단계로 돌아간다.

```bash
curl -si http://localhost:57332/health | head
curl -si -H 'Origin: https://evil.example' http://localhost:57332/mcp | head
```

첫 요청은 200, 두 번째 요청은 403이어야 한다. 두 번째가 403이 아니면 `MCP_STRICT_ORIGIN=false`로 되어 있고 `ALLOWED_ORIGINS`도 비어 있는 것이다.

## 항상 적용되는 보호

- 등록되지 않은 도구: 권한 표에 없는 도구 이름은 키의 권한과 관계없이 거부한다.
- 키별 격리: `forget`, `amend`, `link`, `unlink`, `fragment_history`는 요청한 키의 파편만 다룬다. 다른 키의 파편에는 "없음"과 같은 답을 돌려주어 있는지도 알 수 없게 한다.
- 내부 필드: 클라이언트가 `_keyId`, `_permissions` 같은 필드를 보내도 서버의 인증 결과로 덮어쓴다.
- 키 상태: 열린 세션도 `MEMENTO_SESSION_KEY_RECHECK_MS`(기본 30000ms, 0이면 끔)마다 키를 다시 확인한다. 키를 비활성화하거나 삭제하면 세션이 닫혀 404 `Session not found`를 받고, 권한 변경도 열린 세션에 적용된다.
- 키 수명: 만료일, 허용 주소 대역, 교체, 폐기를 지원한다. 폐기한 키의 세션은 바로 닫힌다.
- 관리 API: 요청마다 그 경로에 필요한 능력을 확인하고, 표에 없는 경로는 owner만 쓴다. owner와 admin은 TOTP가 필요하며 세션 쿠키는 `SameSite=Strict`와 CSRF 토큰으로 확인한다.
- 신뢰가 낮은 내용: `trust_tier`가 낮은 파편은 ANCHOR와 CORE에 넣지 않는다. 지시를 덮어쓰려는 문구가 든 저장은 검토 대기로 보낸다.
- 요청 제한: API 키마다 분당 100회(`RATE_LIMIT_PER_KEY`), 키 없는 요청은 IP마다 분당 30회(`RATE_LIMIT_PER_IP`)다. `initialize`, `GET /sse`, `/token`, `/register`, `/authorize`와 관리 콘솔의 로그인, 키 생성, 가져오기도 IP 한도에 들어간다. 넘으면 429와 `Retry-After`를 받는다.
- 클라이언트 자동 등록: `/register`와 `GET /authorize`를 합쳐 시간당 `MEMENTO_DCR_MAX_PER_HOUR`(기본 100, 0이면 제한 없음)건까지 받는다.
- 감사 기록: 도구 호출은 키, 세션 ID 앞 8자, IP와 함께 남는다. 관리 API로 바꾼 일과 관리 인증의 성공과 실패도 남는다.
- 응답 헤더: 모든 응답에 `X-Content-Type-Options: nosniff`와 `Referrer-Policy`를 붙인다.
- OpenAPI: `ENABLE_OPENAPI=true`이면 `GET /openapi.json`이 열린다. 마스터 키는 전체 경로를, API 키는 자기 권한으로 쓸 수 있는 경로만 받는다.

## 공개한 뒤에 할 일

| 할 일 | 문서 |
|-|-|
| `/health`, `/metrics`를 수집하고 경보를 건다 | [monitoring.md](monitoring.md) |
| 매일 백업하고 복원되는지 시험한다 | [backup-restore.md](backup-restore.md) |
| 서버가 응답하지 않으면 `memento-watchdog.sh`로 다시 시작한다 | [maintenance.md](maintenance.md) |
| `anchormind audit verify`로 감사 기록이 바뀌지 않았는지 확인한다. 바뀐 곳이 있으면 종료 코드 1로 끝난다 | [cli.md](../cli.md) |
| `npm run switches -- --strict`로 잘못된 설정값을 찾는다. 있으면 종료 코드 1로 끝난다 | [configuration.md](../configuration.md) |
| DB에서도 키별 격리를 하려면 행 수준 보안을 켠다 | [row-level-security.md](row-level-security.md) |

모든 관리자 계정으로 로그인할 수 없게 되면 서버에서 `anchormind admin recover --confirm`을 실행한다.
