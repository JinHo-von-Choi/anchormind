# Architecture

Memento MCP is an MCP server that lets AI agents keep their memory after a session ends. An agent stores confirmed facts as short units called **fragments** and finds only the ones it needs in the next session. Read this before you change the code: it shows the overall structure, which file to edit, and which rules must not be broken and why.

| What you want to know | Where to look |
|-|-|
| Environment variables and defaults | [configuration.en.md](configuration.en.md) |
| Tool arguments, HTTP endpoints, response fields | [api-reference.en.md](api-reference.en.md) |
| Admin console screens and actions | [admin-console-guide.md](admin-console-guide.md) (Korean) |
| Choosing and changing the embedding provider | [embedding.en.md](embedding.en.md) |
| Row lock order and retry rules | [concurrency.md](concurrency.md) (Korean) |
| Metrics and alerts | [operations/monitoring.md](operations/monitoring.md) (Korean) |
| How to write a migration | [migration-conventions.md](migration-conventions.md) (Korean) |

## Overview

![System structure](../assets/images/memento_architecture.svg)

The server is a single Node.js process. It uses `node:http` directly, without a web framework.

| Component | What it does | When it is off |
|-|-|-|
| Node.js server | Handles MCP and admin API requests, scheduled jobs, background workers | - |
| PostgreSQL + pgvector | The source of truth for fragments, links, keys, and audit records. Keyword and vector search | The server does not start |
| Redis | Session recovery, keyword index and cache, job queues, messages between processes | PostgreSQL takes over the index search. A backfill every 5 minutes creates the embeddings that the queue would have handled |
| Embedding provider | Turns content and queries into vectors. An OpenAI-compatible API or a built-in model | Only keyword search works |
| LLM provider | Judges contradictions, splits long fragments, writes automatic reflections, rates quality | Only that stage is skipped |
| NLI model | Decides whether two sentences contradict or entail each other | Rules and the LLM decide instead |
| Reranker model | Reorders search candidates | The original order is used |

Only PostgreSQL holds the source of truth. An error in Redis, embeddings, or the LLM must not stop storing or searching. Code that calls these components drops the failed step and continues, and counts ignored errors in `memento_ignored_errors_total{site}`.

### The path of a request

A tool call that arrives at `POST /mcp` goes through these steps.

1. `lib/server-main.js` looks at the path and passes the request to `lib/handlers/mcp-handler.js`.
2. The handler checks that the Origin is allowed and reads the body (up to 2 MiB).
3. It finds the session. If the session is not in memory, it is restored from Redis. If it is not there either, the handler checks the credential and creates a session with the same ID.
4. On every request it checks that the credential belongs to the owner of the session and that the key is still valid.
5. It applies a rate limit per key, or per IP when there is no key.
6. It adds session data to the tool arguments. Key ID, permissions, groups, and workspace come only from authentication. Values with the same names sent by the client are removed.
7. `lib/jsonrpc.js` picks the method and `lib/rbac.js` checks the tool permission.
8. `lib/tools/tool-args.js` checks the arguments against the schema and calls the handler in `lib/tools/memory.js`.
9. The handler goes through `lib/memory/MemoryManager.js` to the store, search, and reflect modules.
10. Just before the response is sent, `lib/tools/guidance.js` picks the hint about what to do next (`_meta.hints`).

Slow work such as embeddings, automatic links, and quality rating is done by workers after the response is sent. The number of calls and the processing time per tool are in `mcp_tool_executions_total` and `mcp_tool_execution_duration_seconds`.

### Terms

| Term | Meaning |
|-|-|
| Fragment | A unit of memory with one or two facts. Content is up to 300 characters, or 1000 for the `episode` type |
| Type | `fact`, `decision`, `error`, `preference`, `procedure`, `relation`, `episode` |
| topic, keywords | The subject of a fragment and the words used to find it |
| Key (API key) | The owner of the memory. Fragments written with the master key have a NULL `key_id` |
| workspace | A name that separates projects within one key. NULL means a global fragment that every project sees |
| agent | A name that separates agents within one key. The default, `default`, is read by all of them |
| Anchor | A fragment that is injected at the start of every session and is left out of automatic cleanup |
| Tier (ttl_tier) | How long a fragment is kept. `short`, `hot`, `warm`, `cold`, `permanent` |
| Case | The record of one piece of work, grouped by `caseId` |
| Link | A relation between two fragments. `related`, `caused_by`, `resolved_by`, `part_of`, `contradicts`, `superseded_by`, `co_retrieved`, `temporal` |
| WriteGate | The step that checks content and policy before anything is stored |

Fragments are short for two reasons. Only the facts that are needed go into the context, and when one fact changes, only that fragment is edited or closed. Content over 300 characters probably mixes two or more facts already, and embeddings tell short sentences apart better. `episode` allows 1000 characters because it holds the flow of a piece of work, and cutting it short would remove the context.

## Directory map

### Repository root

| Path | Contents |
|-|-|
| `server.js` | Server entry point. Applies stored settings on top of the environment, then loads `lib/server-main.js` |
| `bin/memento.js` | CLI entry point (the `anchormind` and `memento-mcp` commands). Each command is in `lib/cli/` |
| `config/` | Values and the list of settings. Search weights and limits are in `config/memory.js`, symbolic layer switches in `config/symbolic.js` |
| `lib/` | Server code |
| `assets/admin/` | Admin console. The browser loads the ES modules directly, without a bundler |
| `integrations/` | Hooks, skill, and plugins for Claude Code and Codex |
| `native/` | Morphological analyzer (Rust) |
| `scripts/` | Migration, release, backfill, and measurement scripts |
| `tests/` | `unit`, `structure` (checks on the shape of the code), `db-concurrency` (locks on a real database), `integration`, `e2e` |

### `lib/`

| Path | Responsibility |
|-|-|
| `server-main.js` | HTTP routes, startup checks, shutdown |
| `scheduler.js` | Registers scheduled jobs and workers |
| `config.js`, `env-parse.js` | Reads environment variables and applies defaults |
| `jsonrpc.js`, `tool-registry.js`, `rbac.js` | JSON-RPC handling, the tool list, the permission each tool needs |
| `auth.js`, `oauth.js`, `oauth-client-metadata.js` | Key authentication, OAuth 2.1, fetching client documents (CIMD) |
| `sessions.js`, `session-*.js` | Session storage and recovery, session ID rules, credential checks, session workspace |
| `handlers/` | `/mcp`, `/sse`, OAuth, `/health`, `/session/rotate`, `/hooks` |
| `tools/` | Tool schemas and handlers, rejection guidance, database access (`db.js`), row lock retries (`lock-retry.js`), row-level security (`row-scope.js`) |
| `memory/` | Storing, searching, and cleaning up memory. Broken down in the next table |
| `llm/` | LLM provider chain, circuit breaker, egress gate |
| `symbolic/` | Rule-based checks (policy rules, claim extraction, link checks, explanations) |
| `admin/` | Admin API, admin accounts, key and group stores, bulk jobs (`jobs/`) |
| `keys/` | Key state and policy cache, invalidation across processes, workspace aliases |
| `hooks/` | Input contract and processing for the harness hook endpoints |
| `outbox/`, `logging/` | Transactional outbox, audit records and their hash chain |
| `settings/` | Storing, checking, and applying server settings changed in the admin console |
| `security/` | Detection of secrets and personal data |
| `http/`, `usage/`, `updater/` | IP range math and body reading, daily usage per feature, version check and update |

### `lib/memory/`

| Path | Responsibility | Read first |
|-|-|-|
| Root | Main entry point, Redis index, scope conditions, anchor and trust rules | `MemoryManager.js`, `FragmentIndex.js`, `keyScope.js`, `provenance.js`, `anchorPolicy.js` |
| `processors/` | One module per tool | `MemoryRememberer.js`, `MemoryRecaller.js`, `MemoryAmender.js`, `MemoryForgetter.js`, `ReflectProcessor.js` |
| `write/` | WriteGate, store SQL, duplicate detection, delete cascade, idempotency records | `WriteGate.js`, `FragmentWriter.js`, `BatchRememberProcessor.js`, `ForgetCascade.js` |
| `read/` | Search layers, ranking, reranking, building context, scope and access decisions | `FragmentSearch.js`, `FragmentReader.js`, `RankFusion.js`, `Reranker.js`, `ContextBuilder.js` |
| `embedding/` | Embedding calls and cache, embedding worker, morphemes, segment embeddings, synthetic queries, model change | `embedding.js`, `EmbeddingWorker.js`, `rebuild.js` |
| `link/` | Link storage, automatic links, contradiction detection, link weights | `LinkStore.js`, `GraphLinker.js`, `ContradictionDetector.js` |
| `consolidate/` | Cleanup cycle, decay and expiry, semantic dedup, splitting long fragments, rollback | `MemoryConsolidator.js`, `FragmentGC.js`, `SemanticDedup.js`, `SplitRepair.js` |
| `signals/` | Quality rating, use signals, feedback, search events, threshold learning | `MemoryEvaluator.js`, `SearchParamAdaptor.js`, `UseEvents.js` |
| `transfer/` | Import and export | `ImportRunner.js`, `FragmentExporter.js` |
| `workers/` | Shared base for background workers | `PollingWorker.js`, `registry.js` |
| `modes/` | Session mode definitions (JSON) | Read by `ModeRegistry.js` |
| `migrations/` | Schema change SQL | `scripts/migrate.js` applies them in number order |

### Where to make a change

| What you want to do | File |
|-|-|
| Change a tool description or argument | `lib/tools/memory-schemas.js`. Split schemas are in `lib/tools/*-schema.js` |
| Add a tool | `lib/tool-registry.js`, `lib/rbac.js`, `lib/tools/memory.js` |
| Change when a write is rejected or warned about | `lib/memory/write/WriteGate.js`, `lib/symbolic/PolicyRules.js` |
| Change search ranking | Weights in `config/memory.js`, math in `lib/memory/read/RankFusion.js` and `lib/memory/processors/MemoryRecaller.js` |
| Change which fragments go into context | `lib/memory/read/ContextBuilder.js`, `lib/memory/read/ContextCoreSelection.js` |
| Add or remove a cleanup stage | `lib/memory/consolidate/MemoryConsolidator.js` |
| Change expiry or tier rules | `lib/memory/consolidate/FragmentGC.js`, `lib/memory/consolidate/decay.js` |
| Add an environment variable | `lib/config.js`, `config/switches.js`, `config/setting-list.js` |
| Add an admin API route | `lib/admin/admin-route-table.js`, `lib/admin/admin-handler-registry.js` |
| Add a table or column | A new numbered file in `lib/memory/migrations/` |
| Add an LLM provider | `lib/llm/providers/`, `lib/llm/registry.js`, `lib/llm/provider-names.js` |

`lib/cli/` has one file per command. Commands and options are in [cli.en.md](cli.en.md).

## Startup, shutdown, and scheduled jobs

### Startup

1. `server.js` reads `.env` and the settings saved in the admin console and applies them to the environment. This must finish first because the config modules read the environment the moment they are loaded.
2. `lib/server-main.js` checks the settings. If there is a problem that must be fixed before the server may run, it exits with code 78.
3. After the port is open, it finds the schema where pgvector is installed and matches the vector dimension of the segment and synthetic query tables to `fragments.embedding`.
4. If the embedding model or dimension differs from the stored vectors, it exits with code 1. Searching mixed vectors would make the whole ranking wrong.
5. If there are migrations that have not been applied, it logs a warning.
6. It starts the scheduled jobs and workers and subscribes to the key invalidation channel. The reranker model and the morphological analyzer load in the background.

Exit code 78 has three causes.

