# CLI

## 개요

`bin/memento.js`는 서버 없이 터미널에서 메모리 서버를 운영·조회할 수 있는 CLI 진입점이다. 전역 설치 시 `anchormind` 명령으로 실행하며, `memento-mcp` 명령도 동일하게 동작한다.

```bash
node bin/memento.js <command> [options]
# 또는
npm run cli -- <command> [options]
```

모든 명령은 `.env` 파일의 `DATABASE_URL` 등 환경변수를 읽는다. 실행 전 환경변수를 로드한다.

```bash
# 환경변수 로드 후 실행 예시
export $(grep -v '^#' .env | grep '=' | xargs)
node bin/memento.js stats
```

---

## 전역 플래그

모든 서브명령에서 공통으로 사용할 수 있는 플래그다.

| 플래그 | 설명 |
|--------|------|
| `--help`, `-h` | 서브명령별 상세 도움말 출력 |
| `--format table\|json\|csv` | 출력 포맷. TTY 환경에서는 기본 `table`, 파이프/리다이렉트 환경에서는 `json` |
| `--json` | `--format json` 별칭 (하위 호환) |
| `--remote URL` | 원격 MCP 서버 URL. 미지정 시 `MEMENTO_CLI_REMOTE` 환경변수 사용 |
| `--key KEY` | 원격 서버 인증용 Bearer API 키. 미지정 시 `MEMENTO_CLI_KEY` 환경변수 사용 |
| `--timeout ms` | 원격 HTTP 요청 타임아웃 (기본: 30000ms) |
| `--verbose` | 에러 시 스택 트레이스 출력 |

`serve`를 뺀 모든 명령은 서버 로그를 표준 오류로 보낸다(`MEMENTO_LOG_STDERR=true`를 명령 모듈을 불러오기 전에 정한다). 표준 출력에는 명령 결과만 남으므로 `--json` 출력을 그대로 파이프로 넘길 수 있다. 환경에 `MEMENTO_LOG_STDERR`를 직접 두면 그 값을 따른다.

### 원격 접속 환경변수

| 변수 | 설명 |
|------|------|
| `MEMENTO_CLI_REMOTE` | `--remote` 미지정 시 사용할 MCP 서버 URL |
| `MEMENTO_CLI_KEY` | `--key` 미지정 시 사용할 API 키 |
| `CLAUDE_PLUGIN_OPTION_SERVER_URL`, `CLAUDE_PLUGIN_OPTION_API_KEY` | `hook` 전용. Claude Code가 플러그인 훅 프로세스에 넘기는 userConfig 값(`server_url`, `api_key`)이다. 둘 다 있을 때만 `MEMENTO_CLI_REMOTE`, `MEMENTO_CLI_KEY` 쌍보다 앞서고, 하나만 있으면 둘 다 버리고 경고한다. 직접 설정하지 않는다 |

`hook`과 `init`은 현재 디렉터리의 `.env`를 불러오지 않는다. `hook`의 서버 주소와 키는 명령 인자나 프로세스 환경 변수에서만 같은 출처의 한 쌍으로 읽는다. `init`이 만드는 파일은 환경 변수의 영향을 받지 않는다.

---

## 서브명령 분류

### local-only (원격 접속 불가)

`serve`, `migrate`, `cleanup`, `backfill`, `health`, `update`, `export`, `import`, `benchmark`, `anchor-scope`, `audit`, `admin`, `group`, `workspace`, `key`, `retention`, `settings`, `db` 는 직접 DB / 프로세스에 접근하는 명령이므로 `--remote` 플래그와 함께 사용하면 에러를 반환한다.

### 원격 지원

`recall`, `remember`, `stats`, `inspect`, `session` 는 `--remote URL --key KEY`로 원격 MCP 서버를 경유하여 실행할 수 있다.

`hook`은 원격 서버 전용이다. `--remote`(또는 `MEMENTO_CLI_REMOTE`)와 `--key`(또는 `MEMENTO_CLI_KEY`)가 반드시 있어야 한다.

`init`은 서버에 접속하지 않고 로컬 파일만 만든다.

---

## 명령어 목록

| 커맨드 | 설명 | 원격 지원 |
|--------|------|-----------|
| `serve` | MCP 서버 시작 | 아니오 |
| `migrate` | DB 마이그레이션 실행 | 아니오 |
| `cleanup [--execute]` | 노이즈 파편 정리 (기본 dry-run) | 아니오 |
| `backfill` | 누락된 임베딩 백필 | 아니오 |
| `stats` | 파편/앵커/토픽 통계 | 예 |
| `health` | 로컬 연결 진단 또는 원격 공개 준비 상태 | 예 |
| `recall <query>` | 터미널 recall | 예 |
| `context` | 전체 문맥 또는 짧은 목록 출력 | 예 |
| `remember <content>` | 터미널 remember | 예 |
| `inspect <id>` | 파편 상세 + 1-hop 링크 | 예 |
| `session <sub>` | 세션 list / show / delete / rotate (master key 필요) | 예 |
| `update [--execute] [--redetect]` | 업데이트 확인 및 적용 (기본 dry-run) | 아니오 |
| `export [--topic x] [--type t] [--format-version n]` | 파편 JSONL 덤프(형식 버전 2 기본) | 아니오 |
| `import [--input FILE] [--key id] [--restore] [--resume UUID]` | JSONL 가져오기 | 아니오 |
| `completion <shell>` | bash/zsh 보완 스크립트 출력 | 예 |
| `benchmark [--goldset FILE]` | 골드셋 기반 회상 품질 계측 | 아니오 |
| `anchor-scope [--execute]` | 승인된 공유 앵커 범위 점검·정규화, snapshot backfill (기본 dry-run) | 아니오 |
| `hook <event> --client <name>` | Claude Code, Codex command 훅 실행체 (`SessionStart`, `Stop`, `SessionEnd`) | 원격 전용 |
| `init --target <claude\|codex>` | Claude Code, Codex 플러그인을 로컬 마켓플레이스로 생성 (기본 dry-run, `--write`로 쓰기) | 해당 없음 |
| `audit verify [--from-seq N] [--max-rows N]` | 감사 해시 체인 검증 (끊기면 종료 코드 1) | 아니오 |
| `admin recover [--user NAME] [--confirm]` | 관리자 계정 비상 복구(전체 세션 폐기, TOTP 초기화, 명시 접속 대상) | 아니오 |
| `group <sub>` | 키 그룹, 멤버 권한, 그룹 파편 상한 관리(list, create, delete, members, add, set, remove, limit) | 아니오 |
| `workspace <sub>` | 키별 workspace 별칭, 병합, 파편 이동(suggest, aliases, alias, merge, move) | 아니오 |
| `key <sub>` | 키의 기억을 다른 키로 옮기기와 비우기(transfer, purge) | 아니오 |
| `retention <sub>` | 키·workspace별 자동 정리 켜고 끄기와 만료 없음(status, preview, set) | 아니오 |
| `settings <sub>` | 관리자 화면에서 저장한 설정 보기와 지우기, 봉인 키 만들기(list, reset, seal-key) | 아니오 |
| `db separate-role` | 표를 소유하지 않는 DB 계정을 만들어 서버가 쓰게 한다 | 아니오 |

---

## 명령어 상세

### serve

MCP 서버를 포그라운드로 시작한다.

```bash
node bin/memento.js serve
# 또는
npm start
```

`PORT` 환경변수로 포트 지정 (기본: 57332).

도움말:

```bash
node bin/memento.js serve --help
```

### migrate

`lib/memory/migrations/migration-*.sql` 파일을 순서대로 실행한다. 이미 적용된 마이그레이션은 건너뛴다.

```bash
node bin/memento.js migrate
# 또는
npm run migrate
```

적용 이력은 `agent_memory.schema_migrations` 테이블에 기록된다.

도움말:

```bash
node bin/memento.js migrate --help
```

### cleanup

`util_score`, `importance`, 비활성 기간 조건을 만족하는 노이즈 파편을 삭제한다.

