---
name: anchormind
description: AnchorMind 장기 기억 MCP 도구(context, recall, remember, reflect, forget, link, amend 등) 핵심 규칙. 세션 시작, 과거 맥락 조회, 에러 해결, 설정·경로 변경, 설계 결정, 세션 종료, 기억 저장·삭제 요청에 적용한다. 상세 규칙은 get_skill_guide 도구로 읽는다.
---

# AnchorMind 기억 도구 규칙

AnchorMind는 세션 간 지식을 파편(원자적 사실 1~2개) 단위로 저장하고 회상하는 MCP 서버다. 전체 파라미터와 내부 동작은 서버의 `get_skill_guide` 도구가 돌려주는 정본(저장소 루트 `SKILL.md`)에서 섹션 단위로 읽는다.

흐름: `context`로 시작하고, 작업 전 `recall`로 확인하고, 확정 즉시 `remember`로 저장하며, `reflect`로 마무리한다.

## 1. 세션 시작

- SessionStart 훅이 `[ANCHOR MEMORY]`, `[CORE MEMORY]` 또는 기억 시스템 섹션을 이미 주입했으면 `context`를 다시 부르지 않는다.
- 주입된 파편이 없을 때만 `context(structured=true, tokenBudget=2000, workspace=프로젝트명)`를 부른다.
- `context(structured=true)`는 파편 본문을 `anchors`, `core`, `learning`, `working`에 한 번씩만 싣고, `rankedInjection.items`에는 순위와 id만 싣는다.
- 첫 요청에 나온 프로젝트명, 서비스명, 에러 키워드로 `recall`을 한 번 더 부른다.
- `preference`는 즉시 적용하고, `error`·`procedure`는 현재 작업과 관련 있는지 확인한다.
- `system_hints`에 미반영 세션 경고가 있으면 사용자에게 알린다.

## 2. recall 선행 규칙

답변·코드·조언 전에 먼저 `recall`을 부른다. 결과가 없거나 부족할 때만 사용자에게 묻는다.

| 신호 | 호출 |
|-|-|
| "이전에", "저번에", "지난번" | `recall(text=내용, includeContext=true)` |
| 프로젝트명, 서비스명 언급 | `recall(topic=프로젝트명, contextText=현재 작업 요약)` |
| 에러, 실패, 이상 동작 | `recall(type="error", keywords=[에러 키워드])` |
| 설정, 환경 변수, 포트, 경로 | `recall(type="fact", keywords=[설정명, 프로젝트명])` |
| 빌드, 배포, 테스트 절차 | `recall(type="procedure", keywords=[프로젝트명, "deploy"])` |
| 설계·결정 회상 | `recall(type="decision", topic=프로젝트명)` |
| 과거 유사 사례 | `recall(caseMode=true, text=증상)` |
| 지시대명사("그거", "그 문제") | `recall(text=직전 맥락 요약)` |

- 정확한 용어는 `keywords`, 자연어 질문은 `text`, 둘 다 있으면 함께 준다.
- 이미 받은 id의 본문은 `recall(ids=[...])`로 연다(최대 20개). 검색 인자와 함께 쓰지 않는다.
- 0건이면 키워드 재구성, `text` 전환, `type` 제거 순으로 다시 찾는다.
- `topic` 필터 때문에 0건이면 `_meta.outside_topic`에 같은 키·workspace의 후보가 최대 3건 실린다.

## 3. remember 저장 계약

확정된 순간 바로 저장한다. 세션 끝 `reflect`로 미루지 않는다.

| 상황 | type | importance |
|-|-|-|
| 사용자 선호, 작업 방식 | preference | 0.9 |
| 에러 원인 확정 | error | 0.8 |
| 에러 해결 확정(원인과 해결 함께) | procedure | 0.8 |
| 아키텍처, 기술 선택(근거 함께) | decision | 0.7 |
| 배포, 빌드, 테스트 절차 | procedure | 0.7 |
| 새 경로, 포트, 설정값 | fact | 0.6 |
| "기억해", "저장해", "메모해" | 해당 type | 1.0, `isAnchor=true` |
| 검증 전 가설 | fact 또는 error | 0.6, `assertionStatus="inferred"` |

