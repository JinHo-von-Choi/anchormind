# Changelog

## [Unreleased]

### Changed

- `get_skill_guide`가 돌려주는 사용 안내가 3분의 1로 짧아져 토큰을 덜 쓴다. 버전 이력이던 `release` 절은 없앴다.

### Fixed

- `setup.sh`로 설치할 때 1,536차원이 아닌 임베딩 모델(예: Ollama의 768차원)을 고르면 서버가 뜨지 않던 문제를 고쳤다. 이제 설치 중에 DB 열을 모델에 맞출지 묻는다.
- 관리자 화면에서 설정 세 가지의 설명이 틀렸던 것을 고쳤다. `MCP_IDLE_REFLECT_HOURS`를 0으로 두면 세션을 확인할 때마다 정리하고, `MEMENTO_SYMBOLIC_SHADOW`는 검색 시간을 기록할 뿐 다른 규칙 검사를 끄지 않는다. `MEMENTO_EMA_DECAY`에는 다른 변수의 이름이 나왔다.
- 도구 설명이 실제 동작과 다르던 곳을 고쳤다. `recall`의 `tokenBudget`은 연결되어 함께 나오는 파편의 본문도 센다. `fragment_history`는 `current`, `versions`, `superseded_by_chain`을 돌려주고, `graph_explore`는 `startId`, `nodes`, `edges`, `count`를 돌려준다.
- `npm run test:e2e:local`이 빈 DB에서 실패하던 문제를 고쳤다. 도중에 끊겨도 시험용 컨테이너를 지운다.
- `session` 명령이 실행 중인 서버의 세션을 보여 주지 못하던 문제를 고쳤다. `--remote`를 주지 않으면 같은 장비의 서버에 묻는다. `session list --workspace`는 그 workspace의 세션만 보여 주고, `session rotate`는 `--remote`를 줘도 400으로 실패하지 않는다. 다른 키로 연 세션의 ID를 바꾸려면 그 키를 `--key`로 준다.
- 명령줄에서 `remember`로 저장할 때 `--workspace`가 무시되던 문제를 고쳤다. `--workspace=`처럼 비워 두면 전역으로 저장한다.
- `completion`으로 만든 자동완성이 `anchormind` 명령에서도 동작한다.
- `backfill`이 임베딩할 수 없는 파편을 만나면 끝나지 않던 문제를 고쳤다. 나머지를 모두 처리한 뒤 실패한 파편을 알려 주고, 임베딩 서버가 계속 실패하면 멈춘다.
- 임베딩 차원을 바꾸면 예상 질문과 교훈 단서로 기억을 찾지 못하던 문제를 고쳤다. 서버를 켜 두면 다시 임베딩한다.
- 관리자 메트릭 화면의 숫자를 바로잡았다.
  - 도구 오류 카드가 항상 0이던 문제를 고쳤다.
  - 인증 거부, 권한 거부, 도구 오류는 최근 5분 동안, OAuth 토큰은 최근 1시간 동안 생긴 건수를 보여 준다. 화면을 새로 고쳐도 값이 달라지지 않는다.
  - 활성 세션 수가 바로 바뀌고, 오류 표의 시각은 마지막으로 오류가 난 시각이다.
  - 그래프가 카드 폭에 맞게 그려지고 30분 범위까지 나온다.
- 관리자 키 화면의 `Last Active`에 키를 만든 시각이 나오던 것을 마지막으로 쓴 시각으로 고쳤다. 사용량은 오늘 호출한 횟수이고, 모든 키에 똑같이 나오던 막대 그래프는 없앴다.
- 관리자 로그인이 요청 횟수 제한에 걸렸을 때 키가 틀린 것처럼 나오던 안내를 고쳤다.

## [11.0.0] - 2026-12-31

기억을 검색할 때 받는 응답이 약 40% 짧아져 토큰을 덜 쓴다. 에이전트가 답을 찾지 못하거나 호출을 잘못하면, 서버가 다음에 보낼 호출을 예시로 알려 준다.

### 업그레이드할 때

Claude Code나 Cursor 같은 에이전트에 연결해서만 쓰면 서버를 다시 시작하는 것으로 끝난다. 아래에 해당하면 한 가지씩 더 한다.

| 이런 경우 | 할 일 |
|-|-|
| 서버 응답을 직접 읽는 코드가 있다 | [업그레이드 노트 12번](docs/operations/upgrade-notes.md)에서 빠지거나 옮겨 간 필드를 확인한다 |
| 긴 기억을 저장해 왔다 | `anchormind cleanup --lossy-splits`를 실행한다. 서버가 긴 기억을 나누다가 파일명이나 경로를 빠뜨린 경우를 보여 준다. `--execute`를 붙이면 나누기 전 기억으로 되돌린다 |

### Added

- **id로 기억 열기.** recall에 `ids`를 주면 그 기억의 본문을 바로 받는다. 한 번에 20개까지 된다.
- **다음 호출 예시.** 서버의 안내에 바로 쓸 수 있는 호출 예시가 함께 온다. `<<…>>`로 표시된 부분만 알맞은 값으로 바꿔 보내면 된다.
- **못 찾았던 질문 다시 확인.** 에이전트가 못 찾았던 답을 나중에 저장하면, 서버가 같은 질문으로 다시 검색해 본다. 그래도 나오지 않으면 키워드를 추가하라고 알려 준다. Redis가 필요하다.
- **평가에 맞는 다음 단계.** 검색 결과가 왜 부족했는지 `tool_feedback`에 적으면 그 이유에 맞는 호출을 알려 준다. 예를 들어 내용이 오래됐다고 적으면, 새 기억을 저장해 교체하는 호출이 온다.
- **반복되는 실수 알림.** 같은 이유로 호출이 여러 번 거부됐으면 다음 세션을 시작할 때 한 번 알려 준다.
- **지표 두 가지.** 응답 길이(`memento_tool_response_chars`)와, 안내를 보여 준 횟수와 따른 횟수(`memento_guidance_total`).

### Changed

- 검색 결과에서 빈 값과 거의 쓰지 않는 필드(`age_days`, `access_count`, `confidence`)를 뺐다.
- 검색 결과와 함께 나오는 연결된 기억은 원인이나 해결 방법으로 이어진 것과 직접 연결한 것만 보여 준다. 내용이 비슷해 서버가 자동으로 연결한 것까지 보려면 `linkRelationType="related"`를 준다.
- 긴 기억을 나눌 때 파일명, 경로, 버전이나 "하지 않는다" 같은 부정 표현이 빠지면, 나누지 않고 원래 기억을 그대로 둔다.
- 해결한 에러는 지우지 말고 해결됨으로 표시하도록 안내한다. 나중에 같은 에러를 만났을 때 해결 방법을 찾을 수 있다.

### Removed

- 응답의 `_meta.suggestion`과 `_meta.fixes`. 안내는 모두 `_meta.hints`로 온다.
- 기억에 이유나 단계가 적혀 있는지 검사하던 규칙 세 가지(`decisionHasRationale`, `errorHasResolutionPath`, `procedureHasStepMarkers`). 제대로 쓴 기억도 경고하거나 거부할 때가 있었다.
- 도움이 적던 안내 세 가지(`stale_results`, `consider_context`, `empty_result_no_context`).

### Fixed

- Redis를 쓰는 서버에서 기억을 고치면(`amend`) 한동안 의미 검색에 나오지 않던 문제. 이제 고친 직후부터 나온다.
- 검색 결과에 함께 나온 연결된 기억을 평가해도(`tool_feedback`) 반영되지 않던 문제.

## [10.0.0] - 2026-12-30

업그레이드 전에 [docs/operations/upgrade-notes.md](docs/operations/upgrade-notes.md)의 10번과 11번을 확인한다.

### Added

- 거부 응답에 틀린 인자(`problems`), 고치는 법(`fix`), 바로 부를 수 있는 예시(`example`), 다시 불러도 되는지(`retryable`)를 싣는다. 위반이 여럿이면 한 번에 모두 알린다. `MEMENTO_INPUT_ERROR_FORMAT=protocol`이면 JSON-RPC 오류로 응답한다.
- 뜻이 하나뿐인 인자(별칭, 대소문자만 다른 이름, JSON 문자열로 보낸 배열, 문자열로 보낸 불리언과 숫자)를 고쳐서 받고 `_meta.corrected_args`로 알린다.
- remember, amend, batch_remember, reflect의 `overflow` 인자와 `MEMENTO_CONTENT_OVERFLOW`.
- recall이 topic 때문에 0건일 때 topic을 빼고 찾은 파편을 `_meta.outside_topic`에 최대 3건 싣는다.
- recall `_meta.evidence.weak_match`. 상위 결과에 낱말 검색과 의미 검색이 함께 찾은 파편이 없으면 `partial`로 판정한다.
- `tool_feedback`의 `insufficiency_reason`, remember 응답의 `importance_capped`.
- 다국어 리랭커 모델 `RERANKER_MODEL=multilingual-small`.
- 지표 `memento_input_rejected_total`, `memento_input_corrected_total`, `memento_input_recovered_total`.
- `benchmark --token-budget`, 놓친 질의를 단계별로 나눈 `miss_stages`, 보정에 쓰지 않는 평가 자료 `tests/fixtures/recall-goldset-heldout.jsonl`, LoCoMo 변환 스크립트 `scripts/build-locomo-goldset.js`.
- 관리 콘솔의 설정 화면. 서버 설정을 화면에서 찾아 바꾸고, 저장 전에 이전 값과 비교하고, 바꾼 기록에서 되돌린다. 재시작이 필요한 설정은 화면에서 서버를 다시 시작하고, 새 설정으로 뜨지 않으면 이전 값으로 돌아간다(migration-102).
- 설정 화면에서 LLM 예비 목록과 API 키를 저장하고 연결을 시험하기, 임베딩 모델을 바꾸고 벡터를 다시 만들기.
- 관리 콘솔 키 상세의 외부 전송 정책 카드, 공유 링크 화면의 "소유자가 다른 링크".
- CLI `settings list|reset|seal-key`, `db separate-role`.
- `MEMENTO_SETTINGS_SOURCE`, `MEMENTO_DB_OWNER_URL`.

### Changed

