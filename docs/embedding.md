# 임베딩

임베딩은 기억의 본문과 검색어를 숫자 벡터로 바꾸는 일이다. 벡터가 있어야 낱말이 달라도 뜻이 비슷한 기억을 찾을 수 있다. 임베딩을 설정하지 않으면 키워드와 본문 낱말로만 찾는다.

변수마다의 기본값과 받는 값은 [configuration.md](configuration.md)의 「임베딩」에 있다.

## 제공자 고르기

| 이럴 때 | `EMBEDDING_PROVIDER` | 기본 모델 | 차원 |
|-|-|-|-|
| 기억을 외부로 보내지 않고 API 비용도 없애고 싶다 | `transformers` | Xenova/multilingual-e5-small | 384 |
| 서버의 CPU와 메모리를 쓰지 않고 API로 처리하고 싶다 | `openai` | text-embedding-3-small | 1536 |
| Gemini API를 쓰고 있다 | `gemini` | gemini-embedding-001 | 3072 |
| Cloudflare Workers AI를 쓰고 있다 | `cloudflare` | @cf/baai/bge-small-en-v1.5 | 384 |
| Ollama를 이미 돌리고 있다 | `ollama` | nomic-embed-text | 768 |
| LocalAI를 이미 돌리고 있다 | `localai` | text-embedding-ada-002 | 1536 |
| 그 밖의 OpenAI 호환 서버나 API를 쓴다 | `custom` | (없음) | 1536 |

처음이라면 `transformers`를 권한다. 정하지 않으면 `openai`다.

`openai`, `gemini`, `cloudflare`를 쓰면 저장하는 본문과 검색어가 그 회사로 간다. 이 전송은 LLM의 외부 전송 정책으로 막을 수 없다.

## 제공자별 설정

처음 설치할 때는 `.env`에 적고, 쓰던 모델을 바꿀 때는 아래의 「모델을 바꿀 때」를 따른다. 모델과 차원은 제공자의 기본값을 쓰면 적지 않아도 된다. API 키는 `EMBEDDING_API_KEY`에 적어도 되고 제공자별 이름에 적어도 된다. 키가 여러 개면 `EMBEDDING_API_KEY`, `GEMINI_API_KEY`, `CF_API_TOKEN`, `CLOUDFLARE_API_TOKEN`, `OPENAI_API_KEY` 순으로 먼저 있는 것을 쓴다. 그래서 쓰지 않는 제공자의 키는 `.env`에서 지운다.

### OpenAI

```env
EMBEDDING_PROVIDER=openai
OPENAI_API_KEY=<API 키>
```

| 모델 | 차원 | 특징 |
|-|-|-|
| text-embedding-3-small | 1536 | 기본값. 비용이 낮다 |
| text-embedding-3-large | 3072 | 더 정확하고 비용이 높다 |
| text-embedding-ada-002 | 1536 | 이전 세대 모델 |

### Gemini

```env
EMBEDDING_PROVIDER=gemini
GEMINI_API_KEY=<API 키>
```

`gemini-embedding-001`은 3,072차원이다. 2,000차원이 넘으면 `halfvec` 형식으로 저장하므로 pgvector 0.7.0 이상이 필요하다. 버전은 `SELECT extversion FROM pg_extension WHERE extname = 'vector';`로 확인한다.

### Cloudflare Workers AI

```env
EMBEDDING_PROVIDER=cloudflare
CF_ACCOUNT_ID=<계정 ID>
CF_API_TOKEN=<API 토큰>
```

API 토큰은 "Workers AI" 권한으로 만든다. 모델을 바꾸면 `EMBEDDING_MODEL`과 `EMBEDDING_DIMENSIONS`를 함께 적는다.

| 모델 | 차원 | 특징 |
|-|-|-|
| @cf/baai/bge-small-en-v1.5 | 384 | 기본값. 영어용이고 빠르다 |
| @cf/baai/bge-base-en-v1.5 | 768 | 영어용. 중간 크기 |
| @cf/baai/bge-large-en-v1.5 | 1024 | 영어용. 가장 정확하다 |

### Ollama

```env
EMBEDDING_PROVIDER=ollama
```

먼저 `ollama pull nomic-embed-text`로 모델을 받는다. 서버가 다른 곳에 있으면 `EMBEDDING_BASE_URL`에 적는다. 기본값은 `http://localhost:11434/v1`이다.

| 모델 | 차원 | 특징 |
|-|-|-|
| nomic-embed-text | 768 | 기본값. 긴 글을 다룬다 |
| mxbai-embed-large | 1024 | 짧은 글을 더 정확히 찾는다 |
| all-minilm | 384 | 가장 가볍다 |

### LocalAI와 OpenAI 호환 서버