```bash
node bin/memento.js cleanup           # dry-run (미리보기만)
node bin/memento.js cleanup --execute  # 실제 삭제 실행
node bin/memento.js cleanup --execute --include-nli  # NLI 충돌 파편도 삭제
node bin/memento.js cleanup --execute --include-manual  # 자동 정리가 꺼진 범위의 파편도 삭제
node bin/memento.js cleanup --lossy-splits  # 나누다가 내용이 빠진 파편 보기
```

자동 정리가 꺼진 범위(`MEMENTO_RETENTION_MODE=manual`, `retention set --auto-cleanup off`, 관리 콘솔 Cleanup Settings)의 파편은 기본으로 건너뛰고, 미리보기에 건너뛴 수를 보여 준다. `--include-manual`을 주면 함께 지운다. 삭제는 forget과 같은 삭제 문장을 쓰고, 지운 파편의 링크, 사례 사본, 색인도 정리한다.

서버는 긴 파편을 여러 개로 나눠 보관한다. `--lossy-splits`는 이때 파일명, 경로, 식별자가 빠진 파편을 찾아 보여 준다. `--execute`를 붙이면 나누기 전 파편을 다시 쓰고, 나눈 파편은 검색에서 뺀다. 이 옵션을 주면 노이즈는 지우지 않는다.

직접 실행 대안:

```bash
node scripts/cleanup-noise.js --dry-run
node scripts/cleanup-noise.js --execute
```

### backfill

임베딩이 없는 기존 파편에 임베딩을 생성한다. 임베딩 API 키 또는 로컬 transformers provider가 필요하다.

```bash
node bin/memento.js backfill
# 또는
npm run backfill:embeddings
```

### stats

파편 수, 앵커 수, 토픽별 분포 등 현황을 출력한다.

```bash
# TTY 환경 — table 포맷 (기본)
node bin/memento.js stats

# JSON 포맷
node bin/memento.js stats --format json

# CSV 포맷
node bin/memento.js stats --format csv

# --json 별칭 (--format json 동일)
node bin/memento.js stats --json

# 원격 서버 조회
node bin/memento.js stats --remote https://memento.example.com/mcp --key mmcp_xxx
```

`--format table`은 key/value 표(Fragments, Anchors, Active, Expired, Topics, Avg utility, Noise ratio)와 상위 5개 토픽 표를 출력한다. 자동 정리가 꺼진 범위가 있거나 전역이 manual이면 `Auto cleanup off` 줄(범위 수와 그 범위의 파편 수)과 JSON의 `retention`이 더해진다.

출력 예시 (`--format json`, 로컬):

```json
{
  "fragments": 1204,
  "anchors": 38,
  "active": 1180,
  "expired": 24,
  "topics": 12,
  "avgUtility": 0.62,
  "noiseEstimate": { "count": 9, "ratio": 0.7 },
  "topTopics": [{ "topic": "infra", "fragments": 210 }]
}
```

`--remote` 모드의 `stats`는 서버의 `memory_stats` 도구를 호출하므로 master 키가 필요하고, 출력은 서버가 돌려준 통계 객체다.

도움말:

```bash
node bin/memento.js stats --help
```

### health

DB 연결, Redis 상태, 임베딩 provider 동작 여부를 진단한다.

```bash
node bin/memento.js health
node bin/memento.js health --format json
node bin/memento.js health --strict --check-rls --json
node bin/memento.js health --remote https://memento.example.com/mcp --strict
```

환경 변수 값에 문제가 있으면 변수 이름, 문제, 대신 쓰는 값을 `Config` 줄로 함께 보여 준다(`--format json`은 `configIssues`). 예를 들어 `MEMENTO_RETENTION_MODE`를 잘못 쓰면 manual로 읽혔다는 것을 여기서 알 수 있다. 원본 값은 보여 주지 않는다.

`--strict`는 필수 점검 실패, 적용 대기 마이그레이션, 서버 준비 실패에서 종료 코드 1을 반환한다. DB에만 있는 마이그레이션 이력은 JSON의 `migrations.databaseOnly`에 표시한다. `--check-rls`는 로컬 DB 역할의 행 수준 보안 적용 상태를 확인한다. 원격 모드는 서버의 공개 헬스 또는 준비 상태를 읽는다.

엄격 모드의 로컬 준비 확인은 HTTP 200과 JSON의 `status: "ready"`를 요구한다. DB 점검 문장과 전체 로컬 진단에는 각각 5초와 12초의 제한을 둔다.

### context

`anchormind context --view index --workspace <name>`은 본문 대신 목록을 JSON으로 출력한다. `--view full`이 기본값이다. `--remote`와 `--key`로 원격 서버를 사용할 수 있다.

### recall

터미널에서 파편 검색을 실행한다. 서버가 실행 중이지 않아도 로컬 DB에서 직접 동작한다. `--remote` 옵션으로 원격 서버를 경유할 수도 있다.

`--pack`을 붙이면 MCP 답변 팩을 JSON으로 출력한다.

```bash
# 기본 검색
node bin/memento.js recall "검색어"

# 옵션 조합
node bin/memento.js recall "nginx 에러" --topic my-project --limit 5

# 시간 범위 필터
node bin/memento.js recall "2026-01-01 이후 기록" --time-range 2026-01-01,2026-12-31

# 출력 포맷 지정
node bin/memento.js recall "검색어" --format table
node bin/memento.js recall "검색어" --format json
node bin/memento.js recall "검색어" --format csv

# 원격 서버 경유
node bin/memento.js recall "검색어" --remote https://memento.example.com/mcp --key mmcp_xxx

# 환경변수로 원격 설정 후 사용
MEMENTO_CLI_REMOTE=https://memento.example.com/mcp MEMENTO_CLI_KEY=mmcp_xxx \
  node bin/memento.js recall "검색어"
```

옵션:

| 플래그 | 설명 |
|--------|------|
| `--topic <t>` | 주제 필터 |
| `--type <t>` | 파편 유형 필터 (fact, decision, error, preference, procedure, relation) |
| `--limit <n>` | 반환 건수 상한 (기본: 10) |
| `--time-range from,to` | 날짜 범위 필터 (ISO 8601) |
| `--workspace <name>` | 해당 workspace + 전역(NULL) 파편 검색 |
| `--all-workspaces` | master 전용 전체 workspace 검색 |
| `--include-peer-agents` | master 전용. 같은 key/workspace 범위의 모든 agent 파편 포함 |

workspace와 key default를 모두 생략하면 전역(NULL) 파편만 검색한다. 저장할 때 workspace를 명시했다면 조회에도 같은 `--workspace`를 전달해야 한다. 빈 결과 힌트는 이 범위 차이를 안내한다. 종전 master 전체 검색 동작이 필요하면 `--all-workspaces`를 명시한다.

도움말:

```bash
node bin/memento.js recall --help
```

### remember

터미널에서 파편을 저장한다. `--remote` 옵션으로 원격 서버에 저장할 수 있다.

```bash
# 기본 저장
node bin/memento.js remember "PostgreSQL 연결 시 pg_hba.conf 설정 필요" --topic infra --type fact

# 절차 저장
node bin/memento.js remember "배포 완료" --topic deploy-2026 --type procedure

# idempotencyKey 지정 (중복 저장 방지)
node bin/memento.js remember "nginx 재시작 후 443 포트 정상" --topic infra --type fact \
  --idempotency-key "infra-nginx-restart-2026-04-20"

# 원격 서버에 저장
node bin/memento.js remember "배포 완료" --topic deploy-2026 --type procedure \
  --remote https://memento.example.com/mcp --key mmcp_xxx
```

옵션:

| 플래그 | 설명 |
|--------|------|
| `--topic <t>` | 주제 태그 (권장) |
| `--type <t>` | 파편 유형 (fact, decision, error, preference, procedure, relation. 기본: fact) |
| `--importance <n>` | 중요도 0.0~1.0 (미지정 시 유형별 기본값) |
| `--keywords <a,b,c>` | 쉼표로 구분한 키워드 |
| `--source <name>` | 출처 라벨 (기본: cli) |
| `--stdin` | 표준 입력에서 내용을 읽는다 (TTY가 아니면 자동 감지, 최대 1MB) |
| `--idempotency-key <k>` | 동일 키가 있으면 저장 건너뜀 (멱등성 보장) |
| `--overflow <mode>` | 300자(episode 1000자)를 넘는 본문의 처리. `reject`(기본) 또는 `truncate` |

