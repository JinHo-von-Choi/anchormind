# Changelog

## [Unreleased]

### Added

- `MEMENTO_TRUSTED_PROXIES`. 소켓 상대 주소가 이 대역에 들 때만 `X-Forwarded-For`와 `X-Forwarded-Proto`를 읽는다. 서버 포트에 직접 닿은 요청은 헤더와 관계없이 소켓 주소로 판정한다.
- `MEMENTO_PUBLIC_URL`. OAuth `issuer`, `resource`, `resource_metadata`를 요청 헤더 대신 이 origin으로 만든다.
- 관리자 화면에 `'unsafe-inline'` 없는 `Content-Security-Policy-Report-Only`를 함께 보내고, 위반 보고를 `POST <관리 경로>/csp-report`로 받아 `memento_admin_csp_violation_total{directive}`로 센다.
- 관측 지표 `mcp_oauth_raw_key_client_total{kind}`(키 원문 `client_id` 사용), `mcp_oauth_token_client_id_missing_total`(`client_id` 없는 코드 교환).
- `MEMENTO_MODEL_CACHE_DIR`. 로컬 임베딩, 내장 재순위화, 내장 NLI가 받은 모델 파일 위치다. 기본은 `~/.cache/anchormind/models`이고, 이전 버전이 `node_modules` 안에 받아 둔 캐시가 있으면 그것을 먼저 쓴다.
- `MEMENTO_REPORT_DIR`. 정리 주기의 도구 피드백 보고서 위치다(기본 `docs/reports`).
- Docker 이미지에 `HEALTHCHECK`(`/health/ready`)와 `/data` 볼륨을 넣었다. 로그, 보고서, 모델 캐시가 `/data` 아래에 쌓인다. 로컬 모델용 `local-models` 대상을 따로 빌드한다.
- 지표 `memento_ignored_errors_total{site}`. 응답이나 작업을 막지 않으려고 버린 오류를 위치별로 센다. 내용은 debug 로그로 남는다.
- 도구 인자 별칭: recall `query`(`text`), forget `fragment_id`와 `fragmentId`(`id`), tool_feedback `searchEventId`(`search_event_id`). 원래 이름을 함께 주면 원래 이름을 쓴다.
- 처리를 지운 환경 변수(`MEMENTO_STORAGE`, `ENABLE_PATTERN_ABSTRACTION`, `MEMENTO_SYMBOLIC_TIMEOUT_MS`, `MEMENTO_SYMBOLIC_MAX_CANDIDATES`)가 남아 있으면 기동 경고를 낸다. `MEMENTO_CONFIG_STRICT=true`면 기동을 멈춘다.

### Changed

- `TRUST_PROXY_HOPS`도 `MEMENTO_TRUSTED_PROXIES`도 없으면 `X-Forwarded-For`를 읽지 않고 소켓 주소를 클라이언트 주소로 쓴다. 키 허용 대역(`allowed_cidrs`)은 이 상태에서도 저장할 수 있다.
- 기본값 변경: `MEMENTO_REMEMBER_ATOMIC=true`, `MEMENTO_ADMIN_AUTH_BACKOFF=on`, `MEMENTO_FRAME_OPTIONS=deny`(관리 화면 CSP에 `frame-ancestors 'none'` 포함). `MEMENTO_FRAME_OPTIONS`는 `off`를 받는다.
- `MEMENTO_AUTH_DISABLED=true`로 키 없이 띄운 서버는 `MEMENTO_BIND_HOST`가 비어 있으면 `127.0.0.1`에만 리슨한다.
- OAuth: 인가 코드와 refresh 토큰은 한 번만 쓰인다. 코드 교환은 요청의 `client_id`가 다르면 `invalid_grant`, `resource`가 인가 요청과 다르면 `invalid_target`으로 거부한다. 동의 화면은 `resource`를 코드까지 전달한다. 키 원문을 `client_id`로 쓰는 호환 경로는 코드와 토큰에 키 원문 대신 키 id를 저장한다.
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
- 임베딩 모듈을 `lib/memory/embedding/`으로 옮겼다(`lib/tools/embedding.js`, `lib/embeddings/*`). 옛 경로는 다음 메이저 버전 전까지 같은 내용을 다시 내보낸다.

### Upgrade

- 리버스 프록시 뒤에서 `TRUST_PROXY_HOPS` 없이 운용하던 설치는 모든 클라이언트가 프록시 주소로 보인다. `MEMENTO_TRUSTED_PROXIES`에 프록시 주소를 넣는다. `TRUST_PROXY_HOPS`만 쓰는 설치도 같은 값을 넣으면 직접 접속한 요청의 주소 위조를 막는다.
- 무인증 서버를 컨테이너나 다른 인터페이스에서 열던 설치는 `MEMENTO_BIND_HOST=0.0.0.0`을 적는다.
- 이전 기본값이 필요하면 `MEMENTO_REMEMBER_ATOMIC=false`, `MEMENTO_ADMIN_AUTH_BACKOFF=off`, `MEMENTO_FRAME_OPTIONS=off`를 적는다.
- 로컬 임베딩(`EMBEDDING_PROVIDER=transformers`), 내장 재순위화(`MEMENTO_RERANKER_ENABLED=true`), 내장 NLI(`NLI_SERVICE_URL` 미설정)를 쓰던 설치는 `npm install @huggingface/transformers`를 실행한다. 전역 설치는 `npm install -g @huggingface/transformers`다. Docker는 `--target local-models`로 빌드한다. 내장 NLI는 이전에 기본으로 켜져 있었으므로, 설치하지 않으면 모순 탐지가 NLI 단계 없이 동작한다.
- Docker에서 `/app/logs`나 `/home/node/.cache/huggingface`에 볼륨을 붙이던 설치는 `/data`에 붙인다.
- `.env`에서 `MEMENTO_STORAGE`, `ENABLE_PATTERN_ABSTRACTION`, `MEMENTO_SYMBOLIC_TIMEOUT_MS`, `MEMENTO_SYMBOLIC_MAX_CANDIDATES`를 지운다.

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

## [6.10.0] - 2026-11-01

### Added