LM Studio, llama.cpp, Mistral API처럼 OpenAI 형식의 `/embeddings`를 제공하는 곳이면 `custom`으로 연결한다. LocalAI는 `localai`로 두면 `http://localhost:8080/v1`에 연결한다.

```env
EMBEDDING_PROVIDER=custom
EMBEDDING_BASE_URL=http://my-server:8080/v1
EMBEDDING_API_KEY=<필요하면 적는다>
EMBEDDING_MODEL=<모델 이름>
EMBEDDING_DIMENSIONS=1024
```

## 로컬 모델

`transformers`는 서버 안에서 모델을 돌린다. GPU가 없어도 된다. 먼저 모듈을 설치한다. 서버를 전역으로 설치했으면 `-g`를 붙인다. Docker를 쓰면 `local-models` 이미지에 이미 들어 있다.

```bash
npm install @huggingface/transformers
```

```env
EMBEDDING_PROVIDER=transformers
EMBEDDING_MODEL=Xenova/multilingual-e5-small
```

API 키가 `.env`에 함께 있으면 서버가 뜨지 않는다. 로컬 벡터와 API 벡터가 섞이는 일을 막기 위해서다. 위에 적은 키 다섯 가지를 모두 지운다.

| 모델 | 차원 | 메모리 | 언어 |
|-|-|-|-|
| Xenova/multilingual-e5-small | 384 | 약 150MB | 한국어 포함 100여 개 |
| Xenova/bge-m3 | 1024 | 약 600MB | 한국어 포함 100여 개 |
| Xenova/paraphrase-multilingual-MiniLM-L12-v2 | 384 | 약 180MB | 50여 개. 한국어는 잘 찾지 못한다 |
| Xenova/all-MiniLM-L6-v2 | 384 | 약 90MB | 영어 |

메모리가 2GB 이상 남으면 `bge-m3`가, 아니면 `multilingual-e5-small`이 알맞다. 한국어 질문 100개로 정답 기억이 몇 번째에 나오는지 재면 다음과 같다. `node bin/memento.js benchmark`로 직접 잴 수 있다.

| 모델 | 정답이 첫 번째 | 상위 5개 안 | 상위 10개 안 | 검색 시간(중앙값 / 95%) |
|-|-|-|-|-|
| Xenova/bge-m3 | 95% | 100% | 100% | 139ms / 180ms |
| Xenova/multilingual-e5-small | 87% | 96% | 99% | 50ms / 70ms |
| Xenova/paraphrase-multilingual-MiniLM-L12-v2 | 33% | 61% | 85% | 49ms / 62ms |

모델 파일은 처음 쓸 때 Hugging Face에서 받는다. `multilingual-e5-small`은 약 135MB, `bge-m3`는 약 590MB다. 한 번 받으면 인터넷이 끊겨도 동작한다. 저장 위치는 `MEMENTO_MODEL_CACHE_DIR`로 정하고, 비우면 `~/.cache/anchormind/models`다. Docker에서는 `/data/models`이므로 `/data`를 볼륨으로 둬야 컨테이너를 다시 만들어도 남는다.

내장 재정렬(`MEMENTO_RERANKER_ENABLED`)과 내장 모순 판정도 같은 방식으로 모델을 메모리에 올린다. 함께 쓰면 메모리를 더 넉넉히 잡는다.

## 모델을 바꿀 때

모델마다 벡터의 길이와 의미가 다르다. 그래서 한 DB에 두 모델의 벡터를 섞으면 안 된다.

- 차원이 다르면 DB 열에 넣을 수 없다. 서버는 시작할 때 열과 설정을 비교하고 다르면 뜨지 않는다.
- 차원이 같아도 모델이 다르면 유사도를 비교할 수 없어서 엉뚱한 기억이 나온다. 이때 서버는 뜨지만 기동 로그에 경고가 나온다.

모델을 바꾸면 이미 저장한 기억의 벡터를 모두 다시 만들어야 한다. 유료 API로 바꾸면 그만큼 비용이 든다.

### 관리자 화면에서 바꾸기

이 방법을 권한다. 검색을 멈추지 않고 바꿀 수 있다.

1. **설정 → AI 모델과 외부 전송**의 「검색용 벡터를 만드는 모델」에서 **모델 바꾸기**를 누른다. 새 제공자와 모델을 고르고 **연결하고 계산하기**를 누르면 차원과 예상 시간이 나온다.
2. **벡터 다시 만들기**를 누른다. 만드는 동안 검색에는 지금 벡터를 계속 쓴다. 중간에 멈추거나 이어서 하거나 취소할 수 있다.
3. 다 만들면 **서버를 재시작하고 새 모델 쓰기**를 누른다. 서버가 다시 시작하면서 새 벡터로 바꾼다.
4. 검색 결과를 확인한다. 마음에 들지 않으면 바꾼 기록에서 되돌린다. 새 설정으로 서버가 뜨지 못하면 자동으로 이전 벡터를 쓴다.
5. 문제가 없으면 **이전 벡터 지우기**로 공간을 비운다. 지운 뒤에 되돌리려면 벡터를 다시 만들어야 한다.

