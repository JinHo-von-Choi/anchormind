# 모니터링

서버는 상태 확인 경로와 Prometheus 형식의 지표를 HTTP로 제공한다. 지금 상태만 빨리 볼 때는 관리 콘솔의 메트릭 화면을 쓴다([admin-console-guide.md](../admin-console-guide.md)). 기간별 추세를 보거나 경보를 받으려면 Prometheus로 수집한다. 지표는 서버 메모리에 쌓이므로 재시작하면 0부터 다시 센다.

## 상태 확인 경로

| 경로 | 인증 | 응답 |
|-|-|-|
| `/metrics` | `MEMENTO_METRICS_TOKEN` 또는 마스터 키. 없거나 틀리면 401 | Prometheus 지표 |
| `/health` | 마스터 키가 있으면 전체 상세, 없으면 `status`와 `timestamp`만 | DB, Redis, pgvector, 워커의 상태. DB가 응답하지 않으면 503 |
| `/health/live` | 없음 | 200 `{"status":"alive","uptime":...}`. DB와 Redis는 보지 않는다 |
| `/health/ready` | 없음 | 주 DB가 응답하면 200 `{"status":"ready"}`, 아니면 503 `{"status":"not_ready","reason":"db_timeout"}`(또는 `db_error`) |

`/health/live`와 `/health/ready`는 키 설정과 관계없이 키 없이 응답한다. `MEMENTO_ACCESS_KEY`가 없으면 나머지 두 경로도 키 없이 전체 내용을 돌려준다.

프로세스를 재시작할지는 `/health/live`로, 요청을 보낼지는 `/health/ready`로 판단한다. DB가 잠시 멈췄을 때 서버까지 재시작하지 않기 위해서다. `/health/ready`는 DB 응답을 `MEMENTO_HEALTH_READY_DB_TIMEOUT_MS`(기본 2000, 범위 100~4500)까지 기다린다.

SIGTERM이나 SIGINT를 받으면 서버는 하던 일을 마치고 끝난다. `MEMENTO_SHUTDOWN_DEADLINE_MS`(기본 60000, 0은 상한 없음) 안에 끝나지 않으면 종료 코드 1로 강제 종료한다. 종료하는 동안 다시 온 신호는 `Shutdown already in progress` 로그만 남긴다.

## Prometheus 수집 설정

1. 서버의 `MEMENTO_METRICS_TOKEN`에 지표 전용 토큰을 정한다. 이 토큰은 `/metrics`만 통과하므로 수집기에 마스터 키를 두지 않아도 된다.
2. 토큰 한 줄만 든 파일을 만들고 Prometheus 실행 계정만 읽게 한다.
3. `prometheus.yml`에 아래 잡을 추가한다. `MEMENTO_ACCESS_KEY`를 쓰지 않는 서버이면 `authorization`을 뺀다.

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

4. 아래 경보 규칙을 추가하고 `promtool check rules`로 문법을 확인한다.
5. Prometheus의 Targets 화면에서 `memento-mcp`가 UP인지 본다. 규칙이 쓰는 지표가 나오는지는 다음 명령으로 확인한다. 결과는 4여야 한다.

```bash
curl -s -H "Authorization: Bearer $(cat /etc/prometheus/secrets/memento-metrics-token)" http://127.0.0.1:57332/metrics \
  | grep -cE "^# TYPE (mcp_auth_store_errors_total|memento_consolidate_split_step_failed_total|memento_db_deadlock_retries_total|mcp_protocol_version_negotiations_total) "
```

## 경보 규칙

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

