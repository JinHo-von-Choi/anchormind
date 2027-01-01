# LLM 제공자 설정과 장애 대응

서버는 세션 요약, 모순 판정, 품질 평가, 긴 파편 나누기, 예상 질문 만들기 같은 일에 LLM을 쓴다. 앞의 제공자가 실패하면 다음 제공자를 차례로 부른다. 모두 실패하면 그 일만 건너뛰거나 규칙으로 처리하고 저장과 검색은 계속된다.

제공자는 관리 콘솔의 설정 화면이나 환경 변수로 정한다. 콘솔에서는 저장하기 전에 연결을 시험할 수 있다. 환경 변수 전체의 기본값과 범위는 [configuration.md](../configuration.md)에 있다.

## 제공자 정하기

기본값은 `LLM_PRIMARY=gemini-cli` 하나다. 예비 제공자는 `LLM_FALLBACKS`에 부를 순서대로 적는다.

```bash
LLM_PRIMARY=gemini-cli
LLM_FALLBACKS='[
  {"provider":"codex-cli","model":"gpt-5.3-codex-spark","timeoutMs":120000},
  {"provider":"anthropic","apiKey":"sk-ant-...","model":"claude-opus-4-6"},
  {"provider":"openai","apiKey":"sk-...","model":"gpt-4o-mini"}
]'
```

| 필드 | 뜻 |
|-|-|
| `provider` | 아래 표의 이름 |
| `model` | 모델 이름 |
| `apiKey` | API 키. 서버는 제공자별 키 환경 변수를 읽지 않으므로 여기에 적는다 |
| `baseUrl` | 접속 주소. 생략하면 기본 주소를 쓴다 |
| `timeoutMs` | 한 번 부를 때 기다리는 시간(ms) |
| `extraHeaders` | 요청에 더할 HTTP 헤더 |
| `agent`, `variant` | opencode-cli에 넘길 에이전트와 변형 |

API 키가 필요한 제공자를 첫 번째로 쓰려면 `LLM_PRIMARY`에 이름을 적고 `LLM_FALLBACKS`에도 같은 이름의 항목을 둔다. 서버는 그 항목의 키와 모델로 첫 번째 제공자를 부른다.

### 제공자 목록

| 제공자 | 필요한 것 | 기본 `baseUrl` |
|-|-|-|
| gemini-cli | `gemini` 설치와 로그인 | |
| agy-cli | Antigravity CLI(`agy`) 설치와 로그인 | |
| codex-cli | `codex` 설치와 로그인 | |
| copilot-cli | `copilot` 설치와 GitHub Copilot 구독 | |
| qwen-cli | `qwen` 설치와 로그인 | |
| opencode-cli | `opencode` 설치와 설정 | |
| anthropic | `apiKey`, `model` | `https://api.anthropic.com/v1` |
| openai | `apiKey`, `model` | `https://api.openai.com/v1` |
| gemini | `apiKey`, `model` | `https://generativelanguage.googleapis.com/v1beta` |
| groq | `apiKey`, `model` | `https://api.groq.com/openai/v1` |
| openrouter | `apiKey`, `model` | `https://openrouter.ai/api/v1` |
| xai | `apiKey`, `model` | `https://api.x.ai/v1` |
| deepseek | `apiKey`, `model` | `https://api.deepseek.com` |
| mistral | `apiKey`, `model` | `https://api.mistral.ai/v1` |
| cohere | `apiKey`, `model` | `https://api.cohere.ai/v1` |
| zai | `apiKey`, `model` | `https://open.bigmodel.cn/api/paas/v4` |
| ollama | `baseUrl`, `model` | |
| vllm | `baseUrl`, `model` | |

필요한 것이 빠진 제공자는 부르지 않고 다음으로 넘어간다. CLI 제공자는 `model`을 비우면 CLI의 기본 모델을 쓴다. 설치 명령은 [INSTALL.md](../INSTALL.md)에 있다. CLI는 서버를 실행하는 계정의 `PATH`에 있어야 한다. systemd나 launchd로 띄우면 셸 프로필을 읽지 않으므로 서비스 설정의 `PATH`에 CLI가 있는 폴더를 넣는다.

## 동시 호출 수

제공자마다 동시에 부르는 수를 제한한다. 넘친 호출은 `LLM_CONCURRENCY_WAIT_MS`(기본 30초)까지 기다렸다가 다음 제공자로 넘어간다.

| 제공자 | 기본값 |
|-|-|
| CLI 제공자 6종 | 1 |
| ollama | 16 |
| `openai\|https://token-plan-sgp.xiaomimimo.com/v1\|mimo-v2-pro` | 8 |
| 그 밖 | 10 |

CLI는 호출마다 프로세스를 새로 띄워 메모리를 많이 쓰므로 하나씩 부른다. `LLM_CONCURRENCY`에 제공자 이름이나 `제공자|baseUrl|model`을 적으면 그 항목만 바뀐다. `LLM_CONCURRENCY_ENABLED=false`이면 제한하지 않는다.

```bash
LLM_CONCURRENCY='{"gemini-cli":2,"ollama":8}'
```

## 외부 전송과 보안

