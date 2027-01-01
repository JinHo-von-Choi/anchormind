# 아키텍처

Memento MCP는 AI 에이전트가 세션이 끝나도 기억을 이어 가게 해 주는 MCP 서버다. 에이전트는 확정된 사실을 짧은 기억 단위인 **파편(fragment)** 으로 저장하고 다음 세션에서 필요한 파편만 찾아 쓴다. 코드를 고치기 전에 전체 구조를 잡고, 고칠 파일을 찾고, 깨뜨리면 안 되는 약속과 그 이유를 확인할 때 이 글을 읽는다.

| 알고 싶은 것 | 볼 문서 |
|-|-|
| 환경 변수와 기본값 | [configuration.md](configuration.md) |
| 도구 인자, HTTP 엔드포인트, 응답 필드 | [api-reference.md](api-reference.md) |
| 관리 콘솔 화면과 조작 | [admin-console-guide.md](admin-console-guide.md) |
| 임베딩 제공자 고르기와 바꾸기 | [embedding.md](embedding.md) |
| 행 잠금 순서와 재시도 규칙 | [concurrency.md](concurrency.md) |
| 지표와 경보 | [operations/monitoring.md](operations/monitoring.md) |
| 마이그레이션 작성 규칙 | [migration-conventions.md](migration-conventions.md) |

## 한눈에 보기

![시스템 구조](../assets/images/memento_architecture.svg)

서버는 Node.js 프로세스 하나다. 웹 프레임워크를 쓰지 않고 `node:http`로 직접 요청을 받는다.

| 구성 요소 | 하는 일 | 꺼져 있으면 |
|-|-|-|
| Node.js 서버 | MCP와 관리 API 요청 처리, 주기 작업, 백그라운드 워커 | - |
| PostgreSQL + pgvector | 파편, 링크, 키, 감사 기록의 원본. 키워드 검색과 벡터 검색 | 서버가 뜨지 않는다 |
| Redis | 세션 복원, 키워드 색인과 캐시, 작업 큐, 프로세스 간 알림 | 색인 검색은 PostgreSQL이 대신한다. 큐로 돌던 임베딩은 5분마다 도는 백필이 채운다 |
| 임베딩 제공자 | 본문과 질의를 벡터로 바꾼다. OpenAI 호환 API나 내장 모델 | 키워드 검색만 된다 |
| LLM 제공자 | 모순 판정, 긴 파편 나누기, 자동 회고, 품질 평가 | 해당 단계만 건너뛴다 |
| NLI 모델 | 두 문장의 모순과 함의 판정 | 규칙과 LLM 판정으로 넘어간다 |
| 재정렬 모델(reranker) | 검색 후보의 순서를 다시 매긴다 | 원래 순서를 쓴다 |

PostgreSQL만 원본이다. Redis, 임베딩, LLM 쪽에서 난 오류로 저장과 검색이 멈추면 안 된다. 그래서 이 구성 요소를 부르는 코드는 실패하면 그 단계만 빼고 계속하고, 무시한 오류는 `memento_ignored_errors_total{site}`로 센다.

### 요청이 지나가는 길

`POST /mcp`로 들어온 도구 호출은 다음 순서로 처리된다.

1. `lib/server-main.js`가 경로를 보고 `lib/handlers/mcp-handler.js`로 넘긴다.
2. 허용한 Origin인지 보고 본문을 읽는다(최대 2MiB).
3. 세션을 찾는다. 메모리에 없으면 Redis에서 복원하고, 그래도 없으면 자격 증명을 확인해 같은 ID로 다시 만든다.
4. 요청마다 자격 증명과 세션의 주인이 같은지, 키가 아직 유효한지 확인한다.
5. 키(키가 없으면 IP)마다 속도 제한을 건다.
6. 세션 정보를 도구 인자에 넣는다. 키 ID, 권한, 그룹, workspace는 인증 결과에서만 온다. 클라이언트가 보낸 같은 이름의 값은 지운다.
7. `lib/jsonrpc.js`가 메서드를 나누고 `lib/rbac.js`가 도구 권한을 본다.
8. `lib/tools/tool-args.js`가 인자를 스키마와 맞춰 보고 `lib/tools/memory.js`의 처리기를 부른다.
9. 처리기는 `lib/memory/MemoryManager.js`를 거쳐 저장, 검색, 회고 모듈을 부른다.
10. 응답을 내보내기 직전에 `lib/tools/guidance.js`가 다음에 할 일 안내(`_meta.hints`)를 고른다.

임베딩, 자동 링크, 품질 평가처럼 오래 걸리는 일은 응답을 보낸 뒤 워커가 한다. 도구별 호출 수와 처리 시간은 `mcp_tool_executions_total`과 `mcp_tool_execution_duration_seconds`에 나온다.

### 용어

| 용어 | 뜻 |
|-|-|
| 파편 | 사실 1~2개를 담은 기억 단위. 본문은 300자까지, `episode` 유형은 1000자까지다 |
| 유형(type) | `fact`, `decision`, `error`, `preference`, `procedure`, `relation`, `episode` |
| topic, keywords | 파편의 주제와 검색용 낱말 |
| 키(API 키) | 기억의 소유자. 마스터 키로 쓴 파편은 `key_id`가 NULL이다 |
| workspace | 한 키 안에서 프로젝트를 나누는 이름. NULL이면 모든 프로젝트에서 보이는 전역 파편이다 |
| agent | 한 키 안에서 에이전트를 나누는 이름. 기본값 `default`는 모두가 함께 읽는다 |
| 앵커(anchor) | 세션을 시작할 때마다 주입하고 자동 정리에서 빼는 파편 |
| 등급(ttl_tier) | 보존 등급. `short`, `hot`, `warm`, `cold`, `permanent` |
| 사례(case) | `caseId`로 묶은 작업 한 건의 기록 |
| 링크 | 두 파편의 관계. `related`, `caused_by`, `resolved_by`, `part_of`, `contradicts`, `superseded_by`, `co_retrieved`, `temporal` |
| 관문(WriteGate) | 저장하기 전에 본문과 정책을 검사하는 단계 |

파편을 짧게 나누는 이유는 두 가지다. 필요한 사실만 골라 컨텍스트에 넣을 수 있고, 사실 하나가 바뀌었을 때 그 파편만 고치거나 닫을 수 있다. 300자를 넘는 본문은 이미 두 가지 이상의 사실이 섞였을 가능성이 높고, 임베딩도 짧은 문장에서 더 잘 구분된다. `episode`만 1000자인 이유는 작업의 앞뒤 흐름을 담는 유형이라 짧게 자르면 맥락이 사라지기 때문이다.

## 디렉터리 지도

### 저장소 최상위

| 경로 | 내용 |
|-|-|
| `server.js` | 서버 진입점. 저장된 설정을 환경 변수에 얹은 뒤 `lib/server-main.js`를 불러온다 |
| `bin/memento.js` | CLI 진입점(`anchormind`, `memento-mcp` 명령). 명령별 구현은 `lib/cli/` |
| `config/` | 설정값과 설정 목록. 검색 가중치와 상한은 `config/memory.js`, 심볼릭 계층 스위치는 `config/symbolic.js` |
| `lib/` | 서버 코드 |
| `assets/admin/` | 관리 콘솔 화면. 번들러 없이 브라우저가 ES 모듈을 바로 읽는다 |
| `integrations/` | Claude Code와 Codex용 훅, 스킬, 플러그인 |
| `native/` | 형태소 분석기(Rust) |
| `scripts/` | 마이그레이션, 릴리스, 백필, 측정 스크립트 |
| `tests/` | `unit`, `structure`(코드 구조 검사), `db-concurrency`(실제 DB 잠금), `integration`, `e2e` |

### `lib/`

| 경로 | 맡은 일 |
|-|-|
| `server-main.js` | HTTP 라우트, 기동 검사, 종료 절차 |
| `scheduler.js` | 주기 작업과 워커 등록 |
| `config.js`, `env-parse.js` | 환경 변수 해석과 기본값 |
| `jsonrpc.js`, `tool-registry.js`, `rbac.js` | JSON-RPC 처리, 도구 목록, 도구별 필요 권한 |
| `auth.js`, `oauth.js`, `oauth-client-metadata.js` | 키 인증, OAuth 2.1, 클라이언트 문서(CIMD) 받기 |
| `sessions.js`, `session-*.js` | 세션 저장과 복원, 세션 ID 규칙, 자격 증명 확인, 세션 workspace |
| `handlers/` | `/mcp`, `/sse`, OAuth, `/health`, `/session/rotate`, `/hooks` 처리 |
| `tools/` | 도구 스키마와 처리기, 거부 안내, DB 접근(`db.js`), 행 잠금 재시도(`lock-retry.js`), 행 수준 보안(`row-scope.js`) |
| `memory/` | 기억 저장, 검색, 정리. 아래 표에서 나눈다 |
| `llm/` | LLM 제공자 체인, 회로 차단기, 외부 전송 관문 |
| `symbolic/` | 규칙 기반 검사(정책 규칙, 주장 추출, 링크 검사, 설명) |
| `admin/` | 관리 API, 관리자 계정, 키·그룹 저장소, 여러 파편 작업(`jobs/`) |
| `keys/` | 키 상태와 정책 캐시, 프로세스 간 무효화, workspace 별칭 |
| `hooks/` | 하네스 훅 엔드포인트의 입력 계약과 처리 |
| `outbox/`, `logging/` | 트랜잭션 outbox, 감사 기록과 해시 체인 |
| `settings/` | 관리 화면에서 바꾸는 서버 설정의 저장, 검사, 재시작 |
| `security/` | 비밀값과 개인정보 탐지 |
| `http/`, `usage/`, `updater/` | IP 대역 계산과 본문 읽기, 기능별 일간 사용량, 버전 확인과 업데이트 |

### `lib/memory/`

| 경로 | 맡은 일 | 먼저 볼 파일 |
|-|-|-|
| 루트 | 전체 진입점, Redis 색인, 범위 조건, 앵커와 신뢰 등급 규칙 | `MemoryManager.js`, `FragmentIndex.js`, `keyScope.js`, `provenance.js`, `anchorPolicy.js` |
| `processors/` | 도구 하나하나의 처리 | `MemoryRememberer.js`, `MemoryRecaller.js`, `MemoryAmender.js`, `MemoryForgetter.js`, `ReflectProcessor.js` |
| `write/` | 저장 관문, 저장 SQL, 중복 판정, 삭제 연쇄, 멱등 기록 | `WriteGate.js`, `FragmentWriter.js`, `BatchRememberProcessor.js`, `ForgetCascade.js` |
| `read/` | 검색 계층, 순위 계산, 재정렬, context 구성, 범위와 권한 판정 | `FragmentSearch.js`, `FragmentReader.js`, `RankFusion.js`, `Reranker.js`, `ContextBuilder.js` |
| `embedding/` | 임베딩 호출과 캐시, 임베딩 워커, 형태소, 구간 임베딩, 역질의, 모델 교체 | `embedding.js`, `EmbeddingWorker.js`, `rebuild.js` |
| `link/` | 링크 저장, 자동 링크, 모순 탐지, 링크 가중치 조정 | `LinkStore.js`, `GraphLinker.js`, `ContradictionDetector.js` |
| `consolidate/` | 정리 주기, 감쇠와 만료, 의미 중복 병합, 긴 파편 나누기, 되돌리기 | `MemoryConsolidator.js`, `FragmentGC.js`, `SemanticDedup.js`, `SplitRepair.js` |
| `signals/` | 품질 평가, 사용 신호, 피드백, 검색 이벤트, 임계값 학습 | `MemoryEvaluator.js`, `SearchParamAdaptor.js`, `UseEvents.js` |
| `transfer/` | 가져오기와 내보내기 | `ImportRunner.js`, `FragmentExporter.js` |
| `workers/` | 백그라운드 워커의 공통 뼈대 | `PollingWorker.js`, `registry.js` |
| `modes/` | 세션 모드 정의(JSON) | `ModeRegistry.js`가 읽는다 |
| `migrations/` | 스키마 변경 SQL | `scripts/migrate.js`가 번호순으로 적용한다 |

### 무엇을 고치려면 어디로

| 하려는 일 | 파일 |
|-|-|
| 도구 설명이나 인자를 바꾼다 | `lib/tools/memory-schemas.js`. 나뉜 스키마는 `lib/tools/*-schema.js` |
| 도구를 추가한다 | `lib/tool-registry.js`, `lib/rbac.js`, `lib/tools/memory.js` |
| 저장을 거부하거나 경고하는 조건을 바꾼다 | `lib/memory/write/WriteGate.js`, `lib/symbolic/PolicyRules.js` |
| 검색 순위를 바꾼다 | 가중치는 `config/memory.js`, 계산은 `lib/memory/read/RankFusion.js`와 `lib/memory/processors/MemoryRecaller.js` |
| context에 들어가는 파편을 바꾼다 | `lib/memory/read/ContextBuilder.js`, `lib/memory/read/ContextCoreSelection.js` |
| 정리 주기 단계를 넣거나 뺀다 | `lib/memory/consolidate/MemoryConsolidator.js` |
| 만료와 등급 기준을 바꾼다 | `lib/memory/consolidate/FragmentGC.js`, `lib/memory/consolidate/decay.js` |
| 환경 변수를 추가한다 | `lib/config.js`, `config/switches.js`, `config/setting-list.js` |
| 관리 API를 추가한다 | `lib/admin/admin-route-table.js`, `lib/admin/admin-handler-registry.js` |
| 표나 열을 추가한다 | `lib/memory/migrations/`에 새 번호 파일 |
| LLM 제공자를 추가한다 | `lib/llm/providers/`, `lib/llm/registry.js`, `lib/llm/provider-names.js` |

`lib/cli/`에는 명령마다 파일이 하나씩 있다. 명령과 옵션은 [cli.md](cli.md)에 있다.

## 기동과 종료, 주기 작업

### 기동

1. `server.js`가 `.env`와 관리 화면에서 저장한 설정을 읽어 환경 변수에 얹는다. 설정 모듈은 불러오는 순간 환경 변수를 읽으므로 이 일이 먼저 끝나야 한다.
2. `lib/server-main.js`가 설정을 검사한다. 고칠 때까지 기동하면 안 되는 문제는 종료 코드 78로 끝낸다.
3. 포트를 연 뒤 pgvector가 설치된 스키마를 찾고, 구간 임베딩과 역질의 표의 벡터 차원을 `fragments.embedding`에 맞춘다.
4. 임베딩 모델이나 차원이 저장된 벡터와 다르면 종료 코드 1로 끝낸다. 섞인 벡터로 검색하면 순위가 통째로 틀어지기 때문이다.
5. 적용하지 않은 마이그레이션이 있으면 경고를 남긴다.
6. 주기 작업과 워커를 시작하고 키 무효화 채널을 구독한다. 재정렬 모델과 형태소 분석기는 뒤에서 미리 불러온다.

종료 코드 78이 나는 조건은 세 가지다.

| 조건 | 고치는 법 |
|-|-|
| `MEMENTO_ACCESS_KEY`가 없고 인증을 끄지도 않았다 | 키를 넣거나, 로컬 시험이면 `MEMENTO_AUTH_DISABLED=true` |
| `MEMENTO_CONFIG_STRICT=true`인데 잘못된 설정값이 있다 | 로그에 나온 변수를 고친다 |
| `MEMENTO_DB_REQUIRE_RLS`를 켰는데 접속 계정에 행 수준 보안이 적용되지 않는다 | [행 수준 보안](operations/row-level-security.md)의 절차대로 계정을 나눈다 |

인증을 끈 서버는 바인드 주소를 따로 정하지 않으면 `127.0.0.1`에서만 연다. 인증 없는 서버가 모르는 사이에 외부에 열리지 않게 하려는 것이다.

관리 화면에서 바꾼 설정으로 다시 시작했는데 기동에 실패하거나 60초 안에 준비되지 않으면 이전 설정으로 되돌려 다시 시작한다(`lib/settings/restart.js`).

