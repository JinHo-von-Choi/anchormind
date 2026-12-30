# Capabilities

Reference list for features, response metadata, optional modules, and the tech stack. Start with the [README](../README.en.md) flow and FAQ. For environment variables, see [configuration.en.md](configuration.en.md); for module inputs and outputs, see [features.md](features.md).

## Feature list

Names in parentheses are the environment variables that turn each feature on or off. Values and defaults are listed in [configuration.en.md](configuration.en.md).

### Putting memory in and taking it out

- `remember`: splits important material into one- or two-sentence fragments and stores them. With `MEMENTO_REMEMBER_ATOMIC=true`, the quota check and insert run in a single transaction.
- `batch_remember`: stores many fragments at once. With `async: true`, the server handles them in the background and retries failures up to 3 times. Check progress with `batch_status(jobId)`.
- `recall`: searches in three steps (keyword, morpheme, meaning) and returns only what is needed. Scopes such as workspace, caseId and affect apply the same way to all three steps.
- `context`: restores core memory in one call at session start. With `agentId=X`, it returns X's memory plus shared memory; without it, it returns shared memory only. `view: "index"` is a list showing only the first sentence of each fragment, so more fit in the same budget; open a body with `recall(ids=[...])`.
- `reflect`: saves a summary at session end. Episodes from consecutive sessions are linked automatically with `preceded_by`, preserving the flow of experience.
- Lessons: pass `{cue, lesson, evidence}` items in `reflect` `lessons`. The lesson is stored as a procedure and the cue (the situation it applies to) is registered as an extra search phrase, so a later `recall` describing a similar situation finds the lesson. Items with an empty field are not stored.
- Lesson outcomes: pass applied lesson ids and their result (`helped`, `failed`, `not_applicable`) in `reflect` `lessons_applied`; each lesson counts once per session. A lesson's reliability is the mean of Beta(1+helped, 1+failed), and a lesson whose failures from different sessions outnumber its successes becomes `contested` and leaves the context. `recall` returns lessons with `lesson_outcome`.
- Lesson index: `context` lists the cue line and id of lessons in the same workspace in a `[LESSON INDEX]` block. Bodies are not included; open the body of a matching line with `recall(ids=[...])` (`MEMENTO_LESSON_INDEX`, `MEMENTO_LESSON_INDEX_LIMIT`).
- Already-seen notice: fragments already injected by `context` in the same session lose their body in `recall`, and up to 5 of them are listed with id and first sentence in the response `alreadySeen`. If the conversation was compacted and the body is gone, open it with `recall(ids=[...])`.

### Making search accurate

- Spreading activation: pass `contextText` to `recall` to describe what you are working on. Related fragments come first (`ENABLE_SPREADING_ACTIVATION`).
- Body lexical search: finds fragments by words in the text. It works with embeddings off, but it needs the GIN index (`MEMENTO_LEXICAL_CHANNEL`).
- Selecting within the budget: candidates, including linked fragments, are scored before selection within `tokenBudget`.
- Anchor token budget: anchors are injected on every call, so their total is measured separately. The `context` response `budget.anchor` reports the use and anchors to unmark, and a new anchor mark that would exceed the budget is warned about or withdrawn (`MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET`, `MEMENTO_ANCHOR_TOKEN_BUDGET_MODE`).
- Answer pack: `recall(format: "pack")` returns quotable blocks with source and saved date. Lines injected by `context` also include saved date and verification status (`MEMENTO_CONTEXT_ANNOTATE`).
- Local embeddings: `EMBEDDING_PROVIDER=transformers` creates embeddings without an external API. The default model is `Xenova/multilingual-e5-small` (384 dimensions).
- Embedding model check: at startup the provider and model of the stored embeddings (`embedding_profile`) are compared with the current settings, with a warning that re-embedding is needed when a different model of the same dimension is configured.
- Affect tags: tag fragments with `affect` (neutral, frustration, confidence, surprise, doubt, satisfaction) and filter searches by that tag.
- Call guidance: `_meta.hints` in the response states what the server confirmed, what to do about it, and a call that can be made as is (`example`). A rejected call returns how to fix it (`fix`) with an example, and values the server does not know are left as `<<…>>`.
- Unanswered questions: questions that found no answer in the session are kept, and a newly stored fragment is checked against them. When it does not come up for its question, the response suggests adding the words of the question to its keywords. The questions are deleted when the session ends. They are not kept in a session that clients rejoin with the same key, because questions from another conversation could mix in.
- Time awareness: when something was said (`mentionTime`) and when it happened (`eventTime`) are stored separately; without them, dates are read from the content. `recall` filters by event time (`timeRange.basis: "event"`) and sorts by the order of events (`order: "chronological"`) (`MEMENTO_EVENT_TIME_EXTRACT`).
- Evidence check: `_meta.evidence` in the `recall` response reports the evidence status (`no_evidence`, `partial`, `conflicting`, `supported`) and the question words missing from the results. Questions such as "how many" or "when" also get the evidence as a time-ordered table.
- Changed values and conflicting memories: `includeHistory` adds the previous value after the current one, and unsettled contradictions are marked with `conflicts_with`.