| 경보 | 뜻과 할 일 |
|-|-|
| MementoMCPDown | 2분 동안 지표를 받지 못했다. 서버와 네트워크를 확인한다 |
| MementoAuthStoreErrors | API 키를 DB에서 확인하지 못해 인증이 실패한다. DB 연결을 확인한다 |
| MementoSplitStepFailures | 긴 파편을 나눈 결과를 저장하는 단계가 실패했다. `step` 라벨로 단계를 본다 |
| MementoDbLockRetries | 잠금 충돌로 쓰기를 다시 실행했다. 결과는 바뀌지 않는다. 계속되면 `operation` 라벨을 보고 [concurrency.md](../concurrency.md)의 잠금 순서를 벗어난 경로를 찾는다 |
| MementoProtocolVersionOther | 지원하지 않는 프로토콜 버전을 요청한 클라이언트가 있다 |
| MementoModernProtocolShare | 세션 없는 새 프로토콜로만 접속하고 `initialize`로 돌아가지 않는 클라이언트가 있다 |
| MementoOutboxDeadLetter | 여러 번 실패해 더 처리하지 않는 이벤트가 있다. 원인을 고친 뒤 되돌리는 절차는 [configuration.md](../configuration.md)에 있다 |
| MementoOutboxLag | 처리할 시각이 지난 이벤트가 5분 넘게 밀렸다. 작업자가 부족하거나 처리하는 작업자가 없는 `topic`이 있다 |
| MementoOutboxStatsStale | 5분 넘게 이벤트 작업자가 하나도 돌지 않았다. 모든 서버가 `MEMENTO_OUTBOX_WORKER=off`인지 먼저 확인한다. `MEMENTO_OUTBOX=off`로 쓰는 서버이면 이 규칙을 뺀다 |

- MementoModernProtocolShare의 기준이 0.5인 이유는 새 프로토콜을 먼저 시도하는 클라이언트가 400을 받고 `initialize`로 돌아가기 때문이다. 이때는 시도 하나에 협상 하나가 짝을 이루어 비율이 0.5를 넘지 않는다.
- 다시 시도하는 이벤트는 다음 예정 시각까지 지연으로 세지 않는다. 처리가 반복해서 실패하는지는 `memento_outbox_failed_total`과 `memento_outbox_dead_letter`로 본다.
- 이벤트 작업자가 멈췄는지는 `memento_outbox_stats_updated_seconds`로 본다. 작업자를 돌리지 않는 프로세스도 `memento_outbox_lag_seconds`를 0으로 내보내서 지연 값만으로는 알 수 없다.

## 지표

전체 이름과 설명은 `/metrics` 출력의 `# HELP` 줄에 있다. 라벨이 있는 카운터는 그 라벨로 처음 늘어난 뒤에 나온다. 요청 수와 지연은 `mcp_http_requests_total`과 `mcp_http_request_duration_seconds`의 `endpoint` 라벨로 경로마다 나눠 본다.

### 연결과 세션

| 지표 | 라벨 | 뜻 |
|-|-|-|
| `memento_modern_protocol_attempts_total` | `signal`(header, meta, header_and_meta, unknown) | 세션 없이 새 프로토콜로 보낸 요청 수. 지원하지 않는 `MCP-Protocol-Version` 헤더나 `params._meta`의 프로토콜 버전으로 구분한다. 요청은 400과 JSON-RPC `-32000`을 받는다 |
| `mcp_protocol_version_negotiations_total` | `requested_version`, `negotiated_version` | `initialize`에서 정한 프로토콜 버전. `/mcp`와 레거시 SSE를 모두 센다 |
| `memento_session_memory_fallback_total` | | Redis에 저장하지 못해 이 프로세스에만 둔 세션 수. 재시작하면 끊긴다. 이런 세션을 만들지 않고 503으로 거부하려면 `MEMENTO_REDIS_SESSION_FAIL_CLOSED=true`로 둔다 |
| `mcp_batch_pool_active_connections`, `mcp_batch_pool_idle_connections`, `mcp_batch_pool_waiting_count` | | 비동기 일괄 저장용 DB 연결의 사용, 유휴, 대기 수. 1분마다 갱신한다 |

비동기 일괄 저장은 주 연결 풀의 30%(최소 2개)인 별도 풀을 쓴다. 일괄 저장이 일반 요청의 연결을 모두 차지하지 않게 하기 위해서다. `mcp_batch_pool_waiting_count`가 계속 0보다 크면 연결 수를 늘리거나 `BATCH_DATABASE_URL`로 다른 DB 주소를 지정한다.

### 도구 응답과 할당량

| 지표 | 라벨 | 뜻 |
|-|-|-|
| `memento_tool_response_chars` | `tool` | 도구 응답의 글자 수 |
| `memento_guidance_total` | `code`, `outcome`(shown, followed) | 응답에 넣은 안내 수와 에이전트가 따른 수. 따른 수가 유난히 적으면 안내 문구나 조건을 고친다 |
| `mcp_quota_cache_pass_total` | | 저장할 때 DB를 잠그지 않고 캐시로 할당량을 확인한 수 |
| `mcp_remember_duplicate_total` | `kind`(same_scope, other_workspace, closed, unknown) | `remember`가 이미 있는 파편을 돌려준 수 |

