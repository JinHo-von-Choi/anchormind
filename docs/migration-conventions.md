# 마이그레이션 규약

DB 구조를 바꾸는 SQL 파일을 새로 만들 때 지키는 규칙이다. 만든 파일을 큰 DB에 중단 없이 적용하는 순서는 [operations/online-migration.md](operations/online-migration.md)에 있다.

## 새 파일을 추가하는 순서

1. 가장 높은 번호를 확인한다.

   ```sh
   ls lib/memory/migrations/migration-*.sql | sort | tail -1
   ```

2. 다음 번호로 `lib/memory/migrations/migration-NNN-<이름>.sql`을 만든다. 머리 주석에 무엇을 왜 바꾸는지 적는다.
3. 규약을 검사한다. CI의 Lint migrations 단계에서도 같은 검사를 한다.

   ```sh
   npm run lint:migrations
   ```

4. 개발용 DB에 두 번 적용해 본다. 두 번째 실행도 오류 없이 끝나야 한다.

   ```sh
   npm run migrate
   ```

## 파일 이름

- 형식은 `migration-NNN-<이름>.sql`이다. 예: `migration-036-split-attempt-failed-at.sql`
- `NNN`은 0을 채운 세 자리 번호이고 기존 최대 번호보다 커야 한다. 비어 있는 번호(`046`)는 다시 쓰지 않는다. 이미 더 높은 번호까지 적용한 DB에서 실행 순서가 달라지기 때문이다.
- 이름에는 소문자, 숫자, 하이픈만 쓴다.
- 다른 브랜치와 번호가 겹치면 합칠 때 다음 번호로 바꾼다.

## 파일에 쓰지 않는 구문

`scripts/migrate.js`가 파일마다 트랜잭션을 열고 닫으며 적용 기록도 직접 남긴다. 그래서 파일에는 변경할 SQL만 쓴다.

| 쓰지 않는 구문 | 이유 | 규칙 id |
|-|-|-|
| `BEGIN`, `COMMIT` | 트랜잭션이 도중에 끝나 실패해도 되돌릴 수 없다 | `no-begin`, `no-commit` |
| `INSERT INTO agent_memory.schema_migrations` | 적용 기록이 두 번 들어간다 | `no-schema-migrations-insert` |
| `CONCURRENTLY` | 트랜잭션 안에서 실행할 수 없다 | `no-concurrently` |

## 여러 번 실행해도 되게 쓰기

| 작업 | 구문 |
|-|-|
| 표 만들기 | `CREATE TABLE IF NOT EXISTS` |
| 색인 만들기 | `CREATE INDEX IF NOT EXISTS` |
| 열 추가 | `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` |
| 시퀀스 만들기 | `CREATE SEQUENCE IF NOT EXISTS` |
| 타입 만들기 | `DO $$ BEGIN CREATE TYPE ...; EXCEPTION WHEN duplicate_object THEN NULL; END $$` |

## 벡터 색인

벡터 색인에는 `vector_cosine_ops`를 그대로 쓴다. 임베딩 열이 `vector`인지 `halfvec`인지는 설치마다 다르며 `migrate.js`가 실행할 때 맞는 이름으로 바꾼다.

```sql
CREATE INDEX IF NOT EXISTS idx_example_embedding
    ON agent_memory.example USING hnsw (embedding vector_cosine_ops);
```

## 행 수준 보안 정책

정책에서 세션 변수를 읽을 때는 `(SELECT current_setting('app.current_key_id', true))`처럼 `SELECT`로 감싼다. 감싸지 않으면 행마다 다시 읽어서 기억이 많은 키의 검색이 두 배 가까이 느려진다.

## 큰 표를 바꿀 때

`fragments`, `fragment_links`, `case_events`, `search_events`는 행이 많아 색인을 만들거나 제약을 검사하는 동안 쓰기가 오래 막힌다. 그래서 파일에는 금방 끝나는 변경만 둔다.

| 파일에 두는 것 | 따로 하는 것 |
|-|-|
| 기본값 없는 nullable 열 추가 | 값 채우기, `NOT NULL` 추가 |
| `ADD CONSTRAINT ... NOT VALID` | `VALIDATE CONSTRAINT` |
| 작업 목록에 등록한 색인의 `CREATE INDEX IF NOT EXISTS` | `scripts/ops/online-index.mjs`로 색인 먼저 만들기 |

금방 끝나는 변경도 잠깐 표 전체를 잠근다. 다른 트랜잭션이 오래 열려 있으면 이 잠금을 기다리는 동안 그 표의 읽기와 쓰기가 뒤에 줄을 선다. 큰 표를 바꾸는 파일은 본문 맨 위에서 대기 시간을 3초로 제한한다. 시간 안에 잠금을 얻지 못하면 파일 전체가 취소되므로 다시 실행하면 된다.

```sql
SET LOCAL lock_timeout = '3s';
ALTER TABLE agent_memory.fragments ADD COLUMN IF NOT EXISTS example_col integer;
```

제약을 바꿀 때는 새 제약을 `NOT VALID`로 추가하고 검증을 마친 뒤 옛 제약을 지운다.

### 색인 등록

큰 표의 색인은 `scripts/ops/index-manifest.json`에 등록한다. `online-index.mjs`는 이 목록에 있는 색인만 만든다.

```json
{ "name": "idx_fragments_example", "table": "fragments", "unique": false,
  "definition": "ON agent_memory.fragments (workspace, topic) WHERE valid_to IS NULL" }
```

`definition`은 색인 이름 뒤에 오는 부분이다. `ON agent_memory.<표>`로 시작하고 `;`와 주석은 넣지 않는다. 마이그레이션 파일에는 이름과 정의가 같은 문을 둔다.

```sql
CREATE INDEX IF NOT EXISTS idx_fragments_example
    ON agent_memory.fragments (workspace, topic) WHERE valid_to IS NULL;
```

`"baseline": true`인 항목은 번호 050 미만의 마이그레이션이 만드는 색인이다. `online-index.mjs`로는 만들 수 없다.

## 검사 규칙

번호 050 이상인 파일은 앞의 `no-concurrently`와 아래 규칙도 검사한다.

| 규칙 id | 위반 |
|-|-|
| `large-index-unregistered` | 큰 표의 색인 이름이 작업 목록에 없다. 이름 없는 `CREATE INDEX ON ...`도 해당한다 |
| `large-index-table-mismatch` | 작업 목록에 적힌 표와 다른 큰 표에 색인을 만든다 |
| `large-index-if-not-exists` | 큰 표의 `CREATE INDEX`에 `IF NOT EXISTS`가 없다 |

- 주석과 작은따옴표 문자열은 검사하지 않는다. `$$ ... $$` 안의 글과 `EXECUTE` 뒤의 문자열은 코드로 보고 검사하므로 `COMMENT`의 설명은 작은따옴표로 쓴다.
- `migration-034-v2.16.0-bundle.sql`은 파일 이름 검사에서 제외한다.
- 일부 번호부터만 검사하려면 `MIGRATION_LINT_FROM`에 시작 번호를 적는다. 기본값은 0이다. 번호가 겹치는지는 이 값과 관계없이 전체 파일에서 확인한다.

  ```bash
  MIGRATION_LINT_FROM=036 npm run lint:migrations
  ```