- 프롬프트에 든 API 키, 쿠키, 토큰은 보내기 전에 가린다. 외부 제공자에게 보낼 때는 `MEMENTO_EGRESS_POLICY=on`(기본)이면 전화번호 같은 개인정보도 가린다. 이름처럼 형식이 정해지지 않은 정보는 가리지 못한다.
- 기억을 외부로 보내지 않으려면 ollama나 vllm만 쓰거나, 관리 콘솔에서 키의 외부 전송을 막는다. CLI 제공자도 내용이 외부 서비스로 나가므로 외부 제공자로 본다. 로컬로 보는 주소는 루프백과 `MEMENTO_EGRESS_LOCAL_HOSTS`에 적은 호스트다.
- CLI에는 `PATH`, `HOME`, 프록시, 인증서 경로 같은 기본 변수와 그 CLI의 인증 변수만 넘긴다. 다른 변수가 필요하면 `MEMENTO_LLM_CLI_ENV_PASSTHROUGH`에 이름을 쉼표로 적는다.
- CLI는 서버 폴더가 아닌 빈 임시 폴더에서 실행하고, gemini-cli, copilot-cli, opencode-cli는 도구 사용도 막는다. 저장된 기억에 든 문장이 CLI를 시켜 서버의 파일을 읽거나 고치지 못하게 하기 위해서다. 도구 승인 없이는 CLI가 답하지 못할 때만 `MEMENTO_LLM_CLI_TOOL_APPROVAL=all`로 바꾼다. `all`이면 서버 폴더에서 실행하고 gemini-cli와 copilot-cli는 모든 도구를 승인한 상태가 된다. agy-cli와 codex-cli는 `all`이어도 샌드박스로 실행한다.

## 사용량 한도

`LLM_TOKEN_BUDGET_INPUT`과 `LLM_TOKEN_BUDGET_OUTPUT`에 토큰 수를 정하면 한도에 이른 뒤 다음 기간까지 LLM을 부르지 않는다. 기간은 `LLM_TOKEN_BUDGET_WINDOW_SEC`(기본 하루)다. 부르기 전에 그때까지 쓴 양으로 판단하므로 마지막 호출이 한도를 조금 넘을 수 있다. 사용량을 알려 주지 않는 CLI는 글자 수로 어림해 센다.

## 장애 대응

실패가 이어지는 제공자는 잠시 부르지 않는다.

| 실패 | 쉬는 시간 |
|-|-|
| `LLM_CB_FAILURE_WINDOW_MS`(기본 60초) 안에 `LLM_CB_FAILURE_THRESHOLD`(기본 5)번 실패 | `LLM_CB_OPEN_DURATION_MS`(기본 60초) |
| 인증 실패나 잔액 부족(401, 402, 403) | `LLM_CB_AUTH_OPEN_MS`(기본 1시간) |

인증 실패는 다시 불러도 결과가 같으므로 더 오래 쉰다. Redis가 켜져 있으면 이 상태를 여러 서버가 함께 쓰고 재시작해도 이어진다.

| 증상 | 확인하고 할 일 |
|-|-|
| `no LLM provider available` | 쓸 수 있는 제공자가 하나도 없다. 위 표에서 필요한 것이 빠졌는지, CLI가 `PATH`에 있는지 확인한다 |
| `all LLM providers failed: ...` | 뒤에 제공자마다 실패한 이유가 나온다 |
| `semaphore wait timeout` | 동시 호출 수가 모자란다. `LLM_CONCURRENCY`를 늘리거나 예비 제공자를 더한다 |
| `chain deadline exceeded` | `LLM_CHAIN_TIMEOUT_MS`로 정한 전체 시간을 넘겼다 |
| 키나 잔액을 고쳤는데도 부르지 않음 | 쉬는 시간이 남아 있다. 아래 명령으로 바로 푼다 |

```bash
# Redis를 쓰는 서버
redis-cli --scan --pattern "llm:cb:*" | xargs -r redis-cli del
# Redis를 쓰지 않으면 서버를 재시작한다
```

제공자를 빼거나 모델을 바꾸려면 설정 화면이나 `LLM_FALLBACKS`를 고친 뒤 재시작한다. 실제 제공자를 부르는 시험은 [testing.md](../testing.md)에 있다.

### 지표

| 지표 | 라벨 | 뜻 |
|-|-|-|
| `memento_llm_provider_calls_total` | `provider`, `outcome`(attempt, success, failure) | 호출 수 |
| `memento_llm_provider_latency_ms` | `provider` | 성공한 호출의 응답 시간 |
| `memento_llm_fallback_triggered_total` | `primary`, `fallback` | 예비 제공자가 대신 처리한 수 |
| `memento_llm_provider_429_total` | `provider` | 요청 한도 초과(429)를 받은 수 |
| `memento_llm_provider_concurrency_active` | `provider` | 지금 부르고 있는 수 |
| `memento_llm_provider_concurrency_wait_ms` | `provider` | 차례를 기다린 시간 |
| `memento_llm_token_usage_total` | `provider`, `direction`(input, output) | 쓴 토큰 수 |

