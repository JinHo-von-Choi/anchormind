# CLI

터미널에서 서버를 띄우고, 기억을 찾거나 저장하고, 키와 정리 설정을 관리하는 명령이다. 대부분의 명령은 서버를 거치지 않고 DB에 직접 붙으므로 서버가 꺼져 있어도 동작한다.

```bash
anchormind <command> [options]             # 전역 설치. memento-mcp도 같은 명령이다
node bin/memento.js <command> [options]    # 저장소에서 바로 실행
npm run cli -- <command> [options]
```

명령은 서버와 같은 설정을 쓴다. 현재 디렉터리의 `.env`를 읽으므로 `.env`가 있는 폴더에서 실행하거나 `DOTENV_CONFIG_PATH`로 파일을 지정한다. 셸에 이미 있는 환경 변수가 `.env`보다 앞선다. `hook`, `init`, `admin`은 `.env`를 읽지 않는다. 기억과 키를 다루는 명령에는 관리자 화면에서 저장한 설정도 적용된다.

명령마다 `--help`를 붙이면 옵션 설명이 나온다.

## 명령 목록

"원격"이 "예"인 명령은 `--remote`로 다른 서버에 붙을 수 있다. "아니오"인 명령은 DB나 프로세스를 직접 다루므로 서버가 있는 호스트에서 실행한다.