키마다 남은 할당량은 `/metrics`에 나오지 않는다. 관리 콘솔의 키 목록이나 MCP 응답의 `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Resource` 헤더로 본다. 사용량은 서버마다 10초 동안 캐시한다. nginx를 앞에 두었으면 접근 로그에 남길 수 있다.

```nginx
log_format memento_main '$remote_addr - $upstream_http_x_ratelimit_remaining '
                        '[$time_local] "$request" $status';
```

### 검색과 저장의 지연

시간이 오래 걸리는 단계를 찾는 히스토그램이다.

| 지표 | 라벨 | 뜻 |
|-|-|-|
| `memento_recall_stage_duration_seconds` | `stage`(search, linked, context, state, contradiction) | `recall`의 단계. 순서대로 검색, 연결된 파편, `includeContext` 문맥, 상태와 근거, 모순 확인이다 |
| `memento_recall_l3_stage_duration_seconds` | `stage`(embedding, search), `cache`(hit, miss, shared, n/a) | 벡터 검색의 단계. embedding은 질의 임베딩을 만드는 시간이고 search는 조회 시간이다. `shared`는 같은 질의의 임베딩을 함께 기다린 경우다 |
| `memento_remember_stage_duration_seconds` | `stage`(insert, index, postprocess, conflict, autolink) | `remember`의 단계. conflict는 모순 탐지, autolink는 자동 링크다 |
| `memento_semantic_query_duration_seconds` | `topic`(yes, no), `keys`(none, one, many) | 벡터 질의 한 번의 시간. `keys`는 조건에 든 키 수이며 none은 마스터 키, many는 그룹 조회다 |
| `memento_semantic_query_failed_total` | `topic`, `keys`, `reason`(timeout, error) | 실패한 벡터 질의 수. timeout은 `DB_STATEMENT_TIMEOUT_MS`(기본 30초)를 넘긴 것이다 |
| `memento_search_access_effect_seconds` | `stage`(access, linked), `outcome`(ok, error) | 응답을 보낸 뒤 접근 횟수를 기록하는 시간 |

벡터 질의의 timeout이 늘면 정리 주기와 겹쳤는지 본다. 정리 주기의 시작과 끝, 오래 걸린 단계는 로그의 `[MemoryConsolidator] Consolidation cycle started`와 `Consolidation cycle finished in …ms (slowest stages: …)`에 남는다.

### 본문 키워드 검색

| 지표 | 라벨 | 뜻 |
|-|-|-|
| `memento_lexical_tokens_coverage_ratio` | | 본문 색인(`content_tokens`)이 채워진 파편의 비율. 1보다 작으면 일부 파편이 본문 검색에서 빠지므로 `scripts/backfill-content-tokens.mjs`로 채운다 |
| `memento_lexical_tokens_missing` | | 본문 색인이 비어 있는 파편 수 |
| `memento_lexical_channel_skipped_total` | `reason`(timeout, error) | 본문 검색을 건너뛴 요청 수. timeout은 `MEMENTO_LEXICAL_TIMEOUT_MS`를 넘긴 것이다 |
| `memento_lexical_tokenize_skipped_total` | `reason`(long_run, probe_error) | 저장할 때 본문 색인을 만들지 못한 수. long_run은 한글, 한자, 가나가 공백 없이 200자를 넘은 본문이다 |

위의 두 값은 최대 10분 전 값이다. `MEMENTO_LEXICAL_CHANNEL=off`이면 나오지 않는다.

### 정리와 배경 작업

