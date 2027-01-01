# 업그레이드 노트

이미 쓰고 있는 서버를 새 버전으로 올리는 방법이다. 처음 설치한다면 [설치 안내](../INSTALL.md)를 본다.

## 공통 절차

1. DB를 백업한다. 옵션과 복구 방법은 [백업과 복구](backup-restore.md)에 있다.
   ```bash
   scripts/ops/backup.sh --label pre-migration
   ```
2. 새 코드를 받는다.
   ```bash
   git pull origin main
   npm install
   ```
3. 마이그레이션을 적용한다. 새 코드는 새 열을 쓰기 때문에 서버를 다시 시작하기 전에 한다.
   ```bash
   npm run migrate
   ```
4. 서버를 다시 시작한다(systemd, pm2, docker 등 쓰는 방식대로).
5. 상태를 확인한다.
   ```bash
   anchormind health
   ```

`npm run migrate`는 아직 적용하지 않은 마이그레이션만 번호순으로 적용한다. 몇 버전을 건너뛰어 올려도 명령은 같다. 접속 정보는 `.env`에서 읽고 `MEMENTO_DB_OWNER_URL`, `DATABASE_URL`, `POSTGRES_*` 순으로 쓴다. 잠금을 얻지 못해 실패한 마이그레이션은 적용한 것으로 기록되지 않으므로 같은 명령을 다시 실행한다.

`anchormind update`는 2번과 3번을 대신한다. 옵션 없이 실행하면 할 일만 보여 주고, `--execute`를 주면 단계마다 물어보고 실행한다. 백업과 재시작은 직접 한다.

기본값이 바뀌어도 `.env`에 적어 둔 값은 그대로 적용된다.

대부분은 여기서 끝난다. 아래 표에 해당하면 그 절의 작업을 더 한다.

## 추가 작업이 필요한 경우

지금 어디까지 적용했는지는 `SELECT max(filename) FROM agent_memory.schema_migrations;`로 확인한다. 표의 번호가 그보다 크면 이번에 적용되는 마이그레이션이다.