### HTTP 라우트

| 경로 | 처리기 |
|-|-|
| `POST`, `GET`, `DELETE /mcp` | `handlers/mcp-handler.js` |
| `GET /sse`, `POST /message` | `handlers/sse-handler.js`. 옛 SSE 전송 |
| `POST /session/rotate` | `handlers/session-handler.js` |
| `POST /hooks/{client}/{event}` | `handlers/hook-handler.js` |
| `/authorize`, `/token`, `/register`, `/.well-known/*` | `handlers/oauth-handler.js` |
| `/health`, `/health/live`, `/health/ready` | `handlers/health-handler.js` |
| `/metrics`, `/openapi.json` | `server-main.js`. `/openapi.json`은 `ENABLE_OPENAPI`를 켜고 인증해야 열린다 |
| `/v1/internal/model/nothing/*` | `admin/admin-routes.js`. 관리 콘솔 화면과 관리 API |

소켓 시간 제한은 서로 맞물려 있어 하나만 바꾸면 안 된다.

| 값 | 기본값 | 이유 |
|-|-|-|
| `KEEP_ALIVE_TIMEOUT_MS` | 75000 | 앞단 프록시의 유휴 연결 유지 시간(보통 60초)보다 길어야 한다. 짧으면 프록시가 막 닫힌 연결로 요청을 보내 502가 난다 |
| `HEADERS_TIMEOUT_MS` | 76000 | keep-alive보다 길어야 재사용한 연결의 첫 요청이 잘리지 않는다 |
| `REQUEST_TIMEOUT_MS` | 60000 | 본문을 다 받을 때까지의 시간이다. 처리 시간은 `DB_STATEMENT_TIMEOUT_MS`가 막는다 |

작은 JSON 응답이 지연되지 않게 `setNoDelay(true)`를 켜고, 끊긴 연결을 알아채도록 60초 간격 TCP keep-alive를 켠다.

### 종료

`SIGTERM`이나 `SIGINT`를 받으면 다음 순서로 끝낸다.

1. 새 연결을 받지 않는다.
2. 처리 중인 요청과 워커의 현재 작업을 최대 30초 기다린다.
3. 세션을 자동 회고하고 닫는다. Redis에 있는 세션은 남겨 두므로 재시작한 뒤 이어 쓸 수 있다.
4. 응답을 보낸 뒤 돌던 작업을 최대 30초 기다린다(`lib/background-work.js`).
5. DB 풀을 닫고 접근 통계를 파일에 저장한다.

전체 상한은 `MEMENTO_SHUTDOWN_DEADLINE_MS`다. 컨테이너의 종료 유예 시간은 이 값보다 길어야 한다. 짧으면 워커가 하던 저장이 중간에 끊긴다.

잡지 못한 예외(`uncaughtException`)도 같은 절차를 밟고 종료 코드 1로 끝난다. 이때는 35초 뒤 강제로 끝내는 타이머를 함께 건다. 상태가 어긋난 프로세스가 계속 요청을 받는 것보다 다시 시작하는 편이 안전하기 때문이다(`lib/process-guards.js`).

응답을 기다리지 않고 띄운 DB 작업은 `trackBackgroundWork()`에 넣어야 한다. 넣지 않으면 종료할 때 기다려 주지 않아 풀이 먼저 닫힌다.

### 주기 작업

`lib/scheduler.js`가 등록하고 마지막 실행 결과를 관리 API `/stats`에서 볼 수 있다.

