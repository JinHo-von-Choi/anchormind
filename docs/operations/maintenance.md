# 유지보수

서버는 만료된 기억 삭제, 중복 병합, 임베딩 생성을 스스로 한다. 여기에는 그 밖에 운영자가 필요할 때 직접 실행하는 작업과 스크립트를 모았다.

| 이런 때 | 볼 곳 |
|-|-|
| 서버가 멈추면 자동으로 재시작하고 싶다 | [와치독](#와치독) |
| 정리 작업을 지금 바로 돌리고 싶다 | [정리 사이클 수동 실행](#정리-사이클-수동-실행) |
| 기억이 자동으로 지워지지 않게 하거나 다시 켜고 싶다 | [자동 정리 끄고 켜기](#자동-정리-끄고-켜기) |
| 기능 스위치가 지금 어떤 값인지 궁금하다 | [기능 스위치 확인](#기능-스위치-확인) |
| 임베딩 모델을 바꿨거나 임베딩이 빠진 기억이 있다 | [임베딩](#임베딩) |
| 쓸모없는 짧은 기억이 검색을 방해한다 | [cleanup-noise](#cleanup-noise) |
| 쓰이지 않는 OAuth 클라이언트가 쌓였다 | [OAuth 클라이언트 정리](#oauth-클라이언트-정리) |
| 지운 기억의 요약이 사건 기록에 남아 있다 | [지운 기억의 요약 정리](#지운-기억의-요약-정리) |
| 오래전에 저장한 기억이 키워드 검색에 안 나온다 | [옛 데이터 보정](#옛-데이터-보정) |
| 심볼릭 기능을 켜려고 한다 | [심볼릭 기능 준비](#심볼릭-기능-준비) |
| LLM 제공자를 바꾸고 응답 형식을 확인하고 싶다 | [LLM 응답 확인](#llm-응답-확인) |
| 변경 전후의 속도를 비교하고 싶다 | [성능 측정](#성능-측정) |

다음 작업은 각 문서에 있다.

| 작업 | 문서 |
|-|-|
| 백업, 복구, 복구 훈련(`scripts/ops/backup.sh`, `scripts/ops/restore-verify.mjs`) | [백업과 복구](backup-restore.md) |
| 업그레이드 순서와 버전별 추가 작업(`scripts/migrate.js`) | [업그레이드 노트](upgrade-notes.md) |
| 큰 표의 색인을 쓰기를 멈추지 않고 만들기(`scripts/ops/online-index.mjs`) | [온라인 마이그레이션](online-migration.md) |
| 외부 노출 점검 | [보안 강화](hardening.md) |
| 상태 확인 경로, 지표, 경보 | [모니터링](monitoring.md) |
| 검색 품질 측정 | [테스트](../testing.md#검색-품질-측정) |

## 실행하기 전에

명령은 모두 저장소 최상위 폴더에서 실행한다. 표에 적은 스크립트 이름은 `scripts/` 폴더 기준이다. 대부분은 옵션 없이 실행하면 대상만 보여 주고, `--execute`, `--apply`, `--confirm` 가운데 그 스크립트가 받는 옵션을 줘야 데이터를 바꾼다.

다음 다섯 개는 옵션 없이 실행하면 바로 바꾼다.

- `backfill-morpheme-dict.js`, `backfill-claims.js`, `post-migrate-flexible-embedding-dims.js`: `--dry-run`으로 먼저 확인할 수 있다.
- `backfill-embeddings.js`, `normalize-vectors.js`: 미리보기가 없다.

어느 DB에 접속하는지는 스크립트마다 다르다.

| 접속 정보를 읽는 곳 | 스크립트 |
|-|-|
| 서버와 같은 `.env`(또는 `DOTENV_CONFIG_PATH`)의 `POSTGRES_*` | 아래 두 줄에 없는 모든 스크립트 |
| `DATABASE_URL` | `normalize-vectors.js` |
| `--url` 또는 `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`. `.env`는 읽지 않는다 | `purge-orphan-case-summaries.js`, `grant-anchor-permission.js`, `backfill-content-tokens.mjs`, `ops/backfill-key-secrets.mjs`, `ops/finish-dedup-scope.mjs`, `ops/online-index.mjs` |

`backfill-claims.js`와 `benchmark-hot-path.js`는 `DATABASE_URL`이 없으면 실행을 거부하지만 접속은 `POSTGRES_*`로 한다. `DATABASE_URL`만 시험 DB로 바꾸면 `.env`에 적힌 DB에 접속하므로, 다른 DB에서 실행할 때는 두 값을 모두 적은 설정 파일을 만들어 `DOTENV_CONFIG_PATH`로 지정한다.

스크립트를 `node`로 직접 실행하면 관리 콘솔에서 저장한 설정이 적용되지 않는다. 임베딩 모델처럼 콘솔에서 바꾼 값이 있으면 같은 값을 환경 변수로 주거나, 저장한 설정까지 읽는 `anchormind backfill`과 `anchormind cleanup`을 쓴다.

## 와치독

`memento-watchdog.sh`는 서버가 응답하지 않을 때 systemd 서비스를 재시작한다. cron에 넣어 1분마다 실행한다.

```
* * * * * <저장소 경로>/memento-watchdog.sh >> <로그 경로>/memento-watchdog.log 2>&1
```

재시작에는 `sudo systemctl restart`를 쓴다. cron을 실행하는 계정이 이 명령을 비밀번호 없이 쓸 수 있어야 한다. systemd를 쓰지 않으면 `MEMENTO_WATCHDOG_RESTART_CMD`에 재시작 명령을 넣는다. 주소, 서비스 이름, 대기 시간을 바꾸는 `MEMENTO_WATCHDOG_*` 변수는 [설정 문서](../configuration.md)에 있다. 이 변수들은 서버의 `.env`가 아니라 cron 작업의 환경에서 읽는다.

- `GET /health/live`가 5초 안에 200으로 답하지 않으면 재시작한다. DB 장애는 서버를 재시작해도 풀리지 않으므로 `/health/ready`의 변화는 로그에만 남긴다.
- 서비스가 뜬 지 120초가 안 됐으면 재시작하지 않는다.
- 재시작해도 살아나지 않으면 다음 재시작까지 60초를 기다리고, 그 뒤로 기다리는 시간을 두 배씩 1800초까지 늘린다. 다시 200이 오면 처음으로 돌아간다.
- 상태 파일(`/tmp/memento-watchdog.state`)에 쓸 수 없으면 재시작 간격을 지킬 수 없어서 재시작하지 않고 로그만 남긴다.

## 정리 사이클 수동 실행

만료 삭제, 중복 병합, 등급 조정, 앵커 승격 같은 정리 작업은 `CONSOLIDATE_INTERVAL_MS`(기본 8시간)마다 한 번 돈다. 기다리지 않고 지금 돌리려면 마스터 키로 연결한 클라이언트에서 `memory_consolidate` 도구를 부른다. 일반 키의 도구 목록에는 이 도구가 나오지 않는다.

클라이언트 없이 서버 호스트에서 돌리는 방법도 있다.

```bash
node -e "(async () => {
  await import('./lib/env-file-load.js');
  const { loadSettingsForCli } = await import('./lib/settings/boot.js');
  await loadSettingsForCli();
  const { MemoryManager } = await import('./lib/memory/MemoryManager.js');
  console.log(JSON.stringify(await MemoryManager.create().consolidate(), null, 1));
  process.exit(0);
})()"
```

`loadSettingsForCli()`를 빼면 관리 콘솔에서 끈 자동 정리가 적용되지 않아 보존하려던 기억이 지워질 수 있다.

결과에는 단계마다 처리한 수가 나온다.

| 항목 | 뜻 |
|-|-|
| `expiredDeleted` | 만료되어 지운 파편 수 |
| `ttlTransitions` | 보존 등급이 바뀐 파편 수 |
| `fragmentsSplit` | 나눈 긴 파편 수 |
| `semanticDedupMerged` | 뜻이 같아 병합한 파편 수 |
| `utilityUpdated` | 유용도 점수를 다시 계산한 파편 수 |
| `anchorsPromoted` | 앵커로 승격한 파편 수 |
| `anchorPromotionEnabled` | 앵커 자동 승격(`MEMENTO_AUTO_PROMOTE_ANCHORS`)이 켜져 있는지 |

`stages`에서 `skipped`인 단계는 설정이 꺼져 있거나(`disabled_by_config`) 자동 정리가 꺼져 있거나(`retention_manual`) 다시 켠 뒤 기다리는 중(`retention_resume_pending`)이라 건너뛴 것이다. 병합하면 정보가 빠질 수 있어 멈춘 건수는 `memento_consolidate_gate_blocked_total{stage,reason}`에 나온다.

앵커로 승격된 파편은 `permanent` 등급이 되어 `forget`에 `force: true`를 줘야 지워진다. 점검용으로 만든 파편은 정리를 돌리기 전에 지운다.

## 자동 정리 끄고 켜기

자동 정리는 세 범위에서 끌 수 있고 하나라도 꺼져 있으면 그 범위의 기억을 정리 작업이 지우거나 닫지 않는다.

| 범위 | 끄는 방법 |
|-|-|
| 전체 | `MEMENTO_RETENTION_MODE=manual` |
| 키 하나 | `anchormind retention set <key> --auto-cleanup off --confirm` 또는 관리 콘솔의 Cleanup Settings |
| 키의 workspace 하나 | 위 명령에 `--workspace <이름>` 추가 |

지금 어디가 꺼져 있는지는 `anchormind retention status`로 본다. 관리 API `GET /v1/internal/model/nothing/stats`의 `retention`에도 나온다. 전체를 껐을 때 건너뛴 단계 수는 `memento_lifecycle_skipped_total{stage,reason}`이 센다.

자동 정리를 꺼도 다음 경우에는 기억이 지워지거나 닫힌다.

- `forget`, 관리 콘솔에서 직접 한 삭제와 병합, 모순 해소
- 관리자가 정한 보존 기간이 끝났을 때. 막으려면 그 범위에 `--no-expiry`를 준다
- `remember`의 `supersedes`나 `slot`으로 새 기억이 옛 기억을 대신할 때
- 정리 작업을 되돌릴 때, 세션 동안만 쓰는 작업 기억이 만료될 때
- `anchormind cleanup --include-manual`

다시 켤 때는 그동안 쌓인 대상이 다음 정리에서 한꺼번에 처리된다. 그래서 다음 순서로 켠다.

1. `anchormind retention preview <key>`로 다음 정리에서 지워질 수, 등급이 내려갈 수, 닫힐 수를 본다.
2. 키나 workspace는 `retention set ... --auto-cleanup on --resume-after-days <일> --confirm`으로 켠다. 기본 7일 동안은 꺼진 상태를 유지하므로 그 사이에 다시 확인하고 되돌릴 수 있다.
3. 전체를 켤 때는 `MEMENTO_RETENTION_MODE=auto`와 함께 `MEMENTO_RETENTION_AUTO_AFTER`에 시작할 시각(ISO 8601)을 넣는다. 두 변수에 잘못된 값을 넣으면 기억이 지워지지 않도록 꺼진 상태로 동작한다.

자동 정리가 꺼진 범위에서 서로 모순되는 기억이 생기면 `contradicts` 링크만 걸린다. 이런 쌍은 나중에 자동 정리를 켜도 다시 판정하지 않으므로 관리 콘솔의 모순 처리 화면에서 직접 해소한다.

보존 설정은 `export` 파일에 들어가지 않는다. 다른 서버로 옮긴 뒤 다시 설정한다.

### part_of 묶음 보호

하나의 기억이 `part_of` 링크로 여러 조각에 나뉘어 있을 때 일부 조각만 정리되면 내용을 알 수 없게 된다. 그래서 만료 삭제, `permanent` 강등, 압축은 살아 있는 묶음에 든 파편을 건너뛴다. 상위 파편, 하위 파편, 같은 상위 파편을 둔 다른 조각 가운데 하나라도 열려 있으면 살아 있는 묶음이다. 중복 병합과 새 사실로 바꾸는 일은 그대로 한다.

- 필요 없어진 묶음은 `forget`으로 지우거나 `unlink`로 `part_of` 링크를 끊는다.
- `retention preview`와 키 통계의 `expiringSoon`은 보호 중인 파편을 빼고 센다.
- 보호를 끄려면 `MEMENTO_RETENTION_PROTECT_PART_OF=false`로 둔다.
- 링크가 많은 DB는 migration-085를 적용하기 전에 이 기능이 쓰는 색인을 온라인으로 만든다.

```bash
node scripts/ops/online-index.mjs --confirm \
  --index idx_fragment_links_part_of_from --index idx_fragment_links_part_of_to
```

## 기능 스위치 확인

`switch-report.mjs`는 기능 스위치마다 지금 값, 기본값, 켜짐 여부를 표로 출력한다. 업그레이드 전후나 환경 변수를 바꾼 뒤에 확인한다.

```bash
set -a; . <환경 파일>; set +a     # 스크립트는 .env를 읽지 않으므로 셸에 먼저 올린다
npm run switches
npm run switches -- --strict      # 값이 잘못된 스위치가 있으면 종료 코드 1
```

실행 중인 서버의 값은 기동 로그의 `[Startup] switches:` 줄과 관리 API `GET /v1/internal/model/nothing/stats`의 `switches`에 요약으로 나온다. 관리 콘솔에서 저장한 값까지 반영된 것은 이쪽이다. 키, 토큰, 주소를 담는 변수는 표에 나오지 않는다.

## 임베딩

관리 콘솔에서 모델을 바꾸면 서버가 새 임베딩을 다 만든 뒤 바꿔 끼우므로 아래 스크립트가 필요 없다. 명령으로 바꾸는 순서는 [업그레이드 노트](upgrade-notes.md)에, 모델을 고르는 기준은 [임베딩](../embedding.md)에 있다.

| 스크립트 | 언제 쓰나 | 옵션 |
|-|-|-|
| `backfill-embeddings.js` | 제공자 장애 중에 저장해서 임베딩이 빠진 파편이 있을 때. `anchormind backfill`, `npm run backfill:embeddings`와 같다 | 없음 |
| `backfill-morpheme-dict.js` | 형태소 사전에 임베딩이 빠진 행이 쌓였을 때 | `--dry-run`, `--batch`(100), `--sleep-ms`(1000), `--max` |
| `backfill-fragment-segments.js` | 긴 파편을 나눈 구간의 임베딩이 없을 때 | `--apply`, `--limit=<n>`(200, 최대 100000), `--since-hours=<n>` |
| `backfill-synthetic-query-versions.js` | 예상 질문이 지금 본문과 맞지 않을 때. `npm run backfill:synthetic-query-versions`와 같다 | `--apply`, `--limit=<n>`(최대 10000), `--delete-stale` |
| `check-embedding-consistency.js` | 저장된 벡터와 설정의 차원, 모델이 맞는지 볼 때 | `--record` |
| `post-migrate-flexible-embedding-dims.js` | `EMBEDDING_DIMENSIONS`나 `EMBEDDING_STORAGE`를 바꿨을 때 | `--dry-run` |
| `normalize-vectors.js` | 정규화하지 않은 벡터를 주는 제공자의 임베딩이 저장돼 있을 때. 다시 실행해도 된다 | 없음 |

**backfill-embeddings**는 임베딩이 비어 있는 파편만 10건씩 0.5초 간격으로 채운다. 서버도 5분마다 500건씩 같은 일을 하므로 급하지 않으면 기다려도 된다. 외부 API를 쓰면 비용이 든다. 실패한 파편은 나머지를 마친 뒤 다시 시도한다. 그래도 남거나 잇달아 20번 실패하면 오류를 보이고 종료 코드 1로 끝난다. 이때는 제공자 설정을 확인하고 다시 실행한다.

**backfill-fragment-segments**로 많은 양을 채울 때는 색인 `idx_fseg_embedding_hnsw`를 지우고 끝난 뒤 다시 만들면 빠르다.

**backfill-synthetic-query-versions**의 `--delete-stale`은 `--apply`와 함께 쓰며, 본문이 바뀌기 전에 만든 질문을 지운다. 질문을 만들 때 파편마다 LLM을 한 번 부른다.

**check-embedding-consistency**는 서버가 뜰 때마다 같은 검사를 한다. 차원이 다르면 서버가 뜨지 않는다. 차원은 같고 모델만 다르면 경고가 나온다. 이때는 검색 품질이 떨어지므로 임베딩을 모두 다시 만들고 `--record`로 지금 모델을 `embedding_profile` 표에 기록한다.

**post-migrate-flexible-embedding-dims**는 `fragments`, `morpheme_dict`, `fragment_synthetic_query`, `fragment_segment`의 벡터 열을 설정에 맞춘다. 차원이 바뀐 표의 기존 임베딩은 지워지고, 바꾸는 동안 표가 잠기므로 서버를 멈추고 실행한다. `EMBEDDING_STORAGE`(`vector`, `halfvec`)만 바꿨으면 값을 그대로 옮긴다.

`npm run migrate`는 `fragment_synthetic_query`와 `fragment_segment`의 벡터 열이 `fragments`와 다르면 두 표의 행을 지우고 열을 맞춘다. 지운 행은 해당 기능이 켜진 서버가 다시 만들며, 그동안 검색 결과가 줄 수 있다.

## cleanup-noise

검색 결과와 `context`의 자리만 차지하는 파편을 찾아 지운다. `anchormind cleanup`과 같은 스크립트다.

| 대상 | 조건 |
|-|-|
| 너무 짧은 파편 | 10자 미만이고 조회가 1회 이하이며 앵커가 아니다 |
| 내용 없는 세션 요약 | `type`이 `fact`이고 본문에 `파편 0개 처리`가 있으며 `importance`가 0.3 미만이다 |
| 모순 검사가 남긴 기록 | 본문이 `[모순 해결]`로 시작하고 조회가 1회 이하이며 `importance`가 0.3 미만이다. `--include-nli`를 줄 때만 지운다 |

```bash
anchormind cleanup                            # 대상 수와 표본만 보여 준다
anchormind cleanup --include-nli
anchormind cleanup --execute
anchormind cleanup --execute --include-nli
```

자동 정리가 꺼진 범위의 파편은 건너뛰고 건너뛴 수를 보여 준다. 그 파편까지 지우려면 `--include-manual`을 준다. 지울 때는 `forget`처럼 링크와 사례 기록의 사본도 함께 정리한다.

`node scripts/cleanup-noise.js`로 직접 실행하려면 셸에 `POSTGRES_HOST`나 `DATABASE_URL`이 있어야 한다. `.env`에만 있으면 거부한다.

## OAuth 클라이언트 정리

웹 클라이언트를 연결할 때마다 OAuth 클라이언트가 자동으로 등록된다. 등록만 하고 한 번도 쓰지 않은 오래된 클라이언트를 지운다. API 키에 묶인 클라이언트는 지우지 않는다. 지우면 되돌릴 수 없으므로 표를 먼저 백업한다.

```bash
pg_dump -t agent_memory.oauth_clients -Fc -f oauth_clients.dump
node scripts/purge-oauth-clients.js                         # 대상 수와 표본만 보여 준다
node scripts/purge-oauth-clients.js --older-than-days 45    # 기준일. 기본 30
node scripts/purge-oauth-clients.js --execute               # 200건씩 지운다
```

## 지운 기억의 요약 정리

사건 기록(`case_events`)에는 원본 기억을 요약한 문장이 들어 있다. `forget`은 기본(`MEMENTO_FORGET_CASCADE=on`)으로 이 요약까지 지운다. 이 설정을 끈 동안 지운 기억이나 만료, 병합으로 사라진 기억의 요약은 남아 있을 수 있다. 이 스크립트는 원본이 없는 요약을 `[삭제됨]`으로 바꾼다. 사건의 순서와 연결은 그대로 둔다.

```bash
export PGHOST=<호스트> PGDATABASE=<DB> PGUSER=<계정> PGPASSWORD=<비밀번호>
node scripts/purge-orphan-case-summaries.js                               # 대상 수와 event_id 표본만 보여 준다
pg_dump -t agent_memory.case_events -Fc -f case_events.dump
node scripts/purge-orphan-case-summaries.js --execute --i-have-a-backup
```

| 옵션 | 설명 |
|-|-|
| `--url <postgres://...>` | 대상 DB. 없으면 `PG*` 환경 변수 |
| `--execute --i-have-a-backup` | 실제로 바꾼다. 둘 다 있어야 한다 |
| `--batch <n>` | 한 번에 처리할 수. 기본 500, 1~10000 |

종료 코드는 성공이 0, 실행 실패가 1, 인자나 대상 거부가 2다. `MEMENTO_FORGET_CASCADE`를 끈 동안 생긴 모순 해소 기록에는 두 기억의 앞 80자가 들어 있다. 원본이 이미 지워졌으면 이 스크립트로 찾을 수 없으므로 `[모순 해결]`로 시작하는 파편을 검색해 직접 지운다.

## 옛 데이터 보정

예전 버전에서 저장한 기억을 지금 방식에 맞게 고치는 스크립트다. 새로 설치한 서버에서는 쓸 일이 없다. 옵션 없이 실행하면 대상 수와 표본만 보여 주고, 표에 적은 옵션을 주면 실제로 바꾼다.

| 스크립트 | 고치는 문제 | 실행 옵션 |
|-|-|-|
| `backfill-split-keywords.js` | 긴 파편을 나눠 만든 파편에 키워드가 없어 키워드 검색에 안 나온다 | `--execute` |
| `backfill-body-keywords.js` | 본문에 있는 함수나 변수 이름이 키워드에 없다. 기존 키워드는 그대로 두고 더한다 | `--execute` |
| `reextract-reflect-keywords.js` | `reflect`가 만든 파편의 키워드에 조사가 붙어 있다 | `--execute` |
| `downgrade-reflect-ttl.js` | `reflect`가 만든 파편이 지나치게 많이 `permanent` 등급이 됐다. 앵커는 건드리지 않는다 | `--execute` |
| `reset-search-param-thresholds.js` | 자동으로 학습한 검색 유사도 기준이 너무 낮다. 0.5 미만인 값을 기본값으로 되돌린다 | `--execute` |
| `backfill-learning-source.js` | 본문이 `LEARNING:`으로 시작하는 파편이 `context`의 학습 구역에 안 나온다 | `--execute` |
| `backfill-fragment-lineage.js` | 나눠 만든 파편에 원본 기록이 없어 원본을 지웠는지 알 수 없다 | `--execute` |
| `backfill-workspace-inference.js` | workspace 없이 저장한 파편이 어느 프로젝트 것인지 모른다. 추정한 값은 `workspace_inferred` 열에만 적고 `workspace`는 바꾸지 않는다 | `--execute`, `--batch-id=<이름>` |
| `normalize-feedback-tool-names.js` | 같은 도구의 평가 기록이 여러 이름으로 나뉘어 있다 | `--execute` |
| `cleanup-legacy-split-fragments.js` | 원본이 사라진 채 한 번도 조회되지 않은 조각이 남아 있다. `importance`가 0.4 미만인 것만 한 번에 5000건까지 지운다 | `--apply --yes` |

다음 스크립트는 특정 마이그레이션이나 설정을 바꿀 때 한 번 쓴다.

| 스크립트 | 언제 쓰나 | 실행 옵션 | 순서 |
|-|-|-|-|
| `grant-anchor-permission.js` | 앵커 권한 검사(`MEMENTO_ANCHOR_PERMISSION`)를 켜기 전. 최근 90일 안에 앵커를 만든 키에 `anchor` 권한을 준다 | `--apply` | [업그레이드 노트](upgrade-notes.md) |
| `ops/backfill-key-secrets.mjs` | migration-059 뒤. 키 해시를 `api_key_secrets` 표로 옮긴다 | `--confirm` | [온라인 마이그레이션](online-migration.md) |
| `ops/finish-dedup-scope.mjs` | migration-050 뒤. 중복 판정 범위를 키에서 workspace로 바꾸는 마지막 단계 | `--confirm` | [온라인 마이그레이션](online-migration.md) |
| `backfill-content-tokens.mjs` | 본문 키워드 검색(`MEMENTO_LEXICAL_CHANNEL`)을 켜기 전. 중단해도 이어서 할 수 있다 | `--confirm`, `--job`, `--batch-size`, `--restart`, `--retry-failures` | [온라인 마이그레이션](online-migration.md) |

키워드와 형태소 색인이 얼마나 채워졌는지는 다음 질의로 본다. 형태소 색인 비율, 조사가 붙은 키워드 비율, `reflect` 파편의 `permanent` 비율, 0.5 미만으로 내려간 검색 기준 수가 나온다.

```bash
psql "$DATABASE_URL" -f scripts/recall-quality-metrics.sql
```

## 심볼릭 기능 준비

심볼릭 기능은 파편에서 "무엇이 어떻다"는 주장(claim)을 뽑아 `fragment_claims` 표에 두고, 같은 주장에 긍정과 부정이 엇갈리는지 찾는 데 쓴다. `MEMENTO_SYMBOLIC_CLAIM_EXTRACTION`을 켜면 새로 저장하는 파편에서는 서버가 뽑지만 이미 저장된 파편에는 없다. 그래서 이 값을 켤 때 한 번 채운다. 규칙으로 뽑으므로 LLM이나 임베딩 비용이 들지 않는다. 플래그가 꺼져 있어도 실행된다.

```bash
export DATABASE_URL=postgresql://...     # .env의 POSTGRES_*와 같은 DB
node scripts/backfill-claims.js --dry-run --verbose --limit 100
node scripts/backfill-claims.js --batch-size 500 --rate-limit-ms 200
```

| 옵션 | 기본값 | 설명 |
|-|-|-|
| `--batch-size <n>` | 500 | 한 번에 처리할 파편 수 |
| `--rate-limit-ms <n>` | 100 | 묶음 사이에 쉬는 시간(ms) |
| `--tenant-key <key_id>` | 전체 | 이 키의 파편만 처리한다. `master`는 마스터 키의 파편이다 |
| `--limit <n>` | 제한 없음 | 처리할 파편 수 |
| `--min-confidence <0-1>` | 0.5 | 이보다 확신이 낮은 주장은 저장하지 않는다 |
| `--dry-run` | | 저장하지 않고 수만 센다 |
| `--verbose` | | 묶음마다 로그를 남긴다 |

끝나면 요약이 나온다.

| 항목 | 뜻 |
|-|-|
| `examined` | 살펴본 파편 수 |
| `fragments_with_claims` | 주장이 나온 파편 수 |
| `claims_extracted`, `claims_filtered`, `claims_inserted` | 뽑은 수, 확신이 낮아 버린 수, 저장한 수 |
| `extractor_errors`, `insert_errors` | 추출과 저장에 실패한 수 |
| `tenant_violations` | 파편과 주장의 키가 다른 수. 0이 아니면 플래그를 켜지 말고 원인을 먼저 찾는다 |

서버가 뽑은 수는 `memento_symbolic_claim_extracted_total{extractor,polarity}`에, 심볼릭 검사가 막은 수는 `memento_symbolic_gate_blocked_total{phase,reason}`에 나온다. 스크립트가 처리한 수는 서버 지표에 들어가지 않는다.

`MEMENTO_SYMBOLIC_*` 플래그를 모두 켠 뒤에는 실행 중인 서버에 요청을 보내 저장 거부, 경고, 검색 설명, 지표를 확인한다. 저장소의 `.env`와 `python3`가 있어야 한다. 하나라도 실패하면 종료 코드 1이다.

```bash
bash scripts/smoke-test-symbolic.sh
```

## LLM 응답 확인

LLM 제공자를 바꾸거나 프롬프트를 고친 뒤 실제 LLM이 서버가 기대하는 JSON 모양으로 답하는지 확인한다. 세션 회고, 긴 기억 나누기, 대체 판정, 모순 판정, 기억 평가의 다섯 가지를 부른다. `.env`의 `LLM_PRIMARY`와 `LLM_FALLBACKS`를 쓴다.

```bash
node scripts/test-llm-callers.mjs
```

끝에 `PASS: 5/5  FAIL: 0/5`처럼 나오고 하나라도 실패하면 종료 코드 1이다. 제공자 설정은 [LLM 제공자](llm-providers.md)에 있다.

## 성능 측정

코드나 설정을 바꾸기 전후를 비교하는 도구다. 데이터를 저장하고 지우므로 일회용 시험 DB에서만 실행한다. 비교할 때는 데이터, 질의, 동시 요청 수, 캐시 상태를 같게 맞춘다.

| 스크립트 | 재는 것 | 옵션 |
|-|-|-|
| `benchmark-hot-path.js` | `remember`, `recall`, `link`, `reflect`의 지연 | `--remember`(100), `--recall`(100), `--link`(100), `--reflect`(10), `--output`(`scripts/baseline-v27.json`) |
| `measure/recall-scale.mjs` | 파편 수에 따른 `recall` 지연. 로컬 DB만 받는다 | `--database-url`, `--sizes`(10000,100000), `--queries`(100), `--keep` |
| `measure/tokenizers.mjs` | JS/WASM과 Rust 토크나이저의 저장, 검색, `context` 지연과 CPU, 메모리 | `--mode all\|base\|bpe\|garu\|both`, `--rounds`(3, 최대 4), `--language ko\|mixed`, `--redis-port`, `--embeddings` |
| `measure-hook-latency.mjs` | 훅 요청을 받는 데 걸리는 시간 | `--concurrency`(50), `--rounds`(10), `--keys`(1) |
| `measure/context-annotation-tokens.mjs` | `MEMENTO_CONTEXT_ANNOTATE`를 켰을 때 늘어나는 토큰. DB가 필요 없다 | `--fragments`, `--window`, `--base-date`, `--out` |
| `measure/protocol-era-probe.mjs` | 새 MCP 규격을 먼저 시도하는 클라이언트가 연결되는지 | `--port`(18913) |

**benchmark-hot-path**는 심볼릭 플래그를 켜기 전후에 한 번씩 실행해 파일 두 개를 비교한다. 기본 출력 파일은 저장소에 들어 있는 기준선이므로 `--output`으로 다른 경로를 준다. 결과에는 `runAt`, `gitSha`, `note`와 항목별 `p50`, `p95`, `p99`, `n`이 들어 있다.

```bash
export DOTENV_CONFIG_PATH=<일회용 DB 설정 파일>     # POSTGRES_*와 DATABASE_URL을 모두 적는다
node scripts/benchmark-hot-path.js --output /tmp/before.json
MEMENTO_SYMBOLIC_ENABLED=true MEMENTO_SYMBOLIC_SHADOW=true \
  node scripts/benchmark-hot-path.js --output /tmp/after.json
```

운영 중인 서버에서는 `memento_symbolic_op_latency_ms{op}`가 `shadow_recall`, `explain`, `cbr_filter`, `claim_extraction`에 걸린 시간을 나눠 보여 준다. 관리 콘솔의 파편 목록이 느릴 때는 `memento_admin_fragment_list_stage_seconds{stage,mode}`로 어느 질의가 느린지 본다.

**measure/tokenizers**는 `npm run build:native`로 만든 모듈이 있어야 한다. 네이티브 토크나이저를 켤지 정할 때 쓴다. 구성마다 저장된 본문, 토큰 수, 색인이 같은지도 비교한다. 시험 DB의 포트가 다르면 `POSTGRES_PORT`와 `DB_LANE_SERVER_ALLOW=localhost:<포트>`를 준다. `--redis-port`에는 비어 있는 일회용 Redis를 주며 6379는 받지 않는다. `--embeddings`를 주면 `EMBEDDING_PROVIDER`와 필요한 접속 정보도 준다.

**measure-hook-latency**는 시험 DB를 만들고 끝나면 지운다.

```bash
DOTENV_CONFIG_PATH=.env.test MEMENTO_ACCESS_KEY=<임의의 값> node scripts/measure-hook-latency.mjs
```

**measure/protocol-era-probe**는 같은 프로세스에 임시 서버를 띄운다. 운영 설정을 읽지 않도록 `DOTENV_CONFIG_PATH`가 없는 파일이나 임시 폴더의 파일을 가리켜야 하고 포트 57332는 받지 않는다.

```bash
DOTENV_CONFIG_PATH=/nonexistent/.env MEMENTO_METRICS_DEFAULT=off REDIS_ENABLED=false CACHE_ENABLED=false \
  node scripts/measure/protocol-era-probe.mjs
```
