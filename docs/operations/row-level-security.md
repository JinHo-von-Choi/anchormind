# 행 수준 보안 적용 절차

`agent_memory`의 표에는 API 키와 agent에 따라 볼 수 있는 행을 나누는 PostgreSQL 정책이 있다. 그런데 PostgreSQL은 표를 만든 소유자 계정에는 이 정책을 적용하지 않는다. 서버가 소유자 계정으로 접속하면 키 사이의 격리는 서버의 질의 조건만으로 지켜진다.

서버를 소유자가 아닌 계정으로 접속하게 바꾸면 질의 조건에 실수가 있어도 DB가 다른 키의 기억을 돌려주지 않는다. 바꾸지 않아도 서버는 그대로 동작한다. 여러 사람이나 팀이 한 서버를 함께 쓰면 바꾸는 것을 권한다.

지금 정책이 적용되고 있는지는 관리자 화면 설정의 "확인이 필요한 것"이나 다음 명령으로 본다. 이 명령은 DB에 직접 접속하므로 서버가 있는 장비에서 실행한다.

```bash
anchormind health --check-rls
```

## 정책이 허용하는 행

| 기준 | 세션 변수 | 볼 수 있는 행 |
|-|-|-|
| agent | `app.current_agent_id` | 같은 agent의 행과 `default` 행. `system`과 `admin`은 전체 |
| API 키 | `app.current_key_ids`, `app.current_key_id` | 값에 있는 키의 행. 키가 없는 마스터 행은 보이지 않는다. 둘 다 비어 있으면 키로 나누지 않는다 |

서버가 질의마다 이 값을 정한다. 그룹으로 기억을 함께 읽는 키는 읽을 수 있는 키가 모두 목록에 들어간다. 마스터 키 요청은 키로 나누지 않는다.

## 적용 순서

### 1. 준비

- 적용 전에 [백업](backup-restore.md)한다.
- 끝나지 않은 가져오기 작업이 있으면 먼저 끝낸다. 재개 기록이 접속 계정에 묶여 있어 계정을 바꾸면 이어서 할 수 없다. 남은 작업은 다음 질의로 본다.
  ```sql
  SELECT id, line FROM agent_memory.import_jobs WHERE NOT completed;
  ```

### 2. 스테이징에서 확인

운영과 구조가 같은 별도 DB에서 3단계를 먼저 해 본다. 새 계정으로 서버를 띄우고 remember, recall, context, link, amend, forget, reflect, memory_stats, 관리자 가져오기가 정상 응답하는지 본다. `agentId`를 나눠 쓴다면 각 agent의 기억이 그대로 나오는지도 본다.

DB만으로 막히는지는 새 계정으로 접속해 확인한다. 아래 결과가 0이어야 한다.

```sql
SET app.current_agent_id = 'default';
SET app.current_key_id   = '<키 A>';
SELECT count(*) FROM agent_memory.fragments WHERE key_id = '<키 B>';
```

### 3. 서버가 쓸 계정 만들기

서버의 `.env`가 있는 폴더에서 실행한다.

```bash
anchormind db separate-role --dry-run   # 실행할 SQL만 보기
anchormind db separate-role --write     # 계정을 만들고 .env 고치기
```

이 명령은 표를 소유하지 않는 계정을 만들고 필요한 권한만 준다. 계정 이름은 `memento_app`이고 `--role`로 바꾼다. 앞으로 마이그레이션이 만드는 표에도 같은 권한이 붙는다. 만든 뒤에는 새 계정으로 접속해 정책이 적용되는지 확인한다.

`--write`는 `.env`에서 다음 값을 바꾼다. `--write`를 빼면 바꿀 값을 화면에 출력한다.

| 변수 | 값 |
|-|-|
| `POSTGRES_USER`, `POSTGRES_PASSWORD` | 새 계정 |
| `MEMENTO_DB_OWNER_URL` | 지금까지 쓰던 소유자 계정의 접속 주소. 마이그레이션과 임베딩 열 변경에 쓴다 |
| `MEMENTO_DB_REQUIRE_RLS` | `true`. 정책이 적용되지 않는 계정이면 서버가 시작하지 않고 종료 코드 78로 끝난다 |