| 상황 | 볼 곳 |
|------|-----------|
| migration-053 ~ 060이 적용된다. 앵커를 쓰는 API 키가 있거나 기존 기억이 있다 | [1번](#1-앵커-권한-관리자-계정-본문-어휘-검색-migration-053--060) |
| migration-050이 적용된다. 기존 기억이 있다 | [2번](#2-중복-판정-범위-전환-migration-050) |
| migration-047이 적용된다. 기존 기억이 있다 | [3번](#3-agent-범위-전환-migration-047) |
| 임베딩 제공자, 모델, 차원, 저장 형식을 바꾼다 | [4번](#4-임베딩-제공자-모델-차원을-바꿨을-때) |
| 기억이나 링크가 수백만 건이라 색인을 만드는 동안 쓰기를 멈출 수 없다 | [5번](#5-행이-매우-많은-운영-db) |
| migration-074가 적용된다. 관리자 계정에 workspace 바인딩이 있다 | [6번](#6-관리자-workspace-바인딩-migration-074) |
| 옛 SSE에 `?accessKey=`로 붙는 클라이언트나 OAuth 클라이언트가 있다 | [7번](#7-기본값이-거부로-바뀐-스위치) |
| migration-090 ~ 093이 적용된다. 행이 많거나 도구 피드백을 모아 왔다 | [8번](#8-slot-목록과-모순-목록-색인-migration-090--093) |
| migration-094 ~ 098이 적용된다. API 키를 지워 왔거나 서버용 DB 계정을 직접 만들었다 | [9번](#9-세션-workspace와-관리-작업-migration-094--098) |
| migration-099 ~ 101이 적용된다. 도구를 직접 호출하는 코드가 있다 | [10번](#10-거부-응답과-검색-순위-migration-099--101) |
| migration-102, 103이 적용된다. 클라이언트를 직접 만들었거나 관리 API를 부르는 스크립트가 있다 | [11번](#11-세션-요청-인증과-관리자-화면-설정-migration-102-103) |
| 서버 응답을 직접 읽는 코드가 있거나 긴 기억을 저장해 왔다 (v11.0.0) | [12번](#12-검색-응답에서-빠지거나-옮겨-간-필드-v1100) |

`scripts/ops/` 아래의 명령과 1번의 백필 명령은 실수로 다른 DB를 바꾸지 않도록 `.env`를 읽지 않는다. 실행하기 전에 접속 대상을 한 번 정해 둔다. 아래 절의 명령은 이 값이 있다고 보고 적었다.

```bash
export PGHOST=<호스트> PGPORT=<포트> PGDATABASE=<DB> PGUSER=<사용자> PGPASSWORD=<비밀번호>
```

## 1. 앵커 권한, 관리자 계정, 본문 어휘 검색 (migration-053 ~ 060)

앵커(늘 먼저 불러오는 기억)를 지정하려면 API 키에 `anchor` 권한이 있어야 한다. 비밀번호와 TOTP로 로그인하는 관리자 계정이 생기고, `recall`이 본문에 나온 단어로도 기억을 찾는다.

1. 배포하기 전에, 최근 90일 동안 앵커를 저장한 키에 `anchor` 권한을 준다. 먼저 대상을 보고 `--apply`로 적용한다.
   ```bash
   node scripts/grant-anchor-permission.js
   node scripts/grant-anchor-permission.js --apply
   ```
2. 행이 많은 DB는 [5번](#5-행이-매우-많은-운영-db)의 색인을 먼저 만든다.
3. `npm run migrate`를 실행하고 서버를 다시 시작한다.
4. 기존 기억에 본문 검색용 토큰을 채우고, 키 해시를 새 표로 옮긴다. 두 명령 모두 중간에 끊기면 다시 실행한다.
   ```bash
   node scripts/backfill-content-tokens.mjs --confirm
   node scripts/ops/backfill-key-secrets.mjs --confirm
   ```
5. 이미 지운 기억의 요약이 사건 기록에 남아 있으면 `[삭제됨]`으로 바꾼다. 바꾼 요약은 백업에서만 되살릴 수 있다.
   ```bash
   node scripts/purge-orphan-case-summaries.js
   node scripts/purge-orphan-case-summaries.js --execute --i-have-a-backup
   ```
6. 관리자 계정을 쓰려면 `MEMENTO_ADMIN_SEAL_KEY`를 정한다. 32바이트 값을 base64나 64자 hex로 적으며 `openssl rand -hex 32`로 만들 수 있다. 이 값이 없으면 TOTP를 쓰는 계정은 로그인할 수 없으므로(503) 서버 밖에도 사본을 둔다. 저장소와 로그에는 남기지 않는다.
7. 첫 owner 계정은 마스터 키로 `POST /v1/internal/model/nothing/admin-users/bootstrap`을 불러 만든다. 계정을 만들지 않으면 지금처럼 마스터 키로 로그인한다.

확인: `/metrics`에서 `memento_lexical_tokens_missing`이 0에 가까워지고 `memento_api_key_lookup_total{source="legacy"}`가 더 늘지 않으면 4번이 끝난 것이다.

`MEMENTO_ANCHOR_PERMISSION`의 기본값은 `warn`이다. 권한이 없는 키가 앵커를 저장하면 앵커가 아닌 일반 기억으로 저장하고 경고한다. 그래서 1번을 배포 전에 해야 한다. 2주 정도 지켜보고 `memento_anchor_decision_total{outcome="downgraded",reason="permission"}`이 더 늘지 않으면, 저장을 아예 거부하는 `enforce`로 바꿔도 된다.

되돌리기: 이전 버전 코드로 돌아가도 새 열과 표는 그대로 두면 된다. 옛 코드는 이 값을 읽지 않는다.

## 2. 중복 판정 범위 전환 (migration-050)

같은 본문을 API 키 전체에서 한 번만 저장하던 것을 workspace마다 한 번씩 저장하도록 바꾼다(`MEMENTO_DEDUP_SCOPE=workspace`, 기본값). 마이그레이션 뒤에도 키 단위 색인이 남아 있어서, 이 색인을 지워야 새 기준이 적용된다. 새로 설치한 서버도 마찬가지다.

```bash
node scripts/ops/finish-dedup-scope.mjs            # 할 일만 보기
node scripts/ops/finish-dedup-scope.mjs --confirm  # 전환
```

확인: 명령이 끝에 출력하는 색인 상태에 `uq_frag_hash_ws_per_key`와 `uq_frag_hash_ws_master`만 유효한 것으로 남으면 끝났다. 1분 안에 새 기준이 적용된다.

키 단위로 되돌리려면 `MEMENTO_DEDUP_SCOPE=key`로 둔다. 자세한 절차는 [online-migration.md](online-migration.md#중복-판정-범위-전환)에 있다.

## 3. agent 범위 전환 (migration-047)

`agentId`를 생략하거나 `default`로 보내면 같은 키와 workspace가 함께 쓰는 기억이 되고, 다른 값을 보내면 그 agent만 보는 기억이 된다. 보통은 생략한다. 다른 agent의 기억까지 보는 `includePeerAgents=true`는 마스터 키만 쓸 수 있다.

1. `npm run migrate`를 실행한다.
2. 모든 서버를 새 코드로 바꾸고, 옛 코드가 더는 DB에 쓰지 않는지 확인한다.
3. 옛 변경 이력과 사건 기록에 agent와 workspace를 채운다. 채우기 전에는 기존 변경 이력이 비어 보일 수 있다.
   ```bash
   anchormind anchor-scope --backfill-snapshots                               # 남은 양 보기
   anchormind anchor-scope --backfill-snapshots --execute --approve-backfill  # 채우기
   ```
4. 클라이언트를 다시 연결한다. 전부터 열려 있던 세션은 `-32001`로 실패할 수 있고 `initialize`부터 다시 하면 된다.

한 번에 최대 1,000배치를 처리하며 배치 크기는 `--batch-size`(1~10,000, 기본 500)로 바꾼다. 남은 행이 있으면 다시 실행한다. 원본 기억이 지워진 행은 채울 수 없어서 `SNAPSHOT_BACKFILL_INCOMPLETE`와 함께 `sourceMissing`, `sourceDeleted` 건수가 나온다. 이 행은 다시 실행해도 그대로이고 조회에서 빠진다.

`MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE`의 기본값은 `true`라서 `default`가 아닌 `agentId`를 보내던 클라이언트도 계속 동작한다. 이때는 같은 키를 쓰는 agent끼리 서로의 `agentId`를 보낼 수 있다. `mcp_legacy_unbound_agent_scope_total`이 더 늘지 않으면 `false`로 바꾼다.

기존 앵커를 함께 쓰는 범위로 옮기려면 분류 파일을 만든다. `{"shared": ["<id>"], "private": ["<id>"]}`에서 `shared`에 적은 것만 바뀐다.

```bash
anchormind anchor-scope --classifications <파일>                             # 미리보기
anchormind anchor-scope --classifications <파일> --execute --approve-shared  # 옮기기
```

앵커가 아닌 기억도 옮기려면 `--include-non-anchors`를 더한다. 옮긴 agent 값은 코드를 되돌려도 그대로이므로 실행하기 전에 백업한다.

## 4. 임베딩 제공자, 모델, 차원을 바꿨을 때

모델이 다르면 벡터를 서로 비교할 수 없으므로 저장된 임베딩을 모두 다시 만든다. 관리자 화면의 설정에서 모델을 바꾸면 서버가 지금 임베딩으로 검색을 계속하면서 새 임베딩을 만들고, 다 만든 뒤 바꿔 끼운다. 이 방법을 쓰면 아래 명령은 필요 없다. 로컬 모델로 바꾸는 전체 순서는 [임베딩 안내](../embedding.md)에 있다.

명령으로 바꿀 때는 다음 순서로 한다. 열을 바꾸는 동안 표가 잠기므로 서버를 멈추고 실행한다.

1. `.env`의 `EMBEDDING_PROVIDER`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`를 새 값으로 바꾼다.
2. 열을 새 차원에 맞춘다. 차원이 달라진 표의 기존 임베딩은 이때 지워진다.
   ```bash
   node scripts/post-migrate-flexible-embedding-dims.js --dry-run
   node scripts/post-migrate-flexible-embedding-dims.js
   ```
   차원이 같은 다른 모델이면 이 명령이 하는 일이 없으므로 기존 임베딩을 직접 비운다.
   ```sql
   UPDATE agent_memory.fragments                SET embedding = NULL;
   UPDATE agent_memory.morpheme_dict            SET embedding = NULL;
   UPDATE agent_memory.fragment_segment         SET embedding = NULL;
   UPDATE agent_memory.fragment_synthetic_query SET embedding = NULL;
   ```
3. 임베딩을 다시 만들고 지금 설정을 기록한다. 외부 임베딩 API를 쓰면 이때 비용이 든다.
   ```bash
   node scripts/backfill-embeddings.js
   node scripts/backfill-morpheme-dict.js
   node scripts/backfill-fragment-segments.js --apply
   node scripts/check-embedding-consistency.js --record
   ```
   합성 역질의의 임베딩은 서버를 시작하면 5분마다 500건씩 다시 만들어진다.

2000차원을 넘는 모델(예: 3072차원인 `gemini-embedding-001`)은 열을 `halfvec`으로 만들며 pgvector 0.7.0 이상이 필요하다. `EMBEDDING_STORAGE=halfvec`으로 저장 형식만 바꿀 때는 2번만 실행한다. 기존 값을 그대로 옮기므로 임베딩을 다시 만들지 않는다.

확인: 서버를 시작할 때 `[embedding-consistency]` 오류와 재임베딩 경고가 나오지 않으면 끝났다.

## 5. 행이 매우 많은 운영 DB

`npm run migrate`가 색인을 만드는 동안에는 그 표에 쓸 수 없다. 표가 커서 그 시간을 감당하기 어려우면 `npm run migrate` 전에 색인을 온라인으로 만든다. 마이그레이션은 이미 있는 색인을 건너뛴다.

```bash
node scripts/ops/online-index.mjs --dry-run --index <색인 이름>
node scripts/ops/online-index.mjs --confirm --index <색인 이름> --data-dir <PostgreSQL 데이터 디렉터리>
```

`--index`는 여러 번 줄 수 있다. DB가 다른 장비에 있으면 `--data-dir` 대신 `--free-bytes <남은 바이트>`를 준다. 옵션과 실패했을 때 할 일은 [online-migration.md](online-migration.md)에 있다.

이번에 적용되는 마이그레이션의 색인만 만든다.

| 마이그레이션 | 색인 이름 | 먼저 할 일 |
|-|-|-|
| 050 | `uq_frag_hash_ws_per_key`, `uq_frag_hash_ws_master` | |
| 054 | `idx_ce_source_fragment_id` | |
| 065 | `idx_fragments_world_time` | 아래 A |
| 085 | `idx_fragment_links_part_of_from`, `idx_fragment_links_part_of_to` | |
| 092 | `idx_fragments_slot` | 아래 B |
| 093 | `idx_fragment_links_contradicts` | |
| 100 | `idx_fragments_content_tokens` | 아래 C |

아래 명령은 색인이 쓰는 열과 함수만 먼저 만든다. 나중에 `npm run migrate`가 같은 내용을 다시 실행해도 문제가 없다.

```bash
# A. 065의 열
psql -1 -c "SET LOCAL lock_timeout = '3s'" -c "ALTER TABLE agent_memory.fragments
  ADD COLUMN IF NOT EXISTS mention_time TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS event_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS event_time_end TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS event_time_precision TEXT"

# B. 092가 쓰는 함수
psql -1 -f lib/memory/migrations/migration-091-fragment-slots-function.sql

# C. 100의 열
psql -1 -f lib/memory/migrations/migration-053-content-tokens.sql
```

migration-034가 아직 적용되지 않은 오래된 DB는 아래 SQL을 `psql`에서 직접 실행한다.

```sql
ALTER TABLE agent_memory.fragments ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_fragments_idempotency_tenant
  ON agent_memory.fragments (key_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND key_id IS NOT NULL;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_fragments_idempotency_master
  ON agent_memory.fragments (idempotency_key)
  WHERE idempotency_key IS NOT NULL AND key_id IS NULL;
```

migration-037은 벡터 색인을 지우고 다시 만들기 때문에 미리 만들어 둘 수 없다. 037이 이번에 적용된다면 점검 시간을 잡고 올린다.

확인: 만든 색인이 아래 질의에 나오지 않아야 한다. 나온 색인은 만들다 실패한 것이다.

```sql
SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
 WHERE c.relnamespace = 'agent_memory'::regnamespace AND NOT i.indisvalid;
```

### 접근 기록 갱신을 바로 빠르게 하기 (migration-072)

migration-072는 `fragments`의 페이지에 빈자리를 10% 남겨(fillfactor 90) recall이 접근 기록을 고칠 때 색인을 건드리지 않게 한다. 새로 쓰는 페이지부터 적용되므로 기존 행이 많으면 효과가 천천히 나타난다. 바로 적용하려면 [pg_repack](https://reorg.github.io/pg_repack/)으로 표를 다시 쓴다. `VACUUM FULL`은 끝날 때까지 표를 잠그므로 쓰지 않는다. 효과는 `pg_stat_user_tables`의 `n_tup_hot_upd / n_tup_upd`로 본다.

```bash
pg_repack --table=agent_memory.fragments --no-order <접속 옵션>
```

## 6. 관리자 workspace 바인딩 (migration-074)

관리자 계정의 workspace 바인딩에는 키 그룹을 함께 적어야 한다. workspace 이름은 키마다 따로 정하는 것이라, 이름만 적으면 같은 이름을 쓰는 다른 키의 기억까지 열리기 때문이다. 그룹 없이 만든 기존 바인딩은 남아 있지만 권한을 주지 않으므로 그 계정은 해당 workspace를 볼 수 없다.

1. 대상 계정을 찾는다.
   ```sql
   SELECT u.username, b.role, b.workspace
     FROM agent_memory.admin_role_bindings b
     JOIN agent_memory.admin_users u ON u.id = b.user_id
    WHERE b.workspace IS NOT NULL AND b.group_id IS NULL;
   ```
2. 그룹이 없으면 그 workspace를 쓰는 키로 그룹을 만든다.
3. 관리 콘솔의 관리자 계정 화면에서 ROLES에 `역할@g:<그룹 id>/<workspace>` 형식으로 다시 넣는다. `PUT /v1/internal/model/nothing/admin-users/:id/roles`로도 할 수 있다.

확인: 1번 질의에 행이 나오지 않는다.

## 7. 기본값이 거부로 바뀐 스위치

| 스위치 | 이전 기본값 | 새 기본값 | 달라지는 동작 |
|-|-|-|-|
| `MEMENTO_OAUTH_REDIRECT_CHECK` | `warn` | `enforce` | `redirect_uri`가 등록되지 않은 값이면 `/authorize`가 그 주소로 보내지 않고 400 JSON을 돌려준다 |
| `MEMENTO_SSE_QUERY_KEY` | `allow` | `deny` | `GET /sse?accessKey=`가 401을 받는다. 클라이언트는 `Authorization: Bearer` 헤더로 키를 보낸다 |

바로 고칠 수 없는 클라이언트가 있으면 `.env`에 `MEMENTO_OAUTH_REDIRECT_CHECK=warn`, `MEMENTO_SSE_QUERY_KEY=allow`를 적고 다시 시작한다.

## 8. slot 목록과 모순 목록 색인 (migration-090 ~ 093)

행이 많은 DB는 `npm run migrate` 전에 [5번](#5-행이-매우-많은-운영-db)의 순서로 `idx_fragments_slot`과 `idx_fragment_links_contradicts`를 만든다. `idx_fragments_slot`은 migration-091의 함수를 쓰므로 함수를 먼저 만든다. 행이 적으면 공통 절차만 따른다.

이 버전부터 `tool_feedback`은 도구 이름에서 서버 접두어(`anchormind_mcp_`, `anchormind.` 등)를 떼고 저장한다. 전에 저장된 이름은 다음 명령으로 고친다.

```bash
node scripts/normalize-feedback-tool-names.js            # 바뀔 건수 보기
node scripts/normalize-feedback-tool-names.js --execute  # 고치기
```

## 9. 세션 workspace와 관리 작업 (migration-094 ~ 098)

- 기억이 남아 있는 API 키는 지울 수 없다. 키를 지우려면 먼저 `anchormind key transfer`로 기억을 다른 키에 옮기거나 `anchormind key purge`로 비운다. `.env`에 `MEMENTO_API_KEY_DELETE_GUARD`가 있으면 지운다.
- 서버용 DB 계정을 직접 만들어 쓰면 마이그레이션 뒤에 `admin_jobs`, `admin_job_items`, `fragment_trash`의 SELECT, INSERT, UPDATE, DELETE 권한을 그 계정에 준다. `anchormind db separate-role`로 만든 계정에는 자동으로 붙는다.
- 이미 지운 키를 가리키는 기억이 있으면 migration-094는 외래 키를 `NOT VALID`로 만든다. 새로 저장하는 기억과 키 삭제는 이 상태에서도 검사한다.

## 10. 거부 응답과 검색 순위 (migration-099 ~ 101)

행이 많은 DB는 `npm run migrate` 전에 [5번](#5-행이-매우-많은-운영-db)의 순서로 `idx_fragments_content_tokens`를 만든다.

### 기본값이 바뀐 스위치

| 스위치 | 이전 동작 | 새 기본값 | 달라지는 동작 |
|-|-|-|-|
| `MEMENTO_TOOL_ARGS_VALIDATION` | `warn` | `enforce` | 입력 형식에 맞지 않는 호출은 실행하지 않고 틀린 인자와 고치는 법을 돌려준다 |
| `MEMENTO_MISSING_WORKSPACE` | `warn` | `reject` | workspace를 알 수 없으면 remember, batch_remember, reflect를 저장하지 않는다 |
| `MEMENTO_CONTENT_OVERFLOW` | 잘라서 저장 | `reject` | 300자(episode 1,000자)를 넘는 본문을 저장하지 않는다. `truncate`로 두면 잘라서 저장한다 |
| `MEMENTO_INPUT_ERROR_FORMAT` | JSON-RPC 오류 | `tool` | 거부를 `isError: true`인 도구 결과로 알린다. `-32602`, `-32003`을 직접 처리하는 클라이언트가 있으면 `protocol`로 둔다 |

workspace는 호출 인자, 세션, 키의 `default_workspace` 순으로 정한다. 키 하나를 프로젝트 하나에서만 쓰면 키에 `default_workspace`를 두면 된다. 모든 프로젝트에서 쓸 기억은 `workspace: ""`로 저장한다.

### 응답 모양

- `context(structured=true)`의 기억은 `core`, `working`, `anchors`, `learning`에 한 번씩만 나온다. 최상위 `fragments` 목록은 없어지고 `rankedInjection.items`에는 순위와 id만 있으므로 본문은 위 네 절에서 읽는다. 값이 비었거나 기본값인 필드와 `keywords`, `ttl_tier`, `access_count` 같은 내부 열도 나오지 않는다.
- remember 응답에 `importance_capped`가 있으면 유형이나 본문 길이 때문에 중요도를 낮춰 저장했다는 뜻이다.

### 검색 순위

순위에서 유사도의 비중이 0.3에서 0.6으로 커지고 최근성은 0.3에서 0.1로 줄었다. 그래서 오래된 기억도 질문과 맞으면 앞에 나온다. `config/memory.js`의 `ranking`을 직접 고쳐 쓰던 설치는 [설정](../configuration.md)을 보고 값을 다시 맞춘다.

검색이 스스로 배운 유사도 하한은 임베딩 모델별로 따로 저장한다. 전에 배운 값은 쓰지 않고 검색 50번 뒤부터 새 값을 쓴다.

## 11. 세션 요청 인증과 관리자 화면 설정 (migration-102, 103)

### 기본값이 거부로 바뀐 보안 설정

| 스위치 | 이전 기본값 | 새 기본값 | 달라지는 동작 |
|-|-|-|-|
| `MEMENTO_WORKSPACE_READ_AUTHZ` | `warn` | `enforce` | 키의 허용 workspace 밖을 읽는 요청을 거부하고 읽을 수 있는 workspace를 알려 준다 |
| `MEMENTO_RESERVED_AGENT_IDS` | `warn` | `enforce` | API 키 요청이 `agentId`로 `system`이나 `admin`을 쓰면 거부한다 |
| `MEMENTO_SESSION_ID_POLICY` | `warn` | `enforce` | 쿼리스트링으로 보낸 세션 ID는 400, UUID가 아닌 세션 ID의 복구는 404를 받는다 |

`MEMENTO_SESSION_CREDENTIAL_CHECK=enforce`(기본)는 이제 키를 보내지 않은 세션 요청도 401로 거부한다. 첫 `initialize`에만 키를 보내던 클라이언트는 모든 요청에 `Authorization: Bearer <키>`를 보내야 한다. 바로 고칠 수 없거나 `MEMENTO_SSE_QUERY_KEY=allow`로 옛 SSE를 쓰면 `MEMENTO_SESSION_CREDENTIAL_CHECK=warn`으로 둔다.

허용 workspace를 정해 둔 키는 아래 질의로 찾는다. 이 키를 쓰는 클라이언트가 목록 밖의 workspace도 읽어 왔다면 관리자 화면의 키 상세에서 목록에 더한다. 거부가 있었는지는 `memento_workspace_read_authz_total`로 본다.

```sql
SELECT id, name, allowed_workspaces, default_workspace
  FROM agent_memory.api_keys
 WHERE status = 'active' AND allowed_workspaces IS NOT NULL;
```

### 관리 API의 세션 id

`GET /sessions`와 로그, 검색 기록 응답은 세션 id 대신 16자리 참조값을 돌려준다. 세션 상세, 요약, 종료 경로도 이 참조값을 받는다. 세션 id로 관리 API를 부르던 스크립트는 목록에서 받은 값을 쓰게 바꾼다.

### 설정

- 관리자 화면에서 저장한 설정은 `.env`보다 먼저 적용된다. 화면에서 아무것도 저장하지 않으면 지금까지처럼 `.env`와 환경 변수를 쓴다. 되돌리는 방법은 [설정](../configuration.md)에 있다.
- LLM API 키 같은 비밀값을 화면에서 저장하려면 `anchormind settings seal-key --write`로 봉인 키를 만들고 서버를 다시 시작한다. `MEMENTO_ADMIN_SEAL_KEY`가 이미 있으면 그대로 쓴다.
- 서버가 시작할 때 DB에 닿지 못하면 끝나지 않고 연결될 때까지 기다린다. 그동안 `/health/live`는 200, `/health/ready`는 503이다.
- `CACHE_DB_TTL`, `FRAGMENT_DEFAULT_LIMIT`, `RATE_LIMIT_MAX_REQUESTS`, `SSE_RETRY_MS`는 더 이상 읽지 않는다. 남아 있으면 시작할 때 경고가 나오고, `MEMENTO_CONFIG_STRICT=true`이면 서버가 시작하지 않으므로 `.env`에서 지운다.
- `LLM_TOKEN_BUDGET_INPUT`이나 `LLM_TOKEN_BUDGET_OUTPUT`을 정해 둔 설치는 한도에 이르면 다음 기간까지 LLM을 부르지 않는다.
- 예시 환경 파일은 `.env.example` 하나다. `.env.example.minimal`을 복사하던 스크립트는 이름을 바꾼다.

### DB 계정 나누기

서버가 표 소유자 계정으로 접속하면 PostgreSQL의 행 수준 보안이 적용되지 않는다. `anchormind db separate-role --write`로 서버가 쓸 계정을 따로 만들 수 있다. 하지 않아도 서버는 전처럼 동작한다. 절차는 [행 수준 보안](row-level-security.md)에 있다. migration-103은 이렇게 나눈 서버의 검색을 빠르게 한다.

## 12. 검색 응답에서 빠지거나 옮겨 간 필드 (v11.0.0)

DB 마이그레이션도, 새로 넣을 설정도 없다. 서버를 다시 시작하면 적용된다. Claude Code나 Cursor 같은 에이전트에 연결해서만 쓰면 코드를 고칠 일도 없다.

### 검색 결과에서 빠진 필드

recall 결과에 `age_days`, `access_count`, `confidence`와 값이 비어 있는 필드가 나오지 않는다. 필요하면 `fields`에 이름을 적는다. `fields`를 쓰면 **적은 필드만** 오므로 함께 쓰는 필드도 모두 적는다.

```json
{ "text": "배포 절차", "fields": ["id", "content", "created_at", "access_count"] }
```

### 짧아진 값

| 값 | 전 | 후 |
|-|-|-|
| 시각 | `2026-01-15T09:30:12.345Z` | `2026-01-15T09:30Z` |
| `importance`, `similarity` | `0.7312455` | `0.73` |

`fields`에 적은 필드는 줄이지 않은 값으로 온다. 응답 JSON의 줄바꿈과 들여쓰기도 없앴다. 응답을 글자 위치로 잘라 쓰는 스크립트가 있으면 JSON으로 읽도록 바꾼다.

### 옮겨 간 안내

서버의 안내는 모두 `_meta.hints`에 있다.

| 전에 읽던 곳 | 이제 읽을 곳 |
|-|-|
| `_meta.suggestion`, `_meta.fixes` | `_meta.hints[].suggestion`(설명), `_meta.hints[].example`(호출 예시) |
| `_meta.hints[].args`, `_meta.hints[].trigger` | `_meta.hints[].example` |

`example`에서 `<<…>>`로 표시된 부분은 알맞은 값으로 바꿔서 보낸다. 그대로 보내면 호출이 거부된다.

### 함께 나오는 연결된 기억

내용이 비슷해서 서버가 자동으로 연결한 기억은 검색 결과에 함께 나오지 않는다. 필요하면 recall에 `linkRelationType="related"`를 준다.

### 나누다가 내용이 빠진 기억 되돌리기

서버는 긴 기억을 여러 개로 나눠 보관한다. 이전 버전에서는 나눌 때 파일명, 경로, 식별자가 빠지는 경우가 있었다. v11.0.0부터는 빠지는 내용이 있으면 나누지 않는다. 전에 나눈 기억은 다음 명령으로 되돌린다.

```bash
anchormind cleanup --lossy-splits            # 내용이 빠진 기억 보기
anchormind cleanup --lossy-splits --execute  # 나누기 전 기억으로 되돌리기
```

## 마이그레이션 파일을 직접 다룰 때

- 각 마이그레이션이 바꾸는 내용은 `lib/memory/migrations/`에 있는 SQL 파일의 머리 주석에 있다. 046번은 쓰지 않은 번호라 파일이 없다.
- 파일 하나만 적용하려면 `psql -1 "$DATABASE_URL" -f lib/memory/migrations/<파일>`을 쓴다. 적용 기록이 남지 않으므로 되도록 `npm run migrate`를 쓴다.
- 되돌리는 SQL 파일은 `rollback-migration-NNN-*.sql`로 이름 짓는다. `npm run migrate`는 `migration-*.sql`만 실행한다.
- 새 마이그레이션 파일을 만드는 규칙은 [migration-conventions.md](../migration-conventions.md)에 있다.
- 오래전에 만든 임베딩을 한 번 정규화하려면 `node scripts/normalize-vectors.js`를 실행한다. 내용이 거의 없는 기억을 찾아 지우는 `node scripts/cleanup-noise.js`는 [유지보수](maintenance.md)에 있다.