| Cause | Fix |
|-|-|
| `MEMENTO_ACCESS_KEY` is missing and authentication is not turned off | Set the key, or `MEMENTO_AUTH_DISABLED=true` for a local test |
| `MEMENTO_CONFIG_STRICT=true` and a setting is invalid | Fix the variable named in the log |
| `MEMENTO_DB_REQUIRE_RLS` is on but row-level security does not apply to the database account | Split the accounts as described in [Row-level security](operations/row-level-security.md) (Korean) |

A server with authentication turned off listens only on `127.0.0.1` unless you set a bind address. This keeps an open server from being exposed by accident.

If the server fails to start, or is not ready within 60 seconds, after a restart with settings changed in the admin console, it goes back to the previous settings and starts again (`lib/settings/restart.js`).

### HTTP routes

| Path | Handler |
|-|-|
| `POST`, `GET`, `DELETE /mcp` | `handlers/mcp-handler.js` |
| `GET /sse`, `POST /message` | `handlers/sse-handler.js`. The older SSE transport |
| `POST /session/rotate` | `handlers/session-handler.js` |
| `POST /hooks/{client}/{event}` | `handlers/hook-handler.js` |
| `/authorize`, `/token`, `/register`, `/.well-known/*` | `handlers/oauth-handler.js` |
| `/health`, `/health/live`, `/health/ready` | `handlers/health-handler.js` |
| `/metrics`, `/openapi.json` | `server-main.js`. `/openapi.json` needs `ENABLE_OPENAPI` and authentication |
| `/v1/internal/model/nothing/*` | `admin/admin-routes.js`. The admin console and admin API |

The socket timeouts depend on each other, so do not change only one of them.

| Value | Default | Reason |
|-|-|-|
| `KEEP_ALIVE_TIMEOUT_MS` | 75000 | Must be longer than the idle timeout of the proxy in front (usually 60 seconds). If it is shorter, the proxy sends a request on a connection that was just closed and returns 502 |
| `HEADERS_TIMEOUT_MS` | 76000 | Must be longer than keep-alive so that the first request on a reused connection is not cut off |
| `REQUEST_TIMEOUT_MS` | 60000 | Time to receive the whole body. `DB_STATEMENT_TIMEOUT_MS` limits processing time |

`setNoDelay(true)` keeps small JSON responses from being delayed, and a 60-second TCP keep-alive detects dropped connections.

### Shutdown

On `SIGTERM` or `SIGINT` the server stops in this order.

1. It stops accepting new connections.
2. It waits up to 30 seconds for requests in progress and the current work of each worker.
3. It runs automatic reflection for the sessions and closes them. Sessions in Redis stay, so clients can continue after a restart.
4. It waits up to 30 seconds for work that was still running after a response was sent (`lib/background-work.js`).
5. It closes the database pools and saves access statistics to a file.

`MEMENTO_SHUTDOWN_DEADLINE_MS` limits the whole process. The grace period of the container must be longer than this value. If it is shorter, a write that a worker is doing is cut off halfway.

An uncaught exception (`uncaughtException`) follows the same steps and exits with code 1. A timer also forces the exit after 35 seconds. Restarting is safer than letting a process with broken state keep serving requests (`lib/process-guards.js`).

Database work that you start without waiting for it must be passed to `trackBackgroundWork()`. Otherwise shutdown does not wait for it and the pool closes first.

### Scheduled jobs

`lib/scheduler.js` registers them. The last result of each job is in the admin API `/stats`.

