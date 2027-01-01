# 문제 해결

먼저 `node bin/memento.js health --format table`을 실행해 DB, Redis, 임베딩, 마이그레이션, 서버 가운데 어디가 문제인지 본다.

## 설치

### `extension "vector" is not available`

- 원인: PostgreSQL에 pgvector 패키지가 설치되어 있지 않다.
- 해결: PostgreSQL 버전에 맞는 pgvector를 설치하고, 슈퍼유저로 `CREATE EXTENSION IF NOT EXISTS vector`를 실행한다. pgvector가 들어 있는 `pgvector/pgvector:pg15` 이미지를 써도 된다.

### `type "vector" does not exist`

- 원인: 확장을 만들지 않고 `npm run migrate`를 실행했다.
- 해결: 서버가 쓰는 데이터베이스에 접속해 `CREATE EXTENSION IF NOT EXISTS vector`를 실행하고 다시 마이그레이션한다.

### `psql` 명령을 찾을 수 없다

- 원인: PostgreSQL 클라이언트가 없거나 PATH에 없다.
- 해결: PostgreSQL 클라이언트를 설치한다. Windows에서는 PostgreSQL의 `bin` 폴더를 PATH에 넣는다. DB를 컨테이너로 띄웠으면 `docker exec anchormind-db psql -U postgres -d memento`로 대신한다.

### `npm install`이 `onnxruntime-node`에서 실패한다

- 원인: CUDA 11 환경에서는 설치 스크립트가 맞는 GPU 파일을 찾지 못한다.
- 해결: `npm install --onnxruntime-node-install-cuda=skip`으로 설치한다. 모델은 CPU로 돌기 때문에 GPU 파일이 없어도 된다.

## 서버 기동

### 종료 코드 78로 바로 끝난다

로그의 `[Startup]` 줄에 이유가 나온다.

| 로그 | 해결 |
|-|-|
| `MEMENTO_ACCESS_KEY가 설정되지 않았습니다` | `.env`에 키를 넣는다. 개발용으로 인증 없이 쓰려면 `MEMENTO_AUTH_DISABLED=true`를 적는다. 이때는 이 컴퓨터에서만 접속된다 |
| `MEMENTO_CONFIG_STRICT=true: ...` | 바로 위 줄에 나온 환경 변수의 값을 고친다 |
| `MEMENTO_DB_REQUIRE_RLS: ...` | DB 계정과 테이블 정책을 [행 수준 보안](../operations/row-level-security.md)대로 맞춘다 |

### `임베딩 열과 설정이 맞지 않습니다`를 출력하고 멈춘다

- 원인: DB의 벡터 열 차원과 `EMBEDDING_DIMENSIONS`가 다르다. 새로 설치하면 1536차원으로 만들어지므로 다른 차원의 모델을 쓰면 이 메시지가 나온다. 차원이 섞이면 검색이 망가지므로 서버가 뜨지 않는다.
- 해결(저장한 기억이 없을 때): `node scripts/post-migrate-flexible-embedding-dims.js`를 실행하고 서버를 띄운다.
- 해결(기억이 있을 때): 임베딩 설정을 바꾼 적이 없는지 먼저 본다. 실수로 바뀌었으면 되돌린다. 정말 바꾸려는 것이면 위 명령이 기존 임베딩을 모두 지우므로 [임베딩](../embedding.md)의 전환 순서를 따른다.

### `EMBEDDING_PROVIDER=transformers이면 API 키는 설정하지 마십시오`

- 원인: 로컬 임베딩을 켰는데 `OPENAI_API_KEY`, `GEMINI_API_KEY`, `EMBEDDING_API_KEY`, `CF_API_TOKEN` 가운데 하나가 있다. 셸에 내보낸 값도 읽는다.
- 해결: 로컬 임베딩을 쓰려면 그 키를 지우고, 외부 API를 쓰려면 `EMBEDDING_PROVIDER`를 바꾼다.

### 포트 57332가 이미 쓰이고 있다(`EADDRINUSE`)

- 원인: 다른 프로세스가 같은 포트를 쓴다. 이미 떠 있는 AnchorMind일 때가 많다.
- 해결: `lsof -i :57332`(Windows는 `netstat -ano | findstr 57332`)로 프로세스를 찾아 끝내거나 `.env`의 `PORT`를 바꾼다.

### DB에 접속하지 못한다

- 원인: 주소, 계정, 비밀번호가 틀렸거나 방화벽에 막혔다.
- 해결: `psql "$DATABASE_URL" -c "SELECT 1;"`로 같은 주소에 접속되는지 본다. 비밀번호에 `@`, `/`, `#` 같은 문자가 있으면 `DATABASE_URL`에는 퍼센트 인코딩으로 적는다. `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`도 같은 값인지 확인한다.

### systemd에서 서버가 계속 다시 시작된다

- 원인: nvm으로 설치한 Node.js는 systemd의 PATH에 없다.
- 해결: `ExecStart`에 Node.js 실행 파일의 전체 경로를 적고(`which node`로 확인), `WorkingDirectory`를 저장소 최상위로 둔다. 서버는 그 폴더의 `.env`를 읽는다.

### `/health/ready`가 503이다

- 원인: DB가 `MEMENTO_HEALTH_READY_DB_TIMEOUT_MS`(기본 2000) 안에 응답하지 않으면 `db_timeout`, 접속에 실패하면 `db_error`가 나온다.
- 해결: DB 상태와 부하를 본다. `/health/live`는 DB와 관계없이 200이므로 프로세스를 다시 시작할지는 `/health/live`로 판단한다.

## 연결과 인증

### `401 Unauthorized`