- 세션 요청마다 자격 증명을 확인한다. 세션 ID만 보낸 요청은 401을 받는다.
- `MEMENTO_WORKSPACE_READ_AUTHZ`, `MEMENTO_RESERVED_AGENT_IDS`, `MEMENTO_SESSION_ID_POLICY`의 기본값이 `enforce`다. 허용 workspace 밖을 읽어 거부하면 읽을 수 있는 workspace를 알려 준다.
- 관리 API가 세션 id 대신 참조값을 돌려준다.
- context의 미반영 세션 안내는 같은 키의 세션만 센다.
- 표 소유자가 아닌 계정으로 접속하는 서버에서 행 수준 보안 정책이 검색을 느리게 하지 않는다(migration-103).
- 트랜잭션 시작과 행 수준 보안 설정을 한 번에 보내 recall의 DB 왕복을 20번쯤 줄인다.
- `LLM_TOKEN_BUDGET_INPUT`, `LLM_TOKEN_BUDGET_OUTPUT`에 이르면 다음 기간까지 LLM을 부르지 않는다.
- 서버가 시작할 때 DB에 닿지 못하면 연결될 때까지 기다린다.
- `.env.example`에는 서버를 띄우는 데 필요한 값만 있다.
- `MEMENTO_TOOL_ARGS_VALIDATION`의 기본값이 `enforce`, `MEMENTO_MISSING_WORKSPACE`의 기본값이 `reject`다. 저장 상한을 넘는 본문은 잘라 저장하지 않고 거부한다.
- recall 순위에서 유사도를 질의마다 저장된 파편 표본에 맞춰 0~1로 펴고, 가중치를 중요도 0.3, 최근성 0.1, 유사도 0.6으로 바꿨다. 기본 임베딩 모델로 저장 시각을 1년에 흩은 한국어 골드셋에서 정답이 1위인 비율이 6%에서 87%로 오른다.
- 토큰 예산은 순위가 높은 파편부터 채운다.
- 충돌 경고, 자동 링크, 모순 판정, 유사 파편 병합의 유사도 기준을 키마다 저장된 파편에 맞춘다.
- `context(structured=true)`는 파편을 한 번씩만 싣고, `tokenBudget`을 응답 전체 크기로 센다. 최상위 `fragments` 목록은 없앴다.
- 서버가 연결할 때 보내는 사용 안내를 3분의 1로 줄였다.
- 리랭커는 최종 순위의 앞쪽 후보만 다시 줄 세우고, 나머지 후보도 뒤에 남긴다.

### Removed

- 읽는 곳이 없던 환경 변수 `CACHE_DB_TTL`, `FRAGMENT_DEFAULT_LIMIT`, `RATE_LIMIT_MAX_REQUESTS`, `SSE_RETRY_MS`.
- `.env.example.minimal`. `.env.example`을 쓴다.

### Fixed

- 새로 설치한 DB에 본문 어휘 색인이 없어 `MEMENTO_LEXICAL_CHANNEL=on`인데도 어휘 검색이 참여하지 않던 문제(migration-100).
- 학습된 유사도 하한이 임베딩 모델을 바꾼 뒤에도 쓰이던 문제(migration-099).
- 같은 `idempotencyKey`로 다시 부르면 처음의 실패 응답을 되풀이하던 문제.

## [9.3.0] - 2026-12-21

### Added

- 세션 workspace. 호출에 `workspace`가 없으면 세션에 묶인 workspace를 쓰고, 그것도 없으면 키의 `default_workspace`를 쓴다. 세션 값은 `X-Memento-Workspace` 헤더, 클라이언트의 첫 루트 폴더(roots), 세션에서 처음 성공한 호출의 workspace 순으로 정하고 `context(workspace=...)`로 바꾼다. 세션과 다른 workspace를 쓴 호출은 `MEMENTO_SESSION_WORKSPACE`(기본 `warn`)에 따라 경고하거나 거부한다.
- recall이 근거를 충분히 찾지 못하면 읽을 수 있는 다른 workspace에서 한 번 더 찾아 `other_workspaces`에 workspace 이름과 함께 최대 5건을 싣는다(`MEMENTO_RECALL_OTHER_WORKSPACES`, 기본 `auto`). recall 인자 `workspaces`와 `searchOtherWorkspaces`로 직접 요청할 수도 있다.
- 저장한 장비 표시. `X-Memento-Device` 헤더나 훅이 보낸 호스트 이름을 파편에 남기고, 다른 장비에서 저장한 fact에는 recall이 `device_warning`을 붙인다.
- 관리 콘솔의 Workspace 정리 화면과 작업과 휴지통 화면. 조건으로 고른 파편을 다른 workspace나 다른 키로 옮기기, 합치기, 보류, 휴지통, 영구 삭제를 미리보기 뒤에 실행한다. 영구 삭제가 아닌 작업은 되돌릴 수 있다.
- 관리 콘솔의 파편 편집, 이전 판과 비교, 이전 판으로 되돌리기, 검토 일괄 처리, 감사 기록 상세.
- CLI `workspace move`, `key transfer`, `key purge`.
- `MEMENTO_WORKSPACE_REJECT_PATTERNS`, `MEMENTO_TRASH_RETENTION_DAYS`(기본 30), 지표 `memento_workspace_source_total`.

### Changed

- workspace 경로의 구분자, 끝 구분자, 드라이브 문자 표기를 하나로 맞춘다. 이미 저장한 표기가 있으면 그 표기를 쓴다.
- 홈, 시스템, 임시 폴더를 workspace로 보내면 세션 workspace나 키 기본값을 대신 쓰고 `workspace_not_project` 경고를 싣는다. 둘 다 없으면 보낸 이름을 그대로 쓴다.
- 자동 링크와 모순 판정은 같은 workspace의 파편이나 전역 파편끼리만 한다.
- 파편이 남은 API 키는 항상 지울 수 없다(409). migration-094가 `fragments.key_id` 외래 키를 `ON DELETE RESTRICT`로 맞춘다.

### Removed

- `MEMENTO_API_KEY_DELETE_GUARD`. 키를 지우려면 먼저 기억을 옮기거나(`key transfer`) 비운다(`key purge`).
- `scripts/backfill-reflect-workspace.js`. `workspace move`를 쓴다.

### Fixed

- `workspace merge`가 대상에 닫힌 사본만 있어도 원본을 닫아 양쪽 모두 조회되지 않던 문제.
- 별칭을 만들거나 workspace를 합치면, 이미 열려 있던 세션의 호출과 자동 요약도 새 이름을 쓴다. 전에는 세션이 끝날 때까지 옛 이름으로 저장했다.
- 관리 콘솔에서 `agent_id`가 `default`가 아닌 파편을 고치거나 지우지 못하던 문제.

## [9.2.0] - 2026-12-12

### Added

- `remember`, `batch_remember`, `reflect` 응답의 파편 상한 임박 경고. 저장 뒤 남은 파편 수가 상한 × `MEMENTO_QUOTA_WARN_RATIO`(기본 0.1) 이하이면 `validation_warnings`에 `quotaNearLimit`을, 응답에 `quota`(`used`, `limit`, `remaining`, `scope`, 그룹 상한이면 `groupId`)를 싣는다. 경고가 와도 저장은 끝난 것이므로 다시 호출하지 않는다.
- `MEMENTO_MODEL_WORKER`(기본 `on`). 내장 NLI, 로컬 임베딩, 내장 재순위화 모델을 모델마다 작업 스레드 하나에서 적재하고 추론해, 추론하는 동안에도 요청 처리가 멈추지 않는다. 메인 스레드에서 돌리던 이전 방식은 `off`다.
- `MEMENTO_SECURITY_PROFILE`(기본 `standard`). `strict`이면 직접 적지 않은 보안 스위치 7개를 `enforce`(`MEMENTO_MISSING_WORKSPACE`는 `reject`)로, `MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE`를 `false`로 둔다. 직접 적은 스위치는 그 값을 쓴다. 값 출처는 `npm run switches` 표, 기동 로그의 `profile=`, 관리 stats의 `switches.fromProfile`에서 본다.
- `DB_MIN_CONNECTIONS`(기본 2). 요청이 뜸해도 Primary 풀에 이만큼의 연결을 닫지 않고 남겨 둔다. `DB_MAX_CONNECTIONS`보다 작아야 하며, 넘으면 기본값을 쓴다.
- `LLM_CB_AUTH_OPEN_MS`(기본 3600000). LLM 제공자가 401, 402, 403을 돌려주면 실패 횟수와 관계없이 이 시간 동안 그 제공자를 건너뛴다. 0이면 일반 실패와 같이 센다.
- `MEMENTO_MODEL_THREADS`(기본 4). 내장 모델 하나가 추론에 쓰는 onnxruntime 스레드 수.

### Changed

- 본문 어휘 채널이 순위를 매기는 일치 행 상한을 400건에서 2,000건으로 올렸다. 일치 행이 많은 질의에서 순위가 높은 파편이 읽은 범위 밖에 남는 경우가 줄어든다.
- 어휘 채널에서만 찾은 후보는 recall 최종 점수의 유사도 자리에 어휘 점수를 쓴다. 시드가 모두 어휘 단독 후보이면 연결 파편도 같은 계층에 둔다. 임베딩이 꺼진 설치의 `text` 질의가 낱말이 맞는 파편을 위에 올리고, 임베딩을 켠 설치의 순위는 그대로다.
- `NLI_SERVICE_URL`을 쓰는 설치에서 외부 NLI 서비스가 내려가 내장 모델로 바뀌면, 60초마다 외부 서비스를 다시 확인한다. 돌아오면 외부 서비스로 되돌리고, 내장 모델은 10분 동안 쓰이지 않으면 메모리에서 내린다.
- 예상 질문 생성 작업은 대기열이 비었을 때 5분에 한 번만 누락분을 찾는다. 새로 저장하거나 고친 파편은 저장 직후 대기열에 넣는다.
- 세션 접근만 있는 요청은 Redis에 세션을 60초에 한 번만 다시 쓴다.
- 감사 로그와 접근 로그는 로그 폴더 확인을 줄마다 하지 않고 프로세스당 한 번 한다. 폴더가 지워지면 다시 만든다.
- 형태소 벡터를 읽는 검색 경로는 처음 보는 형태소의 등록을 기다리지 않는다. 등록은 뒤에서 하고, 그동안은 이미 있는 형태소만으로 검색한다.
- 함께 검색된 파편 링크를 한 번의 SQL로 쓴다. 연결 파편의 접근 시각은 10분 안에 이미 갱신된 파편이면 다시 쓰지 않는다.
- `context`가 유형별로 나눠 찾은 파편의 접근 기록을 한 번에 쓴다. 한 파편이 여러 유형 검색에 나와도 접근 횟수는 한 번만 오른다.
- 요청마다 남던 "Session saved to Redis", DB "Client connected" 로그는 debug 수준으로 내렸다. `MCP-Protocol-Version` 헤더 누락 로그는 세션당 한 번만 info로 남긴다.
- LLM 응답 JSON 파싱은 모든 방법이 실패했을 때만 오류로 기록한다.
- 관리 콘솔
  - 화면 모듈을 그 화면을 처음 열 때 받는다. 정적 파일은 브라우저가 받는 형식에 따라 br 또는 gzip으로 압축해 보낸다.
  - 글꼴(JetBrains Mono, Material Symbols)을 같은 서버에서 받는다. 외부 접속이 막힌 곳에서도 아이콘이 보이고, CSP에서 Google 도메인을 뺐다. 화면 코드에 아이콘을 새로 쓰면 `python3 scripts/build-admin-fonts.py`로 글꼴을 다시 만든다.
  - 사이드바 메뉴를 개요, 접근 관리, 메모리 운영, 세션과 로그로 묶고, 메뉴가 화면보다 길면 사이드바 안에서 스크롤한다. 상단 배지는 실제 로그인 방식(마스터 키, 관리자 계정 이름)을 보여 준다.
  - 모달은 Esc로 닫히고 Tab이 모달 안에서만 돈다. 닫으면 열기 전 위치로 포커스가 돌아간다. 로그인 화면은 Enter로 제출한다.
  - 키 화면에서 행을 고르거나 필터를 바꿀 때 목록을 다시 받지 않는다. 메모리 화면의 검색은 목록 영역만 다시 받는다.
  - 키 목록은 Tab 한 번으로 들어가 위아래 방향키로 행을 옮기고, Enter나 Space로 골라 상세를 연다.
  - 개요의 상태 패널은 수치를 받은 시각을 보여 준다. 늘 0%이던 큐 미터를 뺐다. 메모리 목록의 점수 라벨을 `IMPORTANCE`로 고쳤고, 질의 요약에 검색어와 모든 필터를 보인다.

