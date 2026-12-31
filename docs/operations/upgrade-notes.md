# 업그레이드 노트

이미 설치해 쓰는 서버를 새 버전으로 올릴 때 보는 문서다. 처음 설치하는 경우에는 [README](../../README.md#어떻게-설치하는데)를 본다.

## 공통 절차

업그레이드는 모두 같은 순서로 진행한다.

1. 백업한다. `scripts/ops/backup.sh --label pre-migration`
2. 코드를 받는다.
   ```bash
   git pull origin main
   npm install
   ```
3. 마이그레이션을 먼저 적용한다. 서버 재시작보다 앞서 해야 한다. 새 코드가 새 컬럼을 쓰기 때문이다.
   ```bash
   npm run migrate
   ```
4. 서비스를 재시작한다. (systemd, pm2, docker 등 쓰는 방식대로)

`npm run migrate`는 아직 적용하지 않은 마이그레이션만 순서대로 적용한다. 오래된 버전에서 올릴 때도 명령은 같다. DB 접속 정보는 `.env`에서 읽는다.

대부분은 여기서 끝난다. 아래 경우에만 작업이 더 필요하다.

## 추가 작업이 필요한 경우

| 상황 | 해야 할 일 |
|------|-----------|
| 앵커 권한, 관리자 계정, 본문 어휘 검색이 들어간 업데이트 (migration-053 ~ 060) | [아래 1번](#1-앵커-권한-관리자-계정-본문-어휘-검색-migration-053--060) |
| 같은 내용을 중복으로 보는 기준이 바뀌는 업데이트 (migration-050) | [아래 2번](#2-중복-판정-범위-전환-migration-050) |
| agent 범위 구분이 들어간 업데이트 (migration-047) | [아래 3번](#3-agent-범위-전환-migration-047) |
| 임베딩 제공자, 모델, 차원을 바꿨다 | [아래 4번](#4-임베딩-제공자-모델-차원을-바꿨을-때) |
| 행이 수백만 건인 운영 DB | [아래 5번](#5-행이-매우-많은-운영-db) |
| 관리자 계정에 workspace 바인딩이 있다 (migration-074) | [아래 6번](#6-관리자-workspace-바인딩-migration-074) |
| 옛 SSE를 `?accessKey=` 쿼리 키로 붙는 클라이언트가 있거나, OAuth 클라이언트가 등록되지 않은 `redirect_uri`로 오류 응답을 받는다 | [아래 7번](#7-기본값이-거부로-바뀐-스위치) |
| slot 목록 도구와 모순 목록 색인이 들어간 업데이트 (migration-090 ~ 093) | [아래 8번](#8-slot-목록과-모순-목록-색인-migration-090--093) |
| 세션 workspace와 관리 작업이 들어간 업데이트 (migration-094 ~ 098) | [아래 9번](#9-세션-workspace와-관리-작업-migration-094--098) |
| 거부 응답과 검색 순위가 바뀌는 업데이트 (migration-099 ~ 101) | [아래 10번](#10-거부-응답과-검색-순위-migration-099--101) |
| 세션 요청 인증이 바뀌고 관리자 화면 설정이 들어간 업데이트 (migration-102, 103) | [아래 11번](#11-세션-요청-인증과-관리자-화면-설정-migration-102-103) |
| 서버 응답을 직접 읽는 코드가 있거나, 긴 기억을 저장해 왔다 (v11.0.0) | [아래 12번](#12-검색-응답에서-빠지거나-옮겨-간-필드-v1100) |

## 1. 앵커 권한, 관리자 계정, 본문 어휘 검색 (migration-053 ~ 060)

바뀌는 내용은 다음과 같다.

- 앵커를 지정하려면 키에 `anchor` 권한이 있어야 한다.
- 비밀번호와 TOTP로 로그인하는 관리자 계정이 생긴다.
- `recall`에 본문 단어로 찾는 검색 경로가 추가된다.

이 마이그레이션은 열과 표만 더한다. 행이 많은 표의 색인은 마이그레이션에서 만들지 않고, `scripts/ops/online-index.mjs`가 쓰기를 막지 않은 채 만든다.

기존 설치에서는 이 순서로 진행한다.

1. 배포 전에 앵커를 쓰는 키에 권한을 준다.
   ```bash
   node scripts/grant-anchor-permission.js --apply
   ```
2. `npm run migrate` 전에 `case_events(source_fragment_id)` 색인을 만든다. 명령은 [online-migration.md](online-migration.md#migration-053--060-배포-순서)에 있다.
3. `npm run migrate`를 실행한다.
4. 마이그레이션 뒤에 본문 어휘 색인을 만든다. 빈 표라면 바로 끝난다.
   ```bash
   node scripts/ops/online-index.mjs --dry-run --index idx_fragments_content_tokens
   PGHOST=<호스트> PGDATABASE=<DB> PGUSER=<사용자> PGPASSWORD=<비밀번호> \
     node scripts/ops/online-index.mjs --confirm --index idx_fragments_content_tokens --data-dir <데이터 디렉터리>
   ```
5. 기존 파편의 토큰과 키 비밀을 채운다.
   ```bash
   node scripts/backfill-content-tokens.mjs --confirm
   node scripts/ops/backfill-key-secrets.mjs --confirm
   ```

새로 설치한 서버는 4번만 하면 된다.

참고:

- 4번의 색인이 유효해지기 전에는 본문 어휘 검색이 동작하지 않는다.
- 관리자 계정을 쓰려면 먼저 환경 변수 `MEMENTO_ADMIN_SEAL_KEY`(32바이트, base64 또는 64자 hex)를 설정한다. `openssl rand -hex 32`의 출력을 쓰면 된다. 이 값은 서버 환경 변수와 오프라인 사본에만 두고, 저장소나 로그에는 남기지 않는다.
- 관리자 계정이 없으면 마스터 키 로그인만 동작한다. 첫 owner 계정은 마스터 키로 `POST /v1/internal/model/nothing/admin-users/bootstrap`을 호출해 만든다.

되돌리기는 [online-migration.md](online-migration.md#migration-053--060-배포-순서)에 있다.

## 2. 중복 판정 범위 전환 (migration-050)

바뀌는 것: 같은 본문을 "키 단위"가 아니라 "키와 workspace 단위"로 중복으로 판단한다 (`MEMENTO_DEDUP_SCOPE=workspace`, 기본).

마이그레이션만으로는 전환이 끝나지 않는다. 키 단위 색인이 남아 있어 마무리 명령이 필요하다.

```bash
# 옵션 없이 실행하면 할 일만 출력한다
node scripts/ops/finish-dedup-scope.mjs

# 실제 전환. 접속 대상은 환경 변수로 준다 (이 스크립트는 .env를 읽지 않는다)
PGHOST=<호스트> PGDATABASE=<DB> PGUSER=<사용자> PGPASSWORD=<비밀번호> \
  node scripts/ops/finish-dedup-scope.mjs --confirm
```

지금 어떤 색인이 있는지 보려면:

```sql
SELECT c.relname, i.indisvalid, i.indisready
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
 WHERE c.relnamespace = 'agent_memory'::regnamespace
   AND c.relname IN ('uq_frag_hash_per_key', 'uq_frag_hash_master',
                     'fragments_new_key_id_content_hash_idx', 'fragments_new_content_hash_idx',
                     'uq_frag_hash_ws_per_key', 'uq_frag_hash_ws_master');
```

행이 많은 운영 DB는 새 색인을 `npm run migrate`보다 먼저 만든다. 절차와 되돌리기는 [online-migration.md](online-migration.md#중복-판정-범위-전환)에 있다.

## 3. agent 범위 전환 (migration-047)

### 개념

- `agentId`가 `default`이거나 생략되면 같은 키와 workspace의 공유 기억이다.
- 다른 값이면 그 agent만 보는 기억이다.
- 일반 클라이언트는 `agentId`를 생략하거나 `default`로 쓰는 것을 권장한다.
- 다른 agent의 기억을 함께 보는 `includePeerAgents=true`는 마스터 키 전용이다.

### 기존 클라이언트는 당분간 그대로 동작한다

`MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE`의 기본값이 `true`라서 `default`가 아닌 `agentId`를 쓰던 클라이언트도 계속 동작한다. 대신 사용할 때마다 경고 로그가 남고 `mcp_legacy_unbound_agent_scope_total`이 늘어난다.

이 모드에서는 같은 API 키를 공유하는 agent끼리 서로를 구분해 인증할 수 없다. 클라이언트를 옮긴 뒤 이 수치가 더 이상 늘지 않으면 `.env`에 `false`를 적어 엄격 모드로 바꾼다.

### 올리는 순서

1. migration-047을 적용한다 (null을 허용하는 컬럼 추가).
2. 모든 인스턴스를 새 코드로 배포하고 옛 코드가 더는 쓰지 않는지 확인한다.
3. 처리할 양을 먼저 센다.
   ```bash
   memento-mcp anchor-scope --backfill-snapshots
   ```
4. 실제로 채운다.
   ```bash
   memento-mcp anchor-scope --backfill-snapshots --execute --approve-backfill
   ```

`fragment_versions`와 `case_events` 둘 다 이 작업이 필요하고, `migrate`는 남은 양을 경고한다.

이 작업을 하기 전에는 기존 변경 이력이 비어 보일 수 있다. 한 번에 최대 1,000배치까지 처리하며 `--batch-size`는 1~10,000(기본 500)이다. 한도에 닿으면 처리한 건수와 함께 종료하므로 같은 명령을 다시 실행하면 이어서 처리한다.

원본이 없거나 삭제된 행은 격리 상태로 남는다. 격리된 행이 있으면 `SNAPSHOT_BACKFILL_INCOMPLETE`로 실패하고 `sourceMissing`, `sourceDeleted` 건수를 알려 준다. 이 행은 다시 실행해도 복구되지 않으므로 관리자가 확인해야 한다.

### 기존 앵커를 공유 범위로 옮기려면

1. 미리보기: `memento-mcp anchor-scope --classifications <파일>`. 앵커가 아닌 파편도 옮기려면 `--include-non-anchors`를 더한다.
2. 실행: 승인 JSON의 `shared` 목록을 만든 뒤 `--execute --approve-shared`를 함께 준다. `private`와 `unconfirmed`로 분류한 항목은 바뀌지 않는다.

### 주의

- 옛 세션은 다시 연결해 `initialize`부터 해야 한다. 인증 헤더가 없던 옛 세션은 `-32001`로 실패할 수 있다.
- 정규화는 파편과 버전 기록의 agent 값을 같은 트랜잭션에서 옮긴다. 마이그레이션을 롤백해도 정규화는 되돌아가지 않는다. 되돌릴 가능성이 있으면 실행 전에 별도로 백업한다.

## 4. 임베딩 제공자, 모델, 차원을 바꿨을 때

`.env`에서 `EMBEDDING_PROVIDER`나 `EMBEDDING_DIMENSIONS`를 바꾸면 벡터 컬럼 차원을 새 설정에 맞춰야 한다. 기존 파편의 임베딩도 다시 만든다.

```bash
EMBEDDING_DIMENSIONS=<새 차원> node scripts/post-migrate-flexible-embedding-dims.js
node scripts/backfill-embeddings.js
```

재임베딩을 마쳤으면 현재 설정을 임베딩 프로파일로 기록한다. 차원이 같은 다른 모델로만 바꾼 경우에도 위 `backfill-embeddings.js`로 전체를 다시 만든 뒤 기록한다. 기록하지 않으면 기동할 때마다 재임베딩이 필요하다는 경고가 남는다.

```bash
node scripts/check-embedding-consistency.js --record
```

2000차원을 넘는 모델도 같은 스크립트로 맞출 수 있다. 예를 들어 Gemini `gemini-embedding-001`은 3072차원이다. 로컬 모델로 바꾸는 전체 절차는 [로컬 임베딩 가이드](../embedding-local.md)에 정리돼 있다.

임베딩 열을 halfvec으로 저장하려면 `.env`에 `EMBEDDING_STORAGE=halfvec`을 두고 같은 스크립트를 실행한다. 차원이 그대로이면 스크립트가 기존 값을 halfvec으로 옮기므로 다시 임베딩하지 않는다. 변환하는 동안 표에 잠금이 걸리므로 쓰기가 적은 시간에 실행한다.

## 5. 행이 매우 많은 운영 DB

migration-034 번들은 트랜잭션 안에서 `CREATE UNIQUE INDEX`를 실행한다. 표에 수백만 건 이상이 있고 잠금을 줄여야 한다면, `npm run migrate`를 실행하기 전에 아래 두 문을 직접 실행한다. 이미 색인이 있으면 마이그레이션은 해당 작업을 건너뛴다.

```sql
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_fragments_idempotency_tenant
  ON agent_memory.fragments (key_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND key_id IS NOT NULL;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_fragments_idempotency_master
  ON agent_memory.fragments (idempotency_key)
  WHERE idempotency_key IS NOT NULL AND key_id IS NULL;
```

적용됐는지는 psql에서 `\d agent_memory.fragments`를 실행해 두 색인이 보이는지 확인한다.

migration-072는 `fragments`의 fillfactor를 90으로 둔다. 이 값은 새로 쓰는 페이지부터 적용되므로, 기존 행이 많으면 recall 접근 기록 갱신의 HOT 비율이 천천히 오른다. 바로 적용하려면 점검 시간에 표를 다시 쓴다. `VACUUM FULL`은 작업 내내 표를 배타 잠금하므로 쓰기를 막을 수 없는 운영 DB에서는 [pg_repack](https://reorg.github.io/pg_repack/)처럼 잠금을 짧게 잡는 도구를 쓴다.

```bash
pg_repack --table=agent_memory.fragments --no-order <접속 옵션>
```

효과는 `pg_stat_user_tables`의 `n_tup_hot_upd / n_tup_upd`로 본다.

migration-085는 `fragment_links`에 부분 색인 `idx_fragment_links_part_of_from`, `idx_fragment_links_part_of_to`를 만든다. 링크가 수백만 건이면 `npm run migrate` 전에 `node scripts/ops/online-index.mjs --confirm --index idx_fragment_links_part_of_from --index idx_fragment_links_part_of_to`(접속 대상과 `--data-dir` 또는 `--free-bytes` 지정)로 먼저 만든다. 마이그레이션은 이미 있는 색인을 건너뛴다.

## 6. 관리자 workspace 바인딩 (migration-074)

migration-074부터 관리자 계정의 workspace 바인딩은 그룹 범위와 함께 적어야 한다. 그룹 범위 없이 workspace만 적은 기존 바인딩은 남아 있지만 권한을 주지 않으므로, 그런 계정은 업그레이드 뒤에 해당 workspace를 볼 수 없다. 아래 질의로 대상 계정을 찾는다.

```sql
SELECT u.username, b.role, b.workspace
  FROM agent_memory.admin_role_bindings b
  JOIN agent_memory.admin_users u ON u.id = b.user_id
 WHERE b.workspace IS NOT NULL AND b.group_id IS NULL;
```

찾은 계정은 관리 콘솔 관리자 계정 화면의 ROLES에서 `역할@g:<그룹 id>/<workspace>` 형식으로 바인딩을 다시 넣는다. 그룹이 없으면 먼저 그 workspace를 쓰는 키로 그룹을 만든다. 같은 일을 `PUT /v1/internal/model/nothing/admin-users/:id/roles`로도 할 수 있다.

## 마이그레이션 파일을 직접 다룰 때

- 파일 하나만 수동으로 적용: `psql $DATABASE_URL -f lib/memory/migrations/<파일>`. 가능하면 `npm run migrate`를 쓴다. 적용 이력과 opclass 치환을 자동으로 처리한다.
- migration-046은 결번이다.
- 새 마이그레이션 파일을 추가했다면 실행 전에 `npm run lint:migrations`로 규약을 검사한다. 규약은 [migration-conventions.md](../migration-conventions.md)에 있다.
- 롤백용 SQL은 `rollback-migration-NNN-*.sql` 형식으로 이름 짓는다. `migrate`는 `migration-*.sql`만 자동으로 집으므로, `rollback-` 접두어가 붙은 파일은 실행하지 않는다.
- 선택 정리: `node scripts/cleanup-noise.js --dry-run`으로 먼저 확인하고 `--execute`로 노이즈 파편을 지운다. 오래된 설치에서 임베딩 정규화가 한 번 필요하면 `node scripts/normalize-vectors.js`를 실행한다.

## 7. 기본값이 거부로 바뀐 스위치

두 스위치의 기본값이 바뀐다. `.env`에 값을 적어 둔 설치는 그 값이 그대로 적용된다.

| 스위치 | 이전 기본값 | 새 기본값 | 달라지는 동작 |
|-|-|-|-|
| `MEMENTO_OAUTH_REDIRECT_CHECK` | `warn` | `enforce` | `/authorize`의 오류 응답이 등록되지 않은 `redirect_uri`로 이동하지 않고 400 JSON을 돌려준다 |
| `MEMENTO_SSE_QUERY_KEY` | `allow` | `deny` | 옛 SSE의 `GET /sse?accessKey=`가 401을 받는다. 클라이언트는 `Authorization: Bearer` 헤더로 키를 보낸다 |

옛 동작이 필요하면 `.env`에 `MEMENTO_OAUTH_REDIRECT_CHECK=warn`, `MEMENTO_SSE_QUERY_KEY=allow`를 적고 재시작한다.

## 8. slot 목록과 모순 목록 색인 (migration-090 ~ 093)

migration-092는 `fragments`에, migration-093은 `fragment_links`에 부분 색인을 만든다. 행이 많은 설치에서는 `npm run migrate`가 이 색인을 만드는 동안 표에 쓰기가 막히므로, migrate 전에 `scripts/ops/online-index.mjs`로 먼저 만든다. migration-092의 색인 조건은 migration-091이 만드는 함수 `agent_memory.fragment_slots`를 쓰므로 091을 가장 먼저 실행한다.

1. 백업한다. `scripts/ops/backup.sh --label pre-migration`
2. 함수를 만든다.
   ```bash
   psql $DATABASE_URL -f lib/memory/migrations/migration-091-fragment-slots-function.sql
   ```
3. 색인 두 개를 만든다.
   ```bash
   node scripts/ops/online-index.mjs --dry-run --index idx_fragments_slot --index idx_fragment_links_contradicts
   PGHOST=<호스트> PGDATABASE=<DB> PGUSER=<사용자> PGPASSWORD=<비밀번호> \
     node scripts/ops/online-index.mjs --confirm --index idx_fragments_slot --index idx_fragment_links_contradicts --data-dir <데이터 디렉터리>
   ```
4. `npm run migrate`를 실행하고 서비스를 재시작한다. 091은 같은 정의로 함수를 다시 만들고, 092와 093의 `IF NOT EXISTS` 문은 이미 만든 색인을 건너뛴다.

행이 적은 설치는 공통 절차대로 `npm run migrate`만 실행하면 된다.

이 버전부터 피드백 도구 이름은 서버 접두어(`anchormind_mcp_`, `anchormind.` 등)를 떼고 저장한다. 이미 저장된 이름은 `node scripts/normalize-feedback-tool-names.js`로 바뀔 건수를 확인한 뒤 `--execute`로 고친다.

## 9. 세션 workspace와 관리 작업 (migration-094 ~ 098)

공통 절차대로 올린다. 올리기 전에 다음을 확인한다.

- `MEMENTO_API_KEY_DELETE_GUARD=false`로 파편이 남은 키를 지우던 설치는 먼저 `key transfer`나 `key purge`로 기억을 옮기거나 비워야 한다. 환경 파일에 남은 설정은 지운다.
- 런타임 역할을 나눠 쓰는 설치는 마이그레이션 뒤 `admin_jobs`, `admin_job_items`, `fragment_trash`의 SELECT, INSERT, UPDATE, DELETE 권한을 런타임 역할에 준다([row-level-security.md](row-level-security.md)).
- migration-094 ~ 098은 `fragments`와 `fragment_links`의 잠금을 3초까지만 기다린다. 잠금을 얻지 못해 실패하면 `npm run migrate`를 다시 실행한다.
- 이미 지운 키를 가리키는 파편이 있으면 외래 키를 `NOT VALID`로 둔다. 새 저장과 키 삭제는 이 상태에서도 검사한다.

## 10. 거부 응답과 검색 순위 (migration-099 ~ 101)

### 기본값이 바뀐 스위치

`.env`에 값을 적어 둔 설치는 그 값이 그대로 적용된다.

| 스위치 | 이전 동작 | 새 기본값 | 달라지는 동작 |
|-|-|-|-|
| `MEMENTO_TOOL_ARGS_VALIDATION` | `warn` | `enforce` | 도구의 입력 형식에 맞지 않는 호출을 실행하지 않고, 틀린 인자와 고치는 법을 돌려준다 |
| `MEMENTO_MISSING_WORKSPACE` | `warn` | `reject` | workspace를 알 수 없는 remember, batch_remember, reflect를 저장하지 않는다. 모든 프로젝트에서 쓸 기억은 `workspace: ""`로 저장한다 |
| `MEMENTO_CONTENT_OVERFLOW` | 잘라서 저장 | `reject` | 300자(episode 1,000자)를 넘는 본문을 저장하지 않는다. `truncate`로 두면 전처럼 잘라서 저장한다 |
| `MEMENTO_INPUT_ERROR_FORMAT` | JSON-RPC 오류 | `tool` | 거부를 `isError: true`인 도구 결과로 알린다. `-32602`, `-32003`을 직접 처리하는 클라이언트가 있으면 `protocol`로 둔다 |

workspace는 호출 인자, 세션, 키의 `default_workspace` 순으로 정한다. 키 하나를 프로젝트 하나에서만 쓴다면 키에 `default_workspace`를 두면 인자 없이도 저장된다.

### 응답 모양

- `context(structured=true)`의 파편은 `core`, `working`, `anchors`, `learning`에 한 번씩만 실린다. 최상위 `fragments` 목록은 없어지고, `rankedInjection.items`는 본문 없이 순위와 id만 싣는다. 이 두 목록에서 본문을 읽던 클라이언트는 네 절에서 읽는다. 값이 없거나 기본값인 필드와 내부 열(`keywords`, `ttl_tier`, `access_count` 등)도 싣지 않는다.
- remember 응답에 `importance_capped`가 있으면 유형이나 본문 길이에 따라 중요도를 낮춰 저장했다는 뜻이다.

### 마이그레이션

- migration-099는 학습된 유사도 하한을 임베딩 모델별로 나눈다. 전에 배운 값은 쓰지 않고, 검색 50번 뒤부터 새 값을 쓴다.
- migration-100은 본문 어휘 색인을 만든다. 행이 많은 설치는 `npm run migrate` 전에 [online-migration.md](online-migration.md#본문-어휘-채널)의 순서로 먼저 만든다. 이미 만든 색인은 건너뛴다.
- migration-101은 `tool_feedback`에 `insufficiency_reason` 열을 더한다.
- 세 마이그레이션은 잠금을 3초까지만 기다린다. 잠금을 얻지 못해 실패하면 `npm run migrate`를 다시 실행한다.

### 검색 순위

순위에서 유사도의 비중이 0.3에서 0.6으로 커지고 최근성은 0.3에서 0.1로 줄었다. 오래된 기억도 질문과 맞으면 앞에 나온다. `config/memory.js`의 `ranking`을 직접 고쳐 쓰던 설치는 [configuration.md](../configuration.md#임베딩-모델별-시맨틱-하한-semanticsearchmodelcalibration)를 보고 값을 다시 맞춘다.

## 11. 세션 요청 인증과 관리자 화면 설정 (migration-102, 103)

### 기본값이 거부로 바뀐 보안 설정

`.env`에 값을 적어 둔 설치는 그 값이 그대로 적용된다.

| 스위치 | 이전 기본값 | 새 기본값 | 달라지는 동작 |
|-|-|-|-|
| `MEMENTO_WORKSPACE_READ_AUTHZ` | `warn` | `enforce` | 키의 허용 workspace 밖을 읽는 요청을 거부하고 읽을 수 있는 workspace를 알려 준다 |
| `MEMENTO_RESERVED_AGENT_IDS` | `warn` | `enforce` | API 키 요청이 `agentId`로 `system`이나 `admin`을 쓰면 거부한다 |
| `MEMENTO_SESSION_ID_POLICY` | `warn` | `enforce` | 쿼리스트링으로 보낸 세션 ID는 400, UUID가 아닌 세션 ID의 복구는 404를 받는다 |

`MEMENTO_SESSION_CREDENTIAL_CHECK=enforce`(기본)는 이제 자격 증명을 보내지 않은 세션 요청도 401로 거부한다. 첫 `initialize`에만 키를 보내던 클라이언트는 모든 요청에 `Authorization: Bearer <키>`를 보내야 한다. 바로 고칠 수 없는 클라이언트가 있거나 `MEMENTO_SSE_QUERY_KEY=allow`로 옛 SSE를 쓰면 `MEMENTO_SESSION_CREDENTIAL_CHECK=warn`으로 둔다.

허용 workspace를 정해 둔 키는 아래 질의로 찾는다. 이 키를 쓰는 클라이언트가 목록 밖의 workspace를 읽고 있었다면 관리자 화면의 키 상세에서 목록에 더한다.

```sql
SELECT id, name, allowed_workspaces, default_workspace
  FROM agent_memory.api_keys
 WHERE status = 'active' AND allowed_workspaces IS NOT NULL;
```

### 관리 API의 세션 id

`GET /sessions`와 로그, 검색 기록 응답은 세션 id 대신 16자리 참조값을 돌려준다. 세션 상세, 요약, 종료 경로는 이 참조값을 받는다. 세션 id로 관리 API를 부르던 스크립트는 목록에서 받은 값을 쓰게 바꾼다.

### 설정

- migration-102가 관리자 화면에서 저장한 설정을 담는 표를 만든다. 화면에서 아무것도 저장하지 않으면 지금까지처럼 `.env`와 환경 변수를 쓴다.
- migration-103은 행 수준 보안 정책이 세션 변수를 질의마다 한 번만 읽게 바꾼다. 허용하는 행은 그대로고, 표 소유자가 아닌 계정으로 접속하는 서버의 검색이 빨라진다.
- 화면에서 저장한 값은 `.env`보다 먼저다. 순서와 되돌리는 방법은 [configuration.md](../configuration.md#관리자-화면에서-바꾸기)에 있다.
- 서버가 시작할 때 DB에 닿지 못하면 끝나지 않고 연결될 때까지 기다린다. 그동안 `/health/live`는 200, `/health/ready`는 503이다.
- LLM API 키 같은 비밀값을 화면에서 저장하려면 `anchormind settings seal-key --write`로 봉인 키를 만들고 서버를 다시 시작한다. `MEMENTO_ADMIN_SEAL_KEY`가 이미 있으면 그대로 쓴다.
- `CACHE_DB_TTL`, `FRAGMENT_DEFAULT_LIMIT`, `RATE_LIMIT_MAX_REQUESTS`, `SSE_RETRY_MS`는 더 이상 읽지 않는다. 남아 있으면 기동할 때 경고가 나온다. `MEMENTO_CONFIG_STRICT=true`인 설치는 `.env`에서 지워야 서버가 뜬다.
- `LLM_TOKEN_BUDGET_INPUT`이나 `LLM_TOKEN_BUDGET_OUTPUT`을 정해 둔 설치는 한도에 이르면 다음 기간까지 LLM을 부르지 않는다.
- 예시 환경 파일은 `.env.example` 하나다. `.env.example.minimal`을 복사하던 스크립트는 이름을 바꾼다.

### DB 계정 나누기

서버가 표 소유자 계정으로 접속하면 PostgreSQL의 행 수준 보안이 적용되지 않는다. `anchormind db separate-role --write`로 서버가 쓸 계정을 따로 만들 수 있다. 하지 않아도 서버는 전처럼 동작한다. 절차는 [row-level-security.md](row-level-security.md)에 있다.

## 12. 검색 응답에서 빠지거나 옮겨 간 필드 (v11.0.0)

DB 마이그레이션도, 새로 넣을 설정도 없다. 서버를 다시 시작하면 적용된다. Claude Code나 Cursor 같은 에이전트에 연결해서만 쓰면 아래 코드 수정은 필요 없다.

### 검색 결과에서 빠진 필드

recall 결과에 `age_days`, `access_count`, `confidence`가 더는 나오지 않는다. 값이 비어 있는 필드도 나오지 않는다.

이 값이 필요하면 `fields`에 이름을 적는다. `fields`를 쓰면 **적은 필드만** 오므로, 함께 쓰는 필드도 모두 적는다.

```json
{ "text": "배포 절차", "fields": ["id", "content", "created_at", "access_count"] }
```

### 짧아진 값

| 값 | 전 | 후 |
|-|-|-|
| 시각 | `2026-01-15T09:30:12.345Z` | `2026-01-15T09:30Z` |
| `importance`, `similarity` | `0.7312455` | `0.73` |

`fields`에 적은 필드는 줄이지 않은 값으로 온다. 응답 JSON에서 줄바꿈과 들여쓰기도 없앴다. 응답을 글자 위치로 잘라 쓰는 스크립트가 있으면 JSON으로 읽도록 바꾼다.

### 옮겨 간 안내

서버의 안내는 이제 모두 `_meta.hints`에 있다.

| 전에 읽던 곳 | 이제 읽을 곳 |
|-|-|
| `_meta.suggestion`, `_meta.fixes` | `_meta.hints[].suggestion`(설명), `_meta.hints[].example`(호출 예시) |
| `_meta.hints[].args`, `_meta.hints[].trigger` | `_meta.hints[].example` |

`example`에서 `<<…>>`로 표시된 부분은 알맞은 값으로 바꿔서 보낸다. 그대로 보내면 호출이 거부된다.

### 함께 나오는 연결된 기억

내용이 비슷해서 서버가 자동으로 연결한 기억은 검색 결과에 함께 나오지 않는다. 필요하면 recall에 `linkRelationType="related"`를 준다.

### 나누다가 내용이 빠진 기억 되돌리기

서버는 긴 기억을 여러 개로 나눠 보관한다. 이전 버전에서는 이때 파일명, 경로, 식별자가 빠지는 경우가 있었다.

```bash
anchormind cleanup --lossy-splits            # 내용이 빠진 기억 보기
anchormind cleanup --lossy-splits --execute  # 나누기 전 기억으로 되돌리기
```

v11.0.0부터는 빠지는 내용이 있으면 나누지 않는다.
