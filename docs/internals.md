# Internals

## MemoryManager (조율 계층)

MemoryManager는 thin facade다. 비즈니스 로직은 `lib/memory/processors/` 하위 4개 프로세서로 위임된다.

**프로세서 분해 구조:**

| 프로세서 | 위임 대상 | 위치 |
|----------|----------|------|
| `MemoryRememberer` | `remember()`, `batchRemember()` | `lib/memory/processors/MemoryRememberer.js` |
| `MemoryRecaller` | `recall()`, `context()` | `lib/memory/processors/MemoryRecaller.js` |
| `MemoryReflector` | `reflect()` | `lib/memory/processors/MemoryReflector.js` |
| `MemoryLinker` | `link()`, `forget()`, `amend()` | `lib/memory/processors/MemoryLinker.js` |

**기존 분해 모듈 (facade 외부 독립):**

| 모듈 | 위임 대상 | 역할 |
|------|----------|------|
| `ContextBuilder` | `context()` | Anchor/Core/Learning/Working 후보 ID dedup, 최소 슬롯 보장 토큰 선택, 공통 flat/structured/rankedInjection 조립, 컨텍스트 힌트 생성 |
| `ReflectProcessor` | `reflect()` | summary/decisions/errors_resolved/new_procedures/open_questions 파편 변환·저장, episode 생성, Working Memory 정리 |
| `BatchRememberProcessor` | `batchRemember()` | Phase A(유효성 검증) → Phase B(트랜잭션 INSERT) → Phase C(후처리) 3단계 일괄 저장. Redis 가용 시 Phase B를 `_enqueueAsync()`로 위임하여 비동기 큐(BatchRememberWorker)에서 처리. DB 풀은 `getBatchPool()`(배치 전용 풀) 사용 |
| `QuotaChecker` | `remember()` 진입 시 | API 키별 파편 할당량(fragment_limit) 검사 |
| `RememberPostProcessor` | `remember()` 완료 후 | 임베딩 생성, 형태소 인덱싱, 자동 링크, assertion 검사, 시간 링크, 평가 큐 투입, ProactiveRecall 파이프라인. ProactiveRecall 로직 포함 -- remember() 시 키워드 오버랩(>=50%) 기반 유사 파편 자동 `related_to` 링크 생성 |

검색 관련 모듈은 `lib/memory/read/` 하위로 분리되어 있다.

| 모듈 | 역할 |
|------|------|
| `FragmentSearch` (`lib/memory/read/FragmentSearch.js`) | L1~L4 검색 파이프라인 조율 |
| `SearchScope` (`lib/memory/read/SearchScope.js`) | workspace·caseId·resolutionStatus·phase·affect·type·topic·isAnchor 필드를 모든 검색 레이어에 일관 전달하는 정합 필터 계약 객체 |
| `SearchSideEffects` (`lib/memory/read/SearchSideEffects.js`) | 검색 결과 확정 후 부작용(검색 이벤트 영속화, SearchParamAdaptor 학습 신호)을 단일 모듈로 격리 |

검색 관련 모듈은 `lib/memory/read/`에 위치하며, 임포트 경로는 실제 파일 위치를 그대로 따른다.

**facade 생성자 흐름:** 17개 공유 객체 초기화 → 4 프로세서 DI 주입 → `_installSharedSync()` 호출. 공개 메서드는 processor 위임으로 구현된다.

**_installSharedSync:** facade의 각 공유 프로퍼티(store, index, factory 등) setter를 `Object.defineProperty`로 래핑한다. `mm.store = stub` 한 줄이 facade와 모든 프로세서에 자동 전파된다 (테스트 DI 호환).

**위임 패턴:** 각 모듈은 생성자에서 필요한 의존성(store, index, factory, 바인딩된 메서드 등)을 주입받는다. MemoryManager 생성자에서 `this.recall.bind(this)`, `this.remember.bind(this)` 형태로 자기 참조 메서드를 바인딩하여 전달하므로, 모듈이 MemoryManager를 역참조하지 않는다.

**reflect의 resolution_status 자동 세팅:** ReflectProcessor는 reflect 생성 파편에 resolution_status를 자동 부여한다. `errors_resolved` 항목은 `resolutionStatus: "resolved"`로, `open_questions` 항목은 `resolutionStatus: "open"`으로 설정된다. 세션 종합에서 `[해결됨]` 표기가 없는 Working Memory error는 내부 범주 `errors_open`으로 분류되어 `resolutionStatus: "open"`인 error 파편이 된다.

**작업 기억 저장소:** `FragmentIndex`의 작업 기억 메서드(`addToWorkingMemory`, `getWorkingMemory`, `evictWorkingMemoryItems`, `clearWorkingMemory`)는 Redis가 준비되어 있으면 Redis 리스트를 쓰고, `MEMENTO_WM_PG_FALLBACK=on`이면 `fragments`의 작업 기억 행(`lib/memory/WorkingMemoryRows.js`)도 함께 쓴다. `MemoryRememberer._handleSessionScope`는 의미 쓰기 관문을 거친 파편을 `addToWorkingMemory`에 넣고, `false`가 돌아오면(Redis 미준비 또는 쓰기 실패) 키별 상한(`MEMENTO_WM_FALLBACK_MAX_ROWS`)을 먼저 적용한 뒤 같은 객체를 작업 기억 행(`source=wm-fallback`, `ttl_tier=short`, `valid_to`=기록 시각, 세션과 에이전트 범위 `content_hash`)으로 `FragmentWriter.insert`에 넘긴다. 읽기는 Redis 항목과 같은 세션의 행을 합친다(id 또는 같은 에이전트, 키의 같은 본문은 한 번). 행이 없을 때의 추가 비용은 `idx_fragments_session_id`를 타는 조회 한 번이다. 행은 `valid_to`가 채워져 기본 조회에서 빠지고, 닫힌 파편을 포함하는 조회와 `valid_to`를 보지 않는 집계는 공용 조건(`lib/memory/WorkingMemorySql.js`의 `NOT_WM_ROW`, `liveOrClosedCondition`)으로 뺀다. 읽기는 생성 24시간 이내만 보고, `FragmentGC.deleteExpired`가 24시간이 지난 행을 100행씩 별도 트랜잭션(`SET LOCAL lock_timeout`)으로 최대 50묶음 지우며 실패해도 일반 정리를 막지 않는다. 세션 종료 때 지우는 호출자는 없다. 보관량은 세션당 토큰 500과 행 100개, 키당 행 2000개(기본)로 줄인다. 행 하나를 쓸 때마다 `fragments`의 색인 전부(본문 해시, 키, 키워드 GIN, 주제, 유형, 세션 등)가 갱신되어 쓰기 증폭이 생기며, 키별 상한이 그 총량을 묶는다. ContextBuilder, SessionLinker, ReflectProcessor는 `FragmentIndex`만 부르므로 저장소를 구분하지 않는다. 저장소가 바뀌면 `[WorkingMemory] backend=` 로그를 한 번 남긴다.

**reflect 세션 종합 입력:** `SessionLinker.consolidateSessionFragments`는 세션 집합의 DB 파편을 `sourceFragmentIds`로만 반환하고 내용을 다시 종합하지 않는다. 새로 저장할 내용은 대응 DB 파편이 없는 Working Memory 항목에서만 나온다. reflect가 만든 fact와 episode도 세션 집합에 들어가므로, 이 규칙이 없으면 반복 reflect가 이전 종합을 다시 종합한다. 세션 종합 그룹의 파편은 그룹의 workspace를 따르고, `params.workspace`는 그룹에 workspace가 없을 때만 적용된다. 종합에 쓴 Working Memory 항목은 저장이 끝난 뒤 걷어내되, 할당량 초과(`fragment_limit_exceeded`)나 개별 삽입 오류처럼 재시도하면 저장될 수 있는 실패가 난 그룹의 항목은 남겨 다음 reflect에서 다시 시도한다. 내용 검증 거부는 재시도해도 통과하지 않으므로 항목을 남기지 않는다. 또한 모든 reflect 생성 파편에 `sessionId`가 전파되어 세션 단위 추적이 가능하다.

**remember() 본문 구조 (MEMENTO_REMEMBER_ATOMIC=true 경로 포함):**

```
remember(params)
  ├── dryRun 분기: WriteGate.check({mode:"dryRun"}) 호출 후 early return
  │     params.dryRun === true → validationResult 계산 후 실제 저장 없이
  │     { dryRun: true, wouldStore: true/false, reason, params } 반환
  ├── WriteGate.check({mode:"production"}): 의미 쓰기 관문(정규화, 마스킹, 길이 상한, PolicyRules, workspace 허가, 앵커 권한)
  │     dryRun·atomic·non-atomic 세 경로 모두 같은 관문을 거친다
  │     SymbolicPolicyViolationError throw 시 트랜잭션 시작 이전에 즉시 중단
  ├── atomic 분기 — MEMENTO_REMEMBER_ATOMIC=true && keyId 조건
  │     _rememberAtomic() 위임
  │       BEGIN
  │       SELECT … FROM api_keys WHERE id=$keyId FOR UPDATE
  │       fragment_limit 카운트 재검증 (트랜잭션 안에서)
  │       INSERT INTO fragments …
  │       COMMIT
  │       quota 위반 시 ROLLBACK → fragment_limit_exceeded 에러
  ├── non-atomic 분기 — MEMENTO_REMEMBER_ATOMIC=false (기본)
  │     QuotaChecker.check() — 선제 검사 (트랜잭션 없음)
  │     idempotency 분기 — params.idempotencyKey 존재 시
  │       FragmentReader.findByIdempotencyKey(key, keyId) 조회
  │       기존 파편 발견 시 → { id, idempotent: true } 조기 반환
  │     FragmentWriter.insert() — 실제 파편 저장
  │       idempotency_key 컬럼에 params.idempotencyKey 저장 (NULL 가능)
  └── RememberPostProcessor.run() — 임베딩/형태소/링크/평가 후처리
```

`dryRun` 분기는 관문 호출을 포함하여 atomic 가드 선언 직전에 위치한다. `WriteGate.check`는 mode 파라미터(`"dryRun"` / `"production"`)를 받아 같은 단계를 적용하므로, dryRun 응답과 실제 저장 경로의 정책 적용이 항상 일치한다. amend, batch_remember(항목별), reflect 파생 쓰기, AutoReflect, admin 가져오기, CLI 가져오기, CLI remember 로컬 모드도 같은 관문을 거친다. 관문은 트랜잭션 밖에서 실행되고, 판정은 `memento_write_gate_total{entry,outcome}`(outcome: pass, warn, reject)으로 센다.