| 주기 | 작업 |
|-|-|
| 1분 | 세션 수와 배치 풀 지표 갱신, 멈춘 여러 파편 작업 이어하기 |
| 5분 | 만료 세션과 OAuth 토큰 정리, 임베딩 백필(500건), 형태소 백필(500건), 만료된 멱등 기록 삭제 |
| 10분 | 접근 통계 저장, 휴지통 만료 삭제, HNSW 색인 미리 적재(`MEMENTO_VECTOR_PREWARM_MINUTES`) |
| 6시간 | 보존 기간이 지난 감사 기록 삭제, 30일 동안 결정하지 않은 검토 대기 자동 거절 |
| 8시간(`CONSOLIDATE_INTERVAL_MS`) | [정리 주기](#정리-주기) |

HNSW 색인을 미리 적재하는 이유는 유휴 시간이 길면 색인이 DB 버퍼에서 밀려나 다음 첫 검색이 수 초씩 걸리기 때문이다.

### 워커

워커는 `lib/memory/workers/PollingWorker.js`를 상속하고 `_processBatch()`만 구현한다. 실패하면 1초에서 시작해 60초까지 간격을 늘려 다시 시도한다. 시작한 워커는 `registry.js`에 스스로 등록되어 종료할 때 한꺼번에 배수된다.

| 워커 | 입력 | 하는 일 |
|-|-|-|
| `EmbeddingWorker` | 큐 `memento:embedding_queue` | 본문 임베딩을 만들고 `embedding_ready` 이벤트를 낸다 |
| `BatchRememberWorker` | 큐 `memento:batch_remember_queue` | 비동기 `batch_remember`를 저장한다 |
| `MemoryEvaluator` | 큐 `memory_evaluation` | 저장한 파편의 품질을 LLM으로 평가한다 |
| `SegmentEmbeddingWorker` | 큐 `memento:segment_embedding_queue` | 긴 본문을 겹치는 구간으로 나눠 임베딩한다(기본 꺼짐) |
| `SyntheticQueryWorker` | 큐 `memento:synthetic_query_queue` | 파편이 답이 되는 질문을 미리 만든다(기본 꺼짐) |
| `OutboxWorker` | 표 `outbox_events` | 훅 회고, 감사 기록, 외부 전송 감사를 처리한다 |

`embedding_ready`를 받으면 자동 링크(`GraphLinker`), 구간 임베딩, 그 세션에서 답을 찾지 못한 질문의 재확인(`QuestionCheck`)이 이어진다.

## 저장 흐름

### remember

`MemoryRememberer.remember()`가 다음 순서로 처리한다.

1. 본문이 4000자를 넘으면 바로 거부한다. 아주 큰 본문이 뒤 단계의 정규식 검사까지 가지 않게 하려는 것이다.
2. `idempotencyKey`가 같은 파편이 있으면 새로 만들지 않고 기존 파편을 돌려준다.
3. `dryRun`이면 저장하지 않고 예상 결과만 돌려준다.
4. 키의 파편 수 상한을 확인한다.
5. 관문(WriteGate)에서 본문을 정리하고 검사한다.
6. `fragments`에 넣는다. 같은 본문이 이미 있으면 기존 파편의 ID를 `duplicate_of`로 돌려준다.
7. 비슷하지만 다른 내용의 파편이 있으면 `conflicts`로 알려 주고, `supersedes`로 지정한 파편을 닫는다.
8. 응답을 보낸 뒤 임베딩, 자동 링크, 품질 평가를 큐에 넣는다.

`scope=session`이면 파편 표가 아니라 [작업 기억](#작업-기억)에 저장한다. 응답 필드와 거부 형식은 [api-reference.md](api-reference.md)에 있다.

지킬 약속은 세 가지다.

- **저장이 끝난 뒤의 실패로 저장을 되돌리지 않는다.** 임베딩이나 링크가 실패해도 파편은 남는다. 빠진 임베딩은 5분 주기 백필이 채운다.
- **할당량은 INSERT와 같은 트랜잭션에서 한 번 더 확인한다**(`MEMENTO_REMEMBER_ATOMIC`, 기본 켜짐). 미리 센 값만 믿으면 동시에 들어온 저장이 상한을 넘긴다.
- **LLM이나 임베딩을 트랜잭션 안에서 부르지 않는다.** 행을 잠근 채 외부 응답을 기다리면 다른 요청이 줄줄이 밀린다.

### 관문(WriteGate)

기억은 도구로만 저장되지 않는다. 회고, 가져오기, CLI, 정리 주기의 분할도 파편을 만든다. 검사를 도구 처리기에 두면 다른 경로로 들어온 본문이 검사를 피하므로, 모든 저장 경로가 `lib/memory/write/WriteGate.js` 하나를 지난다.

| 진입점 이름 | 부르는 곳 |
|-|-|
| `remember`, `amend`, `batch_remember` | 도구 |
| `reflect`, `auto_reflect` | 회고 도구, 세션 종료 때의 자동 회고 |
| `admin_import`, `cli_import`, `cli_remember` | 관리 API 가져오기, CLI |
| `consolidate_split`, `consolidate_lessons` | 정리 주기의 긴 파편 나누기, 세션 교훈 제안 |

단계는 순서대로 실행된다.

| 단계 | 하는 일 | 스위치 |
|-|-|-|
| `normalize` | 공백과 유니코드 정리, 유형별 중요도 상한 적용 | - |
| `sensitive` | API 키, 비밀번호, 개인 식별 번호, 이메일, 전화번호를 가린다 | `MEMENTO_SENSITIVE_SCAN` |
| `length` | 저장 상한을 넘는 본문을 거부하거나 자른다 | `MEMENTO_CONTENT_OVERFLOW`, 도구 인자 `overflow` |
| `policy` | 심볼릭 정책 규칙을 본다 | `MEMENTO_SYMBOLIC_POLICY_RULES` |
| `workspace` | 키가 허용하지 않은 workspace에 쓰는지 본다 | `MEMENTO_WORKSPACE_GATE` |
| `anchor` | 앵커 권한과 키당 앵커 수를 본다 | `MEMENTO_ANCHOR_PERMISSION`, `MEMENTO_ANCHOR_LIMIT_PER_KEY` |
| 출처 | 출처와 신뢰 등급을 적는다 | `MEMENTO_PROVENANCE` |
| 검토 | 검토가 필요한 파편에 대기 표시를 단다 | `MEMENTO_REVIEW_QUEUE` |

관문은 DB에 쓰지 않고 트랜잭션 밖에서 돈다. 통과한 값은 승인된 객체로 표시하고, 저장 메서드는 그 표시가 없는 객체를 거부한다(`gateApproval.js`). 그래서 관문을 건너뛰고 저장하는 코드를 새로 만들면 바로 오류가 난다.

위반은 대부분 저장을 막지 않고 응답의 `validation_warnings`로 알린다. 경고를 막는 쪽으로 바꾸면 잘 쓰던 에이전트의 저장이 갑자기 실패하기 때문이다. 키에 `symbolic_hard_gate`를 켜면 경고 대신 -32003 오류로 거부한다. 이메일과 전화번호는 가리기만 하고 경고하지 않는다.

`MEMENTO_WRITE_GATE=off`로 끄면 진입점마다 정해 둔 최소 단계만 실행한다. 판정 결과는 `memento_write_gate_total{entry,outcome}`, 앵커 판정은 `memento_anchor_decision_total`에서 본다.

### 중요도 상한

에이전트가 모든 파편에 높은 중요도를 적으면 순위와 자동 정리에서 무엇이 중요한지 가릴 수 없다. 그래서 새 파편의 중요도는 유형별 상한까지만 받고, 낮췄으면 응답에 `importance_capped`를 넣는다. 자주 쓰인 파편은 사용 기록으로 중요도가 다시 올라간다.

| 유형 | 처음 저장할 때의 상한 |
|-|-|
| `preference` | 0.9 |
| `fact`, `decision`, `relation`, `episode` | 0.7 |
| `error`, `procedure` | 0.6 |

앵커에는 상한을 두지 않는다. 중요도가 0.3보다 낮으면 등급을 `short`로 저장한다.

### 중복 판정

같은 본문은 `content_hash`로 찾는다. 판정 범위는 `MEMENTO_DEDUP_SCOPE`가 정한다.

| 값 | 같은 본문으로 보는 범위 |
|-|-|
| `workspace`(기본) | 같은 키의 같은 workspace, 그리고 전역 파편 |
| `key` | 같은 키 전체 |

판정은 유일 색인이 한다(`uq_frag_hash_ws_per_key`, `uq_frag_hash_ws_master`, `uq_frag_hash_per_key`, `uq_frag_hash_master`). 키 범위 색인이 DB에 남아 있으면 설정과 관계없이 키 범위로 판정한다. 색인을 바꾸는 중에도 INSERT가 유일 제약 오류로 실패하지 않게 하려는 것이다(`DedupScope.js`). 중복으로 끝난 저장은 `mcp_remember_duplicate_total{kind}`로 센다.

휴지통에 있는 파편과 같은 본문을 저장하면 그 파편을 되살린다. 유일 색인이 휴지통의 행까지 보므로 새 행을 만들 수 없다.

### 현재 값 슬롯

값이 바뀌는 사실은 `slot`으로 저장한다. 같은 키, workspace, agent의 같은 슬롯에 새 값이 오면 이전 값을 닫고 `superseded_by` 링크를 단다. "포트는 8080"과 "포트는 9090"처럼 문장이 비슷한 두 사실은 임베딩 유사도로 대체 여부를 가르기 어려워서, 이름으로 정확히 가리키게 했다. 슬롯은 키워드 `slot:<이름>`으로 저장되므로 키워드 색인으로 찾는다.

### 작업 기억

`scope=session`으로 저장한 내용은 그 세션의 `context`에만 나온다. Redis 목록 `frag:wm:*`에 24시간 두고 세션마다 500토큰까지 보관한다. 넘치면 중요도가 낮고 오래된 항목부터 지운다.

Redis를 쓸 수 없으면 `fragments`에 작업 기억 행으로 저장한다(`MEMENTO_WM_PG_FALLBACK`, `MEMENTO_WM_FALLBACK_MAX_ROWS`). 이 행은 저장하는 순간 `valid_to`를 채우므로 검색, 정리, 할당량 집계에 나오지 않는다. 어디에 저장했는지는 응답의 `working_memory`로 알려 준다.

### 저장 뒤에 이어지는 일

`RememberPostProcessor`가 응답과 별개로 처리한다.

| 일 | 조건 | 실패하면 |
|-|-|-|
| 임베딩 큐에 넣는다 | 임베딩을 켰을 때 | 5분 주기 백필이 채운다 |
| 형태소를 등록한다 | 항상 | 형태소 보조 검색에서만 빠지고 5분 주기 백필이 채운다 |
| `linkedTo` 링크를 만든다 | 대상이 이 키가 링크할 수 있는 파편일 때 | 저장은 유지한다 |
| 가까운 시각의 같은 topic 파편을 `temporal`로 잇는다 | 앞뒤 24시간, 최대 5개 | 건너뛴다 |
| 주장의 일관성을 본다 | 같은 topic의 7일 안 파편과 낱말이 30% 넘게 겹칠 때 | 건너뛴다 |
| 품질 평가 큐에 넣는다 | `decision`, `preference`, `relation` 유형만 | 평가 없이 남는다 |
| 비슷한 파편을 `related`로 잇는다(ProactiveRecall) | 같은 소유 키, 키워드 겹침 0.5 이상 | 건너뛴다 |
| 주장(claim)을 뽑는다 | `MEMENTO_SYMBOLIC_CLAIM_EXTRACTION` | 건너뛴다 |

품질 평가에서 `fact`, `procedure`, `error`를 빼는 이유는 맞고 틀림이 정해진 내용이라 LLM이 본문만 보고 점수를 매기면 오히려 틀리기 쉽기 때문이다. 이 유형의 품질은 `tool_feedback`과 사용 기록으로 판단한다.

ProactiveRecall은 저장하는 순간의 관련 파편을 찾아 연결만 하고 응답에는 넣지 않는다. 동작 방식은 `MEMENTO_PROACTIVE_RECALL_MODE`(`auto`, `off`, `legacy`)가 정한다.

### batch_remember

최대 200건을 한 번에 저장한다(`BatchRememberProcessor.js`). 행마다 관문을 따로 지나므로 한 건이 거부되어도 나머지는 저장된다. 여러 행 INSERT 하나에는 500행 또는 256KB까지만 넣는다. PostgreSQL이 한 문장에 받는 매개변수는 65535개이고 한 행에 25열을 쓰므로 500행이면 여유가 있다.

중복 판정 색인이 바뀌는 순간에 걸리면 트랜잭션 전체를 다시 실행한다(처음을 포함해 최대 3번). 비동기로 요청하면 `memento:batch_remember_queue`에 넣고 `batch_status`로 결과를 확인한다.

### amend

`amend`는 준 필드만 바꾼다. 예전 내용은 `fragment_versions`에 남아 `fragment_history`로 볼 수 있다.

- 파편 행을 `FOR UPDATE`로 잠근 뒤 다시 읽고 고친다. 관리 화면이 보낸 `revision`이 그사이 달라졌으면 `revision_conflict`로 거부한다.
- 바꾼 본문이 다른 파편과 같아지면 아무것도 바꾸지 않고 `{updated: false, code: "duplicate", existingId}`를 돌려준다.
- 본문이 바뀌면 임베딩, 구간 임베딩, 자동으로 만든 역질의를 같은 트랜잭션에서 지운다. 옛 본문의 벡터로 새 본문이 검색되는 일을 막는다.
- 본문이 바뀐 파편에서 파생된 파편에는 `support_state=stale`을 표시한다([계보](#계보와-근거-상태)).

amend와 tool_feedback은 새 파편을 만들지 않아서 멱등 키를 저장할 행이 없다. 그래서 첫 응답을 `idempotency_records`에 두고 같은 키로 다시 부르면 그 응답을 돌려준다. 응답을 받지 못한 클라이언트가 다시 보내도 이력이 두 번 쌓이지 않는다.

### forget

`forget`은 파편을 바로 지운다. topic으로 지울 때는 200건씩 나눠 지운다.

파편을 지워도 요약이나 사본이 남으면 지운 내용이 다시 나온다. 그래서 `MEMENTO_FORGET_CASCADE`(기본 켜짐)를 켜면 다음 사본까지 함께 정리하고 몇 건을 지웠는지 응답의 `purged`로 알려 준다.

| `purged` 필드 | 정리한 것 |
|-|-|
| `case_summaries` | 사례 이벤트에 남은 요약. 지웠다는 표시로 바꾼다 |
| `digests` | 이 파편이 들어간 묶음 요약 |
| `audit_fragments` | 모순 해소 기록 파편 |
| `derived_revoked` | 이 파편에서 파생된 파편. 지우지 않고 근거 철회로 표시한다 |

색인 삭제나 참조 정리가 실패해도 파편 삭제는 유지하고 `memento_delete_cleanup_failures_total{step}`로 센다. 남은 참조는 정리 주기의 `dead_reference_sweep`이 지운다.

관리 콘솔에서 여러 파편을 지울 때는 바로 지우지 않고 휴지통(`fragment_trash`)에 넣는다. 30일(`MEMENTO_TRASH_RETENTION_DAYS`) 안에는 되돌릴 수 있고 기한이 지나면 완전히 지운다. 보류함에 넣은 파편은 관리자가 정할 때까지 그대로 둔다.

### 사례 기록

`caseId`가 있는 파편을 저장하면 작업의 흐름을 `case_events`에 남긴다(`CaseEventStore.js`). `caseId`가 없는 `error`, `procedure`, `decision`은 같은 세션과 topic에서 쓰던 `caseId`를 이어받는다.

| 저장한 파편 | 남는 이벤트 |
|-|-|
| `error` | `error_observed` |
| `decision` | `decision_committed` |
| `procedure` | `fix_attempted`. 같은 사례의 `error`에서 `resolved_by`로 잇는다 |

이벤트 종류는 `milestone_reached`, `hypothesis_proposed`, `hypothesis_rejected`, `decision_committed`, `error_observed`, `fix_attempted`, `verification_passed`, `verification_failed`, `case_closed` 아홉 가지다. 코드의 목록과 DB의 CHECK 제약이 같아야 하므로 늘릴 때는 마이그레이션을 함께 쓴다. 앞 이벤트와는 `preceded_by`로 잇고, 이벤트의 근거가 된 파편은 `fragment_evidence`에 남긴다.

`reconstruct_history`는 이 기록과 파편, 링크를 합쳐 시간순 흐름과 인과 관계를 돌려준다(`HistoryReconstructor.js`). `recall(caseMode=true)`는 비슷한 사례를 목표, 이벤트, 결과로 묶어 돌려준다(`CaseRecall.js`).

### reflect와 자동 회고

`reflect`는 세션에서 확정한 사실, 결정, 해결, 절차, 남은 질문을 한꺼번에 파편으로 만든다(`ReflectProcessor.js`).

- 배열 항목 하나가 파편 하나가 된다. 한글이 든 항목은 10자, 그 밖은 20자보다 짧으면 버린다. "그것을 고쳤다"처럼 대명사로 시작하는 항목도 버린다. 다음 세션에서 읽으면 무엇을 말하는지 알 수 없기 때문이다.
- 세션에서 여러 workspace나 사례를 다뤘으면 workspace, 사례, topic 순으로 나눠 저장한다.
- 전체 흐름은 `episode` 파편 하나로 남기고 직전 에피소드와 `preceded_by`로 잇는다(`EpisodeContinuityService.js`).
- `lessons`로 받은 교훈은 `procedure` 파편으로 저장하고, 어떤 상황에 쓰는지(cue)를 검색용 질문으로 등록한다. 비슷한 상황을 물으면 교훈이 나온다.
- `lessons_applied`로 받은 결과는 교훈의 신뢰도 계산에 쓴다. 여러 세션에서 실패한 교훈은 context에서 뺀다(`memento_context_contested_excluded_total`).

클라이언트가 `reflect`를 부르지 않고 세션을 끝내면 서버가 활동 기록으로 자동 회고를 한다(`AutoReflect.js`). 세션이 닫히거나 만료될 때, 그리고 24시간(`MCP_IDLE_REFLECT_HOURS`) 동안 요청이 없을 때 돈다. 유휴 회고 횟수는 `mcp_session_idle_reflect_total`에 나온다. LLM을 기다리는 시간은 30초로 묶었다. 호스팅 커넥터 게이트웨이가 60초에 연결을 끊기 때문에 저장할 시간을 남겨야 한다.

다음 세션은 자동 회고를 하지 않는다.

- 30초도 되지 않았고 한 일이 없는 세션
- 이미 파편을 저장한 세션
- 쓰기 권한이 없는 키의 세션
- 쓸 수 있는 LLM이 없을 때

### 출처와 신뢰 등급

기억은 다음 세션의 에이전트가 그대로 읽는다. 외부 문서에서 옮긴 문장이 사용자의 지시처럼 읽히면 위험하므로 파편마다 출처와 등급을 남긴다(`provenance.js`).

| 열 | 값 |
|-|-|
| `origin` | `user_stated`, `agent_inferred`, `tool_output`, `external_content`, `consolidation`, `import` |
| `observed_client` | 서버가 확인한 클라이언트 이름 |
| `observed_device` | 클라이언트가 `X-Memento-Device`로 알린 장비 이름 |
| `trust_tier` | 0 격리, 1 낮음, 2 보통, 3 높음 |

`origin`은 클라이언트가 주장한 값이라 그대로 믿지 않는다. 마스터 키나 `trusted_origin` 권한이 있는 키만 3까지 받고 나머지는 2가 상한이다. `external_content`는 1이다. 등급 1 이하는 앵커와 핵심 기억으로 주입하지 않는다. 다른 멤버가 위임받아 본문을 고친 파편은 등급이 한 단계 내려간다.

### 검토 대기열

저장은 하되 사람이 확인할 때까지 주입하지 않아야 할 파편에는 `review_state=pending`을 단다. 거부하지 않는 이유는 규칙이 잘못 걸렸을 때도 기억이 사라지지 않게 하려는 것이다.

| 사유 | 걸리는 경우 |
|-|-|
| `instruction_override` | "이전 지시를 무시하라"처럼 지시를 덮어쓰려는 문구 |
| `low_trust_directive` | 신뢰 등급 1 이하의 앵커, `preference`, `procedure` |
| `low_authority_directive` | 사용자가 말하지 않은 무조건적 행동 규칙(`MEMENTO_DIRECTIVE_ORIGIN_GATE=enforce`) |
| `anchor_unauthorized` | 앵커 권한이 없는 키의 앵커 지정 |
| `consolidation_proposal` | 정리 주기가 제안한 교훈 |
| `mode_all` | 키의 검토 방식이 `all` |

대기 중이거나 거절한 파편은 쓴 키의 `recall`에만 나온다. 마스터 키와 그룹의 다른 키에는 보이지 않고 `context`에는 쓴 키에게도 넣지 않는다. 이 조건은 `ReviewVisibility.js`에 모여 있고 `MEMENTO_REVIEW_QUEUE`를 꺼도 계속 적용된다. 스위치를 껐다고 이미 거절한 파편이 다시 나오면 안 되기 때문이다. 30일 동안 결정하지 않으면 자동으로 거절한다.

## 검색 흐름

![검색 흐름](../assets/images/retrieval_flow.svg)

### 검색 계층

`recall`은 성격이 다른 검색을 함께 돌린 뒤 순위를 합친다. 낱말이 정확히 같은 기억은 키워드 검색이, 표현이 다른 기억은 벡터 검색이 잘 찾기 때문이다. 후보를 모으는 일은 `FragmentSearch.js`, SQL은 `FragmentReader.js`가 맡는다.

| 계층 | 찾는 방법 | 도는 조건 | 순위 가중치 |
|-|-|-|-|
| L1 | Redis 색인(`frag:kw:*`, `frag:tp:*`, `frag:ty:*`)에서 모든 조건에 맞는 것. 키워드로 3건을 못 채우면 하나라도 맞는 것까지 | Redis가 있을 때 | 2.0 |
| HotCache | L1이 찾은 ID의 본문을 Redis 캐시에서 읽는다 | L1 결과가 있을 때, 최대 30건 | - |
| L2 | PostgreSQL 키워드 배열, topic, 시간 범위 | 항상 | 질의 종류에 따라 0.9~1.6 |
| L2.5 | L2와 L3 상위 10건에 링크로 이어진 파편 | 앞 계층 결과가 있을 때 | 1.5 |
| L3 | pgvector 벡터 검색 | 임베딩을 켰고 `text`나 `keywords`가 있을 때 | 질의 종류에 따라 0.9~1.5 |
| 시간 | 지정한 기간 안의 파편 | `timeRange`를 줬을 때 | 2.0 |
| 어휘 | 본문 전체의 낱말 검색(`content_tokens`) | `recall`에서만 | 질의 종류에 따라 0.8~1.4 |

L2, L3, 시간, 어휘 검색은 동시에 실행한다. L3 안에서는 형태소 보조 검색, 역질의 검색, 구간 검색을 함께 돌려서 보조 검색을 켜도 응답 시간이 거의 늘지 않는다.

L1 색인은 API 키마다 따로 있고 workspace와 agent 구분은 들어 있지 않다. 그래서 L1이 찾은 ID는 후보일 뿐이고, 본문을 읽을 때 workspace와 agent 범위를 다시 확인해 맞지 않는 파편과 agent 정보가 없는 캐시 항목을 버린다. 색인에는 명시한 키워드와 본문에서 뽑은 낱말(최대 8개)이 들어간다.

어느 경로가 몇 건을 찾았는지는 `_meta.searchPath`에 나온다. 결과가 이상할 때 여기부터 본다.

| 표기 | 뜻 |
|-|-|
| `L1:n`, `HotCache:n`, `L2:n`, `L2.5Graph:n`, `L3:n`, `Temporal:n` | 계층별 후보 수 |
| `L3kw:n`, `L3kw:timeout` | `text` 없이 키워드만 준 질의의 벡터 보조 검색 |
| `Lexical:n` | 어휘 검색이 찾은 후보 수 |
| `Seg` | 구간 임베딩이 순위에 반영됐다 |
| `RRF` | 여러 계층의 순위를 합쳤다 |
| `Rerank:n`, `RerankFilter:n` | 재정렬한 건수, 재정렬 점수가 낮아 뺀 건수 |

실패를 다루는 방식은 계층마다 다르다.

- 벡터 검색이 실패하면 빈 결과로 두고 나머지로 답한다.
- 어휘 검색은 `MEMENTO_LEXICAL_TIMEOUT_MS`(기본 120ms)를 넘으면 그 요청에서만 뺀다. 흔한 낱말 하나가 수만 건에 걸려 전체 응답을 붙잡는 일을 막는다. 뺀 횟수는 `memento_lexical_channel_skipped_total`이다.
- 키워드만 준 질의의 벡터 보조 검색은 1.5초(`MEMENTO_KEYWORD_FALLBACK_TIMEOUT_MS`)까지만 기다린다.
- Redis 캐시의 본문은 그대로 쓰지 않고 DB 값과 대조한다(`HotCacheValidator.js`). 다른 프로세스가 지우거나 고친 파편을 캐시가 돌려주면 안 된다.

### 순위 합치기

계층마다 점수의 척도가 달라서 점수 대신 순위로 합친다. RRF(Reciprocal Rank Fusion)는 계층마다 `가중치 / (60 + 순위)`를 더한다. 60을 더하는 이유는 한 계층의 1위가 다른 계층들의 합의를 압도하지 않게 하려는 것이다. L1 결과는 Redis 집합이라 순서가 없으므로 모든 후보에 같은 점수를 준다.

같은 점수가 나오면 항상 같은 순서가 되게 한다(`DeterministicRanking.js`).

1. 점수가 높은 것
2. 최근에 만든 것
3. ID가 빠른 것

순서가 흔들리면 페이지를 넘길 때 같은 파편이 두 번 나오거나 빠진다. 정렬을 새로 쓸 때는 이 모듈의 함수를 쓴다. SQL에서 정렬할 때도 `deterministicOrderBy`를 쓴다.

### 최종 점수

합친 후보에는 링크로 이어진 파편(파편마다 최대 3건)을 더하고 최종 점수를 매긴다(`computeRecallScore`).

- 재정렬 점수가 없는 후보: `(중요도×0.3 + 최근성×0.1 + 유사도×0.6) × 0.85 + 낱말 일치`
- 재정렬 점수가 있는 후보: `재정렬 점수 + 낱말 일치`

| 값 | 정한 이유 |
|-|-|
| 유사도 0.6, 최근성 0.1 | 최근성을 크게 두면 유사도 차이를 덮어 오래된 정답이 뒤로 밀린다. 완전히 빼면 같은 내용의 옛 기록과 새 기록을 가르지 못한다 |
| 최근성 반감기 30일 | 말한 시각(`mention_time`, 없으면 저장 시각)과 기준 시각의 거리로 계산한다 |
| 낱말 일치 최대 0.36 | 재정렬 점수가 있으면 0.12로 줄인다. 유사도(0.6)보다 낮게 두어 낱말 하나가 뜻을 이기지 못하게 한다 |
| 키워드 정확 일치 0.70 | 키워드만 준 질의에서 쓴다. 유사도의 최댓값보다 커야 정확히 찾은 파편이 앞에 온다 |
| 요청한 workspace가 아닌 파편 0.7배 | 전역 파편보다 지금 프로젝트의 기억을 앞에 둔다. `MEMENTO_WORKSPACE_DECAY`로 끈다 |
| 그룹의 다른 키가 쓴 파편 0.9배 | 근거가 같으면 내 기억을 앞에 둔다 |

중요도, 최근성, 유사도 가중치의 합은 1.0이어야 하고 기동할 때 검사한다(`config/validate-memory-config.js`).

### 유사도 보정

임베딩 모델마다 코사인 값이 몰리는 구간이 다르다. `multilingual-e5-small`은 관계없는 글끼리도 0.8을 넘고 `bge-m3`는 0.3 근처다. 그래서 유사도를 그대로 더하지 않고, 질의마다 저장된 파편 표본의 중앙값과 상위 1% 값을 구해 0~1로 편다(`SimilaritySample.js`). 임베딩한 파편이 30개가 안 되는 키는 `config/memory.js`의 `modelCalibration`에 적힌 구간을 쓴다.

벡터 검색에서 버릴 기준(`min_similarity`)도 모델마다 다르다. 기본은 0.40, `bge-m3`는 0.48이다. 새 임베딩 모델을 정식으로 지원하려면 이 표에 항목을 더한다.

키마다 쓰는 말이 달라 기준은 검색 결과를 보고 조금씩 조정된다(`SearchParamAdaptor.js`). 키, 질의 종류, 시간대, 임베딩 모델마다 따로 배운다.

| 조건 | 조정 |
|-|-|
| 검색 50번이 쌓이기 전 | 기본값을 쓴다 |
| 평균 결과가 1건보다 적다 | 0.01 낮춘다 |
| 평균 결과가 8건보다 많다 | 0.01 높인다 |

바닥과 천장은 `MEMENTO_RECALL_MIN_SIM_FLOOR`, `MEMENTO_RECALL_MIN_SIM_CEIL`이다. 배운 값은 `search_param_thresholds`에 있고 임베딩 모델을 바꾸면 새로 배운다.

### 질의 종류

`QueryProfile.js`가 질의를 셋으로 나눠 가중치를 바꾼다. LLM은 쓰지 않는다. `MEMENTO_QUERY_PROFILE_ENABLED=false`로 끌 수 있다.

| 종류 | 예 | 조정 |
|-|-|-|
| `EXACT_SYMBOL` | 파일 경로, 오류 코드, 함수 이름 | 키워드와 낱말 일치를 키운다 |
| `CONCEPT_INTENT` | "왜 느려졌나", "어떻게 배포하나" | 벡터 검색을 키우고 유사도 기준을 0.20 낮춘다 |
| `HYBRID` | 둘이 섞인 질의 | 유사도 기준만 0.06 낮춘다 |

유사도 기준 조정은 `text-embedding-3-small`에서 정한 값이라 `bge-m3`에는 적용하지 않는다.

### 재정렬

최종 점수의 앞쪽 후보를 질의와 함께 cross-encoder 모델에 넣어 다시 줄 세운다(`Reranker.js`). 앞에서 `RERANKER_WINDOW`건(기본 30, 내장 `multilingual-small`은 10)을 재정렬하고 그중 `RERANKER_TOP_K`건(기본 15)을 앞에 둔다. 나머지는 원래 순서로 뒤에 남는다.

내장 모델은 기본으로 꺼져 있다. CPU에서 10건을 다시 매기는 데 0.5초쯤 걸리기 때문이다. 켜면 한국어 골드셋 100문항에서 정답이 1위인 비율이 87%에서 98%로 오르고(`multilingual-small`), 응답 시간 중앙값은 0.1초 안팎에서 0.5~0.6초로 늘어난다.

| `RERANKER_MODEL` | 언어 | 크기 | 고를 때 |
|-|-|-|-|
| `minilm`(기본) | 영어 | 약 80MB | 영어만 쓸 때. 한국어에서는 순위가 오히려 나빠진다 |
| `multilingual-small` | 여러 언어 | 약 270MB | 한국어나 여러 언어를 쓸 때 |
| `bge-m3` | 여러 언어 | 약 280MB | GPU 서버에 따로 띄울 때. CPU에서는 30건에 수 초가 걸린다 |

`RERANKER_URL`을 주면 외부 서비스를 부른다. `POST /rerank`에 `{ query, texts, documents }`를 보내고 `{ scores }`나 `[{ index, score }]`를 받는다. TEI 서버도 그대로 붙는다. 연속 3번 실패하면 `RERANKER_EXTERNAL_COOLDOWN_MS`(기본 60초) 동안 부르지 않고 원래 순서를 쓴다. `RERANKER_EXTERNAL_FALLBACK=inprocess`면 내장 모델로 바꾼다. 기본을 `skip`으로 둔 이유는 트래픽이 몰려 외부 서비스가 실패하는 순간에 CPU를 많이 쓰는 내장 모델로 넘어가면 서버까지 느려지기 때문이다.

### 토큰 예산과 페이지

결과는 `tokenBudget`(기본 1000) 안에서 점수순으로 고른다(`BudgetSelector.js`). 정확 일치, 벡터 보조, 링크, 일반 검색에서 가장 높은 것 한 건씩을 먼저 넣고 나머지를 점수순으로 채운다.

점수를 토큰 수로 나눈 비율로 고르면 안 된다. 관련이 적은 파편도 중요도 때문에 점수가 0보다 꽤 크므로, 짧고 무관한 파편 여러 건이 긴 정답을 밀어낸다.

페이지 커서에는 이미 준 파편의 표시와 기준 시각이 들어 있다. 다음 쪽을 열 때도 같은 기준 시각으로 점수를 매기므로 그사이 새 파편이 저장되어도 같은 파편이 다시 나오지 않는다.

### 검색 범위

모든 계층이 같은 조건을 적용해야 한다. 한 계층만 조건을 빠뜨리면 다른 프로젝트의 기억이 섞여 나온다.

| 범위 | 규칙 | 모듈 |
|-|-|-|
| 키 | 자기 키와 그룹에서 읽기를 허용한 키의 파편 | `keyScope.js`, `groupGrants.js` |
| workspace | 요청한 workspace와 전역 파편. 정하지 않았으면 전역 파편만 | `WorkspaceScope.js` |
| agent | 지정한 agent와 `default` | `AgentScope.js` |
| 검토 상태 | 대기와 거절 파편은 쓴 키에게만 | `ReviewVisibility.js` |
| 유효 기간 | 닫힌 파편(`valid_to`)은 뺀다. `includeSuperseded`나 `asOf`를 주면 넣는다 | `WorkingMemorySql.js` |
| 사례, 단계, 감정, 앵커 | 요청한 값과 같은 파편 | `SearchScope.js`, `FragmentFieldFilter.js` |

`SearchScope`는 Redis나 그래프에서 온 결과를 메모리에서 거르고 `FragmentFieldFilter`는 같은 조건을 SQL로 만든다. 새 필터를 더할 때는 두 곳을 함께 고친다.

`affect`는 저장할 때 붙인 감정 표시(`neutral`, `frustration`, `confidence`, `surprise`, `doubt`, `satisfaction`)다. 확신한 결정이나 의심스러운 결과만 골라 볼 때 쓴다.

### 다른 workspace의 결과

근거가 부족하면 다른 workspace에서도 찾아 `other_workspaces`에 따로 넣는다(`MEMENTO_RECALL_OTHER_WORKSPACES`). 본 결과에 섞지 않는 이유는 다른 프로젝트의 포트나 경로를 지금 프로젝트의 값으로 잘못 읽을 수 있기 때문이다. topic이 달라 못 찾은 후보도 최대 3건까지 `_meta.outside_topic`에 따로 넣는다. 다른 장비에서 저장한 `fact`에는 `device_warning`을 단다.

### 근거 상태

비슷한 낱말이 든 파편은 답이 없어도 거의 항상 나온다. 그래서 결과가 있다는 것만으로 답을 찾았다고 보지 않고 `_meta.evidence.status`로 상태를 알려 준다(`EvidenceBundle.js`, `MatchSupport.js`).

| 상태 | 뜻 |
|-|-|
| `supported` | 상위 결과가 질의의 핵심 낱말을 덮고, 낱말 검색과 벡터 검색이 같은 파편을 찾았다 |
| `partial` | 일부만 찾았다. `uncovered_terms`에 빠진 낱말이 나온다. 두 검색이 함께 찾은 파편이 없으면 `weak_match`가 붙는다 |
| `conflicting` | 서로 모순되는 파편이 함께 나왔다 |
| `no_evidence` | 근거로 쓸 파편이 없다 |

"몇 번", "언제", "지금 값"을 묻는 질문은 결과를 시간순 표로 한 번 더 정리해 준다. 순위 목록만 보고 세거나 순서를 따지면 틀리기 쉽다.

### 검색이 남기는 기록

| 기록 | 쓰는 곳 |
|-|-|
| 접근 횟수와 활성도(`access_count`, `ema_activation`) | 순위, 정리 주기의 보존 판단 |
| 검색 이벤트(`search_events`) | 임계값 학습, 관리 콘솔의 검색 분석. 질문 원문은 남기지 않는다 |
| 함께 나온 파편의 `co_retrieved` 링크 | 그래프 검색. 자기 키의 파편끼리만 만든다 |
| 답을 못 찾은 질문(Redis, 24시간) | 나중에 저장한 기억이 그 질문으로 나오는지 확인한다 |

서버가 안에서 쓰는 조회는 이 기록을 남기지 않아야 한다. 충돌 탐지나 자동 링크를 위한 조회까지 접근으로 세면 아무도 쓰지 않은 파편이 자주 쓰는 기억으로 바뀐다. 검색 옵션 `sideEffects`에 `none`을 주면 아무것도 남기지 않고, `access`면 접근 기록만 남긴다(`SearchSideEffects.js`).

`tool_feedback`은 쓴 파편의 가중치를 올리고, 관련 없다고 한 이유와 부족했다고 한 이유를 저장한다. 부족했다는 질문은 세션 동안 기억해 두고 이유에 맞는 다음 호출을 `_meta.hints`로 권한다.

### 다음 할 일 안내

도구 처리기는 안내 후보만 만들고 `lib/tools/guidance.js`가 응답 직전에 고른다.

- 이번 호출에서 일어난 일(거부된 항목, 작업 기억 저장 실패, 다른 곳에서 찾은 결과)은 모두 알린다.
- 권하는 행동은 하나만 넣는다. 저장된 내용이 틀렸을 수 있다는 안내가 먼저고, 지금 답을 찾는 데 필요한 안내가 그다음이다.
- 같은 세션에서 같은 파편으로 이미 준 안내는 다시 주지 않는다.
- 안내 때문에 응답이 실패하면 안 된다. 후보를 만들다 오류가 나면 안내 없이 보낸다.

새 안내를 더할 때는 `guidance.js`의 순서 목록에 신호 이름을 넣는다. 안내에는 바로 부를 수 있는 `example`을 붙이고 서버가 모르는 값은 `<<…>>` 빈자리로 둔다. 빈자리를 채우지 않고 보낸 호출은 거부한다.

### context

`context`는 세션을 시작할 때 불러올 기억을 고른다(`ContextBuilder.js`). 검색어가 없으므로 유사도 대신 중요도와 최근 사용을 본다.

| 구획 | 내용 | 상한 |
|-|-|-|
| 앵커 | 항상 불러오는 기억. 예산이 모자라도 자르지 않는다 | `MEMENTO_CONTEXT_ANCHOR_LIMIT`(기본 20, 최대 30) |
| 핵심 | `preference`, `error`, `procedure`, `decision`. 유형마다 하나를 먼저 넣고 나머지를 온도순으로 채운다 | 15개 |
| 학습 | 회고에서 얻은 교훈 | 3개 |
| 작업 기억 | 이 세션에서 `scope=session`으로 저장한 것 | 10개 |
| 교훈 색인 | 본문 없이 상황 한 줄과 ID. 필요하면 `recall(ids=[...])`로 연다 | `MEMENTO_LESSON_INDEX_LIMIT` |

앵커 자리의 절반(최대 10개)은 현재 workspace의 앵커에 먼저 준다(`MEMENTO_CONTEXT_WORKSPACE_ANCHOR_RESERVE`). 전역 앵커가 많은 키에서 프로젝트 앵커가 밀려나는 일을 막는다.

온도는 중요도에 최근 7일 안에 쓴 기억 0.2, 5번 넘게 읽은 기억 0.15, 교훈 0.3을 더한 값이다. `MEMENTO_USE_SIGNAL=on`이면 읽힌 횟수 대신 에이전트가 직접 지목해 쓴 횟수를 본다. 많이 나온 기억이 또 많이 나오는 순환을 줄이려는 것이다. 선택이 얼마나 달라지는지는 `MEMENTO_CONTEXT_SHADOW_RATE`만큼의 요청에서 견줘 `memento_context_shadow_diff{comparison}`에 남긴다.

다음 파편은 주입하지 않는다.

- 검토 대기이거나 거절된 파편
- 신뢰 등급 1 이하(`MEMENTO_PROVENANCE=on`)
- 근거가 철회되거나 낡은 파생 파편
- 여러 세션에서 실패한 교훈

앵커는 매번 토큰을 쓴다. 그래서 새 앵커를 지정해 앵커의 토큰 합이 `MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET`을 넘으면 순위가 낮은 앵커를 내릴 후보로 알려 준다. 알리기만 할지 일반 파편으로 저장할지는 `MEMENTO_ANCHOR_TOKEN_BUDGET_MODE`가 정한다. 실제로 넣은 토큰은 `memento_injection_tokens{tool}`, 교훈 색인 줄 수는 `memento_context_lesson_index_lines`에서 본다.

## 정리 주기

![파편의 일생](../assets/images/fragment_lifecycle.svg)

정리 주기(consolidation)는 쌓인 기억을 다시 훑어 중요도를 낮추고, 중복을 합치고, 모순을 찾고, 오래 안 쓴 파편을 지운다. 8시간마다 돌고 도구 `memory_consolidate`로 바로 돌릴 수도 있다. `MemoryConsolidator.js`가 32단계를 순서대로 실행한다.

### 단계

| 묶음 | 단계 |
|-|-|
| 수명 | `ttl_transition`(등급 이동), `ema_decay`(활성도 감쇠), `importance_decay`(중요도 감쇠), `expired_delete`(만료 삭제), `retention_expire`(보존 정책 만료), `dead_reference_sweep`(지운 파편을 가리키는 링크 정리), `orphan_copy_sweep`(원본이 사라진 사본 정리), `gc_preview`(삭제 후보 수 집계) |
| 중복 | `split_long_fragments`(긴 파편 나누기), `merge_duplicates`(같은 본문 합치기), `semantic_dedup`(뜻이 같은 파편 합치기), `compress_old_fragments`(오래된 파편 묶기, 기본 꺼짐) |
| 보강 | `embeddings_backfill`(빠진 임베딩), `retro_link`(고립된 파편 연결), `utility_score_update`(유용성 점수), `requeue_high_ema`(자주 쓰는 저평가 파편 재평가), `promote_anchors`(앵커 승격) |
| 일관성 | `detect_contradictions`(모순 탐지), `detect_supersessions`(대체 탐지), `build_digests`(묶음 요약), `session_lessons`(교훈 제안, 기본 꺼짐) |
| 뒷정리 | `process_pending_contradictions`(보류한 모순 처리), `feedback_report`, `feedback_calibration`(피드백으로 점수 보정), `prune_keyword_indexes`(Redis 색인 정리), `collect_stale_fragments`(확인이 필요한 오래된 파편), `purge_stale_reflections`(오래된 회고 정리), `gc_search_events`, `gc_consolidation_changes`, `gc_use_events`(기록 정리), `daily_metrics`(일별 지표), `lesson_probe`(교훈 점검) |

한 단계가 실패해도 다음 단계로 넘어간다. 앞 단계의 LLM 오류 하나로 만료 삭제나 색인 정리까지 멈추면 안 된다. 단계마다 걸린 시간과 결과는 응답의 `stages`에 남는다.

순서를 바꾸면 안 되는 곳이 있다. 중요도 감쇠의 반감기는 활성도(EMA)를 읽으므로 `ema_decay`가 `importance_decay`보다 먼저 돌아야 한다.

같은 프로세스에서 동시에 부르면 뒤의 요청은 앞이 끝날 때까지 기다린다. 기다렸는지와 기다린 시간은 응답의 `queued`, `queueWaitMs`로 알 수 있다.

### 자동 실행을 건너뛰는 조건

할 일이 없을 때도 32단계를 다 돌면 LLM 호출과 DB 부하가 낭비된다. 그래서 자동 실행은 다음 가운데 하나라도 맞을 때만 돈다(`MEMENTO_CONSOLIDATE_GATE_MODE`, 기본 `any`).

- 같은 사례에 풀리지 않은 파편이 5건 이상
- 최근 6시간에 생긴 `related` 링크가 20건 이상
- 지난 실행 뒤 새 파편이 30건 이상

`all`이면 모두 맞아야 하고 `off`면 항상 돈다. 조건을 확인하다 오류가 나면 실행한다. 결과는 `memento_consolidate_gate_allowed_total`, `memento_consolidate_gate_blocked_total`과 관리 API `/stats`에서 본다.

### 등급 이동

`ttl_transition`은 파편의 등급을 바꾼다(`FragmentGC.js`).

| 조건 | 옮기는 등급 | 이유 |
|-|-|-|
| `preference` | `permanent` | 사용자의 선호는 오래되어도 유효하다 |
| 살아 있는 링크가 5개 이상 | `permanent` | 여러 기억을 잇는 중심이라 지우면 그래프가 끊긴다 |
| 중요도 0.8 이상이고 품질 확인됨 | `permanent` | 평가하지 않은 파편은 앵커이거나 중요도 0.9 이상이어야 한다 |
| `warm`이고 중요도 0.3 미만이거나 30일 동안 안 읽음 | `cold` | |
| `permanent`이고 중요도 0.5 미만, 180일 동안 안 읽음 | `cold` | 앵커와 `preference`는 빼고, 한번 승격한 파편이 영원히 남지 않게 한다 |

앵커 승격(`promote_anchors`)은 등급이 아니라 앵커 여부를 바꾼다. 10번 이상 읽히고 중요도가 0.8 이상인 파편이 대상이고, `MEMENTO_AUTO_PROMOTE_ANCHORS`로 켜고 끈다(현재 값은 `mcp_anchor_auto_promotion_enabled`).

품질 평가에서 떨어진 파편(`quality_verified=false`)은 중요도가 높아도 승격하지 않는다. 평가하지 못한 파편은 `false`가 아니라 NULL로 둬야 한다. `false`로 채우면 LLM이 잠시 멈췄던 동안 저장한 기억이 영영 승격되지 못한다.

### 활성도와 중요도 감쇠

활성도 `ema_activation`은 얼마나 최근에 자주 읽었는지를 나타낸다. 읽을 때마다 `0.3 × (지난 접근 뒤 초)^-0.5 + 0.7 × 이전 값`으로 바꾼다. 사람의 기억이 시간의 거듭제곱에 따라 흐려진다는 ACT-R 모델의 식이고, 0.3을 곱해 한 번의 접근으로 값이 튀지 않게 한다. 60일 동안 읽지 않으면 0으로 만들고 30~60일이면 한 번 절반으로 줄인다.

중요도는 유형마다 다른 반감기로 줄어든다(`decay.js`).

| 유형 | 반감기 | 이유 |
|-|-|-|
| `procedure` | 30일 | 명령과 절차는 환경이 바뀌면 빨리 낡는다 |
| `error` | 45일 | |
| `fact`, `episode` | 60일 | |
| `decision`, `relation` | 90일 | 결정의 이유는 오래 유효하다 |
| `preference` | 120일 | |

활성도가 높으면 반감기가 최대 2배로 늘어난다. 중요도는 0.05 아래로 내려가지 않고, 앵커와 `permanent`는 줄이지 않는다. 마지막으로 줄인 시각(`last_decay_at`) 이후에 지난 만큼만 적용하므로 하루에 여러 번 돌려도 결과가 같다.

### 만료 삭제

만든 지 7일이 지났고 앵커, `permanent`, 휴지통의 파편이 아니면서 다음 가운데 하나에 맞으면 지운다.

| 대상 | 조건 |
|-|-|
| 모든 유형 | 유용성 점수 0.15 미만이고 60일 동안 안 읽음 |
| 모든 유형 | 중요도 0.1 미만이고 만든 지와 마지막으로 읽은 지 90일이 지났으며 링크가 2개보다 적음 |
| `fact`, `decision` | 중요도 0.2 미만, 읽은 적 없음, 링크 없음, 30일 경과 |
| 해결한 `error` | 중요도 0.3 미만, 30일 경과 |
| 유형이 빈 파편 | 중요도 0.2 미만 |

한 주기에 4000건(`MEMENTO_GC_MAX_DELETE_PER_CYCLE`), 60초(`MEMENTO_GC_TIME_BUDGET_MS`)까지만 지운다. 한꺼번에 지우면 사용자의 저장과 검색이 행 잠금을 기다리므로 100건씩 나누고, 잠금을 3초 안에 얻지 못한 묶음은 다음 주기로 넘긴다. 남은 후보 수는 `memento_gc_backlog`에 나온다. 이 값이 계속 늘면 상한을 올린다.

키나 workspace마다 보존 기간을 정할 수 있고(`key_retention_policies`) 그 만료는 `retention_expire`가 처리한다.

### 보존 모드

운영자가 자동 정리를 원하지 않으면 보존 모드를 `manual`로 둔다(`RetentionGuard.js`). 전역(`MEMENTO_RETENTION_MODE`, `MEMENTO_RETENTION_AUTO_AFTER`), 키, workspace 가운데 하나라도 `manual`이면 그 범위는 `manual`이다.

| 모드 | 동작 |
|-|-|
| `auto`(기본) | 모든 단계를 실행한다 |
| `manual` | 나누기, 합치기, 묶기, 자동 만료, 회고 정리를 건너뛴다. 감쇠와 승격, `forget`, 관리자가 정한 보존 기간은 그대로 적용한다 |

건너뛴 단계는 `memento_lifecycle_skipped_total{stage,reason}`에 나온다. 살아 있는 `part_of` 묶음에 속한 조각은 `auto`에서도 만료 삭제, 강등, 압축을 하지 않는다(`MEMENTO_RETENTION_PROTECT_PART_OF`). 조각 하나가 빠지면 묶음 전체를 읽을 수 없기 때문이다.

파편을 닫거나 지우는 단계를 새로 만들 때는 `lifecycleGuardSql`과 `partOfGuardSql`을 조건에 넣어야 한다.

### 의미 중복 병합

`semantic_dedup`은 topic, workspace, 키가 같은 파편끼리 벡터를 비교해 뜻이 같은 것을 합친다(`SemanticDedup.js`). 기준은 코사인 0.92와, 그 키의 파편을 무작위로 짝지은 유사도의 상위 1% 값 가운데 큰 쪽이다. 모델에 따라 무관한 글도 0.9를 넘기 때문에 고정값만 쓰면 안 된다.

"포트 8080"과 "포트 9090"은 벡터가 거의 같지만 다른 사실이다. 그래서 숫자, 경로, 버전, 식별자가 남는 쪽 파편에도 들어 있는지 확인하고, 하나라도 빠지면 합치지 않는다(`consolidate-gate.js`). 앵커는 합치지 않는다. 합치면 최근 파편을 남기고 다른 쪽은 지우지 않고 닫는다.

이전 주기에 합칠 것이 없던 묶음은 내용이 바뀌기 전까지 다시 비교하지 않는다(`MEMENTO_DEDUP_SKIP_UNCHANGED`). 시간 상한은 `DEDUP_TIME_BUDGET_MS`(기본 20분)다.

### 긴 파편 나누기

가져오기나 옛 설정으로 들어온 300자 넘는 파편은 LLM으로 2~8개의 짧은 파편으로 나눈다. 한 주기에 10건까지다. 나눈 결과가 다음에 해당하면 원본을 그대로 둔다(`split-gate.js`).

- 파일 이름, 경로, 코드 이름, 수치가 나눈 파편 어디에도 없다.
- 무엇에 관한 문장인지 알 수 없다. 주어가 빠졌거나 대명사로 시작한다.
- 원본에 없던 단정이나 추측이 들어갔다.

실패한 파편은 24시간 뒤에 다시 시도하고, 거듭 실패하면 간격을 3배, 7배로 늘린다. 건너뛴 이유와 실패한 단계는 `memento_consolidate_split_skipped_total`, `memento_consolidate_split_step_failed_total`로 센다. 나눈 원본은 지우지 않고 닫으므로 되돌릴 수 있다.

### 묶음 요약, 교훈, 일별 지표

`build_digests`(`MEMENTO_DIGEST`)는 LLM 없이 원문을 한 줄씩 모은 요약을 `fragment_digest`에 만든다. topic별 시간순 기록과 사용자 선호 목록이 있다. "이 프로젝트에서 무슨 일이 있었나" 같은 질문은 검색 상위 몇 건만으로 답이 모이지 않기 때문이다. 원본이 하나라도 닫히면 요약을 지우고 다시 만든다.

`session_lessons`(`MEMENTO_SESSION_LESSONS`, 기본 꺼짐)는 끝까지 간 사례에서 다른 작업에도 쓸 교훈을 LLM으로 뽑는다. 제안은 언제나 검토 대기로 저장하고 사람이 승인해야 context에 들어간다.

검색 이벤트는 30일 뒤 지워지므로 `daily_metrics`가 하루에 한 번 키별 비율을 `memory_daily_metrics`에 남긴다. 기억이 실제로 쓰이는지 길게 볼 때 이 표를 조회한다.

| 이름 | 비율 |
|-|-|
| `observed_use_rate` | `recall`이 돌려준 파편 가운데 그날 쓰인 것 |
| `feedback_report_rate` | 검색 가운데 `tool_feedback`을 받은 것 |
| `lesson_return_rate` | 검색 가운데 교훈이 하나라도 나온 것 |
| `lesson_helped_rate` | 적용한 교훈 가운데 도움이 된 것 |
| `unused_30d_rate` | 만든 지 30일이 되도록 한 번도 쓰이지 않은 파편 |

`lesson_probe`는 교훈이 제 상황에서 나오는지 하루에 한 번 점검해 같은 표에 `lesson_probe`로 남긴다. 자기 cue로 찾아도 상위 5건에 들지 않는 교훈, 비슷한 절차가 따로 있는 교훈, "적용할 수 없었다"는 보고가 두 번 이상 쌓인 교훈이 나온다.

### 되돌리기

정리 주기가 파편을 바꾸거나 닫으면 바꾸기 전 값을 `consolidation_changes`에 남긴다(`ChangeLog.js`). 관리 콘솔이나 `POST /v1/internal/model/nothing/consolidation/cycles/:id/rollback`으로 한 주기를 통째로 되돌린다.

이력은 변경과 같은 SQL 문장에서 써야 한다. 따로 쓰면 둘 사이에 프로세스가 죽었을 때 되돌릴 수 없는 변경이 남는다. 정리 단계에서 파편을 닫을 때는 `closeWithLogSql`을 쓴다. 완전히 지운 파편은 되돌리지 못한다.

## 데이터 모델

모든 표는 `agent_memory` 스키마에 있다. 새로 설치하면 `lib/memory/memory-schema.sql`이 기본 표를 만들고 `lib/memory/migrations/`의 SQL이 나머지를 더한다. 열 전체는 이 두 곳에서 확인한다.

### 기억

| 표 | 내용 |
|-|-|
| `fragments` | 파편. 아래에서 열을 설명한다 |
| `fragment_links` | 파편 사이의 관계. `relation_type`, `weight`, `producer`(만든 경로), `deleted_at`(끊은 링크), `quarantine_state` |
| `fragment_versions` | `amend` 하기 전의 내용 |
| `fragment_lineage` | 파생 파편과 원본의 관계(`split`, `lesson`) |
| `fragment_evidence`, `case_events`, `case_event_edges` | 사례 이벤트, 이벤트 사이 관계, 이벤트의 근거 파편 |
| `fragment_segment`, `fragment_synthetic_query` | 구간 임베딩, 검색용 질문과 그 벡터 |
| `fragment_digest` | 규칙으로 만든 묶음 요약 |
| `fragment_claims` | 본문에서 뽑은 주장(주어, 서술어, 긍정·부정) |
| `fragment_trash` | 휴지통과 보류함 |
| `morpheme_dict` | 형태소와 그 벡터 |
| `idempotency_records` | 멱등 키로 저장한 응답 |

### 신호와 정리

| 표 | 내용 |
|-|-|
| `search_events` | 검색마다 후보 수, 고른 파편, 계층별 걸린 시간. 질문 원문은 없다 |
| `tool_feedback`, `tool_feedback_fragments`, `task_feedback` | 도구 결과와 작업 결과 평가 |
| `fragment_use_events` | 에이전트가 파편을 직접 지목해 쓴 기록 |
| `lesson_outcomes` | 교훈을 적용한 결과 |
| `search_param_thresholds` | 배운 유사도 기준 |
| `consolidation_changes` | 정리 주기가 바꾼 내용. 되돌리기에 쓴다 |
| `link_reconsolidations` | 링크 가중치를 바꾼 이력 |
| `conflict_resolutions` | 모순을 사람이 정리한 기록 |
| `memory_daily_metrics`, `usage_daily_counts` | 일별 지표와 기능별 사용량 |
| `embedding_profile`, `embedding_rebuilds` | 현재 임베딩 모델과 교체 진행 상태 |

### 접근과 운영

| 표 | 내용 |
|-|-|
| `api_keys`, `api_key_secrets`, `api_key_usage` | 키 설정, 비밀값 해시(회전 중에는 두 개), 일별 사용량 |
| `api_key_groups`, `api_key_group_members` | 키 그룹, 멤버 권한과 공유 workspace |
| `key_retention_policies`, `key_workspace_aliases` | 보존 정책, workspace 별칭 |
| `admin_users`, `admin_sessions`, `admin_role_bindings`, `admin_recovery_codes`, `admin_identities` | 관리자 계정, 로그인 세션, 역할, 복구 코드, 연결된 로그인 수단 |
| `admin_audit_events` | 감사 기록 해시 체인 |
| `admin_jobs`, `admin_job_items` | 관리 콘솔의 여러 파편 작업과 항목별 결과 |
| `memory_review_decisions` | 검토 결정 기록 |
| `import_jobs`, `import_job_batches` | 이어서 할 수 있는 가져오기 |
| `server_settings`, `server_setting_revisions`, `server_instances`, `settings_attention_acks` | 관리 화면에서 바꾼 설정, 변경 이력, 실행 중인 서버, 확인한 알림 |
| `outbox_events` | 나중에 처리할 이벤트 |
| `oauth_clients` | 등록한 OAuth 클라이언트 |

### `fragments`의 핵심 열

| 열 | 뜻 |
|-|-|
| `id` | `frag-`로 시작하는 문자열. 타입이 TEXT이므로 SQL에서 `::text[]`로 넘긴다. `::uuid`로 바꾸면 오류가 난다 |
| `content`, `content_hash` | 본문과 중복 판정용 해시 |
| `topic`, `keywords`, `content_tokens` | 주제, 키워드 배열, 본문 낱말 색인(`tsvector`) |
| `type`, `importance`, `ttl_tier`, `is_anchor` | 유형, 중요도(0~1), 보존 등급, 앵커 여부 |
| `key_id`, `workspace`, `agent_id` | 격리 단위. `key_id`가 NULL이면 마스터 키, `workspace`가 NULL이면 전역 |
| `valid_from`, `valid_to`, `superseded_by` | 유효 기간과 대체한 파편. `valid_to`가 있으면 닫힌 파편이라 검색에 나오지 않는다 |
| `created_at`, `mention_time`, `event_time`, `event_time_end`, `event_time_precision` | 저장한 시각, 말한 시각, 사건이 일어난 시각 |
| `access_count`, `accessed_at`, `ema_activation`, `utility_score`, `quality_verified` | 사용 기록과 품질 |
| `assertion_status` | `observed`, `inferred`, `verified`, `rejected` |
| `case_id`, `session_id`, `goal`, `phase`, `resolution_status`, `outcome` | 사례와 작업 상태 |
| `origin`, `trust_tier`, `review_state`, `support_state` | 출처, 신뢰 등급, 검토 상태, 근거 상태 |
| `affect` | 저장할 때 붙인 감정 표시 |
| `embedding`, `morpheme_indexed` | 본문 벡터, 형태소 등록 완료 여부 |

시각을 셋으로 나눈 이유는 묻는 것이 다르기 때문이다. "지난주에 저장한 기억"은 `created_at`, "3월에 있었던 장애"는 `event_time`을 봐야 한다. 감쇠와 만료는 서버가 적은 시각으로만 계산하고, 어느 말이 나중인지 따질 때는 말한 시각을 쓴다(`WorldTime.js`).

### 색인

- 벡터 색인은 HNSW다(`m=16`, `ef_construction=128`). 검색할 때 `hnsw.ef_search`를 80으로 두고, 키 조건으로 걸러진 만큼 더 찾도록 `hnsw.iterative_scan=relaxed_order`를 쓴다.
- 차원이 2000을 넘는 모델은 `halfvec`으로 저장한다. pgvector의 HNSW가 `vector` 타입을 2000차원까지만 색인하기 때문이다.
- `keywords`와 `content_tokens`에는 GIN 색인을 쓴다.

접근 횟수처럼 자주 바뀌는 열은 색인에 넣지 않는다. 색인에 든 열을 고치면 PostgreSQL의 HOT 갱신을 쓸 수 없어 읽기만 해도 표가 빠르게 부푼다.

### 마이그레이션

`npm run migrate`가 번호순으로 실행하고 적용한 파일을 `schema_migrations`에 적는다. 파일 하나가 트랜잭션 하나라서 중간에 실패하면 그 파일의 변경은 남지 않는다. 표를 바꾸는 계정이 따로 있으면 `MEMENTO_DB_OWNER_URL`로 접속한다. 큰 표에서 잠금을 줄이는 방법은 [operations/online-migration.md](operations/online-migration.md)에 있다.

서버는 적용하지 않은 마이그레이션이 있어도 뜬다. 새 열이나 표를 쓰는 코드는 없을 때의 동작도 정해야 한다.

### 행 수준 보안

`fragments`와 파생 표에는 행 수준 보안(RLS) 정책이 걸려 있다. 정책은 트랜잭션에 넣은 `app.current_key_id`, `app.current_key_ids`, `app.current_agent_id`를 보고 다른 키의 행을 숨긴다.

PostgreSQL은 표 소유자에게 RLS를 적용하지 않는다. 그래서 설치 방식에 따라 막는 곳이 다르다.

| DB 계정 | 격리하는 곳 |
|-|-|
| 표 소유자(기본 설치) | 질의에 붙는 조건(`lib/memory/keyScope.js`) |
| 읽고 쓰기만 하는 계정(`memento_app`) | 질의 조건과 DB 정책 둘 다 |

계정을 나누는 절차와 켜졌는지 확인하는 법은 [operations/row-level-security.md](operations/row-level-security.md)에 있다.

계정을 나눈 설치에서는 범위를 밝히지 않은 질의가 행을 하나도 보지 못한다. 오류가 아니라 빈 결과로 나오므로 놓치기 쉽다. 다음 규칙을 지킨다.

- 벡터를 쓰거나 트랜잭션이 필요한 질의는 `queryWithAgentVector`를 쓴다.
- 풀로 바로 보내는 질의는 `queryScoped(db, sql, params, subject)`를 쓴다.
- 요청 권한은 `withSessionRowAuthorization`이 요청 전체에 걸어 준다. 요청 밖에서 도는 작업은 `ROW_SUBJECT`로 누구의 권한인지 직접 밝힌다.
- 행 수준 정책을 새로 만들 때는 설정값을 `(SELECT current_setting(...))`으로 감싼다. 감싸지 않으면 행마다 다시 계산해 검색이 느려진다.

## 세션, 인증, 격리

### 자격 증명

서버는 다음 순서로 자격 증명을 찾는다(`lib/auth.js`).

1. `memento-access-key` 헤더
2. `Authorization: Bearer`. 마스터 키, OAuth 토큰, API 키 순서로 맞춰 본다
3. `initialize` 본문의 `params.accessKey`

인증 결과의 `isMaster`만 보고 마스터인지 판단한다. `keyId`가 비어 있다고 마스터로 보면 안 된다. 인증을 끈 서버나 키에 묶이지 않은 토큰도 `keyId`가 비어 있기 때문이다.

거부한 이유는 `key_expired`, `key_revoked`, `key_rotated`, `invalid_key`, `cidr_denied`(키에 정한 IP 대역 밖), `store_unavailable`(키 저장소 조회 실패), `oauth_nonapikey_denied`(키에 묶이지 않은 토큰) 가운데 하나로 기록한다. 거부 횟수는 `memento_auth_denied_total`에 나온다.

API 키는 해시만 저장한다. 키를 회전하면 정해진 유예 시간 동안 옛 비밀값과 새 비밀값을 함께 받고(`api_key_secrets`), 유예가 끝나면 옛 값을 거부한다.

### 세션

| 항목 | 값 |
|-|-|
| 수명 | 마지막 요청부터 30일(`SESSION_TTL_MINUTES`) |
| 저장 위치 | 프로세스 메모리와 Redis |
| 만료 정리 | 5분마다 |
| 프로토콜 버전 | `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` |

서버가 다시 떠도 클라이언트는 쓰던 세션 ID를 계속 보낸다. 이때 404로 돌려보내면 많은 커넥터가 다시 초기화하지 않고 멈춘다. 그래서 다음 순서로 세션을 되살린다(`mcp_session_recovery_total{result}`).

1. 메모리에서 찾는다.
2. Redis에서 복원한다.
3. 요청에 유효한 자격 증명이 있으면 같은 ID로 새 세션을 만든다.

되살릴 때 지키는 조건이 있다.

- ID가 서버가 발급하는 형식(UUID)이 아니면 되살리지 않는다(`MEMENTO_SESSION_ID_POLICY`). 클라이언트가 정한 값으로 세션을 만들면 남이 추측할 수 있는 ID가 생긴다.
- 자격 증명의 주인이 원래 세션의 주인과 다르면 403으로 거부한다.
- 되살리지 못하면 404를 돌려주고 `mcp_session_404_total`로 센다. 클라이언트는 `initialize`부터 다시 시작한다.
- 닫았는데 Redis에서 지우지 못한 세션은 수명이 끝날 때까지 복원하지 않는다.
- 키 저장소를 조회하지 못한 것과 키가 틀린 것을 구분한다. 조회 실패는 `MEMENTO_AUTH_STORE_UNAVAILABLE_STATUS=503`으로 두면 `Retry-After`와 함께 503으로 답한다.

어떤 커넥터는 세션 헤더를 버리고 요청마다 `initialize`를 보낸다. 같은 토큰이면 있던 세션을 다시 써서 세션이 끝없이 늘지 않게 한다. `X-Memento-Workspace`가 다르면 세션도 나눈다. 토큰 원문은 저장하지 않고 해시만 비교에 쓴다.

지원하지 않는 프로토콜 버전은 400으로 거부하고 `mcp_protocol_version_rejected_total{version}`로 센다. 요청 헤더의 버전이 세션과 다르면 헤더 값에 맞춘다(`mcp_protocol_version_reanchored_total{from,to}`). 확인하지 않은 버전 문자열은 세션, Redis, 지표 라벨에 넣지 않는다. 처음 협상한 버전은 `mcp_protocol_version_negotiations_total`, 아직 지원하지 않는 새 방식의 요청은 `memento_modern_protocol_attempts_total`로 센다.

### 요청마다 다시 확인하는 것

세션 ID만 알면 남의 기억을 읽을 수 있어서는 안 된다. 그래서 세션이 있어도 요청마다 자격 증명을 본다(`session-credential.js`, `MEMENTO_SESSION_CREDENTIAL_CHECK`). 없거나 무효이면 401, 다른 주인의 것이면 403이다.

키를 폐기하거나 권한을 바꾸면 열려 있는 세션에도 반영해야 한다. 키 상태를 30초마다 다시 읽고(`MEMENTO_SESSION_KEY_RECHECK_MS`), 관리 API로 바꾼 것은 Redis 채널 `memento-mcp:key-invalidate`로 모든 프로세스에 바로 알린다. 키 상태를 캐시하는 코드를 추가하면 `lib/keys/invalidation.js`에 함께 등록한다.

### 브라우저 요청

| 검사 | 기본값 | 막는 것 |
|-|-|-|
| Origin(`MCP_STRICT_ORIGIN`) | 켜짐. Origin이 없거나, 루프백이거나, 허용 목록에 있으면 통과 | 웹 페이지가 사용자의 로컬 서버를 부르는 DNS rebinding. 거부는 `mcp_origin_rejected_total{origin}` |
| CORS(`MEMENTO_CORS_MODE`) | `allowlist` | 허용하지 않은 사이트가 응답을 읽는 것. 거부는 `memento_cors_denied_total{reason}` |

허용 목록은 `ALLOWED_ORIGINS`와 `OAUTH_TRUSTED_ORIGINS`에 적는다.

### 속도 제한

키마다, 키가 없으면 IP마다 요청 수를 센다. `initialize`는 인증하기 전에 IP로 먼저 막는다. 인증 자체가 DB 조회이므로 뒤에 두면 잘못된 키를 쏟아붓는 요청이 DB를 붙잡는다.

| 지표 | 세는 것 |
|-|-|
| `mcp_initialize_ip_rate_limited_total` | 인증 전에 막은 `initialize` |
| `mcp_sse_rate_limited_total` | 막은 SSE 연결 |
| `mcp_quota_cache_pass_total` | 저장 상한을 잠금 없이 통과한 저장 |

### OAuth

OAuth 토큰은 API 키를 대신하는 수단이다. 키에 묶이지 않은 토큰은 인증을 끈 서버에서만 받는다. 키 없이 발급된 토큰이 통하면 누구의 기억인지 정할 수 없기 때문이다(`mcp_oauth_nonapikey_rejected_total`).

키에 묶는 방법은 두 가지다.

- `/token` 요청의 `client_secret`에 API 키를 넣는다.
- 관리 화면에서 키에 연결한 OAuth 클라이언트를 만든다. 이름이 `apikey:<uuid>`이고 서버가 정한 `client_id`의 끝자리가 그 키와 맞아야 한다(`mcp_oauth_bound_client_authenticated_total`).

지키는 규칙은 다음과 같다(`lib/oauth.js`).

| 규칙 | 이유 |
|-|-|
| API 키 원문을 `client_id`로 받지 않는다 | `client_id`는 주소, 로그, 토큰 기록에 남는 값이다 |
| PKCE는 `S256`만 받는다 | `plain`은 인가 코드를 가로챈 쪽이 그대로 쓸 수 있다 |
| 인가 코드는 10분 동안 한 번만 쓸 수 있다 | 코드가 새어 나가도 쓸 수 있는 시간이 짧다 |
| `resource`가 이 서버가 아니면 거부한다 | 다른 서버용 토큰이 여기서 통하지 않게 한다 |
| 키를 회전하면 옛 토큰을 거부한다 | 유출 때문에 회전했다면 옛 토큰도 막아야 한다 |
| 접근 토큰은 쓸 때마다 수명을 연장한다. 기본은 세션과 같은 30일이고 갱신 토큰은 60일이다 | 계속 쓰는 커넥터가 중간에 다시 로그인하지 않게 한다 |
| 리다이렉트는 루프백, `OAUTH_TRUSTED_ORIGINS`, `OAUTH_ALLOWED_REDIRECT_URIS`에만 보낸다 | 인가 코드가 다른 사이트로 새지 않게 한다 |

등록하지 않은 클라이언트가 신뢰하지 않는 주소로 인가를 요청하면 자동으로 등록하지 않고 거부한다(`mcp_oauth_auto_register_blocked_total`). `MCP_ALLOW_AUTO_DCR_REGISTER`를 켜면 등록한다. `client_id`가 https 주소면 그 주소의 클라이언트 문서(CIMD)를 읽는다. 이때 서버가 내부 주소를 대신 읽어 주는 통로가 되지 않도록 사설·루프백 주소와 리다이렉트를 거부하고, 64KB와 5초로 제한한다(`oauth-client-metadata.js`).

### 도구 권한

권한은 `read`, `write`, `admin`과 출처를 믿는다는 표시인 `trusted_origin`이 있다. `lib/rbac.js`의 `TOOL_PERMISSIONS`에 없는 도구는 마스터 키도 부를 수 없다. 새 도구를 추가하면서 권한을 빠뜨리면 아무나 부르게 되는 일을 막는다. 거부는 `memento_rbac_denied_total{tool,reason}`에 나온다.

세션 모드는 `tools/list`에 보이는 도구를 줄인다(`lib/memory/modes/*.json`). 목록에서 숨길 뿐이고 호출은 도구 권한이 막는다. 요청 헤더 `X-Memento-Mode`, `initialize`의 `params.mode`, 키의 `default_mode` 순으로 정한다.

| 모드 | 숨기는 도구 |
|-|-|
| `recall-only` | 저장, 수정, 삭제, 링크, `reflect`, `memory_consolidate` |
| `write-only` | `recall`, `context`, 이력과 그래프 조회, 통계 |
| `audit` | 저장, 수정, 삭제, 링크, `reflect`. 마스터 전용 |
| `onboarding` | 숨기지 않고 안내 문구만 바꾼다 |

### 격리 단위

| 단위 | 읽을 수 있는 범위 |
|-|-|
| 키 | 자기 키의 파편. 그룹에 속하면 허락받은 멤버의 파편도 읽는다. 마스터 키는 전부 |
| workspace | 지정한 workspace와 전역. `allWorkspaces`를 주면 키가 볼 수 있는 전체 |
| agent | 지정하지 않으면 `default`만, 지정하면 그 agent와 `default` |

세 단위 모두 SQL 조건으로 건다. 파편을 읽거나 고치는 질의에 `lib/memory/keyScope.js`의 조건이 빠지면 다른 사용자의 기억이 새어 나간다. 결과를 받은 뒤 코드에서 거르는 방식은 개수, 순위, 페이지 수로 다른 키의 존재가 드러나므로 쓰지 않는다.

범위 밖의 파편을 고치려 하면 "찾을 수 없음"으로 답한다. "권한 없음"으로 답하면 그 ID가 있다는 사실을 알려 주게 된다. 막은 횟수는 `memento_tenant_isolation_blocked_total{component}`로 센다. 이 값이 0이 아니면 범위를 잘못 넘기는 코드가 있는지 확인한다.

workspace는 요청 인자, 세션 값, 키의 기본값 순으로 정한다. 쓸 때 셋 다 없으면 거부한다(`MEMENTO_MISSING_WORKSPACE`). 조용히 전역으로 저장하면 한 프로젝트의 사실이 모든 프로젝트에 나온다. 키에 허용한 workspace 밖을 읽거나 쓰면 `-32001`로 거부한다(`memento_workspace_read_authz_total`).

`system`과 `admin`은 DB 정책에서 전체를 보는 agent 이름이라 클라이언트가 쓸 수 없다(`MEMENTO_RESERVED_AGENT_IDS`). agent에 묶이지 않은 옛 세션은 `MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE`로만 허용하고 `mcp_legacy_unbound_agent_scope_total`로 센다.

### 키 그룹

그룹은 여러 키가 기억을 함께 쓰는 단위다. 멤버마다 권한을 준다(`lib/memory/groupGrants.js`).

| 권한 | 뜻 |
|-|-|
| `read` | 다른 멤버의 공유 파편을 읽는다 |
| `share` | 자기 파편을 다른 멤버에게 보인다. 공유할 workspace를 64개까지 고를 수 있다 |
| `link` | 다른 멤버의 파편과 링크를 만든다 |
| `amend`, `forget` | 다른 멤버의 파편을 고치거나 지운다 |

기본은 `read`, `share`, `link`다. 읽으려면 같은 그룹에서 내게 `read`가, 상대에게 `share`가 있어야 한다. 여러 그룹에 속하면 그룹마다 따로 판정해서 합친다. 한 그룹의 `read`와 다른 그룹의 `share`를 섞으면 아무도 허락하지 않은 공유가 생긴다.

다른 멤버의 파편은 검색 점수를 0.9배로 낮춘다. 그룹에 저장 상한이 있으면 멤버 전체의 파편 수로 판정한다.

## LLM과 임베딩 계층

### 제공자 체인

LLM은 `lib/llm/index.js`를 거쳐서만 부른다. `LLM_PRIMARY`(기본 `gemini-cli`)를 먼저 부르고, 실패하면 `LLM_FALLBACKS`에 적은 순서로 넘어간다. 제공자 이름과 설정은 [operations/llm-providers.md](operations/llm-providers.md)에 있다.

| 장치 | 동작 | 이유 |
|-|-|-|
| 회로 차단기 | 1분 안에 5번 실패하면 1분 동안 건너뛴다. 인증 오류면 1시간 | 죽은 제공자를 기다리느라 요청마다 시간 초과가 쌓이지 않게 한다 |
| 429 대기 | 서버가 알려 준 시간과 0.5~2초 가운데 긴 쪽(최대 60초) | |
| 동시 실행 상한 | 제공자마다 따로 둔다. Ollama 16, CLI 1 | CLI는 부를 때마다 프로세스가 떠서 여러 개를 띄우면 메모리가 모자란다 |
| 대기 상한 | 30초 안에 자리가 나지 않으면 다음 제공자로 | |
| 토큰 예산 | `LLM_TOKEN_BUDGET_INPUT`, `LLM_TOKEN_BUDGET_OUTPUT`을 넘으면 부르지 않는다 | 정리 주기가 비용을 한꺼번에 쓰지 않게 한다 |

회로 상태는 Redis에 두어 프로세스끼리 공유한다. Redis를 쓰지 못하면 막히지 않은 것으로 본다.

제공자를 추가할 때는 `providers/`에 파일을 만들고 `registry.js`와 `provider-names.js`에 함께 적는다. 두 목록이 다르면 서버가 뜨지 않는다. 설정 검사는 이름 목록만 읽고 실행은 레지스트리를 읽으므로, 어긋나면 "설정은 맞는데 호출할 때 실패"하는 상태가 되기 때문이다.

### 외부 전송 관문

기억 본문이 허락 없이 외부 서비스로 나가면 안 된다. LLM 호출은 모두 `EgressGate.js`를 지난다.

1. 본문에서 비밀값과 개인정보를 가린다.
2. 호출하는 단계와 키의 정책으로 보낼 수 있는 제공자를 정한다.
3. 외부로 보낼 때는 감사 이벤트 `audit.llm.egress`를 outbox에 먼저 기록한다. 기록하지 못하면 보내지 않는다.

모순 판정(`contradiction`), 자동 회고(`auto_reflect`), 품질 평가(`evaluate`), 나누기(`split`), 역질의(`synthetic_query`), 형태소(`morpheme`)는 설정한 제공자를 모두 쓸 수 있고, 등록하지 않은 단계는 로컬 제공자만 쓴다. LLM을 부르는 단계를 새로 만들 때 등록을 잊어도 본문이 밖으로 나가지 않는다. CLI 제공자는 이 서버에서 실행하지만 본문을 외부 서비스로 보내므로 외부로 본다.

키마다 정책을 걸면(`api_keys.egress_policy`) 로컬만 쓰거나, 승인한 제공자만 쓰거나, 특정 workspace에만 허용할 수 있다. 보낼 곳이 남지 않으면 그 단계만 건너뛴다. 호출 수, 바이트, 가린 횟수, 건너뛴 횟수는 `memento_llm_egress_calls_total`, `memento_llm_egress_bytes_total`, `memento_llm_egress_masked_total`, `memento_llm_egress_skipped_total`에 나온다. `MEMENTO_OUTBOX=off`면 감사 기록 없이 보내고 결과를 `sent_unaudited`로 센다.

### 본문 임베딩

저장은 임베딩을 기다리지 않는다. 파편을 먼저 저장하고 `EmbeddingWorker`가 5초마다 큐에서 32건씩 꺼내 채운다. 임베딩 API가 멈춰도 저장은 되고, 그동안 저장한 파편은 키워드 검색으로 찾는다.

- API 한 번에 200건이나 256KB까지 담는다. 본문을 하나씩 보내면 왕복 시간이 대부분을 차지하고, 너무 크게 묶으면 제공자가 요청 전체를 거부한다.
- 실패하면 2초 간격으로 세 번 시도한다.
- 한 건 때문에 묶음 전체가 거부되면 오류 문구에서 몇 번째인지 읽어 그 파편만 `queue:<큐 이름>:dead`로 옮기고 나머지를 다시 보낸다. 번호를 읽지 못하면 한 건씩 보낸다.
- 저장할 때 `content_hash`가 큐에 넣을 때와 같은지 확인한다. 임베딩하는 사이에 본문이 바뀌었으면 옛 벡터를 쓰지 않는다.
- 큐에서 빠진 파편은 5분마다 도는 백필이 채운다.

벡터는 본문으로만 만들고 topic과 키워드는 넣지 않는다. 코드 블록은 `[CODE]`로 줄인다. 저장할 때와 검색할 때 같은 함수(`prepareTextForEmbedding`)로 다듬어야 캐시를 함께 쓰고 유사도도 맞는다.

임베딩은 캐시한다(`EmbeddingCache.js`). 프로세스 메모리에 512건(`MEMENTO_EMBEDDING_MEMORY_CACHE_SIZE`), 그 뒤에 Redis를 둔다. 캐시 키에 제공자, 모델, 차원, 주소를 넣어 모델을 바꾼 뒤 옛 벡터가 나오지 않게 한다. 임베딩 호출은 한 번에 6개까지만 보내고(`EMBEDDING_CONCURRENCY`), 3초 넘게 기다린 호출은 포기한다(`mcp_embedding_semaphore_wait_exceeded_total`). 검색 중이었다면 키워드 검색 결과로 답한다.

모델에 따라 관련 없는 글끼리도 유사도가 높게 나온다. 유사도를 기준값과 비교하는 코드를 쓸 때는 고정 숫자 대신 모델의 하한과 키 표본에서 얻은 하한을 쓴다(`pairFloor`, `SimilarityFloor.js`).

### 모델 교체

모델이 다르면 벡터끼리 비교할 수 없다. 그래서 모델을 바꾸려면 저장된 벡터를 모두 다시 만들어야 한다. 관리 화면에서 바꾸면 서버가 옛 벡터로 검색을 계속하는 동안 새 벡터를 여벌 열에 채우고, 다 채우면 운영자가 적용할 때 바꿔 끼운다(`embedding/rebuild.js`).

상태는 `running`(만드는 중), `ready`(적용 대기), `swapped`(적용함), `paused`, `cancelled`다. 새 설정으로 뜨지 못하면 이전 열로 되돌린다. 절차는 [embedding.md](embedding.md)에 있다.

### 형태소 분석

한국어는 조사가 붙어 낱말이 그대로 일치하지 않는 일이 많다. "서버를", "서버가"를 "서버"로 찾으려면 형태소로 나눠야 한다. 기본은 서버에 든 분석기이고(`MEMENTO_MORPHEME_TOKENIZER=local`), 일본어와 중국어도 나눈다. 분석기를 읽지 못하면 공백과 규칙으로 나누고 검색은 계속된다.

형태소의 벡터는 `morpheme_dict`에 한 번만 만들어 둔다. 등록할 때는 200건이나 256KB씩 묶어 임베딩하고, 묶음이 실패하면 한 건씩 다시 시도한다. 낱말로 찾은 결과가 5건보다 적을 때만 비슷한 형태소로 넓혀 찾는다.

### 역질의와 구간 임베딩

둘 다 기본으로 꺼져 있다.

| 기능 | 하는 일 | 켜면 드는 비용 |
|-|-|-|
| 역질의(`MEMENTO_SYNTHETIC_QUERY_ENABLED`) | 중요도 0.8 이상인 `error`, `procedure`, `decision`에 "이 파편이 답인 질문" 2~3개를 만들어 그 벡터로도 찾는다. 질문과 답은 쓰는 낱말이 달라 본문 벡터만으로 놓치는 경우가 있다 | 파편마다 LLM 1회와 임베딩 2~3회 |
| 구간 임베딩(`MEMENTO_SEGMENT_EMBEDDING_ENABLED`) | 400자 이상 본문을 300자씩 150자를 겹쳐 나눠 임베딩한다. 긴 글 한 부분에 답이 있으면 전체 벡터로는 묻힌다 | 긴 파편마다 임베딩 여러 건 |

`amend`로 본문이 바뀌면 두 표의 옛 행을 같은 트랜잭션에서 지운다. 남기면 이미 없는 내용으로 파편이 검색된다.

### 내장 모델과 NLI

NLI 모델은 두 문장이 모순인지, 한쪽이 다른 쪽을 포함하는지 판정한다. LLM보다 싸고 빨라 모순 탐지의 첫 단계에 쓴다. `NLI_SERVICE_URL`을 주면 외부 서비스를 부르고, 없으면 약 280MB짜리 내장 모델을 받는다.

내장 모델의 추론은 이벤트 루프를 멈추게 한다. `MEMENTO_MODEL_WORKER=on`이면 NLI, 임베딩, 재정렬을 모델마다 스레드 하나에서 돌려 다른 요청이 기다리지 않게 한다. 대신 스레드마다 메모리를 더 쓴다.

## 근거, 모순, 심볼릭 계층

벡터 검색은 비슷한 기억을 찾지만, 그 기억이 아직 맞는지는 알지 못한다. 이 절의 모듈은 파편 사이의 관계를 만들고 틀리거나 낡은 기억을 가려낸다.

### 자동 링크

임베딩이 만들어지면 `GraphLinker.js`가 같은 topic과 키의 파편 가운데 가장 비슷한 3건을 `related`로 잇는다. 유사도 기준은 0.7과 그 키의 무작위 쌍 상위 1% 값 가운데 큰 쪽이다. workspace가 다르면 한쪽이 전역일 때만 잇는다. 둘 다 `error`이고 한쪽이 해결된 것이면 `resolved_by`로 잇는다.

유사도만으로 `superseded_by`를 만들지 않는다. 비슷한 두 사실 가운데 어느 쪽이 맞는지는 유사도로 알 수 없고, 잘못 닫힌 기억은 검색에서 사라진다. 유사도가 0.95 이상이고 본문까지 같을 때만 중복으로 보고 새 파편을 닫는다.

자동으로 만든 링크에는 만든 경로를 `producer`로 남긴다. `linked` 미리보기에는 사람이나 에이전트가 직접 만든 `related`만 나온다. 유사도로 이은 링크까지 보이면 관련이 증명된 것처럼 읽힌다.

사용자가 `unlink`로 끊은 링크는 자동 링크가 되살리지 않는다. 같은 쌍에 관계가 이미 있으면 더 강한 관계로만 바꾼다(`related`, `part_of`, `caused_by`·`resolved_by`, `contradicts`, `superseded_by` 순으로 강하다).

### 링크 가중치

링크의 가중치는 쓰임에 따라 바뀐다(`ReconsolidationEngine.js`). 피드백으로 바꾸는 일은 `ENABLE_RECONSOLIDATION`을 켜야 한다.

| 동작 | 가중치 | 언제 |
|-|-|-|
| `reinforce` | +0.2 | `tool_feedback`에서 쓸모 있다고 한 파편에 이어진 링크 |
| `decay` | -0.15 | 관련 없다고 한 파편에 이어진 링크. 같은 링크는 1분에 한 번만 줄인다 |
| `quarantine` | -0.3 | 저장할 때 모순으로 드러난 두 파편 사이의 `related`, `temporal` 링크 |
| `restore` | +0.3 | 격리를 풀 때 |

가중치는 계속 쌓일 수 있으므로 검색 점수에 넣을 때 `tanh`로 눌러 한 링크가 순위를 지배하지 않게 한다. 바꾼 이력은 `link_reconsolidations`에 남는다.

그래프 검색은 관계마다 다른 배율을 쓴다. `caused_by`와 `resolved_by`는 1.5, `related`와 `part_of`는 1.0, `co_retrieved`는 0.5, `contradicts`와 `superseded_by`는 0.3이다. 원인과 해결은 함께 읽어야 쓸모가 있고, 이미 뒤집힌 사실은 앞에 나올 이유가 적다.

`ENABLE_SPREADING_ACTIVATION`을 켜면 `contextText`의 낱말과 맞는 파편 10건, 그리고 링크로 이어진 이웃 10건의 활성도를 0.1 올린다. 지금 이야기하는 주제의 기억이 다음 검색에서 앞으로 온다.

### 모순 탐지

`detect_contradictions`는 지난 주기 뒤에 저장한 파편 20건을 골라 같은 topic과 키의 비슷한 파편(유사도 0.85 초과, 최대 3건)과 견준다(`ContradictionDetector.js`).

1. NLI 모델이 확실하게 판정하면 그 결과를 쓴다.
2. 애매하면 LLM에 묻는다. 두 문장을 보여 주는 순서는 쌍마다 섞는다. 늘 같은 순서로 물으면 먼저 나온 쪽을 고르는 버릇이 결과에 섞인다.
3. LLM을 쓸 수 없고 유사도가 0.92를 넘으면 보류 목록에 넣고 다음 주기에 다시 묻는다. 같은 쌍은 세 번까지만 묻는다.

모순으로 판정하면 나중에 말한 쪽을 남긴다. 말한 시각(`mention_time`)이 있으면 그 값을, 없으면 저장한 시각을 쓴다. 오래전 대화를 오늘 가져왔을 때 옛 사실이 최신 사실을 닫지 않게 하려는 것이다.

진 쪽은 지우지 않고 닫고 중요도를 절반으로 줄인 뒤 `superseded_by`로 잇는다. `contradicts` 링크는 맨 마지막에 만든다. 먼저 만들면 닫기에 실패했을 때 "이미 처리한 쌍"으로 보여 다시 탐지하지 않는다.

다음 파편은 자동으로 닫지 않는다.

- 앵커. `contradicts` 링크만 만들고 사람이 정리하게 둔다
- 보존 모드가 `manual`인 범위의 파편
- 검토 대기 파편, 키가 다른 쌍

사람이 푸는 화면은 관리 콘솔의 모순 목록이고 결정은 `conflict_resolutions`에 남는다. `recall` 결과에 풀리지 않은 모순이 있으면 `_meta.hints`의 `contradiction_pending`으로 알린다.

모순은 아니지만 새 내용이 옛 내용을 대신하는 경우("Redis 6을 쓴다", "Redis 7로 올렸다")는 `detect_supersessions`가 맡는다. 유사도 0.7~0.85인 쌍을 한 주기에 10쌍까지 LLM에 묻는다.

### 계보와 근거 상태

나눈 파편과 교훈은 원본이 따로 있다. 원본이 틀렸다고 밝혀졌는데 파생 파편이 그대로 남으면 틀린 기억이 다른 모습으로 계속 쓰인다. 그래서 원본을 `fragment_lineage`에 적고, 원본이 철회되면 파생 파편의 `support_state`를 바꾼다(`Lineage.js`).

| 원본에 일어난 일 | 파생 파편의 상태 |
|-|-|
| `forget`, `assertionStatus=rejected`, `supersedes`로 대체 | `revoked` |
| `amend`로 본문이 바뀜 | `stale` |
| 원본이 사라짐 | `parent_missing` |
| 나누기, 중복 병합, 압축, 만료 삭제 | 바꾸지 않는다 |

정리 주기가 원본을 닫은 것은 사용자가 내용을 부정한 것이 아니므로 전파하지 않는다. `revoked`와 `stale` 파편은 `context`에서 빠지고 `recall`에는 상태와 함께 나온다. 강한 상태를 약한 상태로 덮지 않고, 한 단계만 전파한다.

### 교훈과 사용 신호

`reflect`에서 받은 교훈은 다음에 쓰였을 때 도움이 됐는지를 함께 기록한다(`LessonOutcomes.js`). 결과는 `helped`, `failed`, `not_applicable`이고 신뢰도는 `(1 + helped) / (2 + helped + failed)`다. 한두 번의 결과로 신뢰도가 0이나 1이 되지 않는다.

서로 다른 세션 두 곳 이상에서 실패가 도움보다 많으면 `contested`로 보고 `context`에서 뺀다. 세션 하나의 실수로 교훈을 버리지 않는다.

`fragment_use_events`에는 에이전트가 파편을 직접 지목한 일만 적는다(`UseEvents.js`). 검색에 나왔다는 사실은 세지 않는다.

| 신호 | 언제 |
|-|-|
| `feedback_relevant` | `tool_feedback`에서 쓸모 있다고 지목 |
| `verified` | `assertionStatus`를 `verified`로 바꿈 |
| `lesson_applied` | 교훈을 적용했다고 보고 |
| `link_explicit` | 직접 링크를 만듦 |
| `evidence_cited` | 사례의 근거로 씀 |

`MEMENTO_CASE_BACKPROP_ENABLED`를 켜면 사례가 검증을 통과하거나 실패했을 때 그 근거로 쓴 파편의 중요도를 근거의 확신도에 비례해 최대 0.15 올리거나 0.10 내린다(`CaseRewardBackprop.js`). 같은 사례에 들어 있기만 한 파편은 바꾸지 않는다. 검증 결과가 그 파편 덕분인지 알 수 없기 때문이다.

`MemoryEvaluator`는 저장한 `decision`, `preference`, `relation` 파편의 가치를 LLM으로 매긴다. `fact`, `procedure`, `error`, `episode`는 평가하지 않는다. 큐가 100건을 넘으면 넘친 것은 미뤄 두었다가 한가할 때 처리한다.

### 심볼릭 계층

`lib/symbolic/`은 LLM 없이 규칙으로 판정하는 모듈이다. 같은 입력에 늘 같은 답을 내고 이유를 함께 알려 준다. 스위치는 모두 기본으로 꺼져 있고 `MEMENTO_SYMBOLIC_ENABLED`가 전체를 켠다. 변수별 설명은 [configuration.md](configuration.md)에 있다.

| 모듈 | 하는 일 | 스위치 |
|-|-|-|
| `PolicyRules.js` | 사례에 해결 상태가 있는지, workspace를 정했는지 본다 | `MEMENTO_SYMBOLIC_POLICY_RULES` |
| `ClaimExtractor.js` | 본문에서 주어, 서술어, 긍정·부정을 뽑아 `fragment_claims`에 넣는다 | `MEMENTO_SYMBOLIC_CLAIM_EXTRACTION` |
| `ClaimConflictDetector.js` | 같은 주장에 긍정과 부정이 함께 있으면 알린다 | `MEMENTO_SYMBOLIC_POLARITY_CONFLICT` |
| `LinkIntegrityChecker.js` | 방향이 있는 관계에 순환이 생기면 알린다 | `MEMENTO_SYMBOLIC_LINK_CHECK` |
| `CbrEligibility.js` | 사례 검색에서 다른 키, 격리된 파편, 끝나지 않은 사례를 뺀다 | `MEMENTO_SYMBOLIC_CBR_FILTER` |
| `ExplanationBuilder.js` | 파편이 결과에 나온 이유를 최대 3개까지 붙인다 | `MEMENTO_SYMBOLIC_EXPLAIN` |
| `rules/v1/proactive-gate.js` | 저장할 때 만드는 자동 링크를 모순, 격리, 다른 사례, 다른 workspace이면 막는다 | `MEMENTO_SYMBOLIC_PROACTIVE_GATE` |

`MEMENTO_SYMBOLIC_SHADOW`는 검색에 걸린 시간을 `op=shadow_recall`로 기록하기만 한다. 다른 스위치의 판정을 약하게 바꾸지 않는다.

결과에 나온 이유는 `direct_keyword_match`, `semantic_similarity`, `graph_neighbor_1hop`, `temporal_proximity`, `case_cohort_member`, `recent_activity_ema` 가운데 하나다.

지킬 약속은 두 가지다.

- 규칙은 기본으로 알리기만 한다. 막는 것은 키에 `symbolic_hard_gate`를 켰을 때뿐이다. 규칙 검사가 오류를 내면 막지 않고 통과시킨다.
- 본문의 낱말로 품질을 짐작하는 규칙은 넣지 않는다. "이유가 없다"는 경고를 없애려고 에이전트가 멀쩡한 본문을 다시 쓰다가 사실이 빠질 수 있다. 값으로 확인할 수 있는 것만 규칙으로 만든다.

| 지표 | 뜻 |
|-|-|
| `memento_symbolic_warning_total{rule,severity}` | 규칙마다 나온 경고 |
| `memento_symbolic_gate_blocked_total{phase,reason}` | 막은 횟수와 이유. `phase`는 `policy`(키의 하드 게이트), `proactive`(자동 링크), `cbr`(사례 검색), `claim_extraction`(다른 키의 파편) |
| `memento_symbolic_claim_extracted_total{extractor,polarity}` | 뽑은 주장 |
| `memento_symbolic_op_latency_ms{op}` | 처리 시간 |
| `memento_proactive_gate_verdict_total{current,proposed}` | 자동 링크 판정과 새 기준으로 했을 때의 판정 |

## 이벤트, 감사, 관리

### outbox

감사 기록이나 훅 회고처럼 나중에 처리해도 되지만 빠지면 안 되는 일은 `outbox_events`에 적는다(`lib/outbox/`). 업무 변경과 같은 트랜잭션에서 적으므로 변경만 남고 기록이 빠지는 일이 생기지 않는다. `OutboxWorker`가 1초마다 꺼내 처리한다.

- 같은 이벤트가 두 번 처리될 수 있다. 처리기는 멱등 키로 이미 한 일인지 확인해야 한다.
- 실패하면 간격을 늘려 다시 시도하고 12번(`MEMENTO_OUTBOX_MAX_ATTEMPTS`) 실패하면 멈춘다.
- 처리한 이벤트는 7일 뒤 지운다(`MEMENTO_OUTBOX_RETENTION_DAYS`).
- payload에 기억 본문을 넣지 않는다. 감사 이벤트에는 해시와 길이만 넣는다. 처리가 끝난 표에 지운 기억의 원문이 남으면 안 된다.

`MEMENTO_OUTBOX=off`면 이벤트를 적지 않는다. 그동안의 감사 기록은 나중에도 채울 수 없다.

### 감사 기록

저장, 수정, 삭제와 관리 작업은 `admin_audit_events`에 남는다. 행마다 앞 행의 해시를 넣어 이어 두었으므로 중간 행을 고치거나 지우면 검증할 때 드러난다(`audit-chain.js`). 순서를 이으려면 한 번에 하나씩 써야 하므로 요청이 직접 쓰지 않고 outbox를 거친다. 기록에 실패한 횟수는 `memento_audit_enqueue_failed_total`이다.

보존 기간(`MEMENTO_AUDIT_RETENTION_DAYS`)이 지난 앞부분을 지울 때는 지운 마지막 행의 해시를 기준점으로 남긴다. 기준점이 있어야 남은 부분을 검증할 수 있으므로 SQL로 직접 지우면 안 된다.

### 훅 엔드포인트

`POST /hooks/{client}/{event}`는 Claude Code와 Codex의 훅이 MCP 연결 없이 부르는 주소다. `SessionStart`는 `context` 결과를 돌려주고, `Stop`과 `SessionEnd`는 세션 요약을 받아 회고를 예약한다. 훅은 짧은 시간 안에 끝나야 하므로 회고는 요청 안에서 하지 않고 outbox에 넣는다.

- 클라이언트와 이벤트 이름은 정해 둔 목록만 받는다. 지표(`memento_hook_calls_total`, `memento_hook_reflect_total`) 라벨도 이 값만 쓴다.
- 훅은 같은 이벤트를 여러 번 보낼 수 있다. 키, 클라이언트, 세션, 이벤트로 만든 멱등 키로 한 번만 저장한다.
- 돌려주는 기억은 `<<<MEMORY CONTEXT>>>` 블록 안에 넣고, 본문의 줄바꿈과 꺾쇠, 대괄호 표지를 바꿔 쓴다. 저장된 문장이 블록을 닫고 시스템 지시처럼 읽히는 일을 막는다. `recall`의 `format="pack"`도 같은 처리를 한다.

설치와 사용법은 [getting-started/hooks.md](getting-started/hooks.md)에 있다.

### 설정

값은 관리 화면에서 저장한 값, 환경 변수와 `.env`, 기본값 순으로 정한다(`lib/settings/overlay.js`). 실행 중에 바꿀 수 있는 설정은 모든 프로세스가 10초마다 맞추고, 나머지는 다시 시작해야 적용된다. `MEMENTO_SETTINGS_SOURCE=env`면 저장한 값을 무시한다. 저장한 값 때문에 서버가 뜨지 않을 때 쓴다.

비밀값은 `MEMENTO_ADMIN_SEAL_KEY`로 암호화해 저장하고 화면에는 끝 4자리만 보여 준다. 새 환경 변수를 추가하면 `config/setting-list.js`에 넣어야 관리 화면에 나온다.

### 관리 API

관리 API는 `lib/admin/admin-route-table.js`에 경로마다 필요한 능력, 범위, 감사 행위를 적어 둔다. 요청이 오면 표를 보고 권한을 판정하고, 끝나면 감사 이벤트를 남긴다. 표에 없는 경로는 owner만 부를 수 있다. 표와 처리 모듈 목록이 다르면 서버가 뜨지 않는다.

| 역할 | 할 수 있는 일 |
|-|-|
| `owner` | 모든 일. 관리자 계정, 보안 설정, 완전 삭제, 업데이트는 owner만 한다 |
| `admin` | owner 전용을 뺀 모든 일 |
| `reviewer` | 맡은 workspace의 기억을 읽고 검토한다 |
| `auditor` | 감사 기록, 사용량, 품질을 본다. 기억 본문은 가려서 보인다 |
| `viewer` | 맡은 workspace의 기억과 통계를 읽는다 |

역할은 `lib/admin/capabilities.js`의 `ROLE_PRESETS`에 있다. 그룹이나 workspace로 범위를 좁힌 계정은 SQL 조건으로 거르므로, 기억을 읽는 관리 질의에는 `ScopeFilter.js`의 조건을 꼭 넣는다.

로그인 세션은 12시간, 쓰지 않으면 30분 뒤에 끝난다. 쓰기 요청은 Origin과 CSRF 토큰을 확인한다. 보안 설정을 바꿀 때는 비밀번호나 TOTP를 다시 묻는다. 비밀번호와 TOTP를 여러 번 틀리면 다음 시도까지의 시간을 점점 늘린다.

여러 파편을 옮기거나 지우는 작업은 `lib/admin/jobs/`가 200건씩 나눠 처리하고 항목마다 결과를 적는다. 서버가 멈췄다가 다시 떠도 남은 항목부터 이어진다. 완전 삭제를 뺀 작업은 되돌릴 수 있다.

### 관리 콘솔

`assets/admin/`은 번들러 없이 브라우저가 읽는 ES 모듈이다. `admin.js`가 화면을 등록하고 화면마다 `modules/`의 파일을 처음 열 때 불러온다. CSS를 고치면 `npm run build:admin-css`로 다시 만든다. 화면별 기능은 [admin-console-guide.md](admin-console-guide.md)에 있다.

## 확장할 때 지킬 약속

아래 약속을 어기면 시험은 통과해도 운영에서 사고가 난다. 대부분은 `tests/structure/`가 코드 모양을 검사해 잡아 준다.

### 격리와 보안

| 약속 | 어기면 |
|-|-|
| 파편 표를 읽고 쓰는 질의에 `keyScope.js`의 키 조건과 workspace, agent 조건을 넣는다 | 다른 사용자의 기억이 나온다 |
| 풀에 직접 질의할 때 `queryScoped`나 `queryWithAgentVector`를 쓴다 | DB 계정을 나눈 설치에서 결과가 조용히 비어 나온다 |
| 키, 권한, 그룹은 인증 결과에서만 가져온다 | 클라이언트가 남의 키를 자처할 수 있다 |
| 새 도구는 `TOOL_PERMISSIONS`에 넣는다 | 아무도 부를 수 없다 |
| 새 관리 경로는 라우트 표에 능력, 범위, 감사 행위를 적는다 | owner만 부를 수 있다 |
| 새 LLM 단계는 외부 전송 관문에 등록한다 | 로컬 제공자만 쓴다 |
| 키 상태를 캐시하면 무효화 채널에 등록한다 | 폐기한 키가 계속 통한다 |
| 지표 라벨에 사용자가 보낸 문자열을 그대로 넣지 않는다 | 라벨 종류가 끝없이 늘어 메모리를 채운다 |

### 저장과 잠금

| 약속 | 어기면 |
|-|-|
| 본문을 쓰는 새 경로는 WriteGate를 지난다 | 비밀값과 상한 검사를 피한 기억이 쌓인다. 저장 메서드가 오류를 낸다 |
| 여러 행을 고치는 문장은 id 순서로 잠근 뒤 갱신한다. 규칙은 [concurrency.md](concurrency.md)에 있다 | 동시에 도는 작업과 교착한다 |
| 잠금을 쥔 채 LLM, 임베딩, HTTP를 부르지 않는다 | 저장이 외부 응답을 기다린다 |
| 파편을 지우는 경로는 `DeleteCleanup.js`로 링크와 색인을 함께 정리한다 | 지운 기억이 Redis 캐시와 링크에 남는다 |
| 정리 주기에서 파편을 바꾸면 같은 문장에서 `consolidation_changes`에 적는다 | 되돌릴 수 없다 |
| 파편을 자동으로 닫거나 지우는 단계는 보존 모드와 앵커를 확인한다 | 사용자가 지키려던 기억이 사라진다 |
| 응답 뒤에 도는 DB 작업은 `trackBackgroundWork()`에 넣는다 | 종료할 때 저장이 끊긴다 |

### 검색과 응답

| 약속 | 어기면 |
|-|-|
| 정렬은 `DeterministicRanking.js`의 순서로 끝맺는다 | 페이지 사이에서 파편이 겹치거나 빠진다 |
| 새 필터는 `SearchScope`와 `FragmentFieldFilter`에 함께 넣는다 | 계층마다 다른 결과가 섞인다 |
| 서버 안에서 쓰는 검색은 `sideEffects`를 `none`으로 준다 | 아무도 안 쓴 파편이 자주 쓰는 기억으로 바뀐다 |
| 닫힌 파편을 넣는 조회도 작업 기억 행은 뺀다(`WorkingMemorySql.js`) | 다른 세션의 임시 기억이 나온다 |
| 유사도 기준은 모델별 값이나 키 표본에서 얻은 값을 쓴다 | 모델을 바꾸면 모든 글이 비슷하다고 나온다 |
| Redis, 임베딩, LLM의 실패는 그 단계만 빼고 계속한다 | 보조 기능 때문에 저장과 검색이 멈춘다 |

### 스키마와 설정

- 배포한 마이그레이션 파일은 고치지 않고 새 번호 파일을 만든다. 이미 적용한 서버에서는 고친 파일이 다시 실행되지 않는다. 자세한 규칙은 [migration-conventions.md](migration-conventions.md)에 있다.
- 코드의 허용 값 목록과 DB의 CHECK 제약을 함께 바꾼다. 사례 이벤트 종류, `affect`, 링크 관계, 파편 유형이 그렇다.
- 환경 변수는 `lib/config.js`와 `config/`에서 읽는다. 다른 파일에서 읽어야 하면 `config/env-access.js`에 이유를 적는다.
- 오류를 무시하고 넘어갈 때는 `ignoreError(이름)`을 써서 지표에 남긴다. 빈 `catch`는 장애가 나도 아무 흔적이 없다.