- 파편 하나에 사실 1~2개만 담는다. 상한은 300자(`episode`는 1000자)다.
- 상한을 넘으면 기본 설정에서 저장하지 않고 거부한다. 길이를 줄여 다시 보내거나, 사실별로 나눠 `batch_remember`로 보내거나, 작업 경과면 `type="episode"`를 쓴다. 응답을 읽고 고칠 수 없는 훅·스크립트만 `overflow="truncate"`를 쓴다.
- `keywords`는 프로젝트명과 구체 식별자 3~5개, `topic`은 프로젝트명으로 둔다.
- API 키, 비밀번호, 토큰, 개인 식별 번호는 저장하지 않는다.
- 기존 내용이 바뀌면 새로 저장하지 않고 `amend`하거나 `supersedes`·`slot`으로 대체한다.
- 재시도할 수 있는 쓰기에는 `idempotencyKey`(`{작업명}-{날짜}-{순번}`)를 준다.
- 여러 건은 `batch_remember`(최대 200건)로 저장한다. 상한 초과 항목만 거부되면 실패 항목만 고쳐 새 `idempotencyKey`로 다시 보낸다.
- 응답에 `validation_warnings`, `content_truncated`, `importance_capped`, `quotaNearLimit`이 와도 저장은 끝났다. 같은 내용을 다시 저장하지 말고, 수정이 필요하면 `_meta.hints`를 보고 해당 id를 `amend`한다(`sensitive.*`, `importance_capped`, `quotaNearLimit`은 재호출·수정 불필요).

## 4. 호출이 거부되면

입력 검증과 정책 위반은 `isError: true` 도구 결과(`{success: false, code, error, problems, fix, example, retryable}`)로 온다.

- `retryable: true`면 `fix`와 `example`대로 고쳐 다시 부른다.
- `retryable: false`면 다시 부르지 않는다. 원래 작업을 계속하고 저장·처리하지 못한 사실을 사용자에게 알린다. 같은 잘못된 호출을 3회 반복하면 서버가 `retryable: false`로 바꾼다.
- 비밀값 때문에 거부되면 그 값을 지우고 저장한다.
- `example`의 `<<…>>`는 서버가 모르는 값이다. 확인한 값으로 바꾸거나 그 인자를 뺀다. 그대로 보내면 거부한다.
- 별칭이나 JSON 문자열 배열처럼 뜻이 하나뿐인 입력은 서버가 고쳐 받고 `_meta.corrected_args`로 알린다.

## 5. workspace

- 값은 작업 중인 저장소의 git 최상위 폴더 이름이다(예: `my-project`). 하위 폴더에서도 최상위 이름을 쓴다.
- 호출에 `workspace`를 빼면 세션 workspace, 키의 `default_workspace` 순으로 적용한다. 둘 다 없으면 쓰기 호출이 거부된다.
- 모든 프로젝트에서 쓸 전역 기억은 `workspace: ""`를 명시한다.
- 세션 workspace는 `context(workspace=...)`로 정하고, 프로젝트를 바꿀 때도 `context(workspace=새 프로젝트)`를 부른다. 다른 값을 쓰면 `_meta.warnings`에 `workspace_switched`가 온다.
- 홈·시스템·임시 폴더 경로는 대체할 값이 있으면 그 값으로 바꾸고 `workspace_not_project` 경고를 싣고, 없으면 거부한다.
- 이 플러그인 훅은 현재 디렉터리와 git 원격 주소로 workspace를 고른다(키의 `allowed_workspaces` 범위 안).

## 6. recall 결과 활용과 피드백

