# 온라인 마이그레이션

기억이 수백만 건 쌓인 DB를 저장을 멈추지 않고 새 버전으로 올리는 절차다. 행이 적으면 [업그레이드 노트](upgrade-notes.md)의 공통 절차만으로 충분하다.

`npm run migrate`는 파일마다 트랜잭션을 열고 실행한다. PostgreSQL에서 쓰기를 막지 않는 `CREATE INDEX CONCURRENTLY`는 트랜잭션 안에서 쓸 수 없고, 일반 `CREATE INDEX`는 끝날 때까지 그 표의 쓰기를 막는다. 그래서 큰 표(`fragments`, `fragment_links`, `case_events`, `search_events`)는 오래 걸리는 작업을 마이그레이션에서 떼어 앞뒤로 나눠 한다.

## 전체 순서

1. `scripts/ops/backup.sh --label pre-migration`으로 백업하고 복구할 수 있는지 확인한다([백업과 복구](backup-restore.md#마이그레이션-전-백업)). 백업이 끝나야 다음으로 넘어간다.
2. 이번에 적용되는 마이그레이션의 색인을 먼저 만든다. 색인 이름은 [업그레이드 노트 5번](upgrade-notes.md#5-행이-매우-많은-운영-db)의 표에, 만드는 방법은 [색인 만들기](#색인-만들기)에 있다.
3. 만들다 실패한 색인이 없는지 [확인한다](#색인-확인).
4. 새 코드를 받고 `npm run migrate`를 실행한 뒤 서버를 다시 시작한다. 이미 만든 색인은 건너뛴다.
5. 해당하는 백필과 전환을 한다: [본문 어휘 채널](#본문-어휘-채널), [키 비밀 이관](#키-비밀-이관), [합성 역질의](#합성-역질의-migration-061), [중복 판정 범위 전환](#중복-판정-범위-전환).
6. 쓰기가 적은 시간에 [제약을 검증한다](#제약-검증).

마이그레이션은 표 잠금을 3초까지만 기다린다. 다른 트랜잭션이 오래 열려 있으면 그 뒤로 읽기와 쓰기가 줄을 서기 때문이다. 잠금을 얻지 못한 파일은 전체가 취소되므로 `npm run migrate`를 다시 실행한다.

## 접속 대상

아래 명령은 `.env`, `DATABASE_URL`, `POSTGRES_*`를 읽지 않는다. 다른 DB를 잘못 바꾸지 않도록 대상을 직접 정해야 하며 정하지 않으면 실행을 거부한다. 표준 PG 환경 변수를 한 번 정해 두고 같은 터미널에서 실행한다.

```bash
export PGHOST=<호스트> PGPORT=<포트> PGDATABASE=<DB> PGUSER=<사용자> PGPASSWORD=<비밀번호>
```

`--url postgresql://...`로 줄 수도 있다. 이때 `?sslmode=` 같은 쿼리 매개변수가 붙은 주소는 거부한다. 출력에는 비밀번호가 나오지 않는다.

SSL은 `PGSSLMODE`로 정한다. `PGSSLROOTCERT`, `PGSSLCERT`, `PGSSLKEY`는 읽지 않는다. 사설 인증 기관을 쓰면 `NODE_EXTRA_CA_CERTS=<CA 파일>`을 함께 준다.

| `PGSSLMODE` | 동작 |
|-|-|
| `disable` | SSL을 쓰지 않는다 |
| `prefer`, `require`, `verify-ca`, `verify-full` | SSL을 쓰고 서버 인증서를 검증한다(네 값의 동작이 같다) |
| `no-verify` | SSL을 쓰고 서버 인증서를 검증하지 않는다 |

## 색인 만들기

```bash
node scripts/ops/online-index.mjs --dry-run --index <색인 이름>
node scripts/ops/online-index.mjs --confirm --index <색인 이름> --data-dir <PostgreSQL 데이터 디렉터리>
```

색인을 만드는 동안에는 백업을 시작하지 않는다. `CREATE INDEX CONCURRENTLY`는 먼저 열린 트랜잭션이 끝나기를 기다리는데, `pg_dump`처럼 오래 걸리는 트랜잭션이 하나라도 있으면 잠금 대기 시간을 넘겨 실패한다. 실행 전에 열린 트랜잭션을 확인한다.

```sql
SELECT pid, usename, state, now() - xact_start AS age, left(query, 80) AS query
  FROM pg_stat_activity
 WHERE datname = current_database() AND xact_start IS NOT NULL AND pid <> pg_backend_pid()
 ORDER BY xact_start;
```

권한이 적은 계정으로는 다른 계정의 트랜잭션이 보이지 않을 수 있으므로 소유자나 관리자 계정으로 본다.

### 옵션

| 옵션 | 설명 |
|-|-|
| `--dry-run` | 연결하지 않고 실행할 단계와 SQL을 출력한다. `--confirm`과 함께 주면 이쪽을 따른다 |
| `--confirm` | 실제로 실행한다. 백업을 마쳤다는 확인이다 |
| `--index <이름>` | 만들 색인. 여러 번 줄 수 있다 |
| `--url <주소>` | 접속 대상. 없으면 PG 환경 변수를 쓴다 |
| `--data-dir <경로>` | 이 장비에서 보이는 데이터 디렉터리. 디스크의 남은 공간을 읽는다 |
| `--free-bytes <바이트>` | 디스크의 남은 공간을 직접 적는다. DB가 다른 장비에 있을 때 쓴다 |
| `--lock-timeout <값>` | 잠금을 기다리는 시간. 기본 `3s`, `500ms`나 `1min`처럼 적는다 |
| `--retries <횟수>` | 실패한 뒤 다시 시도할 횟수. 기본 2, 최대 10 |
| `--retry-wait-ms <ms>` | 첫 재시도까지 기다리는 시간. 기본 2000, 시도마다 두 배가 된다 |
| `--retry-max-wait-ms <ms>` | 재시도 대기의 상한. 기본 30000 |
| `--manifest <경로>` | 색인 목록 파일. 기본 `scripts/ops/index-manifest.json` |

종료 코드는 0(성공), 1(실행 실패), 2(인자나 접속 대상 거부)다.

### 실행 단계

1. 백업 확인(`backup-gate`), 연결(`connect`), 세션 설정(`session-settings`)을 한다. 잠금 대기는 3초로, 질의 시간 제한은 없앤다.
2. 디스크를 본다(`disk-check`). 남은 공간이 표 크기의 2배보다 작으면 거부한다.
3. 열린 트랜잭션이 있으면 수와 경과 시간을 경고한다(`txn-check`).
4. 같은 이름의 색인을 찾는다(`inspect`). 유효하면 건너뛰고, 다른 표에 있으면 거부한다.
5. 전에 만들다 실패한 색인을 지운다(`drop-invalid`).
6. 색인을 만들고 유효한지 확인한다(`create`, `verify`).
7. 잠금 대기 초과(55P03)나 교착(40P01)으로 실패했으면 만들다 만 색인을 지우고 다시 시도한다(`retry`).

유효한 색인은 지우지 않는다. 유일 색인은 겹치는 값이 있으면 실패하며 이때는 다시 시도하지 않고 원인을 출력한다. 실패한 색인이 남았다고 나오면 열린 트랜잭션이 끝난 뒤 같은 명령을 다시 실행한다.

### 색인 확인

`IF NOT EXISTS`는 만들다 실패한 색인도 이미 있는 것으로 보고 건너뛴다. 그래서 `npm run migrate` 전에 아래 질의가 0행인지 확인한다.

```sql
SELECT c.relname, i.indisvalid, i.indisready
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
 WHERE c.relnamespace = 'agent_memory'::regnamespace
   AND NOT i.indisvalid;
```

## 재개형 백필

기존 행에 값을 채우는 작업은 id 순서로 조금씩 나눠 한다. 한 묶음을 마칠 때마다 마지막 id를 `agent_memory.backfill_watermarks`에 적으므로 중간에 끊겨도 같은 명령을 다시 실행하면 이어진다. 값이 잘못되어 실패한 행은 건너뛰고 `agent_memory.backfill_failures`에 남긴다. 이 표에는 오류 코드와 제약 이름만 적는다. 오류 문장에는 기억의 내용이 들어갈 수 있어서다.

### 표 만들기

`scripts/backfill-content-tokens.mjs`는 `--confirm`으로 실행할 때 두 표를 스스로 만든다. 직접 만든 스크립트로 백필한다면 먼저 아래 SQL을 실행한다. 여러 번 실행해도 된다.

```sql
CREATE TABLE IF NOT EXISTS agent_memory.backfill_watermarks (
  job        text        PRIMARY KEY,
  last_id    text        NOT NULL DEFAULT '',
  rows_done  bigint      NOT NULL DEFAULT 0,
  status     text        NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agent_memory.backfill_failures (
  job             text        NOT NULL,
  row_id          text        NOT NULL,
  sqlstate        text        NOT NULL,
  error_class     text        NOT NULL,
  constraint_name text,
  attempts        integer     NOT NULL DEFAULT 1,
  failed_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job, row_id)
);
```

### 백필 스크립트 만들기

`lib/memory/consolidate/resumableBackfill.js`를 쓴다. 표가 없으면 `BackfillTableMissingError`로 거부하고 `ensureBackfillTables(sql => client.query(sql))`로 표를 만들 수 있다.

```js
import { runResumableBackfill, retryBackfillFailures } from "../lib/memory/consolidate/resumableBackfill.js";

const spec = {
  job:       "example-backfill",
  where:     "topic = $4 AND importance <> 0.75",
  set:       "importance = 0.75",
  params:    ["example-topic"],
  batchSize: 200
};

const result = await runResumableBackfill(spec);
const retry  = await retryBackfillFailures(spec);
```

- `where`에는 별칭 없는 열 이름을, `set`에는 별칭 `f`를 쓴다. `$1`(마지막 id), `$2`(묶음 크기), `$3`(기준 시각)은 이미 쓰이므로 `params`는 `$4`부터다.
- 끊긴 묶음은 한 번 더 실행될 수 있다. 위 예의 `importance <> 0.75`처럼 이미 바꾼 행은 `where`에서 빼야 한다.
- 같은 `job`을 동시에 두 번 실행하지 않는다. 겹치면 한쪽이 `BackfillConcurrentRunError`로 멈춘다.
- 끝난 `job`은 다시 실행해도 아무것도 하지 않는다. 처음부터 하려면 `restart: true`를 준다. 이때 진행 기록과 실패 기록을 지운다.
- `job`은 소문자, 숫자, `.`, `_`, `-`로 1~64자다.
- 값을 SQL로 계산할 수 없으면 `prepareBatch({ afterId, batchSize, clock, onlyId })`에서 묶음마다 `params`를 만들어 돌려준다.

연결이 끊기거나 교착이 생기면 오류를 내고 멈춘다. 같은 명령을 다시 실행하면 이어진다.

### 실패한 행 다시 하기

```sql
SELECT row_id, sqlstate, error_class, constraint_name, attempts
  FROM agent_memory.backfill_failures
 WHERE job = 'example-backfill'
 ORDER BY row_id;
```

원인을 고치고 `retryBackfillFailures`를 실행한다. 성공한 행은 목록에서 빠지고, 또 실패한 행은 `attempts`가 늘어난다.

## 제약 검증

마이그레이션은 큰 표의 제약을 `NOT VALID`로 만든다. 이 상태에서도 새로 쓰는 행은 검사하고 기존 행만 아직 확인하지 않은 것이다. 남아 있는 제약을 찾아 쓰기가 적은 시간에 검증한다. 검증하는 동안에도 읽고 쓸 수 있다.

```sql
SELECT conrelid::regclass AS table_name, conname
  FROM pg_constraint
 WHERE connamespace = 'agent_memory'::regnamespace AND NOT convalidated;

SET lock_timeout = '3s';
ALTER TABLE agent_memory.fragments VALIDATE CONSTRAINT <제약 이름>;
```

실패하면 규칙에 맞지 않는 행이 있는 것이다. 그 행을 고치고 다시 실행한다.

## 중복 판정 범위 전환

같은 본문을 하나로 보는 범위를 API 키 전체에서 workspace 단위로 바꾼다(migration-050). 어느 범위로 판정하는지는 남아 있는 유일 색인이 정한다. 키 범위 색인이 남아 있으면 다른 workspace의 같은 본문도 막히므로 이 색인을 지워야 전환이 끝난다. 새로 설치한 DB도 두 종류를 모두 만들기 때문에 6단계를 한 번 실행해야 한다.

| 남아 있는 색인 | 판정 범위 |
|-|-|
| 키 범위만 | 키 |
| 키 범위와 workspace 범위 | 키 |
| workspace 범위만 | `MEMENTO_DEDUP_SCOPE`(기본 `workspace`) |

| 범위 | 색인 이름 |
|-|-|
| 키 | `uq_frag_hash_per_key`, `uq_frag_hash_master` |
| 키(표를 다시 만든 설치) | `fragments_new_key_id_content_hash_idx`, `fragments_new_content_hash_idx` |
| workspace | `uq_frag_hash_ws_per_key`, `uq_frag_hash_ws_master` |

workspace 단위로 판정할 때도 workspace가 없는 전역 기억은 모든 workspace에서 보인다. 그래서 같은 본문의 전역 기억이 있으면 새로 저장하지 않고 그 id를 돌려준다. 반대로 전역 기억을 저장할 때는 workspace에 있는 같은 본문과 따로 저장한다.

### 운영 순서

1. 백업한다.
2. 얼마나 늘어날지 본다. 여러 workspace를 쓰는 키가 대상이고, `mcp_remember_duplicate_total{kind="other_workspace"}`가 늘어나는 속도가 전환 뒤 더 저장될 건수의 추정치다.

   ```sql
   SELECT key_id, count(DISTINCT COALESCE(workspace, '')) AS workspaces, count(*) AS fragments
     FROM agent_memory.fragments
    WHERE valid_to IS NULL
    GROUP BY key_id
   HAVING count(DISTINCT COALESCE(workspace, '')) > 1
    ORDER BY workspaces DESC;
   ```

3. workspace 범위 색인을 만든다.

   ```bash
   node scripts/ops/online-index.mjs --dry-run --index uq_frag_hash_ws_per_key --index uq_frag_hash_ws_master
   node scripts/ops/online-index.mjs --confirm --index uq_frag_hash_ws_per_key --index uq_frag_hash_ws_master --data-dir <데이터 디렉터리>
   ```

4. 색인 상태를 본다. workspace 범위 색인 두 개가 `indisvalid = true`여야 한다.

   ```sql
   SELECT c.relname, i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid) AS definition
     FROM pg_index i
     JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relnamespace = 'agent_memory'::regnamespace
      AND c.relname IN ('uq_frag_hash_per_key', 'uq_frag_hash_master',
                        'fragments_new_key_id_content_hash_idx', 'fragments_new_content_hash_idx',
                        'uq_frag_hash_ws_per_key', 'uq_frag_hash_ws_master');
   ```

5. 배포하고 `npm run migrate`를 실행한다. 아직 키 범위로 판정하며 로그에 `[DedupScope] 키 범위 색인(...)이 있어 해당 경로의 중복 판정은 키 범위로 동작한다`가 한 번 나온다.
6. 서버가 잘 도는지 본 뒤 키 범위 색인을 지운다. 옵션 없이 실행하면 할 일만 출력한다.

   ```bash
   node scripts/ops/finish-dedup-scope.mjs
   node scripts/ops/finish-dedup-scope.mjs --confirm
   ```

   workspace 범위 색인 두 개가 유효하지 않으면 아무것도 지우지 않는다. 이름은 같은데 정의가 다른 색인은 지우지 않고 알린다. `--url`, `--lock-timeout`, `--retries`, `--retry-wait-ms`, `--retry-max-wait-ms`를 쓸 수 있고 뜻은 `online-index.mjs`와 같다. 서버는 색인 상태를 60초 동안 기억하므로 지운 뒤 1분 안에 새 범위로 바뀐다.

7. 4단계 질의를 다시 실행해 workspace 범위 색인만 남았는지 보고, 겹치는 행이 없는지 확인한다. 아래 질의가 0행이어야 한다.

   ```sql
   SELECT key_id, COALESCE(workspace, '') AS ws, content_hash, count(*) AS n
     FROM agent_memory.fragments
    GROUP BY 1, 2, 3
   HAVING count(*) > 1;
   ```

6단계가 도중에 멈추면 키 범위 색인이 `indisvalid = false`로 남는다. 이 색인은 검색에 쓰이지 않지만 겹치는 값은 계속 막으므로 판정도 키 범위에 머물고, 로그에 `[DedupScope] 무효 상태의 판정 색인(...)`이 나온다. 열린 트랜잭션이 끝난 뒤 `finish-dedup-scope.mjs --confirm`을 다시 실행하면 지워진다. 지우지 않고 원래대로 돌리려면 남은 이름으로 다음을 실행한다.

```sql
REINDEX INDEX CONCURRENTLY agent_memory.uq_frag_hash_per_key;
REINDEX INDEX CONCURRENTLY agent_memory.uq_frag_hash_master;
```

전환한 뒤 전역 기억을 workspace로 옮길 때는 관리 콘솔의 Workspace 정리 화면이나 `anchormind workspace move`를 쓴다. 옮길 곳에 같은 본문이 이미 있으면 그 기억을 남기고 원래 기억은 닫는다. 미리보기에 건수가 나오고, 작업을 되돌리면 닫은 기억도 다시 열린다.

### 되돌리기

**판정 범위만 되돌리기.** `MEMENTO_DEDUP_SCOPE=key`로 둔다. 이미 workspace마다 저장된 같은 본문은 그대로 남는다. 키 범위 색인이 없으면 두 workspace에 같은 본문을 동시에 저장할 때 둘 다 저장될 수 있다.

**6단계 전에 코드를 되돌리기.** 이전 버전을 그대로 배포한다. 새 색인이 함께 있어도 된다. 지우려면 다음을 실행한다.

```sql
SET lock_timeout = '3s';
DROP INDEX CONCURRENTLY IF EXISTS agent_memory.uq_frag_hash_ws_per_key;
DROP INDEX CONCURRENTLY IF EXISTS agent_memory.uq_frag_hash_ws_master;
```

**6단계 뒤에 코드를 되돌리기.** 이전 버전은 키 범위 색인이 없으면 저장에 실패하므로(42P10) 색인부터 다시 만든다.

1. `MEMENTO_DEDUP_SCOPE=key`로 두어 겹치는 본문이 더 생기지 않게 한다.
2. 겹치는 행을 찾는다.

   ```sql
   SELECT key_id, content_hash, count(*) AS n, array_agg(id ORDER BY created_at) AS ids
     FROM agent_memory.fragments
    GROUP BY key_id, content_hash
   HAVING count(*) > 1;
   ```

3. 남길 기억을 정하고 나머지를 `forget`이나 `amend`로 정리한다. 2번이 0행이 될 때까지 한다.
4. 키 범위 색인을 만든다. 실패하면 `DROP INDEX CONCURRENTLY IF EXISTS`로 지우고 2번부터 다시 한다.

   ```sql
   SET lock_timeout = '3s';
   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_frag_hash_per_key
       ON agent_memory.fragments (key_id, content_hash) WHERE key_id IS NOT NULL;
   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_frag_hash_master
       ON agent_memory.fragments (content_hash) WHERE key_id IS NULL;
   ```

5. 이전 버전을 배포한다.

## 키 비밀 이관

migration-059부터 API 키의 해시를 `api_key_secrets` 표에 둔다. 키를 회전할 때 옛 키와 새 키를 잠시 함께 쓰려면 키 하나에 해시가 여러 개 필요하기 때문이다. 이 표에 없는 키는 `api_keys.key_hash`로 인증하므로 옮기기 전에도 기존 키는 그대로 동작한다.

1. 옮길 건수를 본다. 이 실행은 읽기만 한다.

   ```sh
   node scripts/ops/backfill-key-secrets.mjs
   ```

2. 옮긴다. 500건씩 옮기고 끝나면 두 표가 맞는지 확인한다. 맞지 않으면 종료 코드 1로 끝나며, 다시 실행해도 안전하다.

   ```sh
   node scripts/ops/backfill-key-secrets.mjs --confirm
   ```

3. `memento_api_key_lookup_total{source="legacy"}`가 더 늘지 않는지 본다. 늘어나면 서버를 하나씩 재시작하는 동안 옛 코드가 만든 키가 있는 것이므로 2번을 다시 실행한다.

되돌릴 때는 이전 버전을 그대로 배포한다. 현재 키는 계속 인증되고 폐기한 키는 거부된다. 다만 회전하면서 함께 쓰던 옛 키는 바로 거부되고, 만료(`expires_at`)와 허용 주소(`allowed_cidrs`)는 적용되지 않는다. 새 표와 열은 지우지 않아도 된다.

## 본문 어휘 채널

`recall`이 본문에 나온 단어로 기억을 찾게 하려면 `fragments.content_tokens` 열(migration-053), 색인 `idx_fragments_content_tokens`(migration-100), 기존 기억의 토큰이 모두 있어야 한다. 새로 저장하는 기억에는 토큰이 자동으로 들어간다. 색인이 없거나 유효하지 않으면 이 검색만 쉬고 다른 검색은 그대로 동작한다.

1. 열과 색인을 먼저 만든다. 기존 행을 채우기 전에 만들어야 색인이 빨리 끝난다. migration-053이 이미 적용된 DB는 첫 줄을 건너뛴다.

   ```bash
   psql -1 -f lib/memory/migrations/migration-053-content-tokens.sql
   node scripts/ops/online-index.mjs --dry-run --index idx_fragments_content_tokens
   node scripts/ops/online-index.mjs --confirm --index idx_fragments_content_tokens --data-dir <데이터 디렉터리>
   ```

2. 배포하고 `npm run migrate`를 실행한다. 서버는 색인이 생긴 것을 60초 안에 알아챈다.
3. 기존 기억의 토큰을 채운다. 옵션 없이 실행하면 키별로 남은 수만 보여 준다. 중간에 끊기면 같은 명령을 다시 실행한다.

   ```bash
   node scripts/backfill-content-tokens.mjs
   node scripts/backfill-content-tokens.mjs --confirm
   ```

   묶음 크기는 `--batch-size`(기본 200, 최대 5000)로 바꾼다. 실패한 행만 다시 하려면 `--retry-failures`를, 끝난 작업을 처음부터 다시 하려면 `--restart`를 더한다. 진행 기록의 이름은 `--job`(기본 `content-tokens`)이다.

4. `memento_lexical_tokens_coverage_ratio`가 1이고 `memento_lexical_tokens_missing`이 0이면 끝났다. 10분마다 다시 센다. 키별로는 다음 질의로 본다.

   ```sql
   SELECT key_id, count(*) AS total, count(*) FILTER (WHERE content_tokens IS NULL) AS missing
     FROM agent_memory.fragments
    WHERE valid_to IS NULL
    GROUP BY key_id;
   ```

이 검색을 끄려면 `MEMENTO_LEXICAL_CHANNEL=off`로 둔다. 끈 동안에는 토큰도 만들지 않으므로 다시 켤 때 `node scripts/backfill-content-tokens.mjs --confirm --restart`를 실행한다. 이전 버전으로 되돌릴 때 열과 색인은 지우지 않아도 된다. 색인만 지우려면 `DROP INDEX CONCURRENTLY IF EXISTS agent_memory.idx_fragments_content_tokens`를 실행한다.

## 합성 역질의 (migration-061)

합성 역질의는 기억마다 "이 기억을 찾을 만한 질문"을 LLM으로 미리 만들어 검색에 쓰는 기능이다. migration-061부터 어느 본문으로 만들었는지를 함께 저장하고 지금 본문과 다른 질문은 검색에서 뺀다. 이 기능을 켜 둔 DB는 기존 질문을 다시 만든다.

1. 다시 만들 수를 본다.

   ```bash
   npm run backfill:synthetic-query-versions -- --limit=100
   ```

2. 만든다. LLM을 부르므로 `--limit`(1~10000)으로 한 번에 처리할 수를 정하고 나눠 실행한다.

   ```bash
   npm run backfill:synthetic-query-versions -- --apply --limit=100
   ```

3. 1번에서 남은 수가 0이 되면 옛 질문을 지운다.

   ```bash
   npm run backfill:synthetic-query-versions -- --apply --delete-stale
   ```

다시 만드는 동안 옛 질문도 검색에 쓰려면 `MEMENTO_DERIVED_FRESHNESS_ENFORCE=false`로 둔다.
