# 기능 상세

괄호 안의 이름은 그 기능을 켜고 끄는 환경 변수다. 기본값과 자세한 설정은 [Configuration](configuration.md), 도구 인자와 응답은 [API Reference](api-reference.md)에 있다.

## 기억을 넣고 꺼내기

- `remember`: 한두 문장짜리 사실을 파편으로 저장한다. 동시에 저장해도 할당량을 넘지 않게 확인과 저장을 한 트랜잭션으로 묶는다(`MEMENTO_REMEMBER_ATOMIC`).
- `batch_remember`: 여러 파편을 한 번에 저장한다. `async: true`로 부르면 바로 응답하고 뒤에서 처리한다. 실패하면 최대 3회 다시 시도한다. 진행 상태는 `batch_status`로 본다.
- `recall`: 키워드, 본문 낱말, 의미로 함께 찾아 필요한 기억만 돌려준다.
- `context`: 세션을 시작할 때 핵심 기억을 한 번에 받는다. `view: "index"`로 부르면 첫 문장만 나열하므로 같은 예산에 더 많이 담긴다. 본문은 `recall(ids=[...])`로 연다.
- `reflect`: 세션을 마칠 때 요약을 저장한다. 이어지는 세션의 요약은 `preceded_by`로 연결되어 일이 진행된 순서가 남는다.
- 교훈: `reflect`의 `lessons`에 어떤 상황에서 쓰는지(`cue`), 교훈(`lesson`), 근거(`evidence`)를 넣으면 나중에 비슷한 상황에서 찾을 수 있다. `context`는 교훈을 한 줄씩 보여 준다(`MEMENTO_LESSON_INDEX`, `MEMENTO_LESSON_INDEX_LIMIT`).
- 교훈의 신뢰도: 교훈을 써 본 결과를 `lessons_applied`에 `helped`, `failed`, `not_applicable`로 남긴다. 실패가 성공보다 많아진 교훈은 `contested`가 되어 `context`에 나오지 않는다.
- 같은 내용을 두 번 받지 않기: `context`로 이미 받은 파편은 `recall` 결과에서 빠지고 `alreadySeen`에 id와 첫 문장만 나온다. 토큰을 아끼기 위해서다.
- 미리 해 보기와 재시도: `dryRun: true`는 저장하지 않고 예상 결과만 돌려준다. `idempotencyKey`를 주면 같은 요청을 다시 보내도 한 번만 저장된다.

## 필요한 기억을 정확히 찾기

- 본문 낱말 검색: 저장할 때 키워드를 빠뜨렸어도 본문에 있는 낱말로 찾는다. 임베딩을 꺼도 동작한다(`MEMENTO_LEXICAL_CHANNEL`).
- 로컬 임베딩: 외부 API 없이 뜻이 비슷한 기억을 찾는다. 기본 모델은 384차원의 `Xenova/multilingual-e5-small`이다(`EMBEDDING_PROVIDER=transformers`).
- 예산 안에서 고르기: 후보와 그에 연결된 파편을 함께 점수로 매겨 `tokenBudget` 안에서 고른다. 연결된 기억이 예산에 밀려 빠지지 않는다.
- 비슷한 사례 찾기: `recall(caseMode=true)`는 예전에 비슷한 문제를 어떤 목표로 시작해 어떻게 끝냈는지를 사례 단위로 돌려준다.
- 검색 깊이: `depth`에 `"high-level"`을 주면 결정과 경과만, `"tool-level"`을 주면 절차, 에러, 사실만 찾는다. 기본은 `"detail"`이다.
- 감정 태그: `affect`(neutral, frustration, confidence, surprise, doubt, satisfaction)를 붙여 두고 그 값으로 거른다.
- 일어난 때로 찾기: 그 말을 한 때(`mentionTime`)와 그 일이 일어난 때(`eventTime`)를 따로 저장한다. 주지 않으면 본문의 날짜 표현에서 읽는다(`MEMENTO_EVENT_TIME_EXTRACT`). `timeRange.basis: "event"`로 기간을 거르고 `order: "chronological"`로 일어난 순서대로 받는다.
- 답할 근거가 있는지 확인: `_meta.evidence`가 근거 상태(`no_evidence`, `partial`, `conflicting`, `supported`)와 결과에 없는 질문 낱말을 알려 준다. 에이전트가 기억에 없는 내용을 지어내지 않게 돕는다.
- 바뀐 값과 엇갈린 기억: `includeHistory`를 주면 현재 값 뒤에 이전 값이 붙는다. 정리되지 않은 모순에는 `conflicts_with`가 붙는다.
- 인용하기 좋은 응답: `recall(format: "pack")`은 출처와 저장일이 붙은 블록을 돌려준다. `context`의 기억에도 저장일과 확인 상태가 붙는다(`MEMENTO_CONTEXT_ANNOTATE`).
- 다음에 할 일 안내: 결과가 없거나 호출이 거부되면 이유와 다음에 보낼 호출을 예시로 준다. `<<…>>` 부분만 채워 보내면 된다.
- 못 찾았던 질문 다시 확인: 답을 못 찾았던 질문의 답을 저장하면 같은 질문으로 다시 검색해 본다. 그래도 안 나오면 키워드에 넣을 낱말을 알려 준다.
- 주제별 요약: 주제마다 기록을 시간순으로 모은 시간선과 사용자 선호 목록을 만들어, 여러 대화에 걸친 질문에 함께 준다. LLM을 쓰지 않는다(`MEMENTO_DIGEST`).

