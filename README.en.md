<p align="center">
  <img src="https://raw.githubusercontent.com/JinHo-von-Choi/anchormind/main/assets/images/anchormind_logo.png" width="400" alt="AnchorMind Logo">
</p>

<p align="center">
  <a href="https://github.com/JinHo-von-Choi/anchormind/releases">
    <img src="https://img.shields.io/github/v/release/JinHo-von-Choi/anchormind?style=flat&label=release&color=4c8bf5" alt="GitHub Release" />
  </a>
  <a href="https://github.com/JinHo-von-Choi/anchormind/stargazers">
    <img src="https://img.shields.io/github/stars/JinHo-von-Choi/anchormind?style=flat&color=f5c542" alt="GitHub Stars" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-AGPL--3.0-blue?style=flat" alt="License" />
  </a>
  <a href="https://lobehub.com/mcp/jinho-von-choi-memento-mcp">
    <img src="https://lobehub.com/badge/mcp/jinho-von-choi-memento-mcp" alt="MCP Badge" />
  </a>
</p>

<p align="center">
  <a href="README.md">한국어</a>
</p>

# AnchorMind

[What is it](#what-is-it) | [How does it work](#how-does-it-work) | [How do I install it](#how-do-i-install-it) | [FAQ](#faq)

## What is it

AnchorMind is an MCP server that gives AI agents, including Claude Code, Cursor, Codex and others, long-term memory across sessions. It stores data in PostgreSQL. You host it yourself.

Agents forget the conversation when a session ends, so you end up explaining the project setup, yesterday's bug fix and your preferred workflow again. That gets old fast. AnchorMind saves those details as short units, called fragments, and returns only the relevant ones in the next session.

### When to use it

- You use AI agents every day and keep repeating the same explanations.
- You want Claude Code, Cursor, Codex and other agents to share the same memory across several machines.
- You want separate memory for each project or client.
- You want memory on your own server and database.

## How does it work

1. Run the AnchorMind server.
2. Register it as an MCP server in your agent.
3. At the start of a session, the agent fetches core memories from the server. As the conversation continues, it searches when it needs context and saves anything worth keeping.
4. The agent uses those memories in its answer.

Example:

```
[Session 1]
You:   Our project uses PostgreSQL 15 and runs tests with Vitest.
Agent: (calls remember, stores 2 fragments)

[Next day, new session]
Agent: (calls context at start, receives the 2 stored fragments)
You:   How do I run the tests again?
Agent: (calls recall) This project uses Vitest. Run it with npx vitest.
```

You do not have to repeat the same explanation every session. Here is the full sequence:

```mermaid
sequenceDiagram
    participant U as You
    participant A as Agent
    participant M as AnchorMind server
    participant D as PostgreSQL

    U->>A: Start session
    A->>M: context
    M->>D: Load preferences, errors, procedures, decisions
    M-->>A: Core memories
    U->>A: Ask a question
    A->>M: recall
    M-->>A: Relevant memories
    A-->>U: Answer using the memories
    A->>M: remember (new decision, solved error)
    U->>A: End session
    A->>M: reflect (session summary)
```

The agent makes the tool calls. The server does not start them on its own, so use hooks or an instruction file to make those calls reliable ([make the agent use memory automatically](#how-do-i-make-the-agent-use-the-memory-tools-on-its-own)).

## How do I install it

### Install the server

You need: Node.js 24+, and Docker (not needed if you already have PostgreSQL with pgvector).

**1. Database** (skip if you already have one)

```bash
docker run -d --name anchormind-db -p 5432:5432 \
  -e POSTGRES_PASSWORD=change-me -e POSTGRES_DB=memento \
  -v anchormind-pgdata:/var/lib/postgresql/data pgvector/pgvector:pg15

docker exec anchormind-db psql -U postgres -d memento \
  -c "CREATE EXTENSION IF NOT EXISTS vector"
```

**2. Server**

```bash
git clone https://github.com/JinHo-von-Choi/anchormind.git
cd anchormind
npm install

cp .env.example .env
node bin/memento.js settings seal-key --write   # creates the key that encrypts secrets saved in the admin console
```

Open `.env` and do two things.

- Change `MEMENTO_ACCESS_KEY` to something other than `change-me`. It is the master key you use to connect agents and sign in to the admin console.
- Uncomment the three lines below at the end of the file. They enable local embeddings so natural-language search works without an external API key.

```
EMBEDDING_PROVIDER=transformers
EMBEDDING_MODEL=Xenova/multilingual-e5-small
EMBEDDING_DIMENSIONS=384
```

The database settings already match the `docker run` values above, so leave them. Then run:

```bash
npm run migrate
node scripts/post-migrate-flexible-embedding-dims.js
node server.js
```

The first start downloads the contradiction model (about 280 MB). The embedding model (about 120 MB) is downloaded the first time it is used.

**3. Check**

```bash
curl http://localhost:57332/health
```

You should see `{"status":"healthy", ...}`. To check saving and searching too, follow the curl example in the [Installation Guide](docs/INSTALL.en.md).

More:

- Building `.env` by answering questions, and checking versions and memory: [Installation Guide](docs/INSTALL.en.md)
- Having an AI assistant do the installation: [prompts in the Installation Guide](docs/INSTALL.en.md#delegate-to-an-ai-assistant)
- Using an external embedding API or another model: [Embeddings](docs/embedding.en.md)
- Letting each project keep its own copy of the same text when several projects share one API key: [Installation Guide](docs/INSTALL.en.md), step 4
- Always-on Docker: [Production Docker](docs/operations/production-docker.md) (Korean)
- Windows: [Windows installation](docs/getting-started/windows.md) (Korean)
- When you get stuck: [Troubleshooting](docs/getting-started/troubleshooting.md) (Korean)

### Connect an agent

Claude Code:

```bash
claude mcp add anchormind http://localhost:57332/mcp \
  --transport http \
  --scope user \
  --header "Authorization: Bearer YOUR_ACCESS_KEY"
```

`claude mcp list` should show `Connected`. Claude Code does not recognize HTTP MCP servers written by hand into `settings.json`, so use this command or `.mcp.json`.

Other clients (Cursor, Codex, Windsurf, Claude.ai Web, ChatGPT and more) are covered in [Connecting Clients](docs/getting-started/clients.en.md).

To make the agent use the memory tools on its own after connecting, see the [FAQ below](#how-do-i-make-the-agent-use-the-memory-tools-on-its-own).

## FAQ

If you do not find what you need, check [Troubleshooting](docs/getting-started/troubleshooting.md) (Korean) or the [issues](https://github.com/JinHo-von-Choi/anchormind/issues).

### Is this the right tool

#### How is this different from file-based memory such as CLAUDE.md or MEMORY.md?

File memory is read in full. As it grows, it costs more tokens, and old entries can start to conflict with newer ones. AnchorMind searches instead and returns only the relevant fragments within a `tokenBudget`.

#### How is this different from RAG?

RAG works from existing documents. It indexes them and finds the matching ones for you, while AnchorMind is memory the agent writes and reads during conversation. The server also cleans up what gets stored, including duplicate merging, contradiction detection, and importance decay.

#### Can I use it as a knowledge base?

Yes. Store facts as fragments of one or two sentences, and `recall` can return them later. It is not designed to index long documents as whole files.

#### Can I use it together with another memory tool I already have?

Yes. AnchorMind is an MCP server, so you can register it in the same agent. The server name is prefixed to the tool name, which keeps tools separate, for example `mcp__anchormind__recall`.

#### How do I decide whether to switch from the tool I use?

If any one of these applies, AnchorMind is worth trying.

- The data must stay on your own server.
- Several agents and machines need the same memory.
- You want the server to clean up duplicates and contradictions.

#### When is it not a good fit?

- If what you need to remember fits on one `CLAUDE.md` page, a file is simpler.
- If running PostgreSQL (pgvector) is hard in your environment, another tool will suit you better.
- Search is tuned for single facts, so questions that need long reasoning across many conversations are relatively weaker ([Benchmark](#benchmark)).

### Installation and requirements

#### Do I need an embedding model or an OpenAI key?

Not strictly. PostgreSQL alone handles saving, searching, links and the admin features. Without embeddings, though, only memories that contain the words of the question are found. Finding memories that say the same thing in different words needs embeddings, which is why the install steps above include local embeddings.

#### Should embeddings come from a local model or an external API?

- Local model: set `EMBEDDING_PROVIDER=transformers` in `.env`. No API key is needed, and the text stays on your machine.
- External API: use an embedding API key such as OpenAI.

You cannot mix the two in one database, because each model produces vectors with different dimensions and meaning. The steps for switching are in [Embeddings](docs/embedding.en.md).

#### Do I need Redis?

No. Redis adds a search cache and session activity tracking, and new memories get their embeddings right after they are saved. Without it the server builds embeddings every 5 minutes, so a memory you just saved is found only by its keywords or the words in its text.

#### How much memory do the local models use?

| Model | Extra memory | Used for |
|-------|--------------|----------|
| Local embedding (`multilingual-e5-small`) | about 150 MB | natural-language search |
| NLI for contradiction detection (mDeBERTa) | about 250 to 280 MB | judging whether a new fragment contradicts an existing one |

Together they add about 0.4 GB to the server process. With an external embedding API, the local embedding share goes away. If you run NLI as a separate service with `NLI_SERVICE_URL`, the NLI share goes away too. `MEMENTO_CONSOLIDATE_DETECT_CONTRADICT=false` only turns off contradiction detection, and the model still loads. Other models are listed in the [Installation Guide](docs/INSTALL.en.md).

### Connecting agents

#### How do I make the agent use the memory tools on its own?

Two options. You can use both.

1. Hooks or the plugin: call `context` when a session starts, then run a retrospective automatically when it ends. `anchormind init --target claude --write` creates the Claude Code plugin ([Plugin install](docs/getting-started/plugins.en.md), [Hooks](docs/getting-started/hooks.en.md)).
2. Instructions: after you connect MCP, ask the agent to read the guide from the `get_skill_guide` tool and set itself up to use the memory tools actively. The server includes that guide.

#### What if a memory conflicts with a rule in CLAUDE.md?

`CLAUDE.md` wins. Loaded memories rank below the system prompt and instruction files. Keep facts such as "we use PostgreSQL 15" in memory, and put behavior rules such as "write tests in Given-When-Then" in `CLAUDE.md`, `AGENTS.md` or skills.

#### Can the agent tell when memory has no answer?

Check `_meta.evidence.status` in the `recall` response. `no_evidence` means nothing was found. `partial` means some key words of the question are missing from the results (listed in `uncovered_terms`). The agent can search again with those words or answer that it does not remember.

### Data and security

#### Does memory ever leave my machine?

Memory is stored in the PostgreSQL you run, and it leaves only through paths you configure.

- If you use an external embedding API, the text you store is sent to that API. Local embeddings send nothing.
- Features such as quality evaluation and automatic session summaries send text to an LLM. The default is `gemini-cli`, and you can [use another LLM](docs/operations/llm-providers.md) (Korean).
- `egress_policy` sets which external LLMs each key or workspace may use. Sensitive data in outgoing text is masked and each transfer is recorded.

#### Can I store passwords or tokens?

Not recommended. Values that look like passwords or tokens are masked on save, but not every format is recognized. Keep secrets in environment variables or a secret store, and save only their location in memory.

### Memory quality

#### Can wrong content be kept out of memory?

Not completely. So AnchorMind limits how far wrong content spreads and makes it easy to find and fix.

- Memories with low trust, such as content from external documents, are not loaded automatically at session start.
- Text that tries to override the agent's instructions goes to a review queue.
- Save uncertain content with `assertionStatus=inferred`. Change it to `verified` once confirmed, or `rejected` if it was wrong.
- The server finds memories that contradict each other. It cannot spot a wrong memory that nothing contradicts, so keep important memories as anchors and check them yourself.

#### How do I fix wrong memory?

Memory is stored per fragment, so you fix only the wrong fragment with `amend` or remove it with `forget`. The rest of your memory is not affected.

#### What happens when new content contradicts existing content?

The server finds the contradiction and expires the old memory (anchors are exempt). It is kept as history, not deleted. Which side is newer is decided by when it was said (`mentionTime`, or the time it was saved). How the decision is made is described in [Architecture](docs/architecture.en.md).

To see the earlier value, pass `includeHistory: true` to `recall`. The previous value follows the current one. Contradictions that are not settled yet are marked with `conflicts_with`.

#### Does it remember when things happened?

It keeps when something was said and when it happened separately. `remember` accepts `mentionTime` and `eventTime`. Without `eventTime` it reads expressions such as "yesterday", "2026-03-14" or "last week" from the content. Use `order: "chronological"` in `recall` for the order of events, and `timeRange: { from, to, basis: "event" }` to filter by when things happened.

#### What happens as memory keeps growing?

The server regularly merges duplicates, lowers the importance of memories that are not used, and eventually deletes them. Mark memories you must keep as anchors. The key needs the `anchor` permission to do that. To stop automatic deletion, set `MEMENTO_RETENTION_MODE=manual`.

### Troubleshooting

#### I stored something but recall does not return it

- Check that you save and search with the same `workspace`.
- Without Redis, a new memory is found only by its keywords or the words in its text for up to 5 minutes.
- `pending_review: true` means the memory is waiting for a person to approve it. Approve it in the review queue (**검토 대기**) of the admin console.

Other symptoms are covered in [Troubleshooting](docs/getting-started/troubleshooting.md) (Korean).

#### I remember this being called memento-mcp

Same project. It was renamed to AnchorMind because many projects have the same or similar names. Both `anchormind` and `memento-mcp` work as commands, and environment variables keep the `MEMENTO_` prefix.

## Fragment types

Memory is stored in fragments of one or two sentences. There are 7 types.

| Type | Content |
|------|---------|
| `fact` | Facts such as settings, paths, versions |
| `decision` | Technical choices and their rationale |
| `error` | Errors that occurred, their cause and fix |
| `preference` | The user's style and way of working |
| `procedure` | Repeatable steps such as deploy, build, test |
| `relation` | Relations and dependencies between entities |
| `episode` | A story with its background. Up to 1,000 characters, while other types take up to 300 |

You mostly use four tools. `context` loads core memories at session start, `recall` searches, `remember` saves, and `reflect` saves a summary and lessons at session end.

## Benchmark

| Benchmark | Result |
|-|-|
| LongMemEval-S (500 questions) | accuracy 84.0% (official GPT-4o judge), top 10 holds every evidence session: 91.4%, at least one evidence turn: 91.2% |
| LoCoMo (1,986 questions) | accuracy 86.3%, official F1 0.633 (k=50) |
| MemBench (469 questions) | accuracy 85.9% |
| BEAM 1M (700 questions) | 0.418; best in the BEAM paper: 0.336 |

Every run was measured under conditions unfavorable to AnchorMind. Instead of splitting conversations into facts and adding types and links as it normally does, we stored the raw text in chunks like a plain RAG system. Details are in the [Benchmark Report](docs/benchmark.en.md).

## Documentation

Documents marked (Korean) are available only in Korean.

**Installing and connecting for the first time**

| Document | When to read it |
|-|-|
| [Installation Guide](docs/INSTALL.en.md) | To start the server for the first time and check that it works |
| [Windows installation](docs/getting-started/windows.md) (Korean) | To install on Windows |
| [Connecting Clients](docs/getting-started/clients.en.md) | To connect Claude Code, Cursor, Codex, Claude.ai, ChatGPT and others |
| [Plugin Install](docs/getting-started/plugins.en.md) | To make Claude Code or Codex use memory automatically |
| [Hook Setup](docs/getting-started/hooks.en.md) | To add only the hooks, without the plugin |
| [Embeddings](docs/embedding.en.md) | To choose or change the embedding model |
| [Troubleshooting](docs/getting-started/troubleshooting.md) (Korean) | When installation, connection or search does not work |

**Looking things up as you use it**

| Document | When to read it |
|-|-|
| [Capabilities](docs/capabilities.en.md) | To see what features there are |
| [Benchmark Report](docs/benchmark.en.md) | To see the scores and how they were measured |
| [SKILL.md](SKILL.md) (Korean) | To see the rules agents follow when using the memory tools |
| [CLI](docs/cli.en.md) | To search, check and export from the terminal |
| [Admin console](docs/admin-console-guide.md) (Korean) | To manage keys, memories and settings on the web |
| [Configuration](docs/configuration.en.md) | To find what an environment variable means and its default |
| [API Reference](docs/api-reference.en.md) | To find tool arguments, responses and HTTP endpoints |

**Running a server**

| Document | When to read it |
|-|-|
| [Production Docker](docs/operations/production-docker.md) (Korean) | To keep the server running with Docker |
| [Before you expose the server](docs/operations/hardening.en.md) | Before opening the server to the internet or a team network |
| [Upgrade Notes](docs/operations/upgrade-notes.en.md) | Before moving to a new version |
| [Backup and restore](docs/operations/backup-restore.md) (Korean) | To make a backup or restore one |
| [Monitoring](docs/operations/monitoring.md) (Korean) | To collect metrics and set up alerts |
| [Maintenance](docs/operations/maintenance.md) (Korean) | To run cleanup or maintenance scripts by hand |
| [LLM providers](docs/operations/llm-providers.md) (Korean) | To choose the LLM for quality evaluation and automatic summaries |
| [Online migration](docs/operations/online-migration.md) (Korean) | To upgrade a database with many memories without stopping it |
| [Row-level security](docs/operations/row-level-security.md) (Korean) | To isolate keys in the database too when several people share a server |

**Changing the code or building an integration**

| Document | When to read it |
|-|-|
| [CONTRIBUTING.md](CONTRIBUTING.md) (Korean) | Before you start contributing |
| [Architecture](docs/architecture.en.md) | To understand the server's structure and how it works |
| [API versioning policy](docs/api-versioning.en.md) | To check compatibility of tools, the admin API and export files |
| [Concurrency](docs/concurrency.md) (Korean) | To change locking or retries in a write path |
| [Migration conventions](docs/migration-conventions.md) (Korean) | To write a file that changes the database structure |
| [Testing guide](docs/testing.md) (Korean) | To run or add tests |
| [SECURITY.md](SECURITY.md) (Korean) | To report a security problem |
| [CHANGELOG.md](CHANGELOG.md) (Korean) | To see what changed in each version |

## License

[AGPL-3.0](LICENSE). Copyright 2026 Jinho Choi.

If you distribute modified code or offer it as a network service, you must release the complete modified source under AGPL-3.0. Using it without releasing your source requires a commercial license. For commercial licensing, contact [jinho.von.choi@nerdvana.kr](mailto:jinho.von.choi@nerdvana.kr).

Versions 7.3.0 and earlier were released under Apache 2.0 and remain under Apache 2.0.

---

<p align="center">
  Made by <a href="mailto:jinho.von.choi@nerdvana.kr">Jinho Choi</a> &nbsp;|&nbsp;
  <a href="https://buymeacoffee.com/jinho.von.choi">Buy me a coffee</a>
</p>
