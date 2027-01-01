# Capabilities

The names in parentheses are the environment variables that turn each feature on or off. Defaults and detailed settings are in [Configuration](configuration.en.md). Tool arguments and responses are in the [API Reference](api-reference.en.md).

## Putting Memory In and Taking It Out

- `remember`: saves a fact of one or two sentences as a fragment. The quota check and the save run in one transaction, so concurrent saves cannot go over the quota (`MEMENTO_REMEMBER_ATOMIC`).
- `batch_remember`: saves many fragments at once. With `async: true` it answers right away, works in the background and retries up to 3 times on failure. Check progress with `batch_status`.
- `recall`: searches by keyword, words in the text and meaning together, and returns only the memories you need.
- `context`: returns core memories in one call at session start. With `view: "index"` it lists only first sentences, so more fit in the same budget. Open the full text with `recall(ids=[...])`.
- `reflect`: saves a summary at session end. Summaries of consecutive sessions are linked with `preceded_by`, so the order of the work is kept.
- Lessons: put the situation (`cue`), the lesson (`lesson`) and the evidence (`evidence`) in the `lessons` of `reflect`, and the lesson can be found later in a similar situation. `context` shows lessons one line each (`MEMENTO_LESSON_INDEX`, `MEMENTO_LESSON_INDEX_LIMIT`).
- Lesson reliability: report how a lesson worked in `lessons_applied` as `helped`, `failed` or `not_applicable`. A lesson that fails more often than it helps becomes `contested` and no longer appears in `context`.
- No repeats: fragments you already received from `context` are left out of `recall` results, and `alreadySeen` shows only their id and first sentence. This saves tokens.
- Dry runs and retries: `dryRun: true` returns the expected result without saving. With `idempotencyKey`, sending the same request again saves it only once.

## Finding the Right Memory

- Word search in the text: finds a memory by words in its text even if you forgot to add keywords. It works with embeddings off (`MEMENTO_LEXICAL_CHANNEL`).
- Local embeddings: finds memories with similar meaning without an external API. The default model is `Xenova/multilingual-e5-small` with 384 dimensions (`EMBEDDING_PROVIDER=transformers`).
- Choosing within the budget: candidates and the fragments linked to them are scored together and chosen within `tokenBudget`, so linked memories are not crowded out.
- Similar cases: `recall(caseMode=true)` returns past cases of a similar problem, from the goal to how it ended.
- Search depth: `depth: "high-level"` finds only decisions and episodes, and `"tool-level"` finds only procedures, errors and facts. The default is `"detail"`.
- Affect tags: add `affect` (neutral, frustration, confidence, surprise, doubt, satisfaction) and filter by it.
- Searching by time: when something was said (`mentionTime`) and when it happened (`eventTime`) are stored separately. If you do not give them, they are read from dates in the text (`MEMENTO_EVENT_TIME_EXTRACT`). Filter a period with `timeRange.basis: "event"` and sort by when things happened with `order: "chronological"`.
- Checking the evidence: `_meta.evidence` reports the evidence status (`no_evidence`, `partial`, `conflicting`, `supported`) and the question words missing from the results. This helps the agent avoid making up what is not in memory.
- Changed values and conflicts: with `includeHistory`, the previous value follows the current one. Unsettled contradictions are marked with `conflicts_with`.
- Responses that are easy to quote: `recall(format: "pack")` returns blocks with the source and saved date. Memories in `context` also show the saved date and confirmation status (`MEMENTO_CONTEXT_ANNOTATE`).
- What to do next: when nothing is found or a call is rejected, the server gives the reason and an example of the next call. Fill in the `<<…>>` parts and send it.
- Rechecking unanswered questions: when you save the answer to a question that found nothing before, the server searches again with the same question. If it still does not come up, the server tells you which words to add as keywords.
- Topic digests: builds a timeline per topic and a list of user preferences, and returns them with questions that span many conversations. It does not use an LLM (`MEMENTO_DIGEST`).

## Keeping Memory Tidy

- Automatic cleanup: merges duplicates, finds contradictions, lowers the importance of memories unused for a long time and deletes expired ones (`MEMENTO_GC_THROUGHPUT`, `MEMENTO_EMA_DECAY`).
- Turning cleanup off: you can turn it off for a key, a workspace or the whole installation (`MEMENTO_RETENTION_MODE=manual`). Memories in that scope are deleted only by `forget` or by a retention period set by an administrator. Set it in the admin console or with `anchormind retention`.
- Keeping split pieces together: if any piece of a split memory is still in use, the others are kept too. This prevents a single leftover piece from being found without its context (`MEMENTO_RETENTION_PROTECT_PART_OF`).
- Automatic links: memories with overlapping keywords are linked when they are saved, so finding one also brings up the related ones.
- Duplicate check: if the same text already exists in the workspace, no new fragment is created and `duplicate_of` gives the id of the existing one (`MEMENTO_DEDUP_SCOPE`).
- Deleting everything together: `forget` also deletes the copies in case summaries and contradiction records made from that memory, in the same transaction (`MEMENTO_FORGET_CASCADE`).
- Telling used memories apart: memories the agent points to directly, through `fragment_judgments` in `tool_feedback`, a `verified` confirmation or a lesson result, are recorded separately from memories that were only shown. Set it to `on` to let `context` use this record for ranking (`MEMENTO_USE_SIGNAL`; the default `shadow` only records). The server sometimes adds a request for feedback to write responses (`MEMENTO_FEEDBACK_SAMPLING`).
- Daily metrics: saves, for each key, how many memories were actually used, how many lessons helped and how many went unused for 30 days in `memory_daily_metrics`.

