# Embeddings

An embedding turns the text of a memory, or a search query, into a vector of numbers. Vectors let the server find memories that mean something similar even when the words differ. Without embeddings, search uses only keywords and words in the text.

The default and accepted values of each variable are under "Embeddings" in [configuration.en.md](configuration.en.md).

## Choosing a provider

| When | `EMBEDDING_PROVIDER` | Default model | Dimensions |
|-|-|-|-|
| You do not want to send memories outside or pay for an API | `transformers` | Xenova/multilingual-e5-small | 384 |
| You want an API to do the work instead of the server's CPU and memory | `openai` | text-embedding-3-small | 1536 |
| You use the Gemini API | `gemini` | gemini-embedding-001 | 3072 |
| You use Cloudflare Workers AI | `cloudflare` | @cf/baai/bge-small-en-v1.5 | 384 |
| You already run Ollama | `ollama` | nomic-embed-text | 768 |
| You already run LocalAI | `localai` | text-embedding-ada-002 | 1536 |
| You use another OpenAI-compatible server or API | `custom` | (none) | 1536 |

If you are new, we recommend `transformers`. If you do not choose, `openai` is used.

With `openai`, `gemini` and `cloudflare`, the text you save and your search queries go to that company. The external sending policy for LLMs does not block this.

## Settings for each provider

For a new installation, write these in `.env`. To replace a model you already use, follow "Changing the model" below. You do not need to write the model and dimensions if you use the provider's default. You can put an API key in `EMBEDDING_API_KEY` or under the provider's own name. If there are several keys, the first one found in this order is used: `EMBEDDING_API_KEY`, `GEMINI_API_KEY`, `CF_API_TOKEN`, `CLOUDFLARE_API_TOKEN`, `OPENAI_API_KEY`. So remove keys of providers you do not use from `.env`.

### OpenAI

```env
EMBEDDING_PROVIDER=openai
OPENAI_API_KEY=<API key>
```

| Model | Dimensions | Notes |
|-|-|-|
| text-embedding-3-small | 1536 | Default. Low cost |
| text-embedding-3-large | 3072 | More accurate and more expensive |
| text-embedding-ada-002 | 1536 | Previous generation |

### Gemini

```env
EMBEDDING_PROVIDER=gemini
GEMINI_API_KEY=<API key>
```

`gemini-embedding-001` has 3,072 dimensions. Vectors above 2,000 dimensions are stored as `halfvec`, which needs pgvector 0.7.0 or later. Check the version with `SELECT extversion FROM pg_extension WHERE extname = 'vector';`.

### Cloudflare Workers AI

```env
EMBEDDING_PROVIDER=cloudflare
CF_ACCOUNT_ID=<account ID>
CF_API_TOKEN=<API token>
```

Create the API token with the "Workers AI" permission. If you change the model, write both `EMBEDDING_MODEL` and `EMBEDDING_DIMENSIONS`.

| Model | Dimensions | Notes |
|-|-|-|
| @cf/baai/bge-small-en-v1.5 | 384 | Default. For English, fast |
| @cf/baai/bge-base-en-v1.5 | 768 | For English, medium size |
| @cf/baai/bge-large-en-v1.5 | 1024 | For English, most accurate |

### Ollama

```env
EMBEDDING_PROVIDER=ollama
```

Download the model first with `ollama pull nomic-embed-text`. If the server is somewhere else, set `EMBEDDING_BASE_URL`. The default is `http://localhost:11434/v1`.

| Model | Dimensions | Notes |
|-|-|-|
| nomic-embed-text | 768 | Default. Handles long text |
| mxbai-embed-large | 1024 | Finds short text more accurately |
| all-minilm | 384 | Lightest |

### LocalAI and OpenAI-compatible servers

Use `custom` for anything that offers `/embeddings` in the OpenAI format, such as LM Studio, llama.cpp or the Mistral API. For LocalAI, `localai` connects to `http://localhost:8080/v1`.

```env
EMBEDDING_PROVIDER=custom
EMBEDDING_BASE_URL=http://my-server:8080/v1
EMBEDDING_API_KEY=<if needed>
EMBEDDING_MODEL=<model name>
EMBEDDING_DIMENSIONS=1024
```

## Local models

`transformers` runs the model inside the server. You do not need a GPU. Install the module first. If you installed the server globally, add `-g`. The `local-models` Docker image already includes it.

```bash
npm install @huggingface/transformers
```

```env
EMBEDDING_PROVIDER=transformers
EMBEDDING_MODEL=Xenova/multilingual-e5-small
```

The server does not start if an API key is also in `.env`. This keeps local vectors and API vectors from being mixed. Remove all five keys listed above.

| Model | Dimensions | Memory | Languages |
|-|-|-|-|
| Xenova/multilingual-e5-small | 384 | About 150MB | About 100, including Korean |
| Xenova/bge-m3 | 1024 | About 600MB | About 100, including Korean |
| Xenova/paraphrase-multilingual-MiniLM-L12-v2 | 384 | About 180MB | About 50. Weak at finding Korean |
| Xenova/all-MiniLM-L6-v2 | 384 | About 90MB | English |

If you have 2GB or more of free memory, `bge-m3` is a good choice. Otherwise use `multilingual-e5-small`. The table shows where the right memory ranked for 100 Korean questions. You can measure it yourself with `node bin/memento.js benchmark`.