```promql
# 제공자별 성공률
sum(rate(memento_llm_provider_calls_total{outcome="success"}[5m])) by (provider)
  / sum(rate(memento_llm_provider_calls_total{outcome="attempt"}[5m])) by (provider)

# 예비 제공자로 넘어간 빈도
rate(memento_llm_fallback_triggered_total[5m])

# 제공자별 95번째 백분위 응답 시간
histogram_quantile(0.95, rate(memento_llm_provider_latency_ms_bucket[5m]))

# 입력 토큰 사용량
rate(memento_llm_token_usage_total{direction="input"}[1h])
```

## 긴 파편 나누기에 다른 제공자 쓰기

정리 주기는 300자를 넘는 파편을 여러 개로 나눈다. 이 일만 다른 모델에 맡기려면 아래 변수를 정한다. 둘 다 비우면 위에서 정한 제공자를 쓴다.

| 변수 | 값 |
|-|-|
| `MEMENTO_SPLIT_LLM_PRIMARY` | CLI 제공자 이름. 이름만 받으므로 API 키나 주소가 필요한 제공자는 아래 변수에 적는다 |
| `MEMENTO_SPLIT_LLM_FALLBACKS` | `LLM_FALLBACKS`와 같은 형식의 배열 |

나눈 결과가 원문의 내용을 빠뜨리면 원문을 그대로 둔다. 나누지 않은 이유는 `memento_consolidate_split_skipped_total{reason}`으로 센다.

| `reason` | 뜻 |
|-|-|
| `provider_error` | 쓸 수 있는 제공자가 없다. 계속 늘면 위 변수의 제공자 설정이 틀린 것이다 |
| `llm_error` | LLM 호출이 실패했거나 응답 형식이 틀렸다 |
| `egress_skipped` | 외부 전송 정책이 모든 제공자를 막았다 |
| `low_yield` | 나눈 결과가 2개보다 적다 |
| `insert_shortfall`, `lineage_failed` | 저장하다 실패해 되돌렸다 |
| `identifier_loss` | 파일 이름, 경로, 버전 같은 이름이 빠졌다 |
| `negation_loss` | 부정 표현이 줄었다 |
| `anchor_loss` | 수치가 빠졌다 |
| `subject_loss` | 나눈 조각에 주어가 없어 그 조각을 버렸다(`MEMENTO_SPLIT_SUBJECT_GATE`) |
| `modality_drift` | 원문에 없던 추측이나 예정 표현이 생겨 그 조각을 버렸다(`MEMENTO_SPLIT_MODALITY_GATE`) |

`subject_loss`와 `modality_drift`는 조각마다 세고 나머지는 원문마다 한 번 센다. 그래서 두 묶음의 수를 직접 비교하지 않는다. 실패한 파편은 24시간 뒤에 다시 시도하고, 같은 이유로 거듭 실패하면 간격을 3배, 7배로 늘린다(`MEMENTO_SPLIT_RETRY_BACKOFF`). `identifier_loss`와 `negation_loss`는 다시 나눠도 결과가 같을 때가 많아 본문을 고칠 때까지 시도하지 않는다. 조각의 최소 길이(20자), 제외할 topic, 다시 시도할 간격은 `config/memory.js`의 `fragmentSplit`에서 `minChildLength`, `excludeMetaTopics`, `failureBackoffHours`로 정한다.

## 새 제공자 추가하기

1. `lib/llm/providers/<이름>Provider.js`를 만든다. `POST /v1/chat/completions`를 쓰는 서비스이면 `OpenAICompatibleProvider`를 상속해 이름과 기본 주소만 정한다. 다른 형식이나 CLI이면 `LlmProvider`를 상속한다.
2. `lib/llm/registry.js`의 `PROVIDER_CLASSES`와 `lib/llm/provider-names.js`에 이름을 넣는다. 두 목록이 다르면 서버가 뜨지 않는다.
3. CLI 제공자이면 `lib/llm/EgressPolicy.js`의 `CLI_PROVIDERS`에도 넣는다. 그래야 외부 제공자로 분류된다.

`LlmProvider`를 직접 상속하면 다음을 지킨다.

| 메서드 | 지킬 것 |
|-|-|
| `isAvailable()` | 키, 주소, 모델이 갖춰졌는지를 `true`나 `false`로 답한다. 오류를 던지지 않는다 |
| `callText(prompt, options)` | 먼저 `isCircuitOpen()`을 확인한다. 실패하거나 응답이 비었으면 오류를 던진다 |
| `callJson(prompt, options)` | 기본 구현은 `callText`의 응답을 JSON으로 읽는다. JSON이 아니면 오류를 던진다 |
| `recordFailure(err)`, `recordSuccess()` | `callText` 안에서 호출마다 한 번 부른다. `err.status`가 있어야 인증 실패를 구분한다 |

오류는 429이면 `LlmRateLimitError`, 401과 403이면 `LlmAuthError`, 다시 불러도 소용없으면 `LlmFatalError`, 그 밖은 일반 `Error`로 던진다. 어느 오류든 다음 제공자로 넘어간다. 응답에 토큰 수가 있으면 `reportUsage()`로 알려 준다.