## 기억을 스스로 정리하기

- 자동 정리: 중복을 합치고, 모순을 찾고, 오래 쓰지 않은 기억의 중요도를 낮추고, 만료된 기억을 지운다(`MEMENTO_GC_THROUGHPUT`, `MEMENTO_EMA_DECAY`).
- 자동 정리 끄기: 키, workspace, 설치 전체 단위로 끌 수 있다(`MEMENTO_RETENTION_MODE=manual`). 그 범위의 기억은 `forget`이나 관리자가 정한 보존 기간으로만 지워진다. 관리자 화면이나 `anchormind retention`으로 정한다.
- 나눈 조각 지키기: 긴 기억을 나눈 조각 가운데 하나라도 쓰이고 있으면 나머지도 지우지 않는다. 조각 하나만 남아 앞뒤 맥락 없이 검색되는 일을 막는다(`MEMENTO_RETENTION_PROTECT_PART_OF`).
- 자동 연결: 저장할 때 키워드가 겹치는 기억끼리 연결해 둔다. 하나를 찾으면 관련 기억도 함께 나온다.
- 중복 확인: 같은 workspace에 같은 본문이 있으면 새로 만들지 않고 `duplicate_of`에 기존 파편의 id를 준다(`MEMENTO_DEDUP_SCOPE`).
- 함께 지우기: `forget`은 그 기억으로 만든 사례 요약과 모순 정리 기록의 사본까지 같은 트랜잭션에서 지운다(`MEMENTO_FORGET_CASCADE`).
- 실제로 쓰인 기억 구분: `tool_feedback`의 `fragment_judgments`, `verified` 확인, 교훈의 결과처럼 에이전트가 직접 지목한 기억을 단순 노출과 따로 기록한다. `on`으로 바꾸면 `context`가 이 기록을 순위에 쓴다(`MEMENTO_USE_SIGNAL`, 기본 `shadow`는 기록만 한다). 서버는 가끔 쓰기 응답에 평가를 부탁하는 안내를 붙인다(`MEMENTO_FEEDBACK_SAMPLING`).
- 일별 지표: 기억이 실제로 쓰인 비율, 교훈이 도움이 된 비율, 30일 동안 쓰이지 않은 비율을 키마다 `memory_daily_metrics`에 남긴다.

## 누가 무엇을 볼 수 있는지 정하기

- workspace: 키 하나 안에서도 프로젝트나 고객마다 기억을 나눈다. 지금 workspace에 근거가 부족하면 읽을 수 있는 다른 workspace의 기억을 `other_workspaces`에 따로 보여 준다. 읽을 수 있는 범위는 키의 `allowed_workspaces`로 정한다(`MEMENTO_WORKSPACE_READ_AUTHZ`).
- 모드 프리셋: `recall-only`, `write-only`, `onboarding`, `audit` 가운데 하나로 도구 목록에 보이는 도구를 줄인다. 키의 `default_mode`나 `X-Memento-Mode` 헤더로 정한다.
- API 키 관리: 만료 시각, 허용 주소 대역, 소유자를 정한다. 교체할 때는 옛 키와 새 키가 함께 동작하는 기간을 둘 수 있어 연결이 끊기지 않는다.
- 관리자 계정: 역할(owner, admin, reviewer, auditor, viewer, service)마다 할 수 있는 일이 다르다. 비밀번호와 TOTP로 로그인한다(`MEMENTO_ADMIN_USERS`).
- 앵커 제한: 앵커는 세션마다 주입되므로 권한이 있는 키만 만들 수 있고 키마다 개수 상한이 있다(`MEMENTO_ANCHOR_PERMISSION`). 앵커가 쓰는 토큰의 합도 따로 관리한다(`MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET`, `MEMENTO_ANCHOR_TOKEN_BUDGET_MODE`).
- 출처와 신뢰 등급: `remember`의 `origin`과 키의 권한으로 신뢰 등급(0~3)을 정한다. 외부 문서처럼 등급이 1 이하인 기억은 세션 시작 때 주입하지 않는다(`MEMENTO_PROVENANCE`).
- 검토 대기열: 에이전트의 지시를 덮어쓰려는 문구나 권한 없는 앵커 요청은 사람이 승인할 때까지 대기 상태로 둔다. 30일 동안 결정하지 않으면 거절된다(`MEMENTO_REVIEW_QUEUE`).

## 저장과 전송을 안전하게 하기