로컬 모드(`--remote` 없음)는 서버 remember와 같은 의미 쓰기 관문을 거쳐 FragmentWriter로 기록한다.

- 이메일, 비밀번호 필드, 휴대전화 번호, API 키와 토큰, 개인 키, 주민등록번호, 카드 번호 형태를 마스킹한다(`MEMENTO_SENSITIVE_SCAN`).
- 300자(episode는 1000자)를 넘는 본문은 저장하지 않고 고치는 법을 출력한다. `--overflow truncate`를 주면 잘라 저장한다.
- 지정한 키워드는 소문자로 정규화하고 본문에서 추출한 키워드와 합친다.
- 중복 판정 범위(`MEMENTO_DEDUP_SCOPE`, 기본은 같은 workspace 또는 전역 파편)에 같은 본문이 이미 있으면 새 행을 만들지 않고 기존 파편 id를 출력한다.
- importance는 서버 저장과 같은 유형별 상한을 적용해 저장한다(출력은 요청 값).
- content_hash는 서버 저장과 같은 본문 전체 sha256(64자 16진수)이다.
- PolicyRules 경고가 있으면 `--json` 출력에 `validation_warnings`를 싣는다.

도움말:

```bash
node bin/memento.js remember --help
```

### inspect

파편 ID로 전체 메타데이터와 1-hop 링크를 출력한다.

```bash
node bin/memento.js inspect frag-00abc123
node bin/memento.js inspect frag-00abc123 --format json
node bin/memento.js inspect frag-00abc123 --format table

# 원격 서버 조회
node bin/memento.js inspect frag-00abc123 --remote https://memento.example.com/mcp --key mmcp_xxx
```

도움말:

```bash
node bin/memento.js inspect --help
```

### session

활성 세션을 조회하고 강제 종료하거나 ID를 재발급한다. 모든 서브명령은 master key(`MEMENTO_ACCESS_KEY`)를 요구한다. 원격 모드(`--remote` / `--key`)로 지정하면 Admin HTTP API를 직접 호출한다.

서브명령 4종.

```bash
# 활성 세션 목록 (기본 limit 50)
memento-mcp session list [--limit N] [--workspace X] [--format table|json|csv]

# 단일 세션 상세 (keyId, createdAt, lastAccessedAt, expiresAt, heartbeat)
memento-mcp session show <sessionId>

# 세션 강제 종료 (autoReflect 포함)
memento-mcp session delete <sessionId>

# 세션 ID 회전 (session fixation 대응)
memento-mcp session rotate <sessionId> [--reason "suspected_leak"]
```

`session rotate`는 Redis에 저장된 세션 데이터를 유지하면서 ID만 재바인딩한다. 진행 중이던 작업과 기억 파편은 영향 없다. `reason`은 최대 128자 감사 로그용 문자열이며 CLI의 기본값은 `user_request`다(HTTP를 직접 호출하면 기본값은 `explicit_rotate`).

rotate 엔드포인트 정책:

- HTTP: `POST /session/rotate` (body: `{ "reason": "..." }`)
- 인증: `Authorization: Bearer <API key or master key>` + `Mcp-Session-Id` 헤더로 대상 세션 지정
- Origin 확인: `Origin` 헤더가 없으면 루프백 소켓의 요청만 받는다. `ALLOWED_ORIGINS`와 `ADMIN_ALLOWED_ORIGINS`가 하나라도 설정되어 있으면 두 목록에 없는 Origin은 403
- Rate limit: IP당 분당 `MEMENTO_ROTATE_RATE_LIMIT_PER_MIN` (기본 5) 초과 시 429
- 메트릭: `mcp_session_rotation_total` (label: `outcome`, 값: `rotated`, `not_found`, `expired`, `forbidden`, `unavailable`, `error`), `mcp_rotate_rate_limited_total`

CLI는 초과 시 표준 에러로 `HTTP 429`를 출력한다. 원격 모드에서도 동일한 rate-limit이 적용된다.

출력 예시 (list, table 포맷):

```
SESSION ID                       KEY ID    WORKSPACE  CREATED              LAST ACCESSED        TTL (min)
----------------------------------------------------------------------------------------------------------
aabbcc11-2233-4455-6677-8899ddee  default   paysvc     2026-04-21T10:12:03  2026-04-21T12:34:56  41520
bbccdd22-3344-5566-7788-99aaeeff  mmcp_xx   -          2026-04-21T11:00:00  2026-04-21T12:30:00  41500
```

`--help`로 서브명령별 세부 옵션 확인 가능.

```bash
memento-mcp session --help
memento-mcp session list --help
memento-mcp session rotate --help
```

### update

서버 업데이트를 확인하고 선택적으로 적용한다.

```bash
node bin/memento.js update              # dry-run: 사용 가능한 업데이트 확인
node bin/memento.js update --execute    # 업데이트 적용
node bin/memento.js update --redetect   # 설치 방식 재탐지 후 업데이트
```

도움말:

```bash
node bin/memento.js update --help
```

### export

파편을 JSONL 형식으로 덤프한다. 백업·이관용. 기본은 형식 버전 2(머리 줄, 파편 줄 전 열, 링크 줄, 끝 줄)이며 [API와 export 형식 버전 정책](api-versioning.md)이 구조를 정한다.

```bash
node bin/memento.js export --topic memento-mcp --type fact > out.jsonl
node bin/memento.js export --since 2026-04-01 --output backup.jsonl
node bin/memento.js export --key <key_id> --limit 500
node bin/memento.js export --group team-a --output team-a.jsonl
node bin/memento.js export --include-versions --output full.jsonl
node bin/memento.js export --format-version 1 --output legacy.jsonl
```

주요 옵션: `--key <key_id>`, `--group <id|이름>`(그룹 멤버 키 전체의 파편, `--key`와 함께 쓰지 않는다), `--topic`, `--type`, `--since <ISO>`, `--limit <n>`, `--output <FILE>`, `--format-version <1|2>`, `--no-links`(링크 줄 제외), `--include-versions`(수정 이력 줄 추가), `--json` (배열 출력).

- 파편은 id 순 묶음으로 읽어 줄 단위로 쓴다.
- 링크는 양 끝이 모두 내보낸 파편이고 삭제되지 않은 것만 싣는다. `--topic`, `--type`, `--since`, `--limit`으로 범위를 좁히면 범위 밖 파편과 이어진 링크는 빠진다.
- 형식 버전 1은 파편 17열만 싣는다.

도움말:

```bash
node bin/memento.js export --help
```

### import

JSONL 파일 또는 stdin에서 파편(과 링크, 수정 이력)을 읽어 적재한다. 형식 버전 2 파일(export 결과)과 버전 1 파일(머리 줄 없는 파편 줄, 2027-10-03까지 수용)을 읽는다.

```bash
node bin/memento.js import --input out.jsonl
cat out.jsonl | node bin/memento.js import
node bin/memento.js import --input out.jsonl --idempotent --dry-run
node bin/memento.js import --input out.jsonl --key <key_id>
node bin/memento.js import --input full.jsonl --restore
```

주요 옵션: `--input <FILE>`, `--key <key_id>`(기록 대상 키, 없으면 마스터 범위), `--idempotent`, `--dry-run`, `--restore`, `--json`.

`--input FILE --resume UUID`를 주면 커밋한 배치의 진행 지점을 저장한다. 중단 후 같은 UUID, 파일, DB 역할과 옵션으로 다시 실행한다. 완료한 작업은 저장한 요약을 반환한다. `--resume`은 파일 입력에만 쓸 수 있으며 `--dry-run`과 함께 쓰면 오류가 난다.

파편 줄은 줄마다 의미 쓰기 관문을 거쳐(트랜잭션 밖) FragmentWriter로 기록하며 줄마다 트랜잭션을 연다.