| Model | Right answer first | In the top 5 | In the top 10 | Search time (median / 95%) |
|-|-|-|-|-|
| Xenova/bge-m3 | 95% | 100% | 100% | 139ms / 180ms |
| Xenova/multilingual-e5-small | 87% | 96% | 99% | 50ms / 70ms |
| Xenova/paraphrase-multilingual-MiniLM-L12-v2 | 33% | 61% | 85% | 49ms / 62ms |

The model files are downloaded from Hugging Face the first time they are used. `multilingual-e5-small` is about 135MB and `bge-m3` about 590MB. After that they work without the internet. `MEMENTO_MODEL_CACHE_DIR` sets where they are kept. If it is empty, they go in `~/.cache/anchormind/models`. In Docker they go in `/data/models`, so make `/data` a volume to keep them when you recreate the container.

Built-in reranking (`MEMENTO_RERANKER_ENABLED`) and the built-in contradiction check load models into memory in the same way. Allow more memory if you use them together.

## Changing the model

Each model makes vectors of its own length and meaning. So do not mix vectors from two models in one database.

- If the dimensions differ, the vectors do not fit the database column. The server compares the column with the settings at startup and does not start if they differ.
- If the dimensions are the same but the model differs, similarity scores cannot be compared and unrelated memories come back. The server starts, but the startup log shows a warning.

When you change the model, the vectors of all saved memories have to be made again. With a paid API, this costs money.

### In the admin console

We recommend this way. Search keeps working while you change the model.

1. Go to **Settings → AI models and external sending** (AI 모델과 외부 전송) and select **Change model** (모델 바꾸기). Choose the new provider and model, then select **Connect and calculate** (연결하고 계산하기) to see the dimensions and the expected time.
2. Select **Make vectors again** (벡터 다시 만들기). Search keeps using the current vectors while the new ones are made. You can pause, continue or cancel.
3. When it is done, select **Restart the server and use the new model** (서버를 재시작하고 새 모델 쓰기). The server switches to the new vectors as it restarts.
4. Check the search results. If you do not like them, go back from the change history. If the server cannot start with the new settings, it uses the previous vectors on its own.
5. If all is well, free the space with **Delete previous vectors** (이전 벡터 지우기). To go back after that, the vectors have to be made again.

To save an API key in the console, you need `MEMENTO_ADMIN_SEAL_KEY`. If you change the provider or address, enter the API key again.

### With commands

Use this when you can stop the server and cannot use the console. [Back up the database](operations/backup-restore.md) first, because all existing vectors are deleted when the dimensions change.

1. Stop the server. If it is running, it starts making empty vectors again, 500 every 5 minutes, and you cannot control the cost.
2. Change `EMBEDDING_PROVIDER`, `EMBEDDING_MODEL` and `EMBEDDING_DIMENSIONS` in `.env`, and remove API keys you do not use.
3. Match the database column to the new dimensions and make the vectors again.

```bash
node scripts/post-migrate-flexible-embedding-dims.js --dry-run   # only shows what would change
node scripts/post-migrate-flexible-embedding-dims.js             # changes the database columns
node scripts/backfill-embeddings.js                              # makes vectors for memories
node scripts/backfill-morpheme-dict.js                           # makes vectors for the word dictionary
node scripts/check-embedding-consistency.js --record             # records the current model in the database
```

4. If you index long text in parts (`MEMENTO_SEGMENT_EMBEDDING_ENABLED`), also make the part vectors with `node scripts/backfill-fragment-segments.js --apply --limit=100000`.
5. Start the server.

Once the server is running, it makes the vectors of expected questions (`MEMENTO_SYNTHETIC_QUERY_ENABLED`) again, 500 every 5 minutes.

If the new model has the same dimensions, use the admin console. These commands handle only memories without a vector, so the vectors of the old model would stay.

If you change only the storage format (`EMBEDDING_STORAGE`), stop the server and run just `post-migrate-flexible-embedding-dims.js`. The vectors keep their values. `halfvec` cuts storage and index size to about half, and search results are almost the same.

## For a new installation

The database columns are created with 1,536 dimensions. If your model has other dimensions, match the columns after `npm run migrate`. There are no memories yet, so you do not need to make vectors again.

```bash
npm run migrate
node scripts/post-migrate-flexible-embedding-dims.js
```

## Troubleshooting

| Symptom | Cause and fix |
|-|-|
| The startup log shows `[embedding-consistency] 임베딩 열과 설정이 맞지 않습니다` and the server stops | The dimensions or storage format of the database column differ from the settings. If you did not mean to change the model, put `.env` back. If you did, follow "With commands" |
| The startup log warns that the stored embeddings came from another provider or model | The dimensions match but the model differs. Go back to the original model, then change it in the admin console |
| `Embedding dim mismatch: expected 384, got 1024` | `EMBEDDING_DIMENSIONS` differs from the model's dimensions. Remove the line or correct it |
| `EMBEDDING_PROVIDER=transformers needs @huggingface/transformers` | The module is missing. Run the install command shown in the log. Until then, only search by meaning is off |
| The server does not start with `transformers` | An API key is still set. Remove the five keys listed above |
| The first save or search takes a long time | The model is being downloaded. Look for the `loading` line in the log |
| The server runs out of memory and stops | If you use `bge-m3`, change to `multilingual-e5-small` |
| Memories are saved but not found by meaning | They have no vector yet. The server fills in missing vectors every 5 minutes. To do it now, run `node scripts/backfill-embeddings.js` |
