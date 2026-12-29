# Recall 품질 검증 절차

작성자: 최진호
작성일: 2026-07-16
수정일: 2026-12-29

## 0. 오프라인 골드셋 계측 (기본 절차)

`benchmark` 서브명령이 100문항 골드셋(`tests/fixtures/recall-goldset.jsonl`)으로 Recall@k / MRR / 지연을 산출한다. 저장문을 격리 키 스코프에 적재하고 패러프레이즈 질의로 순위를 구한 뒤 적재분을 회수하므로 운영 파편을 오염시키지 않는다.

    node bin/memento.js benchmark --repeat 2
    node bin/memento.js benchmark --baseline scripts/baseline-recall.json

합격 기준: `scripts/baseline-recall.json` 대비 회귀 없음(Recall 하락 2pp 이내, 지연 p95 증가 15% 이내). 회귀 시 종료 코드 2.

검색 동작을 바꾸는 변경(랭킹 가중치, 임계값, 레이어 구성, 프로파일)은 이 명령의 전후 비교를 통과해야 한다. 두 기준선과 함께 `--goldset tests/fixtures/recall-goldset-heldout.jsonl`도 앞뒤로 돌려 본다. 이 자료는 긴 대화 기록, 영어와 식별자가 섞인 질의, 저장된 답이 없는 질문으로 이루어져 있고 가중치를 고르는 데 쓰지 않는다. 기준선을 갱신할 때는 `--save-baseline`을 쓴다. 저장 파일에는 임베딩 provider, 모델, 차원이 함께 기록되고, `--baseline` 비교는 모델이나 차원이 다르면 경고한다. 임베딩된 파편이 0건인 실행(`--no-seed` 포함)은 `--save-baseline`을 거부한다. 실행 전에 대상 DB(host, port, database)를 한 줄로 출력하며, 기본 `isolated` 모드는 격리 키 `benchmark-harness-key`(상태 `inactive`) 행을 `api_keys`에 한 번 만든다.

결과의 `miss_stages`는 10위 안에 들지 못한 질의를 놓친 단계로 나눈다. `candidate`는 후보에 없었던 것, `ranking`은 후보에 있었지만 순위에서 밀린 것, `budget`은 토큰 예산에서 잘린 것이다. `answered_as_partial`은 정답이 결과에 있는데도 `evidence.status`가 `partial`이었던 질의 수다.

측정 시 유의할 점이 셋 있다.

- 기본 `isolated` 모드는 적재한 골드셋 파편만 후보로 두므로 회차 간 결과가 동일하다. `--key-scope corpus`는 운영 파편과 경쟁시켜 체감에 가깝지만 코퍼스가 계속 변하므로 회차 간 비교에 쓰지 않는다.
- 적재 시각은 기본으로 지난 365일에 흩어진다(`--age-spread 365`). 모두 같은 날 적재하면 최근성 점수가 같아져, 최근성이나 중요도가 유사도를 덮는 결함이 드러나지 않는다.
- `--repeat`는 한 번 적재 후 평가만 반복한다. 적재 직후 형태소 등록과 자동 링크 생성이 끝나기를 기다리는 안정화 단계가 들어가며, 이 대기를 생략하면 같은 코드에서도 회차마다 순위가 흔들린다.

기준선(기본 임베딩 모델 `Xenova/multilingual-e5-small`, 리랭커 꺼짐, `--age-spread 365`):

| 모드 | 파일 | Recall@1 | Recall@5 | Recall@10 | MRR | p95 |
|-|-|-|-|-|-|-|
| 격리 | `scripts/baseline-recall.json` | 87.0% | 96.0% | 99.0% | 0.914 | 70ms |
| 코퍼스 경쟁 | `scripts/baseline-recall-corpus.json` | 87.0% | 96.0% | 98.0% | 0.910 | 69ms |

