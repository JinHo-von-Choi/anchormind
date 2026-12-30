# monitoring

작성자: 최진호
작성일: 2026-10-03

공유 Prometheus 인스턴스가 memento-mcp 지표를 수집하고 경보를 평가하기 위한 스크레이프 잡과 경보 규칙이다. 이 문서의 YAML 블록은 공유 인스턴스의 provisioning 디렉터리에 반영하는 초안이다.

---

## 수집 대상

| 경로 | 인증 | 용도 |
|-|-|-|
| `/metrics` | `MEMENTO_ACCESS_KEY` 설정 시 지표 전용 토큰(`MEMENTO_METRICS_TOKEN`)이나 마스터 키 Bearer 필요. 없거나 틀리면 401 | Prometheus 지표 |
| `/health` | `MEMENTO_ACCESS_KEY` 설정 시 마스터 키 Bearer가 있으면 전체 상세, 없으면 최소 본문(`status`, `timestamp`)만 | 서비스 상태 종합(DB, Redis, pgvector, 워커). DB가 응답하지 않으면 503 |
| `/health/live` | 없음 | 프로세스 생존 확인(DB, Redis를 보지 않음) |
| `/health/ready` | 없음 | 주 DB 응답 확인(`MEMENTO_HEALTH_READY_DB_TIMEOUT_MS`(기본 2000, 범위 100~4500) 안에 응답하면 200, 아니면 503) |

`/health/live`와 `/health/ready`는 키 설정과 관계없이 항상 키 없이 응답한다. `MEMENTO_ACCESS_KEY`를 설정하지 않은 배치에서는 `/health`도 키 없이 전체 상세를 돌려준다.

---

## 스크레이프 잡

서버의 `MEMENTO_METRICS_TOKEN`에 지표 전용 토큰을 먼저 설정한다. 이 토큰은 `/metrics`만 통과하므로 수집기에 마스터 키를 둘 필요가 없다. 그다음 `prometheus.yml`의 `scrape_configs`에 다음 잡을 추가한다. 토큰은 설정 파일에 적지 않고 `credentials_file`로 파일을 참조한다. 해당 파일은 토큰 문자열 한 줄만 담고 Prometheus 실행 계정만 읽을 수 있게 둔다.

```yaml
scrape_configs:
  - job_name: memento-mcp
    scrape_interval: 15s
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/secrets/memento-metrics-token
    static_configs:
      - targets: ["127.0.0.1:57332"]
        labels:
          component: memento-mcp
```

`MEMENTO_ACCESS_KEY`를 설정하지 않은 배치에서는 `authorization` 항목을 생략한다.

---

## 경보 규칙

`up`은 Prometheus가 스크레이프마다 만드는 시계열이고, 나머지 지표는 memento-mcp가 `/metrics`로 내보낸다. 라벨이 있는 카운터는 해당 라벨 조합이 처음 증가한 뒤에 나타난다.

```yaml
groups:
  - name: memento-mcp-alerts
    rules:
      - alert: MementoMCPDown
        expr: up{job="memento-mcp"} == 0
        for: 2m
        labels: { severity: critical, component: memento-mcp }
      - alert: MementoAuthStoreErrors
        expr: sum(rate(mcp_auth_store_errors_total[5m])) > 0
        for: 5m
        labels: { severity: warning, component: memento-mcp }
      - alert: MementoSplitStepFailures
        expr: sum(increase(memento_consolidate_split_step_failed_total[6h])) > 0
        labels: { severity: info, component: memento-mcp }
      - alert: MementoDbLockRetries
        expr: sum(increase(memento_db_deadlock_retries_total[1h])) > 0
        labels: { severity: info, component: memento-mcp }
      - alert: MementoProtocolVersionOther
        expr: sum(increase(mcp_protocol_version_negotiations_total{requested_version="other"}[1h])) > 0
        labels: { severity: info, component: memento-mcp }
      - alert: MementoModernProtocolShare
        expr: |
          sum(increase(memento_modern_protocol_attempts_total[1d]))
            / clamp_min(sum(increase(memento_modern_protocol_attempts_total[1d])) + sum(increase(mcp_protocol_version_negotiations_total[1d])), 1)
            > 0.5
        labels: { severity: info, component: memento-mcp }
      - alert: MementoOutboxDeadLetter
        expr: max(memento_outbox_dead_letter) > 0
        for: 5m
        labels: { severity: warning, component: memento-mcp }
      - alert: MementoOutboxLag
        expr: max(memento_outbox_lag_seconds) > 300
        for: 10m
        labels: { severity: warning, component: memento-mcp }
      - alert: MementoOutboxStatsStale
        expr: max(memento_outbox_stats_updated_seconds) < time() - 300
        for: 10m
        labels: { severity: warning, component: memento-mcp }
```

