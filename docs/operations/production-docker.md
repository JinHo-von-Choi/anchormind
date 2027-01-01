# Docker로 상시 운영하기

서버를 Docker Compose로 계속 켜 두고, 호스트가 재부팅된 뒤에도 사람 손 없이 다시 뜨게 하는 방법이다. 저장소의 `docker-compose.dev.yml`과 `docker-compose.test.yml`은 개발과 시험용이라 재시작 정책이 없다. 운영에는 아래 예시를 쓴다.

## 이미지

`docker build --target <대상>`이나 Compose의 `build.target`으로 고른다.

| 대상 | 용도 |
|-|-|
| `standard`(기본) | 외부 임베딩 API를 쓰는 설치. 로컬 모델을 실행하는 모듈이 들어 있지 않다 |
| `native` | `standard`에 Rust 토크나이저 모듈을 더한 이미지 |
| `local-models` | 로컬 임베딩, 내장 리랭커, 내장 NLI를 쓰는 설치. `onnxruntime-node`가 glibc용으로만 나와서 Debian 이미지를 쓴다 |

- 컨테이너는 `node` 사용자로 실행된다.
- 로그(`LOG_DIR=/data/logs`), 정리 보고서(`MEMENTO_REPORT_DIR=/data/reports`), 로컬 모델(`MEMENTO_MODEL_CACHE_DIR=/data/models`)은 `/data` 볼륨에 쓴다. 이 볼륨을 이름 있는 볼륨으로 붙여야 컨테이너를 다시 만들어도 남는다.
- 이미지의 `HEALTHCHECK`는 30초마다 `/health/ready`를 불러 DB가 응답하는지 본다. 시작하고 60초(`local-models`는 300초) 동안의 실패는 세지 않는다.

## Compose 예시

저장소 최상위에 `docker-compose.prod.yml`로 저장하고 환경에 맞게 고친다. 같은 폴더의 `.env`에는 [INSTALL.md](../INSTALL.md)의 설정과 `POSTGRES_PASSWORD`, `REDIS_ENABLED=true`를 적는다.

```yaml
# docker compose -p anchormind -f docker-compose.prod.yml up -d --build
services:
  postgres:
    image: pgvector/pgvector:pg15
    restart: unless-stopped
    environment:
      POSTGRES_DB:       ${POSTGRES_DB:-memento}
      POSTGRES_USER:     ${POSTGRES_USER:-memento}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?POSTGRES_PASSWORD를 .env에 설정하라}
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-memento} -d ${POSTGRES_DB:-memento}"]
      interval: 5s
      timeout: 5s
      retries: 12
      start_period: 20s
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3" }

  redis:
    image: redis:7-alpine
    restart: unless-stopped
    # 비밀번호를 쓰려면: command: ["redis-server", "--appendonly", "yes", "--requirepass", "${REDIS_PASSWORD}"]
    command: ["redis-server", "--appendonly", "yes"]
    volumes:
      - redisdata:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 5s
      retries: 12
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3" }

  # DB 마이그레이션. 서버보다 먼저 끝나야 한다.
  migrate:
    build: .
    restart: "no"
    command: ["node", "scripts/migrate.js"]
    env_file: .env
    environment:
      POSTGRES_HOST: postgres   # 컨테이너 안에서는 localhost가 아니라 서비스 이름을 쓴다
      REDIS_HOST: redis
      DATABASE_URL: ""          # 비워 두면 POSTGRES_* 값으로 접속한다. .env의 localhost 주소를 쓰지 않게 한다
    depends_on:
      postgres:
        condition: service_healthy

  anchormind:
    build: .
    restart: unless-stopped
    env_file: .env
    environment:
      POSTGRES_HOST: postgres
      REDIS_HOST: redis
    ports:
      - "127.0.0.1:57332:57332"   # 외부 접속은 리버스 프록시를 거친다
    volumes:
      - app_data:/data
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy
      migrate:
        condition: service_completed_successfully
    # /health는 Redis가 끊겨 degraded여도 200을 돌려주므로 status 값을 확인한다.
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:57332/health').then(r=>r.json()).then(j=>process.exit(j.status==='healthy'?0:1)).catch(()=>process.exit(1))"]
      interval: 15s
      timeout: 10s
      retries: 8
      start_period: 300s   # local-models가 모델을 처음 내려받는 시간. standard는 60s면 된다
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3" }

volumes:
  pgdata:
  redisdata:
  app_data:
```