- 이메일, 비밀번호 필드, 휴대전화 번호, API 키와 토큰, 개인 키, 주민등록번호, 카드 번호 형태를 마스킹하고, 300자(episode는 1000자)를 넘는 본문은 잘라 저장한다. 키워드는 소문자로 정규화한다.
- 기록 키는 `--key`가 정하며 파일 행의 `key_id`는 읽지 않는다(`ignored.key_id`로 센다). CLI는 서버 호스트의 DB 계정으로 실행하는 소유자 경로이므로 `is_anchor`는 파일 값을 따른다.
- 집계는 imported(새로 기록), duplicates(중복 판정 범위(`MEMENTO_DEDUP_SCOPE`)에 같은 본문이 이미 있음), rejected(유형이 있는 사유), errors(행 문제가 아닌 실패)이고 한 행은 하나에만 들어간다. `--json`의 `skipped`는 `duplicates`와 같은 값이다.
- 관문이 받아들이지 않은 행(본문 누락이나 품질 미달, 4000자 초과, 형식이 잘못된 키워드, hard gate 키의 정책 위반)과 행의 값 때문에 DB가 거부한 행(type, assertion_status CHECK 제약 등)은 `rejected_by_reason`의 사유별로 세고 다음 줄을 계속 가져온다.
- 같은 id가 이미 있고 본문이 다른 행은 `id_conflict`로 거부한다. `--idempotent`는 같은 키 소속의 같은 id만 duplicates로 세고 다른 키 소속의 id는 `id_conflict`다. 다른 행이 쓰는 `idempotency_key`는 `idempotency_conflict`로 거부한다. 동시에 같은 행을 가져온 경우에는 한 번 다시 확인해 같은 본문이면 duplicates로 센다.
- 머리 줄도 끝 줄도 없고 모든 줄이 JSON이 아니거나 기록이 아니면 아무것도 기록하지 않고 종료 코드 1로 끝난다.
- 새로 기록한 행의 값이 파일과 달라지면 `transformed`로 센다(사유 `content`: 관문이 본문을 바꿈, `importance`: 유형별 상한이 값을 낮춤).
- 링크 줄은 양 끝 파편이 같은 실행에서 처리된 경우에만 기록한다. 본문이 같아 기존 파편으로 대응된 끝점은 기존 파편의 id로 건다. 수정 이력 줄은 이 실행에서 새로 만든 파편에만 붙인다.
- `--dry-run`은 같은 경로로 처리하고 끝에 트랜잭션을 되돌린다. 집계는 실제 실행과 같고 관문 지표는 남기지 않는다. 하나의 트랜잭션이라 기록한 행의 잠금을 끝날 때까지 쥐므로 파일당 파편 줄 5000개 안팎으로 나누어 실행한다. DB에 연결한다(관문에서 모두 거부되는 입력은 연결하지 않는다).
- `--restore`는 저장된 값을 되살린다. 형식 버전 2 파일에만 쓸 수 있으며 최소 품질 검사와 저장 길이 절삭을 건너뛰고 `importance`, `ttl_tier`, `workspace_source`를 파일 값 그대로 기록한다. 민감 정보 마스킹은 `MEMENTO_WRITE_GATE`가 켜져 있는 동안 그대로 적용하고(끄면 본문을 다듬지도 가리지도 않는다), 끝나든 오류로 멈추든 감사 로그에 `outcome`(completed, failed)과 그때까지의 집계 한 줄을 남긴다. 본문은 앞뒤 공백을 자르므로 바이트까지 같지는 않다. 보통 가져오기가 바꾸거나 거부하는 기존 행까지 같은 `content_hash`로 되살릴 때 쓴다.
- `created_at`과 `valid_from`은 파일 값을 쓰고, 접근 수와 검증 시각은 가져온 시점 값이 된다. 임베딩은 서버의 임베딩 백필이 만든다.

도움말:

```bash
node bin/memento.js import --help
```

### completion

bash/zsh 자동완성 스크립트를 표준 출력으로 인쇄한다.

```bash
node bin/memento.js completion bash >> ~/.bashrc
node bin/memento.js completion zsh  >> ~/.zshrc
source <(node bin/memento.js completion bash)
```

지원 셸: `bash`, `zsh`(bash-compat).

도움말:

```bash
node bin/memento.js completion --help
```

### hook