| 경보 | 의미 |
|-|-|
| MementoMCPDown | 스크레이프가 2분간 실패한다 |
| MementoAuthStoreErrors | API 키 저장소 조회가 키 판정 전에 실패한다(`operation` 라벨로 구분) |
| MementoSplitStepFailures | 장문 파편 분할의 커밋 단계가 실패한다(`step` 라벨로 구분) |
| MementoDbLockRetries | 파편 행을 여러 개 잠그는 쓰기 트랜잭션이 교착(40P01)이나 잠금 대기 상한(55P03)으로 끝나 다시 실행됐다(`operation` 라벨로 경로 구분). 재실행은 결과를 바꾸지 않으며, 지속되면 `docs/concurrency.md`의 잠금 순서를 벗어난 경로를 찾는다 |
| MementoProtocolVersionOther | 지원 목록에 없는 프로토콜 버전을 요청한 협상이 있다 |
| MementoModernProtocolShare | 하루 동안 세션 없는 현대식 프로토콜 시도가 initialize 협상보다 많다. 현대식 요청을 먼저 보내는 클라이언트는 400 응답 뒤 initialize로 돌아가므로 시도 하나에 협상 하나가 짝을 이루고, 비율이 0.5를 넘으면 돌아가지 않는 클라이언트가 있다는 뜻이다. 아래 "프로토콜 개정 지표"를 본다 |
| MementoOutboxDeadLetter | 재시도 한도를 넘었거나 재시도 불가로 판정된 outbox 이벤트가 있다. 원인을 고친 뒤 되돌리는 절차는 [configuration.md](../configuration.md#outbox) |
| MementoOutboxLag | 전달 예정 시각이 지난 outbox 대기 행 중 가장 오래된 행이 5분 넘게 전달되지 않았다(작업자 처리량 부족, 점유되지 않는 topic). 재시도하는 행은 다음 예정 시각이 미래라 지연에 들어가지 않으므로, 처리기 반복 실패는 `memento_outbox_failed_total`과 dead-letter 건수(`memento_outbox_dead_letter`, MementoOutboxDeadLetter)로 본다 |
| MementoOutboxStatsStale | 어느 프로세스도 5분 넘게 outbox 게이지를 갱신하지 않았다(모든 인스턴스의 작업자 정지, `MEMENTO_OUTBOX_WORKER=off`, 작업자 회차 실패). `MEMENTO_OUTBOX=off`로 기능을 끈 배치에서는 이 규칙을 두지 않는다 |

outbox 게이지는 작업자를 돌리는 프로세스만 갱신한다. 작업자를 돌리지 않는 프로세스도 지표 모듈을 불러오므로 `memento_outbox_lag_seconds`를 0으로 내보내고, 따라서 `absent(memento_outbox_lag_seconds)`는 스크레이프 대상이 사라졌을 때만 참이 되어 작업자 정지를 잡지 못한다. 작업자 정지는 갱신 시각 게이지 `memento_outbox_stats_updated_seconds`(유닉스 초, 갱신 전에는 0)로 본다. 인스턴스가 여럿이면 `max`가 가장 최근 갱신을 고르므로 하나라도 작업자를 돌리면 경보가 나지 않는다.

### 프로토콜 개정 지표

| 지표 | 라벨 | 의미 |
|-|-|-|
| `memento_modern_protocol_attempts_total` | `signal` | 세션 없는 비initialize 요청 중 MCP-Protocol-Version 헤더가 지원 목록 밖이거나(`header`) `params._meta`에 `io.modelcontextprotocol/protocolVersion`이 있는(`meta`) 요청 수. 둘 다면 `header_and_meta`. 이 요청들은 세지는 것과 별개로 400과 JSON-RPC `-32000`("Session required")을 받는다 |

`signal` 값은 `header`, `meta`, `header_and_meta` 세 값이고 기록 함수가 그 밖의 값을 `unknown`으로 닫는다. 지원 목록 안의 헤더나 헤더 없음만으로는 세지 않는다. 본문이 배열(일괄 요청)이면 원소 중 하나라도 `_meta`에 프로토콜 버전을 가지면 `meta` 신호로 보고 요청 하나를 한 번 센다. 세션 없는 initialize는 세지 않는다. 분모로 쓰는 `mcp_protocol_version_negotiations_total`은 `/mcp`와 레거시 SSE 경로의 initialize를 모두 센다.

### 응답 크기와 안내 지표

| 지표 | 라벨 | 의미 |
|-|-|-|
| `memento_tool_response_chars` | `tool` | 도구 응답 본문(JSON)의 글자 수. 필드 이름, 메타, 연결 미리보기까지 센다 |
| `memento_guidance_total` | `code`, `outcome`(shown, followed) | shown은 응답에 실은 안내 수, followed는 안내한 파편에 같은 도구를 불러 성공한 수. followed 비율이 낮은 `code`는 문구나 조건이 상황과 맞는지 본다 |

### 행 잠금 지표

| 지표 | 라벨 | 의미 |
|-|-|-|
| `memento_db_deadlock_retries_total` | `operation` | 잠금 충돌로 끝난 트랜잭션을 처음부터 다시 실행한 횟수. 재시도 횟수 상한은 `MEMENTO_DB_LOCK_RETRY_MAX`(기본 3) |
| `memento_db_write_failures_total` | `operation` | 실패를 던지지 않고 경고 로그로 끝낸 배경 쓰기의 실패 수(SpreadingActivation 활성화 갱신 `operation="activation"`, ConsolidatorGC의 stale 중요도 하향 `operation="stale_importance"`) |
| `memento_ignored_errors_total` | `site` | 요청이나 배경 작업을 막지 않으려고 버린 오류 수. 정리 단계의 실패, 캐시 실패, 부가 기능 실패가 여기에 든다. 한 `site`가 꾸준히 늘면 같은 위치를 `LOG_LEVEL=debug`로 띄워 `[ignored] <site>:` 로그에서 오류 내용을 본다 |
| `memento_session_memory_fallback_total` | 없음 | Redis에 세션을 저장하지 못해 이 프로세스 메모리에만 둔 세션 수. 이 세션은 다른 프로세스나 재기동 뒤에 이어지지 않는다. 늘면 Redis 상태를 본다. 대체 없이 503으로 거부하려면 `MEMENTO_REDIS_SESSION_FAIL_CLOSED=true` |

`operation` 값은 `lib/tools/lock-retry.js`의 `LOCK_RETRY_OPERATIONS` 닫힌 집합이다(access, touch_linked, embedding, link_sync, unlink, delete, gc_delete, score_batch, activation, feedback, case_reward, merge_links, tier, ema_decay, anchor_promotion, stale_importance).

### 만료 정리 지표

| 지표 | 라벨 | 의미 |
|-|-|-|
| `memento_gc_backlog` | 없음 | 정리 단계 `expired_delete`가 끝난 직후 센 남은 만료 후보 수(상한 100000에서 세기를 멈추는 근사값). 정리 주기(`CONSOLIDATE_INTERVAL_MS`, 기본 6시간)마다 갱신하며 첫 정리 전에는 0이다. 값이 주기마다 줄지 않고 쌓이면 `MEMENTO_GC_MAX_DELETE_PER_CYCLE`과 `MEMENTO_GC_TIME_BUDGET_MS`를 본다 |
| `memento_embedding_dead_letters` | 없음 | 임베딩 재시도 한도를 넘긴 dead 항목 가운데, 파편 임베딩이 아직 비어 있어 남은 수. 임베딩 백필 주기(5분)에 dead 목록을 파편 상태와 맞춘 직후 센다. 파편이 지워졌거나 백필로 임베딩이 채워진 항목은 지운다. 값이 줄지 않으면 임베딩 제공자 오류를 본다 |

### 본문 어휘 채널 지표

| 지표 | 라벨 | 의미 |
|-|-|-|
| `memento_lexical_tokens_coverage_ratio` | 없음 | 현행 파편 가운데 `content_tokens`를 채운 비율. 1보다 작으면 일부 파편이 어휘 채널에서 빠진다(`scripts/backfill-content-tokens.mjs`, 키별 수는 그 미리보기) |
| `memento_lexical_tokens_missing` | 없음 | `content_tokens`를 채우지 않은 현행 파편 수. 완료된 백필 작업 뒤에 생긴 NULL 행도 여기에 남는다 |
| `memento_lexical_channel_skipped_total` | `reason`(timeout, error) | 어휘 질의를 그 요청에서 뺀 횟수. timeout은 `MEMENTO_LEXICAL_TIMEOUT_MS` 초과다 |
| `memento_lexical_tokenize_skipped_total` | `reason`(long_run, probe_error) | 저장 경로가 `content_tokens`를 채우지 못한 횟수. long_run은 공백 없이 200자를 넘게 이어진 한글, 한자, 가나 연속, probe_error는 열 확인 질의 실패다 |

### 벡터 검색 지표

| 지표 | 라벨 | 의미 |
|-|-|-|
| `memento_semantic_query_duration_seconds` | `topic`(yes, no), `keys`(none, one, many) | 벡터 검색 질의 한 번의 시간. `topic`은 topic 조건 유무, `keys`는 키 조건의 키 수다. none은 마스터 키 질의, many는 그룹 권한 질의다 |
| `memento_semantic_query_failed_total` | `topic`, `keys`, `reason`(timeout, error) | 실패한 벡터 검색 질의 수. timeout은 문장 시간 상한(`DB_STATEMENT_TIMEOUT_MS`, 기본 30초)에 걸려 취소된 질의다 |

시간 분포의 꼬리가 어느 질의 모양에서 생기는지 보고, timeout이 늘어난 시각을 정리 주기 시각과 맞춰 본다. 정리 주기의 시작과 끝, 오래 걸린 단계는 서버 로그의 `[MemoryConsolidator] Consolidation cycle started`, `Consolidation cycle finished in …ms (slowest stages: …)` 줄에 남는다.

두 게이지는 `/metrics` 수집 시점에 10분이 지났을 때만 현행 파편을 키로 묶어 다시 센다. `MEMENTO_LEXICAL_CHANNEL=off`이거나 열이 없으면(마이그레이션 053 이전) 값을 내보내지 않는다.

### recall, remember 단계별 지연 지표

어느 단계에서 지연이 생기는지 가르는 히스토그램이다. 버킷은 5ms부터 30초까지다.

| 지표 | 라벨 | 의미 |
|-|-|-|
| `memento_recall_l3_stage_duration_seconds` | `stage`(embedding, search), `cache`(hit, miss, n/a) | 의미 검색(L3) 안의 단계. embedding은 질의 임베딩 생성이고 `cache`는 임베딩 캐시 적중 여부다. search는 벡터, 형태소, 역질의, 구간 조회를 함께 기다린 시간이다 |
| `memento_recall_stage_duration_seconds` | `stage`(search, linked, context, state, contradiction) | `recall` 도구의 단계. search는 검색 전체, linked는 연결 미리보기, context는 `includeContext` 문맥, state는 상태와 근거, contradiction은 미해결 모순 확인이다 |
| `memento_remember_stage_duration_seconds` | `stage`(insert, index, postprocess, conflict, autolink) | `remember` 저장 경로의 단계. conflict는 저장 직후 모순 탐지, autolink는 자동 링크 생성이다 |

`search_events.l3_latency_ms`는 임베딩과 벡터 조회를 합친 값이다. 둘 중 어느 쪽이 느린지는 `memento_recall_l3_stage_duration_seconds`의 stage별 분포로 본다.

### 배경 작업 지표

요청 밖에서 도는 링크 생성과 계층 조정을 세는 지표다. 히스토그램 버킷은 5ms부터 30초까지다.

| 지표 | 라벨 | 의미 |
|-|-|-|
| `memento_link_writes_total` | `producer`, `relation` | 쓴 링크 수(새로 만든 것과 갱신한 것). `producer`는 링크를 만든 경로(temporal, graph_linker, auto_link, proactive, linked_to, session, other)다 |
| `memento_link_write_duration_seconds` | `producer` | 링크 쓰기 트랜잭션 하나의 시간. 잠금 대기를 포함한다 |
| `memento_background_task_duration_seconds` | `task`(graph_linker, temporal_linker) | 임베딩 완료 뒤 의미 유사도 링크, 저장 뒤 시간 링크 작업 하나의 시간 |
| `memento_search_access_effect_seconds` | `stage`(access, linked), `outcome`(ok, error) | 검색 응답을 보낸 뒤 따로 처리하는 접근 기록 하나의 시간. access는 돌려준 파편의 접근 수와 활성도 갱신, linked는 이웃 파편의 접근 시각 갱신이다. 버킷은 1ms부터 5초까지다 |
| `memento_tier_transitions_total` | `transition`(preference_permanent, hub_permanent, importance_permanent, warm_cold, permanent_cold) | 계층 조정 규칙별로 바꾼 파편 수 |
| `memento_link_cycle_blocked_total` | `source`(session) | reflect의 세션 링크 가운데 순환 검사로 만들지 않은 링크 수 |
| `memento_delete_cleanup_failures_total` | `step`(copies, audit, links, linked_to, deindex) | 파편 삭제 뒤 정리 단계 실패 수. 남은 `linked_to` 참조와 요약 사본은 정리 주기의 `dead_reference_sweep`, `orphan_copy_sweep`가 지운다 |
| `memento_dead_references_swept_total` | 없음 | 정리 주기가 `linked_to`에서 지운 없는 파편 참조 수 |

### 감사, 검토, 외부 전송, 훅 지표

경보 규칙 없이 추세와 이상을 보는 계수기다. 감사 이벤트의 승격 지연과 실패는 `memento_outbox_*{topic="audit.record"}`로 본다.

| 지표 | 라벨 | 의미 |
|-|-|-|
| `memento_audit_enqueue_failed_total` | 없음 | 기록하지 못한 감사 이벤트 수. 0이 아니면 감사 행이 빠졌다 |
| `memento_audit_recorded_total` | 없음 | `admin_audit_events`에 새로 기록한 행 수 |
| `memento_audit_cleaned_total` | 없음 | 보존 기간(`MEMENTO_AUDIT_RETENTION_DAYS`)이 지나 지운 감사 행 수 |
| `memento_review_flag_total` | `entry`, `reason` | 검토 대기열 표지를 단 쓰기의 진입점과 사유별 건수 |
| `memento_review_decisions_total` | `decision` | 검토 대기열의 승인, 거절, 30일 미결정 자동 거절 건수 |
| `memento_anchor_decision_total` | `outcome`, `reason` | `remember`와 `amend`의 앵커 지정 판정 건수. `downgraded`와 `permission`이 `warn`에서 일반 파편으로 낮춰진 요청이다 |
| `memento_workspace_read_authz_total` | `surface`, `reason`, `outcome` | 읽기 경로 workspace 허가와 master 전용 preset 판정에서 허가 밖으로 판정된 요청 수. `would_deny`는 `warn`에서 통과시킨 요청이다 |
| `memento_context_core_trust_excluded_total` | `reason` | context의 ANCHOR와 CORE 주입에서 신뢰 등급 판정으로 뺀 파편 수 |
| `memento_llm_egress_calls_total` | `stage`, `provider`, `provider_class`, `outcome` | 외부 전송 정책을 거친 LLM 제공자 호출 건수 |
| `memento_llm_egress_bytes_total` | `stage`, `provider_class` | LLM 제공자에게 보낸 프롬프트 바이트 |
| `memento_llm_egress_skipped_total` | `stage`, `reason` | 외부 전송 정책 때문에 건너뛴 LLM 단계 호출 건수 |
| `memento_llm_egress_masked_total` | `stage` | 외부 전송 전 마스킹에서 일치한 민감 정보 규칙 종류 수 |
| `memento_hook_calls_total` | `client`, `event`, `outcome` | 훅 엔드포인트 요청 수 |
| `memento_hook_reflect_total` | `outcome` | 훅 회고 소비자가 처리한 outbox 이벤트 수 |

---

## 반영과 검증

1. 스크레이프 잡과 규칙을 공유 인스턴스의 provisioning 파일에 추가한다.
2. 규칙 문법은 `promtool check rules`로 확인한다.
3. Prometheus의 Targets 화면에서 `memento-mcp` 잡이 UP인지 확인한다.
4. `/metrics` 출력에 규칙이 참조하는 지표의 `# TYPE` 줄이 있는지 확인한다.

```bash
curl -s -H "Authorization: Bearer $(cat /etc/prometheus/secrets/memento-metrics-token)" http://127.0.0.1:57332/metrics \
  | grep -cE "^# TYPE (mcp_auth_store_errors_total|memento_consolidate_split_step_failed_total|memento_db_deadlock_retries_total|mcp_protocol_version_negotiations_total) "
```

기대값은 4이다. 이 저장소의 `tests/unit/monitoring-doc-structure.test.js`는 위 규칙의 지표 이름과 셀렉터 라벨이 등록된 지표와 일치하는지, 값 집합이 닫힌 라벨(프로토콜 버전)의 셀렉터 값이 코드가 만들 수 있는 값인지 검사한다.