- DB와 Redis는 호스트 포트를 열지 않는다. 서버는 `127.0.0.1`에만 열고 외부 접속은 TLS를 처리하는 리버스 프록시로 받는다. 공개하기 전에 [hardening.md](hardening.md)를 확인한다.
- `.env`의 권한은 600으로 두고, 키를 명령줄에 적지 않는다.
- 이미지 태그는 고정한다. 태그가 가리키는 버전이 바뀌면 재부팅 때 원하지 않은 업그레이드가 된다. PostgreSQL의 메이저 버전을 올릴 때는 볼륨을 그대로 쓸 수 없으므로 덤프하고 복원한다.
- `pgdata`와 `redisdata` 볼륨을 백업한다. 방법은 [backup-restore.md](backup-restore.md)에 있다.

## 네이티브 토크나이저 켜기

`native` 이미지는 Rust 모듈로 토큰 수를 세고 한국어 형태소를 나눌 수 있다. 이미지를 쓰지 않고 호스트에서 Node로 실행하면 `npm run build:native`로 모듈을 만든다. 이 명령에는 Rust와 Cargo가 필요하고, 서버를 실행할 환경과 운영체제, 아키텍처, libc가 같은 곳에서 실행해야 한다.

1. Compose의 `anchormind.build`에 `context: .`과 `target: native`를 적고 다시 빌드한다.
2. `MEMENTO_TOKEN_COUNTER=native`를 켠다. 저장이나 검색을 한 번 한 뒤 `/metrics`의 `memento_tokenizer_native_active{tokenizer="cl100k"}`가 1인지 확인한다.
3. 형태소 분석도 바꾸려면 `MEMENTO_GARU_BACKEND=native`를 켠다. 한글 본문을 저장하거나 검색한 뒤 `memento_tokenizer_native_active{tokenizer="garu"}`가 1인지 확인한다.
4. `memento_tokenizer_fallback_total`이 늘면 모듈을 쓰지 못한 것이다. `reason` 라벨로 이유를 확인한다. 응답이 느려지거나 서버가 불안정하면 두 변수를 `js`와 `wasm`으로 되돌리고 재시작한다.

## 재부팅 뒤 복구

`restart: unless-stopped`이면 Docker 엔진이 다시 뜰 때 컨테이너도 다시 뜬다. `docker stop`으로 멈춘 컨테이너는 멈춘 채로 둔다. `always`는 멈춰 둔 컨테이너까지 되살리므로, 점검 중에 재부팅될 수 있는 서버에는 맞지 않는다.

- Linux: `sudo systemctl enable docker`로 엔진이 부팅 때 뜨게 한다.
- Windows(Docker Desktop): 설정에서 `Start Docker Desktop when you sign in`을 켠다. 로그인해야 엔진이 뜬다.

Windows에서 엔진이 가끔 뜨지 않으면 작업 스케줄러에 다음 순서를 실행하는 스크립트를 등록한다. 두 번 겹쳐 실행되지 않게 한다.

1. `docker info`가 성공할 때까지 기다린다. 계속 실패하면 Docker Desktop을 실행한다.
2. `docker compose -p anchormind -f <경로> up -d`를 실행한다. `--remove-orphans`는 같은 프로젝트 이름의 다른 컨테이너를 지우므로 붙이지 않는다.
3. `/health`의 `status`가 `healthy`가 될 때까지 기다린다. Redis가 끊긴 상태에서도 HTTP 200이 오므로 상태 코드만 보지 않는다.
