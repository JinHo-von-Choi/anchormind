# 보안 정책

## 지원 범위

보안 수정은 최신 마이너 버전에 넣는다.

| 버전 | 지원 |
|-|-|
| 11.0.x | 지원 |
| 10.x 이하 | 미지원 |

## 취약점 신고

취약점을 발견하면 공개 이슈로 올리지 말고 아래 경로로 알린다.

- GitHub Security Advisory: https://github.com/JinHo-von-Choi/anchormind/security/advisories/new

3영업일 안에 답하고, 취약점이 확인되면 수정 계획과 예상 일정을 알린다. 수정 버전이 나올 때까지 상세 내용을 공개하지 않는다.

다음을 함께 적으면 빨리 확인할 수 있다.

- 영향을 받는 버전과 설치 방식
- 재현 절차
- 확인한 영향 범위

## 인터넷에 열기 전에 확인할 것

이 서버는 기억을 API 키마다 나눠 보관한다. 아래를 확인하지 않고 인터넷에 열면 다른 사람이 기억을 읽을 수 있다. 할 일의 순서와 설정값은 [docs/operations/hardening.md](docs/operations/hardening.md)에 있다.

- **인증**: `MEMENTO_ACCESS_KEY`를 정한다. 비어 있으면 서버가 뜨지 않는다. `MEMENTO_AUTH_DISABLED=true`는 모든 요청을 마스터 권한으로 처리하므로 외부에 여는 서버에서 쓰지 않는다.
- **세션**: `MEMENTO_SESSION_CREDENTIAL_CHECK`를 기본값 `enforce`로 둔다. 세션 요청마다 키나 토큰을 다시 확인하므로 세션 ID만 유출되어서는 기억을 읽을 수 없다. 세션 ID가 유출됐으면 `POST /session/rotate`로 바꾸거나 `DELETE /mcp`로 닫는다.
- **리버스 프록시**: `MEMENTO_TRUSTED_PROXIES`에 프록시 주소를 적는다. `TRUST_PROXY_HOPS`를 쓰면 실제 프록시 수와 같게 하고, 서버 포트에는 프록시만 닿게 한다. 값이 맞지 않으면 요청한 쪽이 IP를 속여 IP별 제한을 피할 수 있다.
- **데이터베이스**: 키별 격리는 서버가 보내는 질의의 조건으로 한다. DB에서도 막으려면 `anchormind db separate-role`로 서버 전용 계정을 만들고 행 수준 보안을 켠다. 절차는 [row-level-security.md](docs/operations/row-level-security.md)에 있다.
- **저장과 전송 암호화**: 기억 본문은 PostgreSQL에 평문으로 저장된다. 디스크와 백업의 암호화는 인프라에서 한다. DB가 다른 호스트에 있으면 `PGSSLMODE`를 정해 연결을 암호화한다. 값이 없으면 평문으로 연결한다. Redis에는 세션과 토큰이 들어 있으므로 비밀번호를 걸고 외부에서 닿지 않게 한다.
- **LLM CLI**: `MEMENTO_LLM_CLI_TOOL_APPROVAL`을 기본값 `none`으로 둔다. CLI는 빈 임시 폴더에서 실행되고 gemini-cli, copilot-cli, opencode-cli는 도구를 쓰지 못한다. `all`은 서버 폴더에서 도구를 쓸 수 있게 하므로 저장되는 내용을 모두 믿을 수 있을 때만 쓴다.
- **시간 제한**: `REQUEST_TIMEOUT_MS`와 `DB_STATEMENT_TIMEOUT_MS`를 0으로 두지 않는다. 0은 제한이 없다는 뜻이라 느린 연결이나 오래 걸리는 질의가 연결을 계속 차지한다.

## 자동 검사

- 의존성: push, pull request, 매일 예약 실행에서 `npm run audit:ci`로 런타임 의존성의 취약점을 확인한다. 예외는 이유와 함께 `audit-ci.jsonc`에 적는다. 개발용을 포함한 전체 의존성은 `npm audit` 결과를 보고만 한다.
- 정적 분석: CodeQL을 쓴다.
- 의존성 갱신: Dependabot이 제안한다.
