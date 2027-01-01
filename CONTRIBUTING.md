# 기여 안내

PR을 보내면 [기여물의 라이선스](#기여물의-라이선스-license-of-contributions)에 동의한 것으로 본다. 보안 문제는 공개 이슈 대신 [SECURITY.md](SECURITY.md)의 방법으로 알린다.

## 개발 환경

Node.js 24 이상과 Docker가 필요하다.

```bash
npm install
npm test                 # DB 없이 실행된다
```

서버까지 띄우려면 PostgreSQL과 Redis를 컨테이너로 실행한다.

```bash
docker compose -f docker-compose.dev.yml up -d
docker compose -f docker-compose.dev.yml exec postgres \
  psql -U memento -d memento_dev -c "CREATE EXTENSION IF NOT EXISTS vector"
cp .env.example .env
npm run migrate
npm start
```

`migrate` 전에 `.env`에 다음 값을 넣는다.

| 변수 | 값 |
|-|-|
| `POSTGRES_HOST`, `POSTGRES_PORT` | `localhost`, `35432` |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | `memento_dev`, `memento`, `memento_dev` |
| `REDIS_ENABLED`, `REDIS_HOST`, `REDIS_PORT` | `true`, `localhost`, `36379` |
| `DATABASE_URL` | `postgresql://memento:memento_dev@localhost:35432/memento_dev`. `npm run migrate`는 이 값으로 접속한다 |
| `MEMENTO_ACCESS_KEY` | 직접 정한 키 |

임베딩을 비롯한 나머지 설정은 [설치 문서](docs/INSTALL.md)에, Docker 이미지로 실행하는 방법은 [운영 Docker](docs/operations/production-docker.md)에 있다.

## 코드 규칙

- ES 모듈의 `import`만 쓴다. `require`는 쓰지 않는다.
- 변수는 `const`로 선언하고 값을 바꿔야 할 때만 `let`을 쓴다.
- SQL 값은 `$1`, `$2`로 넘긴다. 문자열에 이어 붙이지 않는다.
- 로그는 `lib/logger.js`의 `logInfo`, `logWarn`, `logError`로 남긴다.
- `catch`에서 오류를 조용히 버리지 않는다. 기록하거나 다시 던진다.
- 환경 변수는 `lib/config.js`나 `config/`에서 읽는다. 다른 파일에서 꼭 읽어야 하면 `config/env-access.js`에 이유를 적는다.
- 서로를 가져오는 순환 import를 만들지 않는다.

폴더별 역할은 [아키텍처](docs/architecture.md)에 있다. 아래는 고칠 때 함께 맞춰야 하는 곳이다.

| 하려는 일 | 함께 고칠 곳 |
|-|-|
| 기억 기능 추가 | `lib/memory/`의 맞는 하위 폴더에 모듈을 만들고 [아키텍처](docs/architecture.md)에 적는다 |
| 환경 변수 추가 | `config/setting-list.js`에 이름과 설명을 넣어야 관리 콘솔에 나온다. 설정 문서([한국어](docs/configuration.md), [영어](docs/configuration.en.md))에도 적는다 |
| 기능 스위치 추가 | 위 항목과 `config/switches.js`. 빠뜨리면 단위 시험이 실패한다 |
| 지표 추가 | `lib/metrics.js`의 레지스트리에 등록하고 [모니터링](docs/operations/monitoring.md)에 적는다 |
| DB 구조 변경 | 새 마이그레이션 파일. [마이그레이션 규약](docs/migration-conventions.md)을 따른다 |
| 새 저장 경로 추가 | 잠금 순서를 [동시성](docs/concurrency.md)에 맞추고 그 문서에 적는다 |
| 도구 인자 변경 | `SKILL.md`와 [API 문서](docs/api-reference.md) |
| 관리 API 경로 추가 | `lib/admin/admin-route-table.js`와 처리 모듈. 새 모듈이면 `lib/admin/admin-handler-registry.js`에도 등록한다. 둘이 맞지 않으면 서버가 뜨지 않는다 |
| LLM CLI 제공자 추가 | 프로세스 실행은 `lib/llm/runners/`에, 설정과 응답 처리는 `lib/llm/providers/`에 둔다 |

`lib/memory/MemoryManager.js`는 요청을 `lib/memory/processors/`의 저장, 검색, 회고, 링크 담당 클래스로 넘기기만 한다. 새 동작은 담당 클래스에 넣는다. 시험에서 `MemoryManager`의 `store` 같은 공유 객체를 바꾸면 담당 클래스에도 함께 바뀐다.

`ContradictionDetector`는 `MemoryManager`를 가져오지 않는다. 순환 import가 생기기 때문이다. 모순을 해소한 기록을 남기려면 생성할 때 `rememberAudit` 콜백을 넘긴다. 콜백이 없으면 기록만 남지 않고 모순은 해소된다.

## 시험

코드를 바꿨으면 다음 세 가지를 돌린다. DB나 LLM을 다루는 코드는 [테스트 문서](docs/testing.md)에서 추가로 돌릴 시험을 찾는다.

```bash
npm test
npm run lint
npm run lint:ratchet
```

- 고친 버그나 새 동작을 확인하는 시험을 `tests/unit/`에 추가한다.
- Redis, DB, 세션 모듈을 불러오는 시험은 끝날 때 연결을 닫고 `assertCleanShutdown()`을 부른다. 빠뜨리면 시험이 끝나지 않는다. 예시는 [테스트 문서](docs/testing.md#연결과-타이머-정리하기)에 있다.
- `lint:ratchet`이나 커버리지의 기준선은 낮추지 않는다. 꼭 필요하면 관리자의 승인을 먼저 받는다.

## Pull Request

`main`으로 PR을 보낸다. 보내기 전에 다음을 확인한다.

- [ ] `npm test`, `npm run lint`, `npm run lint:ratchet`이 통과한다
- [ ] PostgreSQL을 쓸 수 있으면 `npm run test:integration`도 통과한다
- [ ] 마이그레이션을 추가했으면 `npm run lint:migrations`가 통과한다
- [ ] 환경 변수나 스위치를 추가했으면 `npm run env-access -- --strict`와 `npm run switches -- --strict`가 통과한다
- [ ] 위 표에서 함께 고칠 곳을 고쳤다
- [ ] 사용자가 알아야 할 변경을 `CHANGELOG.md`의 `[Unreleased]`에 적었다

커밋 메시지에는 무엇이 어떻게 바뀌는지를 한 줄로 쓴다. 예: `되살린 원문이 나눈 파편의 보관 상태를 이어받게 하기`

## 기여물의 라이선스 (License of Contributions)

Memento MCP는 AGPL-3.0과 상용 라이선스로 함께 배포된다. 그래서 기여를 받을 때 아래 조건이 적용된다. Pull Request나 패치를 보내면 이 조건에 동의한 것으로 본다.

1. 기여물은 AGPL-3.0으로 제공한다.
2. 이와 별도로, 기여자는 저작권자(최진호, Jinho Choi)에게 기여물을 사용, 복제, 수정, 배포하고 다른 라이선스로 재허락할 수 있는 권리를 준다. 이 권리는 영구적이고, 전 세계에 적용되며, 비독점적이고, 무상이며, 취소할 수 없다. 상용 라이선스처럼 AGPL-3.0이 아닌 조건으로 배포하는 것도 이 권리에 포함된다.
3. 기여물에 기여자의 특허가 걸려 있으면, 기여물과 그것을 포함한 Memento MCP를 쓰는 데 필요한 범위에서 2번과 같은 조건으로 특허 사용을 허락한다.
4. 기여물의 저작권은 기여자에게 그대로 남는다. 기여자는 자기 기여물을 다른 곳에서 어떤 조건으로든 쓸 수 있다.
5. 기여자는 기여물을 이 조건으로 제공할 권리가 있다고 보증한다. 회사나 단체에 소속되어 업무로 만든 코드라면 소속 기관의 허락을 받아야 한다. 다른 사람이 만든 코드가 들어 있으면 그 출처와 라이선스를 Pull Request에 적는다.

Memento MCP is distributed under both AGPL-3.0 and a commercial license. By submitting a pull request or patch, you agree to the following terms.

1. You license your contribution under AGPL-3.0.
2. In addition, you grant the copyright holder (Jinho Choi) a perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to use, reproduce, modify, distribute and sublicense your contribution, including under terms other than AGPL-3.0 such as a commercial license.
3. If your contribution is covered by your patents, you grant a patent license on the same terms as item 2, to the extent necessary to use your contribution and Memento MCP as it includes your contribution.
4. You keep the copyright to your contribution and may use it elsewhere under any terms.
5. You confirm that you have the right to submit the contribution under these terms. If you made it as part of your work for an employer or organization, you have their permission. If it includes code written by others, state its source and license in the pull request.

## 릴리스

관리자가 `main`에서 실행한다. 커밋하지 않은 변경이 없고 마지막 커밋의 Tests 워크플로가 성공해야 한다.

```bash
npm run release -- X.Y.Z
```

1. `CHANGELOG.md`의 `[Unreleased]`를 새 버전 절로 옮기고 `package.json`, `package-lock.json`, `SKILL.md`, `SECURITY.md`의 버전을 바꾼다.
2. lint, 마이그레이션 lint, 단위 시험을 돌린다.
3. `release: X.Y.Z` 커밋과 태그를 만든다.
4. 푸시와 GitHub Release 생성 명령을 출력한다. 이 명령은 직접 실행한다.

| 옵션 | 설명 |
|-|-|
| `--date YYYY-MM-DD` | CHANGELOG에 적을 날짜. 기본은 오늘 |
| `--skip-ci-check` | Tests 워크플로 결과를 확인하지 않는다 |
| `--allow-branch` | `main`이 아닌 브랜치에서 실행한다 |

2번이나 3번에서 실패하면 바뀐 파일이 그대로 남는다. 다음 명령으로 되돌리고 원인을 고친 뒤 다시 실행한다.

```bash
git checkout HEAD -- CHANGELOG.md package.json package-lock.json SKILL.md SECURITY.md
```

마이그레이션이 든 릴리스를 운영에 적용할 때는 `npm run migrate` 직전에 백업한다. 순서는 [백업과 복구](docs/operations/backup-restore.md)에 있다.