### Keeping memory tidy by itself

- Verification reward: verifying a fragment with a caseId through `amend(assertionStatus="verified")` raises the importance of that verification's evidence fragments (`rejected` lowers it). The change is scaled by evidence confidence, and verifying a case again does not pile up on other evidence (`MEMENTO_CASE_BACKPROP_ENABLED`).
- Automatic cleanup: duplicate merging, contradiction detection, importance decay and TTL expiry run periodically. Expiry cleanup runs in chunks of 100 per cycle (`MEMENTO_GC_THROUGHPUT`).
- Retention mode: automatic cleanup can be turned off for a whole key, one workspace or the whole installation (`MEMENTO_RETENTION_MODE=manual`). Fragments in that scope are never deleted, closed by merge or supersession, or demoted from permanent automatically; they are removed only by forget or by a retention period set by an administrator. It is set with Cleanup Settings in the admin console or `memento-mcp retention`, and turning it back on comes with a preview and a waiting period before cleanup resumes.
- part_of group protection: expired deletion, permanent demotion and compression leave pieces of a live part_of group (the pieces of a split fragment, or parent and child fragments linked with part_of) alone, even where automatic cleanup is on. This keeps the remaining pieces from being retrieved without their context. It is on by default; `MEMENTO_RETENTION_PROTECT_PART_OF=false` turns it off.
- Link adjustment: as `tool_feedback` accumulates, link weights between fragments change. Contradicting links are quarantined automatically (`ENABLE_RECONSOLIDATION`).
- Per-fragment judgments and use events: `tool_feedback` `fragment_judgments` records relevance per fragment. Relevant judgments, `amend(assertionStatus="verified")`, lesson helped and failed results, links made with the link tool and lesson evidence, where the agent names a fragment id, are recorded as use events separately from exposure counts. shadow (default) only records them; on makes the context temperature boost follow use events (`MEMENTO_USE_SIGNAL`).
- Activation decay: non-anchor fragments with no access for more than 60 days get `ema_activation` 0, and those idle 30 to 60 days get it halved. Changed values are restored by a consolidation cycle rollback (`MEMENTO_EMA_DECAY`).
- Daily metrics: the consolidation cycle stores per-key observed use rate, feedback report rate, lesson return rate, lesson helped rate and 30-day unused rate for the finished day, and once a day checks whether lessons are found by their own cue and whether similar procedures overlap, in `memory_daily_metrics`.
- Duplicate judgment: identical text counts as one within a key and workspace. If it already exists, the `remember` response includes the existing fragment id in `duplicate_of` (`MEMENTO_DEDUP_SCOPE`).
- Cascading delete: `forget` also deletes case summaries built from that fragment and body copies in contradiction-resolution records, all in the same transaction (`MEMENTO_FORGET_CASCADE`).
- Morpheme index check: fragments with unfinished morpheme indexing are left out of morpheme search automatically.
- Topic digests: consolidation builds a time-ordered timeline per topic and a list of user preferences, attached to questions that span many conversations. No LLM call, not counted toward the quota (`MEMENTO_DIGEST`).

### Deciding who can see what