| 지표 | 라벨 | 뜻 |
|-|-|-|
| `memento_gc_backlog` | | 정리한 뒤에도 남은 만료 파편 수(최대 100000까지 센다). 정리 주기(`CONSOLIDATE_INTERVAL_MS`, 기본 8시간)마다 줄지 않으면 `MEMENTO_GC_MAX_DELETE_PER_CYCLE`과 `MEMENTO_GC_TIME_BUDGET_MS`를 늘린다 |
| `memento_embedding_dead_letters` | | 여러 번 실패해 임베딩을 만들지 못한 파편 수. 5분마다 다시 센다. 줄지 않으면 임베딩 제공자의 오류를 본다 |
| `memento_db_deadlock_retries_total` | `operation` | 잠금 충돌로 다시 실행한 쓰기 수. 재시도 상한은 `MEMENTO_DB_LOCK_RETRY_MAX`(기본 3)다 |
| `memento_db_write_failures_total` | `operation`(activation, stale_importance) | 경고 로그만 남기고 끝낸 배경 쓰기의 실패 수 |
| `memento_ignored_errors_total` | `site` | 요청을 막지 않으려고 넘긴 오류 수. 한 `site`가 계속 늘면 `LOG_LEVEL=debug`로 띄워 `[ignored] <site>:` 로그를 본다 |
| `memento_link_writes_total` | `producer`, `relation` | 만들거나 갱신한 링크 수. `producer`는 temporal, graph_linker, auto_link, proactive, linked_to, session, other다 |
| `memento_link_write_duration_seconds` | `producer` | 링크 쓰기 한 번의 시간. 잠금 대기를 포함한다 |
| `memento_link_cycle_blocked_total` | `source`(session) | 순환이 생겨 만들지 않은 링크 수 |
| `memento_background_task_duration_seconds` | `task`(graph_linker, temporal_linker) | 자동 링크 작업 한 번의 시간 |
| `memento_tier_transitions_total` | `transition`(preference_permanent, hub_permanent, importance_permanent, warm_cold, permanent_cold) | 보관 등급이 바뀐 파편 수 |
| `memento_delete_cleanup_failures_total` | `step`(copies, audit, links, linked_to, deindex) | 파편을 지운 뒤 정리에 실패한 수. 남은 참조는 다음 정리 주기가 지운다 |
| `memento_dead_references_swept_total` | | 정리 주기가 지운 없는 파편의 참조 수 |

`memento_db_deadlock_retries_total`의 `operation`은 access, touch_linked, embedding, unlink, delete, gc_delete, score_batch, activation, feedback, case_reward, merge_links, tier, ema_decay, anchor_promotion, stale_importance 중 하나다.

### 감사, 검토, 외부 전송, 훅

| 지표 | 라벨 | 뜻 |
|-|-|-|
| `memento_audit_enqueue_failed_total` | | 기록하지 못한 감사 이벤트 수. 0이 아니면 감사 기록이 빠졌다 |
| `memento_audit_recorded_total` | | 새로 기록한 감사 행 수 |
| `memento_audit_cleaned_total` | | 보존 기간(`MEMENTO_AUDIT_RETENTION_DAYS`)이 지나 지운 감사 행 수 |
| `memento_review_flag_total` | `entry`, `reason` | 검토 대기로 저장한 쓰기 수 |
| `memento_review_decisions_total` | `decision` | 승인, 거절, 30일 뒤 자동 거절 수 |
| `memento_anchor_decision_total` | `outcome`(granted, downgraded, rejected, cleared), `reason` | 앵커 지정 요청의 결과. downgraded는 일반 파편으로 저장한 것이다 |
| `memento_workspace_read_authz_total` | `surface`, `reason`, `outcome`(would_deny, denied) | 허용하지 않은 workspace를 읽으려 한 요청 수. would_deny는 `warn` 설정이어서 통과시킨 것이다 |
| `memento_context_core_trust_excluded_total` | `reason` | 신뢰 등급이 낮아 `context` 주입에서 뺀 파편 수 |
| `memento_llm_egress_calls_total` | `stage`, `provider`, `provider_class`, `outcome`(sent, sent_unaudited, denied, audit_failed) | 외부 전송 정책을 거친 LLM 호출 수 |
| `memento_llm_egress_bytes_total` | `stage`, `provider_class` | LLM에 보낸 프롬프트 바이트 |
| `memento_llm_egress_skipped_total` | `stage`, `reason` | 외부 전송 정책 때문에 하지 않은 LLM 호출 수 |
| `memento_llm_egress_masked_total` | `stage` | 보내기 전에 가린 민감 정보의 종류 수 |
| `memento_hook_calls_total` | `client`, `event`, `outcome` | 훅 요청 수 |
| `memento_hook_reflect_total` | `outcome`(reflected, duplicate, busy, rejected, failed) | 훅으로 받은 회고를 처리한 수 |

감사 이벤트의 전달 지연과 실패는 `memento_outbox_`로 시작하는 지표의 `topic="audit.record"`로 본다. LLM 호출 자체의 지표는 [llm-providers.md](llm-providers.md)에 있다.