- 저장 전 검사: 어떤 경로로 저장하든 민감 정보를 가리고, 길이, 정책 규칙, workspace, 앵커 권한을 검사한다(`MEMENTO_WRITE_GATE`, `MEMENTO_SENSITIVE_SCAN`). 정책 규칙 위반은 경고로 알리고, `symbolic_hard_gate`를 켠 키에서는 거부한다.
- 감사 기록: 관리 작업, 로그인, 기억 쓰기, 외부 전송을 해시로 이어 기록해 나중에 고치면 드러난다. 관리자 화면이나 `anchormind audit verify`로 확인한다(`MEMENTO_AUDIT_DB`).
- 외부 전송 정책: 키와 workspace마다 `egress_policy`로 쓸 수 있는 외부 LLM을 정하고, 나가는 본문을 가리고, 전송을 기록한다(`MEMENTO_EGRESS_POLICY`).
- 후속 작업 보장: 저장한 뒤에 할 일을 저장과 같은 트랜잭션에 기록하므로 서버가 중간에 꺼져도 다시 처리한다(`MEMENTO_OUTBOX`).
- Redis 없이 작업 기억 쓰기: Redis가 없으면 `remember(scope=session)`를 PostgreSQL에 저장한다(`MEMENTO_WM_PG_FALLBACK`).

## 연동과 운영

- OAuth: Claude.ai, Claude Desktop, ChatGPT를 OAuth로 연결한다([클라이언트별 연결](getting-started/clients.md)).
- 훅과 플러그인: Claude Code와 Codex에서 세션을 시작할 때 기억을 넣고 끝날 때 요약을 저장한다(`MEMENTO_HOOK_ENDPOINTS`, [플러그인 설치](getting-started/plugins.md)).
- 관리자 화면: 기억 탐색, 지식 그래프, 검토 대기, API 키, 지표, 설정을 웹에서 본다([관리자 콘솔](admin-console-guide.md)).
- 지표: `/metrics`가 Prometheus 형식으로 상태를 알려 준다([모니터링](operations/monitoring.md)).
- 내보내기와 가져오기: 파편, 링크, 수정 이력을 JSONL로 옮긴다([API 버전 정책](api-versioning.md)).
- 임베딩 모델 확인: 저장된 임베딩을 만든 모델과 지금 설정한 모델이 다르면 기동할 때 경고한다.

## 필요할 때 켜는 기능

아래 기능은 모델을 더 쓰거나 기억의 순위를 바꾸므로 기본으로 꺼져 있다.

| 환경 변수 | 켜면 좋은 점 |
|-|-|
| `ENABLE_SPREADING_ACTIVATION` | `recall`의 `contextText`에 지금 하는 일을 적으면 관련 기억이 먼저 나온다 |
| `MEMENTO_RERANKER_ENABLED` | 검색 결과를 별도 모델로 다시 정렬해 순위가 정확해진다 |
| `MEMENTO_SEGMENT_EMBEDDING_ENABLED`, `MEMENTO_SEGMENT_SEARCH` | 긴 본문 안에 묻힌 문장도 찾는다. 둘 다 켜야 한다 |
| `MEMENTO_SYNTHETIC_QUERY_ENABLED` | 저장할 때 LLM이 예상 질문을 만들어 두어, 다른 말로 물어도 찾는다 |
| `ENABLE_RECONSOLIDATION` | `tool_feedback`에 따라 기억 사이 연결의 세기를 조정한다 |
| `MEMENTO_CASE_BACKPROP_ENABLED` | 사례의 결론을 `verified`로 확인하면 근거가 된 기억의 중요도도 오른다 |
| `MEMENTO_SESSION_LESSONS` | 최근에 끝난 사례의 기록에서 LLM이 교훈을 제안한다. 사람이 승인하면 쓴다 |
| `MEMENTO_SYMBOLIC_ENABLED` | 규칙으로 모순과 링크를 점검하고 검색 이유를 설명한다. 세부 기능은 `MEMENTO_SYMBOLIC_*`로 하나씩 켠다 |

## 구성에 따라 되는 일

| 구성 | 되는 일 |
|-|-|
| PostgreSQL | 저장, 키워드와 본문 낱말 검색, 링크, 관리 기능 |
| 임베딩 추가 | 낱말이 달라도 뜻이 비슷한 기억을 찾는다 |
| Redis 추가 | 키워드 검색 캐시, 세션 활동 추적, 저장 직후 임베딩 |
| LLM 추가 | 품질 평가, 긴 기억 나누기, 자동 회고 |

LLM은 18종을 지원하고 `LLM_PRIMARY`와 `LLM_FALLBACKS`로 순서를 정한다([LLM 제공자](operations/llm-providers.md)). 형태소 분석은 로컬에서 하며 한국어, 영어, 중국어, 일본어를 나눈다(`MEMENTO_MORPHEME_TOKENIZER`). 필요한 버전은 [설치 가이드](INSTALL.md)에 있다.
