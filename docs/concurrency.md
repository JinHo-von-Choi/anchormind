# 동시성

파편을 쓰는 코드를 고치거나 새로 만들 때 잠금 순서와 재시도 방법을 찾아보는 문서다. 저장, 삭제, 정리 주기, 접근 기록이 같은 행을 동시에 건드리므로 순서가 하나라도 어긋나면 교착이 생긴다. 전체 구조는 [architecture.md](architecture.md)에 있다.

## 새 쓰기 경로를 만들 때

1. 파편을 여러 건 고치거나 지우면 [행 잠금 순서](#행-잠금-순서)를 따른다. `queryWithAgentVector`의 `lock` 옵션이 잠금과 재시도를 맡는다.
2. `operation` 이름을 `lib/tools/lock-retry.js`의 `LOCK_RETRY_OPERATIONS`에 넣는다. 목록에 없는 이름을 쓰면 `UnknownLockOperationError`가 난다. 지표 라벨이 끝없이 늘지 않게 하려는 것이다.
3. `api_keys` 행을 함께 잠그면 그 행을 먼저 잠그고 파편을 잠근다.
4. 에이전트 범위를 풀고(`system`) 실행하는 질의에는 키 조건을 직접 넣는다. 빠지면 다른 키의 파편을 고친다.
5. 잠금을 쥔 채 LLM, 임베딩, HTTP를 부르지 않는다.
6. 상한이나 중복처럼 "확인하고 쓰는" 판단은 쓰는 트랜잭션 안에서 다시 확인한다.
7. 아래 표에 행을 추가하고 `tests/db-concurrency/`에 시험을 넣는다. `npm run test:db`가 전용 데이터베이스를 만들어 실제 PostgreSQL에서 확인하고 끝나면 지운다. `npm test`에는 들어 있지 않다.

## 행 잠금 순서

여러 파편 행을 갱신하거나 지우는 경로는 모두 다음 순서를 지킨다.

1. 대상을 `SELECT id FROM fragments WHERE <조건> ORDER BY id FOR NO KEY UPDATE`로 id가 작은 것부터 잠근다. 지울 때는 `FOR UPDATE`를 쓴다.
2. 같은 트랜잭션의 다음 문장에서 잠근 id만 쓴다(`WHERE id = ANY($1)`).
3. 교착(40P01)이나 잠금 대기 초과(55P03)로 끝나면 트랜잭션 전체를 처음부터 다시 실행한다.

`queryWithAgentVector(agentId, sql, params, { lock })`(`lib/tools/db.js`)가 이 순서를 그대로 실행한다. 잠금 문장은 `fragmentRowLock`(`lib/memory/write/rowLock.js`)으로 만든다. 쓰기 문장에서 `$1`은 잠근 id 배열이고 넘긴 `params`는 `$2`부터다. 잠근 행이 없으면 쓰기 문장을 보내지 않는다.

모두 같은 순서로 잠그면 서로가 가진 잠금을 기다리는 일이 생기지 않는다. 행 하나만 다루는 문장은 다른 행을 쥔 채 기다리지 않으므로 이 순서를 따르지 않아도 된다.

### 잠금과 쓰기를 한 문장으로 합치지 않는다

`WITH locked AS (... FOR NO KEY UPDATE) UPDATE ... FROM locked`처럼 합치면 id 순으로 잠가도 교착이 난다. 갱신 단계는 문장이 시작할 때 보던 행 버전을 다시 찾는다. 그사이 다른 트랜잭션이 그 행을 갱신했으면 옛 버전의 튜플 잠금을 기다리게 되는데, 튜플 잠금은 행이 아니라 버전마다 따로 있어서 id 순서로는 막을 수 없다.

쓰기를 다음 문장으로 나누면 그 문장은 이미 잠근 최신 버전을 본다. 기다리는 일은 잠금 문장에서만 생기고 그 순서는 모두 같다. `tests/db-concurrency/tuple-lock-cycle.test.js`가 합쳤을 때의 교착을 재현한다.

### 경로

| `operation` | 언제 | 코드 | 쓰는 열 |
|-|-|-|-|
| `access` | 검색 결과의 접근 기록 | `FragmentWriter.incrementAccess` | `access_count`, `accessed_at`, `ema_activation` |
| `touch_linked` | 함께 나온 이웃의 접근 시각 | `FragmentWriter.touchLinked` | `accessed_at` |
| `embedding` | 임베딩 일괄 저장 | `EmbeddingWorker` | `embedding` |
| `activation` | 활성화 확산 | `SpreadingActivation` | `ema_activation`, `accessed_at`, `access_count` |
| `feedback` | `tool_feedback` | `MemoryRecaller.toolFeedback` | `ema_activation` |
| `case_reward` | 사례 검증 결과 반영 | `CaseRewardBackprop` | `importance`, `quality_verified` |
| `delete` | `forget`, 여러 건 삭제, 에이전트 단위 삭제 | `FragmentWriter`, `ForgetCascade.js` | 행 삭제 |
| `unlink` | 지운 파편을 가리키는 `linked_to` 정리. 100건씩 | `DeleteCleanup.js` | `linked_to` |
| `gc_delete` | 만료, 보존 정책, 오래된 회고 삭제 | `FragmentGC.js`, `RetentionGC.js`, `ConsolidatorGC.js` | 행 삭제 |
| `score_batch` | 중요도 감쇠, 유용성 점수 | `idOrderedUpdate.js` | `importance`, `utility_score` |
| `tier` | 등급 이동 | `FragmentGC.transitionTTL` | `ttl_tier` |
| `ema_decay` | 활성도 감쇠 | `FragmentGC.decayEmaActivation` | `ema_activation` |
| `merge_links` | 중복 병합 뒤 링크 바꾸기 | `MemoryConsolidator` | `linked_to` |
| `anchor_promotion` | 앵커 승격 | `MemoryConsolidator` | `is_anchor` |
| `stale_importance` | 피드백 없는 오래된 파편 | `ConsolidatorGC.calibrateByFeedback` | `importance` |

삭제 경로만 `FOR UPDATE`로 잠그고 나머지는 `FOR NO KEY UPDATE`로 잠근다. `FOR NO KEY UPDATE`는 외래 키 검사의 `FOR KEY SHARE`와 충돌하지 않아 링크를 만드는 다른 요청을 막지 않는다.

만료 삭제는 100건씩 별도 트랜잭션으로 나누고 잠금을 3초만 기다린다. 점수 갱신은 `MEMENTO_SCORE_UPDATE_BATCH`건마다 커밋한다. 한 트랜잭션으로 묶으면 그동안 들어온 저장과 검색이 모두 기다린다.

의미 중복 병합은 첫 문장에서 두 행을 id 순으로 잠그고 같은 두 행만 쓴다(`SemanticDedup.js`의 `mergeDedupPair`).

### 삭제와 링크 만들기가 겹칠 때

링크를 넣으면 외래 키 검사가 양 끝 파편에 `FOR KEY SHARE`를 건다. 이 잠금은 삭제의 `FOR UPDATE`와만 충돌한다. 그래서 같은 파편을 지우는 동시에 링크를 만들 때만 한쪽이 기다리거나 다시 시도한다.
`LinkStore.js`는 다음과 같이 넣는다.

- 쌍을 `(from_id, to_id)` 순으로 정렬해 한 문장으로 넣는다. 세션 링크끼리 서로 기다리지 않게 하려는 것이다.
- 같은 쌍에 이미 링크가 있으면 `(from_id, to_id)` 유일 제약으로 합친다. 더 강한 관계로만 바꾸고 약한 관계로 덮지 않는다.
- 묶음이 실패하면 한 쌍씩 다시 넣는다. 한 쌍이 잘못됐다고 나머지까지 버리지 않는다.
- 회고의 세션 링크는 잠금을 5초까지만 기다린다.
- 파편 행은 갱신하지 않는다. `linked_to`에는 저장할 때 `linkedTo`로 준 대상만 들어 있다.

## 키 행 잠금

키마다 정한 상한은 `api_keys` 행을 잠가 지킨다. 순서는 언제나 `api_keys` 행, 그룹 행, 파편 행이다.

| 상한 | 잠금 | 코드 |
|-|-|-|
| 파편 수(`fragment_limit`) | `FOR UPDATE`. INSERT와 같은 트랜잭션에서 다시 센다 | `read/quotaQueries.js`의 `lockQuota` |
| 그룹의 파편 수 | 키 행을 잠근 뒤 그룹 행을 id 순으로 `FOR UPDATE` | `read/quotaQueries.js` |
| 앵커 수(`MEMENTO_ANCHOR_LIMIT_PER_KEY`) | `FOR NO KEY UPDATE`. 앵커를 지정하는 쓰기만 잠근다 | `write/anchorQuota.js` |

저장하기 전에 `QuotaChecker.js`가 상한을 한 번 미리 볼 때도 있다. 남은 수가 `QUOTA_NEAR_LIMIT_MARGIN`보다 많으면 10초 동안 기억한 값으로 통과시키고 잠그지 않는다. 그룹 상한이 있는 키는 다른 멤버의 저장으로도 남은 수가 줄기 때문에 언제나 잠그고 센다.

관문은 트랜잭션 밖에서 앵커 수를 보므로 두 요청이 함께 통과할 수 있다. 쓰기 트랜잭션이 키 행을 잠근 뒤 다시 센 값으로 판정한다. 일괄 저장은 같은 묶음 안에서 지정한 앵커 수까지 더해 센다.

앵커 잠금을 `FOR UPDATE`로 바꾸면 안 된다. 파편을 넣으면 외래 키 검사가 `api_keys` 행에 `FOR KEY SHARE`를 건다. 앵커 저장이 `FOR UPDATE`를 쥔 채 같은 본문을 넣는 일반 저장의 유일 색인 확인을 기다리고, 그 일반 저장은 외래 키 검사에서 앵커 저장을 기다리면 교착이 된다. `FOR NO KEY UPDATE`는 `FOR KEY SHARE`와 충돌하지 않는다. `tests/db-concurrency/anchor-quota-mixed.test.js`가 이 조합을 확인한다.

## 저장 경로

| 경로 | 잠금과 트랜잭션 | 겹쳤을 때 |
|-|-|-|
| `remember` | `api_keys` 행을 잠그고 상한을 다시 센 뒤 INSERT한다. `MEMENTO_REMEMBER_ATOMIC=false`면 미리 센 값만 본다 | 같은 본문이면 기존 ID를 돌려준다. 상한을 넘으면 `fragment_limit_exceeded` |
| `batch_remember`, `reflect` | 256KB 또는 500행씩 나눠 한 문장으로 INSERT한다 | 중복은 `ON CONFLICT`로 합친다. 판정 색인이 바뀌거나 겹쳐 난 42P10과 23505는 트랜잭션을 처음부터 세 번까지 실행한다 |
| `amend` | 파편 행을 `FOR UPDATE`로 다시 읽고 `expectedRevision`을 확인한 뒤 옛 내용을 `fragment_versions`에 남기고 갱신한다 | 바꾼 본문이 다른 파편과 같으면 되돌리고 `duplicate`를 돌려준다 |
| `forget` | 삭제와 파생 파편의 근거 상태 변경을 한 트랜잭션에서 한다. 사본, 감사, 링크, 색인 정리는 커밋한 뒤 차례로 한다 | 정리 단계가 실패해도 삭제는 끝난다. 정리 주기의 `dead_reference_sweep`이 남은 참조를 지운다 |
| 슬롯 대체 | 저장을 커밋한 뒤 같은 슬롯의 열린 값 가운데 가장 늦은 하나만 남기고 닫는다 | 동시에 써도 나중에 돈 조회가 둘을 모두 보므로 하나만 남는다 |
| 작업 기억(Redis가 없을 때) | 만료 정리만 `FOR UPDATE SKIP LOCKED`를 쓴다 | 키별 상한을 잠시 몇 행 넘을 수 있다 |
| 구간 임베딩, 역질의 | 부모 파편을 `FOR KEY SHARE`로 잠그고 `content_hash`를 확인한 뒤 옛 행을 지우고 넣는다 | 본문이 바뀌었으면 저장하지 않는다 |

본문 임베딩은 `content_hash`가 큐에 넣을 때와 같고 `embedding IS NULL`인 행에만 쓴다. 임베딩하는 사이에 `amend`가 끝났으면 옛 벡터를 버린다.

## 정리 주기

| 경로 | 지키는 방법 |
|-|-|
| 파편 닫기 | `closeWithLogSql`이 닫기와 이력 기록을 한 문장으로 한다. `valid_to IS NULL`인 행에만 적용하므로 두 번 닫히지 않는다 |
| 중복 병합 | `(key_id, workspace, content_hash)`로 묶고 갱신에도 키 조건을 넣는다. 마스터 키 파편은 합치지 않는다 |
| 되돌리기 | 이력 행을 id 역순으로 `FOR UPDATE` 잠근다. 동시에 되돌리면 뒤 요청은 할 일이 없어 404를 받는다 |
| 교훈 제안 | 이력이나 계보를 쓰지 못하면 방금 만든 제안을 지운다 |
| 긴 파편 나누기 | 나눈 파편과 계보를 모두 저장한 뒤 원본을 닫는다. 계보를 쓰지 못하면 나눈 파편을 지우고 원본을 그대로 둔다 |
| 모순 해소 | 진 쪽을 먼저 닫고 `contradicts` 링크를 마지막에 만든다. 중간에 실패하면 다음 주기가 같은 쌍을 다시 찾는다 |
| 점수 갱신 | 모든 묶음이 첫 조회의 시각 하나를 기준으로 계산하고, 값이 바뀌는 행만 쓴다 |

정리 주기를 같은 프로세스에서 동시에 부르면 차례로 돈다. 여러 서버가 동시에 돌려도 행 잠금과 `valid_to IS NULL` 조건이 같은 파편을 두 번 처리하지 않게 한다.

## 운영 기능

| 경로 | 잠금 |
|-|-|
| outbox 점유 | `(available_at, id)` 순 `FOR UPDATE SKIP LOCKED`와 60초 임대. 처리하는 동안에는 잠금을 쥐지 않는다. 완료와 실패는 `claim_token`이 같을 때만 적는다 |
| 감사 기록 | 표를 `SHARE ROW EXCLUSIVE`로 잠그고 앞 행의 해시를 읽어 잇는다. 조회는 막지 않는다 |
| 키 회전, 폐기, 검토 서명 | 키 행 `FOR UPDATE` 뒤 상태를 다시 읽는다 |
| 관리자 계정 변경 | 계정 표 advisory 잠금 뒤 활성 owner 행을 잠근다. 마지막 owner를 지우는 요청 둘이 함께 통과하지 못한다 |
| 검토 결정 | 앵커 요청이면 키 행을 먼저, 그다음 파편 행을 `FOR UPDATE`로 잠근다. 겹친 결정은 409 |
| 검토 자동 거절 | id 순 `FOR UPDATE SKIP LOCKED`로 500행까지 |
| 여러 파편 작업, 가져오기, 임베딩 교체, 설정 저장 | 작업마다 advisory 잠금. 같은 작업을 두 서버가 함께 돌리지 않는다 |

## 재시도

| 상황 | 하는 일 |
|-|-|
| 교착(40P01), 잠금 대기 초과(55P03) | 트랜잭션을 `MEMENTO_DB_LOCK_RETRY_MAX`번까지 다시 실행한다. 대기는 25ms에서 두 배씩 늘어 400ms까지이고 실제로는 그 절반에서 상한 사이의 임의 값이다. 같은 간격으로 다시 부딪히지 않게 하려는 것이다 |
| `lock` 옵션을 쓰지 않은 저장 | 자동으로 다시 실행하지 않는다. 클라이언트가 `idempotencyKey`를 넣어 다시 부른다 |
| 백그라운드 작업의 연결 대기 | `DB_BACKGROUND_WAIT_MAX_MS`를 넘으면 `background_slot_timeout`으로 그 작업만 실패하고 다음 회차에 다시 한다 |
| LLM 429, 동시 실행 대기 초과 | 다음 제공자로 넘어간다 |

백그라운드 작업은 연결 풀의 40%(`DB_BACKGROUND_MAX_CONNECTIONS`)까지만 쓴다. 정리 주기나 임베딩이 연결을 모두 가져가면 사용자의 저장과 검색이 연결을 기다린다.

다시 실행한 횟수는 `memento_db_deadlock_retries_total{operation}`, 끝내 실패한 쓰기는 `memento_db_write_failures_total{operation}`, 삭제 뒤 정리 실패는 `memento_delete_cleanup_failures_total{step}`에 나온다.

| 변수 | 기본값 | 뜻 |
|-|-|-|
| `MEMENTO_REMEMBER_ATOMIC` | `true` | 상한 확인과 INSERT를 한 트랜잭션으로 묶는다 |
| `MEMENTO_DB_LOCK_RETRY_MAX` | `3` | 다시 실행하는 횟수. 0~10 |
| `MEMENTO_SCORE_UPDATE_BATCH` | `200` | 점수 갱신 묶음 크기. 0이면 한 문장으로 전부 갱신하고 id 순 잠금을 쓰지 않는다 |
| `MEMENTO_DECAY_MIN_DELTA` | `0.01` | 이보다 적게 줄어드는 중요도는 쓰지 않는다. 마지막 감쇠에서 24시간이 지난 행은 쓴다 |
| `MEMENTO_UTILITY_MIN_DELTA` | `0.01` | 이보다 적게 바뀌는 유용성 점수는 쓰지 않는다 |

## 읽기

읽기는 행을 잠그지 않는다. 대신 모든 검색 계층이 같은 범위 조건을 써야 한다. SQL로 찾는 계층은 `FragmentFieldFilter`, Redis 캐시와 그래프에서 온 파편은 `SearchScope.applyTo(fragment)`로 거른다. 새 계층을 더하면 결과를 합치기 전에 `applyTo`를 부른다.

여러 문장을 한 트랜잭션으로 묶을 때는 `withTransaction(pool, fn)`(`lib/tools/db.js`)을 쓴다. `fn`이 실패하면 되돌린다.

## 시험

모두 `tests/db-concurrency/`에 있다. 경로를 고치면 해당 시험을 먼저 돌려 본다.

| 확인하는 것 | 시험 |
|-|-|
| 쓰기 경로를 섞어 돌렸을 때 교착이 0건인지 | `lock-order.test.js`, `writer-mix.test.js` |
| 잠금과 쓰기를 합쳤을 때 생기는 교착 | `tuple-lock-cycle.test.js` |
| 점수 갱신의 순서와 최소 변화량 | `score-update-lock-order.test.js`, `score-update-noop.test.js`, `score-update-min-delta.test.js` |
| 앵커 상한과 외래 키 잠금 | `anchor-quota-concurrency.test.js`, `anchor-quota-mixed.test.js` |
| 그룹 파편 상한 | `group-quota.test.js` |
| 삭제 연쇄와 남은 참조 | `forget-cascade.test.js`, `delete-cleanup.test.js`, `linked-to-pairs.test.js` |
| 만료 삭제의 묶음과 시간 상한 | `gc-throughput.test.js` |
| 임베딩하는 사이의 `amend` | `embedding-amend-race.test.js`, `synthetic-query-amend-race.test.js` |
| 작업 기억 행 | `working-memory-rows.test.js`, `working-memory-exclusion.test.js` |
| outbox와 감사 체인 | `outbox-worker.test.js`, `audit-events.test.js`, `hook-reflect.test.js` |
| 검토, 키, 관리자, 여러 파편 작업 | `review-queue.test.js`, `key-lifecycle.test.js`, `admin-users.test.js`, `admin-jobs.test.js` |