- 배경 작업 지표가 생겼다. `memento_link_writes_total{producer,relation}`, `memento_link_write_duration_seconds{producer}`(링크 쓰기), `memento_background_task_duration_seconds{task}`(GraphLinker, TemporalLinker), `memento_tier_transitions_total{transition}`(계층 조정 규칙별 변경 수), `memento_link_cycle_blocked_total{source}`(순환 검사로 만들지 않은 링크 수)다. 라벨과 의미는 [monitoring](docs/operations/monitoring.md#배경-작업-지표)에 있다.

### Changed

- `remember` 응답의 `conflicts`가 같은 topic과 저장 범위에서 유사도 0.8을 넘는 기존 파편을 유사도 순으로 최대 10건 담는다. 이전에는 recall 검색 전체를 토큰 예산 500으로 돌린 결과에서 골라, 예산 안에 든 파편만 들어가고 순서도 유사도 순이 아니었다. 모순 탐지 단계가 벡터 질의 한 번으로 끝난다.
- 링크 하나를 만들 때 링크 행과 양쪽 파편의 `linked_to`를 한 트랜잭션에서 쓴다. 이전에는 트랜잭션 세 개로 나뉘어 중간에 실패하면 `linked_to`가 링크 표와 어긋났다. 시간 링크(temporal)는 새 파편 하나의 링크를 한 번에 쓴다.
- 임베딩이 끝난 파편의 자동 링크(GraphLinker)가 같은 범위의 거리를 한 번만 계산해 중복 판정과 링크 후보를 함께 고른다. key 조건은 색인을 쓰는 형태로 바뀌었다.
- 질의마다 따로 보내던 트랜잭션 설정(에이전트, 키, 시간 상한, 벡터 탐색 폭)을 `set_config` 한 문장으로 보낸다.
- migration-072가 `fragments`의 `access_count`, `ema_activation` 단일 열 색인을 지우고 fillfactor를 90으로 둔다. recall의 접근 기록 갱신이 HOT 갱신이 되어 다른 색인(HNSW 포함)을 다시 쓰지 않는다. 기존 페이지에도 적용하려면 [업그레이드 노트](docs/operations/upgrade-notes.md#5-행이-매우-많은-운영-db)를 따른다.

### Fixed

- `forget`을 topic으로 지정하면 `dryRun=true`를 무시하고 실제로 지우던 문제를 고쳤다. 이때 감사 이벤트도 남지 않았다. 이제 topic 지정 dryRun은 지우지 않고 지울 파편 수, 보호되는 파편 수, 연결 링크 수, 지울 파편 id, 삭제 연쇄 예상 건수를 돌려준다. 감사 이벤트는 처리기가 실제로 미리보기를 했을 때만 생략한다. ([#108](https://github.com/JinHo-von-Choi/anchormind/issues/108))
- topic으로 `forget`하면 permanent 계층 파편도 `force` 없이 지워지던 문제를 고쳤다. topic 조회가 `ttl_tier`를 읽지 않아 보호 검사가 항상 통과했다. force가 없으면 한 번에 지우는 200건을 permanent가 아닌 파편부터 고르고, `protected`는 topic 전체의 permanent 수를 센다.
- `remember`에 `scope=session`과 `dryRun=true`를 함께 주면 작업 기억에 실제로 저장하던 문제를 고쳤다. 이제 저장하지 않고 session 미리보기를 돌려준다.
- `batch_remember`와 `memory_consolidate`는 dryRun을 지원하지 않는데, 스키마 밖 인자를 허용하는 서버(`MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN=true`)에서 `dryRun=true`를 무시하고 실제로 실행했다. 이제 dryRun이 없거나 `false`일 때만 실행하고, 그 밖의 값은 거부한다. `batch_remember`는 이때 감사 이벤트도 남기지 않았다.
- `recall`의 `explanations`가 파편마다 그 파편을 찾은 계층으로 만들어진다. 이전에는 검색에서 돈 계층을 모든 파편에 똑같이 붙였고 `graph_neighbor_1hop`은 붙지 않았다. `search_events.selection_reasons`도 같은 값을 남긴다.
- 링크 일괄 쓰기(`createLinks`, reflect의 세션 링크)가 기존의 더 구체적인 관계(caused_by, resolved_by 등)를 새 관계로 덮어쓰던 문제를 고쳤다. 단건 쓰기와 같은 관계 우선순위와 weight 규칙을 따른다.
- `remember` 직후의 연관 검색이 토큰 예산 절단에서 예산에 들지 않는 후보까지 모두 토큰화해, 흔한 키워드에서는 이벤트 루프가 수백 ms 멈추고 그동안 들어온 다른 요청이 함께 늦어지던 문제를 고쳤다. 토큰 수의 하한(사전 분할 조각 수)이 남은 예산을 넘는 후보는 세지 않는다. 고르는 파편은 이전과 같다.

## [6.9.0] - 2026-10-30

### Added

- 단계별 지연 히스토그램 3종이 생겼다. `memento_recall_l3_stage_duration_seconds`(질의 임베딩과 벡터 조회), `memento_recall_stage_duration_seconds`(recall의 검색, 연결 미리보기, 문맥, 상태, 모순 확인), `memento_remember_stage_duration_seconds`(저장, 색인, 후처리, 모순 탐지, 자동 링크)다. 라벨과 의미는 [monitoring](docs/operations/monitoring.md#recall-remember-단계별-지연-지표)에 있다.

### Changed

- `recall`의 `linked` 미리보기가 `linkRelationType`을 따른다. 지정하지 않으면 resolved_by, caused_by, related 링크를 이 순서로 우선하고 같은 관계 안에서는 가중치 순으로 최대 3건을 고른다. 이전에는 관계와 무관하게 가중치 상위 3건이었다. `includeLinks: false`면 미리보기를 싣지 않는다.
- `idempotencyKey` 재시도 기록의 범위에 `agentId`가 들어간다. 같은 API 키를 쓰는 다른 agent가 같은 키 값을 보내도 서로의 응답을 받지 않는다. migration-071이 유일 색인을 `(scope_key, agent_id, tool, idempotency_key)`로 바꾼다.
- 검색 이벤트(`search_events`)와 검색 지표에는 사용자가 호출한 `recall`만 남는다. 저장 직후의 모순 탐지와 연관 검색은 기록을 남기지 않고, `context`의 유형별 조회는 접근 기록만 남긴다.
- `remember`가 모순 탐지와 자동 링크 생성을 함께 실행한다. `recall`의 연결 미리보기, 문맥, 상태, 모순 확인 조회와 `context`의 영역별 조회도 함께 실행한다. caseMode `recall`은 쓰지 않는 파편 단위 부가 조회를 하지 않는다.
- 대체 관계 후보 탐색이 파편마다 따로 묻지 않고 100건씩 묶어 조회한다.

### Fixed

- `recall`의 `linked` 미리보기가 `linkRelationType`을 무시하고 가중치 상위 3건을 먼저 잘라, 지정한 관계(예: 가중치 4순위의 part_of)가 빠지던 문제를 고쳤다. ([#103](https://github.com/JinHo-von-Choi/anchormind/issues/103))
- `recall` 조건(`type`, `topic`, `caseId`, `resolutionStatus`, `phase`, `affect`, `minImportance`, `timeRange`)이 그래프 이웃, 연결 확장, 기간 검색, 벡터·구간·역질의 검색에서 후보를 자른 뒤에 적용되던 문제를 고쳤다. 조건에 맞지 않는 상위 후보가 자리를 차지해 맞는 파편이 결과에서 빠졌다. 조건은 이제 자르기 전에 SQL에서 걸린다.
- 그래프 이웃과 연결 확장이 점수가 아니라 id 순으로 먼저 잘라 강한 연결이 빠지던 문제를 고쳤다.
- 삭제 표시된 링크가 연결 미리보기, 후보 확장, `graph_explore`, 대체 이력, `reconstruct_history`, 인과 문맥, 관리 콘솔 통계에서 계속 쓰이던 문제를 고쳤다. 삭제 표시된 링크를 다시 만들면 새 링크로 되살린다.
- 검토 대기·거절 파편이 그 파편을 쓴 키가 아닌 다른 키에게 보이던 경로를 막았다. 해당 경로는 `includeContext`의 출처 조회, `context`의 학습 주입, 사례 이벤트(`reconstruct_history`, caseMode)의 요약·간선·근거, 미해결 모순 표시, 관리 콘솔 파편 상세의 연결 미리보기다. 관리 콘솔 연결 미리보기는 요청의 key, group 필터도 따른다.
- `includeContext`의 `nearby_context`가 비어 있던 문제를 고쳤다. 같은 `session_id`에서 앞뒤 30분 안에 저장된 파편을 찾는다.
- `timeRange`가 Hot Cache, 그래프 이웃, 연결 확장 결과에 적용되지 않던 문제를 고쳤다.
- 연결 파편과 `includeHistory` 이력 파편이 `totalTokens`에 빠지고, 연결 파편에 `includeKeyName`의 키 이름이 붙지 않던 문제를 고쳤다.
- `reconstruct_history`의 `timeRange`와 `limit`이 사례 이벤트에도 적용된다.
- `amend`, `forget` 뒤에도 본문에서 뽑은 낱말이 키워드 색인(L1)에 남아 옛 파편이 후보로 잡히던 문제를 고쳤다.
- 키 그룹을 쓰는 `recall`이 Hot Cache에 파편을 저장하지 못하던 문제를 고쳤다. 파편을 쓴 키의 영역에 저장한다.
- `MEMENTO_REMEMBER_ATOMIC=true`에서 `remember` 응답의 `conflicts` 항목에 id와 본문이 비던 문제를 고쳤다.
- 모순 해소가 중간에 실패하면 다음 주기에도 다시 처리되지 않던 문제를 고쳤다. 대체 링크와 만료를 먼저 기록하고 모순 링크를 마지막에 만든다. 통합 작업의 모순 해소도 같은 규칙(검토 보류, 키 경계, 앵커 보호)을 따른다.
- 파편 단건 삭제가 링크를 먼저 지운 뒤 파편 삭제에 실패하면 링크만 사라지던 문제를 고쳤다. 에이전트 전체 삭제는 `forget`과 같은 연쇄 정리를 한다.
- `DELETE /mcp`가 인증 전에 세션 만료 시각을 늘리던 문제를 고쳤다. 인증을 먼저 한다.
- 중복 병합 단계의 id 배열 형 변환 오류를 고쳤다.

## [6.8.1] - 2026-10-28

### Fixed

- `recall`의 caseMode가 응답 한 쪽(`pageSize`, `tokenBudget`으로 자른 파편)만 case_id로 묶어, 조건에 맞는 사례가 더 있어도 `maxCases`보다 적게 돌려주던 문제를 고쳤다. 사례는 조건에 맞는 검색 결과 전체에서 센다.

## [6.8.0] - 2026-10-28

### Added

- 관리 콘솔에 검토 대기(승인, 거절, 앵커 적용), 모순 처리(남길 쪽 선택, 보류), 검색 진단(키 범위 검색, 검색 이벤트 확인과 재실행·피드백, 시점 조회) 메뉴가 생겼다.
- 관리 콘솔 개요에 운영 상태 패널(스케줄러 작업의 마지막 성공과 실패, 마지막 통합 실행, 기능 스위치 요약)이 생겼다.
- 관리 콘솔 메모리 운영에 가져오기(IMPORT, 시험 실행 기본)와 파편 변경 이력 보기가 생겼다. 키 상세에서 default workspace를 바꿀 수 있고, 관리자 계정 화면에서 권한 판정 근거를 확인할 수 있다.
- 관리 콘솔의 현재 메뉴와 조회 조건이 주소(`#/메뉴?조건`)에 남는다. 새로고침과 뒤로 가기, 주소 공유가 보던 화면을 유지한다.
- `GET /memory/conflicts`가 `status=open`(해소 기록이 없고 두 파편이 모두 유효한 모순)을 받는다.

### Changed

- `GET /memory/anomalies`가 `possibleSupersessions` 대신 `openConflicts`(미해결 모순 수)를 돌려준다. `failedSearchCount`(7일 동안 결과 0건 검색 수), `failedSearchDays`, `staleDays`가 더해졌다.
- `GET /stats`의 `pathPerformance`는 계층별 결과 건수를 지운 검색 경로로 묶은 상위 20개다.
- 관리 콘솔 개요와 메트릭의 자동 갱신(30초)에 마지막 갱신 시각과 일시정지 단추가 생겼다. 개요와 메모리 운영은 패널마다 따로 불러와 먼저 온 것부터 그린다.
- 관리 콘솔 지식 그래프의 노드 수 슬라이더는 10~1000, 기본 200이다. `/memory/graph`는 노드 본문을 DB에서 300자로 잘라 읽는다.

### Fixed

- 관리 콘솔에서 메트릭 메뉴를 한 번 연 뒤 다른 메뉴로 옮기면 30초마다(또는 탭으로 돌아올 때) 화면이 메트릭으로 바뀌던 문제를 고쳤다. 화면을 떠날 때 자동 갱신, 그래프 애니메이션, 진행 중인 요청을 멈춘다.
- 관리 콘솔에서 응답이 느린 화면을 기다리는 사이 다른 메뉴로 옮기면 늦게 온 응답이 새 화면을 덮던 문제를 고쳤다.
- `GET /stats`가 쓰이지 않는 경로 통계 수만 행을 실어 응답이 수 MB가 되던 문제와, 파편 개수를 다섯 번 따로 세던 문제를 고쳤다. 파편 개수는 한 문장으로 센다.
- `GET /memory/anomalies`가 대체 후보 수를 세려고 수십만 행을 서버로 가져오던 문제를 고쳤다. 개수는 모두 SQL에서 센다.
- 관리 콘솔 "결과 0건 검색 (7일)" 카드가 최근 10건까지만 세던 문제를 고쳤다.
- 관리 콘솔의 파편 내보내기와 감사 기록 내보내기가 관리자 계정 로그인에서도 동작한다.
- 관리 콘솔 개요의 빠른 작업에서 아무 동작이 없던 단추를 검토 대기 이동으로 바꿨다.
- `recall` 응답에 `totalCount`, `nextCursor`, `hasMore`가 실린다. 기본 응답과 `format: "pack"` 응답 모두 해당하고 caseMode 응답은 제외다.
- `recall`의 `tokenBudget`이 페이지마다 적용된다. 예산에 들지 못한 결과는 버려지지 않고 `nextCursor`로 다음 페이지에서 이어 받는다. 혼자서도 예산을 넘는 파편은 결과와 `totalCount`에서 빠진다.
- `recall`의 `nextCursor`는 이미 돌려준 파편의 해시 표지를 담는다. 호출 사이에 검색 후보가 달라져도(보조 검색 시간 초과 등) 앞 페이지 파편이 다시 오지 않는다. 기존 offset 커서도 읽는다.
- `recall`의 `threshold`, `depth`, `excludeSeen` 조건이 예산 선택 전에 적용된다. 응답에서 빠질 파편이 예산과 페이지 위치를 차지하지 않고 접근 기록도 남기지 않는다.

## [6.7.1] - 2026-10-22

### Changed

- **대체 관계 탐지(`detect_supersessions`).** 매 주기 같은 topic·type·key의 모든 파편 쌍을 SQL self-join으로 비교하던 방식에서, 워터마크 이후 새 파편만 오래된 순으로 한 주기에 최대 1000개 보고 파편마다 가까운 이웃 20개 중 유사도 0.7~0.85 구간의 링크 없는 파편을 후보로 모으는 방식으로 바뀐다. LLM 판정은 이전과 같이 유사도가 높은 10쌍까지다. 워터마크는 Redis `frag:supersession_check_at`에 두고, 처음에는 최근 24시간부터 본다.

### Fixed

- 교훈 cue 등록이 질의 시간 초과처럼 예외로 끝나면 2초, 10초 뒤에 다시 시도한다. 파편이 없거나 본문이 바뀐 경우는 다시 시도하지 않는다.

## [6.7.0] - 2026-10-22

### 업그레이드 주의

- migration-068(`fragment_synthetic_query.origin`), migration-069(`embedding_profile`)을 적용한다. 첫 기동이 현재 임베딩 설정을 `embedding_profile`에 기록한다.
- `MEMENTO_CASE_BACKPROP_ENABLED=true`인 설치는 검증 보상 대상이 바뀐다. 사례 전체 근거가 아니라 그 검증 이벤트의 근거만 보상받는다.
- migration-070이 `morpheme_dict`의 HNSW 색인을 지운다. 잠금을 5초 안에 못 잡으면 실패하고 적용 이력에 남지 않으므로 다시 실행한다. 형태소 벡터를 거리로 찾는 질의를 따로 붙였다면 색인을 직접 다시 만든다.
- consolidate 기본 간격이 6시간에서 8시간으로 바뀐다. 이전 간격을 쓰려면 `CONSOLIDATE_INTERVAL_MS=21600000`을 둔다. 주기마다 적용되는 피드백 중요도 보정과 주기당 만료 삭제 상한(`MEMENTO_GC_MAX_DELETE_PER_CYCLE`)의 하루 적용 횟수가 4회에서 3회로 준다.

### Added

- **reflect `lessons`.** 교훈을 `{cue, lesson, evidence, confidence}`로 받는다. 셋 중 하나라도 비면 저장하지 않고, 근거가 없으면 `NO_ENTRY`를 넣는다. 교훈은 procedure 파편으로, cue는 역질의 표의 `origin='cue'` 행으로 저장되어 상황을 묻는 recall `text` 질의가 교훈을 찾는다. cue 행은 본문을 고쳐도 남고, 역질의 백필은 cue 행만 있는 파편도 역질의 생성 대상으로 고른다.
- **context `view: "index"`.** 파편마다 첫 문장 60자만 담은 목록으로 고르고 주입한다. 토큰 예산을 목록 줄 길이로 세고, 목록으로만 본 파편은 이미 본 파편으로 표시하지 않는다.
- **context 앵커 토큰 예산.** `MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET`(기본 1000). context 응답 `budget.anchor`에 앵커 사용량과 내릴 후보를 싣고, 예산을 넘기는 앵커 지정은 `MEMENTO_ANCHOR_TOKEN_BUDGET_MODE`(warn 기본, reject, off)에 따라 `anchorContextBudgetExceeded` 경고를 싣거나 앵커 지정을 거둔다. memory_stats의 workspace 분포에 앵커 수와 앵커 토큰 합을 싣는다.
- **다른 작업 공간 fact 표시.** master의 allWorkspaces 조회에서 적용 대상 workspace와 다른 workspace의 fact에 `workspace_warning`을 단다(recall, pack, context).
- **임베딩 프로파일.** 기동 검사가 저장된 임베딩의 제공자와 모델을 현재 설정과 비교해, 차원이 같은 다른 모델로 바뀌었으면 재임베딩이 필요하다고 경고한다. `node scripts/check-embedding-consistency.js --record`로 프로파일을 갱신한다.
- reflect가 `MEMENTO_REFLECT_SLOW_LOG_MS`(기본 5000) 이상 걸리거나 실패하면 단계별 소요 시간을 한 줄로 남긴다.
- consolidate 주기 종료 로그에 가장 오래 걸린 단계 다섯 개의 소요 시간을 싣는다.

### Changed

- **semantic_dedup.** 파편마다 KNN 질의를 보내던 방식에서, topic·workspace·key_id 묶음 벡터를 한 번 읽어 모든 쌍의 코사인을 메모리에서 계산하는 방식으로 바뀐다. 파편마다 정확 top-3 이웃 가운데 cosine 0.92 이상 쌍을 게이트를 거쳐 병합한다. 근사 색인이 놓치던 이웃도 후보가 된다. 생존자는 `(created_at, id)`가 큰 쪽이다. 단계 시간이 `DEDUP_TIME_BUDGET_MS`(기본 20분)를 넘으면 남은 topic은 다음 주기에 본다. 게이트 차단은 쌍마다 경고를 남기지 않고 단계 끝에 사유별 건수 한 줄로 남긴다(표본은 debug).
- **reflect 교훈 cue 등록.** cue 역질의 행 등록이 reflect 응답을 기다리게 하지 않는다. 등록은 응답 뒤에 이어지고, 실패는 이전과 같이 경고로 남는다.
- **consolidate 기본 간격** 8시간(`CONSOLIDATE_INTERVAL_MS=28800000`).
- `post-migrate-flexible-embedding-dims.js`가 `morpheme_dict`에 HNSW 색인을 만들지 않는다.

### Fixed

- `oneOf` 인자 검증 오류가 값과 타입이 맞는 형식의 위반 사유를 함께 싣는다. 예: `lessons[0]: matches none of the allowed forms (got object): lessons[0].confidence: must be one of high|medium|low`. 판정은 바뀌지 않는다.
- 종료 시 reflect가 응답 뒤에 남긴 형태소·cue 등록도 기다린다. 세션 auto-reflect가 끝난 뒤 한 번 더 기다린 다음 연결을 닫는다.
- 교훈 cue 등록이 파편을 찾지 못하거나, 임베딩을 얻지 못하거나, 저장 직전에 본문이 바뀌어 건너뛰면 경고를 남긴다.
- 검증 보상이 사례의 모든 근거 파편을 검증할 때마다 다시 올려 누적되던 문제. 보상은 그 검증 이벤트에 연결된 `supports`, `produced_by` 근거에만 delta x confidence로 가고, `contradicts` 근거는 보상하지 않는다. confidence 0.5 이하 근거(검증 전 추론 파편이 낸 근거)는 `quality_verified`를 받지 않는다.
- 사례 이벤트의 근거를 이벤트와 같은 트랜잭션에 기록한다. 검증 보상이 근거 기록보다 먼저 돌 수 있던 경합이 없어진다.
- 모순과 대체 관계 판정에서 LLM에 넘기는 두 파편의 순서를 쌍 해시로 정한다. id가 작은 쪽이나 새 파편이 늘 A로 가던 순서 편향이 없어진다.
- reflect 일괄 저장 경로가 파편의 `context_summary`를 저장 관문에 넘긴다.
- 역질의(생성 역질의와 교훈 cue) 히트가 본문 경로로 이미 찾은 파편에는 반영되지 않던 문제. 보조 유사도(감쇠 후)가 본문 유사도보다 높으면 그 값으로 순위를 올리고, 순위를 바꾸는 보조 히트 수는 기존 채택 상한(`adoptLimit`)을 따른다.
- 파편 쓰기 경로의 토큰 수 대체 계산이 `chars/4` 대신 저장과 같은 토크나이저를 쓴다.

## [6.6.3] - 2026-10-20

### Fixed

- 민감정보 규칙 `phone_kr`, `card_number`, `rrn_kr`, `api_key_legacy`, `anthropic_key`, `openai_project_key`, `github_token`, `slack_token`이 영문자나 숫자에 붙은 부분 문자열에는 일치하지 않는다 (#97). 해시·다이제스트·base64·타임스탬프 안의 숫자열이 `[REDACTED_PHONE]`, `[REDACTED_CARD]` 등으로 바뀌지 않는다. 영문자나 숫자에 붙여 쓴 전화번호는 가리지 않는다.

### Security

- 로그 메시지와 오류 메시지의 줄바꿈과 제어 문자를 이스케이프한다.
- 파편 식별자 추출 정규식의 역추적 폭증을 없앴다.
- 관리 화면이 마스터 키를 sessionStorage에 저장하지 않는다. 마스터 키로 들어온 화면은 새로고침하면 다시 로그인한다.
- 감사 로그 `actionPrefix` 필터가 LIKE 특수 문자(`%`, `_`, `\`)를 문자 그대로 비교한다.
- init의 기존 파일 검사가 심볼릭 링크를 따르지 않고 연 파일을 읽는다.

## [6.6.2] - 2026-10-14

### Fixed

- 관리 API 파편 수정·삭제 거절 경고 로그에 파편 id, 응답 상태, code, 사유를 함께 남긴다.

## [6.6.1] - 2026-10-14

### Fixed

- 관리 API `DELETE /memory/fragments/:id`가 `force=true`를 받아 permanent 파편도 지운다. permanent 보호로 지우지 못하면 200 대신 409와 `code: "permanent_protected"`로 응답한다.
- 관리 API `PATCH /memory/fragments/:id`가 본문이 다른 파편과 겹쳐 병합되면 409와 `code: "duplicate_content"`, `existingId`로 응답한다. 거절 응답에 amend의 `code`를 싣는다.
- 관리 API의 파편 수정·삭제 거절을 경고 로그로 남긴다.

## [6.6.0] - 2026-10-13

### 업그레이드 주의

- `MEMENTO_RANK_BEFORE_BUDGET`, `MEMENTO_RANKING_FIX_V2`를 없앴다. 두 값을 `off`로 쓰던 설치는 recall 순위가 기본 동작으로 바뀐다.

### Removed

- recall의 검색 순서 절단 경로와 RRF 마지막 값 우선 병합 경로.

## [6.5.2] - 2026-10-13

### Fixed

- recall 연결 파편 조회가 검색·미리보기와 같은 에이전트 조건을 쓴다. 마스터 키의 `includePeerAgents` 조회에서도 귀속 에이전트가 없는 파편은 연결 파편으로 나오지 않는다.

## [6.5.1] - 2026-10-13

### Added

- **workspace 누락 경고.** `remember`, `batch_remember`, `reflect`가 인자에도 키의 `default_workspace`에도 workspace 없이 오면 응답 `_meta.warnings`에 `workspace_missing`을 싣는다. 이런 파편은 전역으로 저장되어 모든 workspace의 recall에 나온다. `MEMENTO_MISSING_WORKSPACE`(`warn` 기본, `reject`, `allow`)로 거부하거나 끌 수 있다.
- recall 결과의 연결 파편에 `source: "linked"`와 출발 파편 `linked_from`이 붙어 검색 결과와 구분된다.
- `scripts/backfill-reflect-workspace.js`가 topic이 실존 workspace 이름과 같은 파편도 그 workspace로 옮기고, `--exclude=a,b`로 후보에서 뺄 이름을 받는다.
- `scripts/normalize-feedback-tool-names.js`: 저장된 `tool_feedback.tool_name`을 정규화한다(기본 미리보기, `--execute`로 적용).

### Fixed

- recall의 `type`, `topic`, `caseId`, `resolutionStatus`, `phase`, `affect`, `minImportance` 조건이 1-hop 연결 파편에도 적용된다. 조건은 연결 조회 SQL 안에서 걸려 연결 파편 수 제한이 조건을 통과한 파편에만 쓰인다.
- 같은 키 그룹의 다른 키가 저장한 파편을 `amend`하면 `"Update failed"` 대신 `code: "not_owner"`와 이유를 돌려준다.
- `tool_feedback`이 `mcp__<서버>__recall`, `anchormind-recall` 같은 클라이언트 표기를 도구 이름(`recall`)으로 저장한다. 다른 서버 도구 이름은 MCP 접두어만 뗀다.
- `tool_feedback`의 `search_event_id`가 숫자 문자열도 받는다.
- 종료할 때 DB 풀이 반환되지 않는 연결을 최대 5초만 기다린다. 이전에는 `MEMENTO_SHUTDOWN_DEADLINE_MS`(60초)까지 멈춰 있다가 강제 종료되어, 재시작마다 그동안 요청을 받지 못했다.

## [6.5.0] - 2026-10-12

키가 실제로 기억 도구를 쓰는지 따로 볼 수 있고, Codex에서 기억 도구를 쓰게 하는 설정을 안내한다.

### 업그레이드 주의

- 마이그레이션 `migration-067`(`api_key_usage`에 도구 호출 수 열)이 들어 있다. `npm run migrate`를 실행한다.

### Added

- **도구 호출 수.** 키별로 그날 실제로 부른 도구 수와 도구별 수를 센다. 기존 요청 수(`call_count`)는 접속과 도구 목록 조회까지 세서 실제 사용량보다 크게 보였다. 관리 API `/keys/:id/stats`의 `usage`와 `/stats`의 `toolCallsToday`, 관리 콘솔 개요의 "오늘 도구 호출" 카드에서 본다.

### Fixed

- 링크 생성 트랜잭션의 `search_path`가 고정된 스키마 이름 대신 `PGVECTOR_SCHEMA` 설정 또는 시작 시 감지한 pgvector 스키마를 쓴다.
- workspace 백필 스크립트(`backfill-reflect-workspace.js`, `backfill-workspace-inference.js`)의 제외 목록은 `default`, `batch`와 시험용 이름만 둔다.

### Docs

- Codex 연결 안내에 기억 도구를 쓰게 하는 `AGENTS.md` 지침과 훅 설정을 추가했다. Codex는 MCP 도구를 모델에 바로 보여 주지 않아, 연결만 하면 도구를 부르지 않는다.

## [6.4.0] - 2026-10-12

기억이 "언제" 일어난 일인지 구분하고, recall이 답의 근거가 충분한지 알려 준다.

### 업그레이드 주의

- 마이그레이션 두 개가 들어 있다: `migration-065`(파편 시각 열), `migration-066`(요약 표). 먼저 백업하고(`scripts/ops/backup.sh --label pre-migration`) `npm run migrate`를 실행한다. 기존 파편은 그대로 동작한다.
- `migration-065`는 색인 `idx_fragments_world_time`도 만들며, 만드는 동안 파편 쓰기가 잠시 멈춘다. 파편이 많아 이를 피하려면 migration-065의 `ALTER TABLE` 문을 먼저 실행하고, `scripts/ops/online-index.mjs`(또는 `CREATE INDEX CONCURRENTLY`)로 색인을 만든 뒤 `npm run migrate`를 실행한다.
- 시간 근접 랭킹과 모순 판정(어느 쪽이 최신인가)이 저장 시각 대신 "말한 시각"을 본다. `mentionTime` 없이 저장된 파편은 둘이 같으므로 결과가 바뀌지 않는다.
- `forget` 응답의 `purged`에 `digests`가 더해진다.
- 답 꾸러미의 `policy_id`가 `memento-pack-policy-v1`로 바뀐다.

### Added

- **말한 시각과 사건 시각.** `remember`, `batch_remember`, `amend`가 `mentionTime`(그 말을 한 때)과 `eventTime`(그 일이 일어난 때)을 받는다. `eventTime`을 주지 않으면 본문의 "어제", "2026-03-14", "last week" 같은 표현에서 읽어 낸다(`MEMENTO_EVENT_TIME_EXTRACT`, 기본 on).
- **시간으로 찾고 줄 세우기.** `recall`의 `timeRange: { basis: "event" }`는 사건 시각으로 기간을 거르고, `order: "chronological"`은 결과를 일어난 순서로 돌려준다.
- **바뀐 값과 엇갈린 기억 보기.** `includeHistory: true`면 현재 값 바로 뒤에 이전 값이 붙는다. 아직 정리되지 않은 모순은 `conflicts_with`로 표시된다.
- **근거 점검(`_meta.evidence`).** recall이 근거 상태를 알려 준다: `no_evidence`(찾은 기억 없음), `partial`(질문의 핵심 낱말 일부가 결과에 없음, `uncovered_terms`로 표시), `conflicting`, `supported`. 에이전트는 이 값으로 다시 찾을지, "모른다"고 답할지 정한다.
- **질문 유형별 근거 묶음.** "몇 번", "언제", "지금도" 같은 질문은 자동으로 알아보고(`intent`), 결과를 시간순 표로 정리해 같은 내용은 한 번만 센다. `intent`를 직접 주면 그 유형에 맞는 기본값(더 많은 후보, 시간순, 이전 값 포함)이 적용된다.
- **주제별 시간선과 선호 목록.** 정리 주기가 주제마다 기록을 시간순 한 줄씩 모은 요약과, 사용자 선호를 모은 목록을 만든다(`MEMENTO_DIGEST`, 기본 on, LLM 미사용, 할당량 미차감). 여러 대화에 흩어진 기록을 묻는 질문에 함께 실린다. 원본을 지우면 요약도 지워진다.
- `RERANKER_MIN_SCORE`: 리랭커를 쓸 때 점수가 낮은 후보를 결과에서 뺀다(기본 0, 끔).
- `scripts/measure/recall-scale.mjs`: 로컬 시험 DB에서 파편 수에 따른 recall 지연을 잰다.

### Changed

- 자연어 검색의 그래프 확장이 키워드 검색 상위뿐 아니라 의미 검색 상위 결과의 연결도 따라간다.

## [6.3.1] - 2026-10-10

### 업그레이드 주의

- 데이터베이스 마이그레이션은 없다. `git pull`, `npm install`, 서비스 재시작이면 된다.
- 절차–오류 연결 제안(`_meta.link_suggestions`)의 `fromId`와 `toId`가 절차→오류에서 오류→절차로 뒤집힌다. 제안을 그대로 `link`에 넘기던 호출은 이제 규약에 맞는 방향으로 연결된다.
- `resolved_by`로 해결된 에러의 중요도를 0.5로 내리는 처리가 시작점이 error인 호출에서 동작한다. 이전에는 이 방향에서 발동하지 않았다.
- 해결책 → 에러 방향으로 저장된 기존 `resolved_by`는 바꾸지 않는다. `graph_explore`(절차)와 `reconstruct_history`의 미해결 판정이 두 방향을 모두 읽는다.

### Added

- reflect 연결 제안의 `meta.relationHint`. 오류–결정 후보(`caused_by`)에 `link` 규약에 맞는 오류→결정 `resolved_by` 연결(`fromId`, `toId`, `relationType`)을 함께 싣는다. 후보의 기존 키는 바뀌지 않는다.

### Changed

- `resolved_by`의 방향을 "에러(fromId) → 해결책(toId)"로 통일했다. 절차–오류 연결 제안과 자동 연결의 `fromId`와 `toId`가 절차→오류에서 오류→절차로 바뀐다. 해결책 → 에러 방향으로 저장된 이전 연결은 그대로 두고 `getRCAChain`(절차)과 미해결 판정이 계속 읽는다.

### Fixed

- `link`가 `resolved_by`를 걸 때 해결된 에러의 중요도를 0.5로 내리는 처리가 도착점이 error일 때만 동작하던 문제. 규약 방향(시작점이 error)에서는 발동하지 않았다. 시작점이 error이면 시작점을, 이전 방향이면 도착점의 error를 내린다.
- 케이스 이벤트의 `resolved_by` 간선이 해결 이벤트에서 에러 이벤트 방향으로 기록되어, `reconstruct_history`의 미해결 브랜치 판정이 에러를 해결된 것으로 보지 못하던 문제. 간선을 에러에서 해결 이벤트 방향으로 기록하고, 판정은 어느 방향의 간선이든 해결로 본다.
- `graph_explore`(`getRCAChain`)가 해결책 → 에러 방향으로 저장된 절차 `resolved_by`를 에러에서 시작할 때 찾지 못하던 문제.

## [6.3.0] - 2026-10-10

### 업그레이드 주의

- 마이그레이션 `migration-064`(`fragment_segment` 표)가 포함된다. 운영 반영 직전에 `scripts/ops/backup.sh --label pre-migration`으로 백업을 만든다. 구간 임베딩은 기본 꺼짐이라 `MEMENTO_SEGMENT_EMBEDDING_ENABLED`와 `MEMENTO_SEGMENT_SEARCH`를 켜기 전에는 검색 결과가 달라지지 않는다.
- `reflect`의 `_meta.link_suggestions`가 기본으로 줄어든다. 키워드 겹침 0.4 미만 후보는 만들지 않고 그룹당 3개까지만 싣는다. 이전 동작은 `MEMENTO_LINK_SUGGEST_MIN_OVERLAP=0`과 `MEMENTO_LINK_SUGGEST_MAX=0`으로 되돌린다.
- 의존성 `sharp` override가 0.35.5로 올라간다. `git pull` 뒤 `npm install`을 실행하고 서비스를 재시작한다.

### Added

- reflect 연결 제안(`_meta.link_suggestions`)에 최소 키워드 겹침 기준(`MEMENTO_LINK_SUGGEST_MIN_OVERLAP`, 기본 0.4), 1위와 2위 후보의 최소 점수 차이(`MEMENTO_LINK_SUGGEST_MIN_MARGIN`, 기본 0), 그룹당 상한(`MEMENTO_LINK_SUGGEST_MAX`, 기본 3)을 추가했다. 제안 항목에 `meta`(`score`, `margin`, `signals`, `scoreVersion`)가 붙고, 상한으로 빠진 개수는 `_meta.link_suggestions_omitted`로 알린다. 후보는 같은 그룹(workspace, case_id, topic)의 파편끼리만 짝짓고 점수 동률은 id 순으로 정한다. 키워드 겹침은 소문자·중복 제거한 집합으로 센다. 기준을 0으로 두면 이전처럼 겹침이 없어도 가장 높은 후보를 제안한다.
- 구간(세그먼트) 임베딩(옵트인, 기본 꺼짐). 400자를 넘는 파편을 300자 창으로 나눠 구간별 벡터를 `fragment_segment`(migration-064)에 두고, L3 시맨틱 검색에서 조각별 최대 유사도(감쇠 0.95, 영향 조각 상한 10)를 본문 후보에 합친다. 최대 1000자 본문 속 곁다리 언급이 본문 벡터에 희석되어 놓치던 근거를 회수한다. 환경변수 `MEMENTO_SEGMENT_EMBEDDING_ENABLED`, `MEMENTO_SEGMENT_SEARCH`, `MEMENTO_SEGMENT_MIN_CHARS`, `MEMENTO_SEGMENT_DECAY`, `MEMENTO_SEGMENT_ADOPT`, `MEMENTO_SEGMENT_SEARCH_TIMEOUT_MS`, `MEMENTO_SEGMENT_RPM`. 키/에이전트/워크스페이스 열 없이 부모 `fragments`로 격리한다. 기존 파편은 `scripts/backfill-fragment-segments.js`로 채운다.
- `RERANKER_WINDOW`(기본 30)와 `RERANKER_TOP_K`(기본 15) 환경변수. 리랭커가 재정렬하는 RRF 상위 후보 수와 재정렬 뒤 남기는 개수를 설정으로 뺐다. 기본값은 기존 동작과 같다.
- `MEMENTO_RECALL_MIN_SIM_CEIL` 환경변수. `SearchParamAdaptor.getMinSimilarity`가 반환하는 적응형 임계값에 옵트인 상한을 강제한다. 학습 규칙이 병합 결과 건수(평균 8 초과면 상승)를 기준으로 해서 값이 `CLAMP_MAX`(0.60)에 고착될 수 있는 배포를 위한 것이다. 하한과 함께 설정하면 하한이 우선한다. 미설정 시 기존 동작 그대로.
- 구간 임베딩 워커가 한 회차 안의 파편을 `MEMENTO_SEGMENT_CONCURRENCY`(기본 4, 1~32)개씩 동시에 임베딩한다. 직렬 처리는 임베딩 백엔드가 놀아도 처리량이 막혔다. 임베딩 호출은 `EMBEDDING_CONCURRENCY`와 `EMBEDDING_SEM_WAIT_MS`를 함께 쓰므로 동시성을 올리면 두 값도 맞춰 올린다.
- 본문 절삭 가시화. 300자(episode 1000자)를 넘어 잘린 본문은 응답의 `content_truncated`(`original_length`, `stored_length`)와 `validation_warnings`의 `contentTruncated`로 알린다. `batch_remember`는 항목별 `results[].content_truncated`와 최상위 `truncated_count`(1건 이상일 때만)를 돌려주고, `remember`의 dryRun 응답에도 같은 필드가 붙는다. 절삭이 없으면 응답은 달라지지 않는다. `contentTruncated`는 `symbolic_hard_gate`의 차단 대상이 아니다.
- 서버 instructions 상단에 저장 계약(본문 상한 300/1000자, 초과분 폐기, 입력 상한 4000자) 블록. 수치는 `lib/memory/contentGuard.js`의 상수에서 만든다.

### Changed

- 벤치마크 리포트(`docs/benchmark.md`)와 README의 LongMemEval-S 수치를 bge-m3, 구간 검색 켬 기준 최신 측정값으로 바꿨다.
- 도구 스키마와 API 문서의 content 설명을 "300자 이내 권장"에서 "초과분 폐기"로 바꿨다. 절삭 동작은 변하지 않는다. 4000자는 episode 전용이 아니라 content 필드의 공통 입력 상한이다.

### Fixed

- `sharp` override를 0.35.5로 올려 권고 GHSA-wq5f-xc86-pv6w(librsvg 취약점)를 해소했다.
- 본문에 특수 토큰 문자열(`<|endoftext|>` 등)이 있으면 토큰 수 계산이 예외를 던져 `batch_remember`가 그 항목을 거부하던 문제. 특수 토큰도 일반 텍스트로 센다.
- 리랭커가 재정렬한 파편이 재정렬되지 않은 파편(연결 파편, 재정렬 창 밖) 아래로 밀리던 문제. 재정렬 점수와 복합 점수의 척도 차이를 보정해 재정렬된 파편이 항상 위에 온다.

## [6.2.0] - 2026-10-05

### 업그레이드 주의

- Node.js 최소 버전을 20에서 22로 올렸다. 런타임 의존성 `openai`(7.x)가 Node 22 이상을 요구해서 Node 20에서는 `npm ci --engine-strict`가 `EBADENGINE`으로 실패했다. Node 20을 쓰고 있다면 22 이상으로 올린 뒤 `npm ci`를 다시 실행한다. Docker 이미지(Node 24)와 CI는 이미 22 이상이다.
- 데이터베이스 마이그레이션은 없다. `git pull`, `npm install`, 서비스 재시작이면 된다.

### Added

- `config/env-access.js`와 `npm run env-access`. 중앙 모듈(`lib/config.js`, `config/`) 밖에서 `process.env`를 읽는 지점을 구문 분석으로 찾아 startup, runtime, cli로 분류하고 대장과 대조한다. 등록되지 않은 접근, 코드에 없는 등록, 분류가 어긋난 등록은 `tests/structure/env-access.test.js`가 실패시킨다. 새 환경 변수는 중앙 모듈에서 읽고, 예외는 사유와 함께 대장에 등록한다.
- `acorn`을 개발 의존성으로 명시했다. 환경 변수 접근 점검이 쓴다.

### Changed

- README를 이게 뭔데, 어떻게 돌아가는데, 어떻게 설치하는데, 자주 묻는 질문 순으로 다시 썼다. FAQ는 질문 하나에 답 하나로 나눴고 동작 흐름 다이어그램을 넣었다. 설치 절차는 pgvector 컨테이너와 로컬 임베딩 기준으로 바꿨다.
- 기능 상세, 보안과 운영 점검, 업그레이드 노트, 클라이언트별 연결을 `docs/` 아래 문서로 나눴다. 업그레이드 노트는 공통 절차와 상황별 추가 작업으로 다시 썼다. `INSTALL.md`는 설치 안내 허브로 줄였다.
- `recordSearchEvent`의 열 단계별 대체 경로를 함수로 나눠 복잡도를 낮췄다. 동작은 바뀌지 않는다.
- 린트 래칫 기준선을 갱신했다. `admin-memory.js`의 복잡도와 줄 수가 기록되고, 무처리 `catch`가 줄어든 `oauth.js`와 `ConflictResolver` 값은 낮아졌다.

### Fixed

- OAuth 키 조회가 실패해 키에 묶이지 않은 클라이언트로 격하될 때 아무것도 남지 않던 것을 경고로 남긴다. 권한은 늘지 않는다.
- 인접 링크 격리가 실패해도 기록이 없던 것과 자동 링크의 주제 조회 실패를 경고로 남긴다. 반환값은 그대로다.
- 관리 인증 거부 경고가 `console.warn`으로 쿼리 문자열까지 기록하고 로거의 민감 정보 마스킹을 우회하던 것을 고쳤다. 경로만 로거로 기록한다.
- 충돌 해소 트랜잭션의 `ROLLBACK` 실패를 기록한다.
- 건너뛰던 lifecycle 누수 검출 시험을 닫지 않은 `net.Server`로 확인하는 결정적 시험으로 바꿨다. 타이머는 `process._getActiveHandles()`에 나타나지 않아 이전 시험은 검출할 수 없었다.

### Removed

- 호출처가 없던 `logRequest`.

## [6.1.0] - 2026-10-04

### Added

- 합성 역질의에 원본 본문 해시를 기록하는 migration-061과 안전한 dry-run 기본 백필 도구를 추가했다. 검색은 현재 본문에서 만든 파생 데이터만 사용하며 긴급 롤백 스위치를 제공한다.
- 임베딩·합성 질의·사례 이벤트와 원본 파편의 amend/forget 경합을 실제 PostgreSQL에서 재현하는 차단 CI 레인을 추가했다.

### Changed

- RRF 후보 병합이 의미·어휘·리랭커 채널의 근거를 보존하고, lexical-only 우선순위를 효용 점수와 분리한다. 컨텍스트 토큰 예산은 공용 토크나이저의 실제 계산값과 진단값을 사용한다.
- 핫 캐시 적중도 본문 해시, 검토 상태, 유효 기간, 키·워크스페이스 범위를 DB와 일괄 대조한다. 승인·거절·수정 직후에는 관련 캐시를 제거한다.
- 기존 데이터 벤치마크는 현재 키·워크스페이스 범위에서 정확한 본문 해시로 기대 파편을 찾고, 누락·중복·비유한 지표·평가 건수 불일치를 실패로 처리한다.

### Fixed

- 비동기 임베딩과 합성 역질의가 amend 이전 본문에서 계산된 결과를 최신 파편에 기록할 수 있던 경합을 막았다.
- 파편 삭제와 사례 이벤트 기록이 겹칠 때 출처가 없는 이벤트·증거 파편이 남을 수 있던 경합을 막았다.
- 검색 경로별 중복 후보 병합에서 먼저 계산된 similarity와 lexical 근거가 사라지던 문제를 수정했다.

## [6.0.0] - 2026-10-04

### 업그레이드 주의

- 배포 전에 `scripts/grant-anchor-permission.js --apply`로 앵커를 쓰는 키에 `anchor` 권한을 준다. 그렇지 않으면 배포 직후 그 키의 앵커 지정이 일반 파편으로 저장된다(`MEMENTO_ANCHOR_PERMISSION=warn`).
- migration-053 ~ 060을 적용한다. `case_events(source_fragment_id)` 색인은 마이그레이션 전에, `content_tokens` GIN 색인은 마이그레이션 뒤 백필 전에 `scripts/ops/online-index.mjs`로 만든다. 배포 뒤 `backfill-content-tokens.mjs`, `backfill-key-secrets.mjs --confirm`, case_events 백업 뒤 `purge-orphan-case-summaries.js`를 실행한다. 순서는 `docs/operations/online-migration.md`의 「migration-053 ~ 060 배포 순서」에 있다.
- 관리자 계정을 등록하기 전에 `MEMENTO_ADMIN_SEAL_KEY`를 설정한다.

### Added

- 관리 콘솔 지식 그래프에 겹치지 않는 토픽별 태양계, 타입별 입체 천체, 공전 애니메이션과 Canvas 노드 드래그를 추가했다. 700개 노드 또는 5,000개 링크 이상은 통제된 원거리 팔레트, LOD, 계 단위 가시 영역 컬링, 6만 링크 예산을 사용하는 고밀도 렌더러로 자동 전환하며 기존 소규모 SVG 그래프는 유지한다.
- `GET /health/live`(항상 200)와 `GET /health/ready`(주 DB가 상한 안에 응답하면 200, 아니면 `db_timeout` 또는 `db_error` 사유의 503). `GET /health`의 응답은 같다.
- `MEMENTO_HEALTH_READY_DB_TIMEOUT_MS`(기본 2000): `/health/ready`의 DB 확인 상한.
- `MEMENTO_SHUTDOWN_DEADLINE_MS`(기본 60000, 0은 상한 없음): 종료 절차 전체 상한. 두 번째 종료 신호는 기록만 한다.
- `MEMENTO_AUTH_STORE_UNAVAILABLE_STATUS`(`401`, `503`, 기본 `401`): API 키 저장소 조회 실패로 인증을 판정하지 못한 initialize와 세션 자동 복구의 응답 상태. `503`이면 `Retry-After: 10`을 붙인다.
- 지표 `mcp_auth_store_errors_total{operation}`. `memento_auth_denied_total`의 `reason`에 `store_unavailable`.
- `MEMENTO_SEMANTIC_THRESHOLD_MODE`(`inner`, `outer`, 기본 `inner`): 시맨틱 검색의 유사도 임계값을 이웃 조회 안쪽(현행)에서 적용할지, 바깥에서 적용할지 정한다.
- `MEMENTO_SCORE_UPDATE_BATCH`(기본 200, 0은 단일 문장): 감쇠와 utility 점수 갱신을 id 오름차순으로 잠근 묶음 단위로 처리한다. 0이면 단일 문장으로 돌아간다. `forget`의 `linked_to` 정리는 이 값과 무관하게 항상 id 오름차순으로 행을 잠근다.
- `MEMENTO_API_KEY_DELETE_GUARD`(기본 `true`): 저장된 파편이나 재통합 이력이 있는 API 키는 삭제하지 않고 409(`key_in_use`)를 돌려준다. `false`면 확인을 건너뛴다.
- `npm run test:db`: 실제 PostgreSQL에서 행 잠금 순서와 링크 일괄 생성의 정합, 온라인 색인과 재개형 백필, 중복 판정 범위, 작업 기억 행, outbox 작업자, 내보내기와 가져오기 왕복을 확인하는 시험 레인. 실행마다 전용 데이터베이스를 만들고 지운다.
- `node scripts/lint-ratchet.js`: 무처리 catch 처리기, 복잡도, 파일 길이, 직접 환경 변수 읽기의 수치가 기준선(`scripts/lint-baseline.json`)보다 늘면 실패한다. 기준선 상향에는 `--update --allow-increase`가 필요하다.
- `MEMENTO_CONFIG_STRICT`(기본 `false`): 숫자, 열거, 불리언 환경 변수의 값 문제(숫자 아님, 정수 아님, 허용 범위 밖, 허용 목록 밖)를 기동 시 한 줄로 기록한다. `true`면 문제가 있을 때 종료 코드 78로 멈춘다. 공백만 있는 값은 미설정과 같다.
- `MEMENTO_SESSION_ID_POLICY`(`warn`, `enforce`, 기본 `warn`): MCP 세션 ID 수신 처리. `warn`은 쿼리스트링 ID와 서버 발급 형식(UUID)이 아닌 ID의 자동 복구를 경고 로그로 기록하고 정상 처리한다. `enforce`는 쿼리 ID에 400, UUID가 아닌 ID의 복구에 404를 돌려준다. 헤더로 보낸 UUID 세션과 `/message?sessionId=`는 영향이 없다.
- `MEMENTO_RESERVED_AGENT_IDS`(`warn`, `enforce`, 기본 `warn`): 내부 작업 전용 agentId(`system`, `admin`) 처리 방식. `warn`은 API 키 요청의 예약 agentId에 경고 로그(키 앞 8자 포함)만 남기고, `enforce`는 FORBIDDEN(-32001)으로 거부한다. master 키는 두 방식 모두 허용한다.
- `OAUTH_ACCESS_TOKEN_TTL_SECONDS`(양의 정수, 기본 미설정): OAuth 접근 토큰 수명(초). 미설정이면 `SESSION_TTL_MINUTES * 60`을 쓴다. 리프레시 토큰 수명은 영향받지 않는다.
- `MEMENTO_DCR_MAX_PER_HOUR`(기본 100, 0은 상한 없음): `/register`의 시간당 등록 상한(프로세스 단위). 초과하면 429를 돌려준다.
- `node scripts/purge-oauth-clients.js`: 한 번도 쓰이지 않은 오래된 동적 등록 클라이언트를 정리한다. 기본은 미리보기이고 `--execute`로 삭제한다. `--older-than-days`(기본 30)를 받으며 키에 묶인 클라이언트는 제외한다.
- `MEMENTO_ADMIN_AUTH_BACKOFF`(`on`, `off`, 기본 `off`): `on`이면 관리 인증이 연속 5회 실패한 뒤 1, 2, 4초 순으로 최대 60초까지 다음 시도를 늦추고, 지연 중에는 올바른 키도 429(`Retry-After`)를 받는다. 실패 기록은 이 값과 무관하게 남는다.
- `MEMENTO_REMEMBER_DUPLICATE_GUARD`(기본 `false`): `true`면 `remember`가 같은 키 범위의 기존 파편과 같은 본문을 받았을 때 기존 파편에 후처리, TTL 조정, 재색인을 하지 않고 응답의 `existing`, `duplicate`(`same_scope`, `other_workspace`, `closed`, `unknown`)로 상태만 알린다.
- 지표 `mcp_remember_duplicate_total{kind}`: `remember` 중복 적중을 분류해 센다. 플래그와 무관하게 동작한다.
- 지표 `memento_consolidate_split_step_failed_total{step}`: 분할 커밋의 `rollback_delete`, `link_related`, `link_part_of`, `outcome_record` 단계 실패를 센다. 같은 실패는 `split <step> failed` 경고 로그에도 남는다.
- `npm run release -- X.Y.Z`: 작업 트리와 HEAD의 Tests 워크플로 결과를 확인한 뒤 CHANGELOG의 `[Unreleased]`를 버전 절로 옮기고 `package.json`, `package-lock.json`, `SKILL.md`, `SECURITY.md`의 버전 표기를 갱신한다. lint와 단위 시험이 통과하면 `release: X.Y.Z` 커밋과 annotated tag를 만들고 push와 `gh release create` 명령을 출력한다. main 브랜치에서만 실행되며 다른 브랜치는 `--allow-branch`가 필요하다.
- `npm run test:coverage`와 `scripts/check-coverage.js`: 단위 시험의 줄, 분기, 함수 커버리지 합계를 `coverage-baseline.json`(허용 폭 0.5%p)과 비교해 아래로 내려가면 실패한다. 입력이 읽을 수 없거나 기준선이 객체가 아니면 종료 코드 2로 끝난다. `--write`는 기준선을 낮추지 않으며 낮추는 갱신은 `--allow-decrease`가 필요하다. CI의 단위 시험 단계가 이 명령을 쓴다.
- 관리 `/stats`의 `healthFlags`에 `trust_proxy_hops_unset`. `TRUST_PROXY_HOPS`가 미설정인 상태에서 `X-Forwarded-For`를 처음 받으면 `[Proxy]` 경고를 프로세스당 한 번 남긴다. 기동 시 운영 권장 설정 중 빠진 이름은 `[Startup] Recommended settings not applied:` 한 줄로 나열한다.
- 도구 호출 감사 기록에 행위자 정보(`key=`, `sid=` 앞 8자, `ip=`)가 붙는다. 관리 API의 변경 요청(GET 제외)과 관리 인증의 성공과 실패가 `admin_auth`, `admin <METHOD> <path>` 감사 기록으로 남는다.
- `remember`, `amend`, `link`, `tool_feedback`의 열거형 인자 값이 저장소 제약에 맞지 않으면 `Invalid arguments for <tool>: <param>: must be one of a|b|c` 메시지와 `code: "INVALID_ARGUMENT"`를 돌려준다.
- 기동 점검 실패는 `[Startup]` 오류 로그로, 리랭커 사전 적재 실패는 `[Reranker] preload failed (non-fatal)` 경고로 남는다.
- `MEMENTO_DECAY_MIN_DELTA`(기본 0): 묶음 갱신에서 감쇠량이 이 값보다 작은 행을 건너뛴다. 마지막 감쇠 후 24시간이 지난 행은 항상 갱신한다. 숫자가 아니거나 음수인 값은 0으로 처리하고 경고를 남기며 1을 넘는 값은 1로 제한한다. `MEMENTO_SCORE_UPDATE_BATCH`가 0이면 적용하지 않는다.
- `MEMENTO_UTILITY_MIN_DELTA`(기본 0): 묶음 갱신에서 저장된 `utility_score`와의 차이가 이 값 이하인 행을 다시 쓰지 않는다. 값 처리와 적용 조건은 `MEMENTO_DECAY_MIN_DELTA`와 같다.
- `node scripts/import-cycles.js`: `lib`, `config`, `scripts`, `bin`, `server.js`의 상대 경로 import에서 크기 2 이상의 순환을 찾아 정적 import만 본 결과와 동적 import를 포함한 결과를 따로 출력한다. 단위 시험은 정적·동적 포함 순환 모두 0건인지 확인한다.
- `docs/operations/monitoring.md`: 공유 Prometheus 인스턴스용 스크레이프 잡과 경보 규칙. 문서의 규칙이 참조하는 지표 이름과 라벨은 단위 시험이 등록된 지표와 대조한다.
- 지표 `mcp_session_rotation_total{outcome}`(`rotated`, `not_found`, `expired`, `forbidden`, `unavailable`, `error`)와 `mcp_rotate_rate_limited_total`: 세션 회전 요청의 결과와 rate limit 거부를 센다.
- 지표 `mcp_sse_rate_limited_total`: IP 한도로 거부된 `GET /sse` 요청 수를 센다. 거부는 주소를 담지 않는 `[SSE] connection request rejected by IP rate limit` 경고 로그로도 남는다.
- `MEMENTO_LLM_CLI_TOOL_APPROVAL`(`none`, `all`, 기본 `none`): gemini-cli, copilot-cli, opencode-cli의 도구 실행 승인 방식. 기본에서 세 CLI는 제한된 승인으로 실행된다. gemini는 `-y` 없이, copilot은 쓰기, 셸, URL 도구와 내장 MCP를 거부하는 인자와 함께, opencode는 `OPENCODE_PERMISSION={"*":"deny"}`로 실행되며, 세 CLI 모두 서버 작업 디렉터리가 아닌 빈 임시 디렉터리에서 시작한다. `all`이면 gemini `-y`, copilot `--allow-all-tools`를 쓰고 서버 작업 디렉터리에서 실행하며 opencode에는 승인 관련 설정을 더하지 않는다.
- 벤치마크 `isolated` 모드는 격리 키 `benchmark-harness-key`(상태 `inactive`) 행을 `api_keys`에 한 번 만든다. `--save-baseline`은 임베딩 provider, 모델, 차원을 기준선 파일에 함께 기록하고, `--baseline` 비교는 모델이나 차원이 다르면 경고한다.
- 마이그레이션 lint 규칙(번호 `050` 이상 파일, `npm run lint:migrations`): `no-concurrently`(`CONCURRENTLY` 금지), `large-index-unregistered`, `large-index-table-mismatch`, `large-index-if-not-exists`. 대형 표(`fragments`, `fragment_links`, `case_events`, `search_events`)의 `CREATE INDEX`는 이름이 있고 `IF NOT EXISTS`를 가지며 `scripts/ops/index-manifest.json`에 등록된 색인이어야 한다. `DO` 블록 같은 달러 인용 본문과 `EXECUTE` 문자열도 코드로 검사한다.
- `node scripts/ops/online-index.mjs`: 작업 목록의 대형 표 색인을 쓰기를 막지 않고 만든다. 접속 대상은 `--url` 또는 PG 환경변수로만 받고 `.env`를 읽지 않는다. `--dry-run`은 연결 없이 단계를 출력하고, 실행에는 `--confirm`과 디스크 여유 입력(`--data-dir` 또는 `--free-bytes`)이 필요하다. 표 크기의 2배 미만이면 거부하고, 무효 색인은 정리한 뒤 `lock_timeout`과 교착에 한해 대기를 늘리며 다시 시도한다.
- `lib/memory/consolidate/resumableBackfill.js`의 `runResumableBackfill`: id 오름차순 묶음 갱신으로 대형 표를 채우는 재개형 도우미. 묶음마다 watermark(`agent_memory.backfill_watermarks`)를 기록해 같은 작업 이름으로 다시 실행하면 이어지고, 행 단위 오류(SQLSTATE 22, 23 계열)는 그 행을 `agent_memory.backfill_failures`에 기록하고 건너뛴다. 절차는 `docs/operations/online-migration.md`에 있다.
- `scripts/ops/backup.sh`: `agent_memory` 스키마의 `pg_dump -Fc` 덤프, 체크섬, 표별 행 수 매니페스트, 역할 정의 덤프를 한 벌로 만든다. 기본 보관은 최근 14일(`--keep`, `MEMENTO_BACKUP_KEEP_DAYS`), 저장 위치는 `--dir` 또는 `MEMENTO_BACKUP_DIR`이다. `--label NAME` 벌은 보관 정리에서 제외되고 `--prune-labelled`로만 지운다. `--dry-run`은 접속하지 않는다. 저장 위치의 권한과 링크를 검사하고 파일은 600으로 만든다.
- `scripts/ops/restore-verify.mjs`: 덤프를 일회용 시험 서버(포트 35433 또는 `DB_LANE_SERVER_ALLOW`로 명시한 한 곳)의 임시 데이터베이스에 복원하고, 체크섬, 표별 행 수, 마이그레이션 이력, HNSW 색인 유효성을 매니페스트와 대조해 JSON으로 보고한다. 그 밖의 대상에는 연결하기 전에 거부한다. `docs/operations/backup-restore.md`에 일일 백업, 복구 훈련, 단일 파편 복구, 마이그레이션 전 백업(`--label pre-migration`) 절차가 있다.
- `node scripts/measure/recall-metrics.mjs`: 평가 세트(`tests/fixtures/recall-eval-v2`)의 질의를 일회용 시험 서버의 데이터베이스에 실행해 R@1, R@5, R@10, MRR, 토큰 예산 내 nDCG, hard negative 선행 비율, 지연(cold, warm 동시성 1과 8)을 부분집합과 태그, 영역별로 JSON으로 낸다. 합격 판정은 하지 않는다. `--compare 기준.json 후보.json`은 질의별 짝지은 부트스트랩 95% 구간(시드 지정, 표본 수 미달 묶음 표시)으로 두 실행을 비교한다. 평가 세트 형식과 질의 추가 절차는 `tests/fixtures/recall-eval-v2/README.md`에 있고, 실제 질의와 라벨은 git이 무시하는 `tests/fixtures/recall-eval-v2/private/`에 둔다.
- 모든 도구가 `title`과 네 가지 `annotations`(`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`)를 boolean으로 선언한다. `destructiveHint`는 `forget`, `amend`, `memory_consolidate`, `apply_update`가 true다. 도구별 값과 기준은 `docs/api-reference.md`의 도구 힌트 표에 있다.
- `ping` 메서드: 인증된 세션에서 빈 객체 `{}`를 돌려주고, 알림으로 보내면 응답 없이 수락한다.
- `PATCH /v1/internal/model/nothing/keys/:id/policy`: API 키의 `default_mode`(`recall-only`, `write-only`, `onboarding`, `null`), `allowed_workspaces`(문자열 배열 또는 `null`, 최대 64개, 항목당 길이 제한), `symbolic_hard_gate`(boolean)를 전달한 필드만 한 문장으로 갱신한다. 알 수 없는 필드, 빈 객체, 마스터 전용 preset(`audit`)은 400이다. 변경은 `admin key_policy` 감사 기록(필드 이름과 이전, 이후 값)으로 남고 조회 캐시를 비운다. 관리 콘솔의 키 상세에 ACCESS POLICY 카드가 있고, 키 목록 응답은 세 정책 열을 포함한다.
- `config/switches.js`의 스위치 대장: 기능 스위치 80개의 이름, 기본값, 용도, 분류를 한곳에 두고 환경에서 실제로 적용되는 값을 사용처와 같은 규칙으로 계산한다. `npm run switches`는 적용 값, 기본값, 상태, 기본과 다름, 분류를 표로 출력하고(`.env` 파일은 읽지 않는다), `--strict`는 값이 잘못된 스위치가 있으면 종료 코드 1로 끝난다.
- 관리 `/stats` 응답의 `switches`(`total`, `on`, `off`, `mode`, `nonDefaultCount`, `nonDefault`, `invalid`)와 기동 로그의 `[Startup] switches: total=N on=N off=N mode=N nonDefault=N ... invalid=N` 한 줄. 값은 담지 않는다.
- 의미 쓰기 관문(`WriteGate`): `remember`, `amend`, `batch_remember`, reflect 파생 쓰기, AutoReflect, 관리 가져오기, CLI 가져오기, CLI `remember` 로컬 모드, 통합 분할 자식이 같은 관문(정규화, 민감 정보 마스킹, 유형별 길이 상한, PolicyRules, workspace 허가, 앵커 권한)을 트랜잭션 밖에서 거친다. 위반은 `validation_warnings`로 알리고 `api_keys.symbolic_hard_gate=true` 키에서만 거부한다. 판정은 지표 `memento_write_gate_total{entry,outcome}`(`pass`, `warn`, `reject`)로 센다.
- `MEMENTO_WRITE_GATE`(`on`, `off`, 기본 `on`): `off`이면 진입점별 기본 단계만 적용한다. 호출 시점에 읽는다.
- `MEMENTO_LOG_STDERR`(기본 `false`): `true`이면 콘솔 로그를 모든 수준에서 표준 오류로 보낸다. CLI는 `serve`를 뺀 명령에서 값이 없으면 `true`로 정해 `--json` 출력을 포함한 표준 출력을 명령 결과에만 쓴다.
- `FragmentWriter`의 의미 메서드(`insert`, `update`)는 관문을 거치지 않은 의미 열(`content`, `topic`, `keywords`, `is_anchor`, `workspace`, `key_id`, `context_summary`, `goal`, `outcome`) 쓰기를 실행 시점에 거부한다. 의미 열을 쓰는 SQL이 `FragmentWriter`와 허용 목록 밖에 없는지 `tests/structure`의 구조 검사가 단위 시험(`npm test`, `npm run test:coverage`)에서 확인한다.
- `MEMENTO_SENSITIVE_SCAN`(`mask`, `reject`, `off`, 기본 `mask`)과 민감 정보 규칙 표: 쓰기 관문이 content, topic, contextSummary, goal, outcome과 keywords(소문자로 바꾸기 전 값)에서 API 키와 토큰(sk-, GitHub, AWS, Slack, JWT, Bearer, mmcp_), PEM 개인 키, 주민등록번호, 카드 번호, 이메일, 비밀번호 필드, 휴대전화 번호를 표식으로 바꿔 저장한다. 이메일과 휴대전화 번호를 뺀 탐지는 `validation_warnings`에 `sensitive.<규칙>` 이름만 남기며 일치한 문자열은 기록하지 않는다. `api_keys.symbolic_hard_gate=true` 키는 고신뢰 탐지에서 `-32003`으로 거부하고, `reject`이면 마스터 키를 포함한 모든 키가 거부한다. `off`(또는 `MEMENTO_WRITE_GATE=off`)이면 레거시 규칙(API 키, 이메일, 비밀번호 필드, 휴대전화 번호)만 content에 적용한다. 로그 마스킹도 같은 규칙 표를 쓴다.
- `MEMENTO_DEDUP_SCOPE`(`workspace`, `key`, 기본 `workspace`)와 migration-050(키와 workspace 단위 content_hash 유일 색인 `uq_frag_hash_ws_per_key`, `uq_frag_hash_ws_master`): 같은 키가 다른 workspace에 같은 본문을 쓰면 별도 파편으로 저장하고, 같은 workspace나 전역 파편에 같은 본문이 있으면 그 id를 돌려준다. 판정은 실행 시점의 유효 색인을 따르며 키 단위 색인(`uq_frag_hash_per_key`, `uq_frag_hash_master`)이 남아 있는 동안은 키 단위로 동작한다. 운영 DB는 `scripts/ops/online-index.mjs`로 새 색인을 만든 뒤 `node scripts/ops/finish-dedup-scope.mjs --confirm`으로 키 단위 색인을 지워 전환을 마친다(절차와 되돌리기는 `docs/operations/online-migration.md`). `remember`가 같은 범위의 기존 파편에 적중하면 응답의 `duplicate_of`에 그 id를 싣는다.
- `MEMENTO_WM_PG_FALLBACK`(`on`, `off`, 기본 `on`)과 `MEMENTO_WM_FALLBACK_MAX_ROWS`(기본 2000): Redis가 준비되지 않았을 때 `remember(scope=session)`를 `fragments`의 작업 기억 행(`source=wm-fallback`)으로 받고, `context`의 WORKING 구획, 세션 종합(`reflect`), 소비 항목 제거가 같은 행을 읽는다. 행은 `recall`, 통합, 할당량, 관리 화면과 CLI `stats` 집계, 내보내기에 나타나지 않으며 24시간 뒤 정리된다. 키별 행 수가 상한에 닿으면 오래된 행부터 지운다. 응답의 `working_memory`(`redis`, `postgres-fallback`, `none`)와 `_meta.hints`가 저장 경로를 알린다.
- `MEMENTO_RANK_BEFORE_BUDGET`(`on`, `off`, 기본 `on`)과 migration-051(`search_events.candidate_count`, `budget_kept`): `recall`이 토큰 예산으로 자르지 않은 후보(최대 200건)에 연결 파편을 합쳐 최종 점수를 매긴 뒤 `tokenBudget` 안에서 고른다. 후보 전체가 예산 안이면 `off`와 같은 집합을 고른다. `off`이면 검색 순서대로 예산을 자른 뒤 연결 파편을 합친다. 두 열이 없는 DB에서는 검색 이벤트를 열 없이 기록하고 5분마다 다시 확인한다.
- `recall-metrics --compare --metric <지표>`: 지정한 지표만 짝지은 부트스트랩으로 비교한다. 측정 실행은 `--include-links`를 받고 결과에 `include_links`, `rank_before_budget`을 기록한다.
- 트랜잭션 outbox(migration-052의 `outbox_events`, `lib/outbox`): 변경 트랜잭션 안에서 이벤트를 기록하고, 작업자가 `SKIP LOCKED` 점유와 임대로 topic별 처리기에 전달하며 재시도(`MEMENTO_OUTBOX_MAX_ATTEMPTS`, 기본 12), dead-letter, 보존 정리(`MEMENTO_OUTBOX_RETENTION_DAYS`, 기본 7)를 한다. 처리기가 없는 topic의 미점유 행은 `MEMENTO_OUTBOX_UNHANDLED_DAYS`(기본 7) 뒤 dead-letter로 옮긴다. 스위치는 `MEMENTO_OUTBOX`(기록과 작업자 전체)와 `MEMENTO_OUTBOX_WORKER`(이 프로세스의 작업자)이며 둘 다 기본 `on`이다. 지표 `memento_outbox_*`와 경보 `MementoOutboxLag`, `MementoOutboxDeadLetter`, `MementoOutboxStatsStale`이 `docs/operations/monitoring.md`에 있다. 처리기가 있는 topic은 `audit.record`, `audit.llm.egress`, `hook.reflect`다(각 항목 참조).
- 내보내기 형식 버전 2: `GET /export`와 CLI `export`가 머리 줄, 파편의 전체 열, 링크 줄, 선택적 수정 이력 줄(`include_versions`, CLI `--include-versions`), 끝 줄을 낸다. `format_version=1`(CLI `--format-version 1`)은 버전 1 형식을 낸다. 형식 버전과 호환 규칙은 `docs/api-versioning.md`에 있다.
- 가져오기 실행기: `POST /import`와 CLI `import`가 버전 1과 2 파일을 읽어 파편, 링크, 수정 이력을 기록하고 `imported`, `duplicates`, `rejected`(`rejected_by_reason`), `errors`, `transformed`, `ignored` 집계를 돌려준다. 기록 대상 키는 `key_id`(CLI `--key`)가 정하며 파일 행의 `key_id`는 읽지 않는다. `restore=trusted`(CLI `--restore`)는 버전 2 파일의 저장 값(importance, ttl_tier, workspace_source, 품질 판정 열)을 되살리고 감사 기록을 남긴다. 알아볼 수 있는 기록이 없는 입력은 400 `no_valid_records`(CLI 종료 코드 1)다.
- `MEMENTO_DB_LOCK_RETRY_MAX`(0 이상 10 이하, 기본 3, 0은 재시도 없음): 여러 파편 행을 잠그는 쓰기 트랜잭션이 교착(40P01)이나 잠금 대기 상한(55P03)으로 끝나면 처음부터 다시 실행한다. 지표 `memento_db_deadlock_retries_total{operation}`과 경보 `MementoDbLockRetries`, 경고 로그로 끝낸 배경 쓰기 실패를 세는 `memento_db_write_failures_total{operation}`.
- 본문 어휘 채널 `MEMENTO_LEXICAL_CHANNEL`(`on`, `off`, 기본 `on`)과 migration-053(`fragments.content_tokens`): 본문을 쓰는 저장 경로가 본문의 형태소 토큰을 같은 문장으로 기록하고, `recall`의 text 검색이 유효한 GIN 색인(`idx_fragments_content_tokens`, 정의로 찾는다)이 있을 때 전문 검색 후보를 RRF에 더한다. 임베딩이 꺼진 경로에서도 text만으로 찾는다. 어휘 채널에서만 찾은 후보는 다른 채널 후보 뒤에서 순위와 토큰 예산을 받는다. 질의 상한 `MEMENTO_LEXICAL_TIMEOUT_MS`(기본 120), 기존 행 백필 `scripts/backfill-content-tokens.mjs`(기본 미리보기, `--confirm`), 지표 `memento_lexical_tokens_coverage_ratio`, `memento_lexical_tokens_missing`, `memento_lexical_channel_skipped_total{reason}`, `memento_lexical_tokenize_skipped_total{reason}`.
- `MEMENTO_CONTEXT_ANNOTATE`(`on`, `off`, 기본 `on`): `context` 주입 줄 끝에 저장일(UTC)과 assertion 주석 ` (YYYY-MM-DD, assertion)`을 붙인다. 주석의 고정 비용은 토큰 예산 선택에 들어간다. `recall`의 `format:"pack"`은 답 꾸러미(`pack.text`, `items`, `groups`, `policy`)를 돌려준다. 출처와 대체 체인 조회가 실패하면 `partial=true`다.
- 파편 출처와 신뢰 등급 `MEMENTO_PROVENANCE`(`on`, `off`, 기본 `on`)와 migration-057(`origin`, `observed_client`, `trust_tier`, `review_state`, `review_reason`): `remember`와 `batch_remember`의 `origin` 주장(`user_stated`, `agent_inferred`, `tool_output`, `external_content`, `consolidation`, `import`, 그 밖의 값은 -32602), 관측 클라이언트 이름, 키 상한(권한 표지 `trusted_origin` 또는 마스터 키 3, 그 밖 2)으로 등급을 정한다. 등급 1 이하 파편은 ANCHOR와 CORE 주입에서 빠지고, `recall` 응답과 답 꾸러미, 주입 줄 주석에 출처가 실린다. 지표 `memento_context_core_trust_excluded_total{reason}`.
- 비차단 검토 대기열 `MEMENTO_REVIEW_QUEUE`(`on`, `off`, 기본 `on`)와 migration-058(`memory_review_decisions`): 에이전트 지시 덮어쓰기 문구, 등급 1 이하의 앵커와 preference와 procedure, 무권한 앵커 요청에 걸린 쓰기를 거부하지 않고 검토 대기로 저장한다. 검토 대기 파편은 쓴 키의 `recall`에만 `pending_review` 표지와 함께 보이고 주입과 앵커 승격에서 빠진다. 키 권한 목록의 `review_off`, `review_all` 표지가 키별 방식을 정한다. 관리 API `GET /review`, `POST /review/:id/approve`, `POST /review/:id/reject`(능력 `review.decide`, 감사 행위 `review.approve`, `review.reject`)와 30일 미결정 자동 거절(`review.auto_reject`). 보류한 앵커는 승인 때 쓰기 경로와 같은 앵커 권한과 키별 상한으로 판정한다. 지표 `memento_review_flag_total{entry,reason}`, `memento_review_decisions_total{decision}`.
- `MEMENTO_FORGET_CASCADE`(`on`, `off`, 기본 `on`)와 migration-054(`case_events(source_fragment_id)` 부분 색인, 운영 DB는 online-index로 먼저 만든다): `forget`이 대상과 그 대상을 가리키는 모순 해소 기록을 함께 지우고 지운 파편을 출처로 한 사례 요약을 `[삭제됨]`으로 바꾼다. 응답 `purged`(`case_summaries`, `audit_fragments`). 모순 해소 기록은 두 파편의 id만 담는다. 남은 고아 요약 정리 `scripts/purge-orphan-case-summaries.js`(기본 미리보기, `--execute`는 `--i-have-a-backup`과 함께).
- LLM 외부 전송 정책 `MEMENTO_EGRESS_POLICY`(`on`, `off`, 기본 `on`), `MEMENTO_EGRESS_UNKNOWN_KEY`(`configured`, `local_only`, 기본 `configured`), `MEMENTO_EGRESS_LOCAL_HOSTS`와 migration-055(`api_keys.egress_policy`): 외부 LLM 호출 전에 키와 workspace 정책으로 제공자를 거르고 본문을 마스킹하며 전송을 outbox topic `audit.llm.egress`로 감사한다(파일 감사 로그와 감사 표에 함께 남는다). 키 정책 편집(`PATCH /keys/:id/policy`)의 `egress_policy` 필드는 능력 `egress.policy`가 필요하다. 지표 `memento_llm_egress_*`.
- 감사 표 `MEMENTO_AUDIT_DB`(`on`, `off`, 기본 `on`), `MEMENTO_AUDIT_RETENTION_DAYS`(기본 400)와 migration-056(`admin_audit_events`): 관리 변경, 관리 인증, 기억 쓰기, 앵커, 관문 거부, 검토 결정, 외부 전송을 해시 체인으로 기록한다. 관리 API `GET /audit`, `GET /audit/export`(JSONL), `POST /audit/verify`와 CLI `anchormind audit verify`.
- 관리 권한 결정 표: 관리 API의 라우트마다 요구 능력과 범위를 선언한 라우트 표(`lib/admin/admin-route-table.js`)로 판정한다. 역할 프리셋 owner, admin, reviewer, auditor, viewer, service, 표에 없는 경로는 owner 전용, 관리 SQL의 workspace 범위 술어, auditor 응답 마스킹, `GET /me`, `GET /me/explain`(API 키 Bearer 포함).
- API 키 수명과 migration-059(`api_keys` 수명 열, `api_key_secrets`): 만료 시각, 허용 주소 대역, 소유자, 종류, 설명을 두고 `POST /keys/:id/rotate`(겹침 `MEMENTO_KEY_ROTATION_GRACE_HOURS`, 기본 24), `POST /keys/:id/revoke`, `POST /keys/:id/access-review`, `PATCH /keys/:id`로 관리한다. 마지막 사용 기록 간격 `MEMENTO_KEY_LAST_USED_INTERVAL_SEC`(기본 60). 배포 뒤 `scripts/ops/backfill-key-secrets.mjs --confirm`으로 현재 키 해시를 옮긴다.
- 관리자 계정 `MEMENTO_ADMIN_USERS`(`on`, `off`, 기본 `on`), `MEMENTO_ADMIN_SEAL_KEY`와 migration-060: 비밀번호와 TOTP(또는 복구 코드) 로그인, DB 세션 쿠키(SameSite=Strict)와 이중 제출 CSRF, 역할 바인딩, 계정 관리 API(`/admin-users`, 능력 `admin_user.manage`, owner 전용), 첫 owner 등록(`POST /admin-users/bootstrap`, 마스터 키), 비상 복구 CLI `anchormind admin recover`(명시한 접속 대상만 쓰고 환경 파일을 읽지 않는다).
- 앵커 권한 `MEMENTO_ANCHOR_PERMISSION`(`off`, `warn`, `enforce`, 기본 `warn`)과 `MEMENTO_ANCHOR_LIMIT_PER_KEY`(기본 1000): `remember`, `batch_remember`, `amend`의 앵커 지정은 마스터 키와 권한 목록에 `anchor`가 있는 키만 하고 키별 살아 있는 앵커 수 상한을 쓰기 트랜잭션 안에서 다시 센다. `warn`은 일반 파편으로 저장하고 `anchorPermissionRequired`, `anchorLimitExceeded` 경고와 지표 `memento_anchor_decision_total{outcome,reason}`을 남기며, `enforce`는 거부한다. 최근 90일 앵커를 만든 키에 권한을 주는 `scripts/grant-anchor-permission.js`(기본 미리보기, `--apply`).
- 읽기 경로 workspace 허가 `MEMENTO_WORKSPACE_READ_AUTHZ`(`off`, `warn`, `enforce`, 기본 `warn`): `recall`, `context`, `graph_explore`, `fragment_history`, `reconstruct_history`, `search_traces`, `resources/read`의 대상 workspace를 키의 `allowed_workspaces`로 판정한다. `warn`은 지표 `memento_workspace_read_authz_total`과 로그만 남기고 `enforce`는 -32001로 거부한다. master 전용 mode preset 요청도 같은 스위치로 판정한다.
- 하네스 훅 `MEMENTO_HOOK_ENDPOINTS`(`on`, `off`, 기본 `on`): `POST /hooks/{client}/{event}`(Claude Code, Codex의 `SessionStart`, `Stop`, `SessionEnd`)가 세션 시작 맥락을 돌려주고 세션 끝 발췌의 요약 후보를 outbox로 회고에 넘긴다. CLI `anchormind hook`(현재 디렉터리의 `.env`를 읽지 않는다)과 플러그인 생성 `anchormind init --target claude|codex`(기본 dry-run, `--write`). 지표 `memento_hook_calls_total`.
- 만료 GC 처리량 `MEMENTO_GC_THROUGHPUT`(`on`, `off`, 기본 `on`), `MEMENTO_GC_MAX_DELETE_PER_CYCLE`(기본 4000), `MEMENTO_GC_TIME_BUDGET_MS`(기본 60000): 만료 파편 정리가 100건 청크를 주기당 상한과 시간 예산까지 반복한다. 지표 `memento_gc_backlog`.
- 지표 `memento_modern_protocol_attempts_total`: 세션 없이 들어온 현대식 MCP 프로토콜 시도를 센다.
- 관리 콘솔: 키 상세의 LIFECYCLE 카드(만료, 소유자, 종류, 허용 주소, 회전, 폐기, 접근 검토 서명), 감사 로그 화면(조건 조회, 이어 보기, JSONL 내보내기, 체인 검증), 관리자 계정 화면(계정 목록, 생성, 역할 교체, 비활성화, TOTP 초기화, 세션 폐기, 첫 owner 부트스트랩), 로그인 화면의 관리자 계정 경로(비밀번호, TOTP 또는 복구 코드, TOTP 등록)가 있다. 사용법은 `docs/admin-console-guide.md`에 있다.
- 측정 스크립트: `scripts/measure/context-annotation-tokens.mjs`(context 주입 줄 주석과 답 꾸러미의 토큰 증가를 DB 없이 측정), `scripts/measure-hook-latency.mjs`(훅 회고 접수 지연을 일회용 시험 서버에서 측정), `scripts/measure/protocol-era-probe.mjs`(현대식 MCP 요청의 era 판정과 initialize 폴백 관찰).

### Changed

- LLM CLI 실행 구현을 `lib/llm/runners/`로 분리하고 provider는 raw runner만 참조하도록 정리했다. 기존 `lib/agy.js`, `lib/codex.js`, `lib/copilot.js`, `lib/gemini.js`, `lib/opencode.js`, `lib/qwen.js` 공개 경로와 export는 호환 shim으로 유지한다.
- 모순 해소 감사 기록은 `MemoryManager` 역참조 대신 생성자에 주입한 `rememberAudit` 콜백을 사용한다. 감사 기록 실패가 모순 해소를 되돌리지 않는 계약은 유지된다.
- 관리자 모듈 디스패치를 `admin-handler-registry.js`로 분리했다. 라우트 표와 레지스트리 모듈 집합의 누락·추가·중복을 기동 시 거부하고 `admin-audit`를 `admin-export`보다 먼저 실행한다.
- import 순환 허용 목록을 비웠다. 정적 순환과 동적 import 포함 순환은 모두 0건이어야 한다.

- API 키로 연 MCP 세션은 사용할 때 키 상태를 `MEMENTO_SESSION_KEY_RECHECK_MS`(기본 30000ms, `0`이면 끔) 주기로 다시 읽는다. 비활성 또는 삭제된 키의 세션은 닫히고 404 `Session not found`를 받으며, 권한 변경은 열린 세션에 반영된다. 관리 API로 키를 비활성화하거나 삭제하면 이 프로세스의 그 키 세션이 즉시 닫힌다.
- 전이 의존성 `moment`를 2.31.0으로 올렸다(`package-lock.json`).
- `initialize`의 협상 프로토콜 버전은 항상 지원 목록(2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05) 중 하나다. YYYY-MM-DD 형식이 아닌 값은 가장 오래된 지원 버전으로, 목록 사이의 날짜는 그 이하의 가장 가까운 지원 버전으로 협상한다. `mcp_protocol_version_negotiations_total`의 `requested_version`, `negotiated_version`과 `mcp_protocol_version_reanchored_total`의 `from`, `to` 라벨 값은 지원 버전, `none`, `other`(from은 `null` 포함)다.
- README와 벤치마크 문서의 LongMemEval 수치에 측정 조건(데이터셋, 단계별 소요 시간)과 논문 링크(arXiv 2410.10813)를 맞춘다. 임베딩 없이 동작하는 회상 범위를 명시한다.
- 키에 묶인 OAuth 클라이언트의 토큰 교환은 해당 키를 `client_secret`(또는 Basic 인증)으로 제시한 요청에서만 성립한다. API 키 원문 형식의 `client_id`는 클라이언트 행으로 등록하지 않는다.
- 키에 묶인 OAuth 클라이언트의 인가 요청은 `redirect_uri`가 허용 목록에 있어도 항상 동의 화면을 거친다.
- `POST /token`은 `invalid_client` 오류에 HTTP 401을 돌려준다. 오류 코드는 표준 `invalid_client`다. 다른 오류는 400이다.
- 키에 묶여 등록된 클라이언트의 동적 등록 응답은 `token_endpoint_auth_method`로 `client_secret_post`를 알린다. 묶이지 않은 등록은 `none`이다.
- `initialize` 안내문의 `recall` 호출 예시는 인자 이름으로 `text`를 쓴다.
- `remember`의 `keywords`는 유한한 숫자를 받아 문자열로 바꿔 저장한다. 문자열과 숫자가 아닌 항목은 코드 -32602 검증 오류로 거절한다.
- `tool_feedback`의 링크 재통합은 양 끝 파편이 모두 호출 키 범위에 있는 링크에만 적용된다.
- 도구 응답의 오류 문구는 내부 예외 원문 대신 공용 메시지를 쓴다. 원문은 로그와 감사 기록에만 남는다.
- `remember`의 `supersedes`는 호출한 키가 소유한 유효 파편에만 적용된다. 다른 키의 파편이나 이미 닫힌 파편은 링크 없이 경고 로그만 남긴다.
- utility 점수와 중요도 하향 갱신은 저장값이 실제로 바뀌는 행만 기록한다.
- 의존성 감사(`audit:ci`)는 별도 워크플로(`audit.yml`)에서 push, pull request, 매일 예약 실행으로 돈다. 단위 시험은 감사 결과와 무관하게 실행된다.
- 도구 인자 점검이 스키마의 `maxLength`, `maxItems`, `pattern`, `oneOf`를 해석한다. `amend`의 본문은 `remember`와 같은 길이 상한을 따른다. 점검 모드의 기본값은 `warn`이다.
- 와치독 스크립트(`memento-watchdog.sh`)는 `/health/live`가 응답하지 않을 때만 서비스를 재시작하고, 연속 재시작의 간격을 지수로 늘리며, 중복 실행을 잠금으로 막는다. 상태는 재시작 전에 기록한다.
- 종료 신호를 받은 서버는 `MEMENTO_SHUTDOWN_DEADLINE_MS` 안에 종료하지 못하면 종료 코드 1로 강제 종료한다.
- 실제 PostgreSQL에서 행 잠금 순서와 링크 일괄 생성의 `linked_to` 정합을 확인하는 `npm run test:db`와 CI 작업 `DB Concurrency (with DB)`를 추가한다. 이 작업은 결과를 보고만 한다.
- 로그와 reflect 프롬프트에 나오는 세션 ID는 앞 8자만 표기한다. 접근 로그와 Redis 세션 로그도 같다. 클라이언트에 보내는 `endpoint` 이벤트의 ID는 전체 값이다.
- 숫자, 열거, 불리언 환경 변수는 공용 도우미로 읽는다. 숫자가 아닌 값은 기본값으로 돌아가고, 정수가 아니거나 허용 범위 밖인 값은 그대로 쓰며 기록만 한다. `MEMENTO_HEALTH_READY_DB_TIMEOUT_MS`(100 이상 4500 이하), `MEMENTO_SHUTDOWN_DEADLINE_MS`(0 이상), `MEMENTO_SCORE_UPDATE_BATCH`(0 이상, 10000 초과는 10000), `MEMENTO_SESSION_KEY_RECHECK_MS`(0 이상)는 범위 밖이면 기본값을 쓴다. 비어 있는 `LLM_CB_*` 값은 기본값이다.
- OAuth 토큰 수명은 접근 토큰 `OAUTH_ACCESS_TOKEN_TTL_SECONDS`(미설정이면 세션 수명), 리프레시 토큰 `OAUTH_REFRESH_TTL_SECONDS`(`SESSION_TTL_MINUTES * 60 * 2`, 기본 60일)로 각각 정해진다. 인가 코드 교환으로 발급되는 리프레시 토큰의 만료도 `OAUTH_REFRESH_TTL_SECONDS`를 따른다.
- 도구 설명에서 내부 이력 표기와 단계 번호 문구를 줄였다. `tools/list` 응답은 일반 키 기준 약 1.1KB 작다. `context`의 `types` 기본값 문구는 실제 기본값과 같은 목록에서 만든다.
- 도구 감사 기록의 `ip=`는 `resolveClientIp`가 채택한 클라이언트 주소다. 관리 감사 기록의 경로 표기는 세션과 키의 UUID 구간을 앞 8자로 줄인다.
- `SECURITY.md`의 지원 버전 표는 5.12.x까지를 지원으로 적는다.
- `npm run test:db`는 감쇠와 utility 묶음 갱신의 잠금 순서, 무변경 재기록, 최소 변화량 시험도 실행한다. 표 전체를 갱신하는 시험은 이 직렬 레인에만 둔다.
- `GET /sse`(레거시 SSE 연결)는 클라이언트 IP별 요청 제한을 받는다. 한도(`RATE_LIMIT_PER_IP`, 기본 분당 30)는 `/token`, `/register`, `/authorize`, `initialize`의 IP 한도와 같은 버킷을 쓰며, 초과하면 429와 `Retry-After`(창 길이 초)를 돌려준다.
- 관리 콘솔은 Tailwind CSS 3.4.17과 d3 7.9.0 스크립트를 `assets/admin/vendor/`에서 제공한다. 콘솔 응답의 CSP 헤더는 `script-src 'self' 'unsafe-inline'`이며 외부 스크립트 호스트를 허용하지 않는다. 사본의 출처와 sha256은 `assets/admin/vendor/PROVENANCE.md`에 있다.
- 벤치마크 CLI는 적재 전에 대상 DB(host, port, database)를 한 줄로 출력한다. 임베딩된 파편이 0건인 실행(`--no-seed` 포함)은 `--save-baseline`을 거부한다. 기준선 갱신 절차와 측정 조건은 `docs/benchmark.md`에 있다.
- 모듈 사이에 정적 import 순환이 없다. 공용 부분은 `lib/safe-compare.js`, `lib/memory/write/affect.js`, `lib/embeddings/normalize.js`가 가진다.
- 설정 문서(`docs/configuration.md`, `docs/configuration.en.md`)와 `.env.example`에 숫자, 열거, 불리언 환경 변수의 허용 범위와 와치독 환경 변수(`MEMENTO_WATCHDOG_*`)를 싣는다.
- `/register`의 시간당 상한은 유효한 API 키를 Bearer로 제시한 등록과 그 밖의 등록을 같은 값으로 따로 센다. 429의 `Retry-After`는 현재 창이 끝나기까지 남은 초(올림, 최소 1, 최대 3600)다.
- 클라이언트 IP로 채택한 `X-Forwarded-For` 항목이 IPv4 또는 IPv6 주소 표기가 아니거나 45자를 넘으면 소켓 주소를 쓴다. 이 경우 값을 담지 않은 `[Proxy] forwarded address entry is not a valid IP address` 경고를 프로세스당 한 번 남긴다.
- 도구 인자 점검 경고는 `[ToolArgs] <도구>: <오류> (key=<키 ID 또는 master 또는 none> sid=<세션 ID 앞 8자> ua=<User-Agent>)` 형식으로 호출자를 표기한다. User-Agent는 제어 문자와 키 형태 토큰을 제거하고 64자로 줄이며, 값이 없으면 `unknown`이다.
- 기동 시 설정 점검(`MEMENTO_CONFIG_STRICT`)이 호출 시점에 읽는 스위치도 본다. 대상은 도구 인자 점검, 세션 ID 처리, 예약 agentId, 관리 인증 지연, 키 삭제와 중복 저장 보호, OAuth 리디렉션 점검, CORS, 프레임 옵션, SSE 쿼리 키, CLI 도구 승인 같은 열거형과 true, false 스위치(Redis, 캐시, 재통합, 리랭커, 인증 비활성화, OpenAPI, 동적 등록 계열 포함)다. 허용되지 않은 값은 기동 점검 목록에 올라가며 실제 적용되는 값은 달라지지 않는다.
- 파라미터를 선언하지 않은 도구는 저장소 제약 위반에도 파라미터 이름을 말하지 않고 `Internal error`를 돌려주며 `code`를 붙이지 않는다. `batch_remember`의 항목 `type` 제약은 `Invalid arguments for batch_remember: type: must be one of ...` 형식으로 안내한다.
- 세션 회전 요청은 `mcp_session_rotation_total`을 요청당 한 번만 센다. 성공 응답 전송이 실패해도 `rotated` 외의 결과를 더하지 않는다.
- `node scripts/import-cycles.js`의 허용 목록은 항목마다 사유를 가지며, 더 이상 순환이 아닌 항목은 시험이 실패시킨다. 존재하지 않는 파일을 가리키는 상대 경로 import는 `unresolved relative imports`로 출력되고, 검사 범위에 `scripts`와 `bin`이 들어간다.
- `npm run release`가 안내하는 `gh release create` 명령은 notes 파일 경로를 셸 인용으로 출력한다.
- `docs/operations/monitoring.md`의 엔드포인트 표에 `/health` 행을 싣고, `/metrics`가 Bearer 없이 401을 돌려주며 `/health/live`와 `/health/ready`는 키 없이 호출함을 적는다.
- 벤치마크 CLI는 `--no-seed` 실행에서 `--save-baseline`을 거부할 때 `--no-seed`를 사유로 안내한다.
- `tools/list`는 `recall`, `context`, `remember` 순으로 앞에 두고 나머지를 이름 오름차순으로 돌려준다. 세션과 키가 달라도 노출되는 도구의 상대 순서가 같다. `recall`의 `asOf` 설명은 시간 근접 랭킹의 기준 시각이며 기간 필터가 아니라고 적고, 기간 한정은 `timeRange`를 안내한다.
- `POST /v1/internal/model/nothing/keys`의 `permissions`는 `read`, `write`로만 이뤄진 비어 있지 않은 배열이어야 하고 생략하면 기본 권한을 쓴다. 빈 배열, `null`, 그 밖의 값은 400이다.
- `amend`의 `content`는 `remember`와 같은 상한(4000자, 초과 시 -32602)을 따르고 민감 정보를 마스킹하며 300자(episode는 1000자)를 넘으면 잘라 저장한다. 변경으로 새로 생긴 PolicyRules 위반은 `validation_warnings`로 알리고, hard gate 키에서는 갱신하지 않고 도구 응답 `{ "success": false, "error": "policy_violation: ..." }`로 돌려준다.
- `batch_remember`는 항목마다 같은 관문을 거치고, 경고는 성공한 항목의 `results[i].validation_warnings`로, hard gate 거부는 항목의 `error`로 돌려준다.
- 관리 가져오기와 CLI 가져오기는 `FragmentWriter.insert`로 행을 기록해 `content_hash`(본문 전체 sha256)와 유형별 importance 상한을 채운다. 같은 본문이 이미 있는 행은 `skipped`, 관문이 받아들이지 않은 행과 행의 값 때문에 DB가 거부한 행(`type`, `assertion_status` CHECK 제약 등)은 `errors`로 세고 다음 행을 계속 가져온다.
- CLI `remember` 로컬 모드는 서버와 같은 관문과 `FragmentWriter`로 한 트랜잭션에 기록한다. 같은 본문이 이미 있으면 새 행 없이 그 파편의 id를 출력하고, 출력의 importance는 요청 값이다.
- 통합 분할 자식은 부모의 `key_id`와 workspace로 관문(entry `consolidate_split`)을 거쳐 마스킹과 길이 상한을 받고 부모의 workspace를 물려받는다.
- 여러 파편 행을 갱신하거나 지우는 쓰기(접근 기록, 연결 파편 접근, 감쇠와 utility 묶음 갱신, 임베딩 기록, 링크 정리, 활성화 전파, 사례 보상, GC 삭제)는 한 트랜잭션에서 id 순 잠금 문장을 먼저 실행하고 잠근 행만 별도 문장으로 쓴다.
- `remember(scope=session)`는 영구 저장과 같은 쓰기 관문(마스킹, 절삭, 정책, 거부)을 거친다. 세션 종합은 세션 ID가 같아도 호출한 키와 에이전트의 작업 기억 항목만 모으고 비운다(Redis 항목 포함).
- `amend`로 본문을 바꾸면 `estimated_tokens`를 새 본문의 토큰 수로 기록한다.
- 관리 가져오기의 JSON 본문 상한은 2 MiB이고, `Content-Type`이 `application/x-ndjson` 또는 `application/jsonl`인 export 파일 본문은 64 MiB까지 받는다. 초과하면 413이다.
- 가져오기 `dryRun`(CLI `--dry-run`)은 DB에 연결해 같은 경로로 처리한 뒤 되돌리므로 집계가 실제 실행과 같다. 관문 지표는 남기지 않는다.
- `scripts/backfill-reflect-workspace.js`는 대상 workspace에 같은 본문 파편이 이미 있는 파편을 옮기지 않는다.
- 중복 판정과 `scripts/ops/finish-dedup-scope.mjs`의 키 단위 색인 확인은 두 이름 묶음(`uq_frag_hash_per_key`, `uq_frag_hash_master`와 같은 정의의 `fragments_new_key_id_content_hash_idx`, `fragments_new_content_hash_idx`)을 모두 키 단위 색인으로 본다. 마무리 스크립트는 정의가 같은 쪽을 지우고, 정의가 다른 같은 이름의 색인은 지우지 않고 알린다.
- API 키 권한 목록(`POST /keys`, `PUT /keys/:id/permissions`)은 `read`, `write` 중 하나 이상과 표지 권한 `trusted_origin`, `anchor`, `review_off`, `review_all`(검토 방식은 하나만)을 받는다. 빈 배열과 표지 권한만 있는 배열은 400이다. 권한 변경은 변경 전후 권한을 감사 기록에 남긴다.
- `context`의 앵커 주입 줄은 `MEMENTO_ANCHOR_PERMISSION`이 `off`가 아니면 비식별 주체 표지(`[k:xxxx]`, 마스터 앵커는 `[master]`)를 붙이고, 응답 앵커 파편은 `key_id` 대신 `principal`을 싣는다.
- 관리 API는 요청마다 라우트 표의 요구 능력을 판정한다. 마스터 키와 마스터 키 로그인 세션은 owner로 모든 라우트를 쓴다. 파편 이력과 `/export`는 판정 범위가 전체일 때만 열린다.

### Removed

- `lib/symbolic/SymbolicOrchestrator.js`, `lib/symbolic/rules/index.js`, `lib/symbolic/rules/v1/claim-conflict.js`, `link-integrity.js`, `policy.js`, 저장소 어댑터 `lib/storage/`와 각각의 시험, 이 모듈들의 문서 서술. `lib/symbolic/rules/v1/explain.js`와 `proactive-gate.js`는 남는다. `MEMENTO_STORAGE`, `MEMENTO_SYMBOLIC_TIMEOUT_MS`, `MEMENTO_SYMBOLIC_MAX_CANDIDATES`를 사용하는 처리가 없으며 설정해도 동작에 영향이 없다.

## [5.12.0] - 2026-10-02

### 업그레이드 주의

- 응답 헤더 `Access-Control-Allow-Origin`은 `ALLOWED_ORIGINS`가 비어 있을 때 `MEMENTO_CORS_MODE`(기본 `observe`)를 따른다. Origin이 있는 응답에는 `Vary: Origin`이 붙는다.
- 메트릭 라벨 값은 고정 집합이다. 지원하지 않는 프로토콜 버전 거부는 `unsupported` 또는 `missing`, Origin 거부는 `rejected`, 404 응답의 경로 라벨은 `__not_found__`로 기록한다. 이 라벨로 집계하는 대시보드는 위 값에 맞춰 조건을 둔다.
- `symbolic` 정책 위반이 있는 저장에서 hard gate 설정 조회가 실패하면 저장을 거부하고 `hardGateLookupFailed`를 돌려준다. 정책 규칙 평가 자체가 예외를 던지면 `policyCheckFailed` 위반으로 기록한다.
- 컨테이너 이미지는 `node` 사용자로 실행한다. `/app` 아래 쓰기 경로(`logs/` 등)를 볼륨으로 붙였다면 소유자를 맞춘다.

### Added

- `MEMENTO_CORS_MODE`(`reflect`, `observe`, `allowlist`, 기본 `observe`): `ALLOWED_ORIGINS` 미설정 시 교차 출처 응답 방식.
- 모든 응답에 `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`를 붙인다. `MEMENTO_FRAME_OPTIONS=deny`이면 `X-Frame-Options: DENY`도 붙인다.
- `MEMENTO_OAUTH_REDIRECT_CHECK`(`warn`, `enforce`, 기본 `warn`): `/authorize` 오류 응답을 등록되지 않은 `redirect_uri`로 보낼지 정한다. `redirect_uri`가 없거나 URL이 아니면 400 JSON을 준다.
- `MEMENTO_SSE_QUERY_KEY`(`allow`, `deny`, 기본 `allow`): Legacy SSE `?accessKey=` 쿼리 키 처리.
- `MEMENTO_TOOL_ARGS_VALIDATION`(`off`, `warn`, `enforce`, 기본 `warn`)과 `MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN`(기본 `false`): tools/call 인자를 도구 inputSchema와 대조한다.
- `MEMENTO_LLM_CLI_ENV_PASSTHROUGH`: CLI provider 자식 프로세스에는 기본 변수와 CLI별 인증 변수만 전달하며, 이 변수에 적은 이름을 추가로 전달한다.
- `UPDATE_REQUIRE_SIGNED_TAG`(기본 `false`): `true`면 git 설치본 업데이트가 checkout 전에 `git verify-tag`를 실행한다.

### Changed

- 관리 콘솔 인증, `/session/rotate` 호출 제한, MCP 핸들러, 서버 요청 기록은 클라이언트 주소를 `TRUST_PROXY_HOPS` 기준의 한 경로(`resolveClientIp`)로 판정한다.
- OAuth 클라이언트 등록과 인가 요청의 입력 처리 경로를 정리한다.
- `/authorize` 처리 중 저장소 조회 등에서 예외가 나면 기록 후 500 JSON(`server_error`)으로 응답한다.
- Google Gemini HTTP provider는 API 키를 `x-goog-api-key` 헤더로 전달한다. LLM HTTP 호출의 오류 메시지와 로그에는 요청 경로만 기록하고, 타이머는 응답 본문 읽기가 끝날 때까지 유지한다. provider 실패와 성공 기록을 기다린 뒤 다음 단계로 넘어간다.
- 통합(consolidate)의 압축 그룹과 이웃 탐색은 같은 `key_id`와 `workspace` 안으로 한정하고, 삭제·폐기한 파편을 색인에서 지운다.
- 모순 탐지는 `(created_at, id)` 워터마크로 진행 위치를 기록하고, 반복 실패하는 파편이 뒤 파편의 검사를 막지 않도록 파편별 실패 상한을 둔다.
- `reconstruct_history`는 이벤트별 근거 파편을 한 번의 질의로 조회한다. 근거 조회가 실패하면 빈 근거와 `evidence_error`를 붙인다.
- 접근 기록 갱신은 대상 행을 id 오름차순으로 먼저 잠근 뒤 갱신한다. 연결 파편 접근 기록이 실패하면 경고 로그를 남긴다.
- 임베딩 워커는 대상 행을 id 오름차순으로 먼저 잠근 뒤 갱신한다.
- 링크 일괄 생성(`LinkStore.createLinks`)은 `fragment_links`에 존재하는 열만 갱신하며 링크를 정상 삽입한다.
- CLI: `inspect`의 `--include-nli`, `cleanup`의 `--execute`·`--redetect` 인자를 올바르게 해석한다. npm 로컬 설치본 업데이트는 `npm install anchormind-mcp@<버전>`으로 대상 버전을 고정한다. git 설치본 업데이트에서 `git status` 확인이 실패하면 업데이트를 멈춘다.
- `npm run lint:migrations`는 `MIGRATION_LINT_FROM`이 없으면 전체 마이그레이션을 검사한다(`migration-034-v2.16.0-bundle.sql`은 파일명 규칙 예외).
- GitHub Actions의 외부 액션 참조는 커밋 해시로 고정한다.

### Fixed

- 의미 중복 병합(`semantic_dedup`)은 폐기되는 파편의 링크를 남기는 파편으로 옮긴다. 같은 (from_id, to_id) 쌍이 이미 있는 링크만 건너뛰고 나머지를 옮기며, 이전이 실패하면 경고를 남긴다.

## [5.11.0] - 2026-09-29

### Changed

- GraphLinker는 임베딩 유사도만으로 `superseded_by`를 만들거나 파편을 닫지 않는다. 같은 topic·type의 유사 파편(코사인 0.7 초과)은 `related`로만 연결한다. 본문이 완전히 같은 중복을 닫는 동작은 유지한다. 파편 대체는 remember의 `supersedes` 인자와 대체 관계 판정(`detect_supersessions`)으로만 일어난다. 이전 판에서 이 경로로 닫힌 파편은 자동으로 되살아나지 않는다. `fragment_links`의 `superseded_by` 가운데 연결 생성 직후 닫힌 행이 이 경로의 흔적이다.
- 모순 해소는 오래된 쪽이 앵커면 닫지 않는다. 해소 기록 파편은 `contradiction_audit` topic에 남기고 이 topic은 모순·대체 탐지에서 빼, 해소 기록끼리 다시 모순으로 판정되는 일을 막는다. 이미 닫힌 파편은 탐지 대상에서 뺀다.
- 의미 중복 병합(`semantic_dedup`)은 같은 key와 workspace 안에서만 병합하고, 닫은 파편에서 남긴 파편으로 `superseded_by` 링크를 남긴다.
- reflect milestone이 직전 milestone과 `preceded_by`로 다시 이어진다. 직전 milestone을 찾는 조회가 방금 삽입한 자기 자신을 돌려주던 문제를 고쳤다.
- `reflect`의 세션 종합은 세션에 이미 저장된 파편을 다시 저장하지 않는다. 세션 파편은 출처로만 참조하고, 새로 저장하는 것은 호출자가 넘긴 항목과 DB에 없는 Working Memory 항목뿐이다. 새 내용이 없으면 `reflect`는 fact와 episode를 만들지 않으며, 같은 세션에서 반복 호출해도 파편이 늘지 않는다. "결정 N건, 에러 해결 N건, 절차 N건" 형태의 건수 요약도 만들지 않는다.
- 세션 종합에서 Working Memory의 error는 내용이 `[해결됨]`으로 시작할 때만 해결 상태로 저장하고, 그 외에는 `resolution_status=open`으로 저장한다.
- `reflect`가 종합에 쓴 Working Memory 항목 가운데 할당량 초과나 삽입 오류로 저장되지 못한 그룹의 항목은 지우지 않고 남겨, 다음 `reflect`에서 다시 저장을 시도한다.
- 세션 종합 그룹의 파편은 원래 workspace를 유지한다. `reflect`의 `workspace` 인자는 호출자가 넘긴 항목과 workspace가 없는 그룹에만 적용된다.

- 런타임 의존성 `dotenv`를 18.0.4로, `garu-ko`를 0.9.18로, `openai`를 7.23.0으로, 개발 의존성 `eslint`를 10.11.0으로 올렸다. `dotenv` 18은 `import "dotenv/config"`가 주입 안내 문구를 출력하지 않고, `DOTENV_CONFIG_PATH`는 그대로 인식한다. `garu-ko` 0.9.18은 외래어·고유명사 20개를 사전에 추가해 해당 단어의 형태소 분할이 달라질 수 있다.

## [5.10.0] - 2026-09-19

### Added

- `npm run migrate`가 번호 마이그레이션 적용 후 `fragment_synthetic_query.embedding`을 `fragments.embedding`의 타입·차원과 비교해 불일치하면 한 트랜잭션에서 파생 행 삭제, 컬럼 타입 변경, 부분 HNSW 인덱스 재생성을 수행한다(migration-049). 재생성은 `SyntheticQueryWorker.backfill()`이 비동기로 처리하며 그때까지 역질의 검색 결과가 줄고 provider 비용이 발생할 수 있다. 이미 정합한 설치에서는 변경이 없다.
- 스케줄러와 PollingWorker의 Primary 풀 연결 획득을 FIFO 대기 큐 뒤에 두는 백그라운드 게이트. 동시 점유 상한은 `DB_BACKGROUND_MAX_CONNECTIONS`(기본 `DB_MAX_CONNECTIONS`의 40%), 대기 상한은 `DB_BACKGROUND_WAIT_MAX_MS`(기본 120000)이며 초과한 백그라운드 작업만 실패하고 다음 회차에 재시도한다. 상태는 `mcp_background_gate_active_slots`, `mcp_background_gate_waiting`, `mcp_background_gate_capacity` 게이지로 노출한다.

### Changed

- GraphLinker의 의미 기반 폐기는 코사인 유사도 0.95 이상에 더해 내용 완전 일치를 요구하고, `(created_at, id)` 순서로 더 오래된 행만 승자로 고른다. 키 범위는 호출 인자 대신 저장된 원본 행의 `key_id`에서 도출하며 원본·중복·후보 조회 모두 폐기된 행을 제외한다. 배치로 저장된 유사하지만 다른 파편 둘이 서로를 폐기하던 문제를 막는다.
- 세션 세그먼트 회전 시의 자동 reflect, 관리자 세션 정리, 기동 시 워밍업이 백그라운드 게이트를 거친다. 외부 client로 들어온 파편 저장은 스키마 확인을 건너뛴다.
- 런타임 의존성 `openai`를 7.12.1로, 개발 의존성 `eslint`를 10.10.0으로 올렸다.

## [5.9.1] - 2026-09-11

### Added

- 자동 앵커 승격만 비활성화할 수 있는 `MEMENTO_AUTO_PROMOTE_ANCHORS` 설정을 추가했다. 기본값과 빈 값은 기존 동작을 유지하는 `true`이며, 비활성 상태는 정리 결과·로그·`mcp_anchor_auto_promotion_enabled` 메트릭에서 확인할 수 있다.
- `anchor-scope` CLI: non-default anchor를 shared/private/unconfirmed로 inventory한다. `--include-non-anchors`는 legacy 일반 파편까지 포함한다. 기본 dry-run이며 migration-047 schema guard와 명시 승인 목록을 통과한 shared 항목만 version history를 남기고 `default`로 정규화한다.
- `MEMENTO_REDIS_SESSION_FAIL_CLOSED=true`: Redis session 저장 실패 시 요청도 실패시키는 opt-in. 기본값은 false이며 Redis 순단 시 in-memory 세션으로 계속 동작한다. 단, rotation에서 기존 Redis 세션 삭제가 실패하면 fixation 방지를 위해 항상 실패한다.
- 검색 이벤트에 effective agent scope와 peer flag를 기록하는 migration-047.
- `case_events.event_type` CHECK 제약에 `case_closed`를 추가하는 migration-048.
- 서버 기동 시 `schema_migrations`에 기록되지 않은 migration 파일을 error 로그로 나열한다. 기동은 막지 않으며, 미적용 상태에서 해당 컬럼을 쓰는 amend·case event·search event 기록이 실패하기 전에 `npm run migrate` 누락을 드러낸다.

### Changed

- `fragment_history`와 `graph_explore`의 ID 기반 조회에도 workspace 필터를 적용한다. 종전의 ID만 지정한 조회와 호환되지 않을 수 있다. `default_workspace` 없는 키가 `workspace="proj"`에 저장한 파편의 이력은 `{ "id": "fragment-id", "workspace": "proj" }`로 조회해야 한다(`graph_explore`는 `id` 대신 `startId`). master는 `allWorkspaces=true`로 workspace 필터만 제거할 수 있으며 agent·key-group 범위는 유지된다.
- `memory://stats`와 `memory://topics`는 현재 유효한(`valid_to IS NULL`) `default` agent 파편을 해당 리소스의 key/workspace 범위에서 집계한다. 리소스에는 peer 범위를 지정하는 통로가 없어 master도 이 리소스로 전체 agent 집계를 얻을 수 없다.
- `search_traces`와 `reconstruct_history`에도 agent 필터를 적용한다. `agentId` 생략은 `default` 범위이므로 기존 관리 호출의 결과가 줄어들 수 있다. master는 특정 `agentId` 또는 `includePeerAgents=true`를 명시할 수 있다.
- `searchBySource`를 사용하는 session-context와 learning 파편은 자기 키뿐 아니라 같은 키 그룹의 파편도 조회한다. 다른 읽기 경로와 같은 그룹 공유 계약이며 agent/workspace 제한은 유지된다.
- 검색·캐시·그래프·컨텍스트의 기존 주 점수 의미는 유지하면서 동점 결과를 `created_at DESC, id ASC`로 결정적으로 정렬한다. 기존 내림차순 인덱스와 offset cursor 계약은 유지하며, ANN 검색은 인덱스가 고른 후보 집합 안에서만 동점을 정렬한다.
- context anchor 기본 상한을 10개에서 20개로 변경한다. effective workspace에 기본 10개를 예약하면서도 나머지 10개를 잔여 workspace/global 통합 순위에 남기기 위한 의도적인 주입량 변경이다. Anchor는 `tokenBudget` 절삭 대상이 아니므로 최악 주입량이 종전의 2배가 될 수 있으며, 기존 주입량이 필요한 배포는 `MEMENTO_CONTEXT_ANCHOR_LIMIT=10`으로 유지할 수 있다. Reserve를 따로 지정하지 않으면 total/2를 내림한 값(최대 10)으로 유도해 total만 낮춘 기존 배포의 기동 실패와 workspace 예약분의 자동 독점을 피한다.
- `recall.isAnchor`의 true/false/미지정 계약을 캐시·그래프·링크·케이스 확장까지 일관되게 적용한다. 검색 진입점과 링크 조회의 null도 미지정으로 정규화한다. case event 타임라인은 source 파편의 현재 앵커 상태와 분리해 과거 이력을 보존한다. `caseMode.fragment_count`는 키 그룹·workspace·유효 상태·앵커 필터를 적용한 대표 후보 수로 정의한다.
- API 키로 `caseMode`를 호출하면 대표 파편과 이벤트를 현재 키 그룹 범위로 제한한다. master가 기록해 `key_id IS NULL`인 이벤트는 API 키 응답에서 제외되며, master 호출은 종전처럼 전체 이벤트를 조회한다.
- `context`는 fragment ID 중복을 제거하고 Anchor/Core/Learning/Working의 최소 슬롯을 보장한 뒤, flat·structured·주입 텍스트·순위 목록에 같은 선택 집합과 토큰 통계를 사용한다. 최소 보장 슬롯 때문에 `tokenBudget`은 soft target으로 동작할 수 있다.

### Security

- 기억 조회가 workspace와 key default를 모두 생략한 경우 이제 전역(`workspace IS NULL`) 파편만 조회한다. 전체 workspace 조회는 master가 `allWorkspaces=true`를 명시한 경우에만 허용하며, 일반 API key 요청은 권한 오류로 거부한다. recall/context의 anchor/core/learning/working memory와 L1~L3·graph·linked hydration뿐 아니라 reconstruct_history/search_traces에도 같은 계약을 적용한다.
- `context`의 anchor/core/learning/Working Memory와 recall의 source/linked/graph/semantic hydration에 동일한 agent 범위를 적용한다. `agentId` 생략은 `default` 공유 기억만, 지정 시 해당 agent와 `default`만 반환한다.
- `includePeerAgents=true`는 master key 전용으로 제한한다. 일반 API key 요청은 권한 오류로 거부하며 key-group/workspace 경계는 완화하지 않는다.
- API key에는 아직 non-default agent identity 바인딩이 없다. 이번 전환 릴리즈는 `MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE=true`를 기본으로 기존 클라이언트의 non-default `agentId` 주장을 허용하고, 실제 완화 경로 사용에 경고 로그와 `mcp_legacy_unbound_agent_scope_total` 계수기를 남긴다. `false`를 명시하면 일반 API key는 생략/`default`만 허용한다. `includePeerAgents`는 설정과 무관하게 master 전용이다.
- transport session context가 없는 직접 `tools/call` dispatch와 body의 내부 권한 필드 위조를 fail-closed로 거부한다.
- migration-047은 version/case-event scope 컬럼을 nullable로만 추가한다. 구버전 writer와의 롤링 호환을 위해 `NOT NULL` 제약과 대량 backfill을 migration 트랜잭션에 포함하지 않는다.
- agent scope snapshot 진단은 `anchor-scope --backfill-snapshots`로 제공한다. source가 남은 legacy snapshot만 짧은 배치로 복구하며, source가 없거나 삭제된 행은 NULL 격리 상태로 남고 peer 조회에서도 제외된다. 완료 판정과 출력은 `sourceMissing`/`sourceDeleted` 잔량을 함께 드러내어 복구 가능한 행 처리와 격리 데이터 잔존을 구분한다.
- 일반 API key에서 `memory_stats`를 포함한 master 전용 도구는 tools/list와 OpenAPI 모두에서 노출하지 않는다. 기존 read 권한 키의 도구 목록에서 `memory_stats`가 제거된다.
- 기존 데이터는 `anchor-scope --include-non-anchors`로 inventory한 뒤 명시적으로 공유 분류된 항목만 `default`로 이관한다. 정규화는 파편과 해당 `fragment_versions.agent_id`를 같은 트랜잭션에서 옮겨 변경 이력의 가시성을 유지한다. 기본 활성인 legacy 호환 모드는 같은 key 내부 agent 인증을 보장하지 않으므로 사용 계수를 관찰하고 클라이언트 이관 후 명시적으로 `false`로 전환한다. 다음 부 버전의 기본 차단 전환은 사용 계수가 0인지 확인한 뒤 판단한다.
- 인과 체인 링크는 양 끝 파편이 모두 요청의 agent/key/effective-workspace 범위 안에 있을 때만 반환한다. workspace 생략 시 전역(NULL), 지정 시 해당 workspace와 전역, master의 `allWorkspaces=true`일 때만 전체 workspace를 허용한다.
- 런타임 의존성 감사 게이트를 `audit-ci`로 옮기고 예외를 `audit-ci.jsonc`의 allowlist에 사유와 함께 명시한다. moderate 이상 차단 기준은 그대로이며, 상류에 패치 판이 없어 올릴 데가 없는 권고만 예외로 둔다. 현재 예외는 `GHSA-vwc7-r8mq-g2x9`(adm-zip) 한 건으로, `@huggingface/transformers` -> `onnxruntime-node` 경로의 postinstall 아카이브 해제에서만 쓰이고 런타임 경로에는 없다.
- `sharp` override를 `^0.35.4`로 올린다.

### 업그레이드 주의

- 업그레이드 전에 열린 세션은 재연결하여 `initialize`를 다시 수행해야 한다. `isMaster` 없는 구 세션이 bearer 인증정보 없이 재사용되면 재앵커링할 수 없어 도구 호출이 `-32001`로 실패한다.
- migration-047은 `fragment_versions`와 `case_events`의 legacy snapshot을 자동으로 채우지 않는다. `migrate`의 잔량 경고를 확인하고 구 writer 종료 후 `anchor-scope --backfill-snapshots --execute --approve-backfill`을 수동 실행한다. 그 전에는 NULL snapshot 이력·이벤트가 읽기에서 제외되어 `fragment_history.versions`가 비어 보일 수 있다.
- migration-048을 적용하지 않고 이 버전을 기동하면 `case_closed` 이벤트 기록은 종전처럼 경고만 남기고 무시된다. `npm run migrate` 후 재시작해야 케이스 종결 이벤트가 남는다.
- snapshot 롤백은 컬럼과 backfill 결과를 삭제하며 `anchor-scope --execute` 정규화를 되돌리지 않는다. 재적용·재백필은 현재 파편의 `default`를 기록하므로 정규화 이전 agent 복원에는 별도 사전 백업이 필요하다.
- `anchor-scope` 출력은 항상 JSON이다. `--json`은 기존 호출 호환용이며 출력 형식을 바꾸지 않는다.
- `MCP_REJECT_NONAPIKEY_OAUTH=false`는 non-API-key OAuth 인증을 허용하지만 master 권한을 부여하지 않는다. 도구 호출에는 API 키 바인딩이 필요하며, 바인딩 없는 OAuth 세션은 `-32001`로 거부된다.
- snapshot backfill은 실행당 최대 1,000배치로 제한한다. 상한 도달 시 처리 건수와 함께 실패 종료하며, 이미 커밋된 배치는 유지된다. 구 writer 종료를 확인한 뒤 같은 명령으로 남은 항목을 이어서 처리할 수 있다.
- master 키로 workspace를 생략해 전체 기억을 조회하던 관리 호출은 `allWorkspaces=true`를 추가해야 한다. 명시 workspace와 API key `default_workspace`의 의미는 유지된다.
- `default_workspace`가 없는 공유 키로 저장할 때 workspace를 명시해 왔다면, `recall`과 `context`에도 같은 workspace를 명시해야 한다. 생략하면 이제 전역(`workspace IS NULL`) 범위만 조회하며, 빈 결과 힌트는 workspace를 지정한 재검색을 안내한다.
- 업그레이드 전에 Redis Working Memory에 들어간 항목은 workspace 필드가 없어 scoped/global-only context에서 안전하게 판정할 수 없으므로 제외된다. master의 `allWorkspaces=true`에서는 agent/key 메타데이터가 확인되는 항목만 조회할 수 있고, agent/key 메타데이터도 없으면 항상 제외된다. 그 밖에는 해당 WM 목록이 만료·퇴출·삭제될 때까지 남을 수 있다(명목 TTL 24시간, 쓰기 시 갱신).

### Fixed

- `amend`가 `resolutionStatus=resolved` 전환 시 남기는 `case_closed` 이벤트가 `CaseEventStore`의 허용 목록과 DB CHECK 제약 양쪽에서 거부되어 항상 기록되지 않던 문제를 고쳤다. 허용 목록은 `CASE_EVENT_TYPES`로 내보내며 migration-048과 함께 적용해야 한다.
- case mode 이벤트 조회가 nullable `source_fragment_id`를 활성 파편과 내부 조인해 source 없는 이벤트와 supersede·GC된 source의 과거 이벤트를 누락하던 회귀를 막았다. API 키 요청은 동일 case ID 충돌에 따른 교차 테넌트 노출을 막기 위해 현재 키 그룹의 이벤트만 허용하며, `key_id IS NULL`인 레거시·master 이벤트는 master 조회에서만 반환된다.
- 업그레이드 전 Redis 세션에 `isMaster` 필드가 없을 때 현재 요청의 인증과 세션 key가 일치하면 master 여부를 안전하게 재앵커링한다. 인증정보가 없거나 key가 다르면 일반 권한으로 유지한다.
- global-only 빈 결과 안내를 CLI의 table·CSV·JSON 출력에 노출하고, `topic_mismatch`가 함께 감지되더라도 workspace 재검색 안내를 유지한다.
- 한 배치에 같은 내용의 파편이 둘 이상 들어오면 `reflect`와 `batch_remember`가 통째로 실패하던 문제를 고쳤다. 다중행 삽입 전에 충돌 키가 같은 항목을 하나로 접고, 접힌 항목에도 대표와 같은 파편 식별자를 돌려준다. 접는 규칙은 항목을 하나씩 넣었을 때와 결과가 같도록 importance는 최대값, is_anchor는 논리합, 나머지 열은 첫 항목 값을 따른다.

## [5.9.0] - 2026-08-29

회상 품질 회귀의 원인을 규명해 되돌리고, 인증과 격리의 기본값을 안전한 쪽으로
옮기며, 구조를 정리한 마이너 릴리즈.

### 업그레이드 주의

- `MEMENTO_ACCESS_KEY`를 설정하지 않으면 서버가 기동하지 않고 종료 코드 78로 멈춘다. 인증 없이 운용하려면 `MEMENTO_AUTH_DISABLED=true`를 함께 지정해야 한다. 종전에는 키가 없으면 모든 요청이 master 권한으로 통과했다.
- in-process 교차 인코더 리랭커가 기본 비활성으로 바뀌었다. 기본 모델이 영어 전용이라 한국어 코퍼스에서 순손실이었다. 켜려면 `MEMENTO_RERANKER_ENABLED=true`를 지정한다. `RERANKER_URL`로 붙인 외부 리랭커는 영향을 받지 않는다.
- 요청 수신 상한이 60초, 사용자 요청 경로의 질의 시간 상한이 30초로 기본 설정된다. 종전에는 둘 다 무제한이었다. `REQUEST_TIMEOUT_MS`와 `DB_STATEMENT_TIMEOUT_MS`로 조정한다.
- `migration-045`가 `fragments`와 `fragment_links`에 행 수준 보안을 켜고 정책을 건다. 애플리케이션이 표 소유자인 배포에서는 동작이 바뀌지 않는다. 실제 방어선으로 세우는 절차는 `docs/operations/row-level-security.md`에 있다.
- 개발용 단위시험은 Node.js 24를 요구한다. 서버 실행은 종전대로 Node.js 20 이상에서 동작한다.

### Security

- 인증 키 미설정 시 모든 요청을 master 권한으로 통과시키던 결함을 제거했다. 키 부재 처리를 단일 정책 함수로 모으고, 구성이 어긋나면 기동 자체를 중단한다.
- workspace 허가 조회 실패를 무제한 허용과 구분한다. 종전에는 조회에 실패하면 제한 없음으로 처리해 데이터베이스가 흔들릴 때마다 격리가 풀렸다.
- 참조되지 않는 `@modelcontextprotocol/sdk` 의존성을 제거해 전이 취약점을 없앴다.
- 갱신 확인이 다른 프로젝트의 npm 패키지를 가리키던 문제를 고쳤다.

### Added
- `fragments`와 `fragment_links` 행 수준 보안 정책. `app.current_key_id` 세션 변수로 키 축 격리를 표현한다.
- 취약점 신고 절차(`SECURITY.md`), CodeQL 정적 분석, Dependabot 의존성 갱신, CI 의존성 감사 단계.
- 통합시험이 CI에서 실행된다. 외부 서비스 없이 도는 것을 전제로 작성돼 있으므로 실제로 그런지 확인한다.
- Node 20·22·24 런타임 기동 검증 행렬.

### Changed
- in-process 리랭커를 기본 비활성으로 바꿨다. 절제 실험 결과 격리 모드 Recall@5가 67퍼센트에서 85퍼센트로, 코퍼스 모드 Recall@1이 74퍼센트에서 85퍼센트로 올랐고 p50 지연은 561ms에서 126ms로 줄었다. 원인은 기본 모델이 영어 MS MARCO 전용이라 한국어 질의에서 상류 벡터 순위를 다시 쓰며 손해를 낸 것이다. 상위 30건 중 15건만 남기는 절단이라 하류 보정으로 복구되지 않는다.
- 배포물을 런타임 필수 자산으로 한정한다. 8.37MB에서 1.82MB로 줄었다.
- 빈 데이터베이스에서 `npm run migrate` 한 번으로 기반 스키마와 마이그레이션이 모두 적용된다. 종전에는 첫 마이그레이션이 기존 표를 전제해 즉시 실패했다.
- 미사용 변수 경고를 정리하고 규칙을 실패로 승격했다.

### 구조 정리

기능과 응답 표면은 바꾸지 않았다. 회귀 판정은 오프라인 계측으로 했다.

- 키 격리 조건을 SQL로 직접 쓰던 지점을 이름 붙은 생성기 호출로 모았다. 빈 배열을 격리 해제로 다루던 위험을 함께 제거했다.
- 워커 네 종의 폴링·백오프·종료 배수를 공통 기반으로 옮기고 레지스트리로 등록한다. 워커를 추가할 때 종료 경로를 함께 고쳐야 하는 결합이 사라졌다.
- 500줄이 넘던 함수 다섯을 분해했다. 최대 함수 길이가 96줄이다.
- 스키마 이름 선언 36곳과 할당량 회계 질의 6곳을 각각 한곳으로 모았다.
- 설정 모듈 참조 경로를 정리했다.
- 도구 정의, 응답 키 집합, 관리 경로, CLI 표면을 스냅샷으로 고정해 표면 변경이 시험으로 잡히게 했다.

### 의존성

- `openai` 7, `dotenv` 17, `ioredis` 6, `@huggingface/transformers` 4, `eslint` 10으로 상향했다.
- `@huggingface/transformers` 4가 구 `onnxruntime-node`를 통해 끌어오던 `adm-zip` 취약점을 override로 차단했다.
- 참조되지 않는 `@modelcontextprotocol/sdk`를 제거했다.

### Fixed
- 단위시험 간헐 실패 두 건의 원인을 제거했다. 응답 형태 스냅샷이 확률 표집을 막지 않았고, reflect 시험이 fire-and-forget 작업을 배수하지 않았다.
- 벤치마크 하네스가 적재 전에 같은 격리 스코프의 잔여 파편을 회수한다. 실행이 중간에 종료되면 정리 블록이 실행되지 않아 적재분이 남고, 그 상태로 다음 실행이 적재하면 이전 파편이 방해 요소로 섞여 측정이 오염됐다.
- 벤치마크 정리 단계가 삭제 건수를 항상 0으로 보고하던 문제 수정. `deleteByAgent`가 rowCount 숫자를 반환하는데 객체로 다뤘다.

## [5.8.0] - 2026-08-28

회상 품질을 정량 계측하고, 질의 의도에 따라 검색 비중을 전환하며, 저장 시점에 회상용 역질의를 색인하는 마이너 릴리즈.

### 업그레이드 주의

- 질의 의도 프로파일이 기본 활성이다. 개념·원인·절차 질의의 시맨틱 임계값이 기본값보다 0.20 낮게 적용되어 후보 진입 폭이 넓어진다. 기존 동작을 유지하려면 `MEMENTO_QUERY_PROFILE_ENABLED=false`를 설정한다.
- 합성 역질의 생성은 기본 비활성이다. 파편당 LLM 1회와 임베딩 2~3회가 추가되므로 `MEMENTO_SYNTHETIC_QUERY_ENABLED=true`로 명시적으로 켜야 동작한다.
- `migration-043`이 `fragment_synthetic_query` 표를 새로 만든다. 기존 표와 컬럼은 변경되지 않는다.

### Added
- `benchmark` 서브명령: 100문항 골드셋(`tests/fixtures/recall-goldset.jsonl`)의 (저장문, 패러프레이즈 질의) 쌍으로 Recall@k / MRR / 지연을 산출한다. 격리 키 스코프에 적재 후 회수하며 `--baseline` 비교에서 회귀 감지 시 종료 코드 2를 반환한다. `--repeat`는 한 번 적재 후 평가만 반복해 중앙값과 회차 간 편차를 보고한다.
- 질의 의도별 검색 프로파일(`queryProfiles`): 질의를 `EXACT_SYMBOL` / `CONCEPT_INTENT` / `HYBRID`로 분류해 RRF 레이어 가중, 시맨틱 임계값, 형태소 프로브 채택 조건, 최종 재정렬 lexical 가중치를 함께 전환한다. `MEMENTO_QUERY_PROFILE_ENABLED=false`로 비활성화할 수 있다.
- `recall(includeContext=true)` 응답에 `stitched_context` 추가: 같은 세션의 전후 30분 파편과 인과 링크(`caused_by`/`resolved_by`/`contradicts`/`part_of`)를 하나의 서사 구조로 묶어 반환한다. 조합할 재료가 있는 상위 3건에 한정하며 응답 토큰 예산의 40%를 넘으면 축약한다.
- 합성 역질의 증강(`syntheticQuery`): 파편 저장 시 회상 시점에 던져질 만한 질문을 기존 LLM 체인으로 생성해 `fragment_synthetic_query`(migration-043)에 보조 벡터로 색인하고, 검색 시 본문 벡터 조회와 병렬로 조회해 표기 불일치로 놓친 파편을 회수한다. 생성은 `MEMENTO_SYNTHETIC_QUERY_ENABLED`, 검색 반영은 `MEMENTO_SYNTHETIC_QUERY_SEARCH`로 각각 끌 수 있다. 대상은 기본적으로 importance 0.8 이상의 error/procedure/decision으로 제한하며 분당 호출 상한을 둔다.
- 정리 사이클 안전 게이트(`consolidate.gate`): 시맨틱 중복 제거가 병합하기 전에 제거 대상의 변별 토큰(수치·식별자·경로·버전)이 승계자에 남는지 판정하고, 소실이 발생하면 해당 병합을 차단한다. 차단·통과 건수는 `memento_consolidate_gate_blocked_total`·`memento_consolidate_gate_allowed_total`로 노출된다.

### Changed
- 시맨틱 임계값이 질의 의도에 따라 조정된다. 개념·원인·절차 질의는 기본값에서 0.20을 낮춘 값을 사용하며 적용 후 0.10~0.60으로 클램프된다. 100문항 골드셋 격리 모드 Recall@5가 64%에서 86%로, 운영 코퍼스 경쟁 모드에서 50%에서 76%로 측정되었다.
- 자동완성 서브명령 목록에 `session`과 `benchmark`를 반영한다.
- LLM 체인에서 응답하지 않는 항목 3종을 제거한다. 남은 7종은 전건 응답을 확인했다.

### Documentation
- 권한 거부 시 클라이언트가 받는 응답 형태(`-32600 Internal error`)와 사유가 서버 로그에만 남는다는 사실을 API 문서에 명시한다.
- `forget`의 응답이 삭제 성공, permanent 보호, 대상 없음 세 가지로 갈리며 세 번째만 `isError`가 뒤집힌다는 점을 문서화한다.
- 정리 사이클의 수동 실행 절차와 운영 실측 소요(약 1만 3천 파편에서 7분)를 운영 문서에 추가한다.

### Fixed
- `remember` 후처리의 평가 큐 적재를 예외 격리한다. 이전에는 Redis 장애가 `remember` 응답 오류로 전파되어 파편이 저장된 상태에서 클라이언트 재시도가 중복 저장을 유발할 수 있었다.
- 링크 관계 강등 방지: 같은 파편 쌍에 자동 생성 관계(`related`/`co_retrieved`/`temporal`)가 나중에 기록되어도 기존의 명시적 인과 관계(`caused_by`/`resolved_by`/`contradicts`/`part_of`)를 덮어쓰지 않는다. 이전에는 remember 직후의 자동 링크 생성이 사용자가 지정한 인과 관계를 되돌렸다.
- 시간·인과 맥락 조회 경로를 전용 로더로 분리한다. 범용 링크 로더는 관계 종류와 무관하게 weight 상위 3건만 반환해 자동 생성 링크가 인과 링크를 밀어냈고, 세션 이웃 조회는 절삭될 수 있는 `source` 문자열 대신 `session_id` 컬럼을 사용한다.

## [5.7.0] - 2026-08-16

workspace 스코프 체계와 세션 세그먼트를 도입한 마이너 릴리즈.

### Added
- workspace 기입 출처 추적: 파편에 `workspace_source`(explicit/key_default/inferred/unscoped)를 기록한다 (migration-040).
- reflect 그룹 영속화: 세션 종합을 workspace → case → topic 경계로 그룹핑해 그룹별 파편·에피소드를 생성하고 각 산물에 workspace를 기록한다. Working Memory는 종합에 사용한 항목만 소거한다.
- 세션 세그먼트: 전송계층 세션이 유휴 45분 또는 수명 12시간을 넘기면 파생 ID(`{원본}#{seq}`)로 회전하며, 회전 시 직전 세그먼트를 자동 reflect한다. `MEMENTO_SESSION_SEGMENT=false`로 비활성화할 수 있다.
- workspace 랭킹 감쇠: 검색 scope에 workspace를 지정하면 불일치·전역(NULL) 파편의 랭킹 점수에 감쇠 배율(기본 0.7)을 적용한다. recall과 context 주입 경로 공통.
- workspace 검증: `fragmentHasWorkspace` 정책 경고와 API 키별 `allowed_workspaces` 허가 집합(migration-042)을 추가한다. 기본은 경고만이며 `MEMENTO_WORKSPACE_GATE=true`로 차단 전환.
- 비파괴 workspace 추론 백필 스크립트(`scripts/backfill-workspace-inference.js`): 추론 결과를 `workspace_inferred`·`inference_confidence`·`backfill_batch_id`(migration-041)에만 기록한다. dryRun 기본.
- memory_stats에 workspace 분포·키별 기입률·세션당 파편 분포(`stats.workspaces`)를 노출한다.
- get_skill_guide에 `workspace` 섹션을 추가하고 SKILL.md의 workspace 기입 규칙을 필수로 격상한다.

### Changed
- 에피소드 `preceded_by` 체인을 workspace(부재 시 topic) 스코프 내로 한정하고, 최근 milestone 조회를 인메모리 캐시에서 DB 기반으로 전환한다.
- 품질 평가 rationale을 keywords 배열 대신 전용 컬럼 `quality_rationale`에 저장한다 (migration-040).
- ProactiveRecall 키워드 중첩 판정에서 불용어·2자 미만 토큰을 제외하고, temporal 자동 링크에 workspace 일치 조건을 추가한다.

### Fixed
- `memory://active-session` 리소스가 세션 활동 로그를 반환하도록 세션 컨텍스트 주입과 조회 경로를 정정한다.

## [5.6.2] - 2026-08-13

임베딩 차원 마이그레이션 판정 결함(#54)과 운영 와치독 재시작 폭풍을 정비한 패치.

### Fixed
- 임베딩 차원 마이그레이션 스킵 판정을 (타입, 선언 차원) 쌍 비교로 교체한다 (#54). pgvector는 `vector(1536)`·`vector(384)`를 모두 `udt_name='vector'`로 보고하므로 타입 이름 단독 비교가 실제 차원 변경을 스킵했고, transformers 384차원 전환 환경에서 임베딩 쓰기 전량 실패·시맨틱 검색 무력화로 이어졌다. 선언 차원은 `pg_attribute.atttypmod`에서 읽으며 무차원 선언(-1)도 변환 대상으로 판정한다.
- 기동 게이트(check-embedding-consistency)가 임베딩 데이터 전량 NULL 상태의 선언 차원 불일치를 통과시키던 공백을 막는다. 행 표본 검사 전에 선언 차원 검사를 수행해, 불일치 상태로 서버가 기동해 NULL을 양산하기 전에 차단한다.
- 와치독 스크립트에 기동 유예 120초를 도입한다. 유예 없이는 부팅(모델 로드 등)이 헬스체크 주기를 넘는 순간 매분 강제 재시작이 반복되는 재시작 폭풍이 된다.

### Added
- 차원 마이그레이션 스크립트에 `--dry-run`(변환 대상 미리보기), 테이블별 트랜잭션(중간 실패 시 롤백으로 "임베딩 전량 NULL + 인덱스 없음" 중간 상태 방지), 변환 후 검증 출력(NULL 수·`pg_index.indisvalid`)을 추가한다. halfvec 목표 시 실행 경로 호환 미검증 경고를 출력한다.
- (타입, 차원) 판정 로직을 `lib/memory/embedding/column-spec.js`로 분리해 마이그레이션 스크립트와 기동 게이트가 공유한다.

### Changed
- 마이그레이션의 HNSW 인덱스 재생성 파라미터를 기본 스키마와 동일한 `ef_construction=128`로 정합한다(기존 64는 재생성 시 검색 품질 회귀 요인).

## [5.6.1] - 2026-08-12

운영 인스턴스 주간 텔레메트리(recall 무관 피드백 27건 중 topic_mismatch 17건)와 열린 이슈 2건(#51, #52)을 반영한 검색 정합 패치.

### Fixed
- recall 명시 topic/type 필터가 L1 유래 후보에서 소실되던 경로 2곳을 차단한다 (#51). topic/type 인덱스가 0건이면 L1이 공집합을 반환하고(0건 집합이 교집합에서 누락되어 keyword 집합 단독이 교집합 행세하던 결함), L1 미스분 ID 보충 조회 결과에 SearchScope(topic/type/caseId/phase/affect)와 timeRange를 정합 적용한다. 오기 topic은 이제 0건과 함께 `topic_mismatch` 후보 힌트로 응답한다.
- RRF 병합에서 L1의 ID-only 항목이 이후 도착한 완전 파편 객체로 승격되지 않아 content 부재 필터에서 정당한 L1 hit가 탈락하던 결함을 수정한다.
- `morpheme_dict`의 embedding NULL 행이 캐시 히트로 오인되어 재계산 없이 영구 잔존하던 결함을 수정한다 (#52). NULL 행을 miss로 취급해 재계산하고, 등록 쿼리를 NULL 행 한정 조건부 UPDATE로 교체해 접근 시 치유한다. 유효 임베딩은 덮어쓰지 않아 프로바이더·차원 혼합을 방지한다.

### Added
- `scripts/backfill-morpheme-dict.js` — morpheme_dict NULL 행 일괄 재임베딩. 커서 기반 배치, `--dry-run`, 실패 형태소 격리(무한 재선택 방지), 배치 전멸 시 중단. 기존 `backfill-embeddings.js`는 fragments 전용이라 이 테이블을 다루지 않는다.
- 형태소 임베딩 등록에 프로바이더 오류 분류(인증·한도·서버·네트워크)와 지수 백오프 쿨다운(30초~10분), 동시 중복 요청 방지(inFlight)를 도입한다. 배치 1회 실패가 단건 최대 200회 호출로 증폭되던 경로를 차단한다.

### Changed
- L1 폴백 계약: 명시 조건(keywords/topic/type/text)이 있는 검색은 인덱스 0건 시 최근 접근 파편 폴백을 발동하지 않는다. 폴백은 조건 전무 조회 전용이다.

## [5.6.0] - 2026-08-06

운영 인스턴스의 최근 7일 검색 텔레메트리(무결과 mixed 검색 60건 중 51건이 topic 필터 조합)와 열린 이슈 2건(#48, #33)을 반영한다.

### Added
- recall이 topic 지정 검색에서 0건일 때 키 스코프의 유사 토픽 후보를 `_meta.hints`의 `topic_mismatch` 신호로 반환한다. 후보는 topic별 파편 수 집계를 형태소 벡터 코사인으로 랭킹해 상위 3개까지 제시하며, topic 필터 자체는 정확일치 그대로다. 후보가 없으면 기존 `no_results`로 떨어진다.
- `task_feedback`에 `outcome`(completed/partial/blocked/abandoned/unknown), `evaluator`(agent/automatic/human), `evidence`, `unmet_requirements` 필드 추가 (#48, migration-039). `overall_success`만으로는 "완수했으나 도구가 방해했다"를 표현할 수 없어 성공률 지표가 변별하지 못했다. `overall_success`는 호환을 위해 유지하고, 기존 행은 NULL(미보고)로 남겨 신규 표본과 분리한다.
- `tool_feedback`에 `irrelevance_reason`(not_stored/search_miss/scope_leak/topic_mismatch/other) 추가 (#48). 저장된 적 없는 내용을 찾은 호출과 검색이 실패한 호출을 분리 집계한다. ConsolidatorGC 피드백 리포트에 원인 분포·outcome 분포 블록이 추가되고, `memory_stats`의 evaluation에 `completed_rate`·`irrelevance` 키가 늘어난다(기존 키 불변).
- 쓰기 도구(remember/amend/forget) 성공 응답의 `_meta.hints`에 확률적 피드백 유도(`feedback_sampled`) 추가 (#48). 표본이 recall에 편중되는 문제의 완화책으로, 세션당 최대 2건·쿨다운 15분·도구별 확률(remember 0.10, amend/forget 0.25)로 제한하며 `MEMENTO_FEEDBACK_SAMPLING=false`로 끌 수 있다. 유도된 피드백은 `trigger_type='sampled'`로 저장되어 자발 표본과 분리 관측된다.
- 분할 자식 품질 게이트 2종 (#33). 부모 원문의 주어 앵커(고유명사·코드 식별자·라틴+한글 혼합 토큰)가 자식 본문에 하나도 남지 않으면 reject(`subject_loss`), 부모에 없는 시제·서법 표지(예정/의도/추정/당위 4패밀리)를 자식이 새로 도입하면 reject(`modality_drift`). 완료 사실이 미래 계획으로 바뀌거나 주어를 잃은 조각이 독립 파편이 되는 경로를 차단한다. `MEMENTO_SPLIT_SUBJECT_GATE`/`MEMENTO_SPLIT_MODALITY_GATE`(기본 활성)로 토글하며, 앵커 미추출 시 게이트를 적용하지 않는다. `memento_consolidate_split_skipped_total`에 두 reason 라벨이 추가된다(자식 단위 집계).

### Changed
- topic 정확일치 필터가 0건을 반환한 검색을 SearchParamAdaptor의 minSimilarity 학습 표본에서 제외한다. topic 오기가 반복되면 원인과 무관한 시맨틱 임계값이 하향 학습되던 경로를 차단한다.
- remember·recall의 topic 값에 trim을 적용한다. 소문자화는 기존 저장 topic과의 불일치를 만들므로 도입하지 않는다.

### 배포 주의
- migration-039를 적용하지 않은 DB에서 `tool_feedback` 저장이 실패한다. 서비스 재시작 전 마이그레이션을 선행한다.

## [5.5.0] - 2026-08-02

운영 인스턴스의 최근 15일 피드백을 분석해 도출한 결함 4건을 수정한다. 모두 격리 DB에서 실제 코드 경로로 재현을 확인한 뒤 조치했다.

### Fixed
- `amend`가 `resolutionStatus`/`outcome`/`phase`를 받아도 반영하지 않고 `updated: true`를 반환하던 문제 수정 (#43). 세 필드가 도구 스키마와 `FragmentWriter`의 갱신 허용 필드에 모두 없어 조용히 버려졌고, `SKILL.md`와 `lib/jsonrpc.js`가 안내하는 케이스 종결 절차가 수행되지 않았다. 변경 전 상태는 `fragment_versions`에 UPDATE와 동일 트랜잭션으로 기록하며(migration-038), `resolved` 전환 시 `case_closed` 이벤트를 남긴다.
- 반영 가능한 필드가 하나도 없는 `amend` 호출이 성공으로 보고되던 문제 수정 (#43). `updated: false`와 `unsupportedFields`를 반환한다.
- 만료(`valid_to` 설정) 파편 `amend`가 미존재 id와 동일한 오류를 반환하던 문제 수정 (#43). 만료 파편은 이력이므로 수정 불가 정책을 유지하되 `validTo`와 함께 구분되는 오류를 반환한다.
- `type`/`topic` 필터가 L1/L2에만 적용되어, `timeRange` 지정 시 시간창 레이어가 타입 무관 파편을 수집하고 RRF에서 2배 가중을 받아 상위를 점령하던 문제 수정 (#44). `SearchScope`에 두 필드를 추가하고 `searchByTimeRange`·`searchBySemantic`에 전달한다. 격리 DB 실측 기준 `type=decision` 지정 시 반환 8건(불일치 6건)에서 2건(불일치 0건)으로 변경.
- 사용자가 `keywords`를 지정하면 본문 추출이 수행되지 않아 본문에만 등장하는 코드 식별자가 색인되지 않던 문제 수정 (#45). 지정 키워드를 앞에 두고 중복 제거 후 최대 10개까지 추출 결과를 병합한다. 운영 데이터 기준 본문에 식별자가 있는 파편 3,032건 중 1,265건이 대상이었다.
- `morphemeIndex`의 `minSimilarity`·`fallbackThreshold`·`fallbackLimit`이 검색 경로에서 소비되지 않던 문제 수정 (#46). 형태소 프로브가 `semanticSearch.minSimilarity`(0.4)를 재사용해, 문장 임베딩보다 코사인이 낮은 형태소 평균 벡터가 사실상 전량 탈락했다. 전용 임계값 0.15를 적용하고 기본 결과가 `fallbackThreshold` 이하일 때만 `fallbackLimit`까지 채택한다.

### Changed
- `FragmentReader.searchBySemantic`이 위치 인자 대신 옵션 객체를 받는다 (#44). 필터가 12종을 넘어 순서 오류 위험이 커졌다.
- `scripts/backfill-split-keywords.js`, `scripts/backfill-body-keywords.js`로 기존 파편을 소급 처리할 수 있다. 둘 다 dryRun 기본.

## [5.4.1] - 2026-08-02

### Security
- 의존성 취약점 9건 해소. `npm audit` 기준 잔여 0건.
  - `fast-uri` 3.1.2 → 3.1.5 (host confusion 2건: GHSA-v2hh-gcrm-f6hx, GHSA-4c8g-83qw-93j6). `@modelcontextprotocol/sdk` → `ajv` 경유 전이 의존성이다.
  - `sharp` 0.34.5 → 0.35.3 (libvips 상속 취약점 4건: GHSA-f88m-g3jw-g9cj). `@huggingface/transformers`의 선언 범위(`^0.34.1`) 밖이라 override로 강제하며, 로컬 임베딩 통합 테스트로 호환을 확인했다.
  - `brace-expansion` 1.1.14 → 1.1.18 (DoS 2건: GHSA-3jxr-9vmj-r5cp, GHSA-mh99-v99m-4gvg).
  - `@hono/node-server` 1.19.14 → 2.0.12 (Windows 경로 순회: GHSA-frvp-7c67-39w9).
  - `mongoose` 9.6.2 → 9.9.1 (프로토타입 오염: GHSA-664h-wqgq-64gw).
  - `tar` 7.5.20 → 7.5.22 (스택 오버플로 DoS: GHSA-r292-9mhp-454m).
  - `body-parser` 2.2.2 → 2.3.0 (limit 무력화 DoS: GHSA-v422-hmwv-36x6).

### Changed
- `@modelcontextprotocol/sdk` `^1.27.1` → `^1.30.0`. 1.30.0이 `@hono/node-server` 2.x를 지원 범위에 포함한다.
- `docs/INSTALL.md`의 `CONSOLIDATE_INTERVAL_MS` 기본값 표기를 실제 값(21600000 = 6시간)으로 정정.

## [5.4.0] - 2026-08-02

### Fixed
- `splitLongFragments`가 생성한 자식 파편이 `keywords`를 빈 배열로 저장해 키워드 배열 교집합(`keywords && $1`)을 사용하는 검색 경로에서 조회되지 않던 문제 수정 (#32). 자식 본문에서 `FragmentFactory.extractKeywords` 결과를 추출해 저장한다. 기존 파편은 `scripts/backfill-split-keywords.js`로 소급 처리한다(dryRun 기본, `--execute`로 반영).
- 분할된 원본 파편이 물리 삭제될 수 있던 문제 수정 (#33). `deleteExpired`의 utility 분기에는 `valid_to` 조건도 링크 보호도 없는데 분할은 원본을 `valid_to` 설정과 함께 importance 하향·`cold` 강등 처리하므로 anchor/permanent 보호가 적용되지 않았다. 자식이 남아 있는 원본을 삭제 후보에서 제외한다.
- E2E `group-key-isolation` 스위트가 `api_keys`에 없는 key_id로 파편을 저장해 외래키 위반으로 실패하던 문제 수정. 시드 키를 선삽입하고 teardown에서 시드 파편을 물리 삭제해 재실행 가능성을 확보했다.
- `lib/memory/memory-schema.sql`이 `content_hash` 전역 UNIQUE 인덱스를 생성해, migration-031이 도입한 키별 partial unique index(`uq_frag_hash_master`, `uq_frag_hash_per_key`)와 상충하던 문제 수정. 스키마 파일을 재적용할 때 키별 유일성이 전역 유일성으로 되돌아갔다.

### Added
- 분할 앵커 커버리지 게이트. 분할은 원문을 자르지 않고 LLM이 다시 쓰므로 명제 하나가 통째로 누락될 수 있는데, 기존에는 자식 수가 `minItems`만 넘으면 원본을 대체했다. 자식 저장 직전에 원문의 수치 앵커(날짜·금액·비율·측정값)가 자식 합집합에 남아 있는지 대조하고, 빠진 것이 있으면 원본을 유지한 채 중단한다. 날짜 `2026-07-15`는 `2026`/`07`/`15`로, 범위 `75~85`는 `75`/`85`로 분해 비교하므로 표기 변형은 통과한다.
- `memento_consolidate_split_skipped_total`에 `anchor_loss` reason 라벨 추가.
- `scripts/backfill-split-keywords.js`.

### Changed
- Antigravity CLI provider(`agy-cli`) 추가. `LLM_PRIMARY`/`LLM_FALLBACKS`에서 선택 가능하며 `--print --mode plan --sandbox`로 실행되어 파일 수정과 도구 승인을 하지 않는다.

## [5.3.1] - 2026-07-27

### Fixed
- keywords-only recall에서 시맨틱 보조(L3kw) 결과가 정확 키워드 일치 파편을 랭킹에서 밀어내거나 tokenBudget 절단으로 소실시킬 수 있던 문제 수정 (#30). 정확 일치 파편에 절단 이전 랭킹 가산(`ranking.exactKeywordBoost`, 기본 0.35)을 적용하고, 절단을 슬롯 보장 방식(정확 일치 예산 50% 선점, 시맨틱 보조 25% 몫 보장, 잔여 경쟁)으로 확장했다. text/mixed 쿼리의 절단 동작은 변경 없다.
- explanations의 `semantic_similarity` 사유가 `L3kw` 세그먼트 회수 파편에도 부여된다.

### Changed
- L3kw 보조 질의를 정규화(소문자·중복 제거·정렬, contextText 제외)해 임베딩 캐시 적중률을 높이고, 이 경로의 형태소 보조 검색을 생략한다. 실측 기준 L3kw 발동 지연 p50이 약 2.5초에서 0.5~1.1초로 감소.
- L3kw 실행 상한 도입: `MEMENTO_KEYWORD_FALLBACK_TIMEOUT_MS`(기본 1500ms, 100~60000 클램프). 초과 시 보조 없이 즉시 반환하며 searchPath에 `L3kw:timeout`을 남긴다.

## [5.3.0] - 2026-07-26

### Added
- text 없는 keywords-only recall에 L3 시맨틱 보조 경로. keywords(+contextText) 합성 텍스트 임베딩이 L2와 병렬 수행되어 저장 keywords 배열에 없는 용어도 content 기반으로 회수된다. searchPath에 `L3kw:N` 세그먼트가 남으며 `semanticSearch.keywordFallback`(env `MEMENTO_KEYWORD_SEMANTIC_FALLBACK=false`)로 비활성화할 수 있다.
- `reflect`에 `workspace` 파라미터 노출. 생성되는 모든 reflect 파편에 적용되며, 미지정 시 API 키의 default_workspace → 전역(NULL) 순으로 폴백한다.
### Fixed
- 서버 재기동 후 Redis에서 복원된 세션이 이전 협상값(negotiatedVersion)을 그대로 되살려 이후 모든 요청이 400으로 거부되던 문제 수정. 협상값과 헤더가 달라도 지원 목록에 있는 값이면 헤더 값으로 재앵커링해 통과시키며(`mcp_protocol_version_reanchored_total` 카운터로 관측), 미지원 버전에 대한 400 거부는 유지된다. initialize 시 협상값을 Redis에 즉시 영속한다. (#26)

### Changed
- `batch_remember`의 fragments가 JSON 인코딩 문자열로 전달된 경우 원인을 명시하는 별도 오류 메시지를 반환한다.
- JSON body 파싱 실패(-32700) 응답 message에 파서 위치 정보를 보존한다. 대량 배열 요청에서 손상 지점을 특정할 수 있다.
- search_events의 `l3_count`가 keywords 폴백 보조 세그먼트(`L3kw:N`)도 집계한다.

## [5.2.3] - 2026-07-16

### Changed
- `semanticSearch.minSimilarity` 기본값 0.5→0.4. 12쿼리 골드셋 실측에서 상위5 유용 결과 수가 최대인 지점으로, 어휘 중첩이 낮은 회상형 질의의 무응답을 줄인다(0.35는 노이즈 유입이 이득을 상쇄해 기각). SearchParamAdaptor 기존 학습 행도 0.4 상한으로 동기화됐다.

## [5.2.2] - 2026-07-16

### Fixed
- text/mixed recall의 RRF importance 컷오프가 기준값 미지정 시 모든 후보를 탈락시키던 문제 수정. 기준 미지정 시 no-op으로 동작하며, `rrfSearch.candidateMinImportance`(기본 0.1)를 정책값으로 명시한다.
- `extractKeywords`가 한글 토큰의 조사 접미를 제거하고, 카멜/스네이크 케이스 코드 식별자를 소문자화 없이 원형 보존한다.

### Added
- morpheme_indexed 백필 잡: 5분 주기로 미인덱싱 파편을 배치(기본 500) 처리해 형태소 L3 커버리지를 회복한다. embedding-consistency 경고에 백필 잡 상태가 병기된다.
- 마이그레이션 스크립트 3종(dryRun 기본): reflect 파편 keywords 재추출(`scripts/reextract-reflect-keywords.js`), reflect permanent TTL 강등, SearchParamAdaptor min_similarity 리셋.
- recall 품질 검증 지표 SQL과 스모크 절차 문서(`docs/operations/recall-quality-verification.md`, `scripts/recall-quality-metrics.sql`).

### Changed
- reflect decision 파편 importance 0.8→0.7, `reflectionPolicy.maxImportance` 0.3→0.55 — reflect 파편의 permanent 승격을 차단하고 정리 주기가 실제로 동작하게 한다.

## [5.2.1] - 2026-07-16

### Fixed
- `recall`의 `fields` sparse 목록이 응답에 적용되지 않던 문제 수정. 필드 선택이 응답 프로젝션에서 최종 적용되며, 파생 키(`confidence`, `age_days`)와 `keywords`(이 경우 `includeKeywords` 없이도 포함)·`valid_to`·`affect`·`ema_activation`도 요청 시 반환된다.
- `key_id`가 `includeKeyName` 미지정 시에도 recall 응답에 포함되던 문제 수정. `key_id`·`key_name` 모두 `includeKeyName=true`일 때만 포함된다.

## [5.2.0] - 2026-07-16

### Added
- `recall`·`context`에 `includeKeyName` 파라미터: true 시 각 파편에 `key_id`·`key_name`(액세스 키 라벨)을 포함한다. 같은 키 그룹 스코프의 정보만 노출되며 기본 false. `recall`의 `fields` sparse 목록에도 `key_id`/`key_name`을 지정할 수 있다.
- 임베딩 API 호출에 per-call 절대 타임아웃(`EMBEDDING_TIMEOUT_MS`, 기본 8000ms)과 프로세스 전역 동시성 세마포어(`EMBEDDING_CONCURRENCY`/`EMBEDDING_SEM_WAIT_MS`)를 적용해 임베딩 서비스 지연이 전체 요청 큐로 전파되는 것을 차단. 세마포어 대기 초과는 `mcp_embedding_semaphore_wait_exceeded_total`로 관측 가능.
- `initialize`(무세션) 요청에 인증·DB 조회 이전 IP rate limit 선차단 추가. 차단 시 429 응답과 함께 `mcp_initialize_ip_rate_limited_total` 카운터가 증가한다.
- `batch_remember`에 배열 전체 content 총 문자수 게이트(`BATCH_REMEMBER_MAX_TOTAL_CHARS`, 기본 200,000자) 추가. 항목별 4000자 상한과 별개로 요청 전체를 사전에 거부한다.
- `QuotaChecker.check()`에 캐시 우선 판정 경로 추가: 잔여 할당량이 `QUOTA_NEAR_LIMIT_MARGIN`(기본 10)보다 크면 FOR UPDATE 트랜잭션 없이 통과하며, 이 경로는 `mcp_quota_cache_pass_total`로 관측된다. 한도 임박 시에만 기존 정밀 검사로 전환된다.
- `EmbeddingWorker`가 remember() 동기 경로에서 이미 생성된 임베딩 벡터를 캐시로 재사용하여 동일 파편에 대한 중복 임베딩 API 호출을 제거.
- 관리자 REST에 키 스코프 파편 조회·검색·통계·내보내기 엔드포인트 추가(`key_id`/`group_id` 스코프 적용).

### Changed
- 외부 reranker 3연속 실패 시 기본 정책을 in-process 전환에서 쿨다운 스킵으로 변경(`RERANKER_EXTERNAL_FALLBACK=skip`, 기본값). 쿨다운(`RERANKER_EXTERNAL_COOLDOWN_MS`, 기본 60초) 동안 external 호출을 생략하고 원점수(RRF 순서)를 유지하며, 만료 후 1건 재시도한다. `RERANKER_EXTERNAL_FALLBACK=inprocess`로 이전 동작(ONNX in-process 전환) 유지 가능.
- 관리 콘솔 메모리 뷰: 1024px 미만 화면에서 Fragment Detail이 하단 고정 시트로 표시된다. 닫기 버튼과 ESC로 닫을 수 있으며 데스크톱 레이아웃은 동일하다.
- admin API의 CORS 허용 origin을 화이트리스트 반사 방식으로 처리하고 인증 실패를 로깅한다(`ADMIN_ALLOWED_ORIGINS`).

### Fixed
- 외부 reranker의 TEI(text-embeddings-inference) 호환: 요청에 `texts` 필드를 `documents`와 함께 전송하고, `[{ index, score }]` 배열 응답을 매핑하며, 빈 바디 `/health`를 허용한다 (#22, @itismyfield 기여).
- 외부 rerank 배열 응답 처리: 빈 배열은 실패로 간주해 폴백 경로를 타고, `index` 범위와 `score` 타입이 유효한 항목만 반영한다.

## [5.0.1] - 2026-07-15

### Added
- 프로세스 전역 에러 가드(`lib/process-guards.js`): `unhandledRejection`은 로깅 후 프로세스를 유지하고, `uncaughtException`은 로깅 후 graceful shutdown을 exit code 1로 수행한다(onFatal 1회 보장, 35초 강제 종료 타이머). SIGTERM/SIGINT 경로는 기존과 동일하게 exit 0으로 종료한다.

### Changed
- 전이 의존성 lockfile 갱신 (hono 4.12.30, protobufjs 7.6.5, tar 7.5.20).

## [5.0.0] - 2026-07-14

### Changed
- 프로젝트명을 AnchorMind로 변경 (패키지명 anchormind-mcp). memento-mcp라는 이름이 다수의 동명·유사 프로젝트와 겹쳐 개명했으며, 도구명·환경 변수(MEMENTO_*)·DB 스키마·API 경로·키 형식(mmcp_) 등 런타임 계약은 모두 그대로다 (Breaking 없음).
- CLI bin에 `anchormind` 명령 추가. 기존 `memento-mcp` 명령은 별칭으로 유지.
- MCP initialize 응답의 serverInfo.name을 `anchormind-server`로 변경 (표시 메타데이터).
- admin 콘솔·로그인 화면 브랜딩과 README 로고를 AnchorMind로 교체.
- README·SKILL.md·docs 전반의 표기를 현행 코드 기준으로 정비.

## [4.10.0] - 2026-07-14

### Added
- `recall`에 `includePeerAgents` 파라미터: true 시 같은 API 키/workspace 스코프 내 다른 agentId의 파편도 검색에 포함한다(기본 false, 키·workspace 경계는 유지). L1 키워드·topic·L2 시맨틱·형태소 hydrate·시간 범위 경로에 일괄 적용.
- recall 응답 `_meta.hints`에 `contradiction_pending` 신호: 반환 파편에 미해결 contradicts 링크가 있으면 amend 정리를 권고한다. 힌트 우선순위는 no_results > contradiction_pending > stale_results > consider_context.
- `reconstruct_history` 타임라인 항목과 관리자 `/memory/graph` 노드에 `agent_id` 필드 포함 — 멀티에이전트 케이스의 기여 에이전트 식별.
- SKILL.md에 "멀티에이전트 협업" 섹션 신설(`get_skill_guide(section="collaboration")`).

## [4.9.0] - 2026-07-14

### Added
- 관리자 API `GET /memory/fragments/:id`: 파편 전문·keywords·메타·1-hop 링크를 반환하는 상세 조회. `key_id`/`group_id` 스코프를 적용하며 스코프 밖 id는 404.
- 관리자 API `GET /memory/fragments`에 `q` 파라미터: content 본문 부분 일치 검색(ILIKE, 와일드카드 이스케이프).
- `MEMENTO_CONTEXT_ANCHOR_LIMIT` 환경 변수: context 응답에 포함되는 앵커 파편 개수 설정(기본 10, 1~30 클램프). `config/memory.js contextInjection.maxAnchorFragments`.
- admin 메모리 뷰: 본문 검색 입력(Enter 실행 지원), 파편 클릭 시 상세 인스펙터(전문·keywords·링크·그래프 뷰 이동), EXPORT JSONL 다운로드 버튼, episode/relation 타입 필터.
- admin 사이드바 오프캔버스 토글: 768px 이하에서 메뉴 버튼·오버레이·ESC로 여닫는다.

### Changed
- (Breaking) `GET /export`는 `key_id` 또는 `group_id` 지정이 필요하다. 전체 반출은 `confirm=full`을 명시한 경우에만 수행한다. `group_id`·`type` 파라미터가 추가되고 `topic`은 부분 일치(ILIKE)로 동작한다.
- `GET /memory/fragments` 목록 응답에 `content`(200자 절삭)·`keywords`·`access_count` 필드가 포함된다.
- admin 메모리 뷰의 Retrieval Analytics와 Search Activity 패널이 `GET /memory/search-events` 데이터(검색량·zero-result 비율·레이턴시 분위수·경로 분포·상위 키워드)를 표시한다. 값이 없으면 `--`로 표시한다.
- structured context의 `rankedInjection`이 앵커 파편을 상단 고정으로 반환한다.
- admin 사이드바 활성 하이라이트가 뷰 전환 시 즉시 갱신된다.
- admin 콘솔 디자인 시스템 교체: JetBrains Mono 단일 폰트, 플랫 헤어라인 패널, amber 액센트 팔레트, 파편 클릭 시 목록 부분 렌더(스크롤 유지).

### Fixed
- Docker 이미지에 SKILL.md가 포함되어 컨테이너에서 `get_skill_guide`가 동작한다.

## [4.8.0] - 2026-07-04

### Added
- content 입력 길이 상한 4000자 도입: `remember`·`batch_remember` 항목·`amend`의 `content`가 이를 초과하면 JSON-RPC -32602 에러로 거부한다. 파편 유형별 저장 절삭(episode 1000자, 그 외 300자)은 그 이전 단계로 그대로 유지되며, `batch_remember`는 초과 항목만 실패 처리하고 나머지 배치는 계속 진행한다.

### Changed
- 패턴 기반 캐시 무효화(`invalidateCacheByPattern`)를 `KEYS` 대신 Redis `SCAN` 커서 순회(`COUNT 500`, 순회 상한)로 전환.
- 로컬 임베딩(transformers provider) 초기화를 모델별 싱글톤으로 단일화해 동시 중복 로딩을 방지하고, 추론을 FIFO 큐로 직렬화. 배치 임베딩(`embedBatch`)은 청크 단위 텍스트 배열을 파이프라인에 1회 추론으로 전달한다.
- 마이그레이션 SQL 파일을 `lib/memory/migrations/` 디렉토리로 이동. `npm run migrate` 동작은 변경 없음.
- `lib/memory/` 하위를 `read/`·`write/`·`consolidate/`·`link/`·`signals/`·`processors/`·`embedding/` 서브디렉토리 체계로 재배치.

## [4.7.0] - 2026-06-20

### Added
- `batch_remember` 비동기 신뢰성 처리: 백그라운드 워커가 ack·재시도(최대 3회)·dead-letter·기동 복구(RPOPLPUSH reliable queue)로 at-least-once 배치 처리를 보장한다.
- `batch_status(jobId)` 도구 추가: `batch_remember(async: true)` 결과 `jobId`로 처리 상태(queued/processing/completed/dead)를 조회하는 읽기 전용 도구.
- Deferred tool discovery 클라이언트 가이드: Codex Desktop 등 lazy 로딩 클라이언트를 위한 `instructions` 초기화 지침·SKILL.md 섹션·README 가이드를 일관되게 정비.
- 코어 도구에 MCP `title` + `annotations`(readOnlyHint/idempotentHint/openWorldHint) 메타데이터 추가. `tools/list` 응답에서 `recall`이 `remember` 바로 다음에 노출된다.

### Changed
- `batch_remember`·`memory_consolidate`가 표준 단일 JSON-RPC 응답으로 반환된다. `stream` 파라미터는 deprecated(하위 호환 유지, 동작 없음).
- 총 도구 수 17 → 20(`batch_status`, `session_rotate`, `check_update`/`apply_update` 반영).

## [4.6.0] - 2026-06-16

### Added
- 벡터 검색 HNSW 인덱스 강제 옵션·토글: `ORDER BY embedding <=> v LIMIT` 트랜잭션에 `enable_seqscan=off`·`enable_bitmapscan=off`·`hnsw.iterative_scan` 힌트를 적용해 HNSW 인덱스 경로를 강제.
- `batch_remember` 비동기(파이어앤포겟) 모드 opt-in: `async: true` 지정 시 선검증 후 Redis 큐 적재, `{async, accepted, rejected, jobId}` 즉시 반환. `BatchRememberWorker`가 본처리. 기본 `async: false`로 기존 동기 동작 불변. Redis 비활성 환경에서는 동기 폴백.
- 배치 작업 전용 연결 풀(`getBatchPool`, `application_name='memento-mcp:batch'`) 및 배치 풀 통계 메트릭 수집.

### Changed
- HNSW 인덱스 정의의 `ef_construction` 정합화, L3 형태소 보강 검색 병렬 실행, RRF 병합 후보에 importance 하한 컷오프 적용.
- reflect 항목 자기완결성 게이트 및 한글 하한 강화.
- 키 스코프 조회를 `keyScopeClause` 공용 헬퍼로 통일: `getById`·`findCaseIdBySessionTopic`·`findErrorFragmentsBySessionTopic`·`GraphLinker` 공유. `GraphLinker` 키 필터를 파라미터 바인딩·`text` 타입 정합으로 정리.
- 피드백 importance 보정 계수를 `feedbackFactor` 순수 함수로 단일화(라이브 계수 0.85/1.1/0.95 유지).
- `tools/call` 메트릭 중복 집계 제거.
- 내부 중복 정리: 요청 컨텍스트 추출·키워드 정규화·도구 감사 래퍼·검색 SELECT 상수·affect 조건·Bearer 추출·환경변수 리스트 파싱·공통 파라미터 스키마 각각 단일 위치로 통합.
- 대형 메서드 분해: `remember`·`handleMcpPost`·`buildAdminPaths`·`dispatchJsonRpc`·`ContextBuilder.build`·검색 RRF·컨솔리데이션/분해/압축.

### Fixed
- `getUnreflectedSessions`의 Redis SCAN 순회에 상한(최대 20라운드)을 두어 대용량 keyspace에서 context 응답이 지연되던 문제 해결.

## [4.5.0] - 2026-06-09

### Added
- `lib/memory/consolidate/split-gate.js`: 분할 자식 품질 게이트 순수 함수 모듈. `isAcceptableSplitChild`(최소 길이 20자·대체 문자·CJK 혼입·대명사 시작 reject)와 `clampChildImportance`(부모×0.7 상한 클램프; fact 타입은 0.4 미만 시 `null` 반환)를 export한다.
- `lib/memory/consolidate/split-metrics.js`: `memento_consolidate_split_skipped_total{reason}` Prometheus 카운터 모듈. reason 라벨: `provider_error` · `llm_error` · `low_yield` · `insert_shortfall`.
- `scripts/cleanup-legacy-split-fragments.js`: `source LIKE 'split:%'` 자식 파편 일괄 정리 스크립트.
- `lib/memory/migration-036-split-attempt-failed-at.sql`: `fragments.split_attempt_failed_at TIMESTAMPTZ NULL` 컬럼 및 partial index 추가. 분할 실패 backoff 구현의 DB 기반.
- `config/memory.js` `gc.splitChildPolicy` 블록: `maxImportance`(0.3), `orphanAgeDays`(30), `tombstonedGraceDays`(7) 키 신설.
- `config/memory.js` `fragmentSplit` 블록에 `minChildLength`(20), `excludeMetaTopics`(`["session_reflect","consolidation","reflection"]`), `failureBackoffHours`(24) 키 신설.
- `lib/config.js` `resolveSplitChainConfig(env)`: `MEMENTO_SPLIT_LLM_PRIMARY` + `MEMENTO_SPLIT_LLM_FALLBACKS` 환경변수에서 split 전용 provider 체인을 파싱한다. 미설정 시 `null` 반환 → 전역 체인 재사용.

### Changed
- `splitLongFragments` two-phase gate-then-commit: Phase 1에서 모든 자식 후보를 `isAcceptableSplitChild`·`clampChildImportance`로 검증하고, 통과 수 < `minItems`이면 DB 커밋 없이 해당 파편의 `split_attempt_failed_at`만 갱신한다. Phase 2는 통과 후보만 일괄 insert한다.
- 분할 후 원본 파편 tombstone: `valid_to = NOW()`, `importance = GREATEST(0.2, importance × 0.3)`, `ttl_tier = 'cold'`.
- 분할 후보 SELECT 쿼리에 `source NOT LIKE 'split:%'`·메타 토픽 제외·`split_attempt_failed_at < NOW() - backoffHours` 필터 추가. `buildSplitCandidateQuery` 함수로 분리.
- `FragmentGC.deleteExpired`에 split 자식 branch-2 추가: 부모가 tombstone(`valid_to IS NOT NULL`)된 split 자식을 `tombstonedGraceDays`(7일) 후 삭제.

## [4.4.0] - 2026-06-09

### Added
- `lib/memory/keyScope.js`: 키 격리 WHERE 절 생성 공용 헬퍼 `keyScopeClause`. 스칼라 키는 `IS NOT DISTINCT FROM`, 그룹 키는 `= ANY($n::text[])`로 매칭한다.

### Changed
- `graph_explore`(getRCAChain)·`search_traces`·`reconstruct_history`가 그룹 공유 키(`_groupKeyIds`) 범위의 파편을 조회하도록 키 격리 절을 적용. `LinkStore.getRCAChain`·`_queryFragmentTraces`·`HistoryReconstructor._fetchTimelineParameterized`가 `keyScopeClause`를 공유한다.
- `FragmentReader.getByIds`에 `groupKeyIds` 인자 추가 (미전달 시 기존 단일 키 동작 유지).
- recall의 stale 판정에 `verified_at` 부재 시 `created_at` 폴백을 적용하고, 시각 정보가 없으면 판정을 보류.
- X-Forwarded-For 처리를 TRUST_PROXY_HOPS 기반 헬퍼로 통합 (미설정 시 기존 동작 유지).

### Removed
- 미사용 lib/tools/db-tools.js 모듈.

### Docs
- ALLOWED_ORIGINS, TRUST_PROXY_HOPS, ADMIN_ALLOWED_ORIGINS, OAUTH_TRUSTED_ORIGINS 운영 권장값 안내 추가.

## [4.3.0] - 2026-05-22

### Added

- `lib/memory/embedding/MorphemeTokenizer.js` 신규 모듈. 유니코드 스크립트 런 분할 후 언어별 분석기로 라우팅: 한글 garu-ko, 영어 natural PorterStemmer, 중국어 @node-rs/jieba, 일본어 kuromoji. `MorphemeIndex.tokenize()`가 이 모듈에 위임한다.
- 환경변수 `MEMENTO_MORPHEME_TOKENIZER=local|llm` (기본 `local`). `llm` 설정 시 종전 LLM 서브프로세스 경로로 롤백.
- 환경변수 `MEMENTO_ENABLE_KUROMOJI=true|false` (기본 `true`). `false` 설정 시 kuromoji 로딩 생략 (~269MB RSS 절감).
- `config/memory.js` `morphemeIndex` 블록에 `kanaMinChars`(기본 2), `enableKuromoji`(기본 true) 키 추가.
- 한글 형태소 stopword 필터 `filterHangulMorphemes`: 조사·어미·단음절을 제거하고 의미 형태소만 반환.

### Changed

- L3 형태소 토크나이저를 LLM 서브프로세스(쿼리당 ~10초)에서 로컬 CPU 분석기(MorphemeTokenizer)로 전환. 벤치마크: 1.06ms/call(약 9400배 개선), 상주 RSS +28.9MB.
- `MorphemeIndex._tokenize()` 내부가 `MEMENTO_MORPHEME_TOKENIZER=local`(기본)일 때 `MorphemeTokenizer.tokenize()`로 위임. `llm` 경로는 기존 `_tokenizeViaLLM()` 그대로 유지.
- OpenAI 임베딩 경로(`getOrRegisterEmbeddings`) 및 `morpheme_dict` DB 스키마 변경 없음.
- Docker 베이스 이미지를 `node:20-alpine`에서 `node:24-alpine`으로 상향. garu-ko(WASM)가 요구하는 WASM stringref를 컨테이너 런타임에서 지원하기 위함.
- reflect의 narrative episode 저장 경로에서 충돌 감지(`detectConflicts`)를 생략하는 `skipConflictDetection` 옵션 도입. episode 저장 지연을 약 1,100ms에서 약 150ms로 단축한다. 일반 `remember`는 기본값으로 충돌 감지를 유지하며, 정합성 자동 링크(related·temporal·preceded_by)는 그대로 수행된다.

### Removed
- jest, @jest/globals, babel-jest devDependencies
- jest.config.js
- tests/*.test.js 11개 (tests/unit/ 동명 파일로 시나리오 흡수, consolidator-metrics는 node:test mock.module로 재작성)
- npm scripts test:jest, test:unit:node

### Changed
- npm test가 node --experimental-test-module-mocks --test 단일 호출
- 동명 충돌 10건 통합 분석 결과 9건은 node:test 측이 완전 변환본, decay만 실질 분기로 jest 측 8건 흡수
- tests/unit의 hang 8건 cleanup 패턴 표준화 (disconnectRedis + getPrimaryPool().end())

### Fixed
- 8개 unit 테스트 파일의 Redis/Postgres 연결 미정리로 인한 30~90s hang 해소 (30~90s → 1~3s)

## [4.2.0] - 2026-05-19

자동 후처리 4개 층위(ProactiveRecall · autoLinkSessionFragments · MemoryConsolidator · AutoReflect)에서 misgrouping·interference·overfit을 유발하는 rewrite-loop 경로를 schema-fit gate로 차단한다. 기존 DB 스키마·외부 API 호환. `tool_reflect` 응답에 `_meta` 블록이 신설되어 `link_suggestions[]` 필드가 신규 노출된다.

### Added

- `config/memory.js` `proactiveRecall` 블록 신설: `mode`(env `MEMENTO_PROACTIVE_RECALL_MODE`, 기본 `auto`; 값 `off`/`auto`/`legacy`), `keywordOverlapMin`(env `MEMENTO_PROACTIVE_KW_OVERLAP_MIN`, 기본 0.5), `requireSameWorkspace`(true), `caseIdPolicy`(env `MEMENTO_PROACTIVE_CASE_POLICY`, 기본 `strict-or-adjacent`; 값 `both-required`/`strict-or-adjacent`/`loose`), `adjacencyWindowMs`(24h), `requireSameTopicOrType`(false).
- `config/memory.js` `consolidate.schemaFit` 블록: `pendingCaseFragmentsMin`(5), `recentRelatedLinksMin`(20), `fragmentsSinceLastRunMin`(30), `mode`(env `MEMENTO_CONSOLIDATE_GATE_MODE`, 기본 `any`; 값 `all`/`any`/`off`).
- `config/memory.js` `consolidate.enableRiskyStages` 블록: `splitLongFragments`(env `MEMENTO_CONSOLIDATE_SPLIT_LONG`, 기본 true), `detectContradictions`(env `MEMENTO_CONSOLIDATE_DETECT_CONTRADICT`, 기본 true), `compressOldFragments`(env `MEMENTO_CONSOLIDATE_COMPRESS_OLD`, 기본 false).
- `lib/symbolic/rules/v1/proactive-gate.js` `evaluateProactiveGate`에 `workspace_mismatch`·`case_policy` 차단 사유 추가. `caseIdPolicy` 3-값 분기 구현.
- `lib/scheduler.js` `evaluateSchemaFitGate(pool, cfg, lastRunTimestamp)` 함수. setInterval 콜백이 consolidate 호출 전 schema-fit gate를 평가하여 미충족 시 다음 tick으로 deferred. gate 오류 시 fail-open으로 안전 통과.
- 신규 unit 테스트: `tests/unit/proactive-recall-gate.test.js`(8), `tests/unit/auto-link-session-gate.test.js`(10), `tests/unit/consolidator-schema-fit-gate.test.js`(15), `tests/unit/reflect-meta-link-suggestions.test.js`(3).

### Changed

- `lib/memory/RememberPostProcessor.js` `_proactiveRecall`: 50% 키워드 오버랩 단일 기준의 자동 `related_to` 링크가 `proactiveRecall.mode` 분기로 wrap. `off`이면 자동 링크 0건, `auto`이면 기존 symbolic gate + workspace + caseIdPolicy 통과 시만, `legacy`이면 v4.1.0 이전 행동.
- `lib/memory/SessionLinker.js` `autoLinkSessionFragments`: errors×decisions(caused_by)·procedures×errors(resolved_by) 카르테시안 곱 이중 for문을 1:1 top-1 schema-fit 매칭으로 교체. 매칭 기준은 동일 caseId 또는 sessionId 인접 + 키워드 60% 오버랩 + phase 단방향 정합성(planning→debugging→verification). 게이트 미통과 후보는 `linkSuggestions[]`로 반환.
- `lib/memory/ReflectProcessor.js`: `autoLinkSessionFragments` 반환값에서 `linkSuggestions`를 받아 `_link_suggestions`로 전파.
- `lib/tools/memory.js` `tool_reflect` 응답: `_meta` 블록 신설. 구조는 `{ searchEventId, hints, suggestion, link_suggestions, serverTime }`로 recall/context와 동일. `link_suggestions[]`는 schema-fit 미통과로 자동 링크 안 된 후보를 LLM에게 위임하는 채널.
- `lib/scheduler.js`: `CONSOLIDATE_INTERVAL_MS` 직접 ENV 파싱을 `MEMORY_CONFIG.consolidateIntervalMs` 참조로 교체. ENV 처리 단일 진입점화.
- `lib/memory/consolidate/MemoryConsolidator.js`: `split_long_fragments`·`detect_contradictions`·`compress_old_fragments` 3개 stage에 `enableRiskyStages` 플래그 분기. 비활성 시 stage가 `status="skipped"`로 즉시 반환. `timedStage`가 `{status, affected}` 제어 객체를 처리.
- `config/memory.js` `consolidateIntervalMs` 기본값 `3600000`(1h, dead) → `21600000`(6h, scheduler 실제 동작값과 일치).

### Design notes

자동 통합 4개 층위 중 ProactiveRecall과 MemoryConsolidator는 schema-fit gate로 보수 전환하고, autoLinkSessionFragments는 곱집합을 제거하여 1:1 매칭 + LLM 위임으로 교체했다. AutoReflect는 별도 게이트 없이 P2 범위로 분리. 검토 단계에서 `requireSameCaseOrNone: true` 단일 플래그가 legacy caseId-null 파편의 무차별 통과 누수를 발생시킨다는 지적이 들어와 `caseIdPolicy` 3-값으로 확장하고 기본을 `strict-or-adjacent`로 두어 sessionId·24h 인접·workspace 신호로 보강했다. `compress_old_fragments`는 가장 공격적인 LLM 재작성 stage라 기본 off로 둔다. schema-fit gate 조건은 SQL 실현 가능 형태(`fragments.case_id` GROUP BY, `fragment_links.created_at` window, `lastConsolidation.timestamp` 이후 fragment count)로 설계됐다.

### Rationale

Zhang et al. 2026("Useful Memories Become Faulty When Continuously Updated by LLMs", arXiv 2605.12978)이 LLM 자동 메모리 재작성에서 misgrouping/interference/overfit 3대 실패 메커니즘을 보고했고, GPT-5.4가 ground-truth로 consolidation 후 ARC-AGI 19문제 중 54%를 회귀로 잃었다. 권고는 raw episode 1급 보존과 schema-fit gate 기반 명시 통합. SSGM(arXiv 2603.11768)·CraniMem(2603.15642)·Position-Episodic(2502.06975)·ArcMemo(2509.04439)가 같은 방향(gated consolidation, episodic 보존)으로 수렴하는 학계 흐름과 정합. 본 릴리즈는 P1 권고 3건만 범위에 포함하고, Episodic↔Abstract 분리(P2)와 A/B 평가 루프(P3)는 후속 플랜으로 둔다.

## [4.1.0] - 2026-05-15

recall 최종 정렬에서 cross-encoder reranker 결과를 보존하고, topic/keyword 직접 일치 신호를 제한된 가산항으로 반영한다. recall/context 응답 `_meta`에 서버 현재 시각을 일관되게 노출하여 LLM 클라이언트의 학습 시점 시간 고착을 방지한다. 기존 API·DB 스키마 호환, 응답 추가 필드(`_meta.serverTime`)만 신규 노출.

### Added

- `lib/memory/processors/MemoryRecaller.js` `computeRecallScore` export. recall 최종 정렬용 단일 점수 함수. `rerankerScore` 보유 시 그것을 base로 사용, 미보유 시 `(importance × 0.4 + proximity × 0.3 + similarity × 0.3) × unrerankedBaseDiscount(0.85)`. lexical 일치는 log 스케일 정규화 후 파편별 제한 가중치로 가산.
- `lib/memory/read/FragmentSearch.js` `deriveImplicitKeywords`, `lexicalMatchScore` export. text-only 짧은 질의의 보조 키워드 추출(최소 3자, 한국어/영어 stopword 확장)과 topic/keyword 직접 일치 점수 계산.
- `lib/tools/serverTime.js` (신규) `serverTimeMeta()`. `iso`(UTC ISO 8601), `epoch_ms`, `display_kst`(Asia/Seoul 한국어), `timezone` 4필드 반환.
- `config/memory.js` `ranking` 블록 신규 키 5종: `lexicalWeightReranked` 0.12, `lexicalWeightFallback` 0.18, `lexicalLinkedMultiplier` 0.5, `lexicalSaturation` 8, `unrerankedBaseDiscount` 0.85.
- 신규 unit 테스트: `tests/unit/lexical-match-score.test.js`(8), `tests/unit/recall-final-ranking.test.js`(8), `tests/unit/recall-ranking-integration.test.js`(4), `tests/unit/server-time-meta.test.js`(4).

### Changed

- `lib/memory/processors/MemoryRecaller.js` `recall`: includeLinks 병합 직후 수행하던 `importance/recency/similarity` 단일 재정렬을 `computeRecallScore` 기반 통합 정렬로 교체. 이전 코드는 `rerankerScore`를 참조하지 않아 cross-encoder 비용을 폐기하고 topic/keyword 직접 일치 신호도 누락했다. 새 정렬은 파편별 `rerankerScore` 유무로 `lexWeight`를 분기하며, includeLinks 파편을 `_source="linked"`로 태깅해 lexical 가중치를 절반으로 감쇠한 뒤 응답에서 제거한다.
- `lib/tools/memory.js` recall(caseMode+일반 두 분기) 및 context 응답의 `_meta` 객체에 `serverTime: serverTimeMeta()` 주입. 기존 필드(`searchEventId`, `hints`, `suggestion`) 구조 무변경.

### Design notes

검토 단계에서 lexical 일치를 `if (lexical > 0) return 1000 + lexical` 형태의 hard override로 부여하는 패치가 제안됐으나, 다중 LLM 토론(Oracle Pro / Claude / Gemini)을 거쳐 다음 5개 결함으로 기각했다: (a) reranker 결과 폐기 (b) reranker와 lexical의 이중 계산 (c) 직접/연결 파편 미구분 (d) `threshold` 필터 우회 (e) cursor 페이지네이션 불안정. 채택된 가산항 방식은 rerankerScore 격차를 lexical 보정이 무조건 뒤집지 않도록 lexWeight 상한을 0.12(reranked) / 0.18(fallback)로 제한하며, 정렬은 결정적이라 페이지 경계가 안정적이다.

## [4.0.1] - 2026-05-14

기존 API·DB 스키마 호환. 외부 호출자 응답 구조 무변경.

### Added

- `MEMENTO_RECALL_MIN_SIM_FLOOR` 환경변수. `SearchParamAdaptor.getMinSimilarity`가 반환하는 적응형 임계값에 옵트인 하한을 강제한다. 미설정 시 기존 동작 그대로.

### Changed

- `lib/memory/read/FragmentSearch.js` `_executeSearch`:
  - Cross-encoder Reranker 호출 시 `topic: <topic> keywords: <keywords> text: <text>` 형식의 query를 전달하여 정확 매칭 신호가 재정렬 단계까지 보존된다.
  - `l1MissIds`를 `l1IsFallback`에 따라 빈 배열로 강제. fallback fragment가 `_searchL2.getByIds`로 추가 조회되어 결과에 섞이는 경로를 차단.
  - RRF의 L1 layer 가중치를 `l1IsFallback ? 0.5 : MEMORY_CONFIG.rrfSearch.l1WeightFactor`로 분기. fallback 경로의 L1 결과가 정상 L2/L3보다 위로 올라오지 않게 강등.
- `config/memory.js` `semanticSearch.minSimilarity` 0.35 → 0.5.
- `lib/memory/embedding/EmbeddingCache._key`: 캐시 키에 `EMBEDDING_MODEL` prefix 결합. 모델 변경 시 stale 벡터 hit 방지.
- `lib/memory/assistant-query.js` `boostAssistantFragments` 기본 boost 0.05 → 0.02.

### Tests

- `tests/unit/fragment-search-fallback-guard.test.js` 신설. 정적 가드 3건 + 동적 가드 2건.
- 영향권 단위 테스트 114건 회귀 0.

---

## [4.0.0] - 2026-05-13

기존 API·DB 스키마 호환. 외부 호출자 인터페이스 무변경. major 표시는 storage 어댑터 계층 도입으로 데이터 액세스 surface가 추가됐기 때문이다.

### Added

- `lib/storage/` 어댑터 계층 신설.
  - `lib/storage/index.js`: `getStorage()` 팩토리. `MEMENTO_STORAGE` 환경변수로 어댑터 선택(기본 `pgvector`).
  - `lib/storage/PgVectorStore.js`: 기존 `lib/tools/db.js`의 `getPrimaryPool`·`queryWithAgentVector`를 위임 호출하는 어댑터. `engine='pgvector'`, `vectorSupport='native'`.
  - `lib/storage/SqliteVecStore.js`: v4.1 본격 구현 예정 stub. 모든 메서드가 not-implemented throw.
  - `lib/storage/README.md`: 어댑터 계층 가이드.
- `lib/memory/read/SearchScope.js` 신설.
  - `SearchScope` 값객체. 필드: `workspace`, `caseId`, `resolutionStatus`, `phase`, `affect`, `keyId`.
  - `applyTo(fragment)` / `fromQuery(sq)` 정적 팩토리.

### Changed

- `lib/memory/read/FragmentSearch.js`: `_executeSearch` 본문의 후처리 보정 4블록(workspace, caseId, resolutionStatus/phase, affect 필터링)을 제거. `_searchL3` WHERE 절에 동일 필드 추가, `_tryHotCache` 결과에 `SearchScope.applyTo` 적용, `fetchGraphNeighbors` 결과에도 호출 직후 동일 필터 적용. L1+HotCache+L2+L3+Graph 결과가 모두 SearchScope 정합 상태로 도착하므로 후처리 보정이 불필요해졌다.
- `_searchEventId` 동기 반환 계약과 `search()` 응답 구조는 무변경.

### Tests

- `tests/unit/search-scope-contract.test.js`: SearchScope contract 회귀 가드(정적 + 동적).
- `tests/unit/storage-adapter.test.js`: 어댑터 인터페이스·팩토리 동작·SqliteVecStore not-implemented throw 검증.
- 누적 185건 회귀 0.

### 향후

- v4.1: `SqliteVecStore` 본격 구현(sqlite-vec npm 의존 + 마이그레이션 SQLite 변환 + lite 모드 e2e). 기존 `lib/memory/*` 호출 사이트를 `getStorage()` 어댑터 경유로 마이그레이션.
- v4.x: `lib/memory/<File>.js` stub re-export 14개의 점진 제거(외부 호출 사이트를 서브디렉토리 경로로 직접 import 전환 후).

---

## [3.9.0] - 2026-05-13

기존 API·DB 스키마 호환. 외부 호출자 인터페이스 무변경.

### Added

- `lib/memory/read/SearchSideEffects.js`: 검색 파이프라인 직후의 부작용(`recordSearchEvent` + `SearchParamAdaptor.recordOutcome`)을 단일 모듈로 격리. `commitSearchSideEffects(query, sq, cleanResult, ctx) → searchEventId` 함수 export.

### Changed

- `lib/memory/read/FragmentSearch.js`: 내부 헬퍼 `_commitSearchSideEffects`를 제거하고 SearchSideEffects 모듈로 위임. FragmentSearch는 검색 파이프라인 자체에만 집중한다. `_searchEventId` 반환 계약 유지.
- `scripts/migrate.js`: 마이그레이션 SQL의 인라인 BEGIN/COMMIT 제거와 schema_migrations INSERT 제거를 위한 정규식 4줄을 삭제. 기존 14개 마이그레이션 파일을 일괄 normalize하여 body-only 규약(`docs/migration-conventions.md`)을 적용 완료. opclass placeholder 치환은 유지.
- `lib/memory/migration-*.sql`: 14개 파일에서 인라인 `BEGIN;`/`COMMIT;` 라인 제거, 4개 파일에서 `INSERT INTO agent_memory.schema_migrations ... ON CONFLICT ...;` 블록 제거. 신규 파일은 `scripts/lint-migrations.js`가 PR 시점에 동일 규약을 강제한다.

### Tests

- `tests/unit/fragment-search-side-effect-split.test.js`: 정적 가드를 모듈 외부화에 맞춰 갱신. SearchSideEffects 모듈 존재, `commitSearchSideEffects` export, FragmentSearch import, `_commitSearchSideEffects` 메서드 잔존 0, 인라인 `recordSearchEvent`/`recordOutcome` 호출 0 검증(총 8 케이스).
- 영향권 138건 회귀 0.

---

## [3.8.0] - 2026-05-13

기존 API·DB 스키마 호환. Breaking change 없음. 외부 호출자 `search()` 응답 구조 무변경.

### Changed

- `lib/memory/read/FragmentSearch.js`: `search()` 본문의 부작용 처리(검색 이벤트 영속화 `recordSearchEvent` + SearchParamAdaptor `recordOutcome`)를 `_commitSearchSideEffects` 메서드로 추출. 검색 파이프라인은 결과 자체 생성에 집중하고 부작용은 단일 단계로 격리된다. `_searchEventId` 동기 반환 계약 유지.

### Tests

- `tests/unit/fragment-search-side-effect-split.test.js`: 5 케이스 정적 회귀 가드. `_commitSearchSideEffects` 정의 존재, `search()` 호출, `recordSearchEvent`/`recordOutcome` 단일 호출 위치, `_searchEventId` 반환 계약을 검증.
- 영향권 단위 테스트 125건 + FragmentSearch 관련 111건 모두 회귀 0.

### 향후

- 후속 PR에서 `SearchSideEffects` 모듈로 외부화하여 `FragmentSearch`에서 완전히 분리할 수 있다(F10 2차).
- `SearchScope` contract 도입(F11)으로 L1/HotCache/Graph/L2/L3 검색 레이어가 동일 scope 객체를 받게 되면 `_executeSearch`의 후처리 보정 코드도 제거 가능.

---

## [3.7.0] - 2026-05-13

기존 API·DB 스키마 호환. 외부 import 경로 호환 (stub re-export).

### Changed

- `lib/memory/` 14개 핵심 모듈을 6개 서브디렉토리로 분류 이동:
  - `read/` (FragmentSearch, CaseRecall, LinkedFragmentLoader, RecallSuggestionEngine)
  - `write/` (FragmentWriter)
  - `link/` (ReconsolidationEngine)
  - `consolidate/` (MemoryConsolidator, FragmentGC)
  - `embedding/` (EmbeddingWorker, EmbeddingCache, MorphemeIndex)
  - `signals/` (SpreadingActivation, CaseRewardBackprop, NLIClassifier)
- 외부 호환을 위해 기존 위치(`lib/memory/<File>.js`)에 stub re-export 파일 14개 유지. 호출자 import 경로 무변경.
- 이동된 파일 내부 import는 stub 경로(`from "../<X>.js"`)를 통해 한 단계 위로 갱신.

### Tests

- `tests/unit/consolidator-stage-declarative.test.js`, `tests/unit/consolidator-merge-tenant-scope.test.js`: 정적 가드의 소스 경로를 `lib/memory/consolidate/MemoryConsolidator.js`로 갱신.
- 영향권 단위 테스트 125건 통과(회귀 0).

### 향후

- 외부 호출 사이트가 직접 서브디렉토리 경로(`lib/memory/<sub>/<File>.js`)를 import하도록 점진 전환하면 stub 14개를 후속 PR에서 제거할 수 있다.
- `lib/memory/` 직접 위치에 남은 다른 모듈들(약 25개)은 후속 PR에서 단계적으로 분류한다.

---

## [3.6.0] - 2026-05-13

기존 API·DB 스키마 호환. Breaking change 없음.

### Added

- `lib/config.js`에 `CASE_BACKPROP_ENABLED` export 추가 (외부 노출용 상수).
- `MEMENTO_CASE_BACKPROP_ENABLED` 환경변수: `CaseRewardBackprop.backprop`을 활성화한다. 기본 off. 미설정 또는 `false` 시 호출 자체가 즉시 반환되어 DB 쿼리·메트릭 영향이 없다.

### Changed

- `CaseRewardBackprop.backprop`이 매 호출 시 `process.env.MEMENTO_CASE_BACKPROP_ENABLED`를 평가한다(런타임 토글 가능).
- `docs/features.md` 실험 플래그 표를 사실 정정: NLIClassifier·AutoReflect·ReconsolidationEngine을 실험 표에서 제거하고 dual-mode/항상 활성 기능으로 별도 분류. 실제 ENV 토글이 동작하는 SpreadingActivation·CaseRewardBackprop만 실험 플래그로 유지.

### Tests

- `tests/unit/case-reward-backprop.test.js`: ENV 활성·미설정·`false` 명시 3축을 모두 검증하도록 케이스 2건 추가(총 7건 통과).

---

## [3.5.0] - 2026-05-13

기존 API·DB 스키마 호환. Breaking change 없음.

### Added

- `scripts/lint-migrations.js`: 신규 마이그레이션 파일이 body-only 규약(`BEGIN`/`COMMIT` 래퍼 금지, `INSERT INTO agent_memory.schema_migrations` 금지, 파일명 `migration-NNN-<slug>.sql`)을 따르는지 검증한다. cutoff는 환경변수 `MIGRATION_LINT_FROM` 또는 기존 파일 최대 번호+1로 자동 결정되어 기존 파일은 면제된다.
- `package.json` scripts: `lint:migrations` 항목.

### Docs

- `docs/migration-conventions.md`: 신규 마이그레이션 파일이 따라야 할 body-only 규약·멱등성 패턴·파일명 규약·추가 절차.

---

## [3.4.0] - 2026-05-13

기존 API·DB 스키마 호환. Breaking change 없음.

### Changed

- `lib/llm/index.js`: dispatcher 코어를 `dispatchChain(chain, prompt, options, deps)`로 추출하여 export. `llmJson`은 chain 빌드·redact만 담당한 뒤 `dispatchChain`에 위임한다. semaphore·deadline·timeout cap 분기는 모두 `dispatchChain` 안에서 동작하며 `deps`로 `getSemaphoreFn`/`getLimitFn`/`concurrencyEnabled`/`concurrencyWaitMs`/`startedAt`을 주입할 수 있어 단위 테스트가 실 구현을 검증한다.

### Tests

- `tests/unit/llm-dispatcher-concurrency.test.js`: 인라인 dispatcher mirror 70여 줄을 제거하고 `dispatchChain` 직접 호출 형태로 재작성. mock provider를 `callJson` 기반으로 통일.
- `tests/unit/llm-dispatcher-no-inline-mirror.test.js`: dispatcher export 존재, `llmJson` 본문의 chain for-loop 잔존 0, 테스트의 인라인 mirror 정의 0을 정적으로 가드.

### Docs

- `docs/concurrency.md`: write 경로별 lock·격리·재시도 매트릭스. 새 경로 추가 규약과 관련 ENV 정리.
- `docs/features.md`: 주요 모듈 ledger (입력/출력/실패 모드/ENV/메트릭/migration). 실험적 기능 플래그 표 + 새 모듈 추가 규약.

---

## [3.3.0] - 2026-05-13

기존 API·DB 스키마 호환. Breaking change 없음.

### Changed

- `MemoryConsolidator._runConsolidationCycle`: 21개 stage를 선언형 `stageDefs` 배열로 재구성. `TOTAL_STAGES`가 `stageDefs.length`로 산출되어 SSE/관리 콘솔 진행률이 실제 stage 수와 일치한다. 신규 stage 추가는 배열에 한 항목만 push하면 자동 반영.
- `package.json` scripts.test:ci: `npm test && npm run test:integration` 구조로 단순화. `test:integration`이 이미 e2e를 포함하므로 중복 `test:e2e` 호출을 제거하고 CI 단일 게이트에 통합 테스트가 누락되던 회귀를 차단한다.

### Tests

- `tests/unit/consolidator-stage-declarative.test.js`: 정적 가드(`TOTAL_STAGES = stageDefs.length`, 21개 stage 선언 존재, 리터럴 잔존 0) + 동적 가드(progress 이벤트의 total/processed 정합)로 4 케이스 회귀 가드.

### Docs

- `tests/README.md`: `npm run test:ci` 단일 게이트 항목 추가.

---

## [3.2.2] - 2026-05-13

기존 API·DB 스키마 호환. Breaking change 없음.

### Changed

- `MemoryRememberer.remember`: PolicyRules 게이트 평가를 `_runPolicyGate` 헬퍼로 통일. dryRun·atomic·non-atomic 분기 모두 동일 시점에 평가하며 `validation_warnings` 누적 형식을 일치시킨다. `apiKeyStore` 조회 실패 시 fail-open 동작 유지.
- `MemoryRememberer._finalizeRemember`: 응답에 `validation_warnings`를 노출하여 atomic·non-atomic 응답 구조를 정합화.
- `MemoryConsolidator._mergeDuplicates`: 그룹 키를 `(key_id, workspace, content_hash)`로 한정. `WHERE key_id IS NOT NULL`로 master 키는 자동 병합 대상에서 제외한다. linked_to UPDATE와 `store.delete`에 `key_id`를 함께 전달하고, 그룹 동질성 어설션을 추가한다.

### Tests

- `tests/unit/atomic-remember-policy-gate.test.js`: atomic 분기 + hard gate + dryRun 조합 5 케이스 회귀 가드.
- `tests/unit/consolidator-merge-tenant-scope.test.js`: `_mergeDuplicates` SQL 그룹 키·UPDATE/DELETE 키 조건·어설션 6 케이스 정적 회귀 가드.

---

## [3.2.1] - 2026-05-13

기존 API·DB 스키마 호환. Breaking change 없음.

### Changed

- `lib/llm/util/parse-json.js`: reasoning 모델(MiniMax-M2.7, DeepSeek-R1, Qwen-QwQ 등) 응답의 `<think>...</think>` 블록을 사전 제거 후 4단계 휴리스틱을 적용. 닫힘 태그만 남은 비대칭 응답도 처리한다.
- `SKILL.md`: 상단에 기억 도구 사용 규칙 섹션을 추가하여 context → recall·remember → reflect 흐름과 Recall-First 원칙을 명문화.

### Tests

- `tests/unit/llm-parse-json.test.js`: `<think>` 블록 5 케이스 추가.

---

## [3.2.0] - 2026-04-29

기존 API·DB 스키마 호환. Breaking change 없음.

### Added

- `BatchRememberProcessor`: multi-row INSERT (24컬럼 × N행 placeholder, `RETURNING id`, `ON CONFLICT` 유지, 누적 256KB 또는 500행 chunk).
- `ReflectProcessor`: 5카테고리(summary / decisions / errors_resolved / new_procedures / open_questions)를 `BatchRememberProcessor.process`에 단일 위임. 사전 validate 강화.
- `EmbeddingWorker._embedMany`: `generateBatchEmbeddings` 1회 + multi-row UPDATE 1회. row 단위 dead-letter, 단건 fallback.
- `MorphemeIndex.getOrRegisterEmbeddings`: batch 등록 (`generateBatchEmbeddings` 1회 + multi-row INSERT).
- `RememberPostProcessor`: morpheme 등록을 fire-and-forget으로 분리.
- `fragments.morpheme_indexed BOOLEAN` 컬럼 (migration-035, default NULL). 인덱스 미완료 파편을 L3 형태소 검색에서 자동 제외.
- `drainMorpheme` graceful shutdown 훅.
- `SessionLinker.autoLinkSessionFragments`: sortedKey 사전식 정렬 + `wouldCreateCycle` 캐시.
- `LinkStore.createLinks`: advisory lock + multi-row INSERT 단일 트랜잭션. 단건 fallback 유지.
- `FragmentStore.createLinks`: N개 링크 생성 통합.
- `db.js` `getBatchPool()`: `max = primaryMax × 0.3`, `application_name = 'memento-mcp:batch'`.
- `BATCH_DATABASE_URL` 환경변수: 배치 전용 DB 엔드포인트 분리 옵션.
- `GEMINI_TIMEOUT_MS` 환경변수: AutoReflect LLM timeout 오버라이드 (기본 30s).
- batchPool Prometheus Gauge 3개: `memento_batchpool_active`, `memento_batchpool_idle`, `memento_batchpool_waiting`.

### Migration

1. `npm run migrate` — migration-035 자동 적용 (ADD COLUMN, hot deploy 안전).
2. `npm install` — dependency 변화 없음.
3. 선택: `BATCH_DATABASE_URL`, `GEMINI_TIMEOUT_MS` 환경변수.
4. 서비스 재시작.

---

## [3.1.1] - 2026-04-24

LLM Provider 체인 동시성 제어를 추가해 Ollama Cloud 및 외부 LLM 프록시 등에서 동시 요청 버스트로 발생하던 HTTP 429 연쇄 실패를 차단한다. 실측상 ollama.com `gemma4:31b-cloud`는 20-24 동시 요청을 넘기면 429를 반환하고, 일부 외부 프록시는 동시 4까지만 허용한다. 33.3GB 메모리 피크 사건의 주요 원인이던 LLM 체인 폭주 루프를 완화한다.

### Added

- `lib/llm/util/semaphore.js` — Promise 기반 counting semaphore. `createSemaphore({ key, limit, waitTimeoutMs })`, `getSemaphore(key, limit, waitTimeoutMs)` (Map 캐시), `resetSemaphores()` (테스트용).
- 디스패처 세마포어 wrap: `lib/llm/index.js`의 `llmJson` 루프가 provider 호출을 `acquire()`/`release()`로 감싼다. `waitTimeoutMs` 초과 시 해당 provider를 실패로 처리하고 다음 fallback으로 즉시 전환.
- `_cooldownUntil` 필드 + `_setCooldown(ms)` 헬퍼를 `OllamaProvider` · `OpenAICompatibleProvider`에 추가. HTTP 429 수신 시 500-2000ms 랜덤 쿨다운 동안 `isAvailable()=false`.
- 3개 Prometheus 메트릭:
  - `memento_llm_provider_concurrency_active{provider}` — Gauge
  - `memento_llm_provider_concurrency_wait_ms{provider}` — Histogram (buckets 1 ~ 30000ms)
  - `memento_llm_provider_429_total{provider}` — Counter
- 환경 변수:
  - `LLM_CONCURRENCY_ENABLED` (default `true`, kill switch)
  - `LLM_CONCURRENCY_WAIT_MS` (default `30000`)
  - `LLM_CONCURRENCY` (JSON, chainKey 또는 provider name 기준 오버라이드)
- 내장 기본 한도 (`lib/config.js` `DEFAULT_LLM_CONCURRENCY`):
  - `ollama=16`
  - `openai|https://llm.example.com/v1|google/gemma-4-31B-it=3`
  - `openai|https://token-plan-sgp.xiaomimimo.com/v1|mimo-v2-pro=8`
  - `gemini-cli=1`, `copilot-cli=1`, `codex-cli=1`, `qwen-cli=1`
  - 기타 provider = 10
- 테스트 3종 추가 (총 20 케이스, 모두 통과):
  - `tests/unit/llm-semaphore.test.js` (8 케이스)
  - `tests/unit/llm-dispatcher-concurrency.test.js` (6 케이스)
  - `tests/unit/llm-provider-cooldown.test.js` (6 케이스)

### Changed

- `lib/llm/index.js` `buildChain` 내부 dedupe key 생성 로직을 `buildChainKey(config)` 헬퍼로 추출. 세마포어 키와 동일 규약 사용.
- `.env.example` LLM 섹션에 동시성 제어 env 3종 안내 블록 추가.

### 회귀 가드

- 기존 `llm-fallback-chain.test.js` (7) + `llm-circuit-breaker.test.js` (8) 15개 테스트 모두 그대로 통과
- `LLM_CONCURRENCY_ENABLED=false`로 세마포어 완전 우회 가능 — 문제 발생 시 즉시 비활성화
- 429 쿨다운은 기존 circuit breaker와 독립 메커니즘. circuit=장기 연속 실패 차단, 쿨다운=단기 동시성 완화

### Migration Guide (v3.1.0 → v3.1.1)

1. `npm install` — dependency 변화 없음, `package-lock.json`만 갱신
2. 신규 env 변수 설정은 선택사항. 미설정 시 내장 기본값 사용
3. `LLM_FALLBACKS` 내 provider chain key가 내장 기본값과 다르면 `LLM_CONCURRENCY='{...}'`로 명시
4. 서비스 재시작 후 `memento_llm_provider_429_total` 메트릭 감시

### 미해결 / 후속

- MorphemeIndex 팬아웃 축소(reflect 1회 → tokenize N회 병렬)는 별도 이슈로 분리. `tokenizeBatch()` 배치 API 추가 검토는 v3.2.0 후보.

---

## [3.1.0] - 2026-04-21

v3.0.0에서 예고된 deprecation 2건을 실제로 제거한다. v3.0.0으로 올라온 사용자 중 mirror 경로에 의존하던 클라이언트는 `_meta.*` 또는 신규 스크립트 경로로 전환이 필요하다.

### Breaking Changes

- **recall / context 응답 top-level mirror 필드 제거**: `_searchEventId`, `_memento_hint`, `_suggestion` 세 필드가 더 이상 응답 최상위에 포함되지 않는다. 동일 값은 v3.0.0부터 제공된 `_meta.searchEventId`, `_meta.hints`, `_meta.suggestion`에 그대로 존재. 클라이언트는 `_meta.*` 경로로 참조하도록 전환해야 한다.
- **`scripts/migration-007-flexible-embedding-dims.js` 심볼릭 링크 제거**: 2026-04-19 이후 유지되던 구 경로 하위 호환이 종료됐다. 외부 스크립트·CI에서 구 경로를 참조하는 경우 `scripts/post-migrate-flexible-embedding-dims.js`로 갱신해야 한다.

### Changed

- `lib/tools/memory.js` 3곳(`tool_recall` caseMode 분기, `tool_recall` 일반 분기, `tool_context`)의 응답 조립부에서 top-level mirror 필드 삭제. `tool_context`는 `{ _memento_hint, _searchEventId, _suggestion, ...rest }` destructure로 내부 전달용 필드를 응답 직전에 분리하고 `_meta`에만 담는다.
- `lib/openapi.js` info.version `3.0.0` → `3.1.0`

### Migration Guide (v3.0.0 → v3.1.0)

1. 클라이언트 코드에서 `response._searchEventId` → `response._meta.searchEventId`, `response._memento_hint` → `response._meta.hints[0]`, `response._suggestion` → `response._meta.suggestion`으로 교체
2. CI·스크립트에서 `scripts/migration-007-flexible-embedding-dims.js` 참조가 있다면 `scripts/post-migrate-flexible-embedding-dims.js`로 일괄 치환
3. `npm install` 후 `npm run migrate` — 신규 마이그레이션 없음. `package-lock.json`만 갱신

### 회귀 가드

기존 응답의 `_meta.*` 값은 v3.0.0 시점과 동일하게 생성되므로 `_meta` 경로만 사용하던 클라이언트는 영향이 없다.

---

## [3.0.0] - 2026-04-21

v2.8.0 태그 이후 누적된 un-tagged 빌드 11종(v2.8.1 ~ v2.16.0)을 umbrella 릴리즈로 통합한다. 개별 minor/patch 라벨은 CHANGELOG 하단 "Pre-3.0.0 incremental builds" 섹션에 상세 보존된다.

### Highlights

- **Admin Metrics Dashboard** (v2.16.0): Prometheus 8 카드(Active Sessions / Auth Denied / RBAC Denied / Tenant Blocked / RPC p50/p99 / Tool Errors / Symbolic Gate Blocked / OAuth Tokens) + 도구별 호출/에러 분포 테이블 + SVG sparkline 시계열. `/v1/internal/model/nothing/metrics-summary` 엔드포인트(master/admin 전용, TTL 10초 캐시, `?windowSec=N`)
- **CLI/API Enhancement L+M+H** (v2.11.0 ~ v2.12.0): 원격 CLI(`lib/cli/_mcpClient.js`, `--remote URL` / `--key KEY`), `_meta` 래퍼(`searchEventId` / `hints` / `suggestion`), sparse fields 17종 화이트리스트, `--help`/`--format table|json|csv`, idempotencyKey(maxLength 128, partial UNIQUE), X-RateLimit 헤더, dryRun 파라미터(remember/link/forget/amend), stdin / progress streaming / export·import, CLI session 관리 및 rotate / rate-limit / CSRF
- **MemoryManager 분해** (v2.10.0): 1252줄 → 259줄 facade. 비즈니스 로직을 `lib/memory/processors/` 4개 클래스로 분리(MemoryRememberer / MemoryRecaller / MemoryReflector / MemoryLinker). facade ↔ 프로세서 간 `_installSharedSync` setter 동기화 패턴
- **Mode preset / Affective tagging / Local Embedding** (v2.9.0): recall-only / write-only / onboarding / audit 4개 JSON preset(`X-Memento-Mode` 헤더 / `initialize.params.mode` / `api_keys.default_mode`). fragments.affect 컬럼(6 enum: neutral / frustration / confidence / surprise / doubt / satisfaction). `@huggingface/transformers` 로컬 임베딩 provider(`EMBEDDING_PROVIDER=transformers`, Xenova/multilingual-e5-small / bge-m3). Codex CLI / GitHub Copilot CLI LLM provider 추가. RecallSuggestionEngine 비침습적 힌트 필드. 토큰 기반 세션 재사용(sha256 + keyId 네임스페이스)
- **Session 안정화 + OAuth 호환성** (v2.8.1 ~ v2.8.7): claude.ai / ChatGPT / Copilot / Gemini OAuth DCR-less 커넥터 완전 호환. name-based DCR client_id(`<name>_<keyIdHex8>`) + `client_name="apikey:<keyId>"` 내부 바인딩, `client_secret` API 키 바인딩, bound_key_id 경로. 세션 ID 보존 복구 + keyId 교차 검증(403). RFC 8707 `resource` 파라미터. `token_endpoint_auth_methods_supported` 확장. MCP 2025-06-18 Protocol-Version 헤더 검증. `MCP_REJECT_NONAPIKEY_OAUTH` / `MCP_ALLOW_AUTO_DCR_REGISTER` / `MCP_STRICT_ORIGIN` 보안 기본값. FragmentReader keyId ANY() 래핑 일괄 수정(v2.8.7)
- **Symbolic Memory Layer hard gate** (v2.8.0): 이미 v2.8.0에서 도입(본 릴리즈는 hard gate 이후 후속 수정 및 문서 동기화 포함). `fragment_claims` + `api_keys.symbolic_hard_gate` BOOLEAN. 6 Phase(Foundation / Shadow / Explain / Link Integrity / Policy / CBR+Proactive) 전개. 기본값 전면 opt-out
- **Scripts rename** (un-tagged 2026-04-19): `scripts/migration-007-flexible-embedding-dims.js` → `scripts/post-migrate-flexible-embedding-dims.js`. 자동 마이그레이션 러너와 수동 dimension 재구성 스크립트 구분. 심볼릭 링크로 하위 호환
- **Test cleanup hang 근본 해결** (v2.16.1 scope): node:test runner "Promise resolution pending" 14초 잔여 제거. SSE heartbeat `.unref()`, cleanup 훅, lifecycle 회귀 가드

### Breaking Changes

코드 레벨 breaking 없음. 모든 신규 기능 opt-in. 기존 환경 변수·API 응답·DB 스키마 완전 호환.

Deprecation 예고(v3.1.0에서 제거): recall / context 응답의 top-level `_searchEventId` / `_memento_hint` / `_suggestion` 필드. v3.0.0은 `_meta.searchEventId` / `_meta.hints` / `_meta.suggestion`과 top-level mirror를 동시 제공. 호출부는 `_meta.*`로 전환 권고.

### Migration Guide (v2.8.0 → v3.0.0)

1. `npm install` — `@huggingface/transformers` 신규 의존성(로컬 임베딩 사용 시에만 실제 로드). 기존 lock 갱신
2. `npm run migrate` — migration-034(api_keys.default_mode ADD COLUMN) + migration-034-v2.16.0-bundle(fragments.affect / idempotency_key ADD COLUMN + partial unique 인덱스) 자동 적용. 모두 ADD COLUMN이므로 기존 행 변경 없음
3. 환경 변수 확인 — 기본값 유지 시 추가 작업 없음. 선택적 기능 활성화:
   - `EMBEDDING_PROVIDER=transformers` (로컬 임베딩)
   - `LLM_PRIMARY` / `LLM_FALLBACKS` (LLM 폴백 체인)
   - `MEMENTO_SYMBOLIC_*` (Symbolic 계층 단계적 활성화 — v2.8.0 Migration Guide 참조)
   - `MCP_REJECT_NONAPIKEY_OAUTH=false` (claude.ai 외 DCR-less 클라이언트에 대한 하위 호환 복원이 필요한 경우만)
4. EMBEDDING_PROVIDER 변경 시에만 `npm run backfill:embeddings` 수동 실행. 차원 불일치 시 서버 기동 단계에서 `scripts/check-embedding-consistency.js`가 즉시 중단
5. 기존 스크립트 경로 `scripts/migration-007-flexible-embedding-dims.js` 참조 시 `scripts/post-migrate-flexible-embedding-dims.js`로 전환 권고(심볼릭 링크는 v2.13.0 네임스페이스 하위 호환 유지)

### Known Limitations

- v2.8.0 이후 v2.9.0 ~ v2.16.0의 중간 빌드는 git tag가 존재하지 않는다. v3.0.0이 유일한 공식 릴리즈 태그이며, 하위 빌드 히스토리는 본 CHANGELOG로만 추적된다
- `MEMENTO_ACCESS_KEY` 미설정 상태에서 `MEMENTO_AUTH_DISABLED=true` 없이 서버를 기동하면 fail-closed로 거부된다(v2.7.0 정책 유지)

---

## Pre-3.0.0 incremental builds (un-tagged)

아래는 v2.8.0 태그 이후 누적된 11개 빌드의 원본 상세 이력이다. 모두 v3.0.0 릴리즈에 포함되며, 개별 git tag는 존재하지 않는다.

### v2.16.0 draft — Admin Metrics Dashboard (2026-04-20)

#### Added

- Admin Console: 메트릭 메뉴 추가 — Prometheus 8 카드(Active Sessions / Auth Denied / RBAC Denied / Tenant Blocked / RPC p50/p99 / Tool Errors / Symbolic Gate Blocked / OAuth Tokens) + 도구별 호출 통계 테이블 + 에러 타입별 분포 테이블. Admin UI 좌측 사이드바 메뉴 7개 → 8개.
- `/v1/internal/model/nothing/metrics-summary` 엔드포인트 (master/admin 전용): prom-client Registry에서 직접 산출, 응답 캐시 TTL 10초, `?windowSec=N` 파라미터 지원.

---

### v2.12.0 — CLI/API Enhancement Phase 2 (2026-04-20)

### Added

- M1 원격 CLI: `lib/cli/_mcpClient.js` 신설. `--remote URL` / `--key KEY` 전역 플래그 및 `MEMENTO_CLI_REMOTE` / `MEMENTO_CLI_KEY` 환경변수 fallback. initialize → tools/call 2단계 세션을 생성하고 재사용한다. local-only 명령(migrate, admin 등)을 원격 모드에서 호출하면 에러를 반환한다.
- M3 X-RateLimit HTTP 헤더: 모든 API 응답에 `X-RateLimit-Limit` / `X-RateLimit-Remaining` / `X-RateLimit-Resource` 헤더 포함. `QuotaChecker.getUsage` + 모듈 레벨 Map 캐시(TTL 10초, 상한 1000 엔트리). master key 또는 limit=null이면 헤더 생략.
- M5 dryRun 파라미터: remember / link / forget / amend 4개 MCP 도구에 `dryRun: boolean` 파라미터 추가. 기본값 false. true 시 `simulated: true` 응답 반환 + 모든 side-effect 스킵.

### v2.11.0 — CLI/API Enhancement Phase 1 (2026-04-20)

### Added

- H1 _meta 래퍼: recall / context 응답에 `_meta: { searchEventId, hints, suggestion }` 필드 추가. 기존 top-level 필드는 v2.12.x 마지막 릴리즈까지 동일 값으로 mirror 제공된다.
- H2 sparse fields: recall 파라미터에 `fields: string[]` 추가. 17개 화이트리스트(id / content / type / topic / keywords / importance / created_at / access_count / confidence / linked / explanations / workspace / context_summary / case_id / valid_to / affect / ema_activation). L1/L2/RRF 단계는 전체 필드 유지 후 응답 직전에 필터링.
- H3 CLI 서브명령별 `--help` / `-h`: 11개 모듈의 `usage` export 추가.
- H4 CLI `--format table|json|csv`: TTY 환경 자동 감지. `--json`은 `--format json` 별칭. `lib/cli/_format.js` 신설.
- H5 idempotencyKey: remember / batchRemember 스키마에 `idempotencyKey` 파라미터 추가(maxLength 128). 같은 key_id 범위 내 partial UNIQUE 보장. `FragmentReader.findByIdempotencyKey` 신설. migration-034-v2.16.0-bundle(tenant partial index + master partial index 2개).

### Deprecated

- recall / context 응답의 top-level `_searchEventId` / `_memento_hint` / `_suggestion` 필드: v2.12.x 마지막 릴리즈를 끝으로 v2.13.0에서 제거된다. `_meta.searchEventId` / `_meta.hints` / `_meta.suggestion`으로 전환할 것.

### v2.10.1 — TDZ 핫픽스 (2026-04-20)

### Fixed

- R12 TDZ 핫픽스: `remember()` 내부의 atomic 분기(`MEMENTO_REMEMBER_ATOMIC=true && keyId != null` 경로)가 `const fragment` 선언 이전에 위치하여 ReferenceError가 발생했다. atomic 분기를 fragment 생성 이후로 이동하고, `quotaChecker.check`를 `!(atomicRemember && keyId)` 가드로 조건부 호출하도록 수정했다. 원격 `memento.anchormind.net` 서버에서 동일 증상이 발생하던 문제도 함께 해소된다.

### Added

- 회귀 방지 단위 테스트 `tests/unit/memory-manager-remember-tdz.test.js`: atomic 분기의 TDZ 경로를 직접 재현하는 테스트 추가.

### v2.10.0 — MemoryManager 분해 (2026-04-20)

### Changed

- MemoryManager 1252줄 → 259줄 facade로 축소. 비즈니스 로직을 `lib/memory/processors/` 4개 클래스로 분리했다: MemoryRememberer(remember/batchRemember), MemoryRecaller(recall/context), MemoryReflector(reflect), MemoryLinker(link/graph_explore).
- facade ↔ 프로세서 간 공유 프로퍼티 setter를 `_installSharedSync` 패턴으로 동기화한다. 외부에서 `memoryManager.embedder = x`처럼 세터를 호출하면 모든 프로세서에 자동 전파된다.

### Tests

- `tests/unit/memory-manager-di.test.js`: DI 경로를 `MemoryManager.prototype.remember.toString()` → `MemoryRememberer.prototype.remember.toString()`으로 전환.
- `tests/unit/remember-processor.test.js`: MemoryRememberer 직접 DI 경로로 전환.

### Pre-2.10.0 — Scripts rename (2026-04-19)

#### Changed

- scripts/migration-007-flexible-embedding-dims.js 를 scripts/post-migrate-flexible-embedding-dims.js 로 이름 변경. 자동 마이그레이션 러너(lib/memory/migration-NNN-*.sql)와 수동 dimension 재구성 스크립트를 파일명으로 명확히 구분하기 위함.
- setup.sh, .env.example 내 구 경로 참조를 신 경로로 일괄 치환.

#### Deprecation Notice

- scripts/migration-007-flexible-embedding-dims.js 는 신 경로(post-migrate-flexible-embedding-dims.js)를 가리키는 심볼릭 링크로 v2.13.0까지 유지된다.
- 외부 스크립트나 CI에서 구 경로를 직접 참조하는 경우 scripts/post-migrate-flexible-embedding-dims.js 로 전환할 것을 권고한다.

### v2.9.0 — Mode preset / Affect / Local Embedding / LLM CLI Providers (2026-04-18)

### Added

- **Mode preset 시스템**: recall-only / write-only / onboarding / audit 4개 JSON preset. `X-Memento-Mode` 헤더, `initialize.params.mode`, `api_keys.default_mode` DB 컬럼 3경로로 활성화. tools/list 응답이 mode별로 필터링된다. (`lib/memory/ModeRegistry.js`, `lib/memory/modes/*.json`, migration-034-v2.16.0-bundle.sql)
- **RecallSuggestionEngine 비침습적 힌트 필드**: recall 응답에 `_suggestion: {code, message, recommendedTool, recommendedArgs}` 메타 필드 첨부. 4개 감지 규칙(repeat_query / empty_result_no_context / large_limit_no_budget / no_type_filter_noisy). 클라이언트가 무시해도 기존 동작 불변. (`lib/memory/RecallSuggestionEngine.js`)
- **Affective tagging**: fragments.affect 컬럼(neutral / frustration / confidence / surprise / doubt / satisfaction 6 enum). remember / recall 스키마에 affect 파라미터 노출. CHECK 제약 + partial index. (migration-034-v2.16.0-bundle.sql, FragmentWriter / Reader)
- **Tool 메타 레지스트리**: 16개 도구에 `meta: {capabilities[], riskLevel, requiresMaster, beta, idempotent}` 정적 필드 추가. 도구별 능력 디스커버리를 위한 Node.js 관용 메타데이터 레지스트리. (`lib/tool-registry.js`)
- **Codex CLI provider**: `LLM_PRIMARY` / `LLM_FALLBACKS`에 `codex-cli` 지정 시 `codex exec --skip-git-repo-check --full-auto -o FILE` 경로로 JSON 출력을 파싱한다. (`lib/codex.js`, `lib/llm/providers/CodexCliProvider.js`)
- **GitHub Copilot CLI provider**: `copilot-cli` 지정 시 `copilot -p "prompt" --allow-all-tools --output-format text` 호출 + `extractJsonBlock`으로 통계 꼬리를 제거한다. (`lib/copilot.js`, `lib/llm/providers/CopilotCliProvider.js`)
- **로컬 transformers.js 임베딩 provider**: `EMBEDDING_PROVIDER=transformers`로 `@huggingface/transformers` 파이프라인 기반 임베딩. 기본 `Xenova/multilingual-e5-small` (384d), 옵션 `Xenova/bge-m3` (1024d). OpenAI API와 상호 배타 (데이터 혼합 방지). (`lib/embeddings/LocalTransformersEmbedder.js`, docs/embedding-local.md)
- **Startup embedding consistency check**: fragments + morpheme_dict 두 테이블 차원이 config와 일치하는지 server.js 기동 시 검증, 불일치 시 기동 거부. (`scripts/check-embedding-consistency.js`)
- **토큰 기반 세션 재사용**: claude.ai 커넥터가 Mcp-Session-Id 유실 후 매 initialize마다 새 세션을 생성하던 문제 해결. sha256 해시 + keyId 네임스페이스로 Redis 역인덱스를 구성하여 동일 액세스 토큰에 기존 세션을 재사용한다. (`lib/handlers/mcp-handler.js` deriveTokenKey, `lib/redis.js` bindTokenToSession / getSessionIdByToken)
- **E2E 통합 테스트 4종**: llm-cli-smoke (CLI 바이너리 스모크), llm-chain-real (체인 실측 subprocess 기반), llm-timeout (latency / timeout 강제), morpheme-llm-real (MorphemeIndex end-to-end), local-embedding (transformers 모델 로드). 환경변수 가드(`E2E_LLM_CLI` 등)로 기본 SKIP. `npm run test:integration:llm` 스크립트 + `tests/integration/README.md` 실행 가이드. (tests/integration/)
- **`tests/integration/_cleanup.js` 공통 cleanup 모듈**: Redis / DB pool 핸들 명시 해제로 Node 이벤트 루프 자연 종료 보장.

### Changed

- **MorphemeIndex LLM timeout 상향**: 15_000ms → 60_000ms. Gemini CLI / Ollama Cloud 실제 응답(20-40s)에 맞게 조정하여 반복적인 "all LLM providers failed" 패턴을 해소한다. (`config/memory.js`)
- **migration-007 확장**: fragments + morpheme_dict 두 테이블을 루프로 처리하도록 flexible-embedding-dims 마이그레이션을 확장.
- **`.env` 샘플 갱신**: `LLM_FALLBACKS`에 `codex-cli` / `copilot-cli` 예시 포함.

### Fixed

- **FragmentReader / LinkStore 다중 경로의 keyId ANY() 래핑 누락**: scalar keyId를 `ANY($N)`에 그대로 push하여 "비정상적인 배열 문자" PG 오류를 발생시키던 버그. v2.8.7에서 `getByIds`만 수정한 패턴을 `searchByKeywords`, `searchByTopic`, `searchBySemantic`, `searchByTimeRange`, `searchAsOf`, `getLinkedFragments`(2곳), `getRCAChain`에 일괄 적용. `Array.isArray` 래핑. (`lib/memory/FragmentReader.js`, `lib/memory/LinkStore.js`)
- **TemporalLinker `::integer[]` 오캐스팅**: `fragments.key_id`가 TEXT 컬럼인데 `::integer[]` 캐스팅을 사용하여 "연산자 없음: text = integer" 에러가 발생하던 문제. `::text[]`로 교체. (`lib/memory/TemporalLinker.js`)
- **빈 POST body null crash**: `readJsonBody`가 빈 body를 받아 `JSON.parse(null)`을 반환할 때 발생하던 unhandledRejection. `handleMcpPost` 진입부에서 null을 400 Invalid Request로 거부. `injectSessionContext`에도 null 가드를 이중 방어로 추가.
- **`npm run test:integration:llm` 서브프로세스 경합**: `--test-concurrency=1` 플래그로 순차 실행을 강제하여 병렬 CLI 서브프로세스 간 경합을 제거.

### Upgrade from v2.8.x

1. `npm install` — package.json 의존성 갱신. `@huggingface/transformers` 패키지가 신규 추가된다.
2. `npm run migrate` — migration-034(api_keys.default_mode ADD COLUMN), migration-034-v2.16.0-bundle(fragments.affect ADD COLUMN) 실행. 두 마이그레이션 모두 ADD COLUMN이므로 기존 데이터를 변경하지 않는다.
3. `EMBEDDING_PROVIDER` 검토 — 기본값(`openai` 계열)을 유지하면 추가 작업 없음. 로컬 임베딩으로 전환할 경우 `EMBEDDING_PROVIDER=transformers`를 설정하고 기존 OpenAI 임베딩과 혼합하지 않도록 `scripts/backfill-embeddings.js`로 전체 재생성 후 서버를 기동한다.
4. backfill-embeddings (조건부) — `EMBEDDING_PROVIDER` 를 변경한 경우만 해당. `npm run backfill:embeddings`로 embedding IS NULL 파편을 일괄 처리한다.
5. 서버 재시작 — 기동 시 `scripts/check-embedding-consistency.js`가 DB 차원과 설정 차원의 일치를 자동 검증하며, 불일치 시 즉시 기동을 중단하고 오류를 출력한다.

### Breaking Changes

없음. 모든 신규 기능은 opt-in이다. Mode preset / affect / 로컬 임베딩은 기본값을 유지하면 기존 동작이 완전히 보존된다. migration-034(api_keys.default_mode), migration-034-v2.16.0-bundle(fragments.affect)는 ADD COLUMN이므로 기존 데이터에 영향 없다.

### v2.8.7 — FragmentReader keyId ANY() 일괄 fix (2026-04-17)

### Fixed

- **`FragmentReader.getByIds` PostgreSQL "malformed array literal" 에러**: `key_id = ANY($3)` SQL에 단일 UUID 문자열을 그대로 바인딩하여 PG가 배열 파싱 시 실패했다. 호출 측이 `keyId`를 문자열로 전달하는 경우 배열로 래핑(`[keyId]`)하도록 수정. 영향 경로: `FragmentSearch.fetch`(missing IDs 조회), `RememberPostProcessor.linkedTo 소유권 확인`, `SessionLinker.autoLinkSessionFragments` — 간헐적 recall/remember/link 실패 원인이었다. (`lib/memory/FragmentReader.js`)

### v2.8.6 — OAuth auto-register on trusted redirect_uri (2026-04-17)

### Changed

- **신뢰 redirect_uri에 한해 `/authorize` 자동 등록 허용**: `OAUTH_TRUSTED_ORIGINS` 기반 `isAllowedRedirectUri`가 true인 경우, `ALLOW_AUTO_DCR_REGISTER`와 무관하게 미등록 client_id도 `/authorize` 진입 시 자동 등록된다. 실질적 보안 경계는 v2.8.5의 `/token` `client_secret` 검증이므로 auto-register 자체는 안전하다. 바인딩되지 않은 토큰(API 키 미포함 시)은 `REJECT_NONAPIKEY_OAUTH=true` 정책에 의해 auth.js에서 거부된다. (`lib/handlers/oauth-handler.js`)
- **기본 신뢰 도메인 확인**: `claude.ai`, `chatgpt.com`, `platform.openai.com`, `copilot.microsoft.com`, `gemini.google.com` 5개 사전 내장. `OAUTH_TRUSTED_ORIGINS` env로 추가 가능. (`lib/config.js`)

### Impact

- claude.ai 외 ChatGPT/Copilot/Gemini 등 OAuth DCR-less 클라이언트도 사전 수동 등록 없이 즉시 연결 가능. 사용자가 client_id에 임의 문자열 + client_secret에 API 키를 입력하기만 하면 됨.
- 비신뢰 redirect_uri는 기존과 동일하게 `ALLOW_AUTO_DCR_REGISTER=false` 기본값에서 차단 (보안 유지).

### v2.8.5 — claude.ai OAuth MCP 2025-06-18 compliance (2026-04-17)

### Fixed

- **claude.ai OAuth 연결 실패 해결 (MCP 2025-06-18 spec 준수)**: claude.ai는 사용자가 connector UI에 입력한 `client_id`로 `/authorize`를 호출하고 `POST /token` body의 `client_secret`에 API 키를 전송한다. 다음 3개 수정으로 정상 tenant-격리된 OAuth 세션이 발급된다.

### Added

- **`/token#handleToken`의 `client_secret` → API 키 바인딩**: body의 `client_secret`을 `validateApiKeyFromDB`로 검증해 `tokenData.is_api_key=true` + `bound_key_id=keyId`를 주입. authorization_code와 refresh_token grant 모두 지원. 기존 auth.js의 bound_key_id 경로(v2.8.4)와 맞물려 keyId 격리 세션을 발급. (`lib/oauth.js`)
- **RFC 8707 `resource` 파라미터 저장**: `/authorize`와 `/token`에서 받은 `resource`를 codeData/tokenData에 보존하여 토큰 audience 추적. (`lib/oauth.js`, `lib/handlers/oauth-handler.js`)

### Changed

- **`token_endpoint_auth_methods_supported` 확장**: `["none"]` → `["none", "client_secret_post", "client_secret_basic"]`. claude.ai의 `client_secret_post` 호출과 AS metadata 일치. (`lib/oauth.js#getAuthServerMetadata`)
- **`bearer_methods_supported`에서 `query` 제거**: `["header", "query"]` → `["header"]`. MCP 스펙(2025-06-18 §249) "MUST NOT in URI query string" 준수. (`lib/oauth.js#getResourceMetadata`)
- **Protected Resource Metadata의 `resource` URI에 `/mcp` 경로 포함**: `${baseUrl}` → `${baseUrl}/mcp`. claude.ai가 `resource` 필드를 MCP 엔드포인트로 사용하여 이전에는 `/`(root)로 POST하다 404를 받던 문제 해결. (`lib/oauth.js#getResourceMetadata`)

### v2.8.4 — name-based DCR client_id + internal keyId binding (2026-04-17)

### Changed

- **`/register` Authorization Bearer 바인딩 전략 변경**: v2.8.3의 API 키 원문을 `client_id`로 사용하는 방식을 폐기. 원문 키가 URL·브라우저 히스토리·프록시 로그에 그대로 노출되는 문제를 해결. 이제 `client_id = "<name>_<keyIdHex8>"` (URL-safe 이름 + UUID 앞 8자 hex suffix)으로 등록한다. `validateRedirectUri` 엄격 검증이 기본 방어선이므로 보안 강도는 동일하게 유지된다. (`lib/handlers/oauth-handler.js`)

### Added

- **`client_name = "apikey:<keyId>"` 내부 바인딩 마커**: 스키마 변경 없이 `oauth_clients.client_name` 필드에 keyId UUID를 인코딩. `/authorize` 경로에서 이 마커를 파싱하여 `validateApiKeyById`로 tenant 격리 컨텍스트를 복원한다.
- **`validateApiKeyById(id)` 신규 함수** (`lib/admin/ApiKeyStore.js`): UUID 기반 API 키 조회. 원시 키 없이 keyId만으로 권한 정보(`keyId`, `name`, `groupKeyIds`, `permissions`, `defaultWorkspace`)를 반환.
- **`validateApiKeyFromDB` 반환 객체에 `name` 필드 추가**: 기존 반환 구조를 확장하여 `name` 필드를 포함. 하위 호환 유지.
- **`bound_key_id` 필드 전파**: `codeData` → `accessData`/`refreshData` → `validateAccessToken` 반환 객체까지 `bound_key_id`가 완전 전파. refresh_token 갱신 시에도 승계됨.
- **`validateAuthentication` bound_key_id 우선 경로** (`lib/auth.js`): OAuth 토큰의 `bound_key_id`가 있으면 `validateApiKeyById`로 1순위 처리. 기존 `is_api_key` 경로는 2순위로 유지 (v2.8.3 호환). non-API-key OAuth 거부는 3순위.
- **신규 메트릭** 3종:
  - `mcp_oauth_bound_client_registered_total`: name-based binding 등록 성공 횟수
  - `mcp_oauth_bound_client_authorized_total`: bound_key_id 경로로 /authorize 진입 횟수
  - `mcp_oauth_bound_client_authenticated_total`: bound_key_id 경로 인증 성공 횟수
- **신규 테스트** (`tests/unit/oauth-name-based-client-id.test.js`): 29개 케이스 (client_id 생성, client_name 마커, backward compat, bound_key_id 전파, refresh_token 승계, validateAuthentication 우선순위, 패턴 매칭 경계 케이스).

### Notes

- v2.8.3에서 전체 API 키 문자열을 `client_id`로 등록한 기존 Redis 토큰은 `bound_key_id=null`로 2순위 `is_api_key` 경로를 통해 정상 동작. backward compat 완전 보장.
- DB 스키마 변경 없음. migration 추가 불필요.

### v2.8.3 — DCR /register API key binding (2026-04-17)

### Fixed

- **DCR /register Authorization 헤더 기반 client_id 바인딩**: claude.ai 등 OAuth DCR 클라이언트가 `POST /register` 요청 시 `Authorization: Bearer <API 키>` 헤더로 보낸 API 키가 유효하면, 해당 API 키 문자열을 `client_id`로 사용하여 등록한다. 이후 `/authorize` 경로에서 `validateApiKeyFromDB`로 자연스럽게 `is_api_key=true` 경로를 타게 되어, Phase 2b의 non-API-key OAuth 거부 정책과 충돌 없이 정상 tenant 격리된 세션을 발급받는다. (`lib/handlers/oauth-handler.js`)

### Notes

- 별도 DB 스키마 변경 없음. 기존 `mmcp_*` 접두 client_id 플로우를 재활용한다.
- Authorization 헤더 없거나 유효하지 않은 토큰이면 기존 랜덤 client_id로 등록하되, 그 클라이언트가 발급받은 토큰은 auth.js의 `REJECT_NONAPIKEY_OAUTH=true` 정책에 의해 여전히 거부된다.

### v2.8.2 — MCP spec compliance + OAuth hardening (2026-04-17)

### Security

- **non-API-key OAuth 클라이언트의 master 권한 취약점 차단**: `is_api_key=false` OAuth 토큰으로 인증 시도 시 `keyId=null` 세션이 생성되어 모든 파편에 master 권한으로 접근할 수 있었던 취약점 차단. `MCP_REJECT_NONAPIKEY_OAUTH=false`로만 기존 동작 복원 가능. (`lib/auth.js`)
- **OAuth auto-registration 기본 비활성화**: `/authorize`에서 미등록 `client_id`가 유효한 `redirect_uri`만 있으면 자동 등록되던 경로 차단. RFC 7591 `POST /register` 엔드포인트 경유 강제. `MCP_ALLOW_AUTO_DCR_REGISTER=true`로만 기존 동작 복원 가능. (`lib/handlers/oauth-handler.js`)

### Added

- **Spec compliance (세션 404)**: `sessionId` 있으나 Redis에 없고 인증도 실패한 경우, 또는 세션 expired 상태인 경우 HTTP 404 Not Found + JSON-RPC `-32000 "Session not found"` 반환. MCP 2025-06-18 스펙 요구사항 준수.
- **Security (Origin 검증)**: `MCP_STRICT_ORIGIN=true` 설정 시 허용 목록(`OAUTH_TRUSTED_ORIGINS` + `ALLOWED_ORIGINS` + 기본 신뢰 도메인) 외 Origin에서 온 요청을 403으로 거부. DNS rebinding 공격 방어. 기본값 `false` (opt-in, 기존 동작 유지).
- **Spec compliance (Protocol-Version)**: initialize 이후 모든 요청에서 `MCP-Protocol-Version` 헤더 검증. 헤더 없으면 2025-03-26 fallback, 미지원 버전이면 400, 세션 negotiatedVersion과 불일치하면 400. initialize 요청은 검증 생략.
- **세션 `negotiatedVersion` 필드**: initialize 응답 완료 시 협상된 프로토콜 버전을 세션 데이터에 저장. 이후 요청의 MCP-Protocol-Version 대조에 활용.
- **`MCP_REJECT_NONAPIKEY_OAUTH` 환경변수** (기본 `true`): non-API-key OAuth 토큰 거부 제어. `false` 설정 시 하위 호환 모드.
- **`MCP_ALLOW_AUTO_DCR_REGISTER` 환경변수** (기본 `false`): OAuth 자동 클라이언트 등록 허용 제어. `true` 설정 시 기존 자동 등록 동작.
- **New env**: `MCP_STRICT_ORIGIN` (기본 `false`).
- **New metrics**: `mcp_session_404_total`, `mcp_origin_rejected_total` (label: `origin`), `mcp_protocol_version_rejected_total` (label: `version`), `mcp_oauth_nonapikey_rejected_total`, `mcp_oauth_auto_register_blocked_total`.

### v2.8.1 — Session integrity + recovery (2026-04-17)

### Added

- **세션 ID 보존 복구**: `lib/sessions.js`에 `createStreamableSessionWithId(sessionId, ...)` 추가. auto-recovery 경로에서 `crypto.randomUUID()` 대신 클라이언트가 보낸 원본 `sessionId`로 세션을 재생성하여 데이터 연속성 보장.
- **keyId 교차 검증 (403)**: 세션 복구 시 Redis의 기존 `keyId`와 재인증된 `keyId`가 불일치하면 403 Forbidden + JSON-RPC `-32000 "Forbidden"` 반환. `recordTenantIsolationBlocked("session_recover_keyid_mismatch")` 호출.
- **Redis 세션 저장 실패 메트릭** (`mcp_redis_session_save_failure_total`, label: `operation`): Redis saveSession catch 경로에서 자동 집계.
- **세션 복구 결과 메트릭** (`mcp_session_recovery_total`, label: `result` = `same_id_success` | `keyid_mismatch` | `not_found` | `new_session`): auto-recovery 분기 전체 관측.
- **세션 idle reflect 메트릭** (`mcp_session_idle_reflect_total`): 24h idle autoReflect 실행 시 카운트.
- **MCP_IDLE_REFLECT_HOURS 환경변수** (기본 24): `cleanupExpiredSessions`에서 이 시간 이상 비활성 세션에 중간 autoReflect 실행.
- **세션 객체 `lastReflectedAt` 필드**: 마지막 reflect 시각 추적. idle reflect 중복 실행 방지.

### Fixed

- **Heartbeat 연속 실패 경로 autoReflect 누락**: `lib/sessions.js`의 heartbeat interval에서 `hbFailures >= SSE_MAX_HEARTBEAT_FAILURES` 시 `session.close()` 직접 호출 대신 `closeStreamableSession(sessionId)`를 경유하도록 수정. 세션 종료 시 autoReflect가 반드시 실행됨.

---

## [2.8.0] - 2026-04-16

### Added — Symbolic Memory Layer (opt-in, 기본 전면 비활성)

v2.7.0 확률론적 검색(FragmentSearch/RRF/Reranker/SpreadingActivation) 위에 feature-flag 기반 심볼릭 검증 계층을 추가. 기존 경로 대체 없음. 검증/해설/advisory warning만 담당. 모든 `MEMENTO_SYMBOLIC_*` 플래그 기본 false → 프로덕션 경로 영향 0건.

**Phase 0: Foundation**
- `lib/symbolic/` 9개 core 모듈 + `lib/symbolic/rules/v1/` 5개 규칙 파일 (SymbolicOrchestrator, ClaimStore, ClaimExtractor, ClaimConflictDetector, LinkIntegrityChecker, ExplanationBuilder, CbrEligibility, PolicyRules, SymbolicMetrics)
- `config/symbolic.js`: Object.freeze 12개 환경변수 (9 boolean 플래그 + `MEMENTO_SYMBOLIC_RULE_VERSION` + `MEMENTO_SYMBOLIC_TIMEOUT_MS` + `MEMENTO_SYMBOLIC_MAX_CANDIDATES`)
- `migration-032-fragment-claims.sql`: `fragment_claims` 테이블 + v2.7.0 migration-031 content-hash 테넌트 격리 패턴 복제 (master NULL / tenant 분리 partial unique 2개) + `validation_warnings` JSONB
- `migration-033-symbolic-hard-gate.sql`: `api_keys.symbolic_hard_gate BOOLEAN DEFAULT false` — 키 단위 opt-in
- `scripts/benchmark-hot-path.js` + `scripts/baseline-v27.json` — 회귀 감시 baseline
- Rollback 파일은 `rollback-migration-NNN-*.sql` 네이밍 (migrate.js auto-pickup glob 회피)

**Phase 1: Shadow Mode + Claim Backfill**
- `RememberPostProcessor.run()` 8단계 `_extractSymbolicClaims`: fire-and-forget. TENANT_ISOLATION_VIOLATION catch 후 `recordGateBlock` + swallow
- `FragmentSearch.search` 라인 88 shadow hook (`observeLatency`)
- `scripts/backfill-claims.js`: 키셋 페이지네이션 + 8 CLI 옵션 (`--batch-size`, `--rate-limit-ms`, `--tenant-key`, `--limit`, `--min-confidence`, `--dry-run`, `--verbose` 등)

**Phase 2: Explainability (첫 사용자 가치)**
- `ExplanationBuilder.annotate(fragments, searchContext)` — 불변 복사 + 싱글톤/DI 양립
- `rules/v1/explain.js`: 6 reason codes (`direct_keyword_match`, `semantic_similarity`, `graph_neighbor_1hop`, `temporal_proximity`, `case_cohort_member`, `recent_activity_ema`), 각 fragment 최대 3개
- `FragmentSearch.search` hook chain: shadow → explain → CBR 순서

**Phase 3: Advisory Link Integrity + Polarity Conflict**
- `LinkIntegrityChecker.checkCycle`: `sessionLinker.wouldCreateCycle` 재사용 (Phase 0.5에서 4-arg 전파 완료). DIRECTIONAL_RELATIONS {caused_by, resolved_by, superseded_by, preceded_by} 외엔 early return
- Caller-side advisory guards 4곳: ConflictResolver.autoLinkOnRemember / .supersede, RememberPostProcessor linked_to Promise.all / _proactiveRecall
- `ClaimConflictDetector`: `ClaimStore.findPolarityConflicts` + severity heuristic (1→low, 2-3→medium, 4+→high) + `memento_symbolic_warning_total` 기록
- `ConflictResolver.checkAssertionConsistency`: 기존 Jaccard 파이프라인 보존 + symbolic polarity 병기. supersedeCandidates 병합 + `validationWarnings` 반환 필드 신설

**Phase 4: Policy Rules + Soft Gating**
- `PolicyRules` 5 predicate (순수 동기, AutoReflect 5원칙과 영역 분리):
  - `decisionHasRationale` (linked_to ≥ 2 OR 근거 키워드)
  - `errorHasResolutionPath` (cause/fix 키워드 OR resolution_status)
  - `procedureHasStepMarkers` (번호/단계 마커)
  - `caseIdHasResolutionStatus` (case_id 있으면 resolution_status 필수)
  - `assertionNotContradictory`
- `MemoryManager.remember` store.insert 직전 훅: violations → `fragment.validation_warnings` 누적, block 금지 (soft gate)
- `migration-033`: `api_keys.symbolic_hard_gate BOOLEAN DEFAULT false` — 키 단위 opt-in hard gate. true인 키에서 PolicyRules violations 발생 시 `SymbolicPolicyViolationError` throw, JSON-RPC 에러 코드 `-32003`, `data.violations` 배열로 위반 rule 이름 전달. 마스터 키(keyId=NULL)는 대상 제외. ApiKeyStore 30초 TTL 캐시 경유로 매 요청 SELECT 회피. DB 조회 실패 시 fail-open(false)으로 폴백

**Phase 5: CBR Constraint Filtering**
- `CbrEligibility` 4 제약 (`tenant_match`, `has_case_id`, `not_quarantine`, `resolved_state`). Prolog 미도입(옵션 A JS-only)
- FragmentSearch `case_mode` 경로 (`sq.caseId` 주입 시) 필터 적용
- SearchParamAdaptor 학습 신호 보호: `rawResultCount`는 pre-filter로 `recordOutcome`, post-filter 차단은 `memento_symbolic_gate_blocked_total{phase=cbr}`로 별도 기록

**Phase 6: ProactiveRecall Gating**
- `RememberPostProcessor._proactiveRecall` overlap ≥ 0.5 분기 내 `_proactiveGateCheck` 삽입
- `rules/v1/proactive-gate.js`: 비용 순 검사 (invalid_target → quarantine → cohort_mismatch → polarity_conflict). detector throw는 fail-open

**Observability**
- Prometheus 메트릭 4종: `memento_symbolic_claim_total`, `memento_symbolic_warning_total`, `memento_symbolic_gate_blocked_total`, `memento_symbolic_latency_seconds`

### Added — LLM Provider Abstraction + Fallback Chain

기존 Gemini CLI 단일 경로였던 5개 caller(AutoReflect, MorphemeIndex, ConsolidatorGC, ContradictionDetector, MemoryEvaluator)를 13 provider fallback chain으로 확장. Gemini CLI 실패/미설치 환경에서도 자동 fallback으로 기능 유지.

**지원 Provider 13종**
- Gemini CLI (기본, 로컬)
- Anthropic, OpenAI, Google Gemini API, Groq, OpenRouter, xAI, Ollama, vLLM, DeepSeek, Mistral, Cohere, ZAI (GLM)

**환경변수**
- `LLM_PRIMARY` — 주 provider 이름 (기본 `gemini-cli`)
- `LLM_FALLBACKS` — JSON 배열. 각 원소 `{provider, apiKey, model, baseUrl?, timeoutMs?, extraHeaders?}`
- `LLM_CB_FAILURE_THRESHOLD` / `LLM_CB_OPEN_DURATION_MS` / `LLM_CB_FAILURE_WINDOW_MS` — Circuit breaker 튜닝
- `LLM_TOKEN_BUDGET_INPUT` / `LLM_TOKEN_BUDGET_OUTPUT` — 선택적 token cap

**설정 예시**
```bash
LLM_PRIMARY=gemini-cli
LLM_FALLBACKS='[
  {"provider":"anthropic","apiKey":"sk-ant-...","model":"claude-opus-4-6"},
  {"provider":"openai","apiKey":"sk-...","model":"gpt-4o-mini"},
  {"provider":"groq","apiKey":"gsk_...","model":"llama-3.3-70b-versatile"}
]'
```

**핵심 동작**
- Fallback chain: primary → JSON 순서대로 순차 시도. 성공 시 즉시 반환
- Circuit breaker: 5회 연속 실패 시 해당 provider 60초 skip (Redis 또는 in-memory, REDIS_ENABLED 자동 분기)
- Prompt redaction: 모든 provider 호출 전 Winston REDACT_PATTERNS 재사용하여 API 키/토큰/세션 쿠키 자동 마스킹
- Token usage: Prometheus `memento_llm_token_usage_total{provider, direction}` 카운터로 집계
- Fatal error (사용자 취소, 명백한 설정 오류)는 즉시 throw. Timeout/429/5xx/parse error는 다음 provider 폴백

**Observability (Prometheus)**
- `memento_llm_provider_calls_total{provider, outcome}`
- `memento_llm_provider_latency_ms{provider}` histogram
- `memento_llm_fallback_triggered_total{primary, fallback}`
- `memento_llm_token_usage_total{provider, direction}`

**Backward compatibility**
- 기존 `geminiCLIJson`/`isGeminiCLIAvailable` API는 thin shim으로 유지 (5 caller 수정 0건)
- LLM env var 미설정 시 Gemini CLI legacy 경로 그대로 사용 (회귀 0건)
- 임베딩 provider(`EMBEDDING_PROVIDER`) 경로는 완전 별개로 유지
- `runGeminiCLI` 시그니처 불변 (GeminiCliProvider 내부에서 사용)

**보안 주의**
- 외부 LLM 사용 시 사용자 파편 content가 해당 업체 서버로 전송됨
- 패턴 기반 redaction 적용: `sk-...`, `sk-ant-...`, `gsk_...`, `Bearer ...`, `mmcp_...`, `mmcp_session=...` 등 자동 마스킹
- 도메인 특화 PII(이름, 주소 등)는 마스킹 대상 아님 — 운영자가 프롬프트 민감도 판단 필요
- 외부 provider 차단: `LLM_FALLBACKS`에 해당 provider를 포함하지 않으면 됨

### Security — Tenant Isolation Hardening

- **Phase 0.5: SessionLinker.wouldCreateCycle keyId 4-arg 전파**: v2.7.0 9260ff2 tenant isolation 14건 수정이 놓친 사각지대 봉인 — API 키 사용자 컨텍스트의 cycle 탐색이 cross-tenant fragment를 경유하던 결함 제거. `store.isReachable` 4-arg 시그니처 확장. `SessionLinker.autoLinkSessionFragments`, `ReflectProcessor:222`, `MemoryManager._autoLinkSessionFragments/_wouldCreateCycle` wrapper 전수 수정
- **회귀 가드**: `tests/unit/tenant-isolation.test.js` 신규 6건 (cross-tenant cycle 차단 grep 기반)

### Fixed

- `migration-032` `fragment_id` 타입 정정: UUID → TEXT (fragments.id 타입 일치, 4e1d003)
- dead indirection 정리: migration-033 rollback 파일 네이밍 회피 (9678392)
- **Phase 4 validation_warnings 응답 누락 수정**: `MemoryManager.remember()` return shape에 `validation_warnings: string[]` (rule 이름 배열) 추가. violations 없을 경우 필드 자체 생략 (e960baa)
- **fragments.validation_warnings DB 영속화 수정**: `FragmentWriter.insert` INSERT 컬럼 목록에 `validation_warnings` 추가, `$25::jsonb` 파라미터로 rule 이름 string[] JSON 저장. embedding placeholder $25 → $26 이동 (8a7efe9)
- **tool_recall explanations passthrough 수정**: `tool_recall` 응답 fragment shape에 `explanations` 필드 추가 (`Array.isArray && length > 0` 조건 선택적 포함). `FragmentSearch.search`가 `ExplanationBuilder.annotate`로 주입한 값 passthrough 완성 (aebd16e)
- **Hard gate 에러 경로 수정**: `tool_remember` catch 블록에 `SymbolicPolicyViolationError` 전파 분기 추가. JSON-RPC 최상위 catch가 `-32003` 프로토콜 에러로 매핑 (`data.violations: string[]` 포함). 기존 응답 `{success: false, code: SYMBOLIC_POLICY_VIOLATION}`은 도구 에러(MCP 에러)이며 프로토콜 에러 아님 — 수정으로 실측 동작이 CHANGELOG/SKILL.md 기술과 일치 (aebd16e)
- **tool_link advisory cycle check 배선**: `tool_link`에 `mgr.linkChecker.checkCycle` advisory 호출 추가. `hasCycle=true` 시 warn 로그 + `symbolicMetrics.recordWarning` 자동 발동. 링크 차단 없음 (fail-open) (aebd16e)
- **Prometheus /metrics auth 요구사항 문서화**: Bearer 헤더 없이 GET /metrics 호출 시 401 반환 — 의도된 보안 동작. 운영 문서(`docs/operations/symbolic-hard-gate.md`)에 한 줄 명시 (d6f52b0)

### Migration Guide (v2.7.0 → v2.8.0)

**기본 시나리오 (회귀 0건 보장)**
- `npm run migrate` 실행: migration-032, migration-033 적용 — 스키마 확장만 수행, 기본 플래그 false 상태 유지 → 기존 동작과 완전 동일

**Symbolic 계층 단계적 활성화 순서 (권장)**
1. `MEMENTO_SYMBOLIC_ENABLED=true` — 마스터 킬 스위치 해제
2. `MEMENTO_SYMBOLIC_SHADOW=true` + `MEMENTO_SYMBOLIC_CLAIM_EXTRACTION=true` — Phase 1 shadow mode로 claim 축적 확인
3. `scripts/backfill-claims.js` 실행으로 기존 파편 claim 백필 (옵션: `--dry-run` 선행)
4. `MEMENTO_SYMBOLIC_EXPLAIN=true` — Phase 2 recall 응답 explanation 필드 공개
5. `MEMENTO_SYMBOLIC_LINK_CHECK=true` + `MEMENTO_SYMBOLIC_POLARITY_CONFLICT=true` — Phase 3 advisory warning
6. `MEMENTO_SYMBOLIC_POLICY_RULES=true` — Phase 4 soft gating (validation_warnings 누적만, block 없음)
7. `MEMENTO_SYMBOLIC_CBR_FILTER=true` + `MEMENTO_SYMBOLIC_PROACTIVE_GATE=true` — Phase 5/6 제약 필터
8. 필요 시 개별 API 키에 `api_keys.symbolic_hard_gate=true` 설정으로 hard gate 전환
9. 필요 시 `UPDATE agent_memory.api_keys SET symbolic_hard_gate=true WHERE id=<uuid>`로 특정 키를 hard gate로 전환. 캐시 무효화는 최대 30초 후 자동 반영

**신규 응답 필드**
- `remember` 응답: `validation_warnings: string[]` — rule 이름 배열 (e.g. `["decisionHasRationale"]`). violations 없으면 필드 생략. hard gate 위반 시 필드 대신 JSON-RPC `-32003` 에러 반환.
- `recall` 응답 fragment: `explanations: [{code: string, detail: string, ruleVersion: string}]` — 파편이 검색된 이유 (MEMENTO_SYMBOLIC_EXPLAIN=true 시). 없으면 필드 생략.
- Hard gate 에러: `{"error": {"code": -32003, "message": "...", "data": {"violations": ["ruleName", ...], "fragmentType": "..."}}}` — MCP 도구 에러가 아닌 JSON-RPC 프로토콜 레벨 에러.

## [2.7.0] - 2026-04-10

### Security (Breaking Changes)
- **Fail-closed authentication**: `MEMENTO_ACCESS_KEY` 미설정 시 서버 기동 거부. `MEMENTO_AUTH_DISABLED=true` 명시 opt-in으로만 우회. (78e59d1)
- **OAuth silent consent 제거**: 모든 authorize 요청은 consent 화면 경유 필수. `OAUTH_TRUSTED_ORIGINS` 기본값 빈 배열. (bcef71b)
- **CORS fail-closed**: `ALLOWED_ORIGINS`/`ADMIN_ALLOWED_ORIGINS` 미설정 시 same-origin만 허용 (이전: 모든 origin 허용). (517c76a)
- **RBAC default-deny**: 알려지지 않은 도구는 `{ allowed: false }` 반환. 18개 도구 전체 맵핑 완료. (d97738a)
- **content_hash 테넌트 격리**: 전역 UNIQUE 인덱스 → `(key_id, content_hash)` partial unique 2개로 전환. cross-tenant ON CONFLICT 경로 차단. migration-031 필요. (83859fd, aed5a55)
- **_keyId 클라이언트 위조 방어**: tools/call 진입부에서 클라이언트 전송 `_keyId/_groupKeyIds` 무조건 delete 후 서버 인증값으로 재주입. (236c7d4)
- **FragmentReader.getById 시그니처 확장**: `(id, agentId)` → `(id, agentId, keyId, groupKeyIds)` SQL 레벨 key_id 필터 추가. 모든 호출부 전수 수정. (e1555ed)
- **GraphLinker/ContradictionDetector key_id 격리**: supersession/contradiction 쿼리에 cross-tenant 차단. (92589ad, aa48a24)
- **LinkStore/CaseEventStore/RememberPostProcessor key_id 필터**: traversal·소유권·증거 쿼리 격리. (9260ff2, fd8dbdc, bde6341)
- **GraphNeighborSearch**: `key_id IS NULL` master 노출 제거 + `::int[]` → `::text[]` 타입 수정. (1981331)
- **OAuth access token TTL**: `OAUTH_TOKEN_TTL_SECONDS` (기본 2592000 = SESSION_TTL_MINUTES*60, 30일) + `OAUTH_REFRESH_TTL_SECONDS` (기본 5184000, 60일). 세션 TTL과 연동. (24d38ce)
- **OAuth/Admin rate limit**: `/register`, `/token`, `/authorize`, `/admin/auth`, `/admin/keys`, `/admin/import`에 IP 기반 rate limit + body cap 적용. (fe009cd)
- **TemporalLinker groupKeyIds 수용**: cross-tenant temporal 링크 생성 차단. (2780860)

### Fixed
- **그룹 조회 실패 4건 수정**:
  - `FragmentReader.searchByKeywords/searchByTopic/searchBySemantic` SELECT 절에 `key_id` 컬럼 추가 (d65e656)
  - 세션 복원 시 `groupKeyIds` null 폴백 — `ApiKeyStore.getGroupKeyIds()` 재조회 (4117278, 5291b4f)
  - `FragmentIndex.keyNs` 배열 처리 — per-namespace SUNION으로 L1 캐시 회복 (ae3a6e6)
  - `search_param_thresholds.key_id` INTEGER → TEXT 마이그레이션 (2661394, 8f693b6)
- **admin-overview-render.test.js ESM 호환**: `AdminEsmLoadError` sentinel + `describe.skip` (0b85384)

### Added
- **OpenAPI 3.1.0**: `GET /openapi.json` — master=35 paths 전체, API key=권한 필터링. `ENABLE_OPENAPI=true`로 활성화. (dc39ca4)
- **AutoReflect 개선**: `_shouldSkipReflect` (명시적 파편 세션 skip), `_buildGeminiPrompt` (자기완결성 5원칙 주입), `_reflectMinimal` 제거. (7834f4e~d7fa815)
- **remember/reflect 스키마 강화**: 자기완결성 5대 기준(대명사 해소, 구체 엔티티/수치, 메타 금지, 원자성, 인과 결합 예외) + 6개월 판단 테스트. (eadcca1)
- **거부 경로 Prometheus 카운터 4종**: `memento_auth_denied_total`, `memento_cors_denied_total`, `memento_rbac_denied_total`, `memento_tenant_isolation_blocked_total`. (a35d185)
- **Winston 로그 redactor**: Authorization/API 키/세션 토큰/OAuth 코드/content 마스킹. (f589536)
- **SSE 연결 안정성 강화**:
  - Heartbeat failure detection: `SSE_MAX_HEARTBEAT_FAILURES`(기본 3) 연속 실패 시 세션 자동 종료. write backpressure 및 예외 감지
  - Proxy 호환성: `X-Accel-Buffering: no` 헤더로 nginx/reverse proxy SSE 버퍼링 방지
  - `sseWrite()` atomic write + boolean 반환으로 write 실패 graceful 처리
  - Server socket tuning: `keepAliveTimeout=0`, `headersTimeout=0`, TCP keep-alive 60s, `TCP_NODELAY`
  - 환경변수: `SSE_HEARTBEAT_INTERVAL_MS`(25000), `SSE_MAX_HEARTBEAT_FAILURES`(3), `SSE_RETRY_MS`(5000)

### Migration Guide (v2.6.0 → v2.7.0)
- `MEMENTO_ACCESS_KEY` 필수 — 미설정 시 서버 기동 거부. 개발용: `MEMENTO_AUTH_DISABLED=true`
- `ALLOWED_ORIGINS` 미설정 시 same-origin만 허용. 기존 cross-origin 클라이언트는 명시적 설정 필요
- OAuth 기존 토큰은 최대 30일 TTL까지 유효. 갱신 시 consent 화면 1회 경유
- `npm run migrate` 실행: migration-030 (search_param_thresholds 타입), migration-031 (content_hash 격리)
- `OAUTH_TOKEN_TTL_SECONDS` (기본 2592000, SESSION_TTL_MINUTES*60) / `OAUTH_REFRESH_TTL_SECONDS` (기본 5184000) 환경변수

## [2.6.0] - 2026-04-07

### Added
- **CBR (Case-Based Reasoning)**: `recall(caseMode=true)` — 유사 파편에서 case_id를 추출하여 (goal, events, outcome, resolution_status) 트리플로 반환. 과거 해결 사례 재활용. CaseRecall 모듈 신규 (`lib/memory/CaseRecall.js`)
  - 가드레일: HARD_MAX_CASES=10, MAX_EVENTS_PER_CASE=20, MAX_EVENT_SUMMARY_LEN=120 (~24KB 상한)
  - `maxCases` 파라미터 (기본 5, 상한 10)
- **depth 필터**: `recall(depth="high-level"|"detail"|"tool-level")` — Planner/Executor 역할별 검색 깊이 제어
  - high-level: decision/episode만 반환 (고수준 계획 참조)
  - tool-level: procedure/error/fact만 반환 (구체적 실행 절차)
- `get_skill_guide(section="cbr")`: SKILL.md CBR 섹션 매핑 추가

### Documentation
- SKILL.md: v2.5.7 현행화 — CBR 활용 가이드, depth 전략, recall 파라미터 3개, 트리거 3개 추가
- aiInstructions: caseMode/depth/maxCases 사용 예시 추가
- api-reference.md: recall 도구 섹션 + caseMode 응답 JSON 예시
- architecture.md: CBR/Reconsolidation/SpreadingActivation/Security/ESM/Graph 6개 섹션 추가
- README.md: v2.5.7 기능 목록 갱신

## [2.5.7] - 2026-04-07

### Security
- **Tenant Isolation**: `key_id IS NULL OR key_id = $N` 패턴 14건 전수 제거 — API 키 사용자가 마스터(key_id=NULL) 파편에 접근/수정/삭제 가능했던 취약점 수정
  - FragmentWriter: deleteMany, patchAssertion
  - MemoryManager: toolFeedback EMA 업데이트
  - CaseEventStore: getByCase, getBySession
  - HistoryReconstructor: _fetchTimelineParameterized
  - CaseRewardBackprop: backprop (TEXT 타입 불일치 동시 해결)
  - ConflictResolver, SpreadingActivation, reconstruct.js 추가 발견 3건
- **Cross-tenant write 차단**: findCaseIdBySessionTopic/findErrorFragmentsBySessionTopic/updateCaseId/touchLinked에 keyId 격리 필터 추가

### Added
- `tests/unit/tenant-isolation.test.js`: grep 기반 회귀 방지 가드 — `key_id IS NULL OR key_id` 패턴 자동 탐지

### Refactored
- **Admin UI ESM 모듈화**: admin.js 4,860줄 → 58줄 엔트리포인트 + 13개 도메인별 ESM 모듈 (번들러 없이 브라우저 네이티브 ESM)
  - modules/: state, api, ui, format, auth, layout, overview, keys, groups, sessions, graph, logs, memory
  - index.html: `<script type="module">` 전환

### Performance
- **Knowledge Graph 렌더링 최적화**:
  - 시뮬레이션/드래그 중 SVG blur 필터 비활성화, 안정화 후 복원 (~70% 프레임 비용 감소)
  - 인접맵(adjMap) 사전 구축: hover 시 O(L) → O(1) 링크 하이라이트
  - 위성 rAF 제어: 시뮬레이션 중 정지, document.hidden 시 중단
  - tick 핸들러 경량화: ring rotate 1회 적용, alphaDecay 0.05 수렴 가속
- **행성 크기 ±15% 결정적 난수**: fragRng 기반 nodeR jitter 적용

## [2.5.6] - 2026-04-07

### Added
- **ProactiveRecall**: remember() 호출 시 키워드 오버랩(>=50%) 기반 유사 파편 자동 `related_to` 링크 생성. RememberPostProcessor fire-and-forget 단계로 추가. (`b90cc83`)
- **CaseRewardBackprop**: `verification_passed` / `verification_failed` case 이벤트 시 증거 파편 importance를 DB 원자적 UPDATE로 역전파. +0.15(passed, quality_verified=true) / -0.10(failed). CaseEventStore.append() fire-and-forget 훅. (`c15a03c`, `75ef107`)
- **SearchParamAdaptor**: key_id x query_type x hour 조합별 minSimilarity 온라인 학습. 단일 원자적 UPSERT (TOCTOU-free). 대칭 학습률 -0.01/+0.01, 범위 [0.10, 0.60], MIN_SAMPLE=50. FragmentSearch._searchL3()에 통합. (`4271a3f`, `86bd4db`)
- **migration-029**: `agent_memory.search_param_thresholds` 테이블 (key_id NOT NULL DEFAULT -1, UNIQUE(key_id, query_type, hour_bucket))

### Fixed
- CaseRewardBackprop: fragments 테이블에 `updated_at` 컬럼 없음 -> SET 절에서 제거 (`75ef107`)

## [2.5.3] - 2026-04-06

### Fixed
- `search_events.session_id` 미기록: `MemoryManager.recall()` → `FragmentSearch.search()` 호출 시 sessionId 누락 수정
- `search_events` 빈 `search_path` 326건: non-text 검색 경로에서 L2 결과 0건일 때 searchPath 미기록 수정
- `SearchEventRecorder` INSERT에서 `used_rrf`/`rrf_used` 동일값 이중 삽입 수정

### Removed
- `search_events.rrf_used` 컬럼 제거 — `used_rrf`로 단일화 (migration-028)
- `fragments.superseded_by` dead 컬럼 제거 — `fragment_links` 기반으로 완전 대체 (migration-028)

### Changed
- migration-028+029+031 → `migration-028-v253-improvements.sql` 단일 파일로 통합

## [2.5.2] - 2026-04-05

### Refactored
- `MemoryManager.js` 1,790줄 → 904줄 (-49.5%):
  - `ContextBuilder` 추출 (context 330줄 → build() 위임)
  - `ReflectProcessor` 추출 (reflect 220줄 + _buildEpisodeContext + _saveTaskFeedback)
  - `BatchRememberProcessor` 추출 (batchRemember 247줄, Phase A/B/C 구조 유지)
  - `QuotaChecker` 추출 (API 키 파편 할당량 검사)
  - `RememberPostProcessor` 추출 (remember 후처리 파이프라인)
- `http-handlers.js` 864줄 → 21줄 re-export:
  - `lib/handlers/mcp-handler.js` (Streamable HTTP)
  - `lib/handlers/sse-handler.js` (Legacy SSE)
  - `lib/handlers/health-handler.js` (Health/Metrics)
  - `lib/handlers/oauth-handler.js` (OAuth 2.1)
  - `lib/handlers/_common.js` (공통 유틸리티)

### Added
- `EmbeddingCache`: 쿼리 임베딩 Redis 캐시 (키: `emb:q:{sha256}`, TTL 1h, Float32Array 바이너리)
- `migration-028`: 복합 인덱스 `(agent_id, topic, created_at DESC)` + `(key_id, agent_id, importance DESC) WHERE valid_to IS NULL`
- `config/validate-memory-config.js`: 메모리 설정 런타임 검증
- `tests/README.md`: 테스트 계층 규칙 문서

### Fixed
- `ReflectProcessor`: errors_resolved 파편에 `resolution_status='resolved'` 자동 세팅
- `ReflectProcessor`: open_questions 파편에 `resolution_status='open'` 자동 세팅
- `ReflectProcessor`: 모든 reflect 생성 파편에 `session_id` 전파

### Performance
- `ConsolidatorGC.compressOldFragments()`: KNN N+1 쿼리 → BATCH_SIZE=20 Promise.all 병렬
- `FragmentSearch._searchL3()`: EmbeddingCache 적용으로 반복 쿼리 임베딩 생성 제거

## [2.5.1] - 2026-04-04

### Added
- `context()`: `_memento_hint` 필드 추가 — AI 능동 행동 유도 (active_errors / empty_context signal)
- `context(structured=true)`: `rankedInjection` 필드 추가 — anchor 고정 + 복합 점수(importance×0.6 + ema_activation×0.4) 정렬 슬라이스
- `tool_recall`: `_memento_hint` 필드 추가 — no_results / stale_results / consider_context signal
- `config/memory.js`: `rankWeights` 설정 추가 (importance: 0.6, ema_activation: 0.4)
- `SKILL.md`: curl 직접 호출 섹션, 능동 활용 트리거 섹션, 안티패턴 섹션 추가
- `lib/tools/memory-schemas.js`: `get_skill_guide` section 옵션에 `triggers`, `antipatterns` 추가
- `lib/tools/memory.js`: SKILL_SECTIONS에 `triggers`, `antipatterns` regex 추가

### Fixed
- `oauth.js`: `issuer` 및 `authorization_servers` URL에서 `/oauth` 서픽스 제거 — RFC 8414 준수
- `oauth.js`: 등록되지 않은 client_id + trusted redirect_uri 조합 허용 (anonymous client) — claude.ai 등 DCR 없이 접근하는 클라이언트 지원
- `server.js`: `/.well-known/oauth-authorization-server` 경로 추가 (기존 `/oauth` 서픽스 경로 유지)
- `lib/tools/memory.js`: `experiential` SKILL_SECTIONS regex가 이후 섹션을 삼키는 버그 수정

## [2.5.0] - 2026-04-03

### Fixed (보안 / 정확성)
- `FragmentReader.getById/getByIds/searchBySource`: `valid_to IS NULL` 필터 누락 — superseded 파편이 조회에 노출되는 버그 수정
- `FragmentIndex.warmup()`: `valid_to IS NULL` 조건 추가, 만료 파편이 L1 캐시를 오염시키는 버그 수정
- `handleMcpDelete()`: session 삭제 시 소유자 검증 누락 수정 — 미인증 401, 타 키 삭제 시도 403 반환, master key bypass
- `GraphNeighborSearch`: keyId 타입 정규화 (`Array.isArray` guard), `key_id = ANY($4::int[])` 타입 안전성 수정
- `TemporalLinker`: `keyId = ANY($n)` → `keyId = $n` 단일 정수 등치로 수정
- `CaseEventStore.append()`: `sequence_no` 할당에 `FOR UPDATE` 잠금 추가, 동시 INSERT 경쟁 조건 방지
- `MemoryManager.toolFeedback()`: `keyId` 격리 추가, EMA 업데이트가 cross-key로 적용되는 버그 수정
- `MemoryManager.amend()`: `groupKeyIds` 소유권 검증 추가

### Fixed (데이터 정합성)
- `MemoryManager.batchRemember()`: INSERT SQL 8개 컬럼 누락 수정 (`context_summary`, `session_id`, `case_id`, `goal`, `outcome`, `phase`, `resolution_status`, `assertion_status`)
- `MemoryManager.batchRemember()` TOCTOU: quota 체크 트랜잭션과 INSERT 트랜잭션 분리로 인한 경쟁 조건 완화 — INSERT 트랜잭션 내 `FOR UPDATE` 재잠금 + 잔여 슬롯 재확인

### Fixed (성능 / N+1)
- `FragmentSearch._tryHotCache`: `for await` → `Promise.all`, Redis 직렬 호출 병렬화
- `FragmentSearch._cacheFragments`: `for await` → `Promise.all`
- `FragmentIndex.warmup()`: 순차 indexing → 50개 chunk `Promise.all` 병렬화
- `MemoryManager.reflect()`: `Promise.allSettled` 병렬 insert 도입
- `MemoryManager.context()`: `for await` → `Promise.all`
- `MemoryManager.forget(topic)`: Redis deindex `Promise.all` + 단일 `deleteMany()` 일괄 삭제
- `tool_recall includeContext`: O(N·K) 순차 `searchBySource` → 세션 ID dedup + `Promise.all` + Map 조회 O(K)

### Fixed (세션)
- `sessions.js validateStreamableSession()`: Redis 복원 시 TTL 갱신 및 `lastAccessedAt`/`expiresAt` 재설정 누락 수정 — 서버 재시작 후 복원된 세션이 즉시 만료되는 버그 수정

### Added
- `ReconsolidationEngine.js`: fragment_links weight/confidence 동적 갱신 엔진
  - `reconsolidate(linkId, action, opts)`: reinforce/decay/quarantine/restore/soft_delete 5종 action, 단일 트랜잭션
  - `quarantineAdjacentLinks(fromId, toId, keyId)`: contradicts 감지 시 인접 related/temporal 링크 soft quarantine
  - 동일 link 60초 내 재감쇠 방지 rate-limit (`lastDecayAt` Map)
- `EpisodeContinuityService.js`: reflect() 후 episode 파편 간 preceded_by 엣지 자동 생성
  - `linkEpisodeMilestone(episodeFragmentId, agentId, keyId, sessionId)`: idempotency_key 기반 중복 방지
  - `lastEventByAgent` in-memory 캐시로 직전 이벤트 조회 쿼리 절감
- `SpreadingActivation.js`: contextText 기반 비동기 활성화 전파 (ACT-R 모델)
  - `activateByContext(contextText, agentId, keyId, sessionId)`: 키워드 추출 → 1-hop 그래프 확장 → activation_score boost
  - `activationQueue` 비동기 큐 + `drainQueue()`: DB pool 과점유 방지
  - 10분 TTL 캐시(`ACTIVATION_CACHE`)로 세션 내 중복 활성화 방지
- migration-027-v25-reconsolidation-episode-spreading.sql (구 027~030 통합):
  - `fragment_links`: confidence NUMERIC(4,3), decay_rate NUMERIC(6,5), deleted_at, delete_reason, quarantine_state 컬럼 추가
  - `link_reconsolidations` 테이블: action별 weight/confidence 변경 이력
  - `case_events`: idempotency_key TEXT NULL 컬럼 + UNIQUE 인덱스
  - `idx_fragments_keywords_gin`: GIN 인덱스 (WHERE valid_to IS NULL), Spreading Activation 성능용
  - `idx_fragment_links_active`: (from_id, to_id, relation_type) WHERE deleted_at IS NULL
  - `idx_case_event_edges_preceded_by`: preceded_by 엣지 전용 인덱스
- `recall` 파라미터 `contextText` 추가: SpreadingActivation 사전 활성화 트리거 (ENABLE_SPREADING_ACTIVATION=true 시 동작)
- `tool_feedback` ENABLE_RECONSOLIDATION 연동: fragment_ids 지정 시 relevant=false → decay, relevant=true → reinforce action
- `ConflictResolver.checkAssertionConsistency()`: ENABLE_RECONSOLIDATION=true 시 `quarantineAdjacentLinks` 호출
- `GraphNeighborSearch`: fragment_links JOIN에 `AND fl.deleted_at IS NULL` 추가 — soft-deleted 링크 제외
- `MemoryManager.reflect()`: `EpisodeContinuityService.linkEpisodeMilestone()` fire-and-forget 호출
- `MemoryManager.recall()`: `SpreadingActivation.activateByContext()` fire-and-forget 사전 활성화
- feature flags: `ENABLE_RECONSOLIDATION` (기본 false), `ENABLE_SPREADING_ACTIVATION` (기본 false), `ENABLE_PATTERN_ABSTRACTION` (기본 false)
- `FragmentWriter.deleteMany(ids, agentId, keyId)`: fragment_links, linked_to 정리 후 일괄 삭제
- `FragmentStore.deleteMany()`: FragmentWriter.deleteMany 위임

## [2.4.0] - 2026-04-03

### Added
- `reconstruct_history` MCP tool: case_id/entity 기반 시간순 서사 재구성, BFS 인과 체인, case_events DAG 포함 반환 (HistoryReconstructor, migration-026 연동)
- `search_traces` MCP tool: fragments + search_events grep-like 탐색 (event_type/entity_key/keyword/case_id/session_id/time_range 필터, 기본 limit 20)
- `remember` 파라미터 6개 추가: `caseId`, `goal`, `outcome`, `phase`, `resolutionStatus`, `assertionStatus` (migration-025 연동)
- migration-025: fragments에 `case_id`, `goal`, `outcome`, `phase`, `resolution_status`, `assertion_status` 컬럼 추가 (`assertion_status` 기본값 `observed`)
- migration-026: `case_events`(semantic milestone) + `case_event_edges`(DAG, edge_type: caused_by/resolved_by/preceded_by/contradicts) + `fragment_evidence`(증거 조인) 테이블
- `CaseEventStore`: append/addEdge/addEvidence/getByCase/getBySession/deleteExpired 메서드
- `ConflictResolver.checkAssertionConsistency()`: Jaccard 유사도 기반 assertion 자동 분류 (비동기 fire-and-forget)
- `RERANKER_MODEL` 환경변수: `minilm`(기본) / `bge-m3` 선택 가능 (한국어 사용자 bge-m3 권장)
- Cloudflare Workers AI embedding provider 지원 (`CF_ACCOUNT_ID` + `CF_API_TOKEN`)

### Fixed
- workspace isolation: L1 HotCache bypass — `_executeSearch`에 RRF merge 후 workspace post-filter 추가 (cache miss fragments는 workspace 필드 미보장)
- workspace isolation: `FragmentReader.getByIds` SELECT에 workspace 컬럼 누락으로 모든 반환 파편의 workspace가 `undefined` → NULL 취급되는 버그 수정
- workspace isolation: `_searchL2` L1-miss 경로의 `getByIds` 결과에 workspace 후처리 필터 미적용 수정
- `recall` 응답 직렬화에 workspace 필드 누락 수정 (fragments 항목에 `workspace` 필드 추가)
- `reconstruct.js tool_reconstructHistory`: HistoryReconstructor 반환값에서 `case_events`, `event_dag` 필드 누락으로 MCP 응답에서 0/null 반환되던 버그 수정 (df2ebab)
- `HistoryReconstructor`: 임시 디버그 `logInfo` 제거, `logWarn`만 유지
- `_fetchTimelineParameterized` key_id isolation: `(f.key_id IS NULL OR f.key_id = $n)` → `($n::text IS NULL OR f.key_id = $n)` 수정 (master key null 전달 시 모든 파편 노출 방지)

### Changed
- Session TTL default 240min → 43200min (30일 슬라이딩 윈도우)
- Reranker: external 서비스 연속 3회 실패 시 in-process 모드 자동 전환
- TemporalLinker: API 키 격리 (keyId 기반 `key_id = ANY($n)` 필터), 링크 생성 `Promise.all` 병렬화
- server.js: 시작 시 `preloadReranker()` 비차단 호출 (fire-and-forget)

## [2.3.0] - 2026-04-02

### Added
- OAuth MCP compliance: RFC 7591 Dynamic Client Registration, auto-approve for trusted origins, consent screen
- API key usable as OAuth client_id for Claude.ai/ChatGPT Web Integration
- Trusted origin-based redirect_uri validation (claude.ai, chatgpt.com, platform.openai.com, copilot.microsoft.com, gemini.google.com)
- WWW-Authenticate header with resource_metadata on 401 responses
- Admin UI: daily-limit inline edit, permissions toggle, fragment_limit edit, group/status filters
- Knowledge graph: episode type (pink + glow), limit slider up to 10,000
- get_skill_guide tool: returns SKILL.md optimization guide (full or by section)
- Auto-update: check_update/apply_update tools, `memento update` CLI
- Session auto-recovery with keyId/groupKeyIds preservation
- Keyword rules in aiInstructions: project name + hostname
- migration-021-oauth-clients.sql, OAuthClientStore.js
- DEFAULT_DAILY_LIMIT, DEFAULT_PERMISSIONS, DEFAULT_FRAGMENT_LIMIT env vars
- OAUTH_TRUSTED_ORIGINS env var for origin-based redirect validation
- **Workspace isolation** (`migration-024`): `fragments.workspace` column partitions memories by project/role/client within the same API key. `api_keys.default_workspace` auto-tags on `remember` and auto-filters on `recall`/`context`. Search filter: `(workspace = $X OR workspace IS NULL)` — NULL fragments remain globally visible.
- Admin: `PATCH /keys/:id/workspace` endpoint to configure default workspace per key.
- MCP tools: `workspace` optional parameter added to `remember`, `recall`, `context`, `batch_remember`.
- DB: migration-024 — `fragments.workspace VARCHAR(255)`, `api_keys.default_workspace VARCHAR(255)`, composite index `(key_id, workspace)` and partial index `(workspace)`.

### Fixed
- Session TTL default 60min -> 240min
- Redis TTL sync: dynamic remaining time instead of fixed CACHE_SESSION_TTL
- SSE disconnect: preserve session (clear SSE response only)
- OAuth refresh_token: propagate is_api_key flag
- updateTtlTier: key_id isolation to prevent cross-key TTL modification
- Default API key permissions: read-only -> read+write
- Admin login: form POST + 302 redirect (SameSite=Lax)
- Static asset cache: Cloudflare CDN cache busting with timestamp query string
- recall schema: episode added to type enum
- memory-schema.sql CHECK constraints: episode, co_retrieved, short

### Documentation
- 13 docs synced: configuration, api-reference, INSTALL, architecture, admin-console-guide, internals, README (ko/en)
- SKILL.md rewritten: search decision tree, episode guide, multi-platform, token budget
- CHANGELOG.md synced with v2.3.0

## [2.2.1] - 2026-03-31

### Fixed
- migrate.js: pgvector 스키마 자동 감지 및 search_path 설정 추가. 스키마 이름이 하드코딩된 `vector_cosine_ops` 참조를 제거하여 표준 환경(public 스키마) 호환 복구
- migrate.js: dotenv로 .env 자동 로드. `POSTGRES_*` 변수로 `DATABASE_URL` 자동 구성하여 수동 지정 불필요

### Documentation
- README 한/영: 간소화된 업데이트 절차 추가 (`git pull → npm install → npm run migrate`)
- .env.example: `PGVECTOR_SCHEMA` 자동 감지 설명 강화

## [2.2.0] - 2026-03-31

### Added
- Consolidator per-stage duration metrics with `timedStage` wrapper (admin /stats `lastConsolidation`)
- Scheduler job registry for background task observability (`scheduler-registry.js`, admin /stats `schedulerJobs`)
- Per-layer search latency tracking: L1/L2/L3 ms recorded in search_events (admin /stats `pathPerformance`)
- Redis index warmup on server start (`FragmentIndex.warmup()`, eliminates cold-start L1 misses)
- API key fragment quota system (default 5000, `FRAGMENT_DEFAULT_LIMIT` env var)
- Episode fragment contextSummary auto-generation in reflect

### Fixed
- path-to-regexp ReDoS vulnerability (GHSA-j3q9, GHSA-27v5)
- L1 cache miss rate measurement: text-only queries no longer counted as L1 miss
- Quota check double-release bug
- migrate.js strips inner BEGIN/COMMIT for transactional safety
- migration-019: schema-qualified `vector_cosine_ops`

### Changed
- HNSW index: ef_construction 64→128, ef_search=80 session-level (migration-019)
- Added migration-020: search_events layer latency columns

### Documentation
- Tool count corrected 12→13 across all docs
- MCP instructions: recommend episode fragments with contextSummary in reflect

## [2.1.0] - 2026-03-29

### Added
- Episodic memory: episode type (1000자, 서사/맥락 기억), context_summary 선택 필드
- Episodic memory: session_id 기반 시간 인접 번들링 (includeContext=true)
- Episodic memory: reflect narrative_summary → episode 파편 자동 생성
- migration-017-episodic.sql: type CHECK 확장, context_summary/session_id 컬럼
- docs/architecture.md: 시스템 구조, DB 스키마, 3계층 검색, TTL 계층
- docs/configuration.md: 환경 변수, MEMORY_CONFIG, 임베딩 Provider, 테스트
- docs/api-reference.md: HTTP 엔드포인트, 프롬프트, 리소스, 사용 흐름
- docs/internals.md: MemoryEvaluator, MemoryConsolidator, 모순 탐지
- docs/cli.md: CLI 9개 명령어
- docs/benchmark.md: LongMemEval-S 벤치마크 상세 분석 리포트
- README/README.en: 벤치마크 성능 요약 섹션 (recall@5 88.3%, QA 45.4%)
- docs/*.en.md: 영문 분리 문서 6개 (architecture, configuration, api-reference, internals, cli, benchmark)
- docs/benchmark.md: 벤치마크 리포트 한국어 번역
- README: Memory vs Rules 섹션 추가

### Changed
- README.md: 1,486줄 → 166줄 입문 가이드로 재작성
- README.en.md: 한국어 README와 1:1 구조 동기화 재작성
- MCP serverInfo version 1.7.0 → 2.0.1, instructions에 episode type/includeContext 설명 추가
- Token budget: chars/4 추정 → js-tiktoken 정밀 계산으로 개선
- quickstart.md: memory-schema.sql → npm run migrate로 설치 안내 교체

### Fixed
- uuid[] → text[] 캐스팅 수정 (LinkedFragmentLoader, FragmentWriter)
- agent_id='default' 공유 파편이 다른 에이전트 SELECT에서 누락되던 문제 (OR 조건 추가)
- L1 Redis 검색에서 agentId 미지원 제한사항 문서화
- MemoryEvaluator 유형 제외 로직 명시, 프로덕션 인증 미설정 시 경고 로그 추가
- README 벤치마크 recall-QA gap 명시 및 알려진 제한사항 섹션 추가

### Changed (i18n)
- README.en.md: 영문 docs(.en.md)로 링크 변경

### Removed
- README.simple.md: 새 README가 이미 간결하므로 삭제

## [2.0.0] - 2026-03-28

### Added
- CLI tool: 9 subcommands via bin/memento.js (serve, migrate, cleanup, backfill, stats, health, recall, remember, inspect)
- CLI argument parser (lib/cli/parseArgs.js) with zero external dependencies
- Inline quality gate: FragmentFactory.validateContent() rejects content < 10 chars AND < 3 words, URL-only, null type+topic
- Semantic dedup gate in GraphLinker.linkFragment(): cos >= 0.95 soft delete, cos >= 0.90 warning
- Empty session reflect filter: skip AutoReflect when 0 tool calls, 0 fragments, or < 30s duration
- NLI contradiction recursion limit: MAX_CONTRADICTION_DEPTH=3 with pair tracking Set
- Semantic dedup in consolidate cycle: KNN cos >= 0.92 merge with anchor protection
- Memory compression layer: 30d+ inactive fragments grouped by cos >= 0.80, keep highest importance
- scripts/cleanup-noise.js: CLI tool for manual noise removal (--dry-run/--execute/--include-nli)
- Adaptive importance: computeAdaptiveImportance() with access boost + type-specific halfLife decay
- Low-importance warning: remember() returns warning + auto TTL short when importance < 0.3
- Recall metadata: created_at, age_days, access_count, confidence, linked[3] in recall response
- UtilityBaseline: anchor-average confidence scoring, refreshed per consolidate cycle
- L2.5 Graph search layer: 1-hop neighbor fragments injected into RRF pipeline (weight 1.5x)
- LinkedFragmentLoader: LATERAL JOIN for 1-hop linked fragment retrieval
- recall timeRange parameter: created_at BETWEEN filter for temporal queries
- context({structured:true}): hierarchical tree response (core/working/anchors/learning)
- Knowledge graph D3.js zoom/pan with auto-fit viewport
- migration-014: ttl_tier 'short' constraint
- migration-015: created_at DESC index for timeRange queries
- Config: DEDUP_BATCH_SIZE, DEDUP_MIN_FRAGMENTS, COMPRESS_AGE_DAYS, COMPRESS_MIN_GROUP, CONSOLIDATE_INTERVAL_MS

### Changed
- calibrateByFeedback: 24h -> 7d window, additive -> multiplicative (1.1x/0.85x)
- consolidate default interval: 6h (CONSOLIDATE_INTERVAL_MS, configurable)
- RRF weights: L1(2x) > L2.5Graph(1.5x) > L2(1x) = L3(1x)
- FragmentReader: utility_score included in all SELECT queries

### Security
- CORS origin whitelist via ALLOWED_ORIGINS env var (getAllowedOrigin helper)
- /metrics requires master key authentication
- /health returns minimal response for unauthenticated requests
- Admin panel blocked when MEMENTO_ACCESS_KEY unset
- Admin cookie: conditional Secure flag based on X-Forwarded-Proto
- Content-Security-Policy header on Admin UI
- db_query SQL validation: word-boundary regex, semicolon/comment/length/catalog/function blocking
- Gemini wiki prompt injection defense (XML tag delimiters)
- GitHub Actions pinned to SHA hashes

### Fixed
- CSP blocking Tailwind/D3/Google Fonts CDN resources
- Knowledge graph nodes overflowing viewport (no zoom/pan)

### Removed
- Dead code from gemini.js (489 lines: generateContent, generateWikiContent, improveWikiContent, GEMINI_MODELS, braveSearch, generateWikiContentWithCLI, enhanceWikiContentWithCLI, checkGeminiStatus)

## [1.8.0] - 2026-03-28

### Added
- RBAC: tool-level permission enforcement (read/write/admin) via lib/rbac.js
- Fragment import/export API: GET /export (JSON Lines stream), POST /import
- Knowledge graph visualization: GET /memory/graph API + D3.js force-directed Admin tab
- Search quality dashboard: path distribution, latency percentiles (p50/p90/p99), top keywords, zero-result rate
- DB migration runner: scripts/migrate.js with transaction safety and schema_migrations tracking
- MemoryManager.create() static factory for dependency injection in tests
- MemoryEvaluator backpressure: queue size cap (EVALUATOR_MAX_QUEUE env, default 100)
- Sentiment-aware decay: tool_feedback fragment_ids parameter adjusts ema_activation
- Closed learning loop: searchPath tracking in SessionActivityTracker, learning extraction in AutoReflect, context() priority injection for learning fragments
- Temperature-weighted context sorting: warm window + access count + learning source boost
- FragmentReader.searchBySource() for source-based fragment queries

### Changed
- Admin routes split into 5 focused modules (admin-auth, admin-keys, admin-memory, admin-sessions, admin-logs)
- Admin authentication: QS ?key= replaced with opaque session token cookie (HttpOnly, SameSite=Strict)
- Gemini API key moved from URL query parameter to x-goog-api-key header
- ESLint config: browser globals added for assets/**/*.js
- Jest/node:test boundary: tests/unit/ excluded from Jest (node:test only), tests/*.test.js for Jest
- context() extras sorting uses temperature score (importance + warm boost + access count + learning boost)
- config/memory.js: added temperatureBoost, learning typeSlot

### Fixed
- npm audit vulnerabilities (flatted, picomatch, brace-expansion)
- ESLint 606 errors from missing browser globals
- Jest 34/42 suite failures from node:test module resolution
- Admin cookie auth: validateAdminAccess used instead of validateMasterKey in API dispatcher
- Export query: nonexistent updated_at column replaced with accessed_at

### Security
- Admin QS key exposure eliminated (cookie-based session tokens)
- Gemini API key no longer appears in URL query strings or logs
- RBAC prevents read-only API keys from executing write operations

## [1.7.0] - 2026-03-26

### Added
- Admin operations console with 6 management tabs (overview, API keys, groups, memory operations, sessions, system logs)
- Stitch-aligned UI design system (Tailwind CSS, Material Symbols, Space Grotesk + Plus Jakarta Sans)
- 12 new admin API endpoints: memory operations (4), session management (6), log viewer (3)
- Static asset serving with path traversal protection
- Session activity monitoring with Redis-based tracking
- Bulk session reflect for orphaned unreflected sessions
- Log file reverse-read for large file tail support
- Windowed pagination (10-page window centered on current)

### Changed
- Admin UI rewritten from 1928-line inline HTML to modular app shell (index.html + admin.css + admin.js)
- GET /stats expanded with searchMetrics, observability, queues, healthFlags
- Static assets served without auth (browser resource requests)

### Fixed
- URL ?key= parameter authentication for direct admin access
- Inline display:none preventing CSS class override
- Duplicate getSearchMetrics import from merge
- Memory fragments parsing (data.items vs data.fragments)
- Groups column rendering object instead of name
- Anomalies query using nonexistent updated_at column (-> accessed_at)
- Active sessions excluded from unreflected count
- Log file 50MB size limit replaced with reverse-read tail

## [1.6.1] - 2026-03-25

### Added
- Search observability infrastructure (searchPath persistence, tool_feedback FK)
- search_events table (migration-013) for query/result observability
- SearchEventRecorder for FragmentSearch.search() result logging
- SearchEventAnalyzer for search pattern analysis

### Fixed
- ESLint glob tests/*.test.js -> tests/**/*.test.js for nested test dirs

## [1.6.0] - 2026-03-19

### Added
- GC search_events older than 30 days in consolidation cycle
- Context seen-ids deduplication
- Quality improvements