- 원인: `Authorization: Bearer` 뒤의 값이 서버의 `MEMENTO_ACCESS_KEY`나 활성 API 키와 다르다.
- 해결: `.env`를 고친 뒤 서버를 다시 시작했는지, API 키가 만료되거나 꺼지지 않았는지 확인한다.

### `404 Session not found`

- 원인: 세션이 만료됐거나, API 키가 꺼지거나 지워졌다. 서버는 키 상태를 `MEMENTO_SESSION_KEY_RECHECK_MS`(기본 30000)마다 다시 확인하고 꺼진 키의 세션을 닫는다. 직접 만든 클라이언트가 UUID가 아닌 세션 id를 보내도 거부된다(`MEMENTO_SESSION_ID_POLICY=enforce`).
- 해결: 키가 활성 상태인지 보고 클라이언트를 다시 연결한다. 직접 만든 클라이언트는 `initialize`부터 다시 보내고 응답 헤더의 `MCP-Session-Id`를 쓴다.

### 웹 클라이언트에서 `invalid_client`

- 원인: API 키를 OAuth 클라이언트 ID에 넣었거나 시크릿을 비웠다.
- 해결: 클라이언트 ID에는 알아보기 쉬운 이름을, 클라이언트 시크릿에는 API 키를 넣는다([클라이언트별 연결](clients.md)).

### 관리자 계정 로그인이나 TOTP 등록이 503 `totp_seal_key_missing`

- 원인: TOTP 비밀을 암호화하는 `MEMENTO_ADMIN_SEAL_KEY`가 없거나 형식이 틀렸다.
- 해결: `node bin/memento.js settings seal-key --write`로 만들고 서버를 다시 시작한다. 마스터 키 로그인은 이 키가 없어도 된다.
- TOTP 기기를 잃어버렸으면 서버에서 `anchormind admin recover --user <이름> --confirm`을 실행한 뒤 다시 등록한다.

## 저장과 검색

### `remember`가 workspace 때문에 거부된다

- 원인: 호출, 세션, 키 어디에도 프로젝트 이름이 없다. 이름 없이 저장하면 모든 프로젝트의 검색 결과에 섞이므로 받지 않는다(`MEMENTO_MISSING_WORKSPACE=reject`).
- 해결: 호출에 `workspace`를 넣거나, 클라이언트 설정에 `X-Memento-Workspace` 헤더를 넣거나, 키에 `default_workspace`를 정한다. 모든 프로젝트에서 쓸 기억이면 `workspace: ""`로 저장한다.

### 저장했는데 `recall`에 안 나온다

- 저장할 때와 찾을 때의 `workspace`가 같은지 본다.
- `remember` 응답에 `duplicate_of`가 있으면 같은 문장이 이미 있어서 새로 저장하지 않은 것이다. 그 기억이 다른 `workspace`에 있으면 [설치 가이드](../INSTALL.md)의 4번에 있는 `finish-dedup-scope.mjs`를 실행한다. 그 뒤로는 `workspace`마다 따로 저장된다.
- Redis 없이 쓰면 새 기억의 임베딩을 5분마다 만든다. 그 전에는 키워드나 본문에 있는 낱말로 찾는다.
- 결과에 `pending_review: true`가 있으면 아래 항목을 본다.

### 저장한 기억이 `pending_review`로 나온다

- 원인: 에이전트의 지시를 덮어쓰려는 문구, 신뢰 등급이 낮은 앵커, `preference`, `procedure`, `anchor` 권한이 없는 앵커 요청은 사람이 확인할 때까지 대기 상태로 저장된다(`MEMENTO_REVIEW_QUEUE=on`). 승인 전에는 저장한 키의 `recall`에만 보인다.
- 해결: 관리자 화면의 **검토 대기**에서 승인하거나 거절한다. API로는 `GET /v1/internal/model/nothing/review`로 목록을 보고 `POST /v1/internal/model/nothing/review/:id/approve`나 `.../reject`를 부른다. 30일 동안 결정하지 않으면 자동으로 거절된다.
- 앵커를 자주 쓰는 키에는 관리자 화면에서 `anchor` 권한을 준다. 최근 90일 동안 앵커를 만든 키에 한꺼번에 주려면 `node scripts/grant-anchor-permission.js --apply`를 쓴다. 사용자가 직접 말한 내용을 신뢰 등급 3으로 저장하려면 키에 `trusted_origin` 권한을 주고 `origin: "user_stated"`를 보낸다.

### 본문에 있는 낱말로 못 찾는다

- 원인: 본문 검색은 색인 `idx_fragments_content_tokens`가 있어야 동작한다. 마이그레이션이 덜 됐거나, `MEMENTO_LEXICAL_CHANNEL=off`이거나, 오래된 기억에 검색용 낱말이 아직 채워지지 않았다.
- 해결: `npm run migrate`를 실행하고, 오래된 기억은 `node scripts/backfill-content-tokens.mjs --confirm`으로 채운다. 이 스크립트는 `.env`를 읽지 않으므로 `--url`이나 `PGHOST`, `PGDATABASE` 같은 변수로 DB를 지정한다. 기억이 많은 DB는 색인을 만드는 동안 쓰기가 멈추지 않게 [온라인 마이그레이션](../operations/online-migration.md)의 순서를 따른다.
- 확인: `/metrics`의 `memento_lexical_tokens_coverage_ratio`가 1이면 다 채워진 것이다.

## Windows

### curl 예시를 붙여 넣으면 JSON 오류가 난다

- 원인: PowerShell은 따옴표를 Bash와 다르게 처리한다.
- 해결: WSL2나 Git Bash에서 실행하거나 [Windows 설치](windows.md)의 PowerShell 예시를 쓴다.
