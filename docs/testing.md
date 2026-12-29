# 테스트 가이드

작성자: 최진호
작성일: 2026-04-29
수정일: 2026-10-04

---

## 개요

memento-mcp의 테스트는 네 계층으로 구성된다.

- 단위 테스트 (node:test): 외부 의존성 없이 모듈 단위 검증
- 통합 테스트: DB/Redis 연결 가능 여부를 런타임 자동 판단 또는 환경변수 활성화
- E2E 테스트(tests/e2e): PostgreSQL(pgvector)에 마이그레이션을 적용한 상태에서 도는 전단 검증. 실제 LLM CLI 검증은 `npm run test:integration:llm`(tests/integration)이 맡는다.
- DB 동시성 레인(tests/db-concurrency, `npm run test:db`): 실제 PostgreSQL에서 행 잠금 순서와 링크 일괄 생성의 정합, 온라인 색인과 재개형 백필, 중복 판정 범위, 작업 기억 행, outbox 작업자, 내보내기와 가져오기 왕복, 앵커 상한, 감사 체인, 검토 대기열, 키 수명, 관리자 계정, 훅 회고, 외부 전송 정책, 읽기 허가를 확인하는 직렬 레인. `npm test`에 포함되지 않는다.

단위 테스트 러너는 Node.js 내장 `node:test`만 사용한다. jest 의존성은 없다.

---

## 단위 테스트 실행

```bash
# 전체 단위 테스트
npm test

# 직접 실행 (MEMENTO_METRICS_DEFAULT=off 권장)
MEMENTO_METRICS_DEFAULT=off node --experimental-test-module-mocks --test \
  'tests/unit/*.test.js' \
  'tests/unit/**/*.test.js'
```

`MEMENTO_METRICS_DEFAULT=off`는 prom-client 기본 프로세스 지표(CPU, 메모리 등) 수집을 생략한다. `npm test`는 `DOTENV_CONFIG_PATH=.env.test`, `REDIS_ENABLED=false`, `CACHE_ENABLED=false`도 함께 지정한다.
단위 테스트는 DB, Redis, EMBEDDING_API_KEY 없이 실행된다.

---

## 통합 테스트 실행

```bash
# 전체 통합 테스트 + E2E (glob)
npm run test:integration

# LLM E2E만 순차 실행
npm run test:integration:llm
```

통합 테스트 상세 실행 방법과 환경변수 가드는
[tests/integration/README.md](../tests/integration/README.md)를 참조한다.

---

## npm 스크립트 요약