| 명령 | 하는 일 | 원격 |
|-|-|-|
| [`serve`](#serve) | 서버를 시작한다 | 아니오 |
| [`migrate`](#migrate) | DB 마이그레이션을 적용한다 | 아니오 |
| [`health`](#health) | DB, Redis, 임베딩 설정, 서버 상태를 점검한다 | 예 |
| [`update`](#update) | 새 버전을 확인하고 적용한다 | 아니오 |
| [`settings`](#settings) | 관리자 화면에서 저장한 설정을 보거나 지운다 | 아니오 |
| [`db`](#db) | 행 수준 보안이 적용되는 DB 계정을 만든다 | 아니오 |
| [`admin`](#admin) | 관리자 계정을 비상 복구한다 | 아니오 |
| [`audit`](#audit) | 감사 기록이 변조되지 않았는지 확인한다 | 아니오 |
| [`recall`](#recall) | 기억을 검색한다 | 예 |
| [`context`](#context) | 세션을 시작할 때 받는 기억을 출력한다 | 예 |
| [`remember`](#remember) | 기억을 저장한다 | 예 |
| [`inspect`](#inspect) | 파편 하나와 연결된 파편을 본다 | 예 |
| [`stats`](#stats) | 파편 수와 주제별 분포를 본다 | 예 |
| [`session`](#session) | 접속 중인 세션을 보거나 끊는다 | 예 |
| [`group`](#group) | 키 그룹과 멤버 권한을 관리한다 | 아니오 |
| [`workspace`](#workspace) | 갈라진 workspace를 합치거나 파편을 옮긴다 | 아니오 |
| [`key`](#key) | 키의 기억을 다른 키로 옮기거나 비운다 | 아니오 |
| [`retention`](#retention) | 자동 정리와 만료를 범위별로 켜고 끈다 | 아니오 |
| [`cleanup`](#cleanup) | 쓸모없는 짧은 파편을 지운다 | 아니오 |
| [`backfill`](#backfill) | 빠진 임베딩을 채운다 | 아니오 |
| [`export`](#export), [`import`](#import) | 기억을 파일로 내보내고 가져온다 | 아니오 |
| [`anchor-scope`](#anchor-scope) | 다른 에이전트에서 안 보이는 앵커를 공유 범위로 옮긴다 | 아니오 |
| [`hook`](#hook) | Claude Code, Codex의 훅에서 실행된다 | 원격만 |
| [`init`](#init) | Claude Code, Codex 플러그인을 만든다 | 접속 안 함 |
| [`completion`](#completion) | 셸 자동완성 스크립트를 출력한다 | 접속 안 함 |
| [`benchmark`](#benchmark) | 검색 품질을 잰다 | 아니오 |

삭제하거나 옮기는 명령은 미리보기가 기본이다. `--execute`나 `--confirm`을 붙여야 실제로 바뀐다.

## 공통 옵션

| 옵션 | 설명 |
|-|-|
| `--help`, `-h` | 명령의 도움말을 출력한다 |
| `--format table\|json\|csv` | 출력 형식. 터미널에서는 `table`, 파이프나 파일로 보내면 `json`이 기본이다 |
| `--json` | `--format json`과 같다 |
| `--remote <URL>` | 접속할 서버의 MCP 주소 |
| `--key <KEY>` | 원격 서버의 API 키 |
| `--timeout <ms>` | 원격 요청 제한 시간. 기본 30000이고 `health`는 5000이다 |
| `--verbose` | 오류가 나면 스택 트레이스를 함께 출력한다 |

명령이 실패하면 종료 코드 1로 끝난다. 결과는 표준 출력으로, 서버 로그는 표준 오류로 나오므로 `--json` 출력을 바로 `jq`에 넘길 수 있다. 로그 위치를 바꾸려면 `MEMENTO_LOG_STDERR`를 직접 정한다.

표에서는 긴 값이 잘린다. 스크립트에서 읽을 때는 `json`을 쓴다.

### 원격 접속 환경변수

| 변수 | 설명 |
|-|-|
| `MEMENTO_CLI_REMOTE` | `--remote`를 안 줬을 때 쓰는 서버 주소 |
| `MEMENTO_CLI_KEY` | `--key`를 안 줬을 때 쓰는 API 키 |

```bash
export MEMENTO_CLI_REMOTE=https://memento.example.com/mcp
export MEMENTO_CLI_KEY=mmcp_xxx
anchormind recall "배포 기록"
```

명령줄 인자는 프로세스 목록에 보이므로 키는 환경 변수로 주는 편이 안전하다. `MEMENTO_CLI_REMOTE`가 설정된 셸에서는 원격을 쓰지 않는 명령이 오류로 끝난다. 그 명령을 쓰려면 변수를 지운다.

## 서버와 DB

### serve

서버를 포그라운드로 시작한다. `npm start`와 같고 포트는 `PORT`(기본 57332)로 정한다.

```bash
anchormind serve
```

### migrate

아직 적용하지 않은 마이그레이션을 번호 순서로 적용한다. 적용한 파일은 `agent_memory.schema_migrations`에 기록되어 다시 실행해도 건너뛴다. 업그레이드 순서는 [업그레이드 노트](operations/upgrade-notes.md)에 있다.

```bash
anchormind migrate
```

### health

DB, Redis, 임베딩 설정, 마이그레이션, 실행 중인 서버를 점검한다. 환경 변수 값이 잘못됐으면 변수 이름, 문제, 대신 쓰는 값이 `Config` 줄(JSON은 `configIssues`)에 나온다. 임베딩은 설정만 확인하고 제공자를 호출하지는 않는다.

```bash
anchormind health
anchormind health --strict --check-rls --json
anchormind health --remote https://memento.example.com/mcp --strict
```

| 옵션 | 설명 |
|-|-|
| `--strict` | 점검 실패, 적용 대기 마이그레이션, 준비되지 않은 서버가 있으면 종료 코드 1. DB 점검은 5초, 전체는 12초 안에 끝난다 |
| `--check-rls` | DB 계정에 행 수준 보안이 적용되는지 확인한다. 로컬에서만 쓴다 |

DB에만 있고 파일이 없는 마이그레이션은 JSON의 `migrations.databaseOnly`에 나온다. 원격에서는 키 없이 서버의 `/health`를, `--strict`면 `/health/ready`를 읽는다.

### update

새 버전이 있는지 확인하고 실행할 명령을 보여 준다.

```bash
anchormind update              # 확인만 한다
anchormind update --execute    # 내려받기, 설치, 마이그레이션을 단계마다 물어보고 적용한다
```

설치 방식(git, npm, npx)을 잘못 판단하면 `--redetect`로 다시 찾는다. 다른 명령도 실행 뒤에 새 버전이 있으면 한 줄로 알려 준다. 이 확인은 `UPDATE_CHECK_DISABLED=true`로 끄고, 간격은 `UPDATE_CHECK_INTERVAL_HOURS`(기본 24)로 바꾼다. GitHub 요청 한도에 걸리면 `GITHUB_TOKEN`을 준다.

### settings

관리자 화면에서 저장한 설정을 터미널에서 보고 지운다. 잘못 저장한 값 때문에 화면에 들어갈 수 없을 때 쓴다.

```bash
anchormind settings list                      # 저장한 값, 바꾼 사람과 시각. 비밀값은 가린다
anchormind settings reset ALLOWED_ORIGINS     # 저장한 값을 지우고 .env나 기본값으로 돌아간다
anchormind settings seal-key --write          # 비밀값을 암호화할 키(MEMENTO_ADMIN_SEAL_KEY)를 .env에 만든다
```

`reset`한 값은 실행 중인 서버에 10초 안에 적용된다. 재시작이 필요한 설정이면 그렇게 알려 준다. `seal-key`는 이미 키가 있으면 바꾸지 않는다. `--write`를 빼면 값만 출력한다. 저장한 설정을 모두 무시하려면 `MEMENTO_SETTINGS_SOURCE=env`로 서버를 시작한다.

### db

서버가 표 소유자가 아닌 계정으로 접속하게 바꾼다. PostgreSQL은 표 소유자에게 행 수준 보안을 적용하지 않으므로, 계정을 나눠야 키 사이의 기억을 DB가 한 번 더 막아 준다. 절차와 되돌리는 법은 [행 수준 보안](operations/row-level-security.md)에 있다.

```bash
anchormind db separate-role --dry-run    # 실행할 SQL만 본다
anchormind db separate-role --write      # 계정을 만들고 .env를 고친다
```

| 옵션 | 설명 |
|-|-|
| `--role <이름>` | 만들 계정 이름. 기본 `memento_app` |
| `--dry-run` | SQL만 출력한다 |
| `--write` | `.env`(또는 `DOTENV_CONFIG_PATH` 파일)의 `POSTGRES_USER`, `POSTGRES_PASSWORD`, `MEMENTO_DB_OWNER_URL`, `MEMENTO_DB_REQUIRE_RLS`를 고친다. 빼면 바꿀 값을 출력한다 |

지금 계정에 계정을 만들 권한이 없으면 관리자가 실행할 SQL을 출력하고 종료 코드 1로 끝난다.

### admin

관리자 계정에 들어갈 수 없을 때 쓴다. 모든 관리자 세션을 끊고, `--user`를 주면 그 계정의 TOTP와 복구 코드를 초기화한다. 그 계정은 다음 로그인에서 TOTP를 다시 등록한다. 마스터 키 로그인은 영향을 받지 않는다.

```bash
export PGHOST=db.internal PGDATABASE=memento PGUSER=memento PGPASSWORD=...
anchormind admin recover --user ops-owner              # 할 일만 출력한다
anchormind admin recover --user ops-owner --confirm
```

| 옵션 | 설명 |
|-|-|
| `--url <postgres://...>` | 접속 대상. 없으면 `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`를 쓴다 |
| `--user <이름>` | TOTP와 복구 코드를 초기화할 계정. 없는 계정이면 아무것도 바꾸지 않는다 |
| `--confirm` | 실제로 적용한다 |
| `--json` | 결과(`revokedSessions`, `userId`, `outboxId`)를 JSON으로 출력한다 |

엉뚱한 DB의 계정을 초기화하지 않도록 접속 대상은 `.env`에서 읽지 않는다. 실행하면 감사 이벤트 `admin.recover`가 남는다.

### audit

감사 기록(`admin_audit_events`)의 해시를 처음부터 다시 계산해 중간에 고치거나 지운 줄이 있는지 확인한다.

```bash
anchormind audit verify
anchormind audit verify --from-seq 5000 --max-rows 100000 --json
```

| 옵션 | 설명 |
|-|-|
| `--from-seq <n>` | 이 번호부터 확인한다. 바로 앞 줄과 이어지는지도 본다 |
| `--max-rows <n>` | 확인할 최대 줄 수. 기본 1000000 |

정상이면 확인한 줄 수, 시작 기준(`genesis` 또는 오래된 기록을 정리한 뒤의 `checkpoint`), 마지막 해시(`head`)가 나온다. 끊겼으면 끊긴 번호와 사유(`row_hash_mismatch`, `prev_hash_mismatch`, `seq_gap`, `prefix_mismatch`)를 출력하고 종료 코드 1로 끝난다.

## 기억 조회와 저장

### recall

기억을 검색한다.

```bash
anchormind recall "nginx 에러" --workspace my-project --limit 5
anchormind recall "배포" --time-range 2026-01-01,2026-12-31 --json
```

| 옵션 | 설명 |
|-|-|
| `--topic <이름>` | 주제로 좁힌다 |
| `--type <유형>` | `fact`, `decision`, `error`, `preference`, `procedure`, `relation` |
| `--limit <n>` | 최대 건수. 기본 10. 토큰 예산은 건수의 200배로 정해진다 |
| `--time-range <from,to>` | 날짜 범위(ISO 8601) |
| `--workspace <이름>` | 이 workspace와 전역 파편에서 찾는다 |
| `--all-workspaces` | 모든 workspace에서 찾는다. 마스터 권한이 필요하다 |
| `--include-peer-agents` | 같은 범위에 있는 다른 에이전트의 파편도 찾는다. 마스터 권한이 필요하다 |
| `--pack` | 에이전트에게 주는 짧은 답 형식을 JSON으로 출력한다 |

`--workspace`를 빼면 키의 기본 workspace를 쓰고, 그것도 없으면 전역 파편만 찾는다. 결과가 비면 저장할 때 쓴 workspace를 넣었는지 먼저 확인한다.

표와 CSV는 `idx`, `id`, `content`, `topic`, `type`, `importance`, `confidence`, `age_days`, `access` 열로 나오고 id와 본문은 잘린다. 전체 값은 `--json`으로 본다.

### context

에이전트가 세션을 시작할 때 받는 기억을 JSON으로 출력한다. `--view index`는 본문 대신 짧은 목록을 보여 준다. 기본은 `--view full`이다.

```bash
anchormind context --view index --workspace my-project
```

### remember

기억 하나를 저장한다. 내용은 인자나 표준 입력(최대 1MB) 가운데 하나로 준다.

```bash
anchormind remember "PostgreSQL 접속 전에 pg_hba.conf를 고친다" --topic infra --type procedure
anchormind remember "빌드는 make release로 한다" --topic build --workspace my-project
cat note.txt | anchormind remember --topic docs
```

| 옵션 | 설명 |
|-|-|
| `--topic <이름>` | 주제. 반드시 준다 |
| `--type <유형>` | `fact`(기본), `decision`, `error`, `preference`, `procedure`, `relation` |
| `--importance <0-1>` | 중요도. 안 주면 유형별 기본값 |
| `--keywords <a,b,c>` | 키워드. 본문에서 뽑은 키워드와 합쳐진다 |
| `--source <이름>` | 출처. 기본 `cli` |
| `--workspace <이름>` | 저장할 workspace. `--workspace=`처럼 비워 두면 전역으로 저장한다 |
| `--stdin` | 표준 입력에서 읽는다. 파이프로 보내면 자동으로 켜진다 |
| `--overflow reject\|truncate` | 300자가 넘을 때 저장하지 않고 알리거나(기본) 잘라서 저장한다 |

`--workspace`를 빼면 로컬에서는 전역 파편이 되어 모든 프로젝트의 검색 결과에 나온다. 원격에서는 키의 기본 workspace에 저장되고, 기본 workspace가 없는 키는 서버가 저장을 거부한다(`MEMENTO_MISSING_WORKSPACE`의 기본값이 `reject`이다).

비밀번호, 토큰, 전화번호 같은 값은 가려서 저장한다. 같은 내용이 이미 있으면 새로 만들지 않고 기존 id를 출력한다. 정책 경고는 `--json` 출력의 `validation_warnings`에 나온다.

### inspect

파편 하나의 모든 값과 바로 연결된 파편을 출력한다.

```bash
anchormind inspect frag-00abc123
```

### stats

파편 수, 앵커 수, 만료된 수, 평균 활용도, 정리 대상 비율, 많이 쓰는 주제를 출력한다. 자동 정리가 꺼진 범위가 있으면 그 수도 나온다. 원격에서는 마스터 키가 필요하다.

```bash
anchormind stats
```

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

## 세션

### session

실행 중인 서버에 접속한 세션을 보고 끊는다. 서버와 같은 호스트에서는 `.env`의 `PORT`와 `MEMENTO_ACCESS_KEY`로 접속하므로 옵션이 필요 없다. 다른 호스트의 서버는 `--remote`와 마스터 키를 준다.

```bash
anchormind session list --workspace my-project
anchormind session show 0123456789abcdef
anchormind session delete 0123456789abcdef
anchormind session list --remote https://memento.example.com --key "$MEMENTO_ACCESS_KEY"
```

`list`의 `sessionId`는 실제 세션 ID가 아니라 16자리 참조값이다. 관리 API는 세션 ID를 그대로 내보내지 않는다. `show`와 `delete`에는 이 참조값을 그대로 넣는다. 표에서는 잘려 보이므로 `--json`으로 복사한다. `list`는 `--workspace <이름>`으로 그 workspace를 쓰는 세션만 보고, `--limit <n>`으로 건수를 제한한다.

세션 ID가 새어 나간 것 같으면 새 ID를 발급받는다.

```bash
anchormind session rotate <세션 ID> --reason suspected_leak --key <세션을 연 키>
```

`rotate`에는 참조값이 아니라 클라이언트가 `MCP-Session-Id` 헤더로 보내는 실제 세션 ID를 넣고, 그 세션을 연 API 키를 `--key`로 준다. `--reason`은 감사 기록에 256자까지 남는다. workspace 같은 연결 상태는 새 ID로 옮겨 가므로 클라이언트가 새 ID를 쓰게 한다.

## 키와 범위 관리

`<key>`와 `<group>`에는 id나 이름을 쓴다. 이름이 같은 것이 여러 개면 id를 쓴다. 모두 `--json`을 받는다. 바꾼 내용은 감사 이벤트로 남는다. Redis를 쓰면 실행 중인 서버에 바로 반영되고, 안 쓰면 `group`과 `workspace`는 `MEMENTO_SESSION_KEY_RECHECK_MS`(기본 30초), `retention`은 1분 안에 반영된다.

### group

여러 키가 기억을 함께 읽게 묶는다. 멤버마다 할 수 있는 일을 따로 정한다.

```bash
anchormind group create team-a --description "A팀 에이전트"
anchormind group add team-a codex-key                           # 기본 권한 read,share,link
anchormind group set team-a codex-key --permissions read        # 읽기만 한다
anchormind group members team-a
```

| 명령 | 하는 일 | 감사 이벤트 |
|-|-|-|
| `list` | 그룹과 사용량을 본다 | - |
| `create <이름>` | 그룹을 만든다. `--description`으로 설명을 단다 | `admin.group.create` |
| `delete <group> --confirm` | 그룹만 지운다. 키와 파편은 남는다 | `admin.group.delete` |
| `members <group>` | 멤버와 권한을 본다 | - |
| `add <group> <key>` | 멤버를 넣는다 | `admin.group.member_add` |
| `set <group> <key>` | 멤버의 권한이나 공유 범위를 바꾼다 | `admin.group.member_permissions` |
| `remove <group> <key>` | 멤버를 뺀다 | `admin.group.member_remove` |
| `limit <group> <n\|none>` | 멤버 전체의 파편 수 상한을 정한다 | `admin.group.fragment_limit_update` |

`add`와 `set`에는 `--permissions`로 다음 권한을 쉼표로 이어 준다.

| 권한 | 할 수 있는 일 |
|-|-|
| `read` | `share`가 있는 다른 멤버의 파편을 읽는다 |
| `share` | 내 파편을 `read`가 있는 다른 멤버에게 보여 준다 |
| `link` | 읽을 수 있는 다른 멤버의 파편에 링크를 건다 |
| `amend` | 읽을 수 있는 다른 멤버의 파편을 고친다 |
| `forget` | 읽을 수 있는 다른 멤버의 파편을 id로 지운다. 주제 단위 삭제는 자기 파편에만 된다 |

`--shared-workspaces proj-a,proj-b`는 그 workspace의 파편만 공유한다. 다른 멤버는 그 workspace로 요청할 때만 이 파편을 읽는다. `all`이면 전체를 공유한다(기본).

파편 수가 상한에 이르면 멤버 키의 저장이 `fragment_limit_exceeded`로 거부된다. 지금 있는 파편 수보다 낮은 상한은 정할 수 없다.

### workspace

같은 프로젝트가 여러 이름으로 나뉘었을 때 하나로 모은다. 별칭을 만들면 그 이름으로 온 요청을 다음 호출부터 바꿔 처리한다. 이미 저장된 파편은 `merge`로 옮긴다.

```bash
anchormind workspace suggest                                       # 합칠 만한 이름을 찾는다
anchormind workspace alias codex-key /home/u/jobs/proj proj        # 앞으로 올 요청을 바꾼다
anchormind workspace merge codex-key /home/u/jobs/proj proj        # 옮길 수를 본다
anchormind workspace merge codex-key /home/u/jobs/proj proj --confirm
```

| 명령 | 하는 일 |
|-|-|
| `suggest [--key <key>]` | 경로로 된 이름 가운데 마지막 폴더 이름과 같은 workspace가 이미 있는 것을 찾는다 |
| `aliases <key>` | 키의 별칭을 본다 |
| `alias <key> <별칭> <workspace\|none>` | 별칭을 만든다. `none`이면 지운다 |
| `merge <key> <from> <to> [--confirm]` | `<from>`의 파편을 전부 `<to>`로 옮긴다 |
| `move <key> <to> --from <W>\|--from-global [--confirm]` | 조건에 맞는 파편만 옮긴다 |

`merge`할 때 `<to>`에 같은 본문이 이미 있으면 그 파편은 `<from>`에 남긴 채 닫는다. 보존 설정도 함께 옮긴다. 양쪽에 다 있으면 오래 보관하는 쪽을 따른다. 자동 정리가 한쪽이라도 꺼져 있으면 끄고, 만료 없음이 한쪽이라도 있으면 만료 없음으로 하고, 보존 일수는 긴 쪽을 쓴다.

`move`에는 다음 조건 가운데 하나를 준다.

| 옵션 | 옮길 파편 |
|-|-|
| `--session <id>` | 그 세션에서 저장한 파편 |
| `--topic <이름>` | 그 주제의 파편 |
| `--ids <파일>` | 파일에 한 줄에 하나씩 적은 id |
| `--suggest` | 저장한 세션이 `<to>` workspace만 쓴 파편. `<to>`를 빼면 옮길 만한 곳을 추천한다 |

앵커는 빼고 옮긴다. 함께 옮기려면 `--include-anchors`를 붙인다. `merge`, `move`, `key`로 실행한 작업은 관리 콘솔의 작업 목록에 남아 되돌릴 수 있다. 감사 이벤트는 `admin.key.workspace_alias_update`, `admin.key.workspace_merge`, `admin.memory.job_complete`이다.

### key

키 하나의 기억을 다른 키로 옮기거나 비운다. `--confirm`을 붙이지 않으면 대상 수만 보여 준다.

```bash
anchormind key transfer old-key new-key --all --confirm
anchormind key transfer old-key new-key --workspace proj --keep-source --confirm    # 복사
anchormind key purge old-key --confirm                                              # 휴지통으로 보낸다
```

| 옵션 | 쓰는 곳 | 설명 |
|-|-|-|
| `--workspace <W>`, `--global`, `--all` | `transfer`, `purge` | 대상 범위. `transfer`는 하나를 꼭 고른다. `purge`는 `--all` 없이 키 전체가 기본이다 |
| `--to-workspace <W>` | `transfer` | 받는 키의 이 workspace에 넣는다 |
| `--keep-source` | `transfer` | 옮기지 않고 복사한다 |
| `--include-anchors` | `transfer`, `purge` | 앵커도 포함한다. `transfer`는 받는 키에 `anchor` 권한이 있어야 한다 |
| `--permanent` | `purge` | 휴지통을 거치지 않고 바로 지운다. 되돌릴 수 없다 |
| `--keep-active` | `purge` | 키를 켜 둔다. 기본은 새 기억이 다시 쌓이지 않게 비활성화한다 |

휴지통의 파편은 보관 기간이 지나면 지워지고 그 전에는 되돌릴 수 있다. 키를 비활성화하면 감사 이벤트 `admin.key.status_update`가 남는다. `transfer`를 해도 검색 기록, 피드백, 검토 결정은 원래 키에 남는다.

### retention

키 전체나 workspace 하나의 자동 정리와 만료를 켜고 끈다. 자동 정리를 끈 범위의 파편은 직접 지우거나 보존 기간이 지났을 때만 없어진다.

```bash
anchormind retention status --key codex-key
anchormind retention set codex-key --workspace proj --auto-cleanup off --confirm
anchormind retention preview codex-key --workspace proj     # 켜면 다음 정리에서 바뀔 수
anchormind retention set codex-key --workspace proj --auto-cleanup on --confirm
```

| 옵션 | 설명 |
|-|-|
| `--workspace <W>` | 이 workspace에만 적용한다. 빼면 키 전체 |
| `--auto-cleanup on\|off` | 자동 정리를 켜거나 끈다 |
| `--resume-after-days <n>` | 다시 켠 자동 정리를 n일 뒤에 시작한다. 기본 7, 0이면 바로 |
| `--no-expiry` | 보존 기간이 지나도 지우지 않는다 |
| `--inherit-expiry` | 만료 없음을 풀고 키 전체의 보존 기간을 따른다 |
| `--confirm` | 실제로 바꾼다 |

전역, 키, workspace 가운데 하나라도 자동 정리가 꺼져 있으면 그 범위에서는 돌지 않는다. 다시 켤 때 7일을 두는 것은 그동안 쌓인 대상이 한꺼번에 지워지기 전에 `preview`로 확인할 시간을 주기 위해서다. 보존 일수는 관리 콘솔의 Set Policy나 `PUT /keys/:id/retention`으로 정한다. `--key` 없이 `status`를 실행하면 기본과 다른 모든 범위가 나온다. 감사 이벤트는 `admin.key.retention_scope_update`이다.

## 정리와 이관

### cleanup

10자도 안 되는 파편이나 내용 없는 세션 요약처럼 쓸모없는 파편을 지운다. 어떤 파편이 대상인지는 [유지보수 문서](operations/maintenance.md#cleanup-noise)에 있다.

```bash
anchormind cleanup              # 대상만 본다
anchormind cleanup --execute
```

| 옵션 | 설명 |
|-|-|
| `--execute` | 실제로 지운다 |
| `--include-nli` | 모순 판정이 남긴 파편도 지운다 |
| `--include-manual` | 자동 정리가 꺼진 범위의 파편도 지운다. 기본은 건너뛰고 건너뛴 수를 보여 준다 |
| `--lossy-splits` | 지우는 대신, 긴 파편을 나누다가 파일명이나 경로, 식별자가 빠진 것을 찾는다. `--execute`를 붙이면 나누기 전 파편을 되살린다 |

### backfill

임베딩이 없는 파편에 임베딩을 만든다. 임베딩 제공자를 바꾼 뒤나 제공자 장애 중에 저장된 파편이 있을 때 쓴다. 자세한 순서는 [유지보수 문서](operations/maintenance.md#임베딩)에 있다.

```bash
anchormind backfill
```

### export

기억을 한 줄에 JSON 하나씩(JSONL) 내보낸다. 백업하거나 다른 서버로 옮길 때 쓴다. 닫히지 않은 파편만 나온다. 파일 형식은 [형식 버전 정책](api-versioning.md)에 있다.

```bash
anchormind export --output backup.jsonl
anchormind export --topic infra --type fact > infra.jsonl
```

| 옵션 | 설명 |
|-|-|
| `--key <key_id>` | 이 키의 파편만 내보낸다. 빼면 전부 |
| `--group <id\|이름>` | 그룹 멤버 전체의 파편. `--key`와 함께 쓸 수 없다 |
| `--topic`, `--type`, `--since <ISO>`, `--limit <n>` | 범위를 좁힌다. 범위 밖 파편과 이어진 링크는 빠진다 |
| `--output <파일>` | 표준 출력 대신 파일에 쓴다 |
| `--format-version 1\|2` | 기본 2. 1은 파편만 들어 있는 이전 형식이다 |
| `--no-links` | 링크를 뺀다 |
| `--include-versions` | 수정 이력을 넣는다 |
| `--json` | JSONL 대신 JSON 배열 하나로 출력한다 |

### import

`export`로 만든 파일을 가져온다. 형식 버전 1 파일은 2027-10-03까지 받는다.

```bash
anchormind import --input backup.jsonl --dry-run
anchormind import --input backup.jsonl --key <key_id>
```

| 옵션 | 설명 |
|-|-|
| `--input <파일>` | 읽을 파일. 빼면 표준 입력 |
| `--key <key_id>` | 이 키의 기억으로 저장한다. 빼면 마스터 범위. 파일에 적힌 `key_id`는 쓰지 않는다 |
| `--dry-run` | 똑같이 처리한 뒤 되돌린다. 끝날 때까지 잠금을 쥐므로 파일을 5000줄 안팎으로 나눠 실행한다 |
| `--idempotent` | 같은 키에 같은 id가 있으면 중복으로 센다. 빼면 `id_conflict`로 거부한다 |
| `--resume <UUID>` | 진행 지점을 저장한다. 중단되면 같은 UUID와 파일, 옵션으로 다시 실행해 이어 간다. `--input`이 필요하고 `--dry-run`과 함께 쓸 수 없다 |
| `--restore` | 저장돼 있던 값을 그대로 되살린다. 형식 버전 2 파일만 된다 |
| `--json` | 결과를 JSON으로 출력한다 |

가져오는 파편에도 서버에 저장할 때와 같은 검사를 한다. 비밀번호나 토큰은 가리고, 300자(`episode`는 1000자)가 넘으면 자르고, 중요도는 유형별 상한까지 낮춘다. 백업을 원래대로 되살릴 때는 `--restore`를 쓴다. 자르기와 중요도 조정을 하지 않고 비밀값만 가린다.

결과는 줄마다 다음 가운데 하나로 센다.

| 항목 | 뜻 |
|-|-|
| `imported` | 새로 저장했다 |
| `duplicates` | 같은 본문이 이미 있다 |
| `rejected` | 저장할 수 없는 줄이다. 본문이 없거나 너무 짧은 줄, 4000자가 넘는 줄, 유형이 잘못된 줄이 해당한다. 사유별 수는 `rejected_by_reason`에 있다 |
| `errors` | 줄의 내용과 관계없는 실패다 |

파일과 다르게 저장된 줄은 `transformed`에 사유(`content`, `importance`)별로 센다. `rejected`가 있어도 나머지 줄은 계속 가져온다. id가 같은데 본문이 다르면 `id_conflict`, 멱등 키가 다른 파편과 겹치면 `idempotency_conflict`이다. 파일에서 읽을 수 있는 줄이 하나도 없으면 아무것도 저장하지 않고 종료 코드 1로 끝난다. 임베딩은 파일에 없으므로 서버가 나중에 만든다. 보존 설정도 파일에 없으므로 옮긴 서버에서 다시 정한다.

### anchor-scope

앵커(정리해도 지우지 않는 중요한 파편) 가운데 특정 에이전트에만 묶여 다른 에이전트에서 보이지 않는 것을 찾아 공유 범위로 옮긴다. `agentId`를 직접 지정해 앵커를 저장한 설치에서 필요하다. 업그레이드할 때 실행하는 순서는 [업그레이드 노트](operations/upgrade-notes.md)에 있다. 출력은 항상 JSON이고 본문은 나오지 않는다.

```bash
anchormind anchor-scope                                       # 대상을 본다
anchormind anchor-scope --classifications approved.json --execute --approve-shared
```

| 옵션 | 설명 |
|-|-|
| `--classifications <파일>` | 옮길지 정한 목록. `{"shared": [id], "private": [id]}`. `shared`에 있는 것만 옮긴다 |
| `--workspace <이름>`, `--agent <id>` | 대상을 좁힌다 |
| `--include-non-anchors` | 앵커가 아닌 파편도 포함한다 |
| `--execute` | 실제로 옮긴다. `--classifications`와 `--approve-shared`를 함께 줘야 한다 |
| `--backfill-snapshots` | 수정 이력과 사례 기록에 빠진 에이전트 정보를 채운다. 실행하려면 `--execute --approve-backfill`을 붙인다 |
| `--batch-size <n>` | `--backfill-snapshots`가 한 번에 처리할 수. 기본 500, 1~10000 |

옮길 파편의 수정 이력에 에이전트 정보가 빠져 있으면 명령이 거부된다. 이때는 `--backfill-snapshots`를 먼저 실행한다.

## 클라이언트 연결

### hook

Claude Code와 Codex가 훅에서 실행하는 명령이다. 세션을 시작하면 기억을 받아 오고, 끝나면 최근 대화를 서버로 보내 정리하게 한다. 훅 설정 방법은 [훅 설정](getting-started/hooks.md)에 있다.

```bash
anchormind hook SessionStart --client claude-code
anchormind hook SessionEnd --client codex --timeout 3000
```

| 옵션 | 설명 |
|-|-|
| `SessionStart`, `Stop`, `SessionEnd` | 훅 이벤트 |
| `--client` | `claude-code` 또는 `codex` |
| `--remote`, `--key` | 서버 주소와 키. 빼면 `MEMENTO_CLI_REMOTE`, `MEMENTO_CLI_KEY`를 쓴다 |
| `--timeout <ms>` | 기본은 `SessionEnd` 1200, 나머지 5000. Claude Code가 `SessionEnd` 훅에 주는 시간이 1.5초라 짧게 잡았다 |

- `SessionStart`는 서버가 준 기억을 표준 출력으로 내보내 대화에 넣는다.
- `Stop`과 `SessionEnd`는 대화 기록 파일의 끝부분에서 최근 메시지를 64KB까지 골라 보낸다. 도구 호출과 결과는 보내지 않는다.
- 서버로 가는 값은 이벤트 이름, 세션 ID, 작업 폴더, git 원격 주소(자격 증명은 지운다), 대화 발췌다.
- 실패하면 표준 오류에 한 줄을 쓰고 종료 코드 1로 끝난다. 두 클라이언트 모두 1이면 작업을 막지 않고 계속한다.
- `.env`를 읽지 않는다. 훅은 작업 중인 저장소에서 실행되므로, 저장소에 든 `.env`가 대화를 보낼 주소를 바꾸지 못하게 하기 위해서다.

Claude Code 플러그인에서 실행하면 플러그인 설정값이 `CLAUDE_PLUGIN_OPTION_SERVER_URL`과 `CLAUDE_PLUGIN_OPTION_API_KEY`로 들어온다. 둘 다 있으면 `MEMENTO_CLI_*`보다 먼저 쓰고, 하나만 있으면 둘 다 버리고 경고한다.

### init

Claude Code나 Codex에 설치할 플러그인을 로컬 폴더에 만든다. 설치 순서는 [플러그인 설치](getting-started/plugins.md)에 있다.

```bash
anchormind init --target claude            # 만들 파일만 본다
anchormind init --target claude --write
```

| 옵션 | 설명 |
|-|-|
| `--target` | `claude` 또는 `codex` |
| `--dir <폴더>` | 만들 위치. 기본 `~/.anchormind/claude-code`, `~/.anchormind/codex` |
| `--url <주소>` | Codex `config.toml` 안내에 넣을 서버 주소 |
| `--write` | 파일을 쓴다 |
| `--force` | `--write`와 함께 쓴다. 내용이 다른 기존 파일을 바꾼다 |

파일마다 상태가 나온다.

| 상태 | 뜻 |
|-|-|
| `create` | 새로 만든다 |
| `unchanged` | 이미 같은 내용이다 |
| `conflict` | 내용이 다른 파일이 있다. `--force`가 없으면 아무 파일도 쓰지 않고 종료 코드 1로 끝난다 |
| `blocked` | 심볼릭 링크이거나 일반 파일이 아니다. `--force`로도 쓰지 않는다 |

쓰다가 실패하면 이번에 만든 파일을 지우고 바꾼 파일을 되돌린다. API 키는 어떤 파일에도 쓰지 않는다. Claude Code는 플러그인을 켤 때 키를 물어 보안 저장소에 두고, Codex는 `MEMENTO_CLI_KEY` 환경 변수에서 읽는다.

### completion

셸 자동완성 스크립트를 출력한다. `bash`와 `zsh`를 지원한다.

```bash
source <(anchormind completion bash)
```

## 검색 품질 측정

### benchmark

정답을 아는 질문을 검색해 정답이 몇 위에 나오는지 잰다. 질문과 정답 문장은 골드셋 파일에 있다. 문장을 별도 키로 저장하고 질문을 검색한 뒤 저장한 것을 지운다. 측정 절차와 합격 기준은 [테스트 문서](testing.md#검색-품질-측정)에 있다. 접속 대상은 `POSTGRES_*`이고 시작할 때 출력된다. 운영 DB가 아닌 일회용 DB에서 실행한다.

```bash
anchormind benchmark
anchormind benchmark --baseline scripts/baseline-recall.json
```

| 옵션 | 설명 |
|-|-|
| `--goldset <파일>` | 기본 `tests/fixtures/recall-goldset.jsonl` |
| `--baseline <파일>` | 저장한 기준선과 비교한다 |
| `--save-baseline <파일>` | 결과를 기준선으로 저장한다. 임베딩된 파편이 하나도 없으면 거부한다 |
| `--limit <n>` | 앞에서 n개만 잰다 |
| `--repeat <n>` | 한 번 저장한 뒤 n번 재고 중앙값을 낸다. 기본 1 |
| `--page-size <n>` | recall 한 번에 받을 최대 파편 수. 기본 10 |
| `--token-budget <n>` | recall 한 번의 토큰 예산. 기본 4000. 에이전트가 받는 결과를 보려면 recall 도구의 기본값인 1000을 준다 |
| `--key-scope isolated\|corpus` | `isolated`(기본)는 골드셋끼리만 겨룬다. `corpus`는 DB의 다른 파편과 함께 겨룬다 |
| `--age-spread <일>` | 저장 시각을 지난 n일에 흩는다. 기본 365, 0이면 모두 지금 |
| `--isolation-probe` | 같은 문장을 다른 키에도 저장하고 그 파편이 섞여 나온 수를 센다. 정상이면 0이다. `isolated`에서만 쓴다 |
| `--synthetic` | 저장한 파편에 예상 질문을 만들어 붙인 뒤 잰다. 파편마다 LLM을 부른다 |
| `--agent-id <id>`, `--workspace <이름>` | 저장할 범위. 기본 `benchmark-harness`, `__benchmark__` |
| `--no-seed`, `--no-cleanup` | 저장하지 않거나, 끝난 뒤 지우지 않는다 |
| `--mode action` | 도구 인자 평가를 돌린다 |
| `--format table\|json` | 출력 형식 |

기준선보다 Recall이 2%p 넘게 떨어지거나 지연 p95가 15% 넘게 늘면 종료 코드 2로 끝난다. 비교할 수 없는 기준선이면 1이다.

`--mode action`은 값이 여러 번 바뀐 설정(예: 배포 대상 호스트)을 저장하고, 검색 결과 1위가 최신 값인지 본다. 최신 값이면 `correct`, 이전 값이면 `stale`, 둘 다 아니면 `miss`로 센다. `slot`을 쓴 저장과 안 쓴 저장을 나눠 보여 준다. 기본 골드셋은 `tests/fixtures/action-goldset.jsonl`이다.

## npm 스크립트

| 스크립트 | 실행 내용 |
|-|-|
| `npm start` | 서버를 시작한다 |
| `npm run cli -- <args>` | `node bin/memento.js <args>` |
| `npm run migrate` | 마이그레이션을 적용한다 |
| `npm run backfill:embeddings` | 빠진 임베딩을 채운다 |
| `npm run backfill:synthetic-query-versions` | 예상 질문의 버전을 맞춘다 |
| `npm run switches` | 기능 스위치의 현재 값을 표로 출력한다 |
| `npm run build:native` | Rust 토크나이저를 빌드한다. cargo가 필요하다 |

`scripts/` 폴더의 운영 스크립트는 [유지보수 문서](operations/maintenance.md)에, 시험과 린트 스크립트는 [테스트 문서](testing.md)에, 릴리스 스크립트는 [CONTRIBUTING](../CONTRIBUTING.md)에 있다.
