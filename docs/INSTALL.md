# 설치 가이드

서버를 띄우고 기억 하나를 저장했다가 꺼내 볼 때까지의 순서다. 직접 하기 어려우면 [AI에게 맡기기](#ai에게-맡기기)의 프롬프트를 쓰는 에이전트에 붙여 넣는다.

Windows에서는 [Windows 설치](getting-started/windows.md)를 먼저 보고, Docker로 계속 운영하려면 [Production Docker](operations/production-docker.md)를 따른다.

## 필요한 것

| 필요한 것 | 버전 | 확인 |
|-|-|-|
| Node.js | 24 이상 | `node --version` |
| git | | `git --version` |
| PostgreSQL | 14 이상 | `SHOW server_version;` |
| pgvector | 0.8.0 이상 | `SELECT extversion FROM pg_extension WHERE extname = 'vector';` |
| Redis | 6 이상, 선택 | 켜면 검색 캐시와 세션 활동 추적이 동작한다 |
| Docker | 선택 | PostgreSQL을 컨테이너로 띄울 때 쓴다 |

pgvector 0.8.0이 필요한 이유는 벡터 검색이 `hnsw.iterative_scan` 설정을 쓰기 때문이다. 더 낮은 버전을 써야 하면 `.env`에 `MEMENTO_VECTOR_FORCE_INDEX=off`를 적는다. 그래도 HNSW 색인에는 0.5.0, 2000차원이 넘는 임베딩에는 0.7.0이 있어야 한다.

### 메모리

모델을 서버 안에서 돌리면 메모리가 더 든다.

| 모델 | 추가 메모리 | 언제 올라오나 |
|-|-|-|
| 로컬 임베딩 `Xenova/multilingual-e5-small` | 약 150MB | `EMBEDDING_PROVIDER=transformers` |
| 모순 판정(NLI) mDeBERTa | 약 250~280MB | 로컬 모델 모듈이 설치되어 있고 `NLI_SERVICE_URL`이 비어 있을 때 |
| 재정렬 `minilm` | 약 80MB | `MEMENTO_RERANKER_ENABLED=true`(기본 꺼짐) |
| 재정렬 `multilingual-small` | 약 270MB | 위와 같고 `RERANKER_MODEL=multilingual-small` |
| 재정렬 `bge-m3` | 약 280MB | 위와 같고 `RERANKER_MODEL=bge-m3` |

로컬 모델 모듈(`@huggingface/transformers`)은 저장소에서 `npm install`하면 함께 설치된다. 외부 임베딩 API만 쓰고 메모리를 아끼려면 `npm install --omit=dev`로 설치한다. 나중에 필요해지면 `npm install @huggingface/transformers`로 넣는다. 다른 임베딩 모델의 크기와 품질은 [임베딩](embedding.md)에 있다.

## 설치

### 1. 데이터베이스

pgvector가 들어 있는 이미지를 쓰면 확장을 따로 설치하지 않아도 된다.

```bash
docker run -d --name anchormind-db -p 5432:5432 \
  -e POSTGRES_PASSWORD=change-me -e POSTGRES_DB=memento \
  -v anchormind-pgdata:/var/lib/postgresql/data pgvector/pgvector:pg15

docker exec anchormind-db psql -U postgres -d memento \
  -c "CREATE EXTENSION IF NOT EXISTS vector"
```

`CREATE EXTENSION`이 출력되면 된 것이다.

이미 쓰는 PostgreSQL이 있으면 데이터베이스를 만들고 같은 `CREATE EXTENSION`을 슈퍼유저로 실행한다. 슈퍼유저 권한이 필요한 일이라 `npm run migrate`가 대신 하지 않는다.

### 2. 코드

```bash
git clone https://github.com/JinHo-von-Choi/anchormind.git
cd anchormind
npm install
```

CUDA 11이 깔린 컴퓨터에서 `onnxruntime-node` 설치 오류가 나면 `npm install --onnxruntime-node-install-cuda=skip`으로 다시 설치한다.

### 3. 설정 파일

```bash
cp .env.example .env
node bin/memento.js settings seal-key --write
```

둘째 줄은 관리자 화면에서 저장할 LLM API 키 같은 비밀값을 암호화할 키(`MEMENTO_ADMIN_SEAL_KEY`)를 만들어 `.env`에 적는다. 이 키가 없어지면 저장한 비밀값을 다시 입력해야 하므로 `.env`를 따로 보관한다.

그다음 `.env`에서 두 가지를 고친다.

1. `MEMENTO_ACCESS_KEY`를 `openssl rand -hex 24`로 만든 값으로 바꾼다. 관리자 화면 로그인과 `Authorization: Bearer` 토큰에 쓰는 마스터 키다. 비워 두면 서버가 종료 코드 78로 끝난다.
2. 파일 끝에 있는 세 줄의 주석을 푼다. 외부 API 키 없이 자연어로 검색하기 위한 로컬 임베딩 설정이다.

   ```
   EMBEDDING_PROVIDER=transformers
   EMBEDDING_MODEL=Xenova/multilingual-e5-small
   EMBEDDING_DIMENSIONS=384
   ```

DB 항목(`POSTGRES_*`, `DATABASE_URL`)은 1번의 `docker run` 값과 이미 맞아 있다. 다른 DB를 쓰면 그 값으로 고친다.

OpenAI, Gemini, Ollama 같은 다른 임베딩을 쓰려면 [임베딩](embedding.md)을 본다. 임베딩을 켜지 않아도 서버는 뜨고 `text` 검색도 되지만, 질문의 낱말이 본문에 그대로 있는 기억만 찾는다. 말은 달라도 뜻이 비슷한 기억까지 찾으려면 임베딩이 있어야 한다.

### 4. 테이블 만들기

```bash
npm run migrate
node scripts/post-migrate-flexible-embedding-dims.js
```

첫 줄은 빈 DB에 테이블을 만들고 마이그레이션을 끝까지 적용한다. 테이블의 벡터 열은 1536차원으로 만들어지므로 둘째 줄이 `EMBEDDING_DIMENSIONS`에 맞게 바꾼다. 1536차원 모델(OpenAI `text-embedding-3-small` 등)을 쓰거나 임베딩을 켜지 않았으면 둘째 줄은 건너뛴다.

이미 임베딩이 저장된 DB에서 차원을 바꾸면 기존 임베딩이 모두 지워진다. 그때는 [임베딩](embedding.md)의 전환 순서를 따른다.

여러 프로젝트를 API 키 하나로 쓸 거라면 한 가지를 더 실행한다. 테이블을 막 만든 상태에서는 같은 문장을 키마다 한 번만 저장한다. 그래서 다른 `workspace`에 같은 문장을 저장하면 새로 저장되지 않고 먼저 저장한 기억의 id가 `duplicate_of`로 돌아온다. 아래 명령을 실행하면 `workspace`마다 따로 저장된다.

```bash
export PGHOST=localhost PGDATABASE=memento PGUSER=postgres PGPASSWORD=change-me
node scripts/ops/finish-dedup-scope.mjs            # 할 일만 보기
node scripts/ops/finish-dedup-scope.mjs --confirm  # 실행
```

이 스크립트는 `.env`를 읽지 않으므로 DB 접속 정보를 환경 변수로 준다. 위 값은 1번의 `docker run` 기준이다. `--url postgres://...`로 줄 수도 있지만 비밀번호가 셸 기록에 남는다. 여러 번 실행해도 되고, 이미 떠 있는 서버에는 1분 안에 적용된다. 자세한 내용은 [업그레이드 노트](operations/upgrade-notes.md)에 있다.

### 5. 실행

```bash
node server.js
```

처음 띄우면 모순 판정 모델(약 280MB)을 받고, 임베딩 모델(약 120MB)은 처음 쓸 때 받는다. 받은 파일은 `~/.cache/anchormind/models`에 남는다. 로그에 `[ModelWorker] embed:Xenova/multilingual-e5-small ready`가 나오면 임베딩 모델이 준비된 것이다.

포트, 로그 폴더, DB 말고 나머지 설정은 관리자 화면 `http://localhost:57332/v1/internal/model/nothing`의 **설정**에서 바꾼다. 화면에서 저장한 값이 `.env`보다 먼저 쓰인다. 파일로 관리하려면 [Configuration](configuration.md)의 변수를 `.env`에 적는다.

### LLM 붙이기 (선택)

LLM이 없어도 저장과 검색은 된다. 기억의 품질 평가, 긴 기억 나누기, 자동 회고까지 쓰려면 LLM을 하나 붙인다. 이미 구독하는 서비스의 CLI가 있으면 설치하고 로그인만 하면 된다.

| CLI | 설치 | `.env` |
|-|-|-|
| Gemini | `npm install -g @google/gemini-cli` | 기본값이라 적지 않아도 된다 |
| Codex | `npm install -g @openai/codex` | `LLM_PRIMARY=codex-cli` |
| GitHub Copilot | `npm install -g @github/copilot` | `LLM_PRIMARY=copilot-cli` |
| Antigravity | Google Antigravity 공식 설치 프로그램으로 `agy` 설치 | `LLM_PRIMARY=agy-cli` |
| OpenCode | `opencode`를 PATH에 설치 | `LLM_PRIMARY=opencode-cli` |
| Qwen | `qwen`을 PATH에 설치 | `LLM_PRIMARY=qwen-cli` |

API 키로 쓰는 제공자와 예비 제공자 설정은 [LLM 제공자](operations/llm-providers.md)에 있다.

### 질문에 답하면서 설치하기

3번과 4번은 `setup.sh`로 한 번에 할 수 있다. Bash와 `python3`가 필요하고, `vector` 확장은 미리 만들어 두어야 한다.

```bash
bash setup.sh
```

포트, 키, DB, Redis, 임베딩, LLM을 차례로 묻고 `.env`를 만든 뒤 `npm install`과 마이그레이션까지 실행한다. 이미 있는 `.env`는 덮어쓸지 먼저 묻고 백업한다. 4번의 `finish-dedup-scope.mjs`와 서버 실행은 하지 않으므로 끝난 뒤 직접 한다.

## 기동 후 검증 체크리스트

```bash
curl -s http://localhost:57332/health         # {"status":"healthy", ...}
curl -s http://localhost:57332/health/ready   # DB가 응답하면 200, 아니면 503
node bin/memento.js health --format table
```

`health` 명령은 항목별 상태를 표로 보여 준다.

| 항목 | 정상 값 |
|-|-|
| Database | `OK` |
| Redis | `OK`, 쓰지 않으면 `DISABLED` |
| Embedding | `OK (transformers, dim=384)`처럼 제공자와 차원, 켜지 않았으면 `DISABLED` |
| Migrations | 적용한 수와 전체 수가 같다 |
| Server | `RUNNING` |

서버가 `[embedding-consistency] 임베딩 열과 설정이 맞지 않습니다`를 출력하고 멈추면 `EMBEDDING_DIMENSIONS`와 DB의 벡터 열이 다른 것이다. [문제 해결](getting-started/troubleshooting.md)에 고치는 순서가 있다.

## curl로 저장하고 꺼내 보기

에이전트를 붙이기 전에 저장과 검색이 되는지 확인한다. 기억 도구는 세션 안에서만 부를 수 있으므로 `initialize`로 세션 id부터 받는다.

```bash
URL=http://localhost:57332/mcp
KEY=change-me   # .env의 MEMENTO_ACCESS_KEY

SID=$(curl -s -D - -o /dev/null -X POST "$URL" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}' \
  | awk 'tolower($1)=="mcp-session-id:"{print $2}' | tr -d '\r')

call() {
  curl -s -X POST "$URL" \
    -H "Authorization: Bearer $KEY" -H "MCP-Session-Id: $SID" -H "Content-Type: application/json" \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$1\",\"arguments\":$2}}"
}

call remember '{"workspace":"first-run","topic":"first-run","type":"fact","content":"첫 remember 호출을 확인했다."}'
call recall   '{"workspace":"first-run","topic":"first-run"}'
call context  '{"workspace":"first-run"}'
call forget   '{"workspace":"first-run","topic":"first-run"}'
```

- `recall`에 방금 저장한 문장이 나오면 저장과 검색이 되는 것이다.
- `context`는 세션을 시작할 때 핵심 기억을 묶어 받는 도구다. 저장한 기억이 적으면 거의 비어 있어도 정상이다.
- `workspace`는 기억을 나누는 프로젝트 이름이다. 빼면 `remember`가 거부된다. 모든 프로젝트에서 쓸 기억은 빈 문자열(`""`)로 저장한다.
- Redis 없이 쓰면 새 기억의 임베딩을 5분마다 만든다. 그 전에는 뜻이 비슷한 말로는 못 찾고, 키워드나 본문에 있는 낱말로 찾는다.

도구 인자와 응답 필드는 [API Reference](api-reference.md)에 있다.

## 에이전트에 연결

Claude Code는 아래 명령으로 등록한다. 다른 클라이언트는 [클라이언트별 연결](getting-started/clients.md)에 있다.

```bash
claude mcp add anchormind http://localhost:57332/mcp \
  --transport http \
  --scope user \
  --header "Authorization: Bearer YOUR_ACCESS_KEY"
```

연결만 하면 에이전트가 필요하다고 판단할 때만 기억을 쓴다. 세션마다 기억을 자동으로 불러오고 끝날 때 요약을 남기게 하려면 [플러그인](getting-started/plugins.md)이나 [훅](getting-started/hooks.md)을 설치한다.

## 업그레이드

`git pull`, `npm install`, `npm run migrate`, 서비스 재시작 순서로 한다. 버전에 따라 먼저 할 일이 있으므로 [업그레이드 노트](operations/upgrade-notes.md)를 보고 시작한다.

## AI에게 맡기기

Claude Code, Cursor, Codex처럼 터미널을 쓸 수 있는 에이전트에 아래 글을 붙여 넣는다.

처음 설치할 때:

> anchormind 저장소(`https://github.com/JinHo-von-Choi/anchormind`)를 클론하고 `docs/INSTALL.md`를 읽어 순서대로 설치해 줘.
>
> 1. Node.js, PostgreSQL, pgvector 버전을 확인한다. PostgreSQL이 없으면 문서의 Docker 명령으로 띄운다.
> 2. `.env`를 만들고 `MEMENTO_ACCESS_KEY`를 새로 만든 값으로 바꾼다. 키 값은 화면에 출력하지 않는다.
> 3. 문서의 4번대로 테이블을 만들고 서버를 띄운 뒤 `node bin/memento.js health`로 확인한다.
> 4. 지금 쓰는 AI 클라이언트에 `docs/getting-started/clients.md`대로 등록한다.
> 5. `context`를 호출해 연결을 확인한다.
>
> 단계마다 결과를 알려 주고, 막히면 `docs/getting-started/troubleshooting.md`를 본다.

서버는 이미 있고 Claude Code에 붙이기만 할 때:

> `docs/getting-started/clients.md`를 읽고 AnchorMind(`http://localhost:57332/mcp`)를 `claude mcp add`로 등록해 줘. `claude mcp list`에 `Connected`가 나오는지 확인하고, `docs/getting-started/plugins.md`대로 플러그인까지 설치해 줘.

끝나면 아래를 확인한다.

- `node bin/memento.js health`에서 Database가 `OK`이고 Migrations의 두 수가 같다.
- 클라이언트의 도구 목록에 `remember`, `recall`, `context`, `reflect`가 보인다.
- `context`가 오류 없이 응답한다. 기억이 하나도 없어도 정상이다.