- 지금 계정에 계정을 만들 권한이 없으면 DB 관리자가 실행할 SQL을 출력하고 종료 코드 1로 끝난다.
- 실행할 때마다 비밀번호를 새로 만든다. 서버 여러 대가 같은 DB를 쓰면 한 번만 실행하고 나머지 서버의 `.env`에는 같은 값을 적는다.
- `DATABASE_URL`은 바뀌지 않는다. 서버는 `POSTGRES_*`로 접속하고 `DATABASE_URL`은 일부 스크립트만 읽는다.
- `BATCH_DATABASE_URL`을 쓰면 그 주소의 계정도 직접 바꾼다.

### 4. 서버를 다시 시작하고 확인

```bash
anchormind health --check-rls --strict --json
```

`/health/ready`가 200이고, 키로 recall했을 때 그 키의 기억이 나오면 끝났다.

서버와 DB 사이에 TLS를 쓰려면 `POSTGRES_HOST`를 인증서의 이름과 맞추고 `PGSSLMODE=verify-full`로 연결한다. 사설 인증 기관을 쓰면 `NODE_EXTRA_CA_CERTS`에 CA 파일을 지정한다.

## 소유자 계정으로 실행할 명령

표 전체를 다루는 명령은 소유자 계정으로 실행한다. 새 계정으로 실행하면 백업은 오류로 끝나고, 백필과 정리 명령은 `default` agent의 행만 처리한다.

| 명령 | 방법 |
|-|-|
| `npm run migrate` | `MEMENTO_DB_OWNER_URL`을 읽으므로 그대로 실행한다 |
| `scripts/ops/backup.sh`와 `PGHOST` 등을 받는 명령 | `PGUSER`와 비밀번호를 소유자 계정으로 준다 |
| `.env`를 읽는 `scripts/`의 백필과 정리 명령 | 명령 앞에 `POSTGRES_USER`, `POSTGRES_PASSWORD`를 소유자 계정의 값으로 준다 |

## 더 엄격하게 하기

범위가 정해지지 않은 질의까지 막으려면 새 계정에 다음 설정을 준다. 키, 전역, 서비스 가운데 무엇인지 밝히지 않은 질의에는 행을 돌려주지 않는다. 새로 여는 연결부터 적용되므로 서버를 다시 시작한다. migration-087보다 오래된 서버가 쓰는 계정에는 주지 않는다.

```sql
ALTER ROLE memento_app IN DATABASE memento SET app.require_row_scope = 'on';
```

소유자 계정에도 정책을 적용하려면 `FORCE`를 켠다. 마이그레이션, 백업, 복원도 정책의 영향을 받으므로 스테이징에서 이 세 가지를 먼저 확인한다. 서버는 1분 안에 바뀐 상태를 알아챈다.

```sql
ALTER TABLE agent_memory.fragments      FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_memory.fragment_links FORCE ROW LEVEL SECURITY;
```

## 성능

정책이 적용되면 PostgreSQL은 키워드 검색과 본문 단어 검색의 색인보다 정책을 먼저 확인한다. API 키로 하는 검색은 그 키의 기억으로 범위를 좁힌 뒤 찾으므로 차이가 작다. 마스터 키로 하는 키워드 검색은 표 전체를 읽으므로 기억이 많으면 느려진다.

## 되돌리기

`.env`의 `POSTGRES_USER`, `POSTGRES_PASSWORD`를 소유자 계정으로 되돌리고 `MEMENTO_DB_OWNER_URL`과 `MEMENTO_DB_REQUIRE_RLS`를 지운 뒤 서버를 다시 시작한다. 데이터와 표는 바뀌지 않는다. 만든 계정은 그대로 두어도 된다.

## 상태를 보는 질의

```sql
SELECT c.relname, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'agent_memory'
   AND c.relname IN ('fragments', 'fragment_links');

SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'agent_memory';
```