### Fixed

- `Authorization: Bearer` 뒤에 공백이 길게 이어지는 헤더에서 정규식 처리 시간이 공백 길이의 제곱으로 늘어나지 않는다. 공백만 있는 Bearer 값은 토큰이 없는 것으로 본다.
- 세션 ID를 붙여 보낸 `initialize` 요청도 일반 속도 제한을 받는다.
- 관리 콘솔에서 키나 그룹 변경을 서버가 거절해도 성공 알림이 떴다. 이제 실패 알림만 뜬다.
- 관리 콘솔 세션이 만료되면 화면마다 오류가 쌓였다. 이제 로그인 화면으로 돌아가 만료를 알린다.
- 관리 콘솔 자동 갱신이 실패해도 갱신된 것처럼 보였다. 이제 실패와 마지막 성공 시각을 함께 보이고, 메모리 목록은 이전 목록을 그대로 둔다.

### Removed

- `DB_QUERY_TIMEOUT`. 읽는 코드가 없던 설정이다. 쿼리 제한 시간은 `DB_STATEMENT_TIMEOUT_MS`로 정한다. `.env`에 남아 있으면 기동 로그에 지운 변수로 기록되고, `MEMENTO_CONFIG_STRICT=true`이면 기동이 멈추므로 지운다.
- `lib/qwen.js`, `lib/agy.js`, `lib/codex.js`, `lib/copilot.js`, `lib/opencode.js`. 이 파일을 직접 가져오던 코드는 `lib/llm/runners/`의 같은 이름 파일을 가져온다.

## [9.1.0] - 2026-12-06

### Added

- `MEMENTO_DEDUP_SKIP_UNCHANGED`(기본 true). 의미 중복 검사가 지난 검사 뒤로 바뀌지 않은 묶음을 건너뛴다. 매번 모든 묶음을 검사하려면 false를 넣는다.
- `MEMENTO_SPLIT_RETRY_BACKOFF`(기본 true). 긴 파편 분할이 실패하면 사유와 횟수에 따라 24시간, 72시간, 7일 뒤에 다시 시도하고, 새 후보를 먼저 고른다. 이전 방식은 false다.
- 마이그레이션 088. `fragments`에 `split_failure_reason`, `split_failure_count` 열을 더한다.
- 마이그레이션 089. 쓰는 질의가 없는 색인 `idx_fragments_workspace_source`를 지운다. 적용은 `npm run migrate`로 한다.
- 지표 `memento_proactive_gate_verdict_total{current, proposed}`. 자동 링크 게이트의 지금 판정과, 파편의 workspace와 저장 시각을 읽는 비교용 판정을 함께 센다. 링크는 current로만 정한다.
- `slot_list` 도구. 열린 slot마다 현재 값 파편 id, 열린 값 수, 지난 값 수, 같은 이름이 여러 층(키, workspace, agent)에 따로 열려 있는지(`split`)를 돌려준다. `prefix`로 거르고 `cursor`로 다음 쪽을 읽는다(기본 100개, 최대 500개). 읽기 권한으로 쓰고, `recall-only`와 `audit` 모드에 들어 있으며 `write-only` 모드에서는 빠진다.
- `tool_feedback`의 `irrelevance_reason`에 `not_needed`(이번 작업에 기억이 필요 없었음)를 더했다. 이 판정은 파편 점수와 링크 weight를 내리지 않고, 관련도와 충분성 집계의 분모에서 빠진다. 사유 없이 `relevant=false`를 보내면 응답 `_meta.hints`에 `irrelevance_reason_missing` 안내가 실린다.
- `recall`이 `sessionId`를 받는다.
- 관리 API
  - `POST /search`의 `sideEffects`(`all`, `access`, `none`). `none`이면 검색 기록, 학습, 접근 기록을 남기지 않는다.
  - `GET /search-events/recent`. 최근 검색 기록을 키, 기간, 쪽 단위로 읽는다.
  - `GET /keys?ids=`. 요청한 키만 돌려준다.
  - 검토 승인·거절의 질의 `key_ids`. 범위 밖 파편은 404로 거절하고 아무것도 바꾸지 않는다.
