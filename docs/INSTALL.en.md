# Installation Guide

These steps take you from an empty machine to storing one memory and reading it back. If you would rather not do it by hand, paste a prompt from [Delegate to an AI Assistant](#delegate-to-an-ai-assistant) into your agent.

On Windows, read [Windows setup](getting-started/windows.md) (Korean) first. To run the server permanently in Docker, follow [Production Docker](operations/production-docker.md) (Korean).

## Requirements

| What | Version | Check |
|-|-|-|
| Node.js | 24 or later | `node --version` |
| git | | `git --version` |
| PostgreSQL | 14 or later | `SHOW server_version;` |
| pgvector | 0.8.0 or later | `SELECT extversion FROM pg_extension WHERE extname = 'vector';` |
| Redis | 6 or later, optional | Turns on the search cache and session activity tracking |
| Docker | optional | Use it to run PostgreSQL in a container |

pgvector 0.8.0 is needed because vector search uses the `hnsw.iterative_scan` setting. If you must stay on an older version, put `MEMENTO_VECTOR_FORCE_INDEX=off` in `.env`. Even then, HNSW indexes need 0.5.0 and embeddings above 2000 dimensions need 0.7.0.

### Memory

Models that run inside the server need extra memory.

| Model | Extra memory | Loaded when |
|-|-|-|
| Local embedding `Xenova/multilingual-e5-small` | about 150 MB | `EMBEDDING_PROVIDER=transformers` |
| Contradiction check (NLI) mDeBERTa | about 250 to 280 MB | The local model module is installed and `NLI_SERVICE_URL` is empty |
| Reranker `minilm` | about 80 MB | `MEMENTO_RERANKER_ENABLED=true` (off by default) |
| Reranker `multilingual-small` | about 270 MB | Same, with `RERANKER_MODEL=multilingual-small` |
| Reranker `bge-m3` | about 280 MB | Same, with `RERANKER_MODEL=bge-m3` |

`npm install` in the repository also installs the local model module (`@huggingface/transformers`). If you only use an external embedding API and want to save memory, install with `npm install --omit=dev`. Add the module later with `npm install @huggingface/transformers`. Sizes and quality of other embedding models are in [Embeddings](embedding.en.md).

## Install

### 1. Database

This image already contains pgvector, so you do not install the extension package yourself.

```bash
docker run -d --name anchormind-db -p 5432:5432 \
  -e POSTGRES_PASSWORD=change-me -e POSTGRES_DB=memento \
  -v anchormind-pgdata:/var/lib/postgresql/data pgvector/pgvector:pg15

docker exec anchormind-db psql -U postgres -d memento \
  -c "CREATE EXTENSION IF NOT EXISTS vector"
```

It worked if you see `CREATE EXTENSION`.

If you already run PostgreSQL, create a database and run the same `CREATE EXTENSION` as a superuser. It needs superuser rights, so `npm run migrate` does not do it for you.

### 2. Code

```bash
git clone https://github.com/JinHo-von-Choi/anchormind.git
cd anchormind
npm install
```

If `onnxruntime-node` fails to install on a machine with CUDA 11, run `npm install --onnxruntime-node-install-cuda=skip`.

### 3. Settings file

```bash
cp .env.example .env
node bin/memento.js settings seal-key --write
```

The second line creates the key (`MEMENTO_ADMIN_SEAL_KEY`) that encrypts secrets you save in the admin console, such as LLM API keys, and writes it to `.env`. If you lose this key you have to enter those secrets again, so keep a copy of `.env`.

Then change two things in `.env`.

1. Set `MEMENTO_ACCESS_KEY` to a value made with `openssl rand -hex 24`. It is the master key for signing in to the admin console and for the `Authorization: Bearer` token. If it is empty, the server exits with code 78.
2. Uncomment the three lines at the end of the file. They turn on local embeddings, so natural-language search works without an external API key.

   ```
   EMBEDDING_PROVIDER=transformers
   EMBEDDING_MODEL=Xenova/multilingual-e5-small
   EMBEDDING_DIMENSIONS=384
   ```

The database values (`POSTGRES_*`, `DATABASE_URL`) already match the `docker run` command in step 1. Change them if you use another database.

For OpenAI, Gemini, Ollama and other embeddings, see [Embeddings](embedding.en.md). The server also runs without embeddings and `text` search still works, but it only finds memories that contain the words of the question. To find memories that say the same thing in different words, you need embeddings.

### 4. Create the tables

```bash
npm run migrate
node scripts/post-migrate-flexible-embedding-dims.js
```

The first line creates the tables in an empty database and applies every migration. Vector columns are created with 1536 dimensions, so the second line changes them to match `EMBEDDING_DIMENSIONS`. Skip the second line if you use a 1536-dimension model (such as OpenAI `text-embedding-3-small`) or left embeddings off.

Changing the dimensions of a database that already holds embeddings deletes all of them. In that case follow the switching steps in [Embeddings](embedding.en.md).

If you will use one API key for several projects, run one more command. Right after the tables are created, the same text is saved only once per key. Saving it again in another `workspace` creates nothing new and returns the id of the earlier memory in `duplicate_of`. The command below makes each `workspace` keep its own copy.

```bash
export PGHOST=localhost PGDATABASE=memento PGUSER=postgres PGPASSWORD=change-me
node scripts/ops/finish-dedup-scope.mjs            # show what it would do
node scripts/ops/finish-dedup-scope.mjs --confirm  # run it
```

This script does not read `.env`, so pass the database connection in environment variables. The values above match the `docker run` command in step 1. `--url postgres://...` also works, but it leaves the password in your shell history. You can run the script more than once, and a running server picks up the change within a minute. See the [Upgrade Notes](operations/upgrade-notes.en.md) for details.

### 5. Run

```bash
node server.js
```

The first start downloads the contradiction model (about 280 MB). The embedding model (about 120 MB) is downloaded the first time it is used. Files are kept in `~/.cache/anchormind/models`. The embedding model is ready when the log shows `[ModelWorker] embed:Xenova/multilingual-e5-small ready`.

Apart from the port, log directory and database, change settings under **Settings** in the admin console at `http://localhost:57332/v1/internal/model/nothing`. Values saved there take precedence over `.env`. To manage settings as a file, add the variables from [Configuration](configuration.en.md) to `.env`.

### Add an LLM (optional)

Saving and searching work without an LLM. To also use quality evaluation, splitting of long memories and automatic session summaries, add one. If you already subscribe to a service that has a CLI, you only need to install it and sign in.

| CLI | Install | `.env` |
|-|-|-|
| Gemini | `npm install -g @google/gemini-cli` | This is the default, so nothing to add |
| Codex | `npm install -g @openai/codex` | `LLM_PRIMARY=codex-cli` |
| GitHub Copilot | `npm install -g @github/copilot` | `LLM_PRIMARY=copilot-cli` |
| Antigravity | Install `agy` with the official Google Antigravity installer | `LLM_PRIMARY=agy-cli` |
| OpenCode | Put `opencode` on PATH | `LLM_PRIMARY=opencode-cli` |
| Qwen | Put `qwen` on PATH | `LLM_PRIMARY=qwen-cli` |

Providers that use an API key and fallback providers are described in [LLM providers](operations/llm-providers.md) (Korean).

### Install by answering questions

`setup.sh` does steps 3 and 4 in one go. It needs Bash and `python3`, and the `vector` extension must already exist.

```bash
bash setup.sh
```

It asks for the port, key, database, Redis, embeddings and LLM, writes `.env`, then runs `npm install` and the migrations. If `.env` already exists, it asks before overwriting and makes a backup. It does not run `finish-dedup-scope.mjs` from step 4 or start the server, so do both yourself when it finishes.

## Post-Startup Checklist

```bash
curl -s http://localhost:57332/health         # {"status":"healthy", ...}
curl -s http://localhost:57332/health/ready   # 200 when the database answers, otherwise 503
node bin/memento.js health --format table
```

The `health` command shows a table with one row per item.

| Item | Expected value |
|-|-|
| Database | `OK` |
| Redis | `OK`, or `DISABLED` when you do not use it |
| Embedding | Provider and dimensions, such as `OK (transformers, dim=384)`, or `DISABLED` when embeddings are off |
| Migrations | The applied count equals the total |
| Server | `RUNNING` |

If the server prints `[embedding-consistency] 임베딩 열과 설정이 맞지 않습니다` and stops, `EMBEDDING_DIMENSIONS` does not match the vector columns in the database. [Troubleshooting](getting-started/troubleshooting.md) (Korean) has the steps to fix it.

## Store and Read a Memory with curl

Check that storing and searching work before you connect an agent. Memory tools only run inside a session, so get a session id with `initialize` first.

```bash
URL=http://localhost:57332/mcp
KEY=change-me   # MEMENTO_ACCESS_KEY from .env

SID=$(curl -s -D - -o /dev/null -X POST "$URL" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}' \
  | awk 'tolower($1)=="mcp-session-id:"{print $2}' | tr -d '\r')

call() {
  curl -s -X POST "$URL" \
    -H "Authorization: Bearer $KEY" -H "MCP-Session-Id: $SID" -H "Content-Type: application/json" \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$1\",\"arguments\":$2}}"
}

call remember '{"workspace":"first-run","topic":"first-run","type":"fact","content":"The first remember call works."}'
call recall   '{"workspace":"first-run","topic":"first-run"}'
call context  '{"workspace":"first-run"}'
call forget   '{"workspace":"first-run","topic":"first-run"}'
```

- Storing and searching work if `recall` returns the sentence you just saved.
- `context` returns the core memories an agent loads at the start of a session. With few memories stored, an almost empty result is normal.
- `workspace` is the project name that keeps memories apart. Without it, `remember` is rejected. Use an empty string (`""`) for memories that apply to every project.
- Without Redis, the server creates embeddings for new memories every 5 minutes. Until then you can find a new memory by keyword or by words in its text, but not by similar meaning.

Tool arguments and response fields are in the [API Reference](api-reference.en.md).

## Connect an Agent

Register the server in Claude Code with this command. Other clients are in [Connecting Clients](getting-started/clients.en.md).

```bash
claude mcp add anchormind http://localhost:57332/mcp \
  --transport http \
  --scope user \
  --header "Authorization: Bearer YOUR_ACCESS_KEY"
```

With only the connection, the agent uses memory when it decides to. To load memories at the start of every session and save a summary at the end, install the [plugin](getting-started/plugins.en.md) or the [hooks](getting-started/hooks.en.md).

## Upgrade

Run `git pull`, `npm install` and `npm run migrate`, then restart the service. Some versions need extra steps first, so read the [Upgrade Notes](operations/upgrade-notes.en.md) before you start.

## Delegate to an AI Assistant

Paste one of these into an agent that can use a terminal, such as Claude Code, Cursor or Codex.

For a first install:

> Clone the anchormind repository (`https://github.com/JinHo-von-Choi/anchormind`), read `docs/INSTALL.en.md` and install it in order.
>
> 1. Check the Node.js, PostgreSQL and pgvector versions. If there is no PostgreSQL, start one with the Docker command in the guide.
> 2. Create `.env` and set `MEMENTO_ACCESS_KEY` to a newly generated value. Do not print the key.
> 3. Create the tables as described in step 4, start the server and check it with `node bin/memento.js health`.
> 4. Register the server in the AI client I am using, following `docs/getting-started/clients.en.md`.
> 5. Call `context` to confirm the connection.
>
> Report the result of each step. If you get stuck, read `docs/getting-started/troubleshooting.md`.

When the server already exists and you only need to connect Claude Code:

> Read `docs/getting-started/clients.en.md` and register AnchorMind (`http://localhost:57332/mcp`) with `claude mcp add`. Check that `claude mcp list` shows `Connected`, then install the plugin following `docs/getting-started/plugins.en.md`.

When it finishes, check the following.

- `node bin/memento.js health` shows `OK` for Database and two equal numbers for Migrations.
- The client's tool list shows `remember`, `recall`, `context` and `reflect`.
- `context` answers without an error. Having no memories yet is normal.