| 스크립트 | 실행 범위 |
|--------|---------|
| `npm test` | unit 전체와 tests/structure 구조 검사 (node:test) |
| `npm run test:coverage` | unit 전체를 커버리지와 함께 실행하고 `coverage/lcov.info`의 줄, 분기, 함수 합계를 `coverage-baseline.json`과 비교한다. 합계가 기준선에서 허용 폭(0.5%p)을 뺀 값보다 낮으면 실패한다. 로컬 72코어에서 약 40초로 `npm test`(약 35초)보다 조금 길다. 기준선보다 오른 값은 `node scripts/check-coverage.js coverage/lcov.info --write`로 올리고, 낮추는 갱신은 소유자 승인 아래 `--write --allow-decrease`로만 한다. 숫자로 읽히지 않는 lcov 값이나 기준선 필드는 통과가 아니라 종료 코드 2로 처리한다. 이 수치는 시험 실행이 적재한 파일만 센 값이며 모든 소스 파일을 센 프로젝트 전체 수치가 아니다 |
| `npm run test:integration` | 통합 + e2e (tests/integration/*.test.js + tests/e2e/*.test.js) |
| `npm run test:e2e` | e2e만 |
| `npm run test:ci` | `npm test && npm run test:integration`. 로컬 일괄 실행용 (DB 필요). CI는 아래 워크플로 작업으로 나눠 돈다 |
| `npm run test:integration:llm` | 실제 LLM CLI 통합 시험 4종 순차 실행 |
| `npm run test:e2e:local` | `scripts/run-e2e-tests.sh`로 테스트 DB를 띄운 뒤 e2e 실행 |
| `npm run test:db` | tests/db-concurrency. 마이그레이션된 PostgreSQL에서 파편 행 잠금 순서(교착 0건)와 링크 일괄 생성의 `linked_to` 정합, 감쇠와 utility 묶음 갱신(잠금 순서, 무변경 재기록, 최소 변화량), 온라인 색인 스크립트, 재개형 백필, 중복 판정 범위, 작업 기억 행, outbox 작업자, 내보내기와 가져오기 왕복, 앵커 상한, 감사 체인, 검토 대기열, 키 수명, 관리자 계정, 훅 회고, 외부 전송 정책, 읽기 허가 확인. 표 전체를 갱신하는 시험은 병렬 레인에 두지 않고 이 직렬 레인에만 둔다. 실행마다 전용 데이터베이스(`dbl_<pid>_<hex>`)를 만들어 마이그레이션하고 끝나면 지운다. 서버는 POSTGRES_* 로 지정하며 로컬 호스트, 포트 35433, 사용자 memento, 비밀번호 memento_test 가 아니면 연결 전에 거부한다(다른 일회용 서버는 `DB_LANE_SERVER_ALLOW=<host:port>`). 35433을 다른 프로세스가 쓰고 있으면 `MEMENTO_TEST_DB_PORT=<포트> docker compose -f docker-compose.test.yml up -d`로 시험 컨테이너를 다른 포트에 띄우고 `POSTGRES_PORT=<포트> DB_LANE_SERVER_ALLOW=localhost:<포트>`로 실행한다. 서버에 닿지 못하면 건너뛰지 않고 실패. `npm test`에는 포함되지 않음 |
| `npm run lint` | eslint 전체 |
| `npm run lint:ratchet` | 무처리 catch 처리기, 복잡도, 파일 길이, 직접 환경 변수 읽기의 수치를 `scripts/lint-baseline.json`과 비교한다. 기준선보다 늘면 실패하며 기준선 상향에는 `--update --allow-increase`가 필요하다 |
| `npm run audit:ci` | 런타임 의존성 audit-ci 검사 |
| `npm run lint:migrations` | migration SQL body-only 규약 검사 (MIGRATION_LINT_FROM 기준) |
| `npm run switches` | 기능 스위치의 적용 값, 기본값, 상태를 표로 출력(`scripts/switch-report.mjs`). `-- --strict`는 값이 잘못된 스위치가 있으면 종료 코드 1 |
| `npm run env-access` | `lib`, `bin`, `config`, `server.js`의 `process.env` 읽기를 구문 분석으로 찾아 startup, runtime, cli로 분류하고 `config/env-access.js` 대장과 대조한다(`scripts/env-access-report.mjs`, 시험은 `tests/structure/env-access.test.js`). `-- --strict`는 위반이 있으면 종료 코드 1로 끝난다 |
| `node scripts/import-cycles.js` | `lib`, `config`, `scripts`, `bin`, `server.js`의 상대 경로 import 순환 검사. 정적 import와 동적 import 포함 결과, 비리터럴 동적 import, 해석되지 않는 상대 경로를 따로 출력한다. 단위 시험(`import-cycles.test.js`)은 정적·동적 포함 순환 모두 0건을 요구한다 |
| `npm run release -- X.Y.Z` | 작업 트리와 HEAD의 Tests 워크플로 결과를 확인한 뒤 CHANGELOG와 버전 표기를 갱신하고 `release: X.Y.Z` 커밋과 annotated tag를 만든다. main 브랜치에서만 실행한다(`scripts/release.js`, 시험은 `release-script.test.js`) |

CI(.github/workflows/test.yml): `unit` 작업(lint, lint:ratchet, lint:migrations, test:coverage, 외부 서비스 없는 통합시험), `runtime-matrix` 작업(Node 24/26에서 모듈 적재와 키 미설정 기동 거부 종료 코드 78 확인), `e2e` 작업(pgvector/pgvector:pg15, migrate 후 test:e2e), `db-concurrency` 작업(같은 DB 구성에서 test:db, 제한 시간 10분, `continue-on-error`로 결과만 보고하고 워크플로 결론에는 반영하지 않음). 별도 워크플로 `.github/workflows/audit.yml`(push, pull_request, 매일 예약 실행에서 `audit:ci`), `.github/workflows/codeql.yml`(CodeQL 정적 분석), 로컬 임베딩 e2e는 `.github/workflows/e2e-local-embed.yml`이 맡는다.

---

## mock.module 패턴 (node:test)

node:test의 `mock.module`은 ESM 정적 import를 런타임에 가로채는 방식으로 동작한다.
hoisting 없이 `before()` 훅 안에서 등록하고, `after()`에서 `mock.restoreAll()`로 해제한다.

```js
import { before, after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mock } from "node:test";

describe("example mock.module 패턴", () => {
  before(async () => {
    await mock.module("../../lib/redis.js", {
      namedExports: {
        redisClient: { get: mock.fn(async () => null), quit: mock.fn() },
      },
    });
  });

  after(async () => {
    mock.restoreAll();
  });

  it("stub 적용 확인", async () => {
    const { redisClient } = await import("../../lib/redis.js");
    assert.equal(await redisClient.get("key"), null);
  });
});
```

`consolidator-metrics.test.js`는 prom-client를 `mock.module`로 완전 격리하여
레지스트리 충돌 없이 단위 검증한다.

---

## cleanup 표준 패턴

`lib/sessions.js`, `lib/redis.js`, `lib/tools/db.js` 등 timer·socket을 활성화하는 모듈을
import하는 단위 테스트는 `after()` 훅에서 반드시 정리해야 한다.

```js
import { after } from "node:test";
import { assertCleanShutdown } from "../_lifecycle.js";

after(async () => {
  try {
    const { disconnectRedis } = await import("../../lib/redis.js");
    await disconnectRedis();
  } catch (_) {}
  try {
    const { getPrimaryPool } = await import("../../lib/tools/db.js");
    await getPrimaryPool()?.end();
  } catch (_) {}
  await assertCleanShutdown();
});
```

이 패턴이 누락되면 Redis/Postgres 연결이 열린 채로 프로세스가 종료되지 않는다(hang).
`assertCleanShutdown()`은 `tests/unit/test-lifecycle-guard.test.js`가 동작을 검증한다.

단일 파일 실행 시 환경변수 명시:

```bash
MEMENTO_METRICS_DEFAULT=off node --experimental-test-module-mocks --test \
  tests/unit/<파일명>.test.js
```

---

## 테스트 파일 목록

### 단위 테스트 (tests/unit/) — 선택 목록

| 파일 | 검증 내용 |
|---|---|
| `embedding-worker-batch.test.js` | EmbeddingWorker._embedMany 배치화 4 시나리오 (정상/빈content/HTTP400/인덱스오류) |
| `morpheme-batch.test.js` | MorphemeIndex 배치 임베딩 + multi-row INSERT, 순서 보존, HTTP 400 격리 재시도 |
| `consistency-gate.test.js` | Consistency Gate SQL 조건 생성 검증 (morpheme_indexed, morphemeOnly, keyId 조합) |
| `session-linker-batch.test.js` | SessionLinker createLinks 배치 호출, sortedKey 오름차순, cycle 격리, fallback |
| `consolidator-metrics.test.js` | prom-client mock.module 격리, MemoryConsolidator 메트릭 카운터 증감 |
| `recall-final-ranking.test.js` | computeRecallScore rerankerScore/fallback 분기 정렬 |
| `lexical-match-score.test.js` | lexicalMatchScore log 스케일 정규화 및 포화 |
| `server-time-meta.test.js` | serverTimeMeta() 4 필드 (iso, epoch_ms, display_kst, timezone) |
| `proactive-recall-gate.test.js` | ProactiveRecall workspace·caseIdPolicy 3-값 gate |
| `auto-link-session-gate.test.js` | autoLinkSessionFragments schema-fit 1:1 매칭 + linkSuggestions |
| `consolidator-schema-fit-gate.test.js` | evaluateSchemaFitGate SQL 조건 3종 |
| `reflect-meta-link-suggestions.test.js` | tool_reflect 응답 _meta.link_suggestions 구조 |
| `link-suggestion-quality.test.js` | reflect 연결 제안의 최소 겹침, 동점, 격차, 그룹 범위, 그룹당 상한, 점수 산식 |
| `reflect-session-reingest.test.js` | 반복 reflect 시 저장된 세션 파편 재저장 없음, WM error 해결 상태, 세션 그룹 workspace 보존 |
| `health-live-ready.test.js` | `probeWithDeadline`, `/health/live`, `/health/ready` 처리기 응답 |
| `watchdog-script.test.js` | `memento-watchdog.sh` 재시작 판정(생존 확인, 시작 유예, 지수 간격, 잠금, 상태 파일). 응답을 고정한 로컬 HTTP 서버와 재시작 명령 대체로 확인 |
| `shutdown-guard.test.js` | `createShutdownGuard`의 1회 실행, 이후 신호 무시, 종료 상한 |
| `config-env-parse.test.js` | `envInt`, `envFloat`, `envBool`, `envEnum` 파싱과 모듈 적재 시점, 호출 시점의 값 검사 |
| `id-ordered-update.test.js` | `idOrderedUpdate.js`의 id 오름차순 묶음 갱신과 최소 변화량 계산 |
| `gc-chunk-loop.test.js` | 만료 삭제 청크 반복이 시간 예산, 주기당 상한, 후보 소진, 청크 실패에서 멈춤(가짜 시계) |
| `gc-expired-delete.test.js` | `FragmentGC.deleteExpired`의 청크 크기와 잠금 대기 상한, 스위치 off의 50건, 청크 실패 처리, 적체 게이지(대역 DB) |
| `gc-single-implementation.test.js` | 만료 후보 SQL과 삭제 메서드가 `FragmentGC` 한 곳에만 있음 |
| `gc-throughput-config.test.js` | `MEMENTO_GC_MAX_DELETE_PER_CYCLE`, `MEMENTO_GC_TIME_BUDGET_MS`, `MEMENTO_GC_THROUGHPUT`의 기본값, 허용 범위, 기동 시 설정 문제 기록 |
| `release-script.test.js` | `scripts/release.js`의 문서 변환 함수와 임시 git 저장소 위의 전체 절차 |
| `check-coverage.test.js` | 커버리지 하한 점검 함수(허용 폭, 기준선 갱신, 입력 오류 종료 코드) |
| `lint-ratchet.test.js` | `scripts/lint-ratchet.js`의 기준선 비교 로직 |
| `eslint-no-silent-catch.test.js` | `scripts/eslint-rules/no-silent-catch.js` 규칙 |
| `import-cycles.test.js` | 정적·동적 포함 import 순환 0건, 비리터럴 동적 import와 해석되지 않는 상대 경로 0건 |
| `llm-runner-boundary.test.js` | CLI 호환 shim의 공개 export와 provider→raw runner 경계 |
| `contradiction-audit-dependency.test.js` | 모순 해소 감사 콜백 주입, 실패 격리, 미주입 no-op |
| `admin-handler-registry.test.js` | 관리자 라우트 모듈 집합 정합성, 중복·누락 거부, 감사/내보내기 디스패치 순서 |
| `monitoring-doc-structure.test.js` | `docs/operations/monitoring.md` 규칙이 참조하는 지표 이름과 라벨이 등록된 지표와 일치하는지 |
| `ci-workflow-layout.test.js` | 의존성 감사가 별도 워크플로에서 돌고 예약 실행을 가지는지 |
| `db-lane-guard.test.js` | DB 동시성 레인의 실행 허용 조건(로컬 시험 서버, 전용 데이터베이스 이름 형식)을 DB 없이 확인 |

### 통합 테스트 (tests/integration/)

| 파일 | 전제 조건 |
|---|---|
| `db-pool-isolation.test.js` | DB 없는 환경: Pool 구조 케이스 실행, application_name SELECT skip |
| `session-linker-deadlock.test.js` | DATABASE_URL 필수. 미설정 시 전체 skip |
| `reflect-large-payload.test.js` | DB/Redis/API키 불필요. 항상 실행 가능 |

`reflect-large-payload.test.js`는 모든 의존성을 stub으로 격리하므로 CI `unit` 작업의
외부 서비스 없는 통합시험 단계에서 실행된다. `npm test`는 tests/unit만 실행한다.

### DB 동시성 시험 (tests/db-concurrency/)

| 파일 | 검증 내용 |
|---|---|
| `lock-order.test.js` | 접근 기록 갱신, 연결 파편 접근 기록, 임베딩 일괄 갱신, 링크 일괄 생성을 겹쳐 실행해도 교착(SQLSTATE 40P01)이 나지 않음 |
| `linked-to-pairs.test.js` | 링크 일괄 생성 후 각 파편의 `linked_to`가 자기 쌍의 상대 id만 담고, 이미 있던 값은 중복 없이 유지됨 |
| `score-update-lock-order.test.js` | `decayImportance`, `_updateUtilityScores`, `FragmentWriter.delete`의 `linked_to` 정리가 id 순 거래와 교착하지 않고, 묶음 감쇠의 행별 결과가 같은 기준 시각의 단일 계산과 같음 |
| `score-update-noop.test.js` | 값이 바뀌지 않는 행을 두 번째 실행에서 다시 쓰지 않음(xmin 불변) |
| `semantic-dedup-skip.test.js` | 의미 중복 검사가 벡터만 바뀐 묶음을 다시 검사하고, `MEMENTO_DEDUP_SKIP_UNCHANGED`를 켠 결과와 끈 결과가 같음 |
| `split-candidates.test.js` | 긴 파편 분할의 선별 몫, 실패 사유별 대기, 실패 횟수, 본문 수정 뒤 기록 삭제 |
| `score-update-min-delta.test.js` | `MEMENTO_DECAY_MIN_DELTA`, `MEMENTO_UTILITY_MIN_DELTA` 적용 |
| `tuple-lock-cycle.test.js` | id 순으로 여러 행을 잠그는 쓰기 경로가 오래된 스냅숏의 키 공유 잠금이 걸린 행 버전에서도 다른 id 순 잠금 트랜잭션과 교착하지 않음(세션 순서 고정) |
| `writer-mix.test.js` | 접근 기록, 임베딩 저장, 링크 생성, forget, 감쇠, TTL 전환, 앵커 승격과 외래키 검사를 일으키는 링크 삽입을 겹쳐 실행해 서버 교착 집계, 40P01, 잠금 충돌 재시도 지표가 모두 0. 회차 수는 `DB_LANE_ROUNDS`(기본 10) |
| `online-index.test.js` | `scripts/ops/online-index.mjs`의 색인 생성, 재실행 건너뜀, 무효 색인 재구성, 잠금 대기 초과 뒤 재시도와 소진, 디스크 여유 거부, 확인 플래그 없는 실행 거부 |
| `resumable-backfill.test.js` | 재개형 백필의 watermark 이어하기와 행 단위 오류 기록, 행 단위가 아닌 오류의 전파 |
| `lexical-channel.test.js` | 마이그레이션 053이 열만 더함, tsquery 생성기 이스케이프 표의 실제 `to_tsquery` 해석, remember, amend, batch_remember의 `content_tokens` 기록, 어휘 검색의 키와 workspace 범위, NULL 행 제외, 무효 색인 비참여, 백필 스크립트 미리보기와 실행, 중단 뒤 이어하기, 읽은 뒤 본문이 바뀐 행 보존 |
| `link-contract.test.js` | 사이클 검사의 탐색 기준, unlink로 지운 링크의 복구 규칙, 보호 관계 등급, unlink의 권한과 dryRun, 병합과 가져오기의 지운 행 처리, 활성 링크 수 |
| `dedup-scope.test.js` | 세 색인 상태에서 insert, amend, batch_remember의 판정, 실행 중 색인 제거(42P10), 무효 상태로 남은 키 범위 색인, 마무리 스크립트, workspace 정규화, reflect workspace 백필의 같은 본문 제외 |
| `gc-throughput.test.js` | 만료 삭제의 주기당 상한, 청크 반복, 스위치 off의 50건, 보호 대상 보존, 작업 기억 행 정리, 청크 잠금 대기 상한, 적체 게이지 |
| `working-memory-rows.test.js` | 작업 기억 행의 기록, 조회, 보관 시간 만료, 보관량 제거, 세션 격리, 조회 대상 제외 |
| `working-memory-exclusion.test.js` | 기억을 보여 주거나 세는 경로가 작업 기억 행을 빼고 일반 파편과 닫힌 파편은 그대로 보임 |
| `outbox-worker.test.js` | outbox 기록의 트랜잭션 원자성, 두 작업자 동시 점유에서 이벤트마다 한 번 처리, 임대 만료 재점유, 재시도와 dead-letter, 반납, 보존 정리의 묶음 상한 |
| `anchor-permission.test.js` | 키 권한과 살아 있는 앵커 수 조회, 권한 변경 전후 값 반환, 부여 스크립트의 dry-run과 `--apply` |
| `anchor-quota-concurrency.test.js` | 상한 3의 키에 앵커 지정을 동시에 보내도 살아 있는 앵커가 3을 넘지 않음(단건, amend, 일괄 저장, warn과 enforce) |
| `anchor-quota-mixed.test.js` | 앵커 상한 잠금과 다른 쓰기 경로를 섞은 동시 실행에서 교착(40P01) 0건과 상한 유지 |
| `audit-events.test.js` | 감사 이벤트가 outbox를 거쳐 단일 해시 체인으로 승격됨. 롤백, 두 작업자 동시 기록, 재전달 멱등, 변조와 삭제 검출, 보존 정리가 마지막 행을 남김 |
| `egress-policy.test.js` | `api_keys.egress_policy` 편집과 조회 왕복, 열이 없는 설치의 조회, 외부 전송 감사 이벤트가 본문 없이 남고 기본 처리기가 감사 로그 줄을 남김 |
| `forget-cascade.test.js` | forget이 지운 파편을 출처로 한 사례 요약과 서버 기록 모순 해소 파편이 남지 않음, 키 범위 밖 대상은 건드리지 않음, 고아 요약 정리 스크립트 |
| `hook-reflect.test.js` | 훅 처리기가 기록한 회고 이벤트를 두 작업자가 처리해도 같은 키, 세션, 이벤트의 reflect가 한 번만 일어남 |
| `key-lifecycle.test.js` | 해시 이관 전후 인증 결과 동일, 이관 스크립트의 정합 확인과 재실행 안전, 회전과 폐기 |
| `provenance.test.js` | migration-057의 열과 제약, 쓰기 경로의 출처 열 기록, context 주입 제외, 출처 열 조회 |
| `review-queue.test.js` | 검토 대기 기록, recall 가시성, 앵커 승격 제외, 승인과 거절과 멱등 재요청, 동시 결정, 30일 자동 거절, 대량 행에서 실행 계획 |
| `admin-users.test.js` | 부트스트랩 경쟁, 마지막 owner 경쟁, 세션 폐기 연쇄, TOTP 단계와 복구 코드의 한 번 사용 |
| `admin-scope-filter.test.js` | 관리 질의의 workspace 범위 술어(owner는 전체, 바인딩은 그 workspace, 판정 없음은 빈 결과) |
| `workspace-read-authz.test.js` | `recall`, `context`, `resources/read`의 workspace 허가(warn은 통과와 계수, enforce는 -32001) |
| `import-export-roundtrip.test.js` | 시드한 데이터베이스에서 내보낸 JSONL을 두 번째 빈 데이터베이스로 가져와 행 수, `content_hash` 집합, 열 값, 링크, 이력, 집계가 시험이 계산한 값과 같음. 보통 가져오기의 변환과 거부, 되살리기, 재가져오기의 duplicates, 대상 키, dryRun, 관리 API 경로 |

`_guard.js`와 `_harness.js`는 시험이 아니라 허용 조건 검사와 전용 데이터베이스 준비·삭제를 맡는 도우미다.

---

## 검색 품질 측정

### 골드셋 회귀

`tests/fixtures/recall-goldset.jsonl`(저장문과 패러프레이즈 질의 100쌍)을 적재하고 질의해 Recall@k, MRR, 지연을 낸다. 옵션은 [CLI 문서](cli.md#benchmark)에 있다.

```bash
node bin/memento.js benchmark --repeat 3                                       # isolated: 골드셋 파편만 후보
node bin/memento.js benchmark --key-scope corpus --repeat 3                     # corpus: 기존 파편과 경쟁
node bin/memento.js benchmark --baseline scripts/baseline-recall.json           # 기준선 비교
node bin/memento.js benchmark --goldset tests/fixtures/recall-goldset-heldout.jsonl  # 보정에 쓰지 않는 평가 자료
```

- 회귀 판정은 isolated 모드와 기준선 비교로 한다. isolated는 회차마다 결과가 같다. corpus는 데이터가 바뀌면 함께 흔들린다.
- 허용 하락폭은 Recall과 MRR 2pp, p95 지연 15%다. `--isolation-probe` 위반은 한 건이라도 퇴행이다.
- 적재와 삭제를 하므로 일회용 DB나 스테이징 DB에서만 실행한다. 시작할 때 대상 host, port, database를 표준 에러에 출력한다.

기준선 갱신:

```bash
export DATABASE_URL=postgresql://<user>:<password>@<host>:<port>/<throwaway_db>
export EMBEDDING_PROVIDER=transformers EMBEDDING_MODEL=Xenova/multilingual-e5-small EMBEDDING_DIMENSIONS=384
npm run migrate
node scripts/post-migrate-flexible-embedding-dims.js
EMBEDDING_ENABLED=true node bin/memento.js benchmark --repeat 3 --save-baseline scripts/baseline-recall.json
```

isolated 모드는 `api_keys`에 `benchmark-harness-key`(상태 `inactive`) 행을 만든다. 지울 때는 그 키를 참조하는 파편이 없는지 확인한 뒤 `DELETE FROM agent_memory.api_keys WHERE id = 'benchmark-harness-key' AND status = 'inactive';`를 실행한다.

### 평가 세트 v2

`scripts/measure/recall-metrics.mjs`는 `tests/fixtures/recall-eval-v2`의 질의를 대상 DB에 실행해 R@1/5/10, MRR, 토큰 예산 내 nDCG, 지연을 JSON으로 낸다. 정답은 대상 DB에 있는 파편 id와 관련도 등급이다. 세트 형식은 `tests/fixtures/recall-eval-v2/README.md`에 있다.

```bash
node scripts/measure/recall-metrics.mjs --target localhost:35433/<복구본_DB> --out run-a.json
node scripts/measure/recall-metrics.mjs --compare run-a.json run-b.json --out compare.json
```

- `--target`은 일회용 시험 서버여야 하며, 아니면 접속 전에 종료 코드 3으로 거부한다. recall이 접근 기록을 남기므로 실행마다 새 복구본에서 시작한다.
- 비교는 질의별 짝지은 부트스트랩 95% 구간으로 하고, 구간이 0을 제외할 때만 차이로 본다. 짝지은 질의가 `--min-n`(기본 10) 미만인 묶음은 결론으로 쓰지 않는다.

### context 주석 토큰

`scripts/measure/context-annotation-tokens.mjs`는 `MEMENTO_CONTEXT_ANNOTATE`를 켰을 때 context 주입 줄과 recall `format:"pack"`이 늘리는 토큰을 DB 없이 잰다.

```bash
node scripts/measure/context-annotation-tokens.mjs
node scripts/measure/context-annotation-tokens.mjs --fragments <내보내기.jsonl> --out annotate-tokens.json
```

---

## 전체 테스트 현황

- 시험 파일: 742개(tests/unit 654, 그중 tests/unit/symbolic 9, tests/structure 20, tests/integration 17, tests/e2e 5, tests/db-concurrency 46).
- 단위 테스트: node:test 단일 러너. DB·Redis·EMBEDDING_API_KEY 불필요. 마지막 실행 기준 8031개 테스트(통과 8030, 건너뜀 1, 실패 0, tests/structure 포함).
- 통합 테스트: DB/Redis 환경에서 전체 통과
- E2E: PostgreSQL 환경에서 전체 통과(CI e2e 작업). LLM CLI 검증은 CLI 인증 환경에서 `npm run test:integration:llm`으로 수행
- DB 동시성 레인: PostgreSQL 환경에서 `npm run test:db`로 실행. CI에서는 결과만 보고한다.