화면에서 API 키를 저장하려면 `MEMENTO_ADMIN_SEAL_KEY`가 있어야 한다. 제공자나 주소를 바꾸면 API 키도 다시 넣는다.

### 명령으로 바꾸기

서버를 멈출 수 있고 화면을 쓸 수 없을 때 쓴다. 먼저 [DB를 백업한다](operations/backup-restore.md). 차원이 바뀌면 기존 벡터가 모두 지워지기 때문이다.

1. 서버를 멈춘다. 켜 두면 벡터가 비는 대로 5분마다 500건씩 다시 만들기 시작해서 비용을 조절할 수 없다.
2. `.env`의 `EMBEDDING_PROVIDER`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`를 바꾸고 쓰지 않는 API 키를 지운다.
3. DB 열을 새 차원에 맞추고 벡터를 다시 만든다.

```bash
node scripts/post-migrate-flexible-embedding-dims.js --dry-run   # 바뀔 내용만 본다
node scripts/post-migrate-flexible-embedding-dims.js             # DB 열을 바꾼다
node scripts/backfill-embeddings.js                              # 기억의 벡터를 만든다
node scripts/backfill-morpheme-dict.js                           # 낱말 사전의 벡터를 만든다
node scripts/check-embedding-consistency.js --record             # 지금 모델을 DB에 적는다
```

4. 긴 본문을 나눠 색인했으면(`MEMENTO_SEGMENT_EMBEDDING_ENABLED`) `node scripts/backfill-fragment-segments.js --apply --limit=100000`으로 구간 벡터도 만든다.
5. 서버를 시작한다.

예상 질문(`MEMENTO_SYNTHETIC_QUERY_ENABLED`)의 벡터는 서버를 시작하면 5분마다 500건씩 다시 만들어진다.

차원이 같은 모델로 바꿀 때는 관리자 화면을 쓴다. 이 명령들은 벡터가 비어 있는 기억만 처리해서 옛 모델의 벡터가 그대로 남는다.

저장 형식(`EMBEDDING_STORAGE`)만 바꿀 때는 서버를 멈추고 `post-migrate-flexible-embedding-dims.js`만 실행한다. 벡터 값은 그대로 옮겨진다. `halfvec`은 저장 공간과 색인이 절반쯤으로 줄고 검색 결과는 거의 같다.

## 처음 설치할 때

DB 열은 1,536차원으로 만들어진다. 다른 차원의 모델을 쓰면 `npm run migrate` 다음에 열을 맞춘다. 아직 기억이 없으므로 벡터를 다시 만들 필요는 없다.

```bash
npm run migrate
node scripts/post-migrate-flexible-embedding-dims.js
```

## 문제 해결

| 증상 | 원인과 해결 |
|-|-|
| 기동 로그에 `[embedding-consistency] 임베딩 열과 설정이 맞지 않습니다`가 나오고 서버가 멈춘다 | DB 열의 차원이나 저장 형식이 설정과 다르다. 모델을 바꾸려던 것이 아니면 `.env`를 원래대로 돌린다. 바꾸려던 것이면 「명령으로 바꾸기」를 따른다 |
| 기동 로그에 저장된 임베딩의 제공자와 모델이 다르다는 경고가 나온다 | 차원은 같고 모델이 다르다. 원래 모델로 돌린 뒤 관리자 화면에서 바꾼다 |
| `Embedding dim mismatch: expected 384, got 1024` | `EMBEDDING_DIMENSIONS`가 모델의 차원과 다르다. 줄을 지우거나 모델에 맞게 고친다 |
| `EMBEDDING_PROVIDER=transformers needs @huggingface/transformers` | 모듈이 없다. 로그에 나온 설치 명령을 실행한다. 그동안은 의미 검색만 꺼진다 |
| `transformers`로 두었는데 서버가 뜨지 않는다 | API 키가 남아 있다. 위의 키 다섯 가지를 지운다 |
| 첫 저장이나 검색이 오래 걸린다 | 모델을 받는 중이다. 로그의 `loading` 줄을 확인한다 |
| 메모리가 모자라 서버가 멈춘다 | `bge-m3`를 쓰고 있으면 `multilingual-e5-small`로 바꾼다 |
| 저장은 되는데 의미로 찾아지지 않는다 | 벡터가 아직 없다. 서버가 빠진 벡터를 5분마다 채운다. 바로 채우려면 `node scripts/backfill-embeddings.js`를 실행한다 |