## Deciding Who Can See What

- Workspaces: one key can keep separate memories for each project or client. If the current workspace has too little evidence, memories from other workspaces you can read appear separately under `other_workspaces`. The key's `allowed_workspaces` sets what it can read (`MEMENTO_WORKSPACE_READ_AUTHZ`).
- Mode presets: `recall-only`, `write-only`, `onboarding` or `audit` shortens the tool list a session sees. Set it with the key's `default_mode` or the `X-Memento-Mode` header.
- API key management: set an expiry time, allowed address ranges and an owner. When you rotate a key, the old and new keys can work side by side for a while, so connections do not break.
- Admin accounts: each role (owner, admin, reviewer, auditor, viewer, service) can do different things. Admins sign in with a password and TOTP (`MEMENTO_ADMIN_USERS`).
- Anchor limits: anchors are loaded into every session, so only keys with permission can create them, and each key has a maximum number (`MEMENTO_ANCHOR_PERMISSION`). The total tokens used by anchors are also managed separately (`MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET`, `MEMENTO_ANCHOR_TOKEN_BUDGET_MODE`).
- Source and trust tier: the `origin` in `remember` and the key's permissions decide the trust tier (0 to 3). Memories at tier 1 or lower, such as external documents, are not loaded at session start (`MEMENTO_PROVENANCE`).
- Review queue: text that tries to override the agent's instructions and anchor requests without permission wait until a person approves them. Items with no decision after 30 days are rejected (`MEMENTO_REVIEW_QUEUE`).

## Saving and Sending Safely

- Checks before saving: every way of saving masks sensitive data and checks length, policy rules, workspace and anchor permission (`MEMENTO_WRITE_GATE`, `MEMENTO_SENSITIVE_SCAN`). Policy violations produce a warning, or a rejection for keys with `symbolic_hard_gate` on.
- Audit log: admin actions, logins, memory writes and external transfers are recorded in a hash chain, so later changes to the log show up. Check it in the admin console or with `anchormind audit verify` (`MEMENTO_AUDIT_DB`).
- External transfer policy: `egress_policy` sets which external LLMs each key and workspace can use, masks outgoing text and records each transfer (`MEMENTO_EGRESS_POLICY`).
- Reliable follow-up work: work to do after a save is recorded in the same transaction as the save, so it is picked up again even if the server stops midway (`MEMENTO_OUTBOX`).
- Working memory without Redis: without Redis, `remember(scope=session)` is saved in PostgreSQL (`MEMENTO_WM_PG_FALLBACK`).

## Integrations and Operations

- OAuth: Claude.ai, Claude Desktop and ChatGPT connect with OAuth ([Connecting Clients](getting-started/clients.en.md)).
- Hooks and plugins: Claude Code and Codex load memories at session start and save a summary at the end (`MEMENTO_HOOK_ENDPOINTS`, [Plugin Install](getting-started/plugins.en.md)).
- Admin console: browse memories, the knowledge graph, the review queue, API keys, metrics and settings on the web ([Admin console](admin-console-guide.md), Korean).
- Metrics: `/metrics` reports server status in Prometheus format ([Monitoring](operations/monitoring.md), Korean).
- Export and import: moves fragments, links and edit history as JSONL ([API versioning policy](api-versioning.en.md)).
- Embedding model check: the server warns at startup if the stored embeddings were made by a different model than the one configured now.

## Features to Turn On When You Need Them

These features use more model calls or change how memories are ranked, so they are off by default.

| Environment variable | What you gain |
|-|-|
| `ENABLE_SPREADING_ACTIVATION` | Describe your current work in the `contextText` of `recall` and related memories come first |
| `MEMENTO_RERANKER_ENABLED` | A separate model re-sorts the results for a more accurate order |
| `MEMENTO_SEGMENT_EMBEDDING_ENABLED`, `MEMENTO_SEGMENT_SEARCH` | Finds sentences buried in long texts. Turn on both |
| `MEMENTO_SYNTHETIC_QUERY_ENABLED` | An LLM writes likely questions when you save, so differently worded questions still match |
| `ENABLE_RECONSOLIDATION` | Adjusts the strength of links between memories from `tool_feedback` |
| `MEMENTO_CASE_BACKPROP_ENABLED` | Confirming the conclusion of a case as `verified` also raises the importance of the memories behind it |
| `MEMENTO_SESSION_LESSONS` | An LLM suggests lessons from recently finished cases. They are used after a person approves them |
| `MEMENTO_SYMBOLIC_ENABLED` | Uses rules to check contradictions and links and to explain search results. Turn on each part with `MEMENTO_SYMBOLIC_*` |

## What Each Setup Can Do

| Setup | What works |
|-|-|
| PostgreSQL | Saving, search by keyword and by words in the text, links, admin features |
| With embeddings | Finds memories that mean the same thing in different words |
| With Redis | Keyword search cache, session activity tracking, embedding right after a save |
| With an LLM | Quality evaluation, splitting long memories, automatic session summaries |

AnchorMind supports 18 LLM providers, and `LLM_PRIMARY` and `LLM_FALLBACKS` set the order ([LLM providers](operations/llm-providers.md), Korean). Morphological analysis runs locally and handles Korean, English, Chinese and Japanese (`MEMENTO_MORPHEME_TOKENIZER`). Required versions are in the [Installation Guide](INSTALL.en.md).