| Interval | Job |
|-|-|
| 1 minute | Updates session count and batch pool metrics, resumes stopped bulk jobs |
| 5 minutes | Removes expired sessions and OAuth tokens, backfills embeddings (500) and morphemes (500), deletes expired idempotency records |
| 10 minutes | Saves access statistics, deletes expired trash, preloads the HNSW index (`MEMENTO_VECTOR_PREWARM_MINUTES`) |
| 6 hours | Deletes audit records past their retention, rejects reviews left undecided for 30 days |
| 8 hours (`CONSOLIDATE_INTERVAL_MS`) | [Cleanup cycle](#cleanup-cycle) |

The HNSW index is preloaded because a long idle period pushes it out of the database buffers and the next search then takes several seconds.

### Workers

A worker extends `lib/memory/workers/PollingWorker.js` and implements only `_processBatch()`. After a failure it tries again with a delay that grows from 1 to 60 seconds. A started worker registers itself in `registry.js`, so shutdown can drain all of them together.

| Worker | Input | What it does |
|-|-|-|
| `EmbeddingWorker` | Queue `memento:embedding_queue` | Creates content embeddings and emits `embedding_ready` |
| `BatchRememberWorker` | Queue `memento:batch_remember_queue` | Stores asynchronous `batch_remember` calls |
| `MemoryEvaluator` | Queue `memory_evaluation` | Rates the quality of stored fragments with the LLM |
| `SegmentEmbeddingWorker` | Queue `memento:segment_embedding_queue` | Splits long content into overlapping segments and embeds them (off by default) |
| `SyntheticQueryWorker` | Queue `memento:synthetic_query_queue` | Writes questions that a fragment would answer (off by default) |
| `OutboxWorker` | Table `outbox_events` | Handles hook reflections, audit records, and egress audit |

`embedding_ready` triggers automatic links (`GraphLinker`), segment embeddings, and a second look at questions that the session could not answer (`QuestionCheck`).

## Store flow

### remember

`MemoryRememberer.remember()` works in this order.

1. Content over 4000 characters is rejected right away, so very large content never reaches the regular expression checks later on.
2. If a fragment with the same `idempotencyKey` exists, that fragment is returned instead of a new one.
3. With `dryRun`, nothing is stored and only the expected result is returned.
4. The fragment limit of the key is checked.
5. The WriteGate cleans and checks the content.
6. The fragment goes into `fragments`. If the same content already exists, the ID of the existing fragment is returned as `duplicate_of`.
7. Fragments that are similar but differ in content are reported in `conflicts`, and the fragments named in `supersedes` are closed.
8. After the response is sent, embedding, automatic links, and quality rating are queued.

With `scope=session` the content goes to [working memory](#working-memory) instead of the fragment table. Response fields and the rejection format are in [api-reference.en.md](api-reference.en.md).

There are three rules to keep.

- **A failure after the write never undoes the write.** The fragment stays even if embedding or linking fails. The 5-minute backfill creates missing embeddings.
- **The limit is checked again in the same transaction as the INSERT** (`MEMENTO_REMEMBER_ATOMIC`, on by default). If only the earlier count were trusted, simultaneous writes would go over the limit.
- **The LLM and embeddings are never called inside a transaction.** Waiting for an outside response while holding row locks makes other requests queue up.

### WriteGate

Tools are not the only way to write memory. Reflection, import, the CLI, and splitting in the cleanup cycle also create fragments. If the checks were in the tool handlers, content arriving another way would skip them, so every path goes through `lib/memory/write/WriteGate.js`.

| Entry name | Caller |
|-|-|
| `remember`, `amend`, `batch_remember` | Tools |
| `reflect`, `auto_reflect` | The reflect tool, automatic reflection at the end of a session |
| `admin_import`, `cli_import`, `cli_remember` | Admin API import, CLI |
| `consolidate_split`, `consolidate_lessons` | Splitting long fragments and proposing session lessons in the cleanup cycle |

The stages run in order.

| Stage | What it does | Switch |
|-|-|-|
| `normalize` | Cleans whitespace and Unicode, applies the importance cap per type | - |
| `sensitive` | Masks API keys, passwords, personal ID numbers, emails, and phone numbers | `MEMENTO_SENSITIVE_SCAN` |
| `length` | Rejects or cuts content over the storage limit | `MEMENTO_CONTENT_OVERFLOW`, tool argument `overflow` |
| `policy` | Checks the symbolic policy rules | `MEMENTO_SYMBOLIC_POLICY_RULES` |
| `workspace` | Checks whether the key may write to the workspace | `MEMENTO_WORKSPACE_GATE` |
| `anchor` | Checks the anchor permission and the number of anchors per key | `MEMENTO_ANCHOR_PERMISSION`, `MEMENTO_ANCHOR_LIMIT_PER_KEY` |
| Provenance | Records the origin and trust tier | `MEMENTO_PROVENANCE` |
| Review | Marks fragments that need a review as pending | `MEMENTO_REVIEW_QUEUE` |

The gate does not write to the database and runs outside the transaction. It marks the values that pass as approved, and the store methods reject an object without that mark (`gateApproval.js`). So new code that skips the gate fails at once.

Most violations do not stop the write. They are reported in `validation_warnings`. If warnings became rejections, agents that worked fine would suddenly fail to store. When `symbolic_hard_gate` is on for a key, the write is rejected with error -32003 instead. Emails and phone numbers are masked without a warning.

With `MEMENTO_WRITE_GATE=off` only the minimum stages defined for each entry run. See decisions in `memento_write_gate_total{entry,outcome}` and anchor decisions in `memento_anchor_decision_total`.

### Importance caps

If an agent gives every fragment a high importance, ranking and automatic cleanup can no longer tell what matters. A new fragment is therefore capped by type, and the response contains `importance_capped` when the value was lowered. Fragments that are used often gain importance again from their usage.

| Type | Cap on the first write |
|-|-|
| `preference` | 0.9 |
| `fact`, `decision`, `relation`, `episode` | 0.7 |
| `error`, `procedure` | 0.6 |

Anchors have no cap. A fragment with importance below 0.3 is stored in the `short` tier.

### Duplicate detection

Identical content is found by `content_hash`. `MEMENTO_DEDUP_SCOPE` sets the scope.

| Value | Scope treated as the same content |
|-|-|
| `workspace` (default) | The same workspace of the same key, plus global fragments |
| `key` | The whole key |

A unique index makes the decision (`uq_frag_hash_ws_per_key`, `uq_frag_hash_ws_master`, `uq_frag_hash_per_key`, `uq_frag_hash_master`). If a key-scope index is still in the database, the key scope applies whatever the setting is. This keeps an INSERT from failing with a unique violation while the indexes are being changed (`DedupScope.js`). Writes that end as duplicates are counted in `mcp_remember_duplicate_total{kind}`.

Storing content that matches a fragment in the trash restores that fragment. The unique index also covers rows in the trash, so a new row cannot be created.

### Current-value slots

Store a fact whose value changes with a `slot`. When a new value arrives for the same slot in the same key, workspace, and agent, the old value is closed and gets a `superseded_by` link. Embedding similarity cannot reliably tell that "the port is 9090" replaces "the port is 8080", so the name points to the fact exactly. A slot is stored as the keyword `slot:<name>`, so the keyword index finds it.

### Working memory

Content stored with `scope=session` appears only in the `context` of that session. It stays in the Redis list `frag:wm:*` for 24 hours, up to 500 tokens per session. When it is full, the least important and oldest items are removed first.

Without Redis it is stored as a working memory row in `fragments` (`MEMENTO_WM_PG_FALLBACK`, `MEMENTO_WM_FALLBACK_MAX_ROWS`). These rows have `valid_to` set from the start, so they do not appear in search, cleanup, or limit counts. The response field `working_memory` tells where the content was stored.

### What happens after a write

`RememberPostProcessor` handles this separately from the response.

| Work | Condition | On failure |
|-|-|-|
| Queue the embedding | Embeddings are on | The 5-minute backfill creates it |
| Register morphemes | Always | The fragment is missing only from the morpheme search until the 5-minute backfill |
| Create `linkedTo` links | The key may link to the target | The fragment stays |
| Link nearby fragments of the same topic as `temporal` | Within 24 hours before or after, up to 5 | Skipped |
| Check that assertions agree | Over 30% of the words overlap with a fragment of the same topic from the last 7 days | Skipped |
| Queue the quality rating | Types `decision`, `preference`, `relation` only | The fragment stays unrated |
| Link similar fragments as `related` (ProactiveRecall) | Same owner key, keyword overlap of 0.5 or more | Skipped |
| Extract claims | `MEMENTO_SYMBOLIC_CLAIM_EXTRACTION` | Skipped |

`fact`, `procedure`, and `error` are not rated because they are either right or wrong. An LLM that scores them from the text alone is likely to be wrong. Their quality is judged from `tool_feedback` and usage.

ProactiveRecall finds related fragments at the moment of storing and only links them. They are not in the response. `MEMENTO_PROACTIVE_RECALL_MODE` (`auto`, `off`, `legacy`) sets how it works.

### batch_remember

This stores up to 200 items at once (`BatchRememberProcessor.js`). Each row goes through the gate separately, so the rest are stored even if one is rejected. One multi-row INSERT holds up to 500 rows or 256 KB. PostgreSQL accepts 65535 parameters per statement and a row uses 25 columns, so 500 rows leave plenty of room.

If the call hits the moment when the duplicate index changes, the whole transaction runs again (up to 3 times including the first). An asynchronous request goes to `memento:batch_remember_queue`, and `batch_status` returns the result.

### amend

`amend` changes only the fields you send. The previous content stays in `fragment_versions` and is visible through `fragment_history`.

- The fragment row is locked with `FOR UPDATE`, read again, and then changed. If the `revision` sent by the admin console no longer matches, the change is rejected with `revision_conflict`.
- If the new content equals another fragment, nothing changes and the result is `{updated: false, code: "duplicate", existingId}`.
- When the content changes, the embedding, the segment embeddings, and the generated synthetic queries are removed in the same transaction. This keeps the new content from being found through vectors of the old content.
- Fragments derived from a changed fragment are marked `support_state=stale` ([lineage](#lineage-and-support-state)).

`amend` and `tool_feedback` do not create a fragment, so there is no row for the idempotency key. The first response is kept in `idempotency_records`, and the same key returns it again. History does not grow twice when a client that missed the response sends the call again.

### forget

`forget` deletes the fragment immediately. Deleting by topic runs in groups of 200.

If a summary or copy stays behind, the deleted content comes back. `MEMENTO_FORGET_CASCADE` (on by default) also cleans up these copies and reports the counts in `purged`.

| `purged` field | What was cleaned up |
|-|-|
| `case_summaries` | Summaries left in case events. Replaced with a deletion mark |
| `digests` | Digests that contained this fragment |
| `audit_fragments` | Fragments that recorded how a contradiction was resolved |
| `derived_revoked` | Fragments derived from this one. They are not deleted but marked as unsupported |

If removing index entries or references fails, the fragment stays deleted and `memento_delete_cleanup_failures_total{step}` counts the failure. The `dead_reference_sweep` stage of the cleanup cycle removes what is left.

Bulk deletes in the admin console go to the trash (`fragment_trash`) first. They can be restored for 30 days (`MEMENTO_TRASH_RETENTION_DAYS`) and are deleted for good after that. Fragments on hold stay until an admin decides.

### Case records

Storing a fragment with a `caseId` adds the flow of the work to `case_events` (`CaseEventStore.js`). An `error`, `procedure`, or `decision` without a `caseId` takes over the `caseId` used in the same session and topic.

| Stored fragment | Event |
|-|-|
| `error` | `error_observed` |
| `decision` | `decision_committed` |
| `procedure` | `fix_attempted`. Linked with `resolved_by` from an `error` in the same case |

There are nine event types: `milestone_reached`, `hypothesis_proposed`, `hypothesis_rejected`, `decision_committed`, `error_observed`, `fix_attempted`, `verification_passed`, `verification_failed`, and `case_closed`. The list in the code and the CHECK constraint in the database must match, so add a migration when you add a type. An event is joined to the previous one with `preceded_by`, and the fragments that support it are kept in `fragment_evidence`.

`reconstruct_history` combines these events with fragments and links and returns the timeline and causes (`HistoryReconstructor.js`). `recall(caseMode=true)` returns similar cases as goal, events, and outcome (`CaseRecall.js`).

### reflect and automatic reflection

`reflect` turns the facts, decisions, fixes, procedures, and open questions of a session into fragments in one call (`ReflectProcessor.js`).

- Each array item becomes one fragment. Items shorter than 10 characters with Korean text, or 20 characters otherwise, are dropped. Items that start with a pronoun, such as "It was fixed", are also dropped because nobody could tell in the next session what they refer to.
- If the session covered several workspaces or cases, the items are split by workspace, then case, then topic.
- The overall flow becomes one `episode` fragment that is joined to the previous episode with `preceded_by` (`EpisodeContinuityService.js`).
- Each entry in `lessons` becomes a `procedure` fragment, and the situation it applies to (the cue) is registered as a search question. Asking about a similar situation brings the lesson up.
- Results in `lessons_applied` feed the confidence of the lesson. Lessons that failed in several sessions are left out of context (`memento_context_contested_excluded_total`).

If a client ends a session without calling `reflect`, the server writes an automatic reflection from the activity log (`AutoReflect.js`). It runs when a session closes or expires, and when there was no request for 24 hours (`MCP_IDLE_REFLECT_HOURS`). Idle reflections are counted in `mcp_session_idle_reflect_total`. The wait for the LLM is limited to 30 seconds because hosted connector gateways drop the connection at 60 seconds and there must be time left to store the result.

These sessions are not reflected automatically.

- Sessions shorter than 30 seconds with no activity
- Sessions that already stored fragments
- Sessions of a key without write permission
- Any session while no LLM is available

### Origin and trust tier

The agent in the next session reads memory as it is. A sentence copied from an outside document could then read like an instruction from the user, so each fragment records its origin and a tier (`provenance.js`).

| Column | Values |
|-|-|
| `origin` | `user_stated`, `agent_inferred`, `tool_output`, `external_content`, `consolidation`, `import` |
| `observed_client` | Client name confirmed by the server |
| `observed_device` | Device name the client sent in `X-Memento-Device` |
| `trust_tier` | 0 quarantined, 1 low, 2 normal, 3 high |

`origin` is a claim made by the client, so it is not simply trusted. Only the master key and keys with the `trusted_origin` permission can reach 3. Others stop at 2, and `external_content` is 1. Tier 1 and below are not injected as anchors or core memory. When another member edits the content through a delegated permission, the tier drops by one.

### Review queue

Fragments that should be stored but not injected until a person looks at them get `review_state=pending`. They are not rejected, so memory does not disappear when a rule fires by mistake.

| Reason | When |
|-|-|
| `instruction_override` | Text that tries to override instructions, such as "ignore the previous instructions" |
| `low_trust_directive` | An anchor, `preference`, or `procedure` with trust tier 1 or lower |
| `low_authority_directive` | An unconditional behavior rule that the user did not state (`MEMENTO_DIRECTIVE_ORIGIN_GATE=enforce`) |
| `anchor_unauthorized` | An anchor set by a key without the anchor permission |
| `consolidation_proposal` | A lesson proposed by the cleanup cycle |
| `mode_all` | The review mode of the key is `all` |

Pending and rejected fragments appear only in `recall` for the key that wrote them. The master key and other keys in the group do not see them, and `context` leaves them out even for the writer. This condition is in `ReviewVisibility.js` and stays in force when `MEMENTO_REVIEW_QUEUE` is off, because turning the switch off must not bring back fragments that were already rejected. After 30 days without a decision they are rejected automatically.

## Search flow

![Search flow](../assets/images/retrieval_flow.svg)

### Search layers

`recall` runs several kinds of search and merges their rankings. Keyword search is good at finding memory with the same words, and vector search is good at finding memory that says the same thing differently. `FragmentSearch.js` collects candidates and `FragmentReader.js` holds the SQL.

| Layer | How it searches | When it runs | Rank weight |
|-|-|-|-|
| L1 | Entries of the Redis index (`frag:kw:*`, `frag:tp:*`, `frag:ty:*`) that match every condition. If the keywords give fewer than 3, entries that match any keyword | Redis is available | 2.0 |
| HotCache | Reads the content of L1 results from the Redis cache | L1 found something, up to 30 | - |
| L2 | PostgreSQL keyword array, topic, time range | Always | 0.9 to 1.6 depending on the query type |
| L2.5 | Fragments linked to the top 10 of L2 and L3 | Earlier layers found something | 1.5 |
| L3 | pgvector vector search | Embeddings are on and `text` or `keywords` is given | 0.9 to 1.5 depending on the query type |
| Temporal | Fragments within the given period | `timeRange` is given | 2.0 |
| Lexical | Word search over the full content (`content_tokens`) | `recall` only | 0.8 to 1.4 depending on the query type |

L2, L3, temporal, and lexical search run at the same time. Inside L3, the morpheme, synthetic query, and segment searches also run together, so turning them on adds almost no response time.

The L1 index is separate for each API key and does not know about workspaces or agents. What L1 finds is only a candidate. When the content is read, the workspace and agent scope is checked again, and fragments that do not match and cache entries without agent data are dropped. The index holds the given keywords and up to 8 words taken from the content.

`_meta.searchPath` shows how many each path found. Look here first when results seem wrong.

| Notation | Meaning |
|-|-|
| `L1:n`, `HotCache:n`, `L2:n`, `L2.5Graph:n`, `L3:n`, `Temporal:n` | Candidates per layer |
| `L3kw:n`, `L3kw:timeout` | Extra vector search for a query with keywords but no `text` |
| `Lexical:n` | Candidates found by lexical search |
| `Seg` | Segment embeddings affected the ranking |
| `RRF` | Rankings of several layers were merged |
| `Rerank:n`, `RerankFilter:n` | Number of reranked results, number removed for a low rerank score |

Each layer handles failure in its own way.

- If vector search fails, it counts as empty and the other layers answer.
- Lexical search is left out of a request when it takes longer than `MEMENTO_LEXICAL_TIMEOUT_MS` (120 ms by default). One common word can match tens of thousands of rows and hold up the whole response. `memento_lexical_channel_skipped_total` counts these.
- The extra vector search for keyword-only queries waits up to 1.5 seconds (`MEMENTO_KEYWORD_FALLBACK_TIMEOUT_MS`).
- Content from the Redis cache is compared with the database before use (`HotCacheValidator.js`). The cache must not return a fragment that another process deleted or changed.

### Merging rankings

Layers score on different scales, so they are merged by rank instead of score. RRF (Reciprocal Rank Fusion) adds `weight / (60 + rank)` for each layer. The 60 keeps first place in one layer from outweighing agreement among the others. L1 results come from a Redis set and have no order, so all of them get the same score.

Equal scores always give the same order (`DeterministicRanking.js`).

1. Higher score
2. Newer fragment
3. Smaller ID

If the order changed between calls, a fragment could appear twice or go missing when you page through results. Use the functions in this module for any new sort, and `deterministicOrderBy` in SQL.

### Final score

Linked fragments (up to 3 per fragment) are added to the merged candidates, and then each one gets a final score (`computeRecallScore`).

- Without a rerank score: `(importance×0.3 + recency×0.1 + similarity×0.6) × 0.85 + word match`
- With a rerank score: `rerank score + word match`

| Value | Why |
|-|-|
| Similarity 0.6, recency 0.1 | A large recency weight hides differences in similarity and pushes old correct answers down. Without recency, an old and a new record with the same content cannot be told apart |
| Recency half-life of 30 days | Measured from the time of the statement (`mention_time`, or the store time) to the reference time |
| Word match up to 0.36 | Lowered to 0.12 with a rerank score. It stays below similarity (0.6) so that a single word does not beat meaning |
| Exact keyword match 0.70 | Used for keyword-only queries. It must be higher than the maximum of similarity so that exact matches come first |
| Fragments outside the requested workspace ×0.7 | Puts memory of the current project ahead of global fragments. Turn it off with `MEMENTO_WORKSPACE_DECAY` |
| Fragments written by another key in the group ×0.9 | Puts your own memory first when the evidence is equal |

The importance, recency, and similarity weights must add up to 1.0, and this is checked at startup (`config/validate-memory-config.js`).

### Similarity calibration

Embedding models crowd their cosine values into different ranges. `multilingual-e5-small` gives over 0.8 even to unrelated texts, while `bge-m3` gives around 0.3. Similarity is therefore not added as is. For each query, the median and the top 1% value over a sample of stored fragments are used to spread it over 0 to 1 (`SimilaritySample.js`). A key with fewer than 30 embedded fragments uses the range in `modelCalibration` in `config/memory.js`.

The cutoff for vector search (`min_similarity`) also depends on the model: 0.40 by default and 0.48 for `bge-m3`. To support a new embedding model properly, add an entry to this table.

Each key uses different language, so the cutoff is adjusted a little at a time from the results (`SearchParamAdaptor.js`). It is learned separately per key, query type, time of day, and embedding model.

| Condition | Adjustment |
|-|-|
| Fewer than 50 searches so far | The default is used |
| Fewer than 1 result on average | Lowered by 0.01 |
| More than 8 results on average | Raised by 0.01 |

`MEMENTO_RECALL_MIN_SIM_FLOOR` and `MEMENTO_RECALL_MIN_SIM_CEIL` set the lower and upper bounds. Learned values are in `search_param_thresholds`, and a new embedding model starts learning again.

### Query types

`QueryProfile.js` puts queries into three groups and changes the weights. It does not use an LLM. `MEMENTO_QUERY_PROFILE_ENABLED=false` turns it off.

| Type | Examples | Adjustment |
|-|-|-|
| `EXACT_SYMBOL` | File paths, error codes, function names | More weight on keywords and word match |
| `CONCEPT_INTENT` | "Why did it get slow", "How do we deploy" | More weight on vector search, similarity cutoff lowered by 0.20 |
| `HYBRID` | A mix of both | Only the similarity cutoff is lowered by 0.06 |

The cutoff changes were set for `text-embedding-3-small` and do not apply to `bge-m3`.

### Reranking

A cross-encoder model reads the top candidates together with the query and orders them again (`Reranker.js`). It reranks the first `RERANKER_WINDOW` candidates (30 by default, 10 for the built-in `multilingual-small`) and puts `RERANKER_TOP_K` of them (15 by default) at the front. The rest follow in their original order.

The built-in model is off by default because reranking 10 candidates on a CPU takes about 0.5 seconds. Turning it on raises the share of correct answers in first place from 87% to 98% on 100 Korean gold-set questions (`multilingual-small`), while the median response time goes from about 0.1 to 0.5–0.6 seconds.

| `RERANKER_MODEL` | Languages | Size | When to choose it |
|-|-|-|-|
| `minilm` (default) | English | About 80 MB | English only. It makes Korean rankings worse |
| `multilingual-small` | Many | About 270 MB | Korean or several languages |
| `bge-m3` | Many | About 280 MB | On a separate GPU server. On a CPU, 30 candidates take several seconds |

With `RERANKER_URL` an external service is called. It receives `{ query, texts, documents }` at `POST /rerank` and returns `{ scores }` or `[{ index, score }]`. A TEI server works as is. After three failures in a row, the service is not called for `RERANKER_EXTERNAL_COOLDOWN_MS` (60 seconds by default) and the original order is used. `RERANKER_EXTERNAL_FALLBACK=inprocess` switches to the built-in model instead. The default is `skip`, because moving to a CPU-heavy model just when traffic overloads the external service would slow the server down too.

### Token budget and pages

Results are picked in score order within `tokenBudget` (1000 by default) (`BudgetSelector.js`). The best one each from exact match, vector fallback, links, and normal search goes in first, and the rest is filled by score.

Do not pick by score divided by tokens. Even weakly related fragments score well above 0 because of importance, so several short unrelated fragments would push out one long correct answer.

The page cursor holds marks for the fragments already returned and a reference time. The next page is scored with the same reference time, so fragments stored in between do not cause repeats.

### Search scope

Every layer must apply the same conditions. If one layer misses a condition, memory from another project mixes in.

| Scope | Rule | Module |
|-|-|-|
| Key | Fragments of your key and of keys in the group that allow reading | `keyScope.js`, `groupGrants.js` |
| workspace | The requested workspace and global fragments. Global only if none is set | `WorkspaceScope.js` |
| agent | The given agent and `default` | `AgentScope.js` |
| Review state | Pending and rejected fragments only for the key that wrote them | `ReviewVisibility.js` |
| Validity | Closed fragments (`valid_to`) are left out. `includeSuperseded` or `asOf` brings them in | `WorkingMemorySql.js` |
| Case, phase, affect, anchor | Fragments with the requested value | `SearchScope.js`, `FragmentFieldFilter.js` |

`SearchScope` filters results from Redis and the graph in memory, and `FragmentFieldFilter` builds the same conditions as SQL. Change both when you add a filter.

`affect` is an emotion mark set when storing (`neutral`, `frustration`, `confidence`, `surprise`, `doubt`, `satisfaction`). Use it to pick out confident decisions or doubtful results.

### Results from other workspaces

When evidence is thin, other workspaces are searched too and the results go into `other_workspaces` (`MEMENTO_RECALL_OTHER_WORKSPACES`). They are kept apart from the main results because a port or path of another project could be mistaken for the current one. Up to 3 candidates missed because of a different topic go into `_meta.outside_topic`. A `fact` stored on another device gets a `device_warning`.

### Evidence status

A fragment with similar words almost always comes up, even when there is no answer. So a result does not by itself mean that the answer was found, and `_meta.evidence.status` reports the state (`EvidenceBundle.js`, `MatchSupport.js`).

| Status | Meaning |
|-|-|
| `supported` | The top results cover the key words of the query, and word search and vector search found the same fragment |
| `partial` | Only part was found. `uncovered_terms` lists the missing words. `weak_match` is added when no fragment was found by both searches |
| `conflicting` | Fragments that contradict each other came up together |
| `no_evidence` | There is no fragment to use as evidence |

For questions about "how many times", "when", or "the current value", the results are also given as a table in time order. Counting or ordering from a ranked list alone is easy to get wrong.

### What a search records

| Record | Used by |
|-|-|
| Access count and activation (`access_count`, `ema_activation`) | Ranking, retention decisions in the cleanup cycle |
| Search event (`search_events`) | Threshold learning, search analysis in the admin console. The question itself is not stored |
| `co_retrieved` links between fragments that came up together | Graph search. Only between fragments of your own key |
| Unanswered questions (Redis, 24 hours) | Checking whether memory stored later answers the question |

Lookups that the server makes for itself must not leave these records. If lookups for conflict detection or automatic links counted as access, fragments nobody used would look popular. Set the search option `sideEffects` to `none` to record nothing, or `access` to record only the access (`SearchSideEffects.js`).

`tool_feedback` raises the weight of fragments that were used and stores the reason when results were irrelevant or insufficient. A question reported as insufficient is remembered for the session, and `_meta.hints` suggests the next call that fits the reason.

### Hints about what to do next

Tool handlers only propose hints, and `lib/tools/guidance.js` picks from them just before the response.

- Everything that happened in this call is reported: rejected items, a failed working memory write, results found elsewhere.
- Only one action is suggested. Hints that stored content may be wrong come first, followed by hints needed to find the answer now.
- A hint already given in the session for the same fragment is not repeated.
- A hint must never make a response fail. If building one throws an error, the response goes out without it.

When you add a hint, put its signal name in the order list in `guidance.js`. Give it an `example` that can be called right away, and mark values the server does not know as `<<…>>`. A call sent with a placeholder still in it is rejected.

### context

`context` picks the memory to load at the start of a session (`ContextBuilder.js`). There is no query, so it looks at importance and recent use instead of similarity.

| Section | Contents | Limit |
|-|-|-|
| Anchors | Memory that is always loaded. It is not cut even when the budget is short | `MEMENTO_CONTEXT_ANCHOR_LIMIT` (20 by default, up to 30) |
| Core | `preference`, `error`, `procedure`, `decision`. One of each type first, then the rest by warmth | 15 |
| Learning | Lessons from reflections | 3 |
| Working memory | What this session stored with `scope=session` | 10 |
| Lesson index | One line for the situation and an ID, without the content. Open it with `recall(ids=[...])` when needed | `MEMENTO_LESSON_INDEX_LIMIT` |

Half of the anchor slots (up to 10) go first to anchors of the current workspace (`MEMENTO_CONTEXT_WORKSPACE_ANCHOR_RESERVE`). This keeps project anchors from being pushed out in a key with many global anchors.

Warmth is importance plus 0.2 for memory used in the last 7 days, 0.15 for memory read more than 5 times, and 0.3 for lessons. With `MEMENTO_USE_SIGNAL=on` it counts how often an agent pointed to the memory as useful instead of how often it was read. This weakens the loop in which memory that comes up often comes up even more. `MEMENTO_CONTEXT_SHADOW_RATE` sets the share of requests that compare both selections, and the difference goes into `memento_context_shadow_diff{comparison}`.

These fragments are not injected.

- Fragments pending review or rejected
- Trust tier 1 or lower (`MEMENTO_PROVENANCE=on`)
- Derived fragments whose source was withdrawn or is outdated
- Lessons that failed in several sessions

Anchors use tokens every time. When a new anchor takes the total tokens of the anchors over `MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET`, the response names the lowest-ranked anchors as candidates to demote. `MEMENTO_ANCHOR_TOKEN_BUDGET_MODE` decides whether it only reports this or stores the fragment as a normal one. The tokens actually injected are in `memento_injection_tokens{tool}`, and the number of lesson index lines in `memento_context_lesson_index_lines`.

## Cleanup cycle

![Life of a fragment](../assets/images/fragment_lifecycle.svg)

The cleanup cycle (consolidation) goes over stored memory again. It lowers importance, merges duplicates, looks for contradictions, and deletes old fragments that nobody uses. It runs every 8 hours, and the `memory_consolidate` tool runs it right away. `MemoryConsolidator.js` runs 32 stages in order.

### Stages

| Group | Stages |
|-|-|
| Lifetime | `ttl_transition` (tier moves), `ema_decay` (activation decay), `importance_decay` (importance decay), `expired_delete` (expiry), `retention_expire` (retention policy expiry), `dead_reference_sweep` (links to deleted fragments), `orphan_copy_sweep` (copies whose source is gone), `gc_preview` (count of deletion candidates) |
| Duplicates | `split_long_fragments` (split long fragments), `merge_duplicates` (merge identical content), `semantic_dedup` (merge fragments that mean the same), `compress_old_fragments` (group old fragments, off by default) |
| Enrichment | `embeddings_backfill` (missing embeddings), `retro_link` (link isolated fragments), `utility_score_update` (utility score), `requeue_high_ema` (rate often-used low-rated fragments again), `promote_anchors` (anchor promotion) |
| Consistency | `detect_contradictions` (contradictions), `detect_supersessions` (replacements), `build_digests` (digests), `session_lessons` (lesson proposals, off by default) |
| Housekeeping | `process_pending_contradictions` (postponed contradictions), `feedback_report`, `feedback_calibration` (adjust scores from feedback), `prune_keyword_indexes` (Redis index), `collect_stale_fragments` (old fragments to verify), `purge_stale_reflections` (old reflections), `gc_search_events`, `gc_consolidation_changes`, `gc_use_events` (old records), `daily_metrics` (daily metrics), `lesson_probe` (lesson check) |

If a stage fails, the next one still runs. One LLM error early on must not stop expiry and index cleanup. The time and result of each stage are in `stages` in the response.

One part of the order must not change. The half-life of importance reads the activation value (EMA), so `ema_decay` has to run before `importance_decay`.

If the cycle is requested twice at the same time in one process, the second request waits for the first. `queued` and `queueWaitMs` in the response show whether it waited and for how long.

### When the automatic run is skipped

Running all 32 stages with nothing to do wastes LLM calls and database load. The automatic run therefore starts only if at least one of these is true (`MEMENTO_CONSOLIDATE_GATE_MODE`, `any` by default).

- A case has 5 or more unresolved fragments
- 20 or more `related` links were created in the last 6 hours
- 30 or more fragments are new since the last run

`all` requires all of them, and `off` always runs. If the check itself fails, the cycle runs. See the outcome in `memento_consolidate_gate_allowed_total`, `memento_consolidate_gate_blocked_total`, and the admin API `/stats`.

### Tier moves

`ttl_transition` changes the tier of fragments (`FragmentGC.js`).

| Condition | New tier | Reason |
|-|-|-|
| `preference` | `permanent` | The user's preferences stay valid for a long time |
| 5 or more live links | `permanent` | The fragment joins many others, and deleting it would break the graph |
| Importance 0.8 or more and quality confirmed | `permanent` | An unrated fragment must be an anchor or have importance 0.9 or more |
| `warm` with importance below 0.3 or not read for 30 days | `cold` | |
| `permanent` with importance below 0.5 and not read for 180 days | `cold` | Anchors and `preference` are left out. A fragment promoted once should not stay forever |

Anchor promotion (`promote_anchors`) changes the anchor flag, not the tier. It applies to fragments read 10 times or more with importance 0.8 or more, and `MEMENTO_AUTO_PROMOTE_ANCHORS` turns it on or off (the current value is in `mcp_anchor_auto_promotion_enabled`).

A fragment that failed the quality rating (`quality_verified=false`) is not promoted even if its importance is high. A fragment that could not be rated must stay NULL, not `false`. If it were set to `false`, memory stored while the LLM was down could never be promoted.

### Activation and importance decay

The activation value `ema_activation` shows how recently and how often a fragment was read. Each read sets it to `0.3 × (seconds since last access)^-0.5 + 0.7 × previous value`. This follows the ACT-R model, in which human memory fades as a power of time. The factor 0.3 keeps a single access from making the value jump. After 60 days without a read it becomes 0, and between 30 and 60 days it is halved once.

Importance decays with a half-life that depends on the type (`decay.js`).

| Type | Half-life | Reason |
|-|-|-|
| `procedure` | 30 days | Commands and steps go out of date quickly when the environment changes |
| `error` | 45 days | |
| `fact`, `episode` | 60 days | |
| `decision`, `relation` | 90 days | The reason for a decision stays valid for a long time |
| `preference` | 120 days | |

High activation makes the half-life up to twice as long. Importance never goes below 0.05, and anchors and `permanent` fragments do not decay. Only the time since the last decay (`last_decay_at`) counts, so running the cycle several times a day gives the same result.

### Expiry

A fragment is deleted if it is older than 7 days, is not an anchor, not `permanent`, not in the trash, and matches one of these.

| Target | Condition |
|-|-|
| Any type | Utility score below 0.15 and not read for 60 days |
| Any type | Importance below 0.1, 90 days since creation and since the last read, fewer than 2 links |
| `fact`, `decision` | Importance below 0.2, never read, no links, 30 days old |
| Resolved `error` | Importance below 0.3, 30 days old |
| Fragment without a type | Importance below 0.2 |

One cycle deletes up to 4000 fragments (`MEMENTO_GC_MAX_DELETE_PER_CYCLE`) within 60 seconds (`MEMENTO_GC_TIME_BUDGET_MS`). Deleting everything at once would make users wait for row locks, so it works in groups of 100, and a group that cannot get its locks within 3 seconds waits for the next cycle. `memento_gc_backlog` shows the remaining candidates. Raise the limit if this number keeps growing.

You can also set a retention period per key or workspace (`key_retention_policies`). `retention_expire` handles that expiry.

### Retention mode

Set the retention mode to `manual` if you do not want automatic cleanup (`RetentionGuard.js`). If any of the global setting (`MEMENTO_RETENTION_MODE`, `MEMENTO_RETENTION_AUTO_AFTER`), the key, or the workspace is `manual`, that scope is `manual`.

| Mode | Behavior |
|-|-|
| `auto` (default) | All stages run |
| `manual` | Splitting, merging, compression, automatic expiry, and reflection cleanup are skipped. Decay, promotion, `forget`, and retention periods set by an admin still apply |

Skipped stages are counted in `memento_lifecycle_skipped_total{stage,reason}`. Pieces that belong to a live `part_of` group are not expired, demoted, or compressed even in `auto` (`MEMENTO_RETENTION_PROTECT_PART_OF`), because the group cannot be read as a whole when one piece is missing.

A new stage that closes or deletes fragments must include `lifecycleGuardSql` and `partOfGuardSql` in its conditions.

### Semantic dedup

`semantic_dedup` compares vectors of fragments with the same topic, workspace, and key and merges the ones that mean the same (`SemanticDedup.js`). The threshold is the larger of cosine 0.92 and the top 1% similarity of random pairs of fragments in that key. With some models even unrelated texts score above 0.9, so a fixed value alone is not safe.

"Port 8080" and "port 9090" have almost the same vector but are different facts. So the stage checks that numbers, paths, versions, and identifiers also appear in the fragment that stays, and does not merge if any is missing (`consolidate-gate.js`). Anchors are never merged. After a merge the newer fragment stays, and the other one is closed instead of deleted.

A group that had nothing to merge last time is not compared again until its content changes (`MEMENTO_DEDUP_SKIP_UNCHANGED`). `DEDUP_TIME_BUDGET_MS` limits the time (20 minutes by default).

### Splitting long fragments

Fragments over 300 characters that came from an import or an earlier setting are split into 2 to 8 short ones by the LLM, up to 10 per cycle. The original stays as it is if the result has one of these problems (`split-gate.js`).

- A file name, path, code name, or number does not appear in any of the new fragments.
- It is unclear what a sentence is about, because the subject is missing or it starts with a pronoun.
- It contains a claim or guess that was not in the original.

A failed fragment is tried again after 24 hours, and the wait grows to 3 and 7 times that after repeated failures. `memento_consolidate_split_skipped_total` and `memento_consolidate_split_step_failed_total` count the skip reasons and failed steps. The original is closed, not deleted, so the split can be undone.

### Digests, lessons, and daily metrics

`build_digests` (`MEMENTO_DIGEST`) puts digests into `fragment_digest` by collecting one line per source, without an LLM. There is a timeline per topic and a list of user preferences. A question like "What happened in this project" cannot be answered from the top few search results. When any source is closed, the digest is deleted and built again.

`session_lessons` (`MEMENTO_SESSION_LESSONS`, off by default) uses the LLM to find lessons in finished cases that could help with other work. Proposals are always stored as pending, and a person has to approve them before they go into context.

Search events are deleted after 30 days, so `daily_metrics` saves ratios per key in `memory_daily_metrics` once a day. Query this table to see over a long period whether memory is really used.

| Name | Ratio |
|-|-|
| `observed_use_rate` | Fragments returned by `recall` that were used that day |
| `feedback_report_rate` | Searches that received `tool_feedback` |
| `lesson_return_rate` | Searches that returned at least one lesson |
| `lesson_helped_rate` | Applied lessons that helped |
| `unused_30d_rate` | Fragments never used within 30 days of creation |

`lesson_probe` checks once a day whether lessons come up in their own situation and saves the result in the same table as `lesson_probe`. It lists lessons that are not in the top 5 for their own cue, lessons with a similar procedure elsewhere, and lessons reported as "not applicable" two or more times.

### Rollback

When the cleanup cycle changes or closes a fragment, it saves the previous values in `consolidation_changes` (`ChangeLog.js`). The admin console or `POST /v1/internal/model/nothing/consolidation/cycles/:id/rollback` undoes a whole cycle.

The record must be written in the same SQL statement as the change. If they were separate and the process died in between, there would be a change that cannot be undone. Use `closeWithLogSql` to close fragments in a cleanup stage. Fragments that were deleted for good cannot be restored.

## Data model

All tables are in the `agent_memory` schema. On a new installation `lib/memory/memory-schema.sql` creates the base tables and the SQL in `lib/memory/migrations/` adds the rest. See these two for the full list of columns.

### Memory

| Table | Contents |
|-|-|
| `fragments` | Fragments. Columns are described below |
| `fragment_links` | Relations between fragments. `relation_type`, `weight`, `producer` (what created it), `deleted_at` (removed links), `quarantine_state` |
| `fragment_versions` | Content before each `amend` |
| `fragment_lineage` | Relation between a derived fragment and its source (`split`, `lesson`) |
| `fragment_evidence`, `case_events`, `case_event_edges` | Case events, relations between events, fragments that support an event |
| `fragment_segment`, `fragment_synthetic_query` | Segment embeddings, search questions and their vectors |
| `fragment_digest` | Digests built by rules |
| `fragment_claims` | Claims taken from content (subject, predicate, positive or negative) |
| `fragment_trash` | Trash and fragments on hold |
| `morpheme_dict` | Morphemes and their vectors |
| `idempotency_records` | Responses kept for idempotency keys |

### Signals and cleanup

| Table | Contents |
|-|-|
| `search_events` | For each search: number of candidates, chosen fragments, time per layer. The question itself is not there |
| `tool_feedback`, `tool_feedback_fragments`, `task_feedback` | Ratings of tool results and task results |
| `fragment_use_events` | Times an agent pointed to a fragment as used |
| `lesson_outcomes` | Results of applying a lesson |
| `search_param_thresholds` | Learned similarity cutoffs |
| `consolidation_changes` | What the cleanup cycle changed. Used for rollback |
| `link_reconsolidations` | History of link weight changes |
| `conflict_resolutions` | Contradictions settled by a person |
| `memory_daily_metrics`, `usage_daily_counts` | Daily metrics and usage per feature |
| `embedding_profile`, `embedding_rebuilds` | Current embedding model and progress of a model change |

### Access and operations

| Table | Contents |
|-|-|
| `api_keys`, `api_key_secrets`, `api_key_usage` | Key settings, secret hashes (two during rotation), daily usage |
| `api_key_groups`, `api_key_group_members` | Key groups, member permissions and shared workspaces |
| `key_retention_policies`, `key_workspace_aliases` | Retention policies, workspace aliases |
| `admin_users`, `admin_sessions`, `admin_role_bindings`, `admin_recovery_codes`, `admin_identities` | Admin accounts, login sessions, roles, recovery codes, linked sign-in methods |
| `admin_audit_events` | Hash chain of audit records |
| `admin_jobs`, `admin_job_items` | Bulk jobs from the admin console and the result per item |
| `memory_review_decisions` | Review decisions |
| `import_jobs`, `import_job_batches` | Imports that can be resumed |
| `server_settings`, `server_setting_revisions`, `server_instances`, `settings_attention_acks` | Settings changed in the admin console, their history, running servers, acknowledged notices |
| `outbox_events` | Events to process later |
| `oauth_clients` | Registered OAuth clients |

### Key columns of `fragments`

| Column | Meaning |
|-|-|
| `id` | A string that starts with `frag-`. The type is TEXT, so pass it as `::text[]` in SQL. Casting to `::uuid` fails |
| `content`, `content_hash` | Content and the hash used to detect duplicates |
| `topic`, `keywords`, `content_tokens` | Topic, keyword array, word index over the content (`tsvector`) |
| `type`, `importance`, `ttl_tier`, `is_anchor` | Type, importance (0 to 1), retention tier, anchor flag |
| `key_id`, `workspace`, `agent_id` | Units of isolation. A NULL `key_id` is the master key, a NULL `workspace` is global |
| `valid_from`, `valid_to`, `superseded_by` | Validity period and the fragment that replaced it. A fragment with `valid_to` is closed and does not appear in search |
| `created_at`, `mention_time`, `event_time`, `event_time_end`, `event_time_precision` | When it was stored, when it was said, when the event happened |
| `access_count`, `accessed_at`, `ema_activation`, `utility_score`, `quality_verified` | Usage and quality |
| `assertion_status` | `observed`, `inferred`, `verified`, `rejected` |
| `case_id`, `session_id`, `goal`, `phase`, `resolution_status`, `outcome` | Case and state of the work |
| `origin`, `trust_tier`, `review_state`, `support_state` | Origin, trust tier, review state, support state |
| `affect` | Emotion mark set when storing |
| `embedding`, `morpheme_indexed` | Content vector, whether morphemes are registered |

There are three times because people ask about different things. "Memory stored last week" needs `created_at`, and "the outage in March" needs `event_time`. Decay and expiry use only the time recorded by the server, and deciding which of two statements is newer uses the time they were said (`WorldTime.js`).

### Indexes

- The vector index is HNSW (`m=16`, `ef_construction=128`). Searches set `hnsw.ef_search` to 80 and `hnsw.iterative_scan=relaxed_order`, which keeps looking to make up for rows removed by the key condition.
- Models with more than 2000 dimensions are stored as `halfvec`, because pgvector can build an HNSW index on `vector` only up to 2000 dimensions.
- `keywords` and `content_tokens` use GIN indexes.

Columns that change often, such as the access count, are not indexed. Changing an indexed column prevents HOT updates in PostgreSQL, so the table would bloat quickly from reads alone.

### Migrations

`npm run migrate` runs the files in number order and records them in `schema_migrations`. Each file is one transaction, so a file that fails halfway leaves nothing behind. If a separate account changes the tables, `MEMENTO_DB_OWNER_URL` is used to connect. [operations/online-migration.md](operations/online-migration.md) (Korean) shows how to reduce locking on large tables.

The server starts even when migrations are missing. Code that uses a new column or table must also define what to do without it.

### Row-level security

`fragments` and its derived tables have row-level security (RLS) policies. The policies read `app.current_key_id`, `app.current_key_ids`, and `app.current_agent_id`, which are set in the transaction, and hide the rows of other keys.

PostgreSQL does not apply RLS to the table owner. So the place that isolates data depends on the installation.

| Database account | Where isolation happens |
|-|-|
| Table owner (default installation) | Conditions in the query (`lib/memory/keyScope.js`) |
| Read-write account (`memento_app`) | Both the query conditions and the database policy |

[operations/row-level-security.md](operations/row-level-security.md) (Korean) explains how to split the accounts and check that the policy is on.

In an installation with split accounts, a query that does not state its scope sees no rows. It returns an empty result instead of an error, so this is easy to miss. Follow these rules.

- Use `queryWithAgentVector` for queries that use vectors or need a transaction.
- Use `queryScoped(db, sql, params, subject)` for queries sent directly to the pool.
- `withSessionRowAuthorization` sets the permissions for a whole request. Work outside a request states whose permissions it uses with `ROW_SUBJECT`.
- In a new policy, wrap settings as `(SELECT current_setting(...))`. Without the wrapper PostgreSQL evaluates them for every row and searches get slow.

## Sessions, authentication, and isolation

### Credentials

The server looks for a credential in this order (`lib/auth.js`).

1. The `memento-access-key` header
2. `Authorization: Bearer`, compared with the master key, OAuth tokens, and API keys in that order
3. `params.accessKey` in the `initialize` body

Only `isMaster` in the authentication result decides whether the caller is the master. Do not treat an empty `keyId` as the master. `keyId` is also empty on a server without authentication and for a token that is not bound to a key.

A refusal is recorded with one of these reasons: `key_expired`, `key_revoked`, `key_rotated`, `invalid_key`, `cidr_denied` (outside the IP range set for the key), `store_unavailable` (the key store could not be read), `oauth_nonapikey_denied` (a token not bound to a key). `memento_auth_denied_total` counts them.

Only hashes of API keys are stored. After a rotation both the old and the new secret work for a grace period (`api_key_secrets`), and then the old one is refused.

### Sessions

| Item | Value |
|-|-|
| Lifetime | 30 days from the last request (`SESSION_TTL_MINUTES`) |
| Stored in | Process memory and Redis |
| Expiry cleanup | Every 5 minutes |
| Protocol versions | `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` |

A client keeps sending its session ID after the server restarts. Many connectors stop instead of initializing again when they get a 404. The server therefore restores the session in this order (`mcp_session_recovery_total{result}`).

1. Look in memory.
2. Restore from Redis.
3. If the request has a valid credential, create a new session with the same ID.

These rules apply to recovery.

- An ID that is not in the format the server issues (UUID) is not restored (`MEMENTO_SESSION_ID_POLICY`). If clients could choose IDs, some would be easy for others to guess.
- If the owner of the credential differs from the owner of the original session, the request is refused with 403.
- If the session cannot be restored, the server returns 404 and counts it in `mcp_session_404_total`. The client starts again with `initialize`.
- A session that was closed but could not be removed from Redis is not restored until its lifetime ends.
- Failing to read the key store is different from a wrong key. With `MEMENTO_AUTH_STORE_UNAVAILABLE_STATUS=503`, a failed read returns 503 with `Retry-After`.

Some connectors drop the session header and send `initialize` on every request. The same token gets its existing session, so sessions do not grow without end. A different `X-Memento-Workspace` gets a separate session. The token itself is not stored, and only its hash is compared.

An unsupported protocol version is refused with 400 and counted in `mcp_protocol_version_rejected_total{version}`. If the version in the header differs from the session, the session follows the header (`mcp_protocol_version_reanchored_total{from,to}`). Version strings that were not checked never go into sessions, Redis, or metric labels. `mcp_protocol_version_negotiations_total` counts the versions first agreed on, and `memento_modern_protocol_attempts_total` counts requests in a newer style that is not supported yet.

### What is checked again on every request

Knowing a session ID must not be enough to read someone else's memory. So the credential is checked on every request even when there is a session (`session-credential.js`, `MEMENTO_SESSION_CREDENTIAL_CHECK`). A missing or invalid credential gives 401, and one that belongs to someone else gives 403.

Revoking a key or changing its permissions must also affect open sessions. The key state is read again every 30 seconds (`MEMENTO_SESSION_KEY_RECHECK_MS`), and changes made through the admin API reach every process at once through the Redis channel `memento-mcp:key-invalidate`. If you add code that caches key state, register it in `lib/keys/invalidation.js` too.

### Browser requests

| Check | Default | What it stops |
|-|-|-|
| Origin (`MCP_STRICT_ORIGIN`) | On. Passes when there is no Origin, it is loopback, or it is on the allow list | DNS rebinding, where a web page calls the user's local server. Refusals are in `mcp_origin_rejected_total{origin}` |
| CORS (`MEMENTO_CORS_MODE`) | `allowlist` | Sites that are not allowed reading the response. Refusals are in `memento_cors_denied_total{reason}` |

Put allowed origins in `ALLOWED_ORIGINS` and `OAUTH_TRUSTED_ORIGINS`.

### Rate limits

Requests are counted per key, or per IP when there is no key. `initialize` is limited by IP before authentication. Authentication itself reads the database, so if the limit came later, a flood of wrong keys would tie up the database.

| Metric | What it counts |
|-|-|
| `mcp_initialize_ip_rate_limited_total` | `initialize` calls stopped before authentication |
| `mcp_sse_rate_limited_total` | SSE connections that were stopped |
| `mcp_quota_cache_pass_total` | Writes that passed the fragment limit without a lock |

### OAuth

An OAuth token stands in for an API key. A token that is not bound to a key works only on a server without authentication, because there would be no way to tell whose memory it is (`mcp_oauth_nonapikey_rejected_total`).

There are two ways to bind it to a key.

- Send the API key as `client_secret` in the `/token` request.
- Create an OAuth client attached to the key in the admin console. Its name must be `apikey:<uuid>`, and the end of the `client_id` set by the server must match the key (`mcp_oauth_bound_client_authenticated_total`).

These rules apply (`lib/oauth.js`).

| Rule | Reason |
|-|-|
| A raw API key is not accepted as `client_id` | `client_id` ends up in URLs, logs, and token records |
| Only PKCE `S256` is accepted | With `plain`, whoever intercepts the authorization code can use it |
| An authorization code works once, within 10 minutes | A leaked code is usable only for a short time |
| A `resource` that is not this server is refused | A token for another server must not work here |
| Rotating a key refuses its old tokens | If the key was rotated because of a leak, the old tokens must stop too |
| An access token gets a longer lifetime each time it is used. The default is 30 days, like sessions, and 60 days for refresh tokens | A connector in regular use does not have to sign in again |
| Redirects go only to loopback, `OAUTH_TRUSTED_ORIGINS`, and `OAUTH_ALLOWED_REDIRECT_URIS` | Keeps the authorization code from reaching another site |

If an unregistered client asks for authorization with a redirect address that is not trusted, the request is refused instead of registering the client (`mcp_oauth_auto_register_blocked_total`). `MCP_ALLOW_AUTO_DCR_REGISTER` turns registration on. If `client_id` is an https address, the server reads the client document (CIMD) at that address. To keep this from becoming a way to read internal addresses, private and loopback addresses and redirects are refused, with limits of 64 KB and 5 seconds (`oauth-client-metadata.js`).

### Tool permissions

The permissions are `read`, `write`, `admin`, and `trusted_origin`, which marks the origin as trusted. A tool missing from `TOOL_PERMISSIONS` in `lib/rbac.js` cannot be called even with the master key. This prevents a new tool from being open to everyone because its permission was forgotten. Refusals are in `memento_rbac_denied_total{tool,reason}`.

A session mode shortens what `tools/list` shows (`lib/memory/modes/*.json`). It only hides tools; tool permissions are what block a call. It is taken from the `X-Memento-Mode` header, then `params.mode` in `initialize`, then `default_mode` of the key.

| Mode | Hidden tools |
|-|-|
| `recall-only` | Storing, changing, deleting, linking, `reflect`, `memory_consolidate` |
| `write-only` | `recall`, `context`, history and graph lookups, statistics |
| `audit` | Storing, changing, deleting, linking, `reflect`. Master only |
| `onboarding` | None. Only the guidance text changes |

### Units of isolation

| Unit | What can be read |
|-|-|
| Key | Fragments of the key itself. In a group, also those of members who allow it. The master key reads everything |
| workspace | The given workspace and global fragments. `allWorkspaces` covers everything the key can see |
| agent | Only `default` when none is given, otherwise that agent and `default` |

All three are applied as SQL conditions. If a query that reads or changes fragments misses the condition from `lib/memory/keyScope.js`, another user's memory leaks. Do not filter in code after fetching the rows, because counts, ranks, and page numbers would reveal that another key exists.

An attempt to change a fragment out of scope gets "not found". "Permission denied" would confirm that the ID exists. `memento_tenant_isolation_blocked_total{component}` counts the attempts. If it is not 0, check for code that passes the wrong scope.

The workspace comes from the request argument, then the session, then the default of the key. A write with none of them is refused (`MEMENTO_MISSING_WORKSPACE`). If it were quietly stored as global, a fact of one project would appear in every project. Reading or writing outside the workspaces allowed for the key is refused with `-32001` (`memento_workspace_read_authz_total`).

`system` and `admin` are agent names that see everything under the database policy, so clients cannot use them (`MEMENTO_RESERVED_AGENT_IDS`). Older sessions not bound to an agent are allowed only with `MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE` and counted in `mcp_legacy_unbound_agent_scope_total`.

### Key groups

A group lets several keys share memory. Each member has permissions (`lib/memory/groupGrants.js`).

| Permission | Meaning |
|-|-|
| `read` | Read shared fragments of other members |
| `share` | Show your fragments to other members. You can choose up to 64 workspaces to share |
| `link` | Create links to fragments of other members |
| `amend`, `forget` | Change or delete fragments of other members |

The default is `read`, `share`, and `link`. To read, you need `read` and the other member needs `share` in the same group. With several groups, each group is judged separately and the results are combined. Mixing `read` from one group with `share` from another would create sharing that nobody allowed.

Fragments of other members get 0.9 times the search score. If the group has a fragment limit, the total of all members counts.

## LLM and embedding layer

### Provider chain

The LLM is always called through `lib/llm/index.js`. It tries `LLM_PRIMARY` (`gemini-cli` by default) first and moves on through `LLM_FALLBACKS` in order when a call fails. Provider names and settings are in [operations/llm-providers.md](operations/llm-providers.md) (Korean).

| Mechanism | Behavior | Reason |
|-|-|-|
| Circuit breaker | Skips a provider for 1 minute after 5 failures within 1 minute, or for 1 hour after an authentication error | Requests do not pile up timeouts waiting for a dead provider |
| Wait after 429 | The longer of the time given by the server and 0.5 to 2 seconds (up to 60 seconds) | |
| Concurrency limit | Separate for each provider. 16 for Ollama, 1 for CLIs | A CLI starts a process for every call, and many at once run out of memory |
| Wait limit | Moves on to the next provider if there is no slot within 30 seconds | |
| Token budget | No calls over `LLM_TOKEN_BUDGET_INPUT` or `LLM_TOKEN_BUDGET_OUTPUT` | The cleanup cycle cannot spend everything at once |

The circuit state is kept in Redis so that processes share it. If Redis is unavailable, no provider is treated as blocked.

To add a provider, create a file in `providers/` and add it to both `registry.js` and `provider-names.js`. The server does not start if the two lists differ. The settings check reads only the name list and calls read the registry, so a mismatch would pass the check and then fail at call time.

### Egress gate

Memory content must not reach an outside service without permission. Every LLM call goes through `EgressGate.js`.

1. Secrets and personal data in the content are masked.
2. The calling stage and the policy of the key decide which providers may receive it.
3. Before content is sent outside, the audit event `audit.llm.egress` is written to the outbox. If it cannot be written, nothing is sent.

Contradiction checks (`contradiction`), automatic reflection (`auto_reflect`), quality rating (`evaluate`), splitting (`split`), synthetic queries (`synthetic_query`), and morphemes (`morpheme`) may use every configured provider. Any stage that is not registered uses local providers only. If you forget to register a new stage that calls the LLM, content still does not leave the server. CLI providers run on this server but send content to an outside service, so they count as external.

A policy on a key (`api_keys.egress_policy`) can allow only local providers, only approved providers, or only certain workspaces. If no provider is left, only that stage is skipped. `memento_llm_egress_calls_total`, `memento_llm_egress_bytes_total`, `memento_llm_egress_masked_total`, and `memento_llm_egress_skipped_total` show calls, bytes, masked items, and skips. With `MEMENTO_OUTBOX=off` content is sent without an audit record and the result is counted as `sent_unaudited`.

### Content embeddings

Storing does not wait for the embedding. The fragment is stored first, and `EmbeddingWorker` takes 32 at a time from the queue every 5 seconds. If the embedding API is down, storing still works and keyword search finds the new fragments.

- One API call holds up to 200 items or 256 KB. Sending items one by one spends most of the time on round trips, and a batch that is too big is refused as a whole.
- A failed call is tried three times, 2 seconds apart.
- If one item makes the provider refuse the batch, its position is read from the error message, that fragment moves to `queue:<queue name>:dead`, and the rest is sent again. If the position cannot be read, items are sent one by one.
- On saving, `content_hash` must still equal the value from when it was queued. If the content changed in the meantime, the old vector is not used.
- The backfill that runs every 5 minutes fills in fragments that fell out of the queue.

Vectors are made from the content only, without the topic and keywords. Code blocks are shortened to `[CODE]`. Storing and searching must prepare text with the same function (`prepareTextForEmbedding`), so that they share the cache and similarity is comparable.

Embeddings are cached (`EmbeddingCache.js`): 512 entries in process memory (`MEMENTO_EMBEDDING_MEMORY_CACHE_SIZE`), then Redis. The cache key includes the provider, model, dimension, and address, so old vectors do not come back after a model change. At most 6 embedding calls run at once (`EMBEDDING_CONCURRENCY`), and a call that waits more than 3 seconds gives up (`mcp_embedding_semaphore_wait_exceeded_total`). If this happens during a search, the keyword results are used.

With some models even unrelated texts have high similarity. When you write code that compares similarity with a threshold, use the lower bound of the model and the one sampled from the key instead of a fixed number (`pairFloor`, `SimilarityFloor.js`).

### Changing the model

Vectors from different models cannot be compared, so changing the model means creating every stored vector again. When you change it in the admin console, the server keeps searching with the old vectors while it fills spare columns with new ones. When they are complete, an operator applies the change and the columns are swapped (`embedding/rebuild.js`).

The states are `running` (being created), `ready` (waiting to be applied), `swapped` (applied), `paused`, and `cancelled`. If the server cannot start with the new settings, it goes back to the previous columns. The steps are in [embedding.en.md](embedding.en.md).

### Morphological analysis

In Korean, particles attach to words, so the same word often does not match as is. To find "서버를" and "서버가" with "서버" (server), the text has to be split into morphemes. The default is the analyzer in the server (`MEMENTO_MORPHEME_TOKENIZER=local`), which also splits Japanese and Chinese. If the analyzer cannot be loaded, text is split by spaces and rules, and search keeps working.

The vector of each morpheme is created once and kept in `morpheme_dict`. New ones are embedded in batches of up to 200 or 256 KB, and one by one if a batch fails. The search widens to similar morphemes only when word search finds fewer than 5 results.

### Synthetic queries and segment embeddings

Both are off by default.

| Feature | What it does | Cost when on |
|-|-|-|
| Synthetic queries (`MEMENTO_SYNTHETIC_QUERY_ENABLED`) | Writes 2 or 3 questions that an `error`, `procedure`, or `decision` with importance 0.8 or more would answer, and also searches their vectors. Questions and answers use different words, so the content vector alone sometimes misses | 1 LLM call and 2 to 3 embeddings per fragment |
| Segment embeddings (`MEMENTO_SEGMENT_EMBEDDING_ENABLED`) | Splits content of 400 characters or more into pieces of 300 that overlap by 150 and embeds them. If the answer is in one part of a long text, the vector of the whole text hides it | Several embeddings per long fragment |

When `amend` changes the content, the old rows in both tables are deleted in the same transaction. Otherwise the fragment would be found by content it no longer has.

### Built-in models and NLI

The NLI model decides whether two sentences contradict each other or one contains the other. It is cheaper and faster than an LLM, so it comes first in contradiction detection. With `NLI_SERVICE_URL` an external service is called. Otherwise a built-in model of about 280 MB is downloaded.

Running a built-in model blocks the event loop. With `MEMENTO_MODEL_WORKER=on`, NLI, embedding, and reranking each run in their own thread so that other requests do not wait. Each thread uses extra memory.

## Evidence, contradictions, and the symbolic layer

Vector search finds similar memory, but it does not know whether that memory is still true. The modules in this section build relations between fragments and pick out memory that is wrong or outdated.

### Automatic links

When an embedding is ready, `GraphLinker.js` links the fragment to its 3 most similar ones with the same topic and key as `related`. The threshold is the larger of 0.7 and the top 1% similarity of random pairs in that key. If the workspaces differ, one of the two must be global. If both are `error` and one is resolved, the link is `resolved_by`.

Similarity alone never creates `superseded_by`. It cannot tell which of two similar facts is right, and a fragment closed by mistake disappears from search. Only when similarity is 0.95 or more and the content is also identical is the new fragment closed as a duplicate.

Each automatic link records what created it in `producer`. The `linked` preview shows only `related` links that a person or agent made directly. Showing links made from similarity would suggest that the relation had been confirmed.

A link the user removed with `unlink` is not brought back by automatic linking. If a pair already has a relation, it changes only to a stronger one (from weak to strong: `related`, `part_of`, `caused_by` and `resolved_by`, `contradicts`, `superseded_by`).

### Link weights

The weight of a link changes with use (`ReconsolidationEngine.js`). Changes from feedback need `ENABLE_RECONSOLIDATION`.

| Action | Weight | When |
|-|-|-|
| `reinforce` | +0.2 | Links of fragments marked useful in `tool_feedback` |
| `decay` | -0.15 | Links of fragments marked irrelevant. At most once a minute per link |
| `quarantine` | -0.3 | `related` and `temporal` links between two fragments found to contradict each other when stored |
| `restore` | +0.3 | When a quarantine is lifted |

A weight can keep growing, so it is flattened with `tanh` before it goes into a search score. No single link can dominate the ranking. The history of changes is in `link_reconsolidations`.

Graph search multiplies the score by relation: 1.5 for `caused_by` and `resolved_by`, 1.0 for `related` and `part_of`, 0.5 for `co_retrieved`, and 0.3 for `contradicts` and `superseded_by`. A cause and its fix are useful together, and there is little reason to put a fact that was already overturned near the top.

With `ENABLE_SPREADING_ACTIVATION`, the activation of 10 fragments that match words in `contextText`, and of 10 linked neighbors, goes up by 0.1. Memory about the current subject then ranks higher in the next search.

### Contradiction detection

`detect_contradictions` takes 20 fragments stored since the last cycle and compares each with similar ones of the same topic and key (similarity above 0.85, up to 3) (`ContradictionDetector.js`).

1. If the NLI model is certain, its result is used.
2. If it is unclear, the LLM is asked. The order in which the two sentences are shown varies by pair. With a fixed order, a habit of choosing the first one would affect the result.
3. If no LLM is available and similarity is above 0.92, the pair goes on a waiting list and is asked again in the next cycle. A pair is asked at most three times.

When two fragments contradict each other, the one said later stays. The time it was said (`mention_time`) is used if known, otherwise the time it was stored. An old conversation imported today must not close a current fact.

The losing fragment is closed, not deleted. Its importance is halved and it is linked with `superseded_by`. The `contradicts` link is created last. If it came first and closing failed, the pair would look handled and would not be found again.

These fragments are not closed automatically.

- Anchors. Only a `contradicts` link is created, and a person decides
- Fragments in a scope with retention mode `manual`
- Fragments pending review, and pairs with different keys

People settle contradictions in the list in the admin console, and their decisions are kept in `conflict_resolutions`. When `recall` returns fragments with an unsettled contradiction, `_meta.hints` contains `contradiction_pending`.

`detect_supersessions` handles cases that are not contradictions but where new content replaces old content ("We use Redis 6", "Upgraded to Redis 7"). It asks the LLM about up to 10 pairs per cycle with similarity from 0.7 to 0.85.

### Lineage and support state

Split fragments and lessons come from a source. If the source turns out to be wrong and the derived fragment stays as it is, the wrong memory keeps being used in another form. So the source is recorded in `fragment_lineage`, and `support_state` of the derived fragment changes when the source is withdrawn (`Lineage.js`).

| What happened to the source | State of the derived fragment |
|-|-|
| `forget`, `assertionStatus=rejected`, replaced with `supersedes` | `revoked` |
| Content changed with `amend` | `stale` |
| The source is gone | `parent_missing` |
| Splitting, duplicate merge, compression, expiry | No change |

When the cleanup cycle closes a source, the user has not denied its content, so nothing is passed on. `revoked` and `stale` fragments are left out of `context`, and `recall` returns them with their state. A weaker state does not overwrite a stronger one, and the change goes only one level down.

### Lessons and use signals

For each lesson from `reflect`, the server also records whether it helped the next time it was used (`LessonOutcomes.js`). The outcome is `helped`, `failed`, or `not_applicable`, and the confidence is `(1 + helped) / (2 + helped + failed)`. One or two outcomes do not push it to 0 or 1.

If a lesson failed more often than it helped, in two or more different sessions, it counts as `contested` and is left out of `context`. A mistake in one session does not discard a lesson.

`fragment_use_events` records only the times an agent pointed to a fragment directly (`UseEvents.js`). Appearing in search results does not count.

| Signal | When |
|-|-|
| `feedback_relevant` | Marked useful in `tool_feedback` |
| `verified` | `assertionStatus` changed to `verified` |
| `lesson_applied` | Reported as an applied lesson |
| `link_explicit` | A link created directly |
| `evidence_cited` | Used as evidence in a case |

With `MEMENTO_CASE_BACKPROP_ENABLED`, when a case passes or fails verification, the importance of the fragments used as evidence goes up by up to 0.15 or down by up to 0.10, in proportion to the confidence of the evidence (`CaseRewardBackprop.js`). Fragments that are only in the same case do not change, because nobody can tell whether they contributed to the result.

`MemoryEvaluator` uses the LLM to rate the value of stored `decision`, `preference`, and `relation` fragments. `fact`, `procedure`, `error`, and `episode` are not rated. When the queue exceeds 100, the rest is set aside and processed when there is time.

### Symbolic layer

`lib/symbolic/` contains modules that decide by rules, without an LLM. They always give the same answer to the same input and also give the reason. All switches are off by default, and `MEMENTO_SYMBOLIC_ENABLED` turns on the whole layer. Each variable is described in [configuration.en.md](configuration.en.md).

| Module | What it does | Switch |
|-|-|-|
| `PolicyRules.js` | Checks that a case has a resolution status and that a workspace is set | `MEMENTO_SYMBOLIC_POLICY_RULES` |
| `ClaimExtractor.js` | Takes subject, predicate, and positive or negative from content and stores them in `fragment_claims` | `MEMENTO_SYMBOLIC_CLAIM_EXTRACTION` |
| `ClaimConflictDetector.js` | Reports when the same claim exists as positive and negative | `MEMENTO_SYMBOLIC_POLARITY_CONFLICT` |
| `LinkIntegrityChecker.js` | Reports a cycle in relations that have a direction | `MEMENTO_SYMBOLIC_LINK_CHECK` |
| `CbrEligibility.js` | Leaves other keys, quarantined fragments, and unfinished cases out of case search | `MEMENTO_SYMBOLIC_CBR_FILTER` |
| `ExplanationBuilder.js` | Adds up to 3 reasons why a fragment came up | `MEMENTO_SYMBOLIC_EXPLAIN` |
| `rules/v1/proactive-gate.js` | Blocks automatic links at store time for a contradiction, a quarantine, another case, or another workspace | `MEMENTO_SYMBOLIC_PROACTIVE_GATE` |

`MEMENTO_SYMBOLIC_SHADOW` only records the search time as `op=shadow_recall`. It does not weaken the decisions of the other switches.

The reasons in results are `direct_keyword_match`, `semantic_similarity`, `graph_neighbor_1hop`, `temporal_proximity`, `case_cohort_member`, and `recent_activity_ema`.

There are two rules to keep.

- Rules only report by default. They block only when `symbolic_hard_gate` is on for the key. If a rule check fails with an error, the operation goes through.
- Do not add rules that guess quality from words in the content. To get rid of a warning like "no reason given", an agent may rewrite good content and lose facts. Make rules only for what can be checked by value.

| Metric | Meaning |
|-|-|
| `memento_symbolic_warning_total{rule,severity}` | Warnings per rule |
| `memento_symbolic_gate_blocked_total{phase,reason}` | Number of blocks and their reasons. `phase` is `policy` (hard gate of the key), `proactive` (automatic links), `cbr` (case search), or `claim_extraction` (a fragment of another key) |
| `memento_symbolic_claim_extracted_total{extractor,polarity}` | Extracted claims |
| `memento_symbolic_op_latency_ms{op}` | Processing time |
| `memento_proactive_gate_verdict_total{current,proposed}` | Decision on automatic links, and what the new rule would decide |

## Events, audit, and administration

### outbox

Work that can wait but must not be missed, such as audit records and hook reflections, goes into `outbox_events` (`lib/outbox/`). It is written in the same transaction as the change itself, so a change never exists without its record. `OutboxWorker` picks up events every second.

- An event may be processed twice. A handler must check with an idempotency key whether the work is already done.
- A failed event is retried with longer and longer waits, and stops after 12 failures (`MEMENTO_OUTBOX_MAX_ATTEMPTS`).
- Processed events are deleted after 7 days (`MEMENTO_OUTBOX_RETENTION_DAYS`).
- Do not put memory content in the payload. Audit events hold only hashes and lengths. The text of deleted memory must not stay behind in a table of finished events.

With `MEMENTO_OUTBOX=off` no events are written. Audit records missed during that time cannot be added later.

### Audit records

Writes, changes, deletes, and admin actions are recorded in `admin_audit_events`. Each row contains the hash of the previous one, so changing or deleting a row in the middle shows up in verification (`audit-chain.js`). Rows must be added one at a time to keep the chain, so requests do not write them directly but go through the outbox. `memento_audit_enqueue_failed_total` counts failures to record.

When rows older than the retention period (`MEMENTO_AUDIT_RETENTION_DAYS`) are removed from the start, the hash of the last removed row is kept as a checkpoint. The rest can be verified only with that checkpoint, so do not delete rows with SQL yourself.

### Hook endpoints

`POST /hooks/{client}/{event}` is the address that Claude Code and Codex hooks call without an MCP connection. `SessionStart` returns the result of `context`. `Stop` and `SessionEnd` receive a summary of the session and schedule a reflection. Hooks must finish quickly, so the reflection goes to the outbox instead of running inside the request.

- Only client and event names on a fixed list are accepted. The metrics `memento_hook_calls_total` and `memento_hook_reflect_total` use only these values as labels.
- A hook may send the same event several times. An idempotency key made from the key, client, session, and event stores it once.
- Returned memory is placed in a `<<<MEMORY CONTEXT>>>` block, and line breaks, angle brackets, and bracketed markers in the content are escaped. This keeps a stored sentence from closing the block and reading like a system instruction. `recall` with `format="pack"` does the same.

Installation and use are described in [getting-started/hooks.en.md](getting-started/hooks.en.md).

### Settings

A value comes from the admin console, then environment variables and `.env`, then the default (`lib/settings/overlay.js`). Every process picks up settings that can change at run time within 10 seconds. The others need a restart. `MEMENTO_SETTINGS_SOURCE=env` ignores saved values. Use it when a saved value keeps the server from starting.

Secrets are encrypted with `MEMENTO_ADMIN_SEAL_KEY`, and the console shows only the last 4 characters. A new environment variable appears in the admin console only if you add it to `config/setting-list.js`.

### Admin API

`lib/admin/admin-route-table.js` lists the capability, scope, and audit action of every admin route. Each request is checked against the table, and an audit event is written when it finishes. Only the owner can call a path that is not in the table. The server does not start if the table and the list of handler modules differ.

| Role | What it can do |
|-|-|
| `owner` | Everything. Only the owner manages admin accounts, security settings, permanent deletion, and updates |
| `admin` | Everything except what is reserved for the owner |
| `reviewer` | Reads and reviews memory in assigned workspaces |
| `auditor` | Views audit records, usage, and quality. Memory content is masked |
| `viewer` | Reads memory and statistics in assigned workspaces |

Roles are in `ROLE_PRESETS` in `lib/admin/capabilities.js`. Accounts limited to a group or workspace are filtered with SQL conditions, so every admin query that reads memory must include the condition from `ScopeFilter.js`.

A login session ends after 12 hours, or after 30 minutes without use. Requests that change something are checked for Origin and a CSRF token. Changing a security setting asks for the password or TOTP again. After several wrong passwords or codes, the wait before the next attempt grows.

Jobs that move or delete many fragments run in groups of 200 in `lib/admin/jobs/`, and the result of each item is recorded. If the server stops, the job continues with the remaining items after a restart. All jobs except permanent deletion can be undone.

### Admin console

`assets/admin/` contains ES modules that the browser loads without a bundler. `admin.js` registers the screens, and each file in `modules/` loads when its screen is first opened. After changing the CSS, rebuild it with `npm run build:admin-css`. The screens are described in [admin-console-guide.md](admin-console-guide.md) (Korean).

## Rules to keep when extending

Breaking one of these rules can cause an incident in production even when the tests pass. `tests/structure/` checks the shape of the code and catches most of them.

### Isolation and security

| Rule | If you break it |
|-|-|
| Queries on fragment tables include the key condition from `keyScope.js` and the workspace and agent conditions | Memory of other users appears |
| Queries sent directly to the pool use `queryScoped` or `queryWithAgentVector` | In an installation with split database accounts, results are silently empty |
| Key, permissions, and groups come only from authentication | A client can claim to be another key |
| A new tool is added to `TOOL_PERMISSIONS` | Nobody can call it |
| A new admin route has its capability, scope, and audit action in the route table | Only the owner can call it |
| A new LLM stage is registered in the egress gate | It uses local providers only |
| Cached key state is registered in the invalidation channel | A revoked key keeps working |
| Strings sent by users do not go into metric labels as they are | The number of labels grows without limit and fills memory |

### Storage and locks

| Rule | If you break it |
|-|-|
| A new path that writes content goes through the WriteGate | Memory that skipped the secret and length checks builds up. The store method throws an error |
| A statement that changes several rows locks them in ID order first. The rules are in [concurrency.md](concurrency.md) (Korean) | It deadlocks with other work |
| The LLM, embeddings, and HTTP are not called while holding a lock | Writes wait for an outside response |
| A path that deletes fragments cleans up links and the index with `DeleteCleanup.js` | Deleted memory stays in the Redis cache and links |
| A cleanup stage that changes fragments writes to `consolidation_changes` in the same statement | It cannot be undone |
| A stage that closes or deletes fragments automatically checks the retention mode and anchors | Memory the user wanted to keep disappears |
| Database work after the response is passed to `trackBackgroundWork()` | Writes are cut off at shutdown |

### Search and responses

| Rule | If you break it |
|-|-|
| Every sort ends with the order in `DeterministicRanking.js` | Fragments repeat or go missing between pages |
| A new filter goes into both `SearchScope` and `FragmentFieldFilter` | Layers return results under different conditions |
| Searches the server makes for itself set `sideEffects` to `none` | Fragments nobody used look popular |
| Lookups that include closed fragments still leave out working memory rows (`WorkingMemorySql.js`) | Temporary memory of another session appears |
| Similarity thresholds use the value of the model or one sampled from the key | After a model change, every text looks similar |
| Failures of Redis, embeddings, and the LLM drop only that step | A helper feature stops storing and searching |

### Schema and settings

- Do not edit a migration that has been released. Create a file with a new number. A server that already applied the file does not run it again. The full rules are in [migration-conventions.md](migration-conventions.md) (Korean).
- Change the list of allowed values in the code together with the CHECK constraint in the database. This applies to case event types, `affect`, link relations, and fragment types.
- Read environment variables in `lib/config.js` and `config/`. If another file has to read one, write the reason in `config/env-access.js`.
- When you ignore an error on purpose, use `ignoreError(name)` so that it shows up in the metrics. An empty `catch` leaves no trace of a failure.