- Workspace isolation: keeps separate memory per project or client under one key. If no workspace is given, the session workspace applies, then the key's `default_workspace`; if none exists, only global memory is read. When the current workspace has too little evidence, recall adds results from other readable workspaces under `other_workspaces`. Reading everything (`allWorkspaces=true`) requires a master key; facts confirmed in another workspace then carry a `workspace_warning` to check them again.
- Mode presets: restrict the tools a key can use to `recall-only`, `write-only`, `onboarding` or `audit`. Set the mode with the `X-Memento-Mode` header or the key's `default_mode`.
- Anchor permission and read authorization: setting an anchor is limited by the `anchor` permission and a per-key cap (`MEMENTO_ANCHOR_PERMISSION`). The workspace targeted by a read is checked against the key's `allowed_workspaces` (`MEMENTO_WORKSPACE_READ_AUTHZ`).
- Admin permissions and admin accounts: every admin API route declares the capability it needs, based on role (owner, admin, reviewer, auditor, viewer, service). Admins sign in with a password and TOTP (`MEMENTO_ADMIN_USERS`). `GET /me` shows your own capabilities and scope.
- API key lifetime: each key can have an expiry time, allowed address ranges, an owner and a kind. Rotation with an overlap period, revocation and access-review sign-off are handled in the admin API and console.
- Provenance and trust tier: a fragment's `trust_tier` (0 to 3) comes from the `origin` claim in `remember` and the key's cap. Tier 1 or below is excluded from ANCHOR and CORE injection, and `recall` responses include the source (`MEMENTO_PROVENANCE`).
- Review queue: text that tries to override agent instructions, low-trust anchors, preferences and procedures, and anchor requests without permission are stored for review instead of being rejected. Approve or reject them through the admin API; undecided items are rejected automatically after 30 days (`MEMENTO_REVIEW_QUEUE`).

### Keeping storage safe

- Write gate: `remember`, `amend`, `batch_remember`, writes derived from reflect, import, and the CLI's local `remember` all pass the same checks: normalization, sensitive-data masking, per-type length limits, policy rules, workspace permission and anchor permission. Violations appear in `validation_warnings` and are rejected only for keys with `symbolic_hard_gate=true` (`MEMENTO_WRITE_GATE`, `MEMENTO_SENSITIVE_SCAN`).
- Audit hash chain: admin changes, admin authentication, memory writes, anchors, gate rejections, review decisions and external transmissions are recorded in a hash-linked table. Query and verify it through the admin API, the admin console, or `anchormind audit verify` (`MEMENTO_AUDIT_DB`).
- LLM egress policy: a per-key and per-workspace `egress_policy` restricts external LLM providers, masks outgoing text and records transmissions (`MEMENTO_EGRESS_POLICY`).
- Working memory without Redis: when Redis is not ready, `remember(scope=session)` is stored as a PostgreSQL row. The `working_memory` field in the response tells you which storage path was used (`MEMENTO_WM_PG_FALLBACK`).
- Transactional outbox: events are recorded in the same transaction as the change. A worker then delivers them to per-topic handlers, with retry, dead-letter storage and retention cleanup (`MEMENTO_OUTBOX`).

### Integration and operations

- OAuth: Claude.ai Web and ChatGPT Web connect through RFC 7591 dynamic client registration. Reconnecting with the same token resumes the existing session instead of creating a new one.
- Hooks and plugins: `POST /hooks/{client}/{event}` and `anchormind hook` connect session-start injection and session-end retrospectives for Claude Code and Codex. `anchormind init --target claude|codex` builds the plugin (`MEMENTO_HOOK_ENDPOINTS`). Installation: [Plugin install](getting-started/plugins.en.md).
- Admin console: memory browsing, knowledge graph, statistics, API key groups and status filters, daily-limit editing.
- Export and import: export format version 2 JSONL includes all fragment columns, links and revision history. Import writes through the same write gate to a chosen target key. Compatibility rules: [api-versioning.en.md](api-versioning.en.md).
- Migration lint: `npm run lint:migrations` catches number collisions and convention violations in new migration files before commit.

The full MCP tool list is in [SKILL.md](../SKILL.md).

## Usage patterns

AnchorMind is optimized for fact caching. When narrative context matters:

- Use the `episode` type to store narratives that preserve "why" behind decisions
- Add `contextSummary` when storing facts to get context alongside recall results
- A dual-memory setup works well: fact retrieval via AnchorMind, context restoration via your main memory system (e.g., MEMORY.md)

## API response meta

`recall` / `context` responses include a `_meta: { searchEventId, hints, serverTime }` field. `serverTime` exposes the server's current time on every response to counter LLM clients anchoring to their training cutoff.

```json
{
  "fragments": [...],
  "_meta": {
    "searchEventId": 1234,
    "hints": [
      { "signal": "no_results", "suggestion": "...", "example": { "tool": "recall", "arguments": { "text": "<<보낸 text 그대로>>" } } }
    ],
    "serverTime": {
      "iso"        : "2026-05-15T06:32:11.000Z",
      "epoch_ms"   : 1747291931000,
      "display_kst": "2026년 5월 15일 (목) 15:32",
      "timezone"   : "Asia/Seoul"
    }
  }
}
```