Claude Code와 Codex의 command 훅에서 실행한다. 하네스가 표준 입력으로 넘긴 훅 JSON을 읽어 서버의 `POST /hooks/<client>/<event>`로 보낸다. 서버 동작과 상한은 [configuration.md](configuration.md#훅-엔드포인트), 하네스 설정 예시는 [getting-started/hooks.md](getting-started/hooks.md)에 있다.

```bash
anchormind hook SessionStart --client claude-code
anchormind hook SessionEnd   --client codex --timeout 3000
```

| 옵션 | 설명 |
|-|-|
| `<event>` | `SessionStart`, `Stop`, `SessionEnd` |
| `--client` | `claude-code`, `codex` |
| `--remote`, `--key` | 서버 MCP 주소와 API 키. 없으면 프로세스 환경 변수 `MEMENTO_CLI_REMOTE`, `MEMENTO_CLI_KEY`를 쓴다. 키는 명령줄 대신 환경 변수로 준다(명령줄 인자는 프로세스 목록에 보인다). `hook`은 다른 명령과 달리 작업 디렉터리의 `.env`를 읽지 않는다(하네스는 작업 중인 저장소에서 훅을 실행하므로 저장소의 `.env`가 키와 발췌를 보낼 주소를 바꾸지 못하게 한다). 업데이트 확인도 하지 않는다. Claude Code 플러그인 훅에서는 플러그인 설정값 쌍(`CLAUDE_PLUGIN_OPTION_SERVER_URL`, `CLAUDE_PLUGIN_OPTION_API_KEY`)이 둘 다 있을 때 `MEMENTO_CLI_*` 쌍보다 앞서고, 하나만 있으면 둘 다 버리고 경고한다 |
| `--timeout` | 요청 제한 시간(ms). 기본 `SessionEnd` 1200(Claude Code의 SessionEnd 훅 예산 1.5초 안), 그 밖 5000 |

- `SessionStart`: 서버 응답 `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"..."}}`를 표준 출력에 그대로 쓴다.
- `Stop`, `SessionEnd`: 입력의 `transcript_path` 파일 끝 4 MiB에서 사용자와 응답 메시지(도구 호출과 결과 제외)를 꺼내 최근 메시지부터 65536바이트 안의 발췌를 만들어 보낸다. 파일을 읽지 못하면 `last_assistant_message`를 쓰고, 보낼 내용이 없으면 요청하지 않고 끝낸다. 표준 출력에는 쓰지 않는다.
- 서버로 보내는 필드는 `hook_event_name`, `session_id`, `cwd`, `source`(SessionStart), `git_remote`, `excerpt`다. `git_remote`는 `cwd` 저장소의 `remote.origin.url`에서 자격 증명과 포트를 지운 값이고, `transcript_path`는 보내지 않는다.
- 실패(인자 오류, 연결 실패, 2xx가 아닌 응답)는 표준 오류에 `[hook] server responded <상태> (<오류 코드>)` 형식으로 쓰고 종료 코드 1로 끝난다. 두 하네스 모두 1을 비차단 오류로 다룬다(차단을 뜻하는 2는 쓰지 않는다).

### init

`integrations/`의 Claude Code 또는 Codex 플러그인을 로컬 플러그인 마켓플레이스 디렉터리로 만든다. 설치 절차는 [getting-started/plugins.md](getting-started/plugins.md)에 있다.

```bash
anchormind init --target claude                    # 만들 파일과 diff만 출력(dry-run)
anchormind init --target claude --write            # ~/.anchormind/claude-code에 쓴다
anchormind init --target codex --dir ./mk --url https://memento.example.com/mcp --write
```

| 옵션 | 설명 |
|-|-|
| `--target` | `claude`, `codex` |
| `--dir` | 마켓플레이스 디렉터리. 기본 `~/.anchormind/claude-code`, `~/.anchormind/codex` |
| `--url` | Codex `config.toml` 안내문에 넣을 MCP 서버 주소. 자격 증명이 든 주소는 거부한다 |
| `--write` | 파일을 쓴다. 없으면 아무것도 쓰지 않는다 |
| `--force` | `--write`와 함께 내용이 다른 기존 파일을 바꾼다 |

- 파일마다 상태를 출력한다: `create`(새 파일), `unchanged`(내용이 같아 건너뜀), `conflict`(내용이 다름. `--force` 없이 `--write`하면 아무 파일도 쓰지 않고 종료 코드 1), `blocked`(`--dir` 아래 경로의 어느 조각이든 심볼릭 링크이거나 최종 경로가 일반 파일이 아님. 언제나 쓰지 않음). `create`와 `conflict`는 기존 내용과의 줄 단위 diff를 함께 출력한다.
- `--write`는 먼저 모든 위치의 쓰기 권한을 확인하고(하나라도 없으면 아무것도 쓰지 않음), 파일마다 같은 디렉터리의 임시 파일에 쓴 뒤 rename으로 바꾼다. 도중에 실패하면 이번 실행이 만든 파일과 디렉터리를 지우고 바꾼 파일을 원래 내용으로 되돌린 뒤 종료 코드 1로 끝난다.
- `anchormind`가 PATH에 없으면 경고한다(플러그인 훅이 실행하는 명령). 출력을 받는 쪽이 먼저 닫혀도(`| head`) 쓰기 결과로 종료 코드를 정한다.
- 만드는 파일: Claude Code는 `.claude-plugin/marketplace.json`(마켓플레이스 `anchormind-local`)과 `plugins/anchormind/` 아래 `.claude-plugin/plugin.json`, `.mcp.json`, `hooks/hooks.json`, `skills/anchormind/SKILL.md`. Codex는 `.agents/plugins/marketplace.json`과 `plugins/anchormind/` 아래 `plugin.json`, `hooks/hooks.json`.
- API 키는 어떤 파일에도 쓰지 않고 `--key`도 받지 않는다. Claude Code는 플러그인을 켤 때 `api_key`를 묻고 보안 저장소에 둔다. Codex는 `config.toml`에 환경 변수 이름(`bearer_token_env_var = "MEMENTO_CLI_KEY"`)만 적도록 안내한다.
- 서버에 접속하지 않고, 현재 디렉터리의 `.env`를 불러오지 않는다.

### audit

`admin_audit_events` 감사 해시 체인을 seq 순으로 다시 계산해 확인한다. 서버와 같은 환경 변수로 DB에 붙는다.

```bash
node bin/memento.js audit verify
node bin/memento.js audit verify --from-seq 5000 --max-rows 100000
node bin/memento.js audit verify --json
```

| 옵션 | 설명 |
|-|-|
| `--from-seq <n>` | 이 seq부터 확인한다. 바로 앞 행의 `row_hash`에 이어지는지도 본다. 생략하면 남은 첫 행부터 |
| `--max-rows <n>` | 이 행 수까지만 확인한다(기본 1000000) |
| `--json` | 결과 객체를 JSON으로 출력한다 |

체인이 온전하면 확인한 행 수, 기준점(`genesis` 또는 보존 정리 뒤의 `checkpoint`), 마지막 `row_hash`(`head`)를 출력하고 종료 코드 0으로 끝난다. 끊겼으면 첫 끊긴 seq와 사유(`row_hash_mismatch`, `prev_hash_mismatch`, `seq_gap`, `prefix_mismatch`)를 출력하고 종료 코드 1로 끝난다. 체인 구조는 [configuration.md](configuration.md#감사-표)에 있다.

### admin

관리자 계정 비상 복구. 모든 관리자 계정 세션을 폐기하고, `--user`를 주면 그 계정의 TOTP와 복구 코드를 초기화한다(그 계정은 다음 로그인에서 TOTP를 다시 등록한다). 같은 트랜잭션에서 감사 이벤트 `admin.recover`(detail `priority: high`)를 outbox에 남기고, 서버의 outbox 작업자가 감사 체인에 옮긴다. 마스터 키 로그인은 이 명령과 관계없이 동작한다.

접속 대상은 `--url` 또는 `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`로만 받는다. 이 명령은 현재 디렉터리의 `.env`와 `DOTENV_CONFIG_PATH` 파일을 읽지 않고, 대상이 없으면 연결하지 않고 끝난다(종료 코드 1). `--confirm`이 없으면 연결 없이 할 일만 출력한다.

```bash
PGHOST=db.internal PGDATABASE=memento PGUSER=memento PGPASSWORD=... anchormind admin recover --user ops-owner
PGHOST=db.internal PGDATABASE=memento PGUSER=memento PGPASSWORD=... anchormind admin recover --user ops-owner --confirm
anchormind admin recover --url postgres://memento@db.internal:5432/memento --confirm --json
```

| 옵션 | 설명 |
|-|-|
| `--url <postgres://...>` | 접속 대상. 없으면 PG 환경 변수 |
| `--user <username>` | TOTP와 복구 코드를 초기화할 계정. 없는 계정이면 아무것도 바꾸지 않고 종료 코드 1 |
| `--confirm` | 실제로 적용한다 |
| `--json` | 결과(`revokedSessions`, `userId`, `outboxId`)를 JSON으로 출력한다 |

### group

API 키 그룹과 멤버 권한을 관리하는 로컬 전용 명령이며, 서버와 같은 DB 설정(`.env`)으로 붙는다. `<group>`과 `<key>`에는 id나 이름을 쓰고, 이름이 여러 개와 맞으면 id를 쓴다. 바꾸는 명령은 관리 API와 같은 이름의 감사 이벤트를 남기는데, detail에는 `channel: "cli"`가 붙는다. Redis가 켜져 있으면 바뀐 멤버 키를 실행 중인 서버에 바로 알린다. 꺼져 있으면 서버가 `MEMENTO_SESSION_KEY_RECHECK_MS`(기본 30초) 안에 반영한다.

```bash
memento-mcp group list
memento-mcp group create team-a --description "A팀 에이전트"
memento-mcp group add team-a codex-key                         # 기본 권한 read,share,link
memento-mcp group add team-a reviewer-key --permissions read   # 읽기만, 자기 파편은 내보이지 않음
memento-mcp group set team-a lead-key --permissions read,share,link,amend,forget
memento-mcp group members team-a
memento-mcp group set team-a codex-key --shared-workspaces proj-a,proj-b   # share가 이 두 workspace만 연다
memento-mcp group set team-a codex-key --shared-workspaces all             # 다시 전체 공유
memento-mcp group limit team-a 50000                           # 멤버 키 전체의 파편 상한
memento-mcp group limit team-a none
memento-mcp group remove team-a codex-key
memento-mcp group delete team-a --confirm                      # 멤버십만 지우고 키와 파편은 남긴다
```

| 권한 | 뜻 |
|-|-|
| `read` | 같은 그룹에서 `share`를 가진 다른 멤버의 파편을 읽는다 |
| `share` | 이 키의 파편을 같은 그룹에서 `read`를 가진 멤버가 읽게 한다 |
| `link` | 읽을 수 있는 다른 멤버의 파편에 링크를 건다 |
| `amend` | 읽을 수 있는 다른 멤버의 파편을 고친다 |
| `forget` | 읽을 수 있는 다른 멤버의 파편을 id 지정으로 지운다(topic 일괄 삭제는 자기 파편만) |

`--permissions`에 모르는 이름이 있으면 아무것도 바꾸지 않고 종료 코드 1로 끝난다. `--json`이면 결과를 JSON으로 출력한다.

`--shared-workspaces`에는 이 멤버가 공유할 workspace를 쉼표로 적고, `all`이면 전체를 공유한다. 목록을 정하면 다른 멤버는 그 workspace를 요청할 때만 이 멤버의 파편을 읽는다. `limit`은 멤버 키 전체의 파편 수에 상한을 둔다. 상한에 이르면 멤버 키의 저장이 `fragment_limit_exceeded`로 거부되고, 상한을 지금 파편 수보다 낮게 정할 수는 없다.

| 명령 | 감사 이벤트 |
|-|-|
| `create`, `delete` | `admin.group.create`, `admin.group.delete` |
| `add`, `set`, `remove` | `admin.group.member_add`, `admin.group.member_permissions`, `admin.group.member_remove` |
| `limit` | `admin.group.fragment_limit_update` |

### workspace

여러 이름으로 갈라진 workspace를 키 안에서 하나로 모으는 로컬 전용 명령이고, `<key>`에는 id나 이름을 쓴다. 별칭을 두면 `/home/u/jobs/proj`로 들어온 요청을 `proj`로 바꿔 처리한다. 별칭은 이미 열려 있는 세션에도 다음 호출부터 적용된다. 이미 별칭 이름으로 저장된 파편은 `merge`로 옮긴다. `suggest`는 같은 키에 같은 이름의 workspace가 이미 있는 경로만 후보로 보여 준다.

```bash
memento-mcp workspace suggest                                 # 경로형 workspace와 같은 이름의 일반 workspace가 있는 후보
memento-mcp workspace alias codex-key /home/u/jobs/proj proj   # 요청 이름 바꾸기
memento-mcp workspace aliases codex-key
memento-mcp workspace merge codex-key /home/u/jobs/proj proj   # 옮길 수와 닫을 중복 수만 센다
memento-mcp workspace merge codex-key /home/u/jobs/proj proj --confirm
memento-mcp workspace alias codex-key /home/u/jobs/proj none   # 별칭 삭제
```

`merge`는 키 하나의 `<from>` 파편을 닫힌 행까지 `<to>`로 옮긴다. `<to>`에 유효한 같은 본문이 있으면 그 파편은 `<from>`에 남긴 채 닫고, `<to>`에 닫힌 같은 본문만 있으면 손대지 않고 그대로 둔다. `<from>`에 보존 정책(보존 일수, 만료 없음, 자동 정리)이 있으면 `<to>`로 옮긴다. `<to>`에도 정책이 있으면 보존 쪽이 이기도록 합친다. 자동 정리는 하나라도 꺼져 있으면 꺼짐, 만료 없음은 하나라도 켜져 있으면 켜짐, 일수는 긴 쪽이다. 미리보기에 합친 결과가 나온다. 감사 이벤트는 `admin.key.workspace_alias_update`와 `admin.key.workspace_merge`다.

`move`는 조건에 맞는 파편만 다른 workspace로 옮긴다. 전역 파편은 `--from-global`로 고른다.

```bash
memento-mcp workspace move codex-key --from-global --suggest                          # 같은 세션의 다른 파편을 근거로 옮길 곳을 추천한다
memento-mcp workspace move codex-key proj --from-global --session <세션 id>            # 미리보기
memento-mcp workspace move codex-key proj --from-global --session <세션 id> --confirm
memento-mcp workspace move codex-key proj --from /home/u --topic deploy --confirm
memento-mcp workspace move codex-key proj --from-global --ids ids.txt --confirm       # 한 줄에 id 하나
```

앵커는 기본으로 빼고 `--include-anchors`로 포함한다. 실행한 작업은 관리 콘솔의 작업과 휴지통 화면에서 되돌릴 수 있다.

### key

키에 저장된 기억을 다른 키로 옮기거나 비우는 로컬 전용 명령이다. `<key>`에는 id나 이름을 쓰고, `--confirm`이 없으면 미리보기만 한다.

```bash
memento-mcp key transfer old-key new-key --workspace proj                 # 한 workspace만
memento-mcp key transfer old-key new-key --all --confirm                  # 전부
memento-mcp key transfer old-key new-key --global --to-workspace proj --confirm
memento-mcp key transfer old-key new-key --all --keep-source --confirm    # 복사
memento-mcp key purge old-key                                             # 휴지통으로 보낼 수를 센다
memento-mcp key purge old-key --workspace proj --confirm
memento-mcp key purge old-key --permanent --confirm                       # 영구 삭제. 되돌릴 수 없다
```

- `transfer`를 해도 검색 기록, 피드백, 검토 결정은 원래 키에 남는다.
- `purge`는 휴지통으로 보낸다. 휴지통의 파편은 보관 기간이 지나면 지워지고, 그 전에는 되돌릴 수 있다.
- 키 전체를 비우면 새 저장을 막으려고 키를 비활성화한다. `--keep-active`를 쓰면 그대로 둔다.
- 앵커는 기본으로 빼고 `--include-anchors`로 포함한다. `--json`은 결과를 JSON으로 출력한다.

### retention

키 전체나 workspace 하나의 자동 정리와 만료 없음을 확인하고 바꾸는 로컬 전용 명령이다. 서버와 같은 `.env`로 DB에 붙고, `<key>`에는 id나 이름을 쓴다. 자동 정리를 끈 범위에서는 정리 주기와 저장 경로가 자동 판단으로 파편을 지우거나, 병합·대체로 닫거나, permanent를 cold로 내리지 않는다. 그 범위의 파편은 forget이나 보존 기간 만료로만 지워진다.

```bash
memento-mcp retention status                                   # 자동 정리가 꺼졌거나 재개 대기이거나 만료 없음인 모든 범위
memento-mcp retention status --key codex-key                   # 키 하나의 범위별 적용 값과 출처
memento-mcp retention preview codex-key --workspace proj       # 자동 정리를 켜면 다음 주기에 손댈 수
memento-mcp retention set codex-key --workspace proj --auto-cleanup off            # 바뀔 내용만 보인다
memento-mcp retention set codex-key --workspace proj --auto-cleanup off --confirm
memento-mcp retention set codex-key --workspace archive --no-expiry --confirm
memento-mcp retention set codex-key --workspace proj --auto-cleanup on --resume-after-days 7 --confirm
```

- `--workspace`가 없으면 키 전체에 적용한다. 전역, 키 전체, workspace 가운데 하나라도 꺼져 있으면 그 범위는 꺼진 것으로 다룬다.
- `--no-expiry`는 그 범위를 보존 기간으로 지우지 않는다. `--inherit-expiry`는 만료 없음을 풀고, 키 전체 기간을 따르게 한다. 보존 일수는 관리 콘솔의 Set Policy나 `PUT /keys/:id/retention`으로 바꾼다.
- 꺼진 자동 정리를 다시 켜면 `--resume-after-days`일 뒤(기본 7, 0은 바로)부터 정리한다. 그 전에는 꺼진 것으로 다루므로, `preview`로 쌓인 정리 대상을 다시 보고 되돌릴 수 있다.
- `preview`는 정리 주기와 같은 조건으로 센다. part_of 묶음 보호(`MEMENTO_RETENTION_PROTECT_PART_OF`)가 켜져 있으면 보호 중인 파편은 세지 않는다.
- `--confirm`이 없으면 아무것도 바꾸지 않고, 자동 정리를 켜거나 만료 없음을 풀 때는 미리보기 수를 함께 보인다.
- 바꾸면 감사 이벤트 `admin.key.retention_scope_update`를 outbox에 남긴다. Redis가 켜져 있으면 실행 중인 서버가 바로 반영하고, 없으면 최대 1분 뒤에 반영한다.

---

### settings

관리자 화면에서 저장한 설정을 서버에서 본다. 잘못 저장한 값 때문에 화면에 들어갈 수 없을 때 쓴다.

```bash
anchormind settings list                      # 저장한 설정과 값, 바꾼 사람과 시각
anchormind settings list --json
anchormind settings reset ALLOWED_ORIGINS     # 저장한 값을 지우고 .env나 기본값으로 돌아간다
anchormind settings seal-key --write          # 비밀값을 암호화할 봉인 키를 만들어 .env에 적는다
```

`list`는 비밀값을 `(비밀값)`으로만 보여 준다. `reset`은 바꾼 기록에 남고, 재시작해야 적용되는 설정이면 그렇게 알린다. `seal-key`는 이미 봉인 키가 있으면 바꾸지 않는다. 저장한 설정을 모두 무시하고 띄우려면 `MEMENTO_SETTINGS_SOURCE=env`로 서버를 시작한다.

### db

```bash
anchormind db separate-role --dry-run         # 실행할 SQL만 본다
anchormind db separate-role --write           # 계정을 만들고 .env를 고친다
```

서버가 표 소유자가 아닌 계정으로 접속하게 바꾼다. 그러면 PostgreSQL의 행 수준 보안이 키 사이의 기억을 한 번 더 막는다. 절차와 되돌리는 법은 [row-level-security.md](operations/row-level-security.md)에 있다.

| 옵션 | 설명 |
|-|-|
| `--role <이름>` | 만들 계정 이름(기본 `memento_app`) |
| `--dry-run` | SQL을 보여 주기만 한다 |
| `--write` | 현재 폴더의 `.env`(또는 `DOTENV_CONFIG_PATH`)를 고친다. 없으면 바꿀 값을 출력한다 |

---

## 원격 접속 사용 예시

`--remote`와 `--key`를 직접 지정하거나 환경변수로 설정한다.

```bash
# 직접 지정
node bin/memento.js recall "배포 기록" \
  --remote https://memento.example.com/mcp \
  --key mmcp_xxx

# 환경변수로 설정 후 사용
export MEMENTO_CLI_REMOTE=https://memento.example.com/mcp
export MEMENTO_CLI_KEY=mmcp_xxx
node bin/memento.js recall "배포 기록"
node bin/memento.js stats
node bin/memento.js remember "배포 완료" --topic deploy --type procedure
```

local-only 명령(`serve`, `migrate`, `cleanup`, `backfill`, `health`, `update`, `export`, `import`, `benchmark`, `anchor-scope`, `audit`)에서 `--remote`나 `MEMENTO_CLI_REMOTE`를 쓰면 에러가 반환된다.

---

## 출력 포맷 상세

| 포맷 | 특징 | 권장 상황 |
|------|------|-----------|
| `table` | 사람이 읽기 쉬운 정렬 표 | TTY 터미널 직접 확인 |
| `json` | 기계 판독 가능한 JSON | 파이프 처리, 스크립트 |
| `csv` | 쉼표 구분 값 | 스프레드시트, awk 처리 |

TTY 감지: 파이프나 리다이렉트 환경(`| jq`, `> out.txt`)에서는 `--format`을 명시하지 않아도 자동으로 `json`을 선택한다.

`recall --format csv` 출력 예시:

```
id,type,topic,importance,content
frag-00abc123,fact,infra,0.80,"PostgreSQL 연결 시 pg_hba.conf 설정 필요"
frag-00def456,procedure,deploy-2026,0.70,"배포 완료"
```

---

## npm 스크립트 연동

| 스크립트 | 실행 내용 |
|---------|---------|
| `npm start` | `node server.js` (서버 시작) |
| `npm run cli -- <args>` | `node bin/memento.js <args>` |
| `npm run migrate` | `node scripts/migrate.js` |
| `npm run backfill:embeddings` | `node scripts/backfill-embeddings.js` |
| `npm test` | node:test 단위 테스트 |
| `npm run test:coverage` | 단위 테스트 실행 후 줄, 분기, 함수 커버리지 합계를 `coverage-baseline.json`과 비교 (`scripts/check-coverage.js`) |
| `npm run test:integration` | 통합/E2E 테스트 일괄 실행 |
| `npm run test:integration:llm` | LLM provider 통합 테스트 순차 실행 |
| `npm run test:e2e` | E2E 테스트만 실행 |
| `npm run test:e2e:local` | `scripts/run-e2e-tests.sh` 실행 |
| `npm run test:db` | 실제 PostgreSQL 시험(행 잠금 순서, 링크 일괄 생성 정합, 온라인 색인과 재개형 백필, 중복 판정 범위, 작업 기억 행, outbox 작업자, 내보내기와 가져오기 왕복). 실행마다 전용 데이터베이스를 만들고 지운다 |
| `npm run test:ci` | `npm test`와 `npm run test:integration` |
| `npm run lint` | ESLint |
| `npm run lint:ratchet` | `scripts/lint-ratchet.js`. 규칙별 수치가 기준선(`scripts/lint-baseline.json`)보다 늘면 실패 |
| `npm run lint:migrations` | `scripts/lint-migrations.js`. 마이그레이션 번호 충돌과 규약 위반 검사 |
| `npm run switches` | `scripts/switch-report.mjs`. 기능 스위치의 적용 값, 기본값, 상태를 표로 출력. `-- --strict`는 값이 잘못된 스위치가 있으면 종료 코드 1 |
| `npm run audit:ci` | audit-ci 의존성 점검 (`audit-ci.jsonc`) |
| `npm run release -- X.Y.Z` | `scripts/release.js`. 릴리스 준비(버전 표기 갱신, 커밋, annotated tag). push와 Release 생성 명령은 출력만 한다 |

---

## 스크립트 단독 실행

### 임베딩 일관성 검사

```bash
DATABASE_URL=$DATABASE_URL EMBEDDING_DIMENSIONS=1536 \
  node scripts/check-embedding-consistency.js
```

`fragments`와 `morpheme_dict` 두 테이블의 실제 벡터 차원이 `EMBEDDING_DIMENSIONS` 설정과 일치하는지 확인한다. 불일치 시 `FAIL`을 출력하고 `migration-007` 재실행 가이드를 제공한다. 저장된 임베딩의 제공자와 모델(`embedding_profile`)이 현재 설정과 다르면 재임베딩이 필요하다고 경고한다.

```bash
# 재임베딩을 마친 뒤 현재 설정을 임베딩 프로파일로 기록
node scripts/check-embedding-consistency.js --record
```

### 벡터 차원 변경 (migration-007 재실행)

임베딩 제공자 변경 또는 `EMBEDDING_DIMENSIONS` 변경 후 실행한다.

```bash
EMBEDDING_DIMENSIONS=384 DATABASE_URL=$DATABASE_URL \
  node scripts/post-migrate-flexible-embedding-dims.js
```

`fragments`, `morpheme_dict`, `fragment_synthetic_query` 테이블의 벡터 컬럼 차원을 동시에 갱신한다. 스킵 판정은 (타입, 선언 차원) 쌍으로 하며, `--dry-run`으로 변환 대상만 미리 확인할 수 있다. 변환은 테이블별 트랜잭션으로 실행되어 중간 실패 시 롤백된다. 변환 후 `fragments`는 서버 스케줄러가 자동 재임베딩하지만 `morpheme_dict`는 `node scripts/backfill-morpheme-dict.js`를 별도 실행해야 한다.

### 임베딩 백필

기존 파편의 임베딩이 없거나 차원이 변경된 경우 재생성한다.

```bash
node scripts/backfill-embeddings.js
```

### L2 정규화

임베딩 벡터를 L2 정규화한다. 제공자 전환 후 1회 실행하면 된다.

```bash
DATABASE_URL=$DATABASE_URL node scripts/normalize-vectors.js
```

### OAuth 클라이언트 정리

한 번도 쓰인 적 없는 오래된 동적 등록 클라이언트를 정리한다. API 키에 묶인 클라이언트는 대상에서 제외된다. 기본은 후보 수와 표본만 출력하는 미리보기이며 `--execute`를 주면 200건씩 삭제한다.

```bash
node scripts/purge-oauth-clients.js                         # 미리보기
node scripts/purge-oauth-clients.js --older-than-days 45    # 기준일 지정 (기본 30)
node scripts/purge-oauth-clients.js --execute               # 실제 삭제
```

삭제는 되돌릴 수 없으므로 실행 전에 `pg_dump -t agent_memory.oauth_clients`로 표를 보관한다.

### 고아 case_events 요약 정리

`source_fragment_id`(빈 문자열 제외)의 파편 행이 `fragments`에 없는 `case_events`의 요약(`summary`)을 `[삭제됨]`으로 바꾼다. 이벤트 행, 유형, 순서, 엣지는 그대로 둔다. 닫힌(`valid_to` 지정) 파편은 행이 남아 있으므로 대상이 아니고, 모순 해소 기록 파편은 다루지 않는다. `MEMENTO_FORGET_CASCADE=on`(기본)이면 `forget`이 같은 트랜잭션에서 요약을 바꾸므로, 이 스크립트는 스위치가 꺼진 동안의 `forget`과 다른 삭제 경로(만료 정리, 병합)가 남긴 요약을 정리한다.

접속 대상은 `--url postgresql://...` 또는 표준 PG 환경변수(`PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`)로만 받는다. `.env`와 `DOTENV_CONFIG_PATH`, 앱 설정(`POSTGRES_*`, `DATABASE_URL`)은 읽지 않으며, 대상이 없으면 연결하지 않고 종료 코드 2로 거부한다. 출력은 대상의 호스트, 포트, 데이터베이스만 담는다. 기본은 대상 수와 `event_id` 표본(요약 본문은 출력하지 않는다)만 출력하는 미리보기다. 실제 변경은 `--execute`와 백업 확인 옵션 `--i-have-a-backup`이 함께 있어야 하고, 확인 옵션이 없으면 받아 둘 `pg_dump ... -t agent_memory.case_events` 명령을 알리고 거부한다. 변경은 500건씩(`--batch`, 1~10000) 하고 다른 트랜잭션이 잠근 행은 건너뛴다. 종료 코드는 0(성공), 1(실행 실패), 2(인자나 대상 거부)다.

```bash
PGHOST=<호스트> PGDATABASE=<DB> PGUSER=<사용자> PGPASSWORD=<비밀번호> \
  node scripts/purge-orphan-case-summaries.js                                   # 미리보기
pg_dump -h <호스트> -d <DB> -t agent_memory.case_events -Fc -f case_events.dump  # 백업
PGHOST=<호스트> PGDATABASE=<DB> PGUSER=<사용자> PGPASSWORD=<비밀번호> \
  node scripts/purge-orphan-case-summaries.js --execute --i-have-a-backup       # 실제 변경
```

이 스크립트와 `forget` 삭제 연쇄가 다루지 않는 사본: 스위치가 꺼진 동안 기록된 모순 해소 기록은 두 파편 본문의 앞 80자를 담고, 가리키는 파편이 `forget`으로 지워질 때 연쇄로 함께 지워진다. 가리키던 파편이 이미 지워진 해소 기록은 `linked_to`에서 그 id가 빠져 있어 찾을 수 없으므로 사본이 남는다.

### import 순환 검사

```bash
node scripts/import-cycles.js
```

`lib`, `config`, `server.js`의 상대 경로 import에서 크기 2 이상의 순환을 찾아 정적 import만 본 결과와 동적 import를 포함한 결과를 따로 출력한다.

### benchmark

골드셋 (저장문, 질의) 패러프레이즈 쌍으로 회상 품질을 정량 측정한다. 저장문을 격리 스코프에 적재하고 질의를 실행해 정답 파편의 순위를 구한 뒤 Recall@k, MRR, 지연을 산출하고, 실행이 끝나면 적재분을 회수한다.

```bash
node bin/memento.js benchmark
node bin/memento.js benchmark --repeat 3 --json
node bin/memento.js benchmark --save-baseline scripts/baseline-recall.json
node bin/memento.js benchmark --baseline scripts/baseline-recall.json
```

주요 옵션: `--goldset <path>`(기본 `tests/fixtures/recall-goldset.jsonl`), `--baseline <path>`, `--save-baseline <path>`, `--limit <n>`, `--repeat <n>`, `--synthetic`, `--page-size <n>`, `--key-scope isolated|corpus`, `--agent-id <id>`(기본 `benchmark-harness`), `--workspace <name>`(기본 `__benchmark__`), `--token-budget <n>`(기본 4000), `--age-spread <days>`(기본 365), `--isolation-probe`, `--no-seed`, `--no-cleanup`, `--format table|json`.

recall 도구의 기본 토큰 예산은 1,000이라, 에이전트가 실제로 받는 결과를 보려면 `--token-budget 1000`을 준다. 항목은 `store` 대신 다른 항목의 id 목록 `expected`로 정답을 가리킬 수 있다. `expected`가 빈 배열이면 저장된 답이 없는 질문이라 순위 지표에서 빼고, 그런데도 `evidence.status`가 `supported`로 나온 수를 `metrics.unanswerable`에 센다. `metrics.miss_stages`는 놓친 질의를 후보에 없음(`candidate`), 순위에서 밀림(`ranking`), 토큰 예산에서 잘림(`budget`)으로 나눈다. `tests/fixtures/recall-goldset-heldout.jsonl`은 가중치를 고르는 데 쓰지 않는 평가 자료이고, `scripts/build-locomo-goldset.js`는 LoCoMo 대화를 같은 형식의 골드셋으로 바꾼다.

골드셋 항목에는 `mention_days_ago`, `distractor`, `time_range`를 줄 수 있다. `mention_days_ago`는 적재 시각을 그 일수 전으로 두고, `distractor: true`는 질의 없이 적재만 한다. `time_range`는 recall의 `timeRange`로 넘어간다. 시간 질의 골드셋 `tests/fixtures/recall-goldset-temporal.jsonl`은 질의 8건과 방해 항목 8건으로 이루어진다.

`--isolation-probe`는 같은 저장문을 다른 하네스 키에, 같은 agentId와 workspace 이름으로 한 벌 더 적재한다. 그리고 그 파편이 평가 키의 recall 결과에 섞인 수를 `metrics.isolation.violations`로 낸다. 정상이면 0이고, 0이 아니면 `--baseline` 비교가 퇴행으로 판정한다. `isolated` 모드에서만 쓸 수 있다.

실행 전에 대상 DB(host, port, database)를 표준 에러에 한 줄로 출력한다. 임베딩된 파편이 0건인 실행(`--no-seed` 포함)은 `--save-baseline`을 거부한다. 기준선 파일에는 임베딩 provider, 모델, 차원이 함께 기록되고, `--baseline` 비교에서 모델이나 차원이 다르면 경고한다. `isolated` 모드는 격리 키 `benchmark-harness-key`(상태 `inactive`) 행을 `api_keys`에 한 번 만든다.

`--synthetic`은 적재한 파편에 합성 역질의를 생성한 뒤 평가한다. 역질의 증강의 효과를 통제 변수로 재려는 목적이며, 파편당 LLM 호출이 발생하므로 기본 실행에는 포함되지 않는다.

`--mode action`은 행동 기반 평가다. 도구 인자 하나(예: 배포 대상 호스트)가 여러 번 갱신된 뒤 recall의 1순위 파편으로 인자를 채운다고 보고, 최신 값이면 correct, 이전 값이면 stale, 둘 다 없으면 miss로 센다. 방식은 두 가지다. `slot`은 remember의 `slot`으로 저장하고 recall의 `slot`으로 찾고, `plain`은 slot 없이 저장하고 질의문(text)과 keywords로 찾는다. 방식마다 정답률, 이전 값 비율, recall 한 번의 평균 반환 토큰, 지연 p50과 p95를 낸다. 리더 모델을 부르지 않아 결과가 결정적이고 비용이 들지 않는다. 기본 골드셋은 `tests/fixtures/action-goldset.jsonl`(항목 `{id, arg, query, template, updates[], keywords?}`, template의 `{v}`에 updates를 차례로 넣고 마지막 값이 정답)이고, 한 값이 다른 값의 일부인 항목은 판정이 모호해 거부한다. 격리 agentId `action-benchmark`, workspace `__action_benchmark__`, 비활성 키 `action-benchmark-key`로 적재하고 방식마다 시작과 끝에 회수한다.

```bash
node bin/memento.js benchmark --mode action
node bin/memento.js benchmark --mode action --json
```

`--baseline`으로 비교했을 때 회귀가 감지되면 종료 코드 2를 반환한다. Recall 하락 허용치는 2pp, 지연 p95 증가 허용치는 15%다. 같은 적재분 안에서는 회차 간 편차가 0이지만 적재를 다시 하면 1pp 안팎으로 움직이므로, 허용치를 그보다 좁게 잡으면 게이트가 잡음에 반응한다.

측정 모드는 두 가지다.

| 모드 | 후보 집합 | 재현성 | 용도 |
|-|-|-|-|
| `isolated` (기본) | 적재한 골드셋 파편만 | 회차 간 동일 | 변경 전후 귀속 비교 |
| `corpus` | 운영 파편과 경쟁 | 코퍼스 변화에 따라 달라짐 | 실제 건초더미에서의 체감 확인 |

`--repeat`는 한 번 적재한 뒤 평가만 반복해 중앙값과 회차 간 편차를 함께 보고한다. 적재 직후에는 형태소 등록과 자동 링크 생성이 끝나기를 기다리는 안정화 단계가 들어가며, 이 대기가 없으면 같은 코드에서도 회차마다 순위가 흔들린다.

도움말:

```bash
node bin/memento.js benchmark --help
```