저장 결과 id가 새 파편 id와 달라 기존 파편에 적중한 호출은 `mcp_remember_duplicate_total{kind}` 카운터로 집계한다. `kind`는 `same_scope`, `other_workspace`, `closed`, `unknown` 네 값이며 `MEMENTO_REMEMBER_DUPLICATE_GUARD` 설정과 무관하게 기록한다. `same_scope`는 같은 workspace 또는 전역 파편이고, `other_workspace`는 키 단위 판정(`MEMENTO_DEDUP_SCOPE=key` 또는 키 범위 색인이 남은 상태)에서만 나온다. 판정 범위와 색인 상태별 동작은 `lib/memory/write/DedupScope.js`와 [operations/online-migration.md](operations/online-migration.md#중복-판정-범위-전환)에 있다. 라벨이 붙은 카운터라 첫 적중이 발생하기 전에는 값이 출력되지 않는다.

**recall() 파이프라인 단계별 fields pick 위치:**

```
recall(query)
  ├── L1 Redis 인메모리 캐시 (warm path)
  ├── L2 PostgreSQL 키워드·토픽 검색 (keywords GIN 교집합)
  ├── L2.5 그래프 이웃 (fragment_links 1-hop)
  ├── L3 pgvector 임베딩 유사도 (형태소 보조 경로: MorphemeTokenizer 로컬 CPU 분석기 → morpheme_dict 임베딩 평균 벡터)
  ├── RRF 병합 (k=60)
  ├── SearchScope.applyTo() 필터 — workspace·caseId·resolutionStatus·phase·affect·type·topic·isAnchor 정합
  │     각 레이어의 사전 필터 뒤 search()가 같은 SearchScope 계약으로 최종 검증
  ├── 토큰 예산 절단 (tokenBudget)
  ├── valid_to 필터
  ├── explanations (ExplanationBuilder.annotate)
  ├── CBR filter (cbrEligibility.filter, sq.caseId 있을 때)
  ├── trimmed.map(({ _rrfScore, ...rest }) => rest)  — 내부 점수 제거
  ├── pickFields(query.fields)  — sparse fieldset 적용
  │     query.fields 미지정 시 전체 반환 (하위 호환)
  │     L1/L2/RRF 캐시 단계는 전체 필드 유지, 최종 반환 직전에만 pick
  └── commitSearchSideEffects() → _meta.searchEventId 반환
        SearchSideEffects 모듈에 위임. 검색 이벤트 영속화 + SearchParamAdaptor 학습 신호.
        search()는 랭킹·토큰 절삭 전에 SearchScope 최종 공통 필터를 적용하며,
        이 단계에서는 검색 이벤트를 기록하고 searchEventId만 반환한다.
```

`pickFields`는 19개 화이트리스트(`id, content, type, importance, topic, ..., key_id, key_name`) 외 필드를 제거한다. 캐시 단계(L1 warm hit, RRF 병합 중간 객체)에는 적용하지 않아 캐시 효율을 보존한다.

**결정적 랭킹 계약:** 검색·RRF·reranker·graph·context 주입은 각 경로의 기존 primary score를 내림차순으로 유지하고, 점수가 같을 때만 `created_at DESC, id ASC`를 적용한다. `created_at`은 쓰기 경로의 기본값으로 채워지며, PostgreSQL의 기존 내림차순 인덱스와 일치하도록 명시적 `NULLS LAST`를 사용하지 않는다. 예외적인 NULL 값도 PostgreSQL 기본값과 같은 `NULLS FIRST`로 비교해 SQL과 JS 순서를 맞춘다. rank가 없는 Redis Set 후보는 RRF에 동일 점수로 기여하고, hydration 후보도 같은 comparator로 정규화하므로 cold DB와 warm cache의 ID 순서가 같다. Working Memory는 기존 저장 shape 계약에 따라 `added_at DESC NULLS LAST, id ASC`를 유지한다. `recall`은 롤링 배포와 동적 reranker 후보 집합의 기존 의미를 보존하기 위해 offset cursor를 유지하며, cursor의 고정 `anchorTime`을 reranker recency boost에도 재사용한다. ANN 벡터 검색은 인덱스 사용을 위해 SQL에서 거리 표현식 하나로 후보를 제한하고, 선택된 후보 집합 내부의 거리 동점만 JS에서 결정적으로 정렬한다.

**SearchScope 계약:** `SearchScope.fromQuery(sq)` 정적 팩토리가 `_buildSearchQuery()` 반환 sq에서 scope 인스턴스를 생성한다. `scope.applyTo(fragment)` 메서드는 workspace, caseId, resolutionStatus, phase, affect, type, topic, isAnchor를 동시 검사하여 false를 반환하는 경우 해당 파편을 결과에서 제외한다. HotCache·L3·Graph 호출 사이트의 사전 필터와 `search()`의 최종 공통 필터가 동일 인스턴스 계약을 사용하므로 hydration·보조 검색을 포함한 레이어별 결과의 정합성이 보장된다.

---

## MemoryEvaluator

서버가 시작되면 MemoryEvaluator 워커가 백그라운드에서 구동된다. `getMemoryEvaluator().start()`로 시작되는 싱글턴이다. SIGTERM/SIGINT 수신 시 graceful shutdown 흐름에서 중지된다.

워커는 5초 간격으로 Redis 큐 `memory_evaluation`을 폴링한다. 큐가 비어 있으면 대기한다. 큐에서 잡(job)을 꺼내면 Gemini CLI(`geminiCLIJson`)를 호출하여 파편 내용의 합리성을 평가한다. 평가 결과는 fragments 테이블의 utility_score와 verified_at을 갱신하는 데 사용된다.

새 파편이 remember로 저장될 때 평가 큐에 투입된다. 단, fact, procedure, error, episode 유형은 제외된다. 평가 대상은 decision, preference, relation 유형이다. 큐 길이가 `EVALUATOR_MAX_QUEUE`(기본 100)를 넘으면 오래된 초과분을 지연 목록(`memory_evaluation_deferred`, 상한 10000)으로 옮기고, 큐가 비면 지연 목록에서 꺼내 평가한다. 평가 결과(`quality_verified`)는 쓰지 않으므로 승격 판정에 영향을 주지 않는다. 지연 목록도 가득 차면 남는 작업은 평가 없이 둔다. 평가는 저장과 비동기로 분리되어 있으므로 remember 호출의 응답 시간에 영향을 주지 않는다.

Gemini CLI가 설치되지 않은 환경에서는 워커가 구동되지만 평가 작업을 건너뛴다.

---

## MemoryConsolidator

파편 저장 흐름: `remember()` 호출 시 ConflictResolver의 `autoLinkOnRemember`가 동일 topic 파편과 `related` 링크를 즉시 생성한다. 이후 `embedding_ready` 이벤트가 발행되면 GraphLinker가 semantic 유사도 기반 링크를 추가한다. MemoryConsolidator는 이 링크 망을 유지보수하는 별도의 주기적 파이프라인이다.

memory_consolidate 도구가 실행되거나 서버 내부 스케줄러(기본 8시간 간격, CONSOLIDATE_INTERVAL_MS로 조정)가 트리거할 때 동작하는 유지보수 파이프라인이다.

스테이지는 `stageDefs` 배열로 선언적으로 정의된다. 새 스테이지를 추가할 때 배열에 항목 하나만 push하면 `TOTAL_STAGES = stageDefs.length`로 자동 산출되고 progress 이벤트 카운트도 갱신된다. 현재 32개 스테이지가 아래 순서로 실행된다. 주기마다 `cycleId`(`cyc-` 접두어 UUID)가 정해지고, 파편을 닫거나(중복 병합, 의미 중복 정리, 압축, 모순 해소, 대체 탐지, 분할 원본) 만들거나(분할 자식) 앵커로 올리거나 EMA를 내리는 단계는 그 변경과 같은 SQL 문장에서 `consolidation_changes`(migration-082)에 기록을 남긴다. 관리 API `POST /consolidation/cycles/:id/rollback`이 이 기록으로 한 주기를 되돌린다(닫힌 파편을 다시 열고 그 주기의 대체 링크를 지우며, 만든 분할 자식을 지우고, 앵커 지정을 풀고, 내린 EMA를 되돌린다).

1. `ttl_transition`: 저장할 때의 계층은 `FragmentFactory`가 정한다. preference와 요청 importance 0.8 이상은 permanent다(유형별 importance 상한을 적용하기 전의 값). 이 스테이지는 preference 유형을 permanent로 고정하고 `linked_to`가 5개 이상인 허브 파편을 permanent로 승격한다. importance≥0.8 파편의 permanent 승격은 `quality_verified`가 TRUE이거나, NULL이면서 앵커 또는 importance≥0.9일 때만 하며 FALSE는 항상 차단한다(Circuit Breaker 패턴). warm 파편은 importance<0.3이거나 30일 이상 미접근이면 cold로 강등한다. permanent 파편도 is_anchor=false + importance<0.5 + 180일 미접근 조건 충족 시 cold로 강등(parole)
2. `ema_decay`: `MEMENTO_EMA_DECAY=on`(기본)일 때 60일 넘게 접근이 없는 비앵커 파편의 `ema_activation`을 0으로, 30~60일 구간은 미접근 구간마다 한 번 절반으로 내린다(`ema_last_updated`가 마지막 접근 + 30일보다 이르면). 바꾼 파편마다 이전 값을 `consolidation_changes`(action `ema_decayed`)에 남겨 주기 되돌리기가 복원한다. 되돌릴 때 그 뒤 접근으로 값이 더 커졌으면 큰 값을 둔다. 다음 단계의 반감기가 EMA를 읽으므로 그 앞에서 돈다
3. `importance_decay`: PostgreSQL `POWER()` SQL. 공식: `importance × 2^(−Δt / halfLife)`. Δt는 `COALESCE(last_decay_at, accessed_at, created_at)` 기준. 유형별 반감기: procedure:30일, fact:60일, decision:90일, error:45일, preference:120일, relation:90일, 나머지:60일. 반감기에는 `1 + ema_activation × 0.5`(1~2로 제한)를 곱한다. `is_anchor=true`와 permanent 계층은 제외, 최솟값 0.05 보장. 기본은 대상 행을 id 오름차순 묶음(`MEMENTO_SCORE_UPDATE_BATCH`, 기본 200)으로 `FOR NO KEY UPDATE` 잠금 후 갱신하며 모든 묶음이 첫 조회의 기준 시각 하나를 쓴다. 묶음 크기 0이면 단일 UPDATE 문장이다. `MEMENTO_DECAY_MIN_DELTA`가 0보다 크면 감쇠량이 그 값보다 작은 행은 건너뛰고 마지막 감쇠 후 24시간이 지난 행은 항상 갱신한다
4. `expired_delete`: 5가지 복합 GC 조건. (a) utility_score < 0.15 + 비활성 60일, (b) fact/decision 고립 파편, (c) 하위 호환 조건(importance < 0.1, 90일), (d) 해결된 error 파편, (e) NULL type 파편. gracePeriod 7일 이내 파편 보호. 분할 자식이 남은 원본은 보존. `is_anchor=true`·`permanent` 제외. 구현은 `FragmentGC.deleteExpired` 하나이며 보관 시간이 지난 작업 기억 행(`source=wm-fallback`, 생성 24시간 경과)을 먼저 지우고, 후보를 `utility_score` 오름차순 100건 청크로 반복해 지운다. 주기당 상한(`MEMENTO_GC_MAX_DELETE_PER_CYCLE`, 기본 4000), 시간 예산(`MEMENTO_GC_TIME_BUDGET_MS`, 기본 60000), 후보 소진 중 먼저 닿는 곳에서 멈춘다. 청크는 id 오름차순 잠금 문장과 잠근 행 삭제 문장을 한 트랜잭션(잠금 대기 3초)으로 실행한다. 정리 직후 남은 후보 수를 `memento_gc_backlog` 게이지에 기록한다. `MEMENTO_GC_THROUGHPUT=off`이면 주기당 50건을 한 문장으로 지운다 지운 행은 forget과 같은 정리(`cleanupDeletedRows`)를 거친다. 다른 파편 `linked_to`의 참조, 사례 요약 사본(`[삭제됨]`으로 치환), 출처로 가진 묶음 요약, 서버 기록 모순 해소 파편, Redis 색인을 지우고, 단계가 실패하면 `memento_delete_cleanup_failures_total{step}`을 올린다
5. `retention_expire`: 키·workspace별 보존 정책(`key_retention_policies`, migration-078)의 `max_age_days`보다 오래된 파편을 지운다. workspace 행이 기간을 정하지 않았으면 키 전체 행을 따르고, `no_expiry`(migration-084) 범위는 지우지 않는다. 앵커는 지우지 않고, 만료 삭제와 같은 주기 상한, 시간 예산, 청크 잠금, 삭제 뒤 정리를 쓴다
6. `dead_reference_sweep`: `linked_to`에 남은 없는 파편 id를 지운다. id 순으로 500건씩 최대 40묶음을 훑고 묶음마다 대상 행을 id 순으로 잠그며 남은 참조의 순서는 유지한다. 지운 참조 수를 `memento_dead_references_swept_total`에 더한다
7. `orphan_copy_sweep`: 원본 파편이 없는데 남은 case_events 요약을 `[삭제됨]`으로 바꾼다(`purgeOrphanCaseSummaries`). 삭제 뒤 정리가 실패한 경우를 메운다
8. `gc_preview` — type별 GC 후보 카운트 조회. results.gcCandidatesByType에 Map으로 기록
9. `split_long_fragments` — 길이 초과 파편 분할. 자식마다 `fragment_lineage`(relation=split) 행과 변경 기록을 남기고, 둘 중 하나라도 기록하지 못하면 분할을 되돌린다. 분할로 원본이 닫히는 것은 구조 변경이라 자식의 근거 상태를 바꾸지 않는다. slot 키워드(`slot:<이름>`)가 있는 파편은 나누지 않는다. 후보를 고른 뒤 원본이 닫혔거나 slot을 얻었으면 만든 자식을 지우고 원본을 그대로 둔다(결과 `source_changed`)
10. `merge_duplicates` — content_hash 기준 중복 병합. 그룹 키는 `(key_id, workspace, content_hash)`이고 열린 파편끼리만 묶는다. master 키(key_id IS NULL) 파편은 자동 병합 대상에서 제외. SQL GROUP BY 이후 scope mismatch 어설션 재검증으로 cross-tenant 병합 차단. 중복은 지우지 않고 닫으며(`valid_to`) 승계자로 `superseded_by` 링크를 남긴다
11. `semantic_dedup` — topic·workspace·key_id 묶음 벡터를 한 번 읽어 모든 쌍의 코사인을 메모리에서 계산하고, 파편마다 정확 top-3 중 cosine >= 0.92 쌍을 게이트를 거쳐 병합한다. 생존자는 (created_at, id)가 큰 쪽이다. 지난 주기에 병합할 것이 없었고 내용이 그대로인 묶음은 건너뛴다(`MEMENTO_DEDUP_SKIP_UNCHANGED`, 셋째와 넷째 이웃의 유사도가 같은 묶음은 매번 검사). 단계 시간이 `DEDUP_TIME_BUDGET_MS`를 넘으면 남은 topic은 다음 주기로 넘긴다
12. `compress_old_fragments` — 장기 미접근·저중요도 파편 topic별 그룹핑 후 KNN 압축
13. `embeddings_backfill` — embedding이 NULL인 파편 비동기 임베딩 생성
14. `retro_link` — GraphLinker.retroLink()로 고립 파편(임베딩 있음, 링크 없음) 최대 20건 소급 자동 링크
15. `utility_score_update`: `importance * (1 + ln(max(access_count,1))) / age_months^0.3` 공식 갱신. 저장값이 실제로 바뀌는 행만 id 오름차순 묶음으로 기록하며 `MEMENTO_UTILITY_MIN_DELTA`가 0보다 크면 저장값과의 차이가 그 값 이하인 행도 다시 쓰지 않는다
16. `requeue_high_ema` — ema_activation>0.3 AND importance<0.4 파편을 MemoryEvaluator 재평가 큐에 등록
17. `promote_anchors` — access_count >= 10 + importance >= 0.8 파편을 `is_anchor=true`로 승격. `MEMENTO_AUTO_PROMOTE_ANCHORS=false`이면 이 stage만 `disabled_by_config` 사유로 건너뛴다(기본 true).
18. `detect_contradictions`: 3단계 하이브리드 모순 탐지. pgvector cosine > 0.85 후보 추출 → mDeBERTa NLI → Gemini CLI 에스컬레이션. 모순이면 `contradicts` 링크를 걸고 오래된 쪽의 importance를 절반으로 낮춘 뒤 `superseded_by`로 닫는다. 오래된 쪽이 앵커면 닫지 않는다. 해소 기록은 `contradiction_audit` topic에 남기며 이 topic은 모순·대체 탐지 대상에서 빠진다. 기록 함수는 `MemoryManager`가 `MemoryConsolidator`에 주입한 `rememberAudit` 콜백이며 `ContradictionDetector`는 facade를 import하지 않는다. 콜백이 없거나 기록에 실패해도 해소 결과는 유지된다. 결과는 `nliResolvedDirectly`, `nliSkippedAsNonContra`로 분리 반환
19. `detect_supersessions`: 임베딩 유사도 0.7~0.85 구간 파편 쌍에 대해 Gemini CLI로 대체 관계 판단. GraphLinker는 유사도만으로 대체 관계를 만들지 않고 0.7 초과 후보를 `related`로만 잇는다. 파편 대체는 이 판정과 remember의 명시 `supersedes` 인자로만 일어난다
20. `build_digests`: topic별 유효 파편이 5개 이상인 묶음의 시간선과 preference 파편 2개 이상인 묶음의 선호 목록을 규칙으로 만들어 `fragment_digest`(migration-066)에 둔다. LLM을 부르지 않는다. 출처 id와 content_hash로 만든 해시가 같으면 다시 쓰지 않고, 이번 주기에 다시 쓰지 않았으며 출처가 하나라도 유효하지 않은 요약은 지운다. 한 주기에 최근 활동 순 200개 묶음까지 다룬다. `MEMENTO_DIGEST=off`이면 건너뛴다
21. `session_lessons`: 세션 사이 정리. `MEMENTO_SESSION_LESSONS=on`일 때만 동작한다(기본 off). 최근 24시간 안에 검증 결과, 마일스톤, 종결까지 간 사례를 주기당 최대 5개 골라 사건 기록을 LLM 체인에 보내 교훈을 제안받고, origin `consolidation`, 검토 대기(`consolidation_proposal`)로만 저장한다. 근거 사건의 파편을 계보로, 생성을 주기 변경 기록으로 남긴다. 같은 본문의 파편이 이미 있으면 새로 만든 것으로 세지 않는다. 스위치가 꺼져 있으면 LLM 모듈을 불러오지 않는다
22. `process_pending_contradictions` — Gemini CLI 가용 시 Redis pending 큐에서 최대 10건 꺼내 재판정
23. `feedback_report` — tool_feedback/task_feedback 집계 리포트 생성. 무관 판정이 1건 이상이면 원인(not_stored/search_miss/scope_leak/topic_mismatch/not_needed/other/미보고) 분포 표를 덧붙이고, not_needed 판정은 관련도와 충분성 비율의 분모에서 뺀다. 작업 레벨 통계에는 outcome 분포·outcome 보고 세션 수·human 판정 세션 수·미충족 요구사항 보유 세션 수를 포함한다. outcome 미보고가 있으면 과대 해석 경고를, 성공 비율 100%인데 미보고가 보고보다 많으면 자기보고 편향 주의 문구를 남긴다
24. `feedback_calibration` — 접근 0건 + 90일 경과 비앵커 파편의 importance를 0.5배로 내린다(하한 0.05). Redis가 준비되지 않으면 건너뛴다. 피드백은 importance를 바꾸지 않는다. tool_feedback은 지목한 파편의 EMA를 즉시 바꾸고 판정을 `tool_feedback_fragments`에 남긴다
25. `prune_keyword_indexes` — Redis 고아 키워드 인덱스 제거
26. `collect_stale_fragments` — 검증 주기 초과 파편 목록 수집, results.stale_fragments에 기록
27. `purge_stale_reflections`: topic='session_reflect' 파편 중 type별 최신 5개만 보존, 30일 경과 + importance < 0.55인 나머지 삭제(1회 최대 30건). 지운 행은 `expired_delete`와 같은 정리를 거친다
28. `gc_search_events` — 오래된 검색 이벤트 GC
29. `gc_consolidation_changes` — 30일이 지난 정리 변경 기록을 지운다. 이 기간이 지난 주기는 되돌릴 수 없다
30. `gc_use_events` — 180일이 지난 사용 사건(`fragment_use_events`)을 지운다
31. `daily_metrics` — 끝난 날(UTC 어제)의 경험 신호 지표를 `memory_daily_metrics`에 키별로 쓴다. 관측 사용률(그날 recall이 돌려준 파편 가운데 사용 사건이 생긴 비율), 피드백 보고율, 교훈 반환율, 교훈 helped 비율, 30일 미사용률이고 분자와 분모를 함께 남긴다. 이미 계산한 날은 건너뛴다. 기록이 없는 구간이 창에 들어가면 미사용률이 실제보다 높게 나오므로, 30일 미사용률의 창(그날로부터 30일 전)이 사용 사건 기록을 시작한 시각(migration-083 적용 시각)보다 앞서면 값을 NULL로 두고 `detail`에 `insufficient_window`와 `observed_from`을 남긴다
32. `lesson_probe` — 하루 한 번 교훈을 점검해 `memory_daily_metrics`(metric `lesson_probe`)의 `detail`에 남긴다. 저장된 cue 벡터로 찾았을 때 교훈이 같은 키 상위 5건에 없는 것(`cue_missed`), 교훈 본문과 코사인 0.9 이상인 다른 procedure(`interference`), `not_applicable`이 2건 이상인 교훈(`not_applicable`)이다. 새 임베딩을 만들지 않고 파편, 접근 기록, EMA를 바꾸지 않는다

**보존 모드**: 자동 정리는 범위마다 끌 수 있다(`lib/memory/consolidate/RetentionGuard.js`). 전역 `MEMENTO_RETENTION_MODE=manual`, 키 전체나 workspace 하나의 `key_retention_policies.auto_lifecycle=FALSE`(migration-084), 재개 대기(`auto_resume_at`, `MEMENTO_RETENTION_AUTO_AFTER`가 미래) 가운데 하나라도 걸리면 그 범위는 manual이다. manual 범위에서는 `expired_delete`, `purge_stale_reflections`, `permanent_cold` 강등, `merge_duplicates`, `semantic_dedup`, `detect_supersessions`, 모순 해소(대기 모순 재처리 포함), `split_long_fragments`, `compress_old_fragments`, 저장 직후 완전 중복 닫기(GraphLinker), 검토 자동 거절이 대상을 고르지 않는다. 모순은 패자를 닫지 않고 `contradicts` 링크만 남겨, 모순 처리 화면에 미해결로 남는다. 전역 manual이면 지우거나 닫는 일만 하는 단계는 `skipped`(사유 `retention_manual` 또는 `retention_resume_pending`)로 끝나고 `memento_lifecycle_skipped_total{stage,reason}`이 오른다. 같은 단계 안의 다른 일(작업 기억 정리, permanent 승격, warm→cold)과 순위 신호(importance 감쇠, EMA)는 그대로 돈다. `retention_expire`는 관리자가 정한 기간이라 manual에서도 돈다. 기간은 workspace 행이 정했으면(일수나 `no_expiry`) 그것을, 아니면 키 전체 행을 따른다. manual 범위 행이 하나도 없으면 대상 질의에 조건을 붙이지 않는다. 그 유무는 60초 동안 담아 두고 키 캐시 무효화가 비운다. 보존 모드와 따로, `MEMENTO_RETENTION_PROTECT_PART_OF`(기본 true)가 켜져 있으면 `expired_delete`, `permanent_cold` 강등, `compress_old_fragments`가 아직 살아 있는 part_of 묶음(상위 파편이 열려 있거나, 열린 하위 파편이 있거나, 같은 상위 파편을 가리키는 열린 형제가 있는 파편)을 대상에서 뺀다. 의미 중복 병합은 링크를 살아남는 파편으로 옮기고 대체는 새 사실이 옛 사실을 닫는 동작이라 이 조건을 붙이지 않는다.

manual이어도 지워지거나 닫히는 경우: forget, 보존 기간 만료, 작업 기억 행, remember의 `supersedes`와 `slot` 대체, 정리 되돌리기, 관리 콘솔의 직접 삭제·병합·모순 해소, CLI `cleanup --include-manual`. manual에서 생긴 `contradicts` 쌍은 auto로 되돌려도 자동 재탐지에서 빠지므로 모순 처리 화면에서 해소한다.

### compressOldFragments (KNN 배치 병렬화)

`ConsolidatorGC.compressOldFragments()`는 장기 미접근·저중요도 파편을 topic별로 그룹핑한 뒤 KNN(cosine >= 0.80)으로 유사 그룹을 형성하여 대표 파편으로 압축한다. KNN 이웃 조회는 `BATCH_SIZE=20` 단위 `Promise.all` 병렬로 실행된다. 배치 내 각 파편의 pgvector KNN 쿼리가 동시에 실행되므로, 대상 파편이 많을수록 처리 시간이 선형 대비 크게 단축된다. 개별 쿼리 실패는 `.catch(() => ({ rows: [] }))`로 격리되어 배치 전체를 차단하지 않는다.

---

## 세션 및 인증 내부 동작

### forget/amend/link 에러 통합 패턴

forget, amend, link, fragment_history 연산은 파편을 먼저 `store.getById(id, agentId, keyId, groupKeyIds)`로 조회한다. SQL 쿼리에 `key_id` 조건이 포함되므로 타 테넌트 파편은 SELECT 단계에서 이미 필터된다. 조회 결과가 null이면 파편의 실제 존재 여부와 무관하게 동일한 에러 메시지를 반환한다.

| 연산 | 에러 메시지 |
|------|------------|
| `forget(id=...)` | `"Fragment not found or no permission"` |
| `amend(id=...)` | `"Fragment not found or no permission"` |
| `link(fromId=..., toId=...)` | `"One or both fragments not found or no permission"` |
| `fragment_history(id=...)` | `"Fragment not found or no permission"` |

이 패턴은 존재 여부 노출(existence oracle) 취약점을 방지한다. 공격자가 타 테넌트 파편 ID를 추측하더라도 "없음"과 "권한 없음"을 구분할 수 없다.

### injectSessionContext 헬퍼

`lib/handlers/mcp-handler.js`에서 export되며, SSE 핸들러(`sse-handler.js`)에서도 import하여 재사용된다.

```js
injectSessionContext(msg, { sessionId, sessionKeyId, sessionGroupKeyIds,
                             sessionPermissions, sessionDefaultWorkspace });
```

`tools/call` 메서드에만 동작한다. 클라이언트가 직접 전송한 `_keyId`, `_groupKeyIds`, `_sessionId`, `_permissions`, `_defaultWorkspace` 필드를 먼저 삭제한 뒤, 서버 인증 결과로 재주입한다. 클라이언트가 세션 컨텍스트를 위조하는 경로를 완전히 차단한다.

### AdminEsmLoadError sentinel 패턴

`tests/unit/admin-test-helper.js`의 `loadAdmin()`은 `assets/admin/admin.js`를 Node.js `vm.runInContext`로 로드한다. admin.js가 ESM 진입점(import/export 문 포함)이므로 vm sandbox는 ESM 문법을 지원하지 않아 SyntaxError가 발생한다.

이를 명시적으로 처리하기 위해 ESM 파일 감지 시 `AdminEsmLoadError`를 throw한다. 테스트 파일은 이 에러를 catch하여 `describe.skip`으로 전환한다. 실제 에러와 sentinel을 구분하는 가드:

```js
} catch (e) {
  if (!(e instanceof AdminEsmLoadError)) throw e;
}
const _describe = _adminLoaded ? describe : describe.skip;
```

admin 모듈 테스트는 향후 `assets/admin/modules/*`를 직접 import하는 방식으로 마이그레이션 예정이다.

---

## 세션 및 인증 내부 동작

### updateTtlTier key_id 격리

`FragmentWriter.updateTtlTier`는 `keyId` 파라미터를 받아 UPDATE 쿼리에 `key_id` 조건을 추가한다. 다른 API 키가 소유한 파편의 TTL 계층을 변경하는 크로스 키 접근을 차단한다. keyId가 null이면 마스터 키 소유 파편(`key_id IS NULL`)만 대상으로 한다.

### workspace 필터 전파

`FragmentSearch._buildSearchQuery()`는 쿼리에서 `workspace` 값을 정규화하여 `sq.workspace`로 보관한다. `_executeSearch()`는 이를 L2(keyword/topic) 검색 options와 L3(semantic) searchBySemantic 8번째 인자로 전달한다.

`FragmentReader`의 `searchByKeywords`, `searchByTopic`, `searchBySemantic`, `searchByTimeRange`, `searchAsOf`, `searchBySource` 6개 메서드 모두 `(workspace = $N OR workspace IS NULL)` 조건을 지원한다. `_searchTemporal`도 `searchByTimeRange` 호출 시 `workspace: sq.workspace`를 전달한다.

`MemoryManager`의 workspace 해석 우선순위: `params.workspace ?? params._defaultWorkspace ?? null`. `_defaultWorkspace`는 인증 시 키의 `api_keys.default_workspace`에서 읽혀 세션에 저장되며, 도구 호출 시 `args._defaultWorkspace`로 주입된다.

### 세션 자동 복구

세션 스토어에서 "Session not found" 또는 "Session expired" 오류가 발생하면 서버가 재인증 흐름을 즉시 실행한다.

재인증 성공 시 `crypto.randomUUID()`로 새 ID를 발급하지 않고, 클라이언트가 보낸 원본 `sessionId`를 `createStreamableSessionWithId`에 그대로 전달하여 동일 ID로 세션을 재생성한다. 클라이언트 입장에서 세션이 끊기지 않고 연속 사용 가능하다. 로그 형식: `[Streamable] Session recovered with same-id: <sessionId> (keyId: ...)`.

**keyId 교차 검증**: 복구 수행 전 Redis에서 기존 세션 데이터를 조회한다. 기존 세션이 존재하고 `session.keyId !== authResult.keyId`이면 403 Forbidden을 반환하고 복구를 거부한다. `recordTenantIsolationBlocked("session_recover_keyid_mismatch")`와 `recordSessionRecovery("keyid_mismatch")`가 호출된다. Redis가 비활성화되어 있거나 기존 세션이 없으면 검증을 건너뛰고 동일 ID 복구를 진행한다.

Legacy SSE 세션도 요청마다 `expiresAt`을 `now + SESSION_TTL_MS`로 갱신하는 슬라이딩 윈도우 방식을 적용한다.

### 세션 idle reflect

`cleanupExpiredSessions`는 만료 체크 전에 `MCP_IDLE_REFLECT_HOURS`(기본 24시간) 이상 비활성 상태인 세션에 대해 `autoReflect(sessionId)`를 실행한다. 이 기능은 장기 세션(30일 TTL)에서 중간 기억 요약이 없어 기억이 손실되는 문제를 방지한다.

동작 조건: `(now - session.lastAccessedAt) > idleThresholdMs` AND (`session.lastReflectedAt`이 없거나 `(now - session.lastReflectedAt) > idleThresholdMs`). 성공 후 `session.lastReflectedAt = now`로 갱신하여 중복 실행을 방지한다. 실패해도 루프 계속. 메트릭: `mcp_session_idle_reflect_total`.

### SessionActivityTracker.getUnreflectedSessions 상한

`lib/memory/processors/SessionActivityTracker.js`의 `getUnreflectedSessions(limit)` 메서드는 Redis SCAN으로 `frag:activity:*` 키를 순회한다. 대용량 keyspace에서 무한 순회를 방지하기 위해 `MAX_SCANS=20` 상한이 설정되어 있다. 한 번 SCAN 호출 시 `COUNT 50`을 전달하므로 최대 20 × 50 = 1,000개 키를 처리한 뒤 중단된다. 결과가 `limit`에 먼저 도달해도 조기 종료한다.

### Redis TTL 동기화

`validateStreamableSession`은 세션 갱신 시 고정된 `CACHE_SESSION_TTL` 대신 Redis에서 읽은 실제 잔여 TTL을 사용한다. 세션이 만료에 가까워질수록 갱신 후에도 남은 시간이 정확히 보존된다.

### API 키 상태 재확인

API 키로 연 MCP 세션은 사용할 때 `getCachedKeyState`로 키의 존재, `status`, `permissions`를 `MEMENTO_SESSION_KEY_RECHECK_MS`(기본 30000, 0이면 재확인 안 함) 주기로 다시 읽는다(`lib/admin/key-state-cache.js`). 비활성이거나 삭제된 키의 세션은 닫히고 404 `Session not found`를 받으며, 권한 변경은 열린 세션에 반영된다. 관리 API로 키 상태나 권한을 바꾸거나 키를 삭제하면 `invalidateKeyState`가 캐시를 지우고, 비활성화와 삭제는 이 프로세스의 해당 키 세션을 즉시 닫는다. 조회가 실패하면 세션은 저장된 identity를 유지한다.

### 세션 ID 수신 정책

`MEMENTO_SESSION_ID_POLICY`(`warn` 기본, `enforce`)가 세션 ID 수신을 정한다(`lib/session-id.js`). 쿼리스트링(`?sessionId=`, `?mcp-session-id=`)으로 받은 ID와 서버 발급 형식(UUID)이 아닌 ID의 자동 복구는 `warn`에서 경고 로그만 남기고 정상 처리한다. `enforce`에서는 쿼리 ID에 400, UUID가 아닌 ID의 복구에 404를 돌려준다. `MCP-Session-Id` 헤더로 보낸 UUID 세션과 Legacy `/message?sessionId=`는 영향이 없다. 로그와 reflect 프롬프트에는 세션 ID의 앞 8자만 표기한다(`lib/logging/session-ref.js`).

### SSE 연결 해제

SSE 스트림이 닫히면(`res.on('close')`) 서버는 SSE 응답 객체만 제거하고 세션 자체는 유지한다. 세션은 Redis TTL이 소진될 때까지 살아있으며, 클라이언트가 재연결하면 동일 세션을 이어서 사용할 수 있다.

### OAuth 보안 모델 — keyId가 없는 OAuth는 master 권한이 아님

인증은 `keyId=null`에서 권한을 추론하지 않고 명시적 `isMaster`를 보존한다. 직접 access-key와 명시적 auth-disabled 세션은 master이고, API-key-bound OAuth는 해당 key/group/workspace/permissions를 유지한다. generic non-API-key OAuth는 `isMaster=false`로 남는다.

`validateAuthentication`의 OAuth 분기는 두 가지 우선순위 경로로 처리된다.

1. **bound_key_id 경로 (1순위)**: 토큰의 `bound_key_id` 필드가 있으면 `validateApiKeyById(bound_key_id)`로 UUID 직접 조회. name-based client_id 바인딩 방식이 이 경로를 사용한다. 성공 시 `keyId`/`groupKeyIds`/`permissions` 반환. `mcp_oauth_bound_client_authenticated_total` 카운터 증가.
2. **키에 묶이지 않은 OAuth (2순위)**: 접근 키로 띄운 서버는 `{ valid: false, error: "non-API-key OAuth denied" }`를 반환하고 `mcp_oauth_nonapikey_rejected_total`, `memento_tenant_isolation_blocked_total{component="oauth_nonapikey_denied"}`를 센다. 키 없이 띄운 서버(`MEMENTO_AUTH_DISABLED=true`)만 받으며, 그때도 세션은 `isMaster=false`라 memory tool과 resource read는 fail-closed로 거부된다. API 키 원문을 `client_id`로 쓰는 경로는 없다. `/authorize`가 그런 요청을 `invalid_client`로 거부한다.

### OAuth name-based client_id 바인딩

`POST /register` 시 `Authorization: Bearer <API 키>` 헤더가 유효하면:

- `client_id = "<name>_<keyIdHex8>"` — API 키 `name` 필드 + UUID 앞 8자 hex suffix. URL-safe, 예측 불가, 충돌 방지.
- `client_name = "apikey:<keyId UUID>"` — 서버 내부 바인딩 마커. `oauth_clients` 테이블의 기존 `client_name` 컬럼을 재사용하며 스키마 변경 없음.

`/authorize` 처리 시 `getClient(client_id)`로 등록된 클라이언트를 조회한 뒤 `client_name`이 `apikey:<uuid>` 패턴이면 `validateApiKeyById(uuid)`로 유효성 확인. 성공 시 `bound_key_id`를 codeData에 기록하고 `/token` 발급까지 전파. `validateAccessToken` 반환에도 `bound_key_id` 포함.

헤더 없거나 유효하지 않으면 기존 랜덤 client_id 생성(fallback)으로 처리되며, 이 경우 `REJECT_NONAPIKEY_OAUTH` 정책에 의해 토큰이 거부된다.

API 키 원문을 client_id로 등록한 기존 Redis 토큰은 `bound_key_id=null`이므로 2순위 `is_api_key` 경로로 정상 처리된다 (backward compat).

**AUTO-REGISTRATION 차단**: `/authorize` GET 요청에서 미등록 `client_id`의 `redirect_uri`가 신뢰 목록(기본 신뢰 도메인, `OAUTH_TRUSTED_ORIGINS`, `OAUTH_ALLOWED_REDIRECT_URIS`, localhost)에 없으면 `MCP_ALLOW_AUTO_DCR_REGISTER=false`(기본)에서 자동 등록하지 않고 `invalid_client`로 거부한다. 이 경우 `POST /register`(RFC 7591)로 사전 등록해야 하며 차단 시 `mcp_oauth_auto_register_blocked_total` 카운터가 증가한다. 신뢰 목록에 있는 `redirect_uri`는 자동 등록되지만 키에 묶이지 않은 토큰은 `MCP_REJECT_NONAPIKEY_OAUTH` 정책에 따라 거부된다. API 키 원문 형식의 `client_id`는 키 검증만 하고 클라이언트 행으로 저장하지 않는다.

**ACCESS_KEY 직접 사용**: `Authorization: Bearer <ACCESS_KEY>` 헤더는 OAuth 분기 진입 전 `safeCompare`에서 처리되므로 위 분기와 무관하다.

### OAuth refresh_token의 is_api_key 전파

`POST /token` 에서 `grant_type=refresh_token`으로 토큰을 갱신할 때, 원본 토큰의 `is_api_key` 플래그가 새로 발급되는 access_token과 refresh_token에 그대로 전파된다. API 키 기반 클라이언트가 갱신 후에도 동일한 격리 컨텍스트를 유지한다.

### SESSION_TTL_MINUTES 기본값

`SESSION_TTL_MINUTES` 환경변수의 기본값은 43200분(30일)이다. 슬라이딩 윈도우 방식으로 도구 사용 시마다 TTL이 갱신되므로, 30일 비활동 후에만 만료된다. 활발히 사용 중인 세션은 사실상 만료되지 않는다.

### initialize 요청 IP rate limit 선차단

`handleMcpPost`는 무세션(`!sessionId`) `initialize` 요청에 한해 `_createInitializeSession()` 호출(및 그 내부의 인증·`api_keys` 조회)보다 먼저 IP 기반 rate limit을 적용한다. `rateLimiter.allow(clientIp, null)`이 false를 반환하면 즉시 429(`Retry-After` 헤더 포함)를 반환하고 `recordInitializeIpRateLimited()`로 `mcp_initialize_ip_rate_limited_total` 카운터를 증가시킨다. 미인증 initialize 폭주가 DB 조회 단계까지 도달하는 경로를 차단하는 것이 목적이다. `GET /sse`(레거시 SSE 연결)도 같은 IP 버킷(`RATE_LIMIT_PER_IP`)으로 요청 제한을 받으며 초과하면 429와 `Retry-After`를 돌려주고, 거절마다 `mcp_sse_rate_limited_total`(label 없음) 카운터를 증가시키며 클라이언트 값을 담지 않은 경고 한 줄을 남긴다.

이 선차단은 `keyId=null`인 IP 버킷을 사용하며, `DualRateLimiter`의 IP 버킷과 key 버킷은 서로 독립적이다(같은 IP라도 인증된 key 버킷은 별도로 소진). 선차단을 통과한 initialize 요청은 이후 일반 rate limit 분기(`!isInitializeRequest(msg) && !rateLimiter.allow(clientIp, sessionKeyId)`)에서 제외되어 동일 IP 버킷을 이중으로 소비하지 않는다.

---

## EmbeddingCache (쿼리 임베딩 캐시)

`FragmentSearch._searchL3()`에서 쿼리 텍스트의 임베딩 벡터를 Redis에 캐싱하여 반복 검색 레이턴시를 감소시킨다.

**키 패턴:** `emb:q:{SHA-256 앞 16자}`. 동일 쿼리 텍스트는 항상 같은 키에 매핑된다.

**값 형식:** `Float32Array`를 `Buffer`로 바이너리 직렬화하여 저장. 조회 시 역직렬화하여 `number[]`로 반환.

**TTL:** 기본 3600초(1시간). 생성자 `ttlSeconds` 옵션으로 조정 가능.

**장애 격리:** 모든 Redis 호출은 try-catch로 감싸고, 실패 시 null/무시 반환. 캐시 장애가 검색 흐름을 차단하지 않는다. Redis 미설정(status === "stub") 시 항상 cache miss로 동작.

---

## Embedding 호출 하드닝 (`lib/memory/embedding/embedding.js`)

`generateEmbedding`/`generateBatchEmbeddings` 두 경로 모두 다음 두 계층으로 외부 임베딩 API 호출을 감싼다.

**per-call 절대 타임아웃:** `client.embeddings.create()` 호출에 `AbortSignal.timeout(EMBEDDING_TIMEOUT_MS)`(기본 8000ms)를 전달한다. OpenAI 호환 클라이언트 자체 재시도(`EMBEDDING_MAX_RETRIES`, 기본 0)는 이 타임아웃과 중첩되지 않도록 기본값을 0으로 둔다 — 재시도를 켜면 세마포어 점유 시간이 timeout × 재시도 횟수로 누적되기 때문이다.

**프로세스 전역 동시성 세마포어:** `getSemaphore("embedding", EMBEDDING_CONCURRENCY, EMBEDDING_SEM_WAIT_MS)`(`lib/llm/util/semaphore.js`)로 동시 호출 수를 제한한다(기본 6슬롯, FIFO 대기). 슬롯 획득 대기가 `EMBEDDING_SEM_WAIT_MS`(기본 3000ms)를 초과하면 reject되고 `recordEmbeddingSemaphoreWaitExceeded()`가 `mcp_embedding_semaphore_wait_exceeded_total` 카운터를 증가시킨다. 임베딩 서비스 지연이 프로세스 전체 요청 큐로 전파되는 것을 차단한다.

호출 순서는 `acquire() → embeddings.create(timeout 포함) → release()`이며 `release()`는 `finally` 블록에서 보장된다.

---

## Reranker (Cross-Encoder 재정렬)

recall의 최종 점수(`computeRecallScore`)로 정렬한 순위에서 앞쪽 후보(`RERANKER_WINDOW`, 기본 30건, `multilingual-small`은 10건)를 cross-encoder로 다시 줄 세운다. 재정렬 점수가 높은 `RERANKER_TOP_K`건을 앞에 두고, 나머지 후보는 원래 순서로 그 뒤에 남긴다. 토큰 예산은 재정렬한 순서로 채운다. 서버 시작 시 `preloadReranker()`를 비동기로 호출하여 첫 recall 요청 전에 모델을 준비한다.

**in-process 리랭커는 기본 비활성이다 (`MEMENTO_RERANKER_ENABLED=true`로 활성).**

CPU에서 후보 10건을 재정렬하는 데 0.5초쯤 걸리기 때문이다. 다국어 모델 `multilingual-small`을 켜면 순위가 다음과 같이 바뀐다(임베딩 `multilingual-e5-small`, 저장 시각을 1년에 걸쳐 흩은 값).

| 자료 | 리랭커 | 1위 | 상위 5개 | 상위 10개 |
|-|-|-|-|-|
| 한국어 골드셋 100문항 | 끔 | 87.0% | 96.0% | 99.0% |
| | 켬 | 98.0% | 99.0% | 99.0% |
| 보정에 쓰지 않은 평가 자료 27문항 | 끔 | 63.0% | 85.2% | 85.2% |
| | 켬 | 85.2% | 85.2% | 85.2% |

recall 중앙값은 46~119ms에서 456~631ms로 늘어난다. 외부 리랭커 서비스는 이 스위치와 무관하게 동작한다.

**듀얼 모드:**
- `RERANKER_URL` 설정 시: 외부 HTTP 서비스. 요청은 `POST /rerank { query, texts[], documents[] }`로 두 필드를 함께 전송하며, 응답은 `{ scores[] }`와 TEI(text-embeddings-inference) 규격의 `[{ index, score }]` 배열을 모두 지원한다. `/health`는 상태 코드만 검사하므로 빈 바디(TEI)도 허용된다.
- 미설정 시: `@huggingface/transformers` + ONNX in-process

**In-Process 모델 선택 (`RERANKER_MODEL`):**

| 값 | 모델 | 크기 | 언어 | 권장 대상 |
|----|------|------|------|-----------|
| `minilm` (기본값) | Xenova/ms-marco-MiniLM-L-6-v2 | ~80MB | 영어 전용 | 영어 사용자 |
| `multilingual-small` | Horizon-Labs/multilingual-reranker-small | ~270MB (q8) | 다국어 (한국어 포함) | 한국어·다국어 사용자 |
| `bge-m3` | onnx-community/bge-reranker-v2-m3-ONNX | ~280MB (q4) | 100+ 언어 (한국어 포함) | GPU 기반 외부 서비스 |

> 한국어나 여러 언어를 쓰면 `multilingual-small`을 고른다. `minilm`은 영어 MS MARCO로만 학습되어 한국어 질의와 본문의 관련성을 판단하지 못하고, 켜면 오히려 순위가 떨어진다. `bge-m3`는 CPU에서 30건 재정렬에 수 초가 걸리므로 GPU 기반 외부 서비스를 `RERANKER_URL`로 붙여 쓴다.

**외부 서비스 장애 시 정책 (`RERANKER_EXTERNAL_FALLBACK`):** 연속 3회 실패 시 두 가지 정책 중 하나가 적용된다.
- `skip` (기본): in-process로 전환하지 않고 `RERANKER_EXTERNAL_COOLDOWN_MS`(기본 60초) 동안 external 호출 자체를 생략하며, `rerank()`는 받은 순서(candidates)를 그대로 반환한다. CPU 부하가 큰 in-process 모델로의 전환이 트래픽 폭주 상황에서 오히려 병목을 전이시키는 것을 방지한다. 쿨다운 만료 후 다음 recall이 external을 1건 재시도하여 성공 시 정상 복귀, 실패 시 다시 쿨다운에 진입한다.
- `inprocess` (opt-in, 이전 기본 동작): ONNX in-process 모드로 전환. 외부 서비스가 복구되어도 재시작 전까지 inprocess 유지.

어느 모드든 점수를 받지 못하면 받은 순서를 그대로 반환(graceful degradation).

**최종 스코어:** `sigmoid(logit) * recency_boost`. `recency_boost = 1 + 0.2 * (recency - 0.5)`이며 recency는 생성일 기준 365일에 걸쳐 1.0에서 0.1까지 선형 감쇠한다(boost 범위 [0.92, 1.1]).

---

## QuotaChecker (파편 할당량 검사) 캐시 우선 판정

`QuotaChecker.check(keyId)`는 remember() 진입 시 두 단계로 판정한다.

1. **1차 — 캐시 판정 (락 없음):** `getUsage(keyId)`(10초 TTL 인메모리 캐시)로 현재 사용량을 조회한다. `limit === null`(무제한)이면 즉시 통과. `remaining`이 `QUOTA_NEAR_LIMIT_MARGIN`(기본 10)보다 크면 `recordQuotaCachePass()`로 `mcp_quota_cache_pass_total` 카운터를 증가시키고 트랜잭션 없이 통과한다.
2. **2차 — 정밀 검사 (한도 임박 시에만):** `remaining`이 마진 이하이면 `SELECT … FOR UPDATE`로 행을 잠그고 COUNT를 재확인하는 기존 트랜잭션 경로로 진입한다. 초과 시 ROLLBACK 후 `fragment_limit_exceeded` 에러를 throw한다. 통과 시 COMMIT 직후 `invalidateUsageCache(keyId)`를 호출해 캐시를 무효화한다 — 곧이어 삽입될 파편 1건으로 인한 stale count 재사용을 방지하고, 다음 호출이 최신 COUNT를 재조회하도록 강제한다.

한도에서 먼 대다수 요청은 FOR UPDATE 잠금 없이 처리되어 remember() 경합을 줄이고, 한도 임박 구간에서만 정확성을 위해 락을 건다.

---

## TemporalLinker (시간 기반 자동 링크)

`remember()` 호출 시 `MemoryManager._autoLinkOnRemember()` 체인에서 비동기로 실행된다. 동일 `topic` 내 ±24h 윈도우에 있는 기존 파편과 `temporal` 링크를 최대 5건 생성한다.

**가중치 공식:** `max(0.3, 1.0 - hours/24)` — 시간 차 0h=1.0, 12h=0.5, 24h=0.3.

**API 키 격리:** `options.keyId`를 쿼리에 `key_id = ANY($n)`으로 전달하여 타 API 키 소유 파편을 temporal 링크 대상에서 제외한다. 키 스코프 SQL 조건 생성은 `lib/memory/keyScope.js`의 `keyScopeClause(params, column, { keyId, groupKeyIds })` 공용 헬퍼를 사용한다. GraphLinker, FragmentSearch, `getById`, `findCaseIdBySessionTopic`, `findErrorFragmentsBySessionTopic` 등 키 필터가 필요한 모든 경로가 이 헬퍼로 통일되어 있다.

fragment_links.weight 컬럼은 real 타입이며 float 가중치를 지원한다(migration-023).

---

## CaseEventStore

case_events 테이블에 semantic milestone을 기록하고 조회하는 전담 스토어다. `MemoryManager`에 주입되어 `reconstructHistory()` 경로에서 사용된다.

**주요 메서드:**

| 메서드 | 설명 |
|--------|------|
| `append(event)` | 신규 이벤트 기록. `event`는 `case_id`, `event_type`, `summary` 필수이며 `session_id`, `entity_keys`, `source_fragment_id`, `source_search_event_id`, `key_id`를 받는다. sequence_no는 같은 case_id의 `MAX(sequence_no) + 1`로 정하고, 원본 파편이 있으면 그 파편의 agent_id와 workspace를 이벤트에 기록한다 |
| `addEdge(fromId, toId, edgeType, confidence)` | 이벤트 간 DAG 엣지 추가 |
| `addEvidence(fragmentId, eventId, kind)` | 파편-이벤트 증거 조인 기록 |
| `getByCase(caseId, opts)` | 케이스 범위 이벤트 목록 조회 (occurred_at 오름차순) |
| `getBySession(sessionId, opts)` | 세션 범위 이벤트 목록 조회 |
| `getEdgesByEvents(eventIds)` | 이벤트 ID 목록에 해당하는 모든 엣지 일괄 조회 |

**event_type 9종:**

- `milestone_reached` — 목표 이정표 도달
- `hypothesis_proposed` — 가설 제안
- `hypothesis_rejected` — 가설 기각
- `decision_committed` — 의사결정 확정
- `error_observed` — 에러 관측
- `fix_attempted` — 수정 시도
- `verification_passed` — 검증 통과
- `verification_failed` — 검증 실패
- `case_closed`: `amend`가 case_id가 있는 파편을 resolved로 전환할 때 기록하는 케이스 종결 이벤트

**순서:** 한 트랜잭션 안에서 `SELECT COALESCE(MAX(sequence_no), -1) + 1`로 sequence_no를 정한 뒤 INSERT한다. READ COMMITTED이므로 같은 케이스에 이벤트가 동시에 삽입되면 sequence_no가 겹칠 수 있으며, 순서는 `created_at` 정렬로 보존된다. `event_type`이 `CASE_EVENT_TYPES`에 없으면 거부한다.

---

## HistoryReconstructor

`case_id` 또는 `entity` 키워드를 기준으로 파편과 이벤트를 수집하여 시간순 서사를 재구성한다. `MemoryManager.reconstructHistory()`에서 호출된다.

**`reconstruct(params)` 반환 구조:**

| 필드 | 설명 |
|------|------|
| `ordered_timeline` | 파편 목록 (created_at 오름차순) |
| `causal_chains` | BFS로 투영된 인과 체인 배열 |
| `unresolved_branches` | 미해결 브랜치 목록 |
| `supporting_fragments` | 인과 체인의 근거 파편 목록 |
| `case_events` | 해당 케이스/세션의 이벤트 목록 |
| `event_dag` | case_event_edges DAG 표현 |
| `summary` | 서사 요약 텍스트 |

**BFS 인과 체인 알고리즘:**

`fragment_links`의 `caused_by` / `resolved_by` 엣지와 `case_event_edges`의 동일 타입 엣지를 통합하여 단일 그래프를 구성한다. 시작 노드에서 BFS를 수행하여 도달 가능한 모든 인과 체인을 추출한다. 사이클은 방문 집합(visited set)으로 차단한다.

**미해결 브랜치 탐지:**

다음 두 조건을 OR로 수집한다.
- `fragments.resolution_status = 'open'`인 파편
- `case_events.event_type = 'error_observed'`이면서 해당 이벤트에서 출발하는 `resolved_by` 엣지가 없는 이벤트

---

## ReconsolidationEngine (링크 동적 갱신)

`lib/memory/link/ReconsolidationEngine.js`는 fragment_links의 weight와 confidence를 동적으로 갱신하고 변경 이력을 link_reconsolidations 테이블에 기록한다.

**reconsolidate(linkId, action, opts) — 5가지 action:**

| action | weight 변화 | confidence 변화 | 추가 효과 |
|--------|------------|----------------|---------|
| reinforce | +0.2 | +0.05 | |
| decay | -0.15 | -0.1 | |
| quarantine | -0.3 | -0.1 | quarantine_state = 'soft' |
| restore | +0.3 | +0.05 | quarantine_state = 'released' |
| soft_delete | 0 | 0 | deleted_at = NOW() |

weight는 0 아래로 내려가지 않고 위쪽은 자르지 않는다. 함께 회상된 링크(co_retrieved)는 회상마다 weight가 1씩 쌓이고, 그래프 이웃 점수는 `tanh(weight × 0.5)`로 포화시키므로 큰 weight가 점수를 지배하지 않는다. confidence는 [0, 1] 범위로 클램핑된다. 감사 기록의 old_weight와 old_confidence는 갱신 전 행의 값이다.

**rate-limit:** decay/quarantine 계열 action은 동일 link_id에 대해 60초 내 재실행이 차단된다(in-memory Map, lastDecayAt).

**quarantineAdjacentLinks(fromId, toId, keyId):** contradicts 충돌 감지 시 ConflictResolver가 호출한다. 해당 두 파편 간에 존재하는 related/temporal 관계 링크를 모두 soft quarantine한다.

**ENABLE_RECONSOLIDATION 환경변수:** `true`로 설정해야 활성화된다(기본값: false). 비활성 시 tool_feedback과 ConflictResolver 모두 reconsolidate를 호출하지 않는다.

---

## EpisodeContinuityService (에피소드 연속성)

`lib/memory/processors/EpisodeContinuityService.js`는 reflect() 호출 시 episode 파편에 case_events milestone을 삽입하고 이전 에피소드와 preceded_by 엣지로 연결한다.

**linkEpisodeMilestone(episodeFragmentId, agentId, keyId, sessionId):**

1. fragment 내용 첫 200자를 요약으로, workspace와 topic을 체인 스코프 결정용으로 조회 (agent_id, key_id 범위 안에서만)
2. milestone_reached 이벤트를 case_events에 삽입 (ON CONFLICT idempotency_key DO NOTHING — 중복 방지)
3. 체인 스코프는 workspace가 우선이고 없으면 topic이다. 둘 다 없으면 체인을 만들지 않는다 (교차 프로젝트 오연결 방지)
4. 스코프(`agentId:keyId:scopeType:scopeValue`)의 직전 milestone eventId를 캐시에서 읽고, 없으면 DB에서 방금 삽입한 이벤트를 제외하고 조회한다. 있으면 preceded_by 엣지 삽입
5. 스코프별 캐시에 현재 eventId 저장 (삽입 순서 기반 LRU, 상한 `MAX_TRACKED_SCOPES=1000`, TTL `EPISODE_CONTINUITY_CACHE_TTL_MS` 기본 5000ms. 재삽입 시 최신 위치로 갱신되며, 상한 초과 시 가장 오래된 항목을 방출한다)

**idempotency_key 형식:** `milestone:{agentId}:{sessionId}:{fragmentId}` — 서버 재시작 후 동일 호출이 재발생해도 중복 이벤트가 생성되지 않는다.

MemoryManager.reflect() 완료 후 fire-and-forget으로 호출된다. 실패해도 reflect 결과에 영향을 주지 않는다.

---

## SpreadingActivation (확산 활성화)

`lib/memory/signals/SpreadingActivation.js`는 현재 대화 맥락(contextText)에서 관련 파편을 선제적으로 활성화한다. ACT-R Spreading Activation 모델 기반.

**activateByContext(contextText, agentId, keyId, sessionId):**

1. FragmentFactory.extractKeywords()로 contextText에서 키워드 최대 8개 추출
2. keywords GIN 인덱스로 seed 파편 최대 10건 조회 (valid_to IS NULL, key_id 격리 적용)
3. fetchGraphNeighbors()로 1-hop 그래프 확산 (최대 10건)
4. 활성화된 파편 IDs를 activationQueue에 적재 → drainQueue()에서 activation_score +0.1, accessed_at/access_count 갱신

**캐시:** `{agentId}:{keyId}:{sessionId}` 키로 10분 TTL. 동일 세션 내 이미 활성화된 파편을 중복 처리하지 않는다.

MemoryManager.recall()에서 fire-and-forget으로 호출된다. `ENABLE_SPREADING_ACTIVATION=true`일 때만 활성화(기본값: false).

---

## 모순 탐지 파이프라인

3단계 하이브리드 구조로 O(N²) LLM 비교 비용을 억제하면서 정밀도를 유지한다.

```
신규 파편 저장 시
       ↓
pgvector cosine similarity > 0.85 후보 필터
       ↓
mDeBERTa NLI (in-process ONNX / 외부 HTTP 서비스)
  ├── contradiction ≥ 0.8  → 즉시 해결 (superseded_by 링크 + valid_to 갱신)
  ├── entailment   ≥ 0.6   → 무관 확정 (링크 미생성)
  └── 그 외 (모호)          → Gemini CLI 에스컬레이션
       ↓
시간축(valid_from/valid_to, superseded_by)으로 기존 데이터 보존
```

- **비용 효율**: 99% 후보를 NLI로 처리, LLM 호출은 수치·도메인 모순에만 발생
- **제시 순서**: LLM에 넘기는 두 파편의 A, B 순서는 id 쌍의 해시로 정한다. 같은 쌍은 늘 같은 순서이고, 새 파편이나 id가 작은 쪽이 늘 A로 가지 않는다
- **데이터 무손실**: 파편 삭제 대신 temporal 컬럼으로 버전 관리
- **구현 파일**: `lib/memory/signals/NLIClassifier.js`, `lib/memory/consolidate/MemoryConsolidator.js`
- **환경변수**: `NLI_SERVICE_URL` 미설정 시 ONNX in-process 자동 사용 (~280MB, 최초 실행 시 다운로드)

---

## Smart Recall

remember/recall 파이프라인에 3개의 자동 학습 서브시스템이 동작한다.

### ProactiveRecall (RememberPostProcessor)

remember() 후처리 파이프라인의 마지막 단계. 저장된 파편의 키워드로 L1/L3 검색을 수행하고, 기존 파편과 keyword overlap >= 0.5인 경우 `related_to` 링크를 생성한다.

- 검색: `FragmentSearch.search({ keywords, tokenBudget: 400, fragmentCount: 5 })`
- 링크 기준: `|shared_keywords| / max(|new_kw|, |candidate_kw|) >= 0.5`
- fire-and-forget: `_proactiveRecallPromise`로 추적 (테스트 안정성)
- 임베딩 미사용: remember 시점에 임베딩이 아직 생성되지 않으므로 keyword 경로만 사용

### CaseRewardBackprop (CaseEventStore -> CaseRewardBackprop)

case_events에 verification 이벤트가 추가되면, 그 이벤트에 연결된 근거 파편(fragment_evidence의 `supports`, `produced_by`)의 importance를 원자적으로 조정한다. 보상량은 `delta x confidence`이고 `contradicts` 근거는 제외한다.

- SQL: `UPDATE fragments f SET importance = LEAST(1.0, GREATEST(0.0, f.importance + $delta * w.confidence)) FROM (SELECT fragment_id, MAX(confidence) ... FROM fragment_evidence WHERE event_id = $1 AND kind IN ('supports','produced_by') GROUP BY fragment_id) w WHERE ...`. 한 파편에 근거 행이 여럿이면 가장 높은 confidence 하나로 한 번만 반영한다
- 동시성: UPDATE FROM은 행 잠금으로 원자적. read-modify-write race condition 없음.
- 트리거: `CaseEventStore.append()`가 이벤트와 근거를 한 트랜잭션에 기록하고 COMMIT한 뒤 fire-and-forget. 보상이 근거 기록보다 먼저 돌지 않는다
- 싱글톤: `getBackprop()` (서버 수명 동안 공유)
- 환경변수: `MEMENTO_CASE_BACKPROP_ENABLED=true`이어야 활성화된다(기본값: false). `lib/config.js`의 `CASE_BACKPROP_ENABLED` 상수로도 참조. 비활성 시 append() 후 backprop 호출이 no-op으로 처리된다.

### SearchParamAdaptor (FragmentSearch -> SearchParamAdaptor)

검색 호출마다 결과 건수를 `search_param_thresholds` 테이블에 기록하고, minSimilarity를 DB-level CASE 표현식으로 원자적 조정한다.

- 테이블: `agent_memory.search_param_thresholds` (migration-029, 099)
- 키: `(key_id, query_type, hour_bucket, embedding_model)` — key_id=-1은 마스터/전체 기본값. 현재 임베딩 모델의 행만 읽는다
- 학습: `sample_count >= 50` 이후 적용
- 적응: `avg_result < 1 -> -0.01`, `avg_result > 8 -> +0.01` (대칭, [0.10, 0.60])
- UPSERT: SELECT 없이 단일 INSERT...ON CONFLICT DO UPDATE (TOCTOU-free)
- 통합: `_buildSearchQuery()`에서 Promise 부착, `_searchL3()`에서 await

---

## Symbolic Memory Layer Internals

architecture.md의 Symbolic Memory Layer 섹션이 전체 설계를 다룬다. 이 챕터는 각 모듈의 구현 세부사항 중심으로 서술한다.

### SymbolicMetrics

`lib/symbolic/SymbolicMetrics.js`. prom-client 4종 메트릭을 모듈 로드 시 즉시 등록한다:
- `memento_symbolic_claim_extracted_total` (labels: extractor, polarity)
- `memento_symbolic_warning_total` (labels: rule, severity)
- `memento_symbolic_gate_blocked_total` (labels: phase, reason)
- `memento_proactive_gate_verdict_total` (labels: current, proposed)
- `memento_symbolic_op_latency_ms` histogram (labels: op, buckets: 1~500ms)

`recordClaim(extractor, polarity)`, `recordWarning(rule, severity)`, `recordGateBlock(phase, reason)`, `observeLatency(op, ms)` 4개 헬퍼로 외부 호출을 통일한다. 싱글톤 `symbolicMetrics` export 및 DI 주입 방식을 동시 지원한다.

### ClaimExtractor

`lib/symbolic/ClaimExtractor.js`. `MorphemeIndex.tokenize`를 async로 호출하고 실패 시 공백 분리 fallback을 사용한다. polarity 판정 우선순위는 `uncertain > negative > positive`이며 negative 마커 존재 시 positive 마커가 공존해도 negative로 결정한다. 공백 변형 흡수를 위해 원문 및 공백 제거본을 동시에 검사한다. 규칙 기반 extractor confidence 범위는 0.5~0.8, 불확실 구간은 0.4~0.5이다.

### ClaimStore

`lib/symbolic/ClaimStore.js`. `TEXT key_id`를 사용하고 모든 쿼리에서 `key_id IS NOT DISTINCT FROM $N` 패턴으로 테넌트 격리한다. 이 연산자는 NULL=NULL을 true로 취급하므로 master(NULL)와 tenant(TEXT)를 단일 분기 없이 처리한다. 금지된 `(key_id IS NULL OR key_id = $N)` 패턴은 사용하지 않는다.

`insert` 진입부에서 `fragment.key_id !== ctx.keyId` 불일치를 확인하고 `TENANT_ISOLATION_VIOLATION` 예외를 throw한다. `findPolarityConflicts`는 동일 (subject, predicate, COALESCE(object,''))에서 positive↔negative 쌍을 confidence threshold 기반으로 조회한다. migration-032에서 복제한 partial unique 인덱스 2개(master NULL 전용, tenant TEXT 전용)가 ON CONFLICT 경로의 cross-tenant 누출을 차단한다.

### ClaimConflictDetector

`lib/symbolic/ClaimConflictDetector.js`. `ClaimStore.findPolarityConflicts` SQL 로직에 위임하고 severity 계산·메트릭 기록·결과 정규화를 담당한다(단일 책임). severity 산정: 충돌 1건 → `low`, 2~3건 → `medium`, 4건 이상 → `high`. ClaimStore 예외는 여기서 흡수하며 `degraded=true` 결과를 반환해 neural 경로 fallback을 막지 않는다. DI: `({ claimStore, metrics })`.

### LinkIntegrityChecker

`lib/symbolic/LinkIntegrityChecker.js`. `sessionLinker.wouldCreateCycle(fromId, toId, agentId, keyId)` 4-arg 시그니처를 재사용한다. `DIRECTIONAL_RELATIONS = {caused_by, resolved_by, superseded_by, preceded_by}` 외 타입은 early return하여 무방향 링크의 불필요한 사이클 검사를 회피한다. advisory only: `hasCycle=true`여도 block하지 않는다. DI: `({ sessionLinker })`.

### ExplanationBuilder

`lib/symbolic/ExplanationBuilder.js`. `annotate(fragments, searchContext)` 진입점은 `fragments.map`으로 불변 복사(`{ ...fragment, explanations: reasons }`)를 반환한다. 원본 fragment 객체(Hot Cache, FragmentStore 공유 참조)는 절대 변경되지 않는다. `reasonBuilder`는 DI로 교체 가능하며 기본값은 `rules/v1/explain.js`의 `buildReasonCodes`다. 빈 입력이면 no-op 반환으로 GC 부하를 최소화한다. 싱글톤 `explanationBuilder` export로 `FragmentSearch`와 공유된다.

### PolicyRules

`lib/symbolic/PolicyRules.js`. 5개 predicate를 순수 동기 함수로 구현한다:
1. `decisionHasRationale`: decision 타입에서 `linked_to >= 2` 또는 `RATIONALE_REGEX` 매칭
2. `errorHasResolutionPath`: error 타입에서 `CAUSE_FIX_REGEX` 매칭 또는 `resolution_status` 존재
3. `procedureHasStepMarkers`: procedure 타입에서 단계 표시(`STEP_MARKER_REGEX`)나 원인·해결 표현 매칭
4. `caseIdHasResolutionStatus`: 호출자가 case_id를 준 파편이 `resolution_status` 누락
5. `fragmentHasWorkspace`: workspace를 인자, 세션, 키 default 어디에서도 정하지 못한 경우

`check(fragment)` 반환: `[{ rule, severity, detail, ruleVersion }]`. DB 조회 없음, 순수 JS 동기.

### CbrEligibility

`lib/symbolic/CbrEligibility.js`. 비동기 DB 조회 없이 인메모리 fragment 필드만으로 동기 결정 가능한 4제약을 적용한다: `tenant_match`, `has_case_id`, `not_quarantine` (quarantine_state !== 'soft'), `resolved_state` (resolution_status 가 `resolved`이거나 null/undefined). 차단된 각 fragment에 대해 `symbolicMetrics.recordGateBlock('cbr', reason)`을 호출한다. DI: `({ metrics })`.

### 2 Rule Files (lib/symbolic/rules/v1/)

**explain.js**: `buildReasonCodes(fragment, searchContext)` 함수. 입력: fragment (searchPath, layerLatency 메타데이터 포함) + searchContext. 출력: 최대 3개 reason code 배열. L3 형태소 경로는 `direct_keyword_match`, pgvector L2는 `semantic_similarity`, 그래프 1-hop은 `graph_neighbor_1hop`, timeRange 매칭은 `temporal_proximity`, case cohort는 `case_cohort_member`, EMA 활성화(`>= 0.5`)는 `recent_activity_ema`.

**proactive-gate.js**: `evaluateProactiveGate({ source, target, keyId }, _ctx)`. 비용 순 우선 검사: `invalid_target` → `quarantine` → `cohort_mismatch` → `workspace_mismatch` → `case_policy` → `polarity_conflict`. `ClaimConflictDetector` throw는 fail-open(allowed=true 반환). 반환: `{ allowed, reason, ruleVersion }`.

### RememberPostProcessor 8단계 및 _extractSymbolicClaims 경로

`lib/memory/write/RememberPostProcessor.js`의 `run()` 메서드는 8단계를 순차 실행한다. 8단계는 Symbolic claim extraction이며 `this._symbolicClaimPromise = this._extractSymbolicClaims(...).catch(...)` fire-and-forget 패턴으로 진행한다. 메인 파이프라인을 블로킹하지 않으며 실패해도 기억 저장에 영향을 주지 않는다.

`_extractSymbolicClaims(fragment, { agentId, keyId })`: `SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.claimExtraction` 가드 → `ClaimExtractor.extract` → `ClaimStore.insert`. TENANT_ISOLATION_VIOLATION 예외는 `symbolicMetrics.recordGateBlock("claim_extraction", "tenant_violation")` 후 swallow. 성공 claim마다 `symbolicMetrics.recordClaim(extractor, polarity)` 호출.

### FragmentSearch Hook Chain 삽입 위치

`lib/memory/read/FragmentSearch.js`의 `search()`에서 확률적 결과 산출 직후 3개 hook이 순서대로 실행된다:
1. **shadow hook**: `SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.shadow` → `symbolicMetrics.observeLatency("shadow_recall", ...)` 기록만
2. **explain hook**: `SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.explain` → `explanationBuilder.annotate(clean, { searchPath, layerLatency, query, caseContext })`
3. **cbr filter**: `SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.cbrFilter && sq.caseId` → `cbrEligibility.filter(clean, sq)`. pre-filter `rawResultCount`는 SearchParamAdaptor 학습 신호 보호를 위해 별도 보존.

### ConflictResolver.checkAssertionConsistency 및 validationWarnings 병기

`lib/memory/write/ConflictResolver.js`의 `checkAssertionConsistency`는 Jaccard 파이프라인(`JACCARD_THRESHOLD=0.3`, 7일 창 최대 10건)과 symbolic polarity 충돌 검사를 함께 수행한다. `SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.polarityConflict` 가드 내에서 `ClaimConflictDetector.detectPolarityConflicts`를 호출하며 예외는 logWarn 후 swallow한다. polarity 충돌에서 발견된 `conflictWith` ID는 `supersedeCandidates`에 병합된다. 반환 타입은 `{ assertionStatus, supersedeCandidates, validationWarnings }` 3-tuple이며, 플래그 off 시 `validationWarnings: []`를 반환한다.

---

## MCP 2025-06-18 스펙 준수

### 세션 404 반환

MCP 2025-06-18 스펙은 서버가 세션을 종료한 후 해당 sessionId를 포함한 요청에 HTTP 404를 반환하도록 요구한다.

구현 위치: `lib/handlers/mcp-handler.js#handleMcpPost`

`sessionId` 헤더가 있으나 `validateStreamableSession`이 실패한 경우, 다음 두 경로에서 HTTP 404 + JSON-RPC `-32000 "Session not found"` 를 반환한다:

- `reason === "Session not found"` && 인증 실패: 세션이 없고 재인증도 안 됨 → 복구 불가
- `reason === "Session expired"` && 인증 실패: 세션이 만료되어 복구 불가

인증이 성공하는 경우(=복구 가능)는 동일 ID 재생성 경로로 진행하며 404를 반환하지 않는다. keyId 불일치는 403을 반환한다.

메트릭: `mcp_session_404_total` (label 없음)

### API 키 저장소 조회 실패 지표

`api_keys` 조회가 실패해 키 판정을 내리지 못하면 `mcp_auth_store_errors_total{operation}`을 증가시킨다. `operation`은 `validate_raw_key`(원문 키 조회), `validate_by_id`(키 id 조회), `session_recheck`(열린 세션의 키 상태 재확인) 세 값이다. 인증 판정이 막힌 initialize와 세션 자동 복구는 `memento_auth_denied_total{reason="store_unavailable"}`로도 집계한다. 세션 재확인 조회가 실패하면 세션은 저장된 identity를 유지하고, 같은 키의 조회는 5초 동안 건너뛰며 경고와 지표는 그 기간에 한 번만 남긴다.

### Origin 헤더 검증 (DNS rebinding 방어)

`MCP_STRICT_ORIGIN=true` 설정 시 POST/GET/DELETE `/mcp` 진입점 최상단에서 `isOriginAllowed(req)` 검증을 수행한다. 함수는 `lib/handlers/_common.js`에 위치한다.

허용 조건:
- Origin 헤더 없음 (CLI/curl 등 비브라우저 클라이언트)
- `STRICT_ORIGIN=false` (기본값 — opt-in)
- Origin이 허용 목록에 포함됨: `https://claude.ai`, `https://chatgpt.com`, `https://platform.openai.com`, `OAUTH_TRUSTED_ORIGINS` 목록, `ALLOWED_ORIGINS` Set

거부 조건: 위 이외의 Origin → HTTP 403 + JSON-RPC `-32000 "Origin not allowed"`

메트릭: `mcp_origin_rejected_total` (label: `origin`)

### initialize 프로토콜 버전 협상

`initialize`의 협상 결과(`negotiateProtocolVersion`)는 항상 지원 목록(2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05) 중 하나다. 버전을 지정하지 않으면 지원 목록의 최신 버전(기본 버전)을, 지원 목록에 있는 값이면 그 값을 쓴다. YYYY-MM-DD 형식이 아닌 값은 가장 오래된 지원 버전으로, 형식이 맞지만 목록에 없는 날짜는 그 이하의 가장 가까운 지원 버전(없으면 가장 오래된 버전)으로 협상한다. 지표 `mcp_protocol_version_negotiations_total`의 `requested_version`, `negotiated_version` 라벨 값은 지원 버전, `none`(미지정), `other`(그 밖의 값)다.

### MCP-Protocol-Version 헤더 검증

initialize 이후 모든 요청에서 `MCP-Protocol-Version` 헤더를 검사한다. 구현 위치: `lib/handlers/mcp-handler.js#handleMcpPost`

처리 순서:
1. `method === "initialize"`: 헤더 검증 생략 (협상 이전 단계)
2. 헤더 없음: 스펙 fallback으로 `2025-03-26`을 사용하고 info 로그를 남긴 뒤 통과
3. 헤더 있음 + `SUPPORTED_PROTOCOL_VERSIONS`에 없음: HTTP 400 + `-32000 "Unsupported protocol version"`
4. 헤더 있음 + 세션 `negotiatedVersion`과 불일치: 거부하지 않고 세션 값을 헤더 값으로 재설정한 뒤 통과. 메트릭 `mcp_protocol_version_reanchored_total` (label: `from`, `to`)
5. 통과: 기존 경로 진행

`negotiatedVersion` 저장: `dispatchJsonRpc` 완료 후 initialize 응답의 `result.protocolVersion`을 `streamableSessions.get(sessionId).negotiatedVersion`에 저장한다.

세션 데이터 `negotiatedVersion` 필드는 `lib/sessions.js#createStreamableSessionWithId`에서 `null`로 초기화된다.

메트릭: `mcp_protocol_version_rejected_total` (label: `version`)

### 세션 없는 비initialize 요청

세션 ID 없이 들어온 initialize 이외의 요청은 디스패치하지 않고 HTTP 400과 JSON-RPC `-32000 "Session required. ..."`로 응답한다. 구현 위치: `lib/handlers/mcp-handler.js#handleMcpPost`

MCP 2026-07-28 개정을 먼저 시도하는 클라이언트는 400 본문이 그 개정이 정한 오류(`-32020` HeaderMismatch, `-32021` MissingRequiredClientCapability, `-32022` UnsupportedProtocolVersion)가 아니면 initialize로 돌아간다. `-32000`은 구현 정의 구간(`-32000`~`-32019`)이므로 이 응답은 레거시 서버의 응답으로 판정된다. 서버는 `-32020`~`-32099` 구간의 코드를 내보내지 않고 `server/discover`를 처리하지 않는다(`tests/structure/protocol-era.test.js`).

응답과 별개로 `classifyModernProtocolAttempt`가 MCP-Protocol-Version 헤더가 지원 목록 밖인지(`header`), `params._meta`에 `io.modelcontextprotocol/protocolVersion`이 있는지(`meta`), 둘 다인지(`header_and_meta`) 판정해 지표에 남긴다. 본문이 배열이면 원소 중 하나라도 `_meta` 버전을 가지면 `meta` 신호로 보고 요청 하나를 한 번 센다.

메트릭: `memento_modern_protocol_attempts_total` (label: `signal`)

---

## Mode 시스템 내부 동작

### ModeRegistry 초기화

서버 시작 시 `initModeRegistry()`가 `lib/memory/modes/*.json` 파일을 일괄 로드하여 인메모리 Map에 적재한다. 4개 프리셋이 기본 제공된다.

| 프리셋 | 차단 도구 | 용도 |
|--------|---------|------|
| `recall-only` | remember, batch_remember, amend, forget, link, unlink, reflect, memory_consolidate | 읽기 전용 클라이언트 |
| `write-only` | recall, context, reconstruct_history, graph_explore, fragment_history, search_traces, memory_stats | 쓰기 전용 파이프라인 |
| `onboarding` | (없음, 모든 도구 노출 + `skill_guide_override` 초심자 가이드) | 신규 사용자 안내 |
| `audit` | remember, batch_remember, amend, forget, link, unlink, reflect (requiresMaster=true) | 마스터 키 감사 전용 |

각 JSON 파일의 스키마: `{ name, description, excluded_tools[], fixed_tools[], skill_guide_override?, requiresMaster? }`.

### 세션 Mode 결정 우선순위

`_resolveMode(req, msg, dbDefaultMode, keyId)` 함수가 아래 순서로 mode를 결정한다:

1. `X-Memento-Mode` 요청 헤더 (최우선) — 등록된 프리셋이면 적용, 아니면 null
3. `initialize` 요청의 `params.mode` 필드
3. `api_keys.default_mode` DB 컬럼 값 (migration-034)

결정된 mode는 세션 객체에 저장되어 이후 모든 요청에 재사용된다.

### tools/list 필터링

`filterTools(tools, presetName, isMaster)` 함수가 `excluded_tools` Set에 포함된 도구를 제거한 목록을 반환한다. `requiresMaster=true` 프리셋은 명시적으로 인증된 마스터 세션(`isMaster === true`)에만 적용된다. 일반 API 키는 master 전용 프리셋을 무시하되 permission/master 전용 도구 필터는 계속 적용한다.

`get_skill_guide` 도구 응답 조립 시 `getSkillGuideOverride(presetName, isMaster)`가 `skill_guide_override` 문자열을 반환하면 기본 가이드 대신 해당 문자열이 사용된다.

---

## RecallSuggestionEngine 내부 동작

`lib/memory/read/RecallSuggestionEngine.js`. `MemoryManager.recall()` 완료 직후 fail-open 방식으로 호출된다. 예외 발생 시 null을 반환하여 recall 응답 자체에는 영향을 주지 않는다.

응답의 `_suggestion` 필드로 클라이언트에 비침습적 힌트를 주입한다. 4개 규칙을 우선순위 순으로 평가하며, 첫 매치에서 즉시 반환한다(중복 제안 없음).

| 규칙 코드 | 감지 조건 | 권장 도구 |
|----------|---------|---------|
| `repeat_query` | 같은 키가 5분 내 같은 검색 조건으로 3회 이상 호출 | reconstruct_history 또는 graph_explore |
| `empty_result_no_context` | 결과 0건 + contextText 미제공 | recall (contextText 추가) |
| `page_cut_by_budget` | 건수 지정 + tokenBudget 미지정 + 예산 때문에 요청보다 적게 반환 | recall (nextCursor로 이어 읽기) |

`repeat_query` 규칙은 키와 검색 조건별 최근 5분 호출을 프로세스 메모리에서 센다. cursor 호출은 세지 않는다.

---

## Affective Tagging 내부 동작

`fragments.affect` 컬럼 (migration-034). 허용 enum: `neutral | frustration | confidence | surprise | doubt | satisfaction`. 기본값 `neutral`.

- **저장 경로**: `FragmentWriter`에서 `sanitizeAffect(value)`로 허용 enum 외 값을 `neutral`로 강제 치환한 후 INSERT/UPDATE.
- **검색 필터**: `FragmentReader`의 `search*` 메서드들이 `affect` 파라미터를 수신한다. 단일 string이면 `= $N` 조건, 배열이면 `= ANY($N::text[])` 조건을 적용한다.
- **인덱스**: `idx_frag_affect` partial index (`affect IS NOT NULL AND affect != 'neutral'`)로 `neutral`(대다수)을 제외한 유의미한 정서 값만 색인. 쿼리 성능을 유지하면서 인덱스 크기를 최소화한다.

---

## Tool 메타 레지스트리 내부 동작

`lib/tool-registry.js`의 `TOOL_REGISTRY` 항목마다 `meta` 필드가 있다. `meta`는 서버 내부에서 쓰이며 `tools/list` 응답의 도구 정의(name, description, inputSchema)에는 실리지 않는다.

| 필드 | 타입 | 설명 |
|------|------|------|
| `capabilities` | string[] | 도구가 제공하는 기능 레이블 |
| `riskLevel` | `"safe"` \| `"caution"` \| `"destructive"` | 도구의 위험 등급 |
| `requiresMaster` | boolean | 마스터 키 전용 도구 여부. `true`인 도구는 마스터가 아닌 세션의 `tools/list`와 OpenAPI 도구 목록에서 빠지고, `tools/call`은 마스터 세션이 아니면 거부된다 |
| `beta` | boolean | 실험적 기능 여부 |
| `idempotent` | boolean | 멱등성 여부 (재시도 안전) |

`GET /openapi.json`의 `x-mcp-tools`는 인증 수준에 맞는 도구 목록을 담으며 마스터 전용 도구는 마스터 인증에서만 나온다.

---

## 토큰 기반 세션 재사용 내부 동작

동일한 Bearer 토큰으로 연속 요청 시 새 세션을 생성하지 않고 기존 활성 세션을 재사용한다.

**캐시 키 파생 (`deriveTokenKey`):**

```
hash = sha256(bearer_token).hex[:16]
tokenKey = "{keyId|'master'}:{hash}"
Redis key = "token_session:{tokenKey}"
```

Bearer 토큰 원문은 저장하지 않는다. sha256 단축 해시만 키로 사용한다.

**세션 재사용 흐름:**

2. `initialize` 요청 수신 시 `deriveTokenKey`로 tokenKey 파생
2. `getSessionIdByToken(tokenKey)` → Redis에서 기존 sessionId 조회
3. 기존 세션이 유효하면 해당 sessionId로 응답 (새 세션 생성 없음)
4. 기존 세션이 없거나 만료됐으면 새 세션 생성 후 `bindTokenToSession(tokenKey, sessionId, ttlSec)` 호출

Redis key TTL은 세션 TTL과 동기화된다(기본 30일 슬라이딩). Redis 비활성화 환경에서는 토큰 세션 재사용이 비활성화되고 매 initialize마다 새 세션이 생성된다.

---

## 로컬 transformers 임베딩 파이프라인 내부 동작

`EMBEDDING_PROVIDER=transformers` 설정 시 `lib/memory/embedding/LocalTransformersEmbedder.js`가 임베딩 생성을 담당한다.

**초기화 흐름:**

```
getLocalEmbedder(modelId, dimensions)
  → 싱글톤 Map 조회 (_singletons)
  → 없으면 new LocalTransformersEmbedder({ modelId, dimensions })
  → pipeline("feature-extraction", modelId, { dtype: "q8" }) 지연 로드
```

`@huggingface/transformers`의 `pipeline()` 함수를 `dtype: "q8"` 옵션으로 호출한다. 모델은 INT8 양자화로 로드되어 메모리 사용량을 절반 수준으로 줄인다.

**임베딩 생성:**

```js
const output = await this._pipeline(text, { pooling: "mean", normalize: true });
```

`pooling: "mean"`으로 토큰 벡터를 평균하고 `normalize: true`로 L2 정규화한다. 결과는 `normalizeL2()`로 재정규화하여 부동소수점 오차를 보정한다.

**init in-flight 단일화 및 추론 직렬화:** `init()` 호출이 겹치면 동일한 `_initPromise`를 공유하여 파이프라인 중복 로드를 막는다. ONNX 파이프라인은 단일 인스턴스이므로 `_enqueue(job)`가 `embed`/`embedBatch` 호출을 FIFO 체인으로 직렬화한다. 개별 작업 실패는 체인 자체를 끊지 않으며 호출자에게는 원래 결과가 그대로 전달된다.

**embedBatch 배치 추론:** `embedBatch(texts)`는 배열 입력을 파이프라인에 1회 추론으로 전달한다. 출력이 `tolist()`를 지원하면 이를 사용해 텍스트별 벡터로 분리하고, 미지원 출력이면 `_chunkFlat`으로 평탄 배열을 텍스트 수만큼 균등 분할하는 폴백 경로를 탄다. `lib/memory/embedding/embedding.js`의 `generateBatchEmbeddings`는 transformers provider 사용 시 이 `embedBatch`를 `batchSize` 단위 청크로 호출한다.

**Reranker/NLIClassifier와 런타임 공유:** 세 모듈 모두 `@huggingface/transformers`를 사용하지만 각각 다른 파이프라인 태스크(`feature-extraction` / `text-ranking` / `zero-shot-classification`)로 로드한다. ONNX Runtime 인스턴스는 프로세스 내에서 공유되므로 추가 메모리 오버헤드는 minimal하다.

**메모리 예산 참고:**

| 컴포넌트 | 모델 | 크기(Q8) |
|---------|------|---------|
| LocalEmbedder (e5-small) | Xenova/multilingual-e5-small | ~150 MB |
| LocalEmbedder (e5-base) | Xenova/multilingual-e5-base | ~300 MB |
| Reranker (minilm) | Xenova/ms-marco-MiniLM-L-6-v2 | ~80 MB |
| Reranker (multilingual-small) | Horizon-Labs/multilingual-reranker-small | ~270 MB |
| Reranker (bge-m3) | onnx-community/bge-reranker-v2-m3-ONNX | ~280 MB |
| NLIClassifier | Xenova/mDeBERTa-v3-base-mnli-xnli | ~250 MB |

---

## 저장소 접근

저장소 접근은 `lib/tools/db.js`의 `getPrimaryPool`, `queryWithAgentVector`가 맡는다. `getPrimaryPool()`은 Primary 연결 풀을 반환하고, `queryWithAgentVector(agentId, sql, params, opts)`는 `SET LOCAL app.current_agent_id` 설정 후 벡터 타입을 지원하는 쿼리를 실행한다. `withTransaction(pool, fn)`은 `fn(client)` 콜백을 BEGIN/COMMIT/ROLLBACK으로 감싸 실행한다.

---

## LLM Dispatcher

`lib/llm/index.js`에서 `dispatchChain(chain, prompt, options, deps)`를 export한다.

```js
// 시그니처
export async function dispatchChain(chain, prompt, options = {}, deps = {})
```

체인은 provider 설정 배열이며, 첫 번째 provider부터 순서대로 시도하여 성공 시 결과를 반환한다. 실패(429, semaphore timeout, 오류) 시 다음 fallback provider로 이동한다.

CLI 경계는 세 층이다. `lib/llm/providers/*CliProvider.js`는 provider 계약을 구현하고, `lib/llm/runners/*.js`는 바이너리 확인과 프로세스 실행만 담당한다. `lib/gemini.js`는 형태소 분석의 LLM 경로가 쓰는 진입 모듈로 남아 있다. provider는 raw runner만 정적으로 import하고 `lib/gemini.js`의 체인 가용성 함수만 dispatcher를 지연 import한다. 구조 시험은 runner를 provider와 `lib/gemini.js` 밖에서 호출하는 경로와 모든 정적·동적 import 순환을 거부한다.

**동시성 제어:** `getSemaphore(chainKey, limit, waitMs)`로 provider별 독립 semaphore를 획득한다. chainKey는 `provider|baseUrl|model|apiKeyHash` 조합. `LLM_CONCURRENCY_WAIT_MS`(기본 30000ms) 초과 시 해당 provider 실패 처리. chain deadline은 `deps.startedAt`과 `LLM_CHAIN_TIMEOUT_MS`로 계산하며, 잔여 시간이 0 이하이면 즉시 chain 종료.

## Agent scope와 snapshot 이관

`resolveAgentScope`는 범위 해석 자체에서 peer 요청의 명시적 `_isMaster=true`를 검사하므로 CLI/임베디드 호출에도 master 계약을 적용한다. `agentId` 생략은 `default`이고, 특정 agent 요청은 해당 agent와 `default`를 선택한다. 전환 릴리즈의 legacy unbound 호환은 기본 true이며, 완화 경로 사용마다 경고와 `mcp_legacy_unbound_agent_scope_total`을 기록한다. 이관 후 false로 전환하면 일반 API key의 non-default agent 요청을 거부한다.

migration-047은 `fragment_versions`/`case_events` snapshot 컬럼만 추가한다. `migrate`의 잔량 경고를 확인하고 구 writer 종료 후 CLI backfill을 실행한다. NULL은 peer를 포함한 읽기에서 격리된다. backfill은 갱신 0건 이후 재집계하며, backfillable 또는 sourceMissing/sourceDeleted 잔량은 `SNAPSHOT_BACKFILL_INCOMPLETE`로 보고한다. 공유 정규화는 파편과 version agent snapshot을 같은 트랜잭션에서 이동한다. 롤백은 snapshot 컬럼을 삭제할 뿐 정규화를 복원하지 않는다.

구 세션은 재연결·initialize가 필요하다. bearer 없이 재사용한 구 세션에 isMaster가 없으면 도구 호출을 거부한다. `memory://stats`/`memory://topics`는 현재 default-agent 파편만 집계하며 master peer 입력 통로가 없다. `search_traces`/`reconstruct_history`도 기본 default-agent 범위를 적용한다.

## 프로세스 에러 가드

`lib/process-guards.js`의 `installProcessGuards({ proc, logError, onFatal })`가 서버 기동 시(server.js) 프로세스 전역 리스너를 설치한다.

- `unhandledRejection`: `logError`로 reason(message/stack)을 기록하고 프로세스는 유지한다. 장수 데몬에서 산발적 rejection이 전면 다운으로 번지는 것을 방지한다.
- `uncaughtException`: 기록 후 `onFatal`을 최초 1회만 호출한다. shutdown 도중 2차 예외가 발생해도 onFatal은 재호출되지 않는다(재진입 가드).

`createShutdownGuard({ deadlineMs, run, exit, logError })`는 종료 절차를 한 번만 실행하며 이후 신호는 `Shutdown already in progress` 로그만 남긴다. `deadlineMs`(`MEMENTO_SHUTDOWN_DEADLINE_MS`, 기본 60000) 안에 `run`이 끝나지 않으면 `Deadline exceeded, forcing exit`을 기록하고 종료 코드 1로 나간다. `deadlineMs`가 0이면 상한을 걸지 않는다.

server.js의 onFatal은 `gracefulShutdown("uncaughtException", { exitCode: 1 })`을 호출하고, drain이 행에 걸릴 경우를 대비해 35초 후 강제 `process.exit(1)` 타이머(unref)를 건다. `gracefulShutdown(signal, { exitCode })`는 SIGTERM/SIGINT 경로에서 exit 0, uncaught 경로에서 exit 1로 종료하여 systemd `Restart=on-failure`가 크래시에만 재시작하도록 구분한다.

## outbox 생산자와 소비자 계약

`lib/outbox`의 트랜잭션 outbox를 쓰는 모듈이 지키는 규칙이다. 설정과 운영 절차는 [configuration.md](configuration.md#outbox)에 있다.

- 생산자는 업무 변경과 같은 트랜잭션 연결로 `enqueue(client, event)`를 부른다. 첫 인자는 연결 변수 또는 `<식별자>.client`이고 풀 객체가 아니다(`tests/structure/outbox-enqueue.test.js`). 업무 변경이 없는 이벤트만 `enqueueStandalone(pool, event)`를 쓴다.
- 생산자는 자기 소비자의 스위치로 기록 여부를 정한다. 예를 들어 감사 승격 소비자가 꺼져 처리기를 등록하지 않는 설정이면 그 topic의 이벤트를 만들지 않는다.
- 작업자를 돌리는 모든 프로세스는 모든 소비자의 처리기를 등록한다. 처리기 없는 topic 판정은 작업자 프로세스마다 자기 등록 목록으로 하므로, 한 프로세스에서 빠진 topic의 미점유 행은 `MEMENTO_OUTBOX_UNHANDLED_DAYS`가 지나면 dead-letter(`no_handler`)로 옮겨질 수 있다(한 번이라도 점유된 행과, 처리기가 하나도 없는 프로세스는 판정하지 않는다). 옮겨진 행은 [configuration.md](configuration.md#outbox)의 SQL로 다시 대기로 돌린다.
- 같은 topic의 두 번째 등록은 `registerOutboxHandler(topic, handler, { onDuplicate })`로 정한다. `error`(기본)는 거부, `replace`는 새 처리기로 교체, `chain`은 앞 처리기 성공 뒤 새 처리기를 같은 이벤트로 부른다. 묶인 처리기 중 하나가 실패하면 이벤트 전체가 재시도되므로 묶인 처리기는 모두 `idempotencyKey`로 멱등이어야 하고, 재시도 상한은 두 등록 중 작은 값이다. 등록을 해제하면 앞 등록이 돌아온다(해제는 등록의 역순).
- `audit.llm.egress`(LLM 외부 전송 감사)는 기동 시 `lib/llm/egress-audit-handler.js`가 감사 로그 파일 기록 처리기를 `chain`으로 등록한다. 같은 topic의 다른 소비자(예: DB 감사 저장소)도 `chain`으로 등록해 둘 다 받는다.
- `memento_outbox_delivery_seconds`는 마지막 점유 전 전달 예정 시각부터 잰다. 재시도한 이벤트는 마지막 시도의 대기만 담기므로, 생성부터 반영까지의 지연(예: 감사 승격 지연)이 필요한 소비자는 자기 기록 시각과 `createdAt`의 차이를 따로 잰다.
- `MEMENTO_OUTBOX=off`인 동안 `enqueue`는 `null`을 돌려주고 아무것도 기록하지 않는다. 그동안 생산된 이벤트는 나중에 기록되지 않고 영구히 사라지며, 이미 대기 중인 행은 다시 켠 뒤 전달된다. 연결과 이벤트 검사 오류는 스위치와 관계없이 던진다.
- 소비자는 모듈을 불러오는 시점에 `registerOutboxHandler(topic, handler, { maxAttempts })`로 처리기를 한 번 등록한다. 같은 topic의 두 번째 등록은 `OutboxHandlerRegistrationError`다.
- 처리기는 같은 이벤트를 두 번 이상 받을 수 있다(임대 만료 뒤 재점유, 시간 초과한 처리기와 재시도의 겹침, 임대 안에 반영되지 못한 완료 기록). `event.idempotencyKey`(`topic:id`)로 멱등을 보장한다.
- 처리기는 15초 안에 끝내고 `signal`이 중단되면 하던 일을 멈춘다. 재시도해도 성공할 수 없는 입력에는 `OutboxPermanentError`를 던져 곧바로 dead-letter로 보낸다.
- 처리기는 이벤트 사이의 순서를 가정하지 않는다. 순서가 필요한 소비자(예: 단일 해시 체인)는 자기 기록 시점에 순번을 정한다.
- 응답 지연이 중요한 요청 경로의 단일 이벤트는 `enqueueAutocommit(pool, event)`로 INSERT 문장 하나(자동 커밋)에 기록할 수 있다. 문장이 곧 트랜잭션이라 돌아온 시점에 커밋되어 있고, BEGIN과 COMMIT 왕복이 없다.
- 훅 회고(topic `hook.reflect`): 생산자는 `lib/handlers/hook-handler.js`(`enqueueAutocommit`, aggregateId는 키, 클라이언트, 세션 id, 이벤트의 해시), 소비자는 `lib/hooks/hook-reflect-consumer.js`다. 소비자는 `lib/scheduler.js`가 작업자 기동 직전에 `registerHookReflectConsumer()`로 등록하고, `topic:id`가 아니라 aggregateId를 `idempotency_records`에 선점해 다른 이벤트로 들어온 같은 세션과 이벤트도 한 번만 회고한다. payload는 발췌 전체가 아니라 마지막 응답 블록을 민감 정보 규칙으로 가려 1000자로 자른 요약 후보와 메타데이터만 담는다. 요청 경로가 회고를 직접 부르지 않는다는 규칙은 `tests/structure/hook-endpoints.test.js`가 본다.

### 감사 승격(topic `audit.record`)

- 생산자: `lib/logging/audit-outbox.js`. 업무 트랜잭션 안에서는 `enqueueAudit(client, event)`(규칙 위반과 기록 오류를 던진다), 업무 변경 밖에서는 `recordAudit(event)`(독립 트랜잭션, 거부하지 않고 실패를 경고와 `memento_audit_enqueue_failed_total`로 남긴다)를 쓴다. 두 함수 모두 `MEMENTO_AUDIT_DB=off`이면 기록하지 않는다. 이 모듈은 payload 규칙(`audit-event.js`)만 정적으로 가져오고 설정, outbox, DB 모듈은 처음 기록할 때 불러온다(쓰기 관문과 도구 처리기의 정적 의존을 늘리지 않는다).
- 관리 요청은 응답이 끝날 때, 기억 도구는 처리 직후, 쓰기 관문 거부는 거부 판정 직후에 `recordAudit`로 남긴다. 업무 변경이 커밋된 뒤 독립 트랜잭션으로 기록하므로 그 사이에 프로세스가 끝나면 그 이벤트는 표에 없고 같은 시점에 쓰는 파일 감사 로그 줄만 남는다. 업무 변경과 원자적으로 남겨야 하는 새 생산자는 같은 연결로 `enqueueAudit`를 부른다.
- 소비자: `lib/logging/audit-consumer.js`. 스위치를 읽어야 하므로 모듈을 불러올 때가 아니라 스케줄러가 outbox 작업자를 시작하기 직전에 `registerAuditConsumer()`로 한 번 등록한다. 처리기는 `readAuditPayload`로 다시 검증하고(실패하면 `OutboxPermanentError`) `AuditStore.append(record, idempotencyKey)`로 표를 잠근 뒤 체인 끝에 기록한다.
- 처리기 연쇄: 같은 topic에 처리기가 여럿이면 `registerOutboxHandler(topic, handler, { onDuplicate: "chain" })`로 등록한다(기본 `error`는 두 번째 등록을 거부, `replace`는 교체). 연쇄는 앞 처리기가 성공한 뒤 뒤 처리기를 같은 이벤트로 부르고, 하나가 실패하면 이벤트 전체가 재시도되므로 묶인 처리기는 모두 멱등이어야 한다. 다른 payload 형식의 감사 topic은 `registerAuditTopic(topic, toAuditEvent)`(`lib/logging/audit-consumer.js`)로 감사 체인에 연쇄 등록한다. 외부 전송 감사 topic `audit.llm.egress`는 `registerAuditConsumer()`가 `egressAuditEvent`로 연쇄 등록하므로 같은 topic의 파일 기록 처리기와 함께 불린다.
- 보존 정리: `AuditStore.cleanup`은 기록과 같은 표 잠금 아래에서 앞부분을 지우고 같은 트랜잭션에서 보존 기준점 행(`audit.retention.prune`, `boundarySeq`, `boundaryHash`)을 체인 끝에 남긴다. 검증은 이 기준점이 남은 첫 행과 맞을 때만 앞부분 공백을 받는다.
- 관리 라우트를 더할 때는 `lib/admin/admin-route-table.js`에 라우트를 선언한다. 새 처리 모듈이면 `lib/admin/admin-handler-registry.js`에도 모듈과 핸들러를 명시적 순서로 등록한다. 레지스트리는 `admin-routes`, `admin-user-auth` 직접 처리 모듈을 제외한 라우트 표 모듈과 정확히 같아야 하며 누락·추가·중복을 기동 시 거부한다. GET이 아닌 라우트에는 감사 행위를 선언하고, 처리기는 `noteAdminAudit(res, { targetId, detail })`로 생성한 자원 id와 변경 전후 값을 덧붙인다.
