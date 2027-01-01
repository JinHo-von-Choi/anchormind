# API와 내보내기 형식의 버전 정책

[English](api-versioning.en.md)

서버를 업그레이드했을 때 클라이언트와 내보낸 파일이 어디까지 그대로 동작하는지 정한 규칙이다.

| 대상 | 버전 표기 | 규칙 |
|-|-|-|
| MCP 프로토콜 | 규격의 날짜(예: `2025-11-25`) | MCP 규격이 폐기한 버전만 지원에서 뺀다 |
| 도구 스키마 | 서버의 주 버전 | 같은 주 버전에서는 추가만 한다 |
| 관리 REST API | 서버의 주 버전 | 호환되지 않게 바꿀 때는 6개월 전에 알린다 |
| 데이터베이스 스키마 | 마이그레이션 번호 | 새 구조를 먼저 더하고, 옛 구조는 다음 릴리스에서 지운다 |
| 내보내기 파일 | 형식 버전(정수) | 현재 버전과 바로 앞 버전을 읽는다 |

## MCP 프로토콜

지원하는 버전과 서버가 버전을 고르는 순서는 [API 레퍼런스](api-reference.md#프로토콜-버전)에 있다. 새 버전은 언제든 더할 수 있고, 있던 버전은 MCP 규격이 폐기로 표시한 뒤에만 뺀다.

## 도구 스키마

| 같은 주 버전에서도 바뀌는 것 | 다음 주 버전에서만 바뀌는 것 |
|-|-|
| 선택 인자 추가 | 필수 인자 추가 |
| 응답 필드 추가 | 인자와 응답 필드의 삭제, 이름 변경, 의미 변경 |
| 새 도구, 설명 문구 | 도구의 삭제, 이름 변경 |

응답을 읽는 프로그램은 모르는 필드가 있어도 무시하고 넘어가게 만든다.

## 관리 REST API

필드나 선택 매개변수는 예고 없이 더할 수 있다. 응답 필드를 지우거나 필수 매개변수를 더하는 것처럼 기존 호출이 깨지는 변경은 다음 순서로 한다.

1. 변경을 알리고 최소 6개월 동안 기존 동작을 유지한다.
2. 그동안 영향을 받는 응답에 `Deprecation` 헤더와, 없어질 날짜를 적은 `Sunset` 헤더를 넣는다.
3. 기간이 끝난 뒤 첫 주 버전에서 기존 동작을 없앤다.

호출자가 낮은 내보내기 형식을 골라서 일부 열이 빠지는 것은 이 규칙의 대상이 아니다.

목록 조회, 오류 형식, 이어서 가져오기의 사용법은 [API 레퍼런스](api-reference.md#관리-api)에 있다.

## 데이터베이스 스키마

여러 서버를 하나씩 업그레이드할 수 있도록 두 단계로 나눠 바꾼다.

| 단계 | 하는 일 | 조건 |
|-|-|-|
| 확장 | 비어 있을 수 있는 열, 새 표, 새 색인, `NOT VALID` 제약을 더한다 | 바로 앞 버전의 서버가 그대로 동작해야 한다 |
| 축소 | 열과 표를 지우고 제약을 강하게 한다 | 모든 서버가 확장을 포함한 버전일 때, 확장과 다른 릴리스에서 한다 |

파일 작성 규칙은 [마이그레이션 규약](migration-conventions.md), 큰 표에 색인을 만드는 방법은 [온라인 마이그레이션](operations/online-migration.md)에 있다.

## 내보내기 파일 형식

### 형식 버전

| 버전 | 구조 | 읽기 | 쓰기 |
|-|-|-|-|
| 2 | 머리 줄, 파편 줄, 연결 줄, 이력 줄(선택), 끝 줄 | 예 | 기본 |
| 1 | 파편 줄만. 17열 | 2027-10-03까지는 읽는다 | 요청할 때 |

새 버전이 나오면 두 단계 앞의 버전은 읽지 않을 수 있다. 읽지 않게 되기 전에 위 표의 날짜를 바꿔 알린다. 버전 1 파일을 가져오면 응답의 `format`에 `deprecated: true`와 `accepted_until`이 나온다.

읽을 수 없는 버전의 파일은 아무것도 저장하지 않고 거부한다. 관리 API는 400 `unsupported_format_version`, CLI는 종료 코드 1이다. 같은 버전 안에서 모르는 필드는 무시한다.

### 버전 고르기

내보낼 때는 다음 순서로 버전을 정한다.

1. 관리 API의 `format_version`이나 CLI의 `--format-version`
2. `Accept` 헤더의 `version`(예: `application/x-ndjson; version=1`)
3. 현재 버전

지원하지 않는 버전이면 관리 API는 406과 지원하는 버전 목록을 돌려주고, CLI는 종료 코드 1로 끝난다.

버전 1로 내보내면 `workspace`, `key_id`, `context_summary`처럼 버전 2에서 생긴 열과 연결, 이력이 파일에 들어가지 않는다. 백업에는 버전 2를 쓴다.

### 버전 2의 줄

한 줄이 JSON 객체 하나이고 `record`가 줄의 종류다. `record`가 없으면 버전 1의 파편으로 읽는다.

| record | 내용 |
|-|-|
| `header` | `format`(`memento-fragments`), `version`, `schema_migration`(마지막 마이그레이션 번호), `exported_at`, `scope`(내보낸 조건), `includes`(들어 있는 줄의 종류) |
| `fragment` | 파편 하나. 열은 아래에 있다 |
| `link` | `from_id`, `to_id`, `relation_type`, `created_at`, `weight`, `confidence`, `decay_rate`, `quarantine_state`. 양쪽 파편을 모두 내보낸 연결만 들어 있다 |
| `version` | 파편의 이전 내용. `fragment_id`, `content`, `topic`, `keywords`, `type`, `importance`, `amended_at`, `amended_by`, `agent_id`, `workspace`, `resolution_status`, `outcome`, `phase`. 요청했을 때만 있다 |
| `end` | `counts`. 종류별 줄 수. 가져올 때 읽은 수와 비교해 잘린 파일을 찾는다 |

닫힌 파편은 내보낼 때 `status`를 `closed`나 `all`로 정했을 때만 들어간다.

### 열마다 가져오는 방법

가져오기에는 두 가지가 있다. 보통 가져오기는 새로 저장할 때와 같은 규칙으로 본문을 다듬는다. 되살리기는 백업을 복구할 때 쓰고 저장된 값을 그대로 넣는다. 되살리기는 버전 2 파일만 되고, 관리 API의 `restore=trusted`나 CLI의 `--restore`로 켠다.

| 열 | 보통 가져오기 | 되살리기 |
|-|-|-|
| `id`, `topic`, `type`, `source`, `agent_id`, `case_id`, `goal`, `outcome`, `phase`, `resolution_status`, `assertion_status`, `context_summary`, `session_id`, `workspace`, `idempotency_key`, `affect`, `linked_to` | 파일 값 | 파일 값 |
| `keywords` | 소문자로 바꾼다 | 소문자로 바꾼다 |
| `created_at`, `valid_from`, `valid_to`, `mention_time`, `event_time`, `event_time_end`, `event_time_precision` | 파일 값 | 파일 값 |
| `content` | 민감한 값을 가리고 길면 자른다. 너무 짧으면 거부한다 | 민감한 값만 가린다 |
| `importance` | 유형별 상한까지 | 파일 값 |
| `ttl_tier` | `warm` | 파일 값 |
| `workspace_source` | `workspace`가 있으면 `explicit`, 없으면 `unscoped` | 파일 값 |
| `quality_verified`, `quality_rationale` | 비운다 | 파일 값 |
| `is_anchor` | 관리 API와 서버에서 실행한 CLI는 파일 값 | 파일 값 |
| `origin`, `trust_tier` | `origin`은 파일 값, 등급은 2까지. 열이 없으면 `import`와 2 | 같다 |
| `review_state`, `review_reason` | 검토 대기였던 파편은 다시 검토 대기가 된다 | 같다 |
| `key_id` | 쓰지 않는다. 가져올 때 정한 키로 저장한다 | 같다 |
| `content_hash`, `estimated_tokens`, `validation_warnings` | 다시 계산한다 | 같다 |
| `access_count`, `accessed_at`, `verified_at`, `utility_score` | 새로 시작한다 | 같다 |
| `observed_client` | 쓰지 않는다. 가져온 클라이언트로 저장한다 | 같다 |

- `created_at`, `valid_from`, `valid_to`, `mention_time`이 내일보다 뒤거나 읽을 수 없는 값이면 쓰지 않는다. `created_at`은 가져온 시각이 된다.
- 검색용 벡터(`embedding`)는 파일에 없고 가져온 서버가 다시 만든다. 접근 활성도와 색인 표시 같은 서버 내부 상태도 파일에 없다.
- 되살리기에서 본문은 앞뒤 공백이 잘린다. `MEMENTO_WRITE_GATE`를 끄면 민감한 값도 가리지 않는다.
- 되살리기를 하면 끝났는지, 멈췄는지, 실패했는지가 그때까지의 결과와 함께 감사 기록에 남는다.

### 중복과 충돌

| 상황 | 결과 |
|-|-|
| 같은 본문이 이미 있다 | `duplicates` |
| 같은 id에 다른 본문이 있다 | `id_conflict`로 거부. CLI의 `--idempotent`는 같은 키의 같은 id를 `duplicates`로 센다 |
| 같은 `idempotency_key`를 다른 파편이 쓴다 | `idempotency_conflict`로 거부 |
| 연결의 양쪽 파편이 같은 가져오기에 없다 | 연결을 거부 |
| 알아볼 수 있는 줄이 하나도 없다 | 전체를 거부. 관리 API는 400 `no_valid_records`, CLI는 종료 코드 1 |

연결과 이력 줄은 파편 줄 뒤에 있어야 한다.

### 백업과 복구

되살리기로 빈 데이터베이스에 가져오면 위 표에서 「파일 값」인 열과 연결이 원래와 같다. 보통 가져오기는 저장 규칙에 맞는 파편만 같고, 규칙에 걸린 파편은 `transformed`나 `rejected`로 센다. 그래서 백업을 복구할 때는 되살리기를 쓴다.