- 지표 `memento_search_access_effect_seconds{stage, outcome}`. 검색 뒤에 따로 처리하는 접근 기록의 시간을 단계별로 잰다.
- 마이그레이션 090~093. 090은 `not_needed` 사유를 허용하고, 091은 함수 `fragment_slots`, 092는 slot 파편 부분 색인, 093은 contradicts 링크 부분 색인을 만든다. 행이 많은 설치의 적용 순서는 [업그레이드 노트 8번](docs/operations/upgrade-notes.md#8-slot-목록과-모순-목록-색인-migration-090--093)에 있다.

### Changed

- 형태소 등록은 저장된 벡터를 읽지 않는다.
- 반대 주장 조회는 조회 두 개를 합친 SQL(UNION ALL)로 처리한다.
- 자동 링크는 여러 건을 한 번에 쓰고, 실패하면 한 건씩 쓴다.
- 긴 파편 분할은 slot 파편을 나누지 않는다. 후보를 고른 뒤 원본이 닫혔거나 slot을 얻었으면 만든 자식을 지우고 원본을 그대로 둔다.
- `context`의 내부 검색은 연결 파편을 후보에 더하지 않고 연결 미리보기도 붙이지 않는다.
- DB 연결은 search_path를 연결을 맺을 때 한 번 설정한다. 트랜잭션마다 걸던 `SET`이 없어졌다.
- 피드백 도구 이름은 서버 접두어(`anchormind_mcp_`, `anchormind.` 등)를 떼고 저장한다. 이미 저장된 이름은 `node scripts/normalize-feedback-tool-names.js --execute`로 고친다.
- 관리 `/memory/search-events`의 `zeroResultRate`는 기간 안의 결과 0건 검색 전체로 계산한다.

### Fixed

- 프로바이더 장애나 일시적인 DB 오류로 형태소를 등록하지 못한 파편을 등록 완료로 표시하지 않고 다시 처리한다.
- 같은 형태소가 두 번 들어오거나 저장할 수 없는 형태소가 섞여도 나머지 형태소를 등록한다.
- `PUT /keys/:id/fragment-limit`의 응답에 바뀐 `fragment_limit`이 없고, 없는 키에도 200을 주던 문제. 이제 값을 싣고 없는 키는 404다.
- 스키마에 `workspace`가 없는 도구에 `workspace`를 보내면 인자 검사 `enforce`에서 요청이 거부되던 문제. 이 인자는 버리고 처리한다.
- 일별 지표 `unused_30d_rate`가 사용 사건을 기록하기 전 구간까지 창에 넣어 실제보다 높게 나오던 문제. 그런 날은 값을 NULL로 두고 `detail`에 `insufficient_window`를 남긴다.

## [9.0.1] - 2026-12-02

### Added

- 지표 `memento_semantic_query_duration_seconds{topic, keys}`, `memento_semantic_query_failed_total{topic, keys, reason}`. 벡터 검색 질의의 시간과 실패(timeout, error)를 topic 조건 유무와 키 수(none, one, many)별로 센다.
- 관리 `/stats`의 `system.schemaSizeBytes`. AnchorMind 스키마의 표, 색인, TOAST 크기 합이다.

### Changed

- 관리 콘솔 상단 카드 "DB 크기"를 "저장 용량"으로 바꿨다. 큰 숫자는 AnchorMind 스키마 크기이고, 아래 줄에 데이터베이스 전체 크기를 보인다.
- 정리 주기의 허브 승격(링크 5개 이상 → permanent)은 같은 주기의 장기 미접근 강등이 다시 내릴 파편을 올리지 않는다. 지금까지는 이런 파편을 주기마다 올렸다가 내려 매번 계층 열을 고쳤다. 강등 조건에 맞는 warm·hot 허브는 이 과정을 거쳐 한 주기 만에 cold로 가던 것이 없어졌다. warm은 warm → cold 규칙(30일 미접근)을 따르고, hot은 hot에 남는다.
- 장기 미접근 강등(permanent → cold)은 preference를 내리지 않는다. 미리보기의 강등 수도 같은 조건으로 센다.
- `MEMENTO_DECAY_MIN_DELTA`, `MEMENTO_UTILITY_MIN_DELTA`의 기본값이 0.01이다. 감쇠와 utility 점수가 0.01 넘게 바뀐 행만 다시 써서 정리 주기의 갱신 행 수가 준다. 저장값의 오차는 0.01을 넘지 않는다. 지금처럼 바뀐 행을 모두 쓰려면 0을 넣는다. 숫자가 아니거나 음수인 값은 경고와 함께 기본값으로 처리한다.

### Fixed

- 대체 관계 후보 조회가 키 조건을 `IS NOT DISTINCT FROM`으로 비교해 색인을 쓰지 못하고, 후보마다 같은 topic의 모든 파편을 읽던 문제. 키가 있으면 같음으로, 없으면 `IS NULL`로 나눠 묻는다. 이 조회에는 문장 시간 상한(120초)을 둔다.
- 대체 관계 후보 조회가 원본 임베딩을 문자열로 받아 후보 행마다 벡터로 다시 읽던 문제. 원본 임베딩을 embedding 열과 같은 형식으로 한 번만 받아, 후보와 유사도는 그대로이고 조회 시간은 약 10분의 1로 준다.
- 고품질 재평가 대상 선정이 닫힌 파편을 골라, 평가기가 건너뛴 같은 파편을 주기마다 다시 뽑던 문제.
- 재공고화(`ENABLE_RECONSOLIDATION=true`)가 함께 회상될 때마다 쌓인 링크 weight를 2에서 잘라, 강화해도 weight가 떨어지던 문제. 0 아래로만 내려가지 않게 한다. `link_reconsolidations`의 이전 값은 갱신 전 행의 실제 값이다.

## [9.0.0] - 2026-12-01

### Added

- `MEMENTO_TRUSTED_PROXIES`. 소켓 상대 주소가 이 대역에 들 때만 `X-Forwarded-For`와 `X-Forwarded-Proto`를 읽는다. 서버 포트에 직접 닿은 요청은 헤더와 관계없이 소켓 주소로 판정한다.
- `MEMENTO_PUBLIC_URL`(쉼표로 여러 origin). OAuth `issuer`, `resource`, `resource_metadata`를 요청 `Host`와 같은 항목으로 만든다. 비어 있으면 루프백 Host에만 OAuth 메타데이터를 낸다.
- OAuth Client ID Metadata Document. 경로가 있는 https URL `client_id`는 그 주소의 문서로 등록 정보를 받는다. 공용 주소로만 연결하고 리다이렉트를 따르지 않으며, 응답 크기와 시간을 제한하고 캐시한다. 서버 메타데이터에 `client_id_metadata_document_supported: true`가 붙는다.
- 관리자 화면 CSP 위반 보고를 `POST <관리 경로>/csp-report`로 받아 `memento_admin_csp_violation_total{directive}`로 센다.
- 관측 지표 `mcp_oauth_token_client_id_missing_total`(`client_id` 없이 와서 거부한 코드 교환).
- `MEMENTO_MODEL_CACHE_DIR`. 로컬 임베딩, 내장 재순위화, 내장 NLI가 받은 모델 파일 위치다. 기본은 `~/.cache/anchormind/models`이고, 이전 버전이 `node_modules` 안에 받아 둔 캐시가 있으면 그것을 먼저 쓴다.
- `MEMENTO_REPORT_DIR`. 정리 주기의 도구 피드백 보고서 위치다(기본 `docs/reports`).
- Docker 이미지에 `HEALTHCHECK`(`/health/ready`)와 `/data` 볼륨을 넣었다. 로그, 보고서, 모델 캐시가 `/data` 아래에 쌓인다. 로컬 모델용 `local-models` 대상을 따로 빌드한다.
- 지표 `memento_ignored_errors_total{site}`. 응답이나 작업을 막지 않으려고 버린 오류를 위치별로 센다. 내용은 debug 로그로 남는다.
- 지표 `memento_session_memory_fallback_total`. Redis에 세션을 저장하지 못해 프로세스 메모리에만 둔 세션 수다.
- 도구 인자 별칭: recall `query`(`text`), forget `fragment_id`와 `fragmentId`(`id`), tool_feedback `searchEventId`(`search_event_id`). 원래 이름을 함께 주면 원래 이름을 쓴다.
- 처리를 지운 환경 변수(`MEMENTO_STORAGE`, `ENABLE_PATTERN_ABSTRACTION`, `MEMENTO_SYMBOLIC_TIMEOUT_MS`, `MEMENTO_SYMBOLIC_MAX_CANDIDATES`, `MCP_REJECT_NONAPIKEY_OAUTH`, `MEMENTO_ADMIN_LEGACY_ASSETS`)가 남아 있으면 기동 경고를 낸다. `MEMENTO_CONFIG_STRICT=true`면 기동을 멈춘다.

### Changed

- `TRUST_PROXY_HOPS`도 `MEMENTO_TRUSTED_PROXIES`도 없으면 `X-Forwarded-For`를 읽지 않고 소켓 주소를 클라이언트 주소로 쓴다. 키 허용 대역(`allowed_cidrs`)은 이 상태에서도 저장할 수 있다.
- 기본값 변경: `MCP_STRICT_ORIGIN=true`, `MEMENTO_CORS_MODE=allowlist`, `MEMENTO_SESSION_CREDENTIAL_CHECK=enforce`, `MEMENTO_REMEMBER_ATOMIC=true`, `MEMENTO_ADMIN_AUTH_BACKOFF=on`, `MEMENTO_FRAME_OPTIONS=deny`(관리 화면 CSP에 `frame-ancestors 'none'` 포함). `MEMENTO_FRAME_OPTIONS`는 `off`를 받는다.
- 관리자 화면 CSP가 인라인 스크립트를 허용하지 않는다(`script-src 'self'`).
- 인가 코드 교환에 `client_id`가 없으면 코드를 소비하지 않고 `invalid_request`로 거부한다.
- `MEMENTO_AUTH_DISABLED=true`로 키 없이 띄운 서버는 `MEMENTO_BIND_HOST`가 비어 있으면 `127.0.0.1`에만 리슨한다.
- OAuth: 인가 코드와 refresh 토큰은 한 번만 쓰인다. 코드 교환은 요청의 `client_id`가 다르면 `invalid_grant`, `resource`가 인가 요청과 다르면 `invalid_target`으로 거부한다. 동의 화면은 `resource`를 코드까지 전달한다.
- OAuth: 마스터 키나 API 키 원문을 `client_id`로 받지 않는다(`invalid_client`). 키는 `client_secret`으로 보낸다. 키에 묶이지 않은 OAuth 토큰은 접근 키로 띄운 서버에서 항상 거부한다.
- 동적 클라이언트 등록은 `redirect_uris`로 https, 루프백 http, 앱 전용 스킴만 최대 10개 받는다. 그 밖은 400 `invalid_redirect_uri`다.
- `MCP_STRICT_ORIGIN=true`의 허용 목록에 루프백 Origin을 더하고, 레거시 `/sse`, `/message`와 `/session/rotate`에도 같은 검사를 적용한다.
- 속도 제한기의 버킷 수에 상한(10만)을 두고, 인증 전 키 조회를 IP당 동시 4개로 제한한다. 세션 ID가 붙은 세션 복구 요청도 인증 전 IP 제한을 받는다.
- `batch_status`는 다른 키가 만든 작업을 없는 작업으로 답하고, 작업 id는 난수 UUID로 만든다.
- `GET /mcp`도 키 상태를 다시 확인해 폐기·만료·허용 대역 밖 키의 세션을 닫는다.
- `dotenv`와 `node-fetch` 의존성을 지웠다. `.env`는 Node `util.parseEnv`로 읽으며, `DOTENV_CONFIG_PATH`와 이미 설정된 변수를 덮어쓰지 않는 규칙은 그대로다.
- `@huggingface/transformers`를 선택 설치(optional peer)로 옮겼다. 기본 설치에 `onnxruntime-node`가 들어가지 않아 `node_modules`가 707MB(155개 패키지)에서 148MB(69개 패키지)로, 표준 Docker 이미지가 2.17GB에서 553MB로 줄었다. 모듈이 없으면 로컬 임베딩, 내장 재순위화, 내장 NLI는 기동 로그에 설치 명령을 남기고 꺼진다.
- `natural` 의존성을 지우고 같은 규칙의 Porter 어간 추출을 내장했다. 영어가 든 파편 30,146건으로 대조해 토큰이 모두 같았으므로 색인을 다시 만들 필요가 없다.
- LLM CLI(gemini, codex, qwen, agy, copilot, opencode)의 설치 확인이 서버를 멈추지 않는 비동기 호출로 바뀌었고, 결과를 5분 동안만 캐시한다. 서버를 띄운 뒤 설치한 CLI도 5분 안에 쓰인다.
- 관리 콘솔 로그 통계는 오늘 로그에서 지난 요청 뒤에 늘어난 부분만 읽는다. 로그가 교체되면 처음부터 다시 센다.
- `MIN_COMPRESS_SIZE`, `COMPRESSION_LEVEL`(0~9), `EPISODE_CONTINUITY_CACHE_TTL_MS`, `EVALUATOR_MAX_QUEUE`, `BATCH_REMEMBER_MAX_TOTAL_CHARS`, `MEMENTO_ROTATE_RATE_LIMIT_PER_MIN`, `MEMENTO_RECALL_MIN_SIM_FLOOR`도 숫자가 아니거나 범위 밖이면 기본값을 쓰고 기동 로그에 기록한다.
- 임베딩 모듈을 `lib/memory/embedding/`으로 옮겼다. 옛 경로 `lib/tools/embedding.js`, `lib/embeddings/*`는 없다.
- Node 최소 버전이 24다. Docker 기본 이미지는 `node:26-alpine`(로컬 모델 이미지는 `node:26-bookworm-slim`)이다.
- 관리자 콘솔의 옛 자산 경로(Tailwind 브라우저 런타임)와 `MEMENTO_ADMIN_LEGACY_ASSETS`, 콘솔이 쓰지 않던 관리자 이미지 라우트(`<관리 경로>/images/*`)를 지웠다.
- npm 꾸러미에서 `assets/images`를 빼고 6.x 이전 변경 이력을 `docs/changelog/`로 옮겼다. 압축 크기가 3.08MB에서 1.68MB로 줄었다.

### Upgrade

- 리버스 프록시 뒤에서 `TRUST_PROXY_HOPS` 없이 운용하던 설치는 모든 클라이언트가 프록시 주소로 보인다. `MEMENTO_TRUSTED_PROXIES`에 프록시 주소를 넣는다. `TRUST_PROXY_HOPS`만 쓰는 설치도 같은 값을 넣으면 직접 접속한 요청의 주소 위조를 막는다.
- 무인증 서버를 컨테이너나 다른 인터페이스에서 열던 설치는 `MEMENTO_BIND_HOST=0.0.0.0`을 적는다.
- 이전 기본값이 필요하면 `MCP_STRICT_ORIGIN=false`, `MEMENTO_CORS_MODE=observe`, `MEMENTO_SESSION_CREDENTIAL_CHECK=warn`, `MEMENTO_REMEMBER_ATOMIC=false`, `MEMENTO_ADMIN_AUTH_BACKOFF=off`, `MEMENTO_FRAME_OPTIONS=off`를 적는다.
- 브라우저에서 MCP를 부르는 클라이언트의 Origin이 기본 신뢰 도메인(claude.ai, chatgpt.com, platform.openai.com)이나 루프백이 아니면 `ALLOWED_ORIGINS` 또는 `OAUTH_TRUSTED_ORIGINS`에 넣는다.
- 로컬 임베딩(`EMBEDDING_PROVIDER=transformers`), 내장 재순위화(`MEMENTO_RERANKER_ENABLED=true`), 내장 NLI(`NLI_SERVICE_URL` 미설정)를 쓰던 설치는 `npm install @huggingface/transformers`를 실행한다. 전역 설치는 `npm install -g @huggingface/transformers`다. Docker는 `--target local-models`로 빌드한다. 내장 NLI는 이전에 기본으로 켜져 있었으므로, 설치하지 않으면 모순 탐지가 NLI 단계 없이 동작한다.
- Docker에서 `/app/logs`나 `/home/node/.cache/huggingface`에 볼륨을 붙이던 설치는 `/data`에 붙인다.
- `.env`에서 `MEMENTO_STORAGE`, `ENABLE_PATTERN_ABSTRACTION`, `MEMENTO_SYMBOLIC_TIMEOUT_MS`, `MEMENTO_SYMBOLIC_MAX_CANDIDATES`를 지운다.
- Node 22에서 돌리던 설치는 Node 24 이상으로 올린다.
- 외부에서 OAuth로 붙는 설치는 `MEMENTO_PUBLIC_URL`에 클라이언트가 쓰는 origin을 모두 적는다. 적지 않으면 루프백이 아닌 Host의 OAuth 메타데이터 요청이 500이 된다.
- API 키 원문을 `client_id`로 쓰던 OAuth 클라이언트는 다시 연결해야 한다. 이 경로로 발급한 토큰도 더는 받지 않는다. `.env`에서 `MCP_REJECT_NONAPIKEY_OAUTH`와 `MEMENTO_ADMIN_LEGACY_ASSETS`를 지운다.

## [8.3.0] - 2026-11-28

### Added

- 선택형 Rust 토크나이저. `npm run build:native`로 모듈을 빌드하고 `MEMENTO_TOKEN_COUNTER=native` 또는 `MEMENTO_GARU_BACKEND=native`로 각각 켠다. 네이티브 모듈을 쓸 수 없으면 기존 JS·WASM 구현으로 돌아간다.
- JSONL 가져오기 재개. CLI의 `import --input FILE --resume UUID`와 관리 API의 `POST /import/resumable?resume_id=UUID`는 마지막 커밋 다음부터 시작한다. 같은 주체는 `GET /import/resumable?resume_id=UUID`로 상태와 완료 집계를 조회할 수 있다.
- 관리 파편 목록의 선택형 커서와 총계 조회. `cursor=`로 시작하고 같은 필터와 `nextCursor`로 이어 본다. `include_total=false`는 정확한 총계 계산을 생략하고, `count_only=true`는 총계만 읽는다.
- 관리 REST의 서버 발급 `X-Request-ID`와 선택형 `application/problem+json` 오류 응답. CLI에는 원격 및 엄격 헬스 점검, `health --check-rls`, `context --view index`, `recall --pack`을 추가했다.
- 비소유자 DB 역할의 행 수준 보안 사전 점검과 키 범위 누락 차단 정책. 역할을 나눈 설치에서 `MEMENTO_DB_REQUIRE_RLS=true`로 기동을 검사하고, 해당 DB 역할에 `app.require_row_scope=on`을 설정해 범위 필수 모드를 켠다.

### Changed

- 관리자 콘솔의 빠른 목록은 커서를 쓰고 정확한 모드는 행과 총계를 같은 DB 스냅샷에서 읽는다. 페이지 이동 때 검색 분석을 다시 불러오지 않으며 갱신 뒤 키보드 포커스를 유지한다.
- 경량 콘솔 모드는 컴파일된 CSS를 내려받고 그래프에서 D3를 불러온다. 구버전 인스턴스가 교체되면 `MEMENTO_ADMIN_LEGACY_ASSETS=false`로 켠다.
- 검색의 Redis 캐시 읽기를 묶고, 동시에 들어온 동일 임베딩 질의는 계산 결과를 공유한다.

### Upgrade

- DB를 백업하고 `npm run migrate`로 마이그레이션 086·087을 적용한다. 비소유자 역할 또는 TLS 검증을 켜려면 [행 수준 보안 적용 절차](https://github.com/JinHo-von-Choi/anchormind/blob/v8.3.0/docs/operations/row-level-security.md)를 따른다.

## [8.2.0] - 2026-11-23

### Added

- 보존 모드. 자동 정리를 범위마다 끌 수 있다. 전역은 `MEMENTO_RETENTION_MODE`(auto, manual. 기본 auto, 잘못된 값은 manual), 키 전체나 workspace 하나는 `key_retention_policies`의 새 열 `auto_lifecycle`, `auto_resume_at`, `no_expiry`(migration-084)로 정한다. manual 범위에서는 정리 주기와 저장 경로가 자동 판단으로 파편을 지우거나(`expired_delete`, `purge_stale_reflections`), 닫거나(중복 병합, 의미 중복 병합, 대체 판정, 모순 해소, 분할, 압축, 저장 직후 완전 중복, 검토 자동 거절), permanent를 cold로 내리지 않는다. 순위 신호, forget, 관리자가 정한 보존 기간은 그대로다. 기본 동작은 바뀌지 않는다.
- 자동 정리를 다시 켤 때의 재개 대기. 범위는 `auto_resume_at`(기본 7일 뒤), 전역은 `MEMENTO_RETENTION_AUTO_AFTER`(ISO 시각)까지 manual로 다룬다.
- 관리 API `GET/PUT /keys/:id/retention/scopes`, `GET /keys/:id/retention/preview`, `GET /retention/scopes`. 자동 정리를 바꾸려면 `retention.manage` 능력이 더 필요하다. 감사 행위는 `admin.key.retention_scope_update`다. 기존 `GET/PUT /keys/:id/retention`의 요청과 응답은 그대로다.
- 관리 콘솔 보존 정책 카드의 Cleanup Settings 모달. 개요, 검토 대기, 그룹 화면은 자동 정리가 꺼진 범위가 있을 때만 그 사실을 보여 준다.
- CLI `memento-mcp retention status|preview|set`, `cleanup --include-manual`. `workspace merge`는 보존 정책 행을 함께 옮긴다. `health`는 환경 변수 문제를 보여 주고, `stats`는 자동 정리가 꺼진 범위를 보여 준다.
- part_of 묶음 보호 `MEMENTO_RETENTION_PROTECT_PART_OF`(기본 true, `false`만 끈다). `expired_delete`, `permanent_cold` 강등, `compress_old_fragments`가 아직 살아 있는 part_of 묶음(분할 조각, part_of로 묶은 하위 파편과 상위 파편)의 조각을 지우거나 내리거나 닫지 않는다. 보존 정책 미리보기와 키 통계 `expiringSoon`도 보호 중인 파편을 세지 않는다. 부분 색인 `idx_fragment_links_part_of_from`, `idx_fragment_links_part_of_to`(migration-085)는 `scripts/ops/online-index.mjs`로 먼저 만들 수 있다.
- remember 응답의 `retention`, context `_meta.retention`, 할당량 초과 오류의 `retention_mode`(manual 범위에서만). 관리 `/stats`의 `retention` 블록과 지표 `memento_lifecycle_skipped_total{stage,reason}`.

### Changed

- 업그레이드하면 아직 살아 있는 part_of 묶음의 조각(분할 조각 포함)은 만료 삭제, permanent 강등, 압축 대상에서 빠진다. 이전처럼 정리하려면 `MEMENTO_RETENTION_PROTECT_PART_OF=false`를 둔다.
- `retention_expire`는 workspace 행이 기간을 정하지 않았으면 키 전체 행의 기간을 따르고, `no_expiry` 범위는 지우지 않는다.
- `memento-mcp cleanup`은 forget과 같은 삭제 문장과 삭제 뒤 정리(링크, 사례 사본, 색인)를 거친다.

### Fixed

- 분할 롤백이 분할과 무관한 기존 파편을 지우던 결함. 분할 자식과 본문이 같은 파편이 이미 있으면 저장은 기존 행을 돌려주는데, 그 행을 자식으로 담아 롤백 때 지우고 성공 때는 계보와 `part_of` 링크를 붙였다. 새로 만든 행만 자식으로 담는다.
- 같은 본문을 importance 0.3 미만으로 다시 저장하면 기존 permanent 파편의 등급이 `short`로 내려가던 결함. 낮은 중요도 등급은 새로 만든 행에만 적용한다.

## [8.1.0] - 2026-11-19

### Added

- 사용 사건(`fragment_use_events`, migration-083). `access_count`와 `ema_activation`은 노출(recall 반환, context 주입, 그래프 확산)로 오르므로, 에이전트가 파편 id를 지목한 사건만 따로 남긴다. tool_feedback의 relevant 판정, `amend(assertionStatus=verified)`, reflect `lessons_applied`의 helped와 failed, link 도구로 만든 링크의 양 끝, 교훈 `evidenceIds`다. `MEMENTO_USE_SIGNAL`(off, shadow, on. 기본 shadow). shadow는 사건을 기록하고 context 온도 정렬을 지금 방식, 사용 기준, 가산점 없음으로 나란히 계산해 차이만 지표 `memento_context_shadow_diff`에 남긴다. on은 온도 정렬의 최근, 빈도 가산점을 사용 사건으로 준다. GC, 앵커 승격, 90일 하향은 노출 기준 그대로다. 사건은 180일 보존한다.
- tool_feedback `fragment_judgments`(`{id, relevant}` 배열). 파편마다 판정해 `tool_feedback_fragments`(migration-083)에 남긴다. `search_event_id`를 주면 그 recall이 돌려준 파편만 받고, 응답 `fragments_judged`, `fragments_ignored`로 건수를 알린다.
- reflect `lessons_applied`(`{id, outcome}` 배열, outcome은 helped, failed, not_applicable). 결과는 `lesson_outcomes`(migration-083)에 세션마다 한 번 남는다. 교훈의 신뢰도는 Beta(1+helped, 1+failed) 평균이고, 서로 다른 세션에서 실패가 쌓여 성공보다 많아진 교훈은 `contested`가 되어 context에서 빠진다(helped 3 이상이면 failed가 helped를 넘을 때). recall은 교훈에 `lesson_outcome`(helped, failed, not_applicable, n, reliability, state)을 싣는다.
- context 교훈 색인과 `MEMENTO_LESSON_INDEX`(off, on, ab. 기본 on), `MEMENTO_LESSON_INDEX_LIMIT`(기본 8). 같은 workspace 교훈의 cue 한 줄과 id를 남은 토큰 예산 안에서 `[LESSON INDEX]` 구획과 응답 `lessonIndex`에 싣는다.
- recall 응답 `alreadySeen`. 같은 세션의 context가 이미 주입해 본문을 뺀 파편을 점수 순 최대 5개까지 id, type, 첫 문장으로 알린다. 대화 압축으로 본문을 잃었으면 그 id로 다시 조회한다.
- 정리 단계 `ema_decay`와 `MEMENTO_EMA_DECAY`(기본 on). 60일 넘게 접근이 없는 비앵커 파편의 `ema_activation`을 0으로, 30~60일 구간은 미접근 구간마다 한 번 절반으로 내린다. 바꾼 값은 주기 변경 기록(`ema_decayed`)에 남아 주기 되돌리기로 복원된다.
- 정리 단계 `daily_metrics`. 끝난 날의 관측 사용률, 피드백 보고율, 교훈 반환율, 교훈 helped 비율, 30일 미사용률을 키별로 `memory_daily_metrics`(migration-083)에 분자, 분모와 함께 남긴다.
- 정리 단계 `lesson_probe`. 하루 한 번 저장된 cue 벡터로 교훈이 같은 키 상위 5건에 오는지, 교훈과 코사인 0.9 이상인 다른 procedure가 있는지, not_applicable이 쌓인 교훈이 있는지를 `memory_daily_metrics`(metric `lesson_probe`)에 남긴다. 파편과 접근 기록은 바꾸지 않는다.
- 지표 `memento_injection_tokens{tool}`, `memento_context_shadow_diff{comparison}`(표본 비율 `MEMENTO_CONTEXT_SHADOW_RATE`, 기본 0.1), `memento_context_contested_excluded_total`, `memento_context_lesson_index_lines`.

### Changed

- `feedback_calibration` 단계가 세션 단위 importance 배수(1.1, 0.95, 0.85)를 곱하지 않는다. 이 배수는 recall에서 받은 파편이 아니라 그 세션에서 쓴 파편에 곱해졌고, 활동 기록이 남아 있는 동안 주기마다 다시 곱해졌다. 접근 0건 + 90일 경과 파편의 0.5배 하향은 그대로다.

## [8.0.0] - 2026-11-12

### Added

- 파생 파편의 계보(`fragment_lineage`, migration-081). 분할 자식과 reflect 교훈이 원본을 기록한다. 원본을 forget하거나 거절(`rejected`)하거나 사용자가 대체(`supersedes`, slot)하면 파생 파편은 `support_state=revoked`, 원본 본문을 amend하면 `stale`이 된다. 두 상태의 파편은 지우지 않지만 context의 모든 구획에서 빠지고, recall에는 `support_state`, `support_reason`, `derived_from`과 함께 나온다. 분할로 원본이 닫히는 것과 만료 삭제는 전파하지 않는다. forget 응답의 `purged.derived_revoked`, amend 응답의 `derived_marked`가 상태를 바꾼 수다.
- reflect `lessons` 항목의 선택 필드 `evidenceIds`. 같은 키의 근거 파편을 교훈의 계보로 남긴다.
- remember와 recall의 `slot`("주체.속성"). 같은 키, workspace, agent의 같은 slot에 새 값이 오면 이전 값을 자동으로 대체하고(`slot_superseded`), recall `slot`은 그 자리의 현재 값을 돌려준다.
- `MEMENTO_DIRECTIVE_ORIGIN_GATE`(off, warn, enforce. 기본 warn). origin이 `tool_output`, `agent_inferred`, `consolidation`, `import`인 preference와 procedure를 warn은 context CORE와 Learning에 넣고 세며, enforce는 빼고 같은 출처의 새 명령형 쓰기("항상", "반드시", always, must 등)를 검토 대기(`low_authority_directive`)로 둔다. 검토 승인됐거나 `quality_verified`인 파편과 앵커는 대상이 아니다.
- 정리 주기의 변경 기록(`consolidation_changes`, migration-082)과 되돌리기. 주기마다 `cycleId`가 생기고, 닫기(중복 병합, 의미 중복 정리, 압축, 모순 해소, 대체 탐지, 분할 원본), 분할 자식 생성, 앵커 자동 승격이 같은 SQL 문장에서 기록된다. 관리 API `GET /consolidation/cycles`가 최근 주기를, `POST /consolidation/cycles/:id/rollback`이 한 주기를 되돌린다. 기록은 30일 보존한다.
- 세션 사이 정리 단계 `session_lessons`와 스위치 `MEMENTO_SESSION_LESSONS`(기본 off). 켜면 정리 주기가 최근 24시간 안에 검증 결과, 마일스톤, 종결까지 간 사례의 사건 기록을 LLM 체인에 보내 교훈을 제안받는다. 제안은 origin `consolidation`, 검토 대기(`consolidation_proposal`)로만 저장되고 관리 API `/review`에서 승인해야 context에 주입된다. 근거 파편은 계보로, 생성은 주기 변경 기록으로 남는다.
- `memento-mcp benchmark --mode action`. 도구 인자가 여러 번 갱신된 뒤 recall 1순위로 인자를 채웠을 때 최신 값(correct), 이전 값(stale), 미발견(miss)을 slot 방식과 일반 검색 방식별로 세고 평균 반환 토큰과 지연을 낸다. 리더 모델을 부르지 않는다. 골드셋은 `tests/fixtures/action-goldset.jsonl`이다.
- `scripts/backfill-fragment-lineage.js`(기존 분할 자식의 계보, 원본 없는 자식의 근거 상태)와 `scripts/backfill-learning-source.js`(자동 회고 학습 항목의 source). 둘 다 기본은 미리보기이고 `--execute`로 반영한다.

- `MEMENTO_METRICS_TOKEN`. `GET /metrics`만 통과하는 지표 전용 Bearer 토큰이다. 수집기에 마스터 키를 두지 않아도 된다. 마스터 키는 계속 `/metrics`를 통과한다.
- `MEMENTO_SESSION_CREDENTIAL_CHECK`(off, warn, enforce. 기본 warn). 유효한 세션의 요청(`POST /mcp`, `GET /mcp`, `POST /message`)에 자격 증명이 함께 오면 그 자격 증명을 세션 주체와 대조한다. warn은 `memento_session_credential_total{result}`와 경고 로그만 남기고, enforce는 무효하거나 만료된 자격 증명을 401, 다른 주체의 자격 증명을 403으로 거부한다. 자격 증명을 보내지 않은 요청은 판정하지 않는다.
- `MEMENTO_BIND_HOST`. 리슨 주소를 정한다. 비워 두면 모든 인터페이스에 리슨한다.
- `link`와 `unlink`의 `workspace` 인자. 공유 workspace가 제한된 그룹 멤버의 파편을 다룰 때 그 workspace를 지정한다.
- 인증된 `GET /health` 응답의 `flags`. `TRUST_PROXY_HOPS` 없이 `X-Forwarded-For`를 받았으면 `trust_proxy_hops_unset`이 들어간다.

### Changed

- 라이선스가 Apache 2.0에서 AGPL-3.0으로 바뀐다. 소스를 공개하지 않고 쓰려면 상용 라이선스가 필요하다. 7.3.0 이하 버전에는 계속 Apache 2.0이 적용된다.
- 내보내기 형식 버전 2가 출처 열(`origin`, `observed_client`, `trust_tier`)과 검토 열(`review_state`, `review_reason`)을 싣는다. 가져오기는 파일의 origin을 이어받되 등급을 올리지 않고, 검토 대기 행은 검토 대기로 들인다. 되살리기가 아닌 가져오기는 remember와 같은 검토 규칙을 판정한다. 출처 열이 없는 파일은 전처럼 `import`(등급 2)로 들어온다.
- 중복 병합(`merge_duplicates`)이 중복 파편을 지우지 않고 닫고 승계자로 `superseded_by` 링크를 남긴다. 열린 파편끼리만 묶는다.
- 정리 주기에 `session_lessons`, `gc_consolidation_changes` 단계가 더해져 28단계가 된다.

- 호환성 변경: `MEMENTO_OAUTH_REDIRECT_CHECK`의 기본값이 `enforce`, `MEMENTO_SSE_QUERY_KEY`의 기본값이 `deny`가 된다. `/authorize` 오류 응답은 등록되지 않은 `redirect_uri`로 이동하지 않고 400 JSON을 돌려주고, 옛 SSE의 `?accessKey=` 쿼리 키는 401을 받는다. 옛 동작이 필요한 설치는 `MEMENTO_OAUTH_REDIRECT_CHECK=warn`, `MEMENTO_SSE_QUERY_KEY=allow`를 적는다.
- 스키마에 없는 호출 인자는 처리기에 전달되지 않는다. 응답의 `_meta.ignored_args`는 전과 같이 이름을 알린다. 클라이언트가 보낸 `_` 접두 인자는 이름과 관계없이 지운다. `dryRun`은 미리보기를 지원하지 않는 도구가 그 요청을 거부할 수 있게 전달한다.
- `MEMENTO_ADMIN_AUTH_BACKOFF=on`의 지연이 `TRUST_PROXY_HOPS`가 설정된 설치에서 요청 주소별로 걸린다. 다른 주소의 실패로 올바른 마스터 키가 429를 받지 않는다. `TRUST_PROXY_HOPS`가 없는 설치는 전과 같이 모든 시도를 늦춘다.
- `GET /authorize`에 IP 요청 한도가 걸린다. 클라이언트 자동 등록은 `/register`와 같은 시간당 상한(`MEMENTO_DCR_MAX_PER_HOUR`)을 쓰고, `response_type=code`와 S256 `code_challenge`가 없는 요청은 클라이언트를 등록하지 않고 400을 받는다.
- 옛 SSE의 `POST /message`가 `/mcp`와 같은 키·IP 요청 한도를 쓴다.
- codex-cli, qwen-cli, agy-cli도 `MEMENTO_LLM_CLI_TOOL_APPROVAL=none`(기본)에서 서버 작업 디렉터리가 아닌 빈 임시 디렉터리에서 실행된다.
- OAuth 토큰 갱신에 `client_secret`이 오면 토큰이 묶인 키와 같아야 한다. 다른 키의 secret으로는 갱신할 수 없다.
- 마스터 키 로그인 쿠키로 인증한 관리 API의 상태 변경 요청은 다른 출처의 페이지가 보낸 경우 거부된다(`Sec-Fetch-Site`가 `same-site` 또는 `cross-site`이고 `Origin`이 `ADMIN_ALLOWED_ORIGINS`에 없을 때).
- SessionStart 훅이 `context` 도구와 같은 workspace 읽기 허가(`MEMENTO_WORKSPACE_READ_AUTHZ`)를 거친다.
- mongoose 하위 의존성을 9.12.1로 올린다.
- 행 수준 보안 정책이 접속 역할에 적용되는 설치에서, 풀로 바로 보내던 파편 표 질의와 자체 트랜잭션이 키 목록이나 주체(`admin`, `system`)를 정책에 넘긴다. 관리 API와 CLI는 `agentId`가 붙은 파편도 읽고, 키 요청의 저장·수정·중복 조회·부가 정보 조회는 그 키 범위로 한 번 더 걸린다. 표 소유자로 접속하고 FORCE가 꺼진 설치는 질의가 전과 같다(`docs/operations/row-level-security.md`).

### Fixed

- `memento-mcp import --key`가 파일이나 표준 입력에서 아무것도 가져오지 않고 출력 없이 종료 코드 0으로 끝났다.
- 등급 1 파편이 내보냈다가 가져오면 등급 2가 되어 context 주입 대상이 됐다.
- context의 Learning과 Working 구획이 등급 1 파편을 주입했다. Redis 작업 기억 항목은 검토 대기 파편도 주입했다. 두 구획이 CORE, ANCHOR와 같은 출처 판정을 한다.
- 자동 회고의 학습 항목이 `LEARNING:` 접두어를 본문에 둔 채 세션 source로 저장되어 context의 Learning 구획에 나오지 않았다. 이제 저장 전에 접두어를 떼고 source를 `learning_extraction`으로 둔다.

## [7.3.0] - 2026-11-09

### Added

- recall이 `limit`을 받는다. `pageSize`의 별칭이고 둘 다 주면 `pageSize`를 쓴다.
- 도구 응답의 `_meta.ignored_args`가 스키마에 없어 쓰지 않은 인자의 이름을 알려 준다.

### Changed

- recall의 `large_limit_no_budget` 제안을 `page_cut_by_budget`으로 바꿨다. 건수를 지정했고 `tokenBudget`을 지정하지 않았는데 예산 때문에 요청보다 적게 돌아왔을 때 나오고, `nextCursor`를 권한다.
- 유사 중복은 파편별 로그 대신 5분 단위로 키와 topic별 합계와 표본 한 쌍을 남긴다.

### Fixed

- 외부 NLI 호출이 실패하면 그 판정을 건너뛰지 않고 내장 모델로 처리하며, 외부 서비스가 복구되면 정리 주기에 외부 모드로 돌아간다. 외부 health 확인이 오류 응답을 정상으로 보지 않는다.
- recall의 근거 상태가 핵심 낱말이 하나뿐인 질의에서도 판정된다. 전에는 낱말이 결과에 없어도 `supported`였다.
- 근거 상태의 덮임 판정이 결과의 키워드도 본다. 키워드로 찾은 파편이 `partial`로 나오지 않는다.

## [7.2.2] - 2026-11-09

### Fixed

- recall의 `repeat_query` 제안은 같은 키가 같은 검색 조건을 5분 안에 3번 보낼 때만 나온다. 전에는 키워드가 달라도 키워드 검색이 3번이면 나왔다. `cursor`로 다음 페이지를 읽는 호출은 세지 않는다.

## [7.2.1] - 2026-11-09

### Changed

- 런타임 의존성 `garu-ko`를 0.12.1로, `openai`를 7.50.0으로, 개발 의존성 `eslint`를 10.14.0으로 올렸다. `git pull` 뒤 `npm install`을 실행하고 서비스를 재시작한다.
- `garu-ko` 0.12에서 일부 고유명사의 형태소 경계가 달라진다. 이미 저장된 파편의 어휘 토큰은 다시 계산하지 않는다.

### Removed

- recall의 `_meta.suggestion`에서 `no_type_filter_noisy` 제안을 뺐다. `type` 파라미터는 그대로 쓴다.

## [7.2.0] - 2026-11-09

### Added

- `unlink` 도구: 방향이 정해진 링크 한 건을 해제한다. 파편과 다른 링크는 바뀌지 않고, `link`로 다시 걸 수 있다. `dryRun`, 그룹 `link` 권한, 감사 이벤트 `memory.unlink`를 지원한다. `contradicts`와 닫힌 파편의 `superseded_by`는 해제할 수 없다.

### Changed

- `link` 응답의 `relationType`은 실제로 저장된 관계다. 기존 관계가 유지되면 요청한 값을 `requestedRelationType`으로 함께 돌려준다.
- `superseded_by`와 `contradicts`는 다른 관계로 덮이지 않는다. 모순이 해소될 때 `contradicts`가 `superseded_by`로 바뀌는 전환은 유지된다.
- `forget` dryRun의 `linked_count`는 호출자의 키 범위 안에 있는 활성 링크 수다.

### Fixed

- 사이클 검사가 `linked_to` 대신 활성 방향 링크를 따라간다. 새 링크를 놓치거나 사이클이 없는 쌍을 사이클로 판정하던 문제가 사라진다.
- 기존 관계가 유지되어 `resolved_by`로 저장되지 않았을 때 error 파편의 중요도를 낮추지 않는다.
- 관리자 모순 해소와 가져오기가 소프트 삭제된 링크를 되살린다.
- 의미 중복 병합이 승계자 쪽의 소프트 삭제 행에 막히지 않고 활성 링크를 옮긴다.
- 종료할 때 응답 뒤에 남은 자동 링크, 접근 기록, 감사 기록, 세션 자동 회고가 끝난 뒤에 DB 풀을 닫는다. 재시작 순간에 자동 링크 생성이 실패하던 문제가 사라진다.

## [7.1.0] - 2026-11-04

### Added

- 키 그룹 멤버마다 권한을 정한다. 권한은 `read`, `share`, `link`, `amend`, `forget`이고 기본값은 `read`, `share`, `link`다. A가 `read`를, B가 `share`를 가지면 A는 B의 파편을 읽으며, `link`, `amend`, `forget`을 받으면 그 파편에 링크를 걸고 고치고 지울 수 있다. 기존 멤버는 기본 권한을 받으므로 동작이 그대로다(migration-073).
- 멤버가 공유할 workspace를 고른다(`shared_workspaces`). 목록을 정하면 다른 멤버는 그 workspace를 요청할 때만 이 멤버의 파편을 보고, 비워 두면 전체를 공유한다.
- 그룹 파편 상한을 둔다(migration-077). 멤버 키 전체의 파편 수가 상한에 이르면 멤버 키의 저장을 거부하는데, 응답은 `fragment_limit_exceeded`이고 `scope`는 `group`이다.
- 키나 workspace마다 보존 기간을 정하면 그보다 오래된 파편이 정리 주기에 지워지고, 앵커는 남는다(migration-078).
- 키별 workspace 별칭을 둔다(migration-079). `/home/u/jobs/proj`처럼 들어온 이름을 정식 이름 `proj`로 바꿔서 저장하고 읽는다.
- 관리 API에 멤버 권한과 공유 workspace 변경, 실효 권한 표, 키 접근 조회, 그룹 상한, 보존 정책, workspace 별칭을 더했고, 경로는 [API 참조](docs/api-reference.md)에 있다.
- 관리 콘솔 그룹 화면에서 권한, 공유 workspace, 실효 권한, 그룹 상한을 다루고, 키 화면에서 그룹 접근과 보존 정책을 본다.
- 관리자 계정 역할이 `역할@g:<그룹 id>/<workspace>` 형식으로 그룹 범위를 받으면, 그 관리자는 자기 그룹의 키만 본다.
- CLI에 `memento-mcp group`, `memento-mcp workspace`, `memento-mcp export --group`을 더했다.
- `memento-mcp benchmark`에 시간 질의 골드셋과 `--isolation-probe`를 더했다. `--isolation-probe`는 같은 workspace 이름을 쓰는 다른 키의 파편이 결과에 섞이는지 센다.
- 설정 `EMBEDDING_STORAGE`, `MEMENTO_VECTOR_PREWARM_MINUTES`, `MEMENTO_ADMIN_STATS_CACHE_MS`, `MEMENTO_EMBEDDING_MEMORY_CACHE_SIZE`, `MEMENTO_QUALITY_EXCLUDE_KEY_IDS`를 더했고, 뜻은 [설정](docs/configuration.md)에 있다.
- 지표 `memento_tool_args_unknown_total`이 스키마 밖 도구 인자 수를 센다.

### Changed

- 읽을 수 없는 다른 키 파편을 `forget`하면 없는 파편과 같이 `deleted: 0`을 돌려주므로 존재 여부가 드러나지 않는다.
- 다른 키가 쓴 공유 파편은 recall 순위 점수에 0.9를 곱해서, 같은 내용이면 내 파편이 앞선다.
- 다른 키가 `amend` 권한으로 본문을 고치면 그 파편의 신뢰 등급이 한 단계 내려가고, 등급 1은 context의 ANCHOR와 CORE에 들어가지 않는다.
- 자동 링크는 같은 키의 파편끼리, 또는 `link` 권한을 받은 멤버의 파편과만 만든다.
- 세션의 Redis 키를 API 키별로 나눠서, 다른 키가 같은 세션 id를 보내도 기록이 섞이지 않는다.
- `remember`의 자동 링크는 응답을 보낸 뒤에 처리한다.
- 링크 쓰기는 upsert 한 문장으로 끝난다. `linked_to`는 저장할 때 선언한 링크 대상만 담고 실제 링크는 `fragment_links`를 따르며, 내보내기 형식 2가 `linked_to`를 싣는다.
- recall의 근거 판정은 저장된 `content_tokens`를 쓰므로 결과 본문을 다시 형태소 분석하지 않는다.
- 관리 콘솔 `/stats`의 DB 집계는 60초 동안 다시 쓰고, 질의 임베딩은 Redis 앞의 프로세스 메모리에도 캐시한다.
- `EMBEDDING_STORAGE=halfvec`이면 임베딩 열을 halfvec으로 만든다. 차원이 같은 vector 열은 `scripts/post-migrate-flexible-embedding-dims.js`가 값을 그대로 옮기므로 다시 임베딩하지 않는다.
- 관리자 workspace 바인딩은 그룹 범위가 있을 때만 받고, 그룹 범위가 없는 기존 workspace 바인딩은 판정에 쓰지 않는다(migration-074).
- 키 상태와 키 정책 캐시를 `lib/keys/`에 모았다. 관리 API와 CLI가 키를 바꾸면 Redis `memento-mcp:key-invalidate` 채널로 다른 서버 프로세스에 알린다.
- 행 수준 보안 정책이 키 목록 `app.current_key_ids`를 받아서 그룹 공유 읽기도 정책을 통과한다(migration-080).
- 검색 품질 집계는 `MEMENTO_QUALITY_EXCLUDE_KEY_IDS`에 적은 키를 뺀다.
- 쓰이지 않던 `valid_from` 색인 둘을 지웠고(migration-075), `search_events`의 autovacuum 임계값을 5%로 낮췄다(migration-076).
- 시험 컨테이너 포트는 `MEMENTO_TEST_DB_PORT`로 바꾼다.

### Fixed

- 열린 세션이 그룹 멤버십, 멤버 권한, 키 기본 workspace를 다시 읽는다. 전에는 그룹에서 뺀 키의 파편을 세션이 끝날 때까지 읽었지만, 이제 `MEMENTO_SESSION_KEY_RECHECK_MS`(기본 30초) 안에 반영되고 관리 API로 바꾸면 바로 반영된다.
- 같은 키가 같은 본문을 다른 workspace에 저장해도 정리 주기가 한쪽을 중복으로 지우지 않는다.
- `amend`는 클라이언트가 보낸 `groupKeyIds`를 읽기 범위로 쓰지 않는다.
- 사례 이벤트의 `sequence_no`를 키마다 0부터 매겨서, 다른 키가 같은 `case_id`를 써도 번호가 섞이지 않는다.
- `memento-mcp benchmark`의 정리는 적재한 키와 workspace의 파편만 지운다.
- 작업 기억 행을 조회하거나 비우거나 예산에 맞춰 정리할 때 그 키의 행만 다룬다.
- 종료할 때 처리 중인 HTTP 요청이 끝난 뒤에 DB 풀을 닫으므로 `Cannot use a pool after calling end on the pool` 경고가 나지 않는다.
- 같은 키로 다시 initialize하면 기존 세션을 다시 쓰는데, 이 경로에서 나던 `Reused session persistence failed` 오류를 고쳤다.
- 요청을 처리하다 오류가 나면 500으로 답하고 서버 프로세스는 계속 돈다.
- OAuth 토큰 만료 연장, 작업 기억 Redis 삭제, 유휴 세션 reflect가 실패하면 경고 로그를 남긴다.

## [7.0.0] - 2026-11-01

### Changed

- 시맨틱 하한을 임베딩 모델별로 둔다(`semanticSearch.modelCalibration`). bge-m3는 하한 0.48, 학습 하한 0.48이고 질의 의도별 하한 보정을 적용하지 않는다. 이전에는 text-embedding-3-small 기준 하한 0.40과 개념 질의 보정 -0.20을 그대로 써서, bge-m3에서는 질의마다 7천~1만 건의 무관 파편이 하한을 넘었다. 하한보다 낮게 학습된 SearchParamAdaptor 행은 읽을 때 하한으로 올린다. 맞는 항목이 없는 모델은 동작이 같다.
- bge-m3의 순위 점수를 바꿨다. 유사도는 0.50~0.85 구간을 0~1로 펴서 넣고(`rankBand`), 가중치는 중요도 0.3, 최근성 0.1, 유사도 0.6이다(`ranking`). similarity 없이 들어온 후보(키워드, 그래프 이웃, 연결 파편)도 같은 요청의 질의 벡터와의 코사인으로 순위를 매긴다. 이전에는 유사도가 0.65~0.80에 몰려 순위에 거의 반영되지 않았고, 최근성 0.3이 지난주 파편에 0.25점을 더 주어 유사도 차이를 덮었다. 골드셋 R@1은 격리 80%→97%, 코퍼스 83%→97%다. 응답의 `similarity` 값은 그대로다.
- `memento-mcp benchmark --age-spread <일수>`가 골드셋의 `mentionTime`을 지난 일수 안에 흩는다. 골드셋이 늘 가장 최근 파편이 되어 최근성 가중치의 영향을 재지 못하던 측정을 보완한다.
- 관리 API `/memory/graph`의 노드 상한이 10000에서 관리 콘솔과 같은 1000으로 바뀌었다. 10000건 응답은 약 3초, 10MB였다. 응답에 실제로 적용한 `limit`을 싣는다.
- 정리 주기에 `dead_reference_sweep`(linked_to의 없는 파편 id 제거)과 `orphan_copy_sweep`(원본 없는 사례 요약 사본 치환) 단계를 더했다. 삭제 뒤 정리 실패는 `memento_delete_cleanup_failures_total{step}`, 정리 주기가 지운 참조 수는 `memento_dead_references_swept_total`로 낸다.
- `amend`가 중복 때문에 수정하지 않았을 때 `code: "duplicate"`를 싣는다. `merged: true`는 이전 응답과의 호환을 위해 같이 싣지만 병합은 하지 않는다. `supersedes`는 효과가 없으며 지정하면 `validation_warnings`에 `supersedesIgnored`를 싣는다.
- `forget` 스키마에 `workspace`, `reflect` 스키마에 `caseId`를 넣었다. 처리기는 이미 이 값을 읽고 있었다.
- recall `contextText`, tool_feedback의 링크 weight 갱신 설명이 `ENABLE_SPREADING_ACTIVATION`, `ENABLE_RECONSOLIDATION`이 켜진 서버에서만 동작한다고 적는다. 결과 0건 제안(`empty_result_no_context`)은 SpreadingActivation이 켜진 서버에서만 contextText를 권한다.
- context의 `active_errors` 힌트가 해결 표시(`resolution_status=resolved` 또는 reflect가 붙이는 `[해결됨]` 접두사)가 있는 error 파편을 미해결로 세지 않는다. 이전에는 reflect가 남긴 해결 기록까지 forget하라고 안내했다. 해결된 에러는 원인과 해결을 procedure로 남긴 뒤 forget하도록 서버 안내문, forget 도구 설명, SKILL.md, API 문서의 순서를 바꿨다.
- `forget` 도구 설명과 SKILL.md가 permanent 계층이 되는 조건(preference, 저장할 때 요청한 importance 0.8 이상, 주기 정리의 승격), topic 삭제가 한 번에 200건까지 지우고 permanent를 남긴다는 점, permanent인 error 파편을 지울 때 `force=true`가 필요하다는 점을 안내한다. SKILL.md의 dryRun 응답 형식 설명을 실제 응답에 맞췄다.

### Fixed

- 질의 임베딩 캐시가 Redis에 저장된 벡터를 읽지 못하던 문제를 고쳤다. Redis가 돌려준 Buffer가 4의 배수가 아닌 위치에서 시작하면 벡터 복원이 RangeError로 실패했고, 오류를 캐시 미스로 처리해 recall마다 질의 임베딩을 새로 만들었다.
- 자동 reflect가 "forget 도구를 4회 실행했다", "관련 정보를 검색했다"처럼 도구 활동만 서술한 항목을 저장하지 않는다. 자동 reflect의 입력은 도구 호출 수와 검색 키워드뿐이라 이런 문장만 나왔고, 저장되면 검색 결과에 섞였다. 에이전트가 직접 부른 reflect는 대상이 아니다.
- `remember`, `amend`, `link`, `forget`이 boolean이 아닌 `dryRun`(예: `"true"`)을 거부한다. 인자 검증이 `warn`·`off`인 서버에서 이런 값이 들어오면 실제로 쓰면서 감사 이벤트를 남기지 않았다.
- `amend` 미리보기(`dryRun=true`)가 멱등 기록을 남기지 않는다. 같은 `idempotencyKey`로 미리본 뒤 실제 수정을 부르면 수정 대신 미리보기 응답이 돌아왔다.
- `reflect`가 `dryRun`을 받으면 저장하지 않고 거부한다.
- 만료된 멱등 기록과 같은 키로 새 응답을 기록하면 덮어쓴다. 이전에는 만료 행이 남아 있으면 새 응답이 저장되지 않아 같은 키의 재호출이 매번 다시 실행됐다. 만료 행은 5분마다 지운다.
- 이미 백필로 임베딩이 채워졌거나 지워진 파편의 임베딩 dead 항목을 5분마다 지운다. 남은 수는 `memento_embedding_dead_letters`로 낸다.
- id로 `forget`하면 대체된(`valid_to`가 있는) 파편도 지운다. 이전에는 오류 없이 `deleted: 0`을 돌려줬다.
- 관리 콘솔이 주소의 `?key=`로 받은 마스터 키를 읽은 즉시 주소에서 지운다.
- `affect` 필터를 준 recall에서 L1 보충 조회로 가져온 파편이 모두 빠지던 문제를 고쳤다. 보충 조회(`getByIds`)와 단건 조회가 `affect`를 읽지 않았고, 보충 조회는 `key_id`도 읽지 않아 `includeKeyName`의 값이 비었다.
- `remember`가 소유권 검사에서 떨어진 `linkedTo` id를 `linked_to`에 저장하지 않는다. 링크는 만들지 않으면서 배열에는 없는 파편이나 다른 키 파편의 id가 남았다.
- 만료 삭제, reflect 정리, 정확 중복 병합, 단건·묶음 삭제, 에이전트 전체 삭제가 forget과 같은 정리를 거친다. 지운 파편을 가리키는 다른 파편의 `linked_to`, 사례 요약 사본, 묶음 요약, 서버 기록 모순 해소 파편, Redis 색인을 지운다. 이전에는 forget만 정리해, 정리 주기가 지운 파편의 id가 다른 파편 `linked_to`에 남고(허브 승격과 recall 응답의 `linked_to`가 그 id를 셌다) 지운 본문의 요약 사본이 남았다. 정확 중복 병합은 지우는 파편의 링크를 남는 파편으로 옮긴다.
- 그룹 키의 topic `forget`이 다른 멤버의 파편을 Redis 색인에서만 지우고 행은 남기던 문제를 고쳤다. 삭제는 그 파편을 쓴 키만 하며(amend와 같은 규칙), topic 대상도 쓴 키의 파편만 고른다. id로 다른 키 파편을 지우려 하면 `No permission to delete this fragment`가 돌아온다.
- 링크 자동 생성(GraphLinker), batch_remember의 색인·임베딩 대기열 적재, reflect의 milestone 연결이 실패를 기록하지 않고 삼키던 것을 경고 로그로 남긴다. GraphLinker는 그사이 지워진 파편(외래 키 위반)만 조용히 건너뛴다.
- 구조상 발동할 수 없던 정책 규칙 `assertionNotContradictory`(없는 열 `assertion_rejected`를 봤다)를 지웠다.
- Redis 대기열 길이(`getQueueLength`)가 넣고 꺼내는 키(`queue:<이름>`)와 다른 키를 읽어 항상 0이던 문제를 고쳤다. 품질 평가 대기열의 넘침 처리가 한 번도 동작하지 않았다.
- 품질 평가 대기열이 상한을 넘으면 오래된 작업을 지연 목록으로 옮겨 나중에 평가한다. 예전 처리는 버리면서 `quality_verified=false`로 표시해, 그 파편은 다시 평가되지 않고 importance 0.8 이상 승격이 영구히 막혔다.
- 자동 reflect(AutoReflect)가 세션의 API 키로 요약을 저장한다. 세션 요청이 workspace를 하나만 썼으면 그 workspace에, 아니면 키 기본 workspace에 저장한다. 이전에는 키와 workspace를 넘기지 않아 모든 사용자의 자동 요약이 master 소유 전역 파편이 됐다. 그래서 사용자는 다음 세션의 context에서 자기 요약을 받지 못했고 master의 context에는 모든 사용자의 요약이 섞였다. 비활성이거나 쓰기 권한이 없는 키의 세션은 요약하지 않는다.

## 6.x 이전

6.10.0 이전의 변경 이력은 저장소의 [docs/changelog/CHANGELOG-6-and-earlier.md](https://github.com/JinHo-von-Choi/anchormind/blob/main/docs/changelog/CHANGELOG-6-and-earlier.md)에 있다.