Successful `remember` / `amend` / `forget` responses carry a `feedback_sampled` signal in `_meta.hints` with a fixed probability. Fill the blanks in the hint's `example` and call `tool_feedback` to rate the result (disable with `MEMENTO_FEEDBACK_SAMPLING=false`).

`remember` / `link` / `unlink` / `forget` / `amend` accept a `dryRun: true` parameter that returns the expected result with no side effects. `POST /mcp` responses for API-key sessions carry `X-RateLimit-Limit` / `X-RateLimit-Remaining` / `X-RateLimit-Resource: fragments` headers (fragment quota); they are omitted for the master key or when the quota is null. `recall` accepts a `fields` array that picks the keys of each returned fragment. It can select keys of the default response plus `keywords`, `valid_to`, `affect` and `ema_activation`; linked-fragment markers and warning fields are attached regardless of `fields`. The supported keys are listed in the `fields` description of the recall schema. `remember` / `batchRemember` accept an `idempotencyKey` parameter (max 128 chars) that prevents duplicate storage within the same key_id scope. `content` on `remember`, `batchRemember` items, and `amend` is not stored once it exceeds the storage limit (300 characters, 1000 for episode); the response says how to fix it. `overflow: "truncate"` cuts and stores it, but content over 4000 characters is still rejected. `batchRemember` rejects only the offending item and stores the rest.

## Symbolic Verification Layer

Optional explainability, advisory link integrity, polarity conflict detection, and policy-rule soft gating. 8 core modules plus 2 rule files. All flags are off by default.

## Smart Recall

- ProactiveRecall: During `remember()`, links fragments that share enough keyword overlap.
- CaseRewardBackprop: On case verification events, pushes importance back to the evidence fragments.
- SearchParamAdaptor: Tunes search thresholds from usage patterns.
- CBR (Case-Based Reasoning): `recall(caseMode=true)` retrieves goal → events → outcome flows from similar cases, so past resolution patterns can be reused.
- depth filter: Sets recall depth for the Planner/Executor role (`"high-level"` / `"detail"` / `"tool-level"`).
- recall response `key_id`: Each returned fragment includes the identifier of the tenant that owns it.
- Reconsolidation: `tool_feedback` updates `fragment_links` weight/confidence in real time (`ENABLE_RECONSOLIDATION=true`).
- Spreading Activation: `recall(contextText=...)` pre-activates `ema_activation` for contextually related fragments, using the conversation context (`ENABLE_SPREADING_ACTIVATION=true`).

`fragments.id` uses the `frag-{16-char hex}` text format. It is not a UUID, so handle ID generation and parsing carefully outside the system.

The `/metrics` endpoint provides Prometheus-compatible metrics. Master-key authentication is required when `MEMENTO_ACCESS_KEY` is set. Collection and visualization are left to the operator, while scrape jobs and alert rules for a shared Prometheus instance are documented in [docs/operations/monitoring.md](operations/monitoring.md).

## Tech stack

- Node.js 24+
- PostgreSQL 14+ (pgvector extension)
- Redis 6+ (optional)
- OpenAI Embedding API (optional) or `EMBEDDING_PROVIDER=transformers` (local zero-cost mode)
- garu-ko / built-in Porter stemmer / @node-rs/jieba / kuromoji (local morpheme analysis, per-language CPU routing; default `MEMENTO_MORPHEME_TOKENIZER=local`)
- 18 LLM providers (CLI: gemini-cli, agy-cli, codex-cli, copilot-cli, qwen-cli, opencode-cli / HTTP: openai, anthropic, gemini, groq, openrouter, xai, ollama, vllm, deepseek, mistral, cohere, zai), optional, used for quality evaluation and auto-reflect; chain-configurable via LLM_PRIMARY / LLM_FALLBACKS (default `gemini-cli`)
- @huggingface/transformers + ONNX Runtime (NLI contradiction classification + local embeddings, CPU-only)
- MCP Protocol 2025-11-25

With PostgreSQL alone, storage, keyword-array recall, links, and admin features work. Without embeddings, natural-language `text` recall searches through the body lexical channel. Fragments whose body contains words from the question become candidates and are ranked by lexical score, importance and recency. Redis adds L1 cascade search and SessionActivityTracker, and either the OpenAI API or `EMBEDDING_PROVIDER=transformers` adds L3 semantic search and automatic linking.