코퍼스 경쟁 기준선은 LoCoMo 대화 하나(369턴)를 먼저 적재한 DB에서 잰 값이다. 다음 순서로 다시 만들 수 있다.

    node scripts/build-locomo-goldset.js --out /tmp/locomo.jsonl --conversations 2
    node bin/memento.js benchmark --goldset /tmp/locomo.jsonl --no-cleanup
    node bin/memento.js benchmark --key-scope corpus --save-baseline scripts/baseline-recall-corpus.json

두 기준선은 임베딩 모델이 바뀌면 함께 무효가 된다. 유사도 값의 대역이 모델마다 달라 절대값 비교가 성립하지 않기 때문이다. 모델 교체 시 두 파일을 모두 재수립한다.

## 1. text recall 0건 회복 (P1)

각 쌍은 의미가 동일한 패러프레이즈다. 저장 문장(A)을 키에 remember한 뒤 질의(B)로
recall하여 A가 결과에 포함되고 count > 0인지 확인한다.

아래 10쌍은 이 저장소의 실제 변경 이력(nginx 재시작, 포트 변경, 형태소 백필,
RRF 컷오프, 키워드 추출 등)에서 뽑은 대표 스모크 쌍이다. 조사 원본 셋이
별도로 존재하면 그 값으로 교체하고, 부재 시 아래 쌍을 기준선으로 사용한다.

| # | 저장(A) | 질의(B) | 기대 |
|-|-|-|-|
| 1 | nginx 설정을 변경한 뒤 서비스를 재시작했다 | nginx 재시작한 이유가 뭐였지 | A1 포함, count>0 |
| 2 | 내부 포트를 10000번대로 옮겼다 | 포트 변경 내역 알려줘 | A2 포함, count>0 |
| 3 | morpheme_indexed=false 파편이 형태소 백필 대상이다 | 형태소 인덱싱 안 된 파편 어떻게 처리하나 | A3 포함, count>0 |
| 4 | RRF 후보 컷오프에서 floor 미지정 시 전량 필터링되는 버그를 고쳤다 | recall 결과가 0건 나오던 문제 원인이 뭐였어 | A4 포함, count>0 |
| 5 | extractKeywords가 한글 조사를 스트리핑하도록 바꿨다 | 키워드 추출에서 조사 제거 어떻게 했지 | A5 포함, count>0 |
| 6 | reflect decision 파편 importance를 0.7로 낮춰 permanent 승격을 막았다 | reflect 파편이 영구 보존되는 문제 어떻게 해결했나 | A6 포함, count>0 |
| 7 | search_param_thresholds의 min_similarity가 하한까지 잘못 학습됐다 | 검색 유사도 임계값이 너무 낮게 잡힌 이유는 | A7 포함, count>0 |
| 8 | MorphemeBackfill 잡을 5분 주기로 스케줄러에 등록했다 | 형태소 백필 잡 실행 주기가 어떻게 되나 | A8 포함, count>0 |
| 9 | camelCase 식별자 원형을 소문자화 전에 보존하도록 수정했다 | 코드 식별자가 키워드에서 깨지던 문제 고친 방법 | A9 포함, count>0 |
| 10 | reflect permanent 파편을 신 정책 기준으로 재평가해 강등했다 | reflect 파편 TTL 강등 마이그레이션이 뭐였지 | A10 포함, count>0 |

실행:

저장소에는 스모크 러너가 없다. recall MCP 도구 또는 `memento-mcp recall`로 위 10쌍을 차례로 질의해 확인한다.

합격 기준: 10쌍 전부 count > 0, 정답 파편 상위 노출.

## 2. morpheme_indexed 주간 비율 (P2)

    psql "$DATABASE_URL" -f scripts/recall-quality-metrics.sql

합격 기준: recent_indexed_pct 주간 상승, 4주 내 >= 98%.

## 3. keywords 오염률 (P3)

위 SQL의 polluted_pct. 신규 파편 기준 조사 오염 <= 2%.

## 4. reflect permanent 적재율 (P4)

위 SQL의 permanent_pct. Task 7 마이그레이션 후 유의미 하락.
