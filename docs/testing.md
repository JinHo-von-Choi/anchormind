# 테스트

시험은 Node.js에 들어 있는 `node:test`로 실행한다. 단위 시험은 DB나 API 키 없이 돌아가므로 저장소를 받은 뒤 바로 실행할 수 있다.

```bash
npm install
npm test
```

## 무엇을 언제 돌리나

코드를 바꿨으면 `npm test`, `npm run lint`, `npm run lint:ratchet`은 항상 돌린다. 나머지는 바꾼 곳에 맞춰 고른다.

| 바꾼 것 | 돌릴 것 |
|-|-|
| 저장, 검색, `context`의 흐름 | `npm run test:e2e` |
| SQL, 잠금, 트랜잭션, 배경 작업 | `npm run test:db` |
| 마이그레이션 | `npm run lint:migrations`, `npm run test:db` |
| LLM 제공자나 CLI 호출 | `npm run test:integration:llm` |
| 검색 순위, 유사도 기준, 임베딩 모델 | [검색 품질 측정](#검색-품질-측정) |
| 환경 변수 | `npm run env-access -- --strict`, `npm run switches -- --strict` |
| 모듈 사이의 import | `node scripts/import-cycles.js` |
| Rust 토크나이저 | `npm run build:native` 뒤 `tests/unit/native-tokenizers.test.js` |

| 폴더 | 확인하는 것 | 필요한 것 |
|-|-|-|
| `tests/unit` | 모듈 하나의 동작. 바깥 의존성은 가짜로 바꾼다 | 없음 |
| `tests/structure` | 소스를 읽어 구조 규칙을 확인한다. 예를 들어 권한 표에 없는 관리 경로나 필터를 빠뜨린 질의를 찾는다 | 없음 |
| `tests/integration` | 여러 모듈이나 실제 LLM, 임베딩 모델을 함께 쓸 때의 동작 | 시험마다 다르다 |
| `tests/e2e` | 마이그레이션한 DB에서 저장부터 검색까지 | PostgreSQL |
| `tests/db-concurrency` | 동시에 실행할 때의 교착과 정합성, 백필, 내보내기와 가져오기 | PostgreSQL |
| `tests/fixtures` | 시험과 측정에 쓰는 자료 | |

## 단위 시험

파일 하나만 돌릴 때도 `npm test`와 같은 환경 변수를 준다. 빠뜨리면 운영 `.env`를 읽거나 지표 수집 타이머 때문에 시험이 끝나지 않을 수 있다.

```bash
DOTENV_CONFIG_PATH=.env.test MEMENTO_METRICS_DEFAULT=off REDIS_ENABLED=false CACHE_ENABLED=false \
  node --experimental-test-module-mocks --test tests/unit/<파일>.test.js
```

새 시험은 `tests/unit/<모듈 이름>.test.js`에 만든다. 소스를 읽어 규칙만 확인하는 시험은 `tests/structure`에 둔다.

### 모듈을 가짜로 바꾸기

`mock.module`은 그 뒤에 불러오는 모듈부터 적용된다. 그래서 `before`에서 먼저 등록하고, 시험할 모듈은 그다음에 `import()`로 불러온다.

```js
import { before, after, it, mock } from "node:test";
import assert from "node:assert/strict";

before(async () => {
  await mock.module("../../lib/redis.js", {
    namedExports: { redisClient: { get: mock.fn(async () => null) } }
  });
});

after(() => mock.restoreAll());

it("캐시에 없으면 null을 돌려준다", async () => {
  const { redisClient } = await import("../../lib/redis.js");
  assert.equal(await redisClient.get("key"), null);
});
```

### 연결과 타이머 정리하기

`lib/redis.js`, `lib/sessions.js`, `lib/tools/db.js`처럼 연결이나 타이머를 만드는 모듈을 불러오면 시험이 끝난 뒤 정리한다. 정리하지 않으면 프로세스가 끝나지 않고 `Promise resolution is still pending`이 나온다. 다른 모듈을 거쳐 불러온 경우도 마찬가지다.

```js
import { after } from "node:test";
import { teardownTestResources, assertCleanShutdown } from "../_lifecycle.js";

after(async () => {
  await teardownTestResources();   // Redis와 PostgreSQL 연결을 닫는다
  await assertCleanShutdown();     // 남은 연결이나 타이머가 있으면 시험이 실패한다
});
```

외부 연결을 많이 쓰는 통합 시험에서는 `assertCleanShutdown({ ignoreNames: ["TLSSocket"], ignoreRequests: true })`처럼 무시할 항목을 정한다.

## 시험 DB

`docker-compose.test.yml`은 pgvector가 든 PostgreSQL을 포트 35433에 띄운다. 접속 값은 저장소의 `.env.test`에 있다.

```bash
docker compose -f docker-compose.test.yml up -d
docker compose -f docker-compose.test.yml exec postgres-test \
  psql -U memento -d memento_test -c "CREATE EXTENSION IF NOT EXISTS vector"
DOTENV_CONFIG_PATH=.env.test npm run migrate
npm run test:e2e
```

`npm run test:e2e:local`은 전용 컨테이너를 따로 띄워 마이그레이션과 E2E 시험을 한 번에 실행하고 컨테이너를 지운다. 포트 35433을 다른 프로그램이 쓰고 있으면 `MEMENTO_TEST_DB_PORT=35533 npm run test:e2e:local`처럼 바꾼다.

### test:db

실행할 때마다 `dbl_`로 시작하는 DB를 만들어 마이그레이션하고 끝나면 지운다. DB를 만들고 지우므로 운영 서버에 붙지 않도록 로컬 호스트의 포트 35433, 사용자 `memento`, 비밀번호 `memento_test`가 아니면 거부한다. 서버에 닿지 못하면 건너뛰지 않고 실패한다.

35433을 다른 프로그램이 쓰고 있으면 포트를 바꾼다.

```bash
MEMENTO_TEST_DB_PORT=35533 docker compose -f docker-compose.test.yml up -d
POSTGRES_PORT=35533 DB_LANE_SERVER_ALLOW=localhost:35533 npm run test:db
```

동시 실행 시험의 반복 횟수는 `DB_LANE_ROUNDS`로 늘린다. 표 전체를 갱신하는 시험이 있어 파일을 하나씩 차례로 실행한다.

## 통합 시험

`npm run test:integration`은 `tests/integration`과 `tests/e2e`를 함께 돌린다. 외부 서비스가 필요한 시험은 아래 환경 변수를 줘야 실행되고 없으면 건너뛴다.

`E2E_`로 시작하는 변수는 기본이 꺼짐이고 값이 `1`일 때만 켜진다. 실제 LLM을 부르거나 실행 중인 서버에 접속하는 시험이라 따로 켜게 했다.

| 변수 | 켜지는 시험 | 확인하는 것 | 필요한 것 |
|-|-|-|-|
| `E2E_LLM_CLI` | `llm-cli-smoke` | gemini, codex, copilot CLI가 설치되어 있고 JSON으로 답하는지 | 세 CLI의 설치와 로그인 |
| `E2E_LLM_TIMEOUT` | `llm-timeout` | 제공자마다 응답에 걸리는 시간과 시간 제한을 넘겼을 때 중단하는지 | gemini, codex, copilot CLI나 Ollama. 없는 제공자는 건너뛴다 |
| `E2E_LLM_CHAIN` | `llm-chain-real` | 첫 제공자를 쓸 수 없을 때 다음 제공자로 넘어가는지 | gemini CLI 로그인. `LLM_PRIMARY`와 `LLM_FALLBACKS`는 시험이 정한다 |
| `E2E_MORPHEME` | `morpheme-llm-real` | 실제 LLM으로 한국어와 영어 문장을 형태소로 나누는지 | `LLM_PRIMARY`, `LLM_FALLBACKS`, PostgreSQL |
| `E2E_SESSION_REUSE` | `session-token-reuse` | 같은 키로 다시 연결하면 기존 세션을 돌려주는지 | 실행 중인 서버(`PORT`, 기본 57332), `MEMENTO_ACCESS_KEY`, `REDIS_ENABLED=true` |
| `E2E_LOCAL_EMBED` | `local-embedding` | 로컬 임베딩 모델이 벡터를 만드는지 | 처음 실행할 때 모델을 내려받을 네트워크 |
| `DATABASE_URL` | `session-linker-deadlock`, `toctou-remember-concurrency`, `semantic-threshold-equivalence` | 동시에 저장할 때의 교착과 중복, 유사도 검색 결과 | 마이그레이션한 시험 DB |

`llm-timeout`이 부를 Ollama는 `OLLAMA_BASE_URL`(기본 `http://localhost:11434`)과 `OLLAMA_MODEL`(기본 `glm-5.1:cloud`)로 정한다. `semantic-threshold-equivalence`의 데이터 크기는 `EQ_ROWS`(기본 20000)와 `EQ_QUERIES`(기본 300)로 정한다.

파일 하나만 돌릴 때는 `DOTENV_CONFIG_PATH=.env.test`를 함께 준다. `DATABASE_URL`만 주면 저장소의 `.env`에 있는 `POSTGRES_*`로 접속하는 코드가 있어 운영 DB에 시험 데이터가 들어갈 수 있다.

```bash
DOTENV_CONFIG_PATH=.env.test MEMENTO_METRICS_DEFAULT=off \
  DATABASE_URL=postgresql://memento:memento_test@localhost:35433/memento_test \
  node --experimental-test-module-mocks --test tests/integration/session-linker-deadlock.test.js
```

### LLM 시험

LLM 시험 네 개는 `npm run test:integration:llm`으로 실행한다. 이 명령은 `.env.test`가 아니라 `.env`의 LLM 설정과 DB를 쓴다. `.env`가 운영 DB를 가리키면 시험용 설정 파일을 만들어 `DOTENV_CONFIG_PATH`로 지정한다.

```bash
E2E_LLM_CLI=1 E2E_LLM_TIMEOUT=1 E2E_LLM_CHAIN=1 E2E_MORPHEME=1 npm run test:integration:llm
```

여러 파일을 동시에 돌리면 CLI가 같은 설정 파일을 잠그거나 요청 한도를 넘어 실패한다. 직접 실행할 때도 `--test-concurrency=1`을 준다.

| 증상 | 할 일 |
|-|-|
| 로그인 오류로 실패한다 | CLI마다 한 번씩 직접 로그인한다. `llm-cli-smoke`는 설치하지 않았거나 로그인하지 않은 CLI를 실패로 센다 |
| `circuit breaker open` | 앞선 실패로 제공자가 잠시 차단된 것이다. 시험용 Redis에서 `llm:cb:`로 시작하는 키를 지운다 |
| 시간 초과 | 처음 부르는 CLI는 응답이 느리다. 한 번 더 실행한다 |

제공자 설정은 [LLM 제공자](operations/llm-providers.md)에 있다.

## 정적 검사와 커버리지

| 명령 | 확인하는 것 |
|-|-|
| `npm run lint` | ESLint 규칙 |
| `npm run lint:ratchet` | 처리하지 않은 `catch`, 복잡도, 파일 길이, 환경 변수 직접 읽기가 `scripts/lint-baseline.json`보다 늘지 않았는지 |
| `npm run lint:migrations` | 마이그레이션 SQL의 작성 규칙. `MIGRATION_LINT_FROM=<번호>`로 그 번호부터만 검사한다 |
| `npm run test:coverage` | 단위 시험을 돌리고 줄, 분기, 함수 커버리지를 `coverage-baseline.json`과 비교한다. 0.5%p 넘게 낮아지면 실패한다 |
| `npm run env-access` | `process.env`를 읽는 곳이 `config/env-access.js`에 등록됐는지. `-- --strict`를 주면 위반이 있을 때 종료 코드 1 |
| `npm run switches` | 기능 스위치의 현재 값. `-- --strict`를 주면 잘못된 값이 있을 때 종료 코드 1 |
| `node scripts/import-cycles.js` | 서로를 가져오는 순환 import. 하나라도 있으면 단위 시험이 실패한다 |
| `npm run audit:ci` | 런타임 의존성의 알려진 취약점 |

`lint:ratchet`의 수치가 줄었으면 `node scripts/lint-ratchet.js --update`로, 커버리지가 올랐으면 `node scripts/check-coverage.js coverage/lcov.info --write`로 기준선을 맞춘다. 기준을 느슨하게 바꾸는 `--allow-increase`와 `--allow-decrease`는 관리자와 합의한 뒤에만 쓴다. 커버리지는 시험이 불러온 파일만 센 값이다.

## CI

`main`과 `feat/**`에 푸시하거나 `main`으로 PR을 열면 `.github/workflows/test.yml`이 돈다.

| 작업 | 하는 일 |
|-|-|
| `unit` | lint, 커버리지를 포함한 단위 시험, 외부 서비스 없이 도는 통합 시험 |
| `runtime-matrix` | Node 24와 26에서 모듈을 불러오고, 키 없이 기동하면 거부하는지 확인 |
| `native-tokenizers` | Node 26과 Alpine 이미지에서 Rust 토크나이저 실행 |
| `e2e` | PostgreSQL에서 `npm run test:e2e` |
| `db-correctness` | 저장, 수정, 삭제가 겹칠 때 데이터가 어긋나지 않는지. `MEMENTO_REQUIRE_TEST_DB=true`로 DB가 없으면 실패한다 |
| `db-concurrency` | `npm run test:db`. 결과만 보여 주고 실패해도 막지 않는다 |

`audit.yml`은 의존성을, `codeql.yml`은 소스를 검사한다. `e2e-local-embed.yml`은 매주 실제 로컬 임베딩 모델로 시험한다.

`npm run test:ci`는 `npm test`와 `npm run test:integration`을 이어서 실행한다.

## 검색 품질 측정

순위 가중치, 유사도 기준, 임베딩 모델처럼 검색 결과를 바꾸는 변경은 앞뒤로 재서 나빠지지 않았는지 확인한다.

### 골드셋으로 비교하기

`benchmark`는 답이 정해진 질문 100개로 `recall`을 부르고, 정답이 몇 번째에 나오는지 잰다. 옵션은 [CLI 문서](cli.md#benchmark)에 있다.

데이터를 저장하고 지우므로 운영 DB가 아닌 일회용 DB에서 실행한다. 접속 대상은 `POSTGRES_*`로 정해지고 `DATABASE_URL`만 바꾸면 적용되지 않는다. 일회용 DB의 `POSTGRES_*`와 임베딩 설정을 적은 파일을 만들어 `DOTENV_CONFIG_PATH`로 지정한다. 실행을 시작하면 대상 DB가 먼저 출력된다.

```bash
export DOTENV_CONFIG_PATH=<일회용 DB 설정 파일>
node bin/memento.js benchmark --repeat 3
node bin/memento.js benchmark --baseline scripts/baseline-recall.json
node bin/memento.js benchmark --goldset tests/fixtures/recall-goldset-heldout.jsonl
```

기준선보다 Recall@1, @5, @10이나 MRR이 2%p 넘게 떨어지거나 p95 지연이 15% 넘게 늘면 종료 코드 2로 끝난다. 데이터를 새로 넣을 때마다 1%p 안팎은 흔들리므로 그보다 넓게 잡은 값이다.

| 골드셋(`tests/fixtures/`) | 내용 |
|-|-|
| `recall-goldset.jsonl` | 기본. 저장한 문장과 그것을 다른 말로 묻는 질문 |
| `recall-goldset-heldout.jsonl` | 긴 대화, 영어와 식별자가 섞인 질문, 답이 없는 질문. 가중치를 이 자료에 맞추지 않고 확인용으로만 쓴다 |
| `recall-goldset-temporal.jsonl` | 같은 주제의 다른 시점 기록 사이에서 날짜로 찾는 질문 |
| `action-goldset.jsonl` | `--mode action`용. 여러 번 바뀐 설정의 최신 값을 찾는 질문 |

결과에서 볼 값은 다음과 같다.

| 항목 | 뜻 |
|-|-|
| `offline_recall_at_1`, `_5`, `_10` | 정답이 그 순위 안에 든 비율 |
| `offline_mrr` | 정답 순위의 역수 평균. 1에 가까울수록 정답이 위에 나온다 |
| `miss_stages` | 놓친 이유. `candidate`는 후보에 없었고, `ranking`은 순위에서 밀렸고, `budget`은 토큰 예산에서 잘렸다 |
| `answered_as_partial` | 정답이 5위 안에 있는데 `evidence.status`가 `partial`로 나온 질문 수 |
| `unanswerable` | 답이 없는 질문인데 `supported`로 나온 수 |
| `isolation.violations` | `--isolation-probe`를 줬을 때 다른 키의 파편이 섞인 수. 0이어야 한다 |

`isolated`(기본)는 골드셋끼리만 비교해 매번 같은 결과가 나오므로 변경 전후 비교에 쓴다. `corpus`는 DB의 다른 파편과도 경쟁시켜 실제 사용에 가깝지만 데이터에 따라 결과가 달라진다.

처음 실행하면 `api_keys`에 비활성 키 `benchmark-harness-key`(`--mode action`은 `action-benchmark-key`)가 생긴다.

### 기준선 다시 만들기

임베딩 모델이 다르면 유사도 값의 범위도 달라져 비교할 수 없다. 모델을 바꾸면 두 기준선을 모두 다시 만든다. 저장소의 기준선은 `EMBEDDING_PROVIDER=transformers`, `EMBEDDING_MODEL=Xenova/multilingual-e5-small`, `EMBEDDING_DIMENSIONS=384`로 만들었다.

```bash
export DOTENV_CONFIG_PATH=<일회용 DB 설정 파일>
npm run migrate
node scripts/post-migrate-flexible-embedding-dims.js
node bin/memento.js benchmark --repeat 3 --save-baseline scripts/baseline-recall.json

node scripts/build-locomo-goldset.js --out /tmp/locomo.jsonl --conversations 2
node bin/memento.js benchmark --goldset /tmp/locomo.jsonl --no-cleanup
node bin/memento.js benchmark --key-scope corpus --save-baseline scripts/baseline-recall-corpus.json
```

`build-locomo-goldset.js`는 공개 대화 자료 LoCoMo를 내려받아 골드셋으로 바꾼다. 비영리 라이선스(CC BY-NC 4.0) 자료이므로 만든 파일을 커밋하지 않는다. 이미 받은 파일은 `--source <파일>`로 준다.

### 골드셋 항목 쓰기

한 줄에 항목 하나를 JSON으로 쓴다.

| 필드 | 설명 |
|-|-|
| `id` | 항목 이름 |
| `store`, `query` | 저장할 문장과 그것을 찾는 질문 |
| `expected` | `store` 대신 쓴다. 정답인 다른 항목의 `id` 목록이고, 빈 배열이면 답이 없는 질문이다 |
| `query_class` | 질문 종류. 결과를 종류별로 나눠 보여 준다 |
| `mention_days_ago` | 며칠 전에 저장한 것으로 할지 |
| `distractor` | `true`면 질문 없이 저장만 해서 경쟁시킨다 |
| `time_range` | `recall`의 `timeRange`로 넘긴다 |

`--mode action`의 항목은 `id`, `arg`, `query`, `template`, `updates`, `keywords`로 쓴다. `template`의 `{v}` 자리에 `updates`를 차례로 넣어 저장하고 마지막 값을 정답으로 본다. 한 값이 다른 값의 일부이면 판정할 수 없어 거부한다.

### 실제 데이터로 비교하기

운영 데이터를 복원한 일회용 DB에서 직접 쓴 질문으로 두 버전을 비교한다. 질문 파일의 형식과 쓰는 방법은 [평가 세트 안내](../tests/fixtures/recall-eval-v2/README.md)에 있다.

```bash
node scripts/measure/recall-metrics.mjs --target localhost:35433/<DB> --out before.json
node scripts/measure/recall-metrics.mjs --target localhost:35433/<DB> --out after.json
node scripts/measure/recall-metrics.mjs --compare before.json after.json
```

- 일회용 시험 서버가 아니면 접속하기 전에 종료 코드 3으로 거부한다.
- `recall`은 조회 기록을 남겨 다음 결과에 영향을 준다. 실행할 때마다 새로 복원한 DB를 쓴다.
- 기본은 임베딩 검색을 끄고 잰다. 켜려면 `--embeddings on`을 준다.
- 95% 구간에 0이 들어 있으면 차이가 있다고 보지 않는다. 짝지은 질문이 `--min-n`(기본 10)보다 적은 묶음은 판정하지 않는다.
- 나머지 옵션은 `--help`로 본다.

저장된 데이터의 키워드와 형태소 색인 상태는 [유지보수 문서](operations/maintenance.md#옛-데이터-보정)의 질의로 확인한다.