- similarity 0.7 이상은 답변에 반영하고, 0.4~0.7은 참고하되 확인한다.
- `stale_warning`이 있으면 `_meta.serverTime` 기준으로 시점을 대조하고 현재 상태인지 확인한다.
- `truncated: true`가 붙은 과거 파편은 뒷부분이 잘린 상태이므로 내용을 확인하고 `amend`로 보강한다.
- `other_workspaces`는 근거 부족으로 다른 workspace에서 찾은 파편(최대 5건)이다. 절차·결정은 참고하고 포트·경로 같은 fact는 현재 프로젝트에서 다시 확인한다.
- `device_warning`이 붙은 fact는 다른 장비 기록이므로 현재 장비에서 다시 확인한다.
- `_meta.evidence.weak_match`가 `true`이면 근거가 약하므로 추가 검색하거나 확인한다.
- 응답 메타는 `_meta.searchEventId`, `_meta.hints`로만 읽는다.
- recall 결과를 쓴 뒤 `tool_feedback`을 보낸다: `tool_feedback(tool_name="recall", relevant=true|false, sufficient=true|false, fragment_ids=[...], search_event_id=_meta.searchEventId)`.
  - `relevant=false`: `irrelevance_reason`(`not_stored`, `search_miss`, `scope_leak`, `topic_mismatch`, `not_needed`, `other`)을 넣는다.
  - `relevant=true, sufficient=false`: `insufficiency_reason`(`missing_detail`, `outdated`, `truncated`, `too_few`, `other`)을 넣는다.
- `_meta.hints`의 `suggestion`은 서버가 확인한 사실과 그때 할 일이고, `example`은 빈자리만 채우면 부를 수 있는 호출이다. 상황에 맞는지 읽고 판단한다.

| signal | 행동 |
|-|-|
| `contradiction_pending` | 두 기억을 열어 읽고 확인한 뒤, 맞는 사실을 `supersedes`와 함께 저장 |
| `active_errors` | 해결된 것을 확인했으면 amend로 해결 상태와 방법 기록 |
| `stored_not_found` | 그 기억이 질문의 답일 때만 질문의 낱말을 키워드에 추가 |
| `topic_mismatch`, `no_results` | 비슷한 topic, 조건을 뺀 검색, 다른 표현으로 다시 검색 |
| `unanswered_questions` | 답을 알아낸 질문이면 저장 |
| `recurring_mistake` | 적힌 방법대로 호출 |
| `feedback_sampled` | `example`의 빈자리를 채워 tool_feedback |

## 7. forget, link, amend, 케이스 추적

- 에러를 해결하면 해당 `error` 파편을 `amend(resolutionStatus="resolved", outcome="해결한 방법")`로 닫는다. 다시 쓸 절차가 있으면 `procedure`로 따로 저장한다.
- 인과 관계는 `link`로 잇는다: 에러→해결 `resolved_by`, 원인→결과 `caused_by`, 모순 `contradicts`. 잘못된 링크는 `unlink(fromId, toId, relationType)`로 해제한다.
- 가설 검증 후 `amend(assertionStatus="verified")` 또는 `rejected`로 전환한다.
- 2단계 이상 작업은 `caseId` 형식 `{debug|feat|incident}-{주제}-{YYYY-MM-DD}`로 묶고, 완료 시 `amend(resolutionStatus="resolved", outcome="...")`로 닫는다.
- `remember`, `amend`, `forget`, `link`, `unlink`는 `dryRun=true`로 미리 볼 수 있다.

## 8. 세션 종료

- 의미 있는 작업이 끝나면 `reflect`를 부른다. 이미 `remember`로 저장한 내용은 빼고 요약, 결정, 해결, 남은 질문, `narrative_summary`를 담는다.
- 각 배열 항목은 독립된 사실 1건(300자 이내)이다. 상한을 넘는 항목만 거부되고 나머지는 저장된다.

## 도구 목록

`memory_stats`, `memory_consolidate`, `check_update`, `apply_update`는 마스터 키 세션에만 노출된다.

| 도구 | 용도 |
|-|-|
| `context` | 세션 시작 핵심 기억(앵커, 코어, 학습, 워킹 메모리) 로드 |
| `recall` | 키워드·시맨틱·하이브리드 검색, `caseMode`, `depth`, `timeRange`, `slot` |
| `remember` | 원자적 파편 1건 저장 |
| `batch_remember` | 최대 200건 일괄 저장(`async: true`면 `jobId` 반환) |
| `batch_status` | 비동기 일괄 저장 처리 상태 조회 |
| `reflect` | 세션 요약·결정·해결·절차·미해결 질문 영속화 |
| `forget` | 파편 또는 토픽 삭제 |
| `link` | 파편 간 관계(`resolved_by`, `caused_by`, `part_of`, `contradicts`, `related`) 연결 |
| `unlink` | 파편 간 링크 1건 해제(파편 유지) |
| `amend` | 기존 파편 수정, 확인·케이스 상태 전환 |
| `tool_feedback` | 검색과 도구 결과의 유용성 피드백 |
| `graph_explore` | 인과 체인 추적 |
| `fragment_history` | 파편 변경 이력 조회 |
| `slot_list` | slot 목록과 현재 값 파편 id 조회 |
| `reconstruct_history` | `caseId` 또는 엔티티 단위 작업 흐름 재구성 |
| `search_traces` | 세션·이벤트 기록 탐색 |
| `get_skill_guide` | 정본 활용 가이드 전체 또는 섹션 조회 |
| `session_rotate` | 현재 세션을 새 세션으로 교체 |
| `memory_stats` | 기억 통계(마스터 키) |
| `memory_consolidate` | 기억 유지보수 실행(마스터 키) |
| `check_update` | 서버 업데이트 확인(마스터 키) |
| `apply_update` | 서버 업데이트 적용(마스터 키) |

도구가 보이지 않으면(지연 로딩 클라이언트) `context recall remember reflect`로 넓게 다시 찾는다.

## 기억 도구를 쓸 수 없을 때

모든 HTTP 요청에는 `Authorization: Bearer` 자격 증명이 필요하다(세션 ID만 보내면 401). `Session not found`, `401`, `403`, `ECONNREFUSED`가 나도 저장을 미루지 않는다.

1. 결정, 해결책, 새 사실을 몇 문장으로 정리한다.
2. `MEMENTO_CLI_REMOTE`, `MEMENTO_CLI_KEY`가 있으면 원격 CLI로 저장한다(키를 명령줄에 적지 않는다):
   ```bash
   anchormind remember "저장할 내용" --topic 프로젝트명 --type decision --workspace 프로젝트명
   anchormind recall "검색어" --workspace 프로젝트명
   ```
3. CLI도 쓸 수 없으면 사용자에게 한 줄로 알리고 정리한 내용을 그대로 보여 준다. curl 호출 절차는 `get_skill_guide()` 전체 본문에 있다.

## 상세 참조

`get_skill_guide(section=...)`로 정본에서 필요한 섹션만 읽는다.

| 필요한 것 | 호출 |
|-|-|
| 도구별 파라미터 전체 | `get_skill_guide(section="tools")` |
| 세션 시작, 작업 중, 종료 절차 | `get_skill_guide(section="lifecycle")` |
| 키워드 작성 규칙 | `get_skill_guide(section="keywords")` |
| workspace 기입 규칙 | `get_skill_guide(section="workspace")` |
| 검색 전략 의사결정 | `get_skill_guide(section="search")` |
| 타입별 중요도 기본값과 상한 | `get_skill_guide(section="importance")` |
| 에피소드 기억 | `get_skill_guide(section="episode")` |
| 확산 활성화, 케이스 추적, 확인 상태 | `get_skill_guide(section="experiential")` |
| 유사 사례 검색(CBR) | `get_skill_guide(section="cbr")` |
| 상황별 트리거와 힌트 처리 | `get_skill_guide(section="triggers")` |
| 여러 플랫폼과 기기의 키 구성 | `get_skill_guide(section="multiplatform")` |
| 여러 에이전트의 공동 기억 | `get_skill_guide(section="collaboration")` |
| 지연 로딩 클라이언트 재검색 | `get_skill_guide(section="codex")` |
| 피해야 할 사용 방식 | `get_skill_guide(section="antipatterns")` |
