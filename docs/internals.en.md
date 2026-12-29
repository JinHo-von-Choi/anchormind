# Internals

## MemoryManager (Orchestration Layer)

MemoryManager is a thin facade. Business logic is delegated to 4 processors under `lib/memory/processors/`.

**Processor decomposition:**

| Processor | Delegated operations | Location |
|-----------|---------------------|----------|
| `MemoryRememberer` | `remember()`, `batchRemember()` | `lib/memory/processors/MemoryRememberer.js` |
| `MemoryRecaller` | `recall()`, `context()` | `lib/memory/processors/MemoryRecaller.js` |
| `MemoryReflector` | `reflect()` | `lib/memory/processors/MemoryReflector.js` |
| `MemoryLinker` | `link()`, `forget()`, `amend()` | `lib/memory/processors/MemoryLinker.js` |

**Legacy decomposed modules (independent of facade):**

| Module | Delegated to | Role |
|--------|-------------|------|
| `ContextBuilder` | `context()` | Anchor/Core/Learning/Working ID deduplication, minimum-slot token selection, shared flat/structured/rankedInjection composition, and context hints |
| `ReflectProcessor` | `reflect()` | summary/decisions/errors_resolved/new_procedures/open_questions fragment conversion and storage, episode creation, Working Memory cleanup |
| `BatchRememberProcessor` | `batchRemember()` | Phase A (validation) → Phase B (transactional INSERT) → Phase C (post-processing) 3-stage batch storage. When Redis is available, Phase B is delegated to `_enqueueAsync()` for async processing by BatchRememberWorker. Uses `getBatchPool()` (dedicated batch pool) for DB connections |
| `QuotaChecker` | `remember()` entry | Per-API-key fragment quota (fragment_limit) check |
| `RememberPostProcessor` | After `remember()` completes | Embedding generation, morpheme indexing, auto-linking, assertion check, temporal linking, evaluation queue enqueue, ProactiveRecall pipeline. ProactiveRecall logic included -- creates automatic `related_to` links with fragments sharing keyword overlap (>=50%) on remember() |

Search-related modules are separated into `lib/memory/read/`.

| Module | Role |
|--------|------|
| `FragmentSearch` (`lib/memory/read/FragmentSearch.js`) | Orchestrates the L1-L4 search pipeline |
| `SearchScope` (`lib/memory/read/SearchScope.js`) | A single contract object that consistently passes workspace, caseId, resolutionStatus, phase, affect, type, topic, and isAnchor filters to all search layers |
| `SearchSideEffects` (`lib/memory/read/SearchSideEffects.js`) | Isolates post-search side effects (search event persistence, SearchParamAdaptor learning signal) into a single module |

Search-related modules live under `lib/memory/read/`; import paths follow the actual file locations directly.

**Facade constructor flow:** Initializes 17 shared objects → injects into 4 processors via DI → calls `_installSharedSync()`. Public methods are implemented as delegations to the processors.

**_installSharedSync:** Wraps each shared property setter on the facade (store, index, factory, etc.) with `Object.defineProperty`. A single assignment like `mm.store = stub` is automatically propagated to the facade and all processors (test DI compatibility).

**Delegation pattern:** Each module receives required dependencies (store, index, factory, bound methods, etc.) through its constructor. MemoryManager binds self-referencing methods in its constructor (`this.recall.bind(this)`, `this.remember.bind(this)`) and passes them, so modules never back-reference MemoryManager.

**reflect resolution_status auto-setting:** ReflectProcessor automatically assigns resolution_status to reflect-generated fragments. `errors_resolved` items receive `resolutionStatus: "resolved"`, and `open_questions` items receive `resolutionStatus: "open"`. During session synthesis, a Working Memory error without the `[해결됨]` marker falls into the internal `errors_open` category and becomes an error fragment with `resolutionStatus: "open"`.

**Working memory backends:** The working memory methods of `FragmentIndex` (`addToWorkingMemory`, `getWorkingMemory`, `evictWorkingMemoryItems`, `clearWorkingMemory`) use the Redis list when Redis is ready and, with `MEMENTO_WM_PG_FALLBACK=on`, also working memory rows in `fragments` (`lib/memory/WorkingMemoryRows.js`). `MemoryRememberer._handleSessionScope` passes the fragment that went through the semantic write gate to `addToWorkingMemory`; when `false` comes back (Redis not ready or the write failed), the per-key cap (`MEMENTO_WM_FALLBACK_MAX_ROWS`) is applied first and the same object is handed to `FragmentWriter.insert` as a working memory row (`source=wm-fallback`, `ttl_tier=short`, `valid_to` set to the write time, a `content_hash` scoped by session and agent). Reads merge the Redis items with the rows of the same session (same id, or same text for the same agent and key, once). With no rows the extra cost is one lookup using `idx_fragments_session_id`. The rows have `valid_to` set and so leave default reads; reads that include closed fragments and aggregates that ignore `valid_to` leave them out with the shared conditions (`NOT_WM_ROW`, `liveOrClosedCondition` in `lib/memory/WorkingMemorySql.js`). Reads see only rows created within 24 hours, and `FragmentGC.deleteExpired` deletes rows older than 24 hours, 100 rows per separate transaction (`SET LOCAL lock_timeout`) and at most 50 chunks per run; a failure does not stop the ordinary cleanup. Nothing deletes the rows when a session ends. Retained amount is reduced to 500 tokens and 100 rows per session and, by default, 2000 rows per key. Every row written updates all indexes of `fragments` (content hash, key, keyword GIN, topic, type, session and so on), which is write amplification; the per-key cap bounds the total. ContextBuilder, SessionLinker and ReflectProcessor call only `FragmentIndex`, so they do not distinguish the backends. A `[WorkingMemory] backend=` log line is written once whenever the backend changes.

**reflect session synthesis input:** `SessionLinker.consolidateSessionFragments` returns the session set's DB fragments only as `sourceFragmentIds` and does not synthesize their content again. New content comes only from Working Memory items with no matching DB fragment. Facts and episodes created by reflect also enter the session set, so without this rule a repeated reflect would re-synthesize the previous synthesis. Fragments of a session synthesis group follow the group's workspace; `params.workspace` applies only when the group has none. Working Memory items used for synthesis are evicted after persistence, except in groups that hit a retryable failure (quota exceeded via `fragment_limit_exceeded`, or an individual insert error); those items stay for the next reflect to retry. Content validation rejections never pass on retry, so they do not keep items. All reflect-generated fragments also propagate `sessionId` for session-level tracking.

**remember() pipeline structure (including MEMENTO_REMEMBER_ATOMIC=true path):**

```
remember(params)
  ├── dryRun branch: calls WriteGate.check({mode:"dryRun"}), then early return
  │     params.dryRun === true → computes validationResult without storing
  │     returns { dryRun: true, wouldStore: true/false, reason, params }
  ├── WriteGate.check({mode:"production"}): semantic write gate (normalize, mask, length limit, PolicyRules, workspace permission, anchor permission)
  │     dryRun, atomic, and non-atomic paths all pass through the same gate
  │     SymbolicPolicyViolationError is thrown before any transaction begins
  ├── atomic branch — MEMENTO_REMEMBER_ATOMIC=true && keyId condition
  │     delegates to _rememberAtomic()
  │       BEGIN
  │       SELECT … FROM api_keys WHERE id=$keyId FOR UPDATE
  │       fragment_limit count re-validation (inside transaction)
  │       INSERT INTO fragments …
  │       COMMIT
  │       on quota violation: ROLLBACK → fragment_limit_exceeded error
  ├── non-atomic branch — MEMENTO_REMEMBER_ATOMIC=false (default)
  │     QuotaChecker.check() — pre-emptive check (no transaction)
  │     idempotency branch — when params.idempotencyKey is present
  │       FragmentReader.findByIdempotencyKey(key, keyId) lookup
  │       if existing fragment found → early return { id, idempotent: true }
  │     FragmentWriter.insert() — actual fragment storage
  │       idempotency_key column stores params.idempotencyKey (nullable)
  └── RememberPostProcessor.run() — embedding/morpheme/link/eval post-processing
```

The `dryRun` branch includes the gate call and is positioned before the atomic guard declaration. `WriteGate.check` accepts a mode parameter (`"dryRun"` / `"production"`) and applies the same steps, ensuring that the policy applied to dryRun responses and actual storage paths is always consistent. amend, batch_remember (per item), reflect-derived writes, AutoReflect, admin import, CLI import and the CLI remember local mode pass the same gate. The gate runs outside any transaction, and verdicts are counted in `memento_write_gate_total{entry,outcome}` (outcome: pass, warn, reject).

A call whose stored id differs from the new fragment id, meaning it hit an existing fragment, is counted in the `mcp_remember_duplicate_total{kind}` counter. `kind` is one of `same_scope`, `other_workspace`, `closed` and `unknown`, and it is recorded regardless of `MEMENTO_REMEMBER_DUPLICATE_GUARD`. `same_scope` means the same workspace or a global fragment, and `other_workspace` only occurs under per-key detection (`MEMENTO_DEDUP_SCOPE=key` or while the key-scope index remains). Behavior per detection scope and index state is described in `lib/memory/write/DedupScope.js` and [operations/online-migration.md](operations/online-migration.md#중복-판정-범위-전환). It is a labeled counter, so no value is exposed until the first hit.

**recall() pipeline — fields pick position:**

```
recall(query)
  ├── L1 Redis in-memory cache (warm path)
  ├── L2 PostgreSQL keyword/topic search (keywords GIN intersection)
  ├── L2.5 graph neighbors (fragment_links 1-hop)
  ├── L3 pgvector embedding similarity (morpheme assist path: MorphemeTokenizer local CPU analyzer → morpheme_dict embedding mean vector)
  ├── L4 Cross-Encoder Reranker (top 30 from RRF)
  ├── RRF merge (k=60)
  ├── SearchScope.applyTo() filter — workspace/caseId/resolutionStatus/phase/affect/type/topic/isAnchor consistency
  │     All layers inside _executeSearch() share the same SearchScope instance
  │     search() reapplies the same SearchScope contract after layer prefilters
  ├── token budget truncation (tokenBudget)
  ├── valid_to filter
  ├── explanations (ExplanationBuilder.annotate)
  ├── CBR filter (cbrEligibility.filter, when sq.caseId present)
  ├── trimmed.map(({ _rrfScore, ...rest }) => rest)  — strip internal scores
  ├── pickFields(query.fields)  — sparse fieldset
  │     when query.fields is not specified, all fields returned (backward compat)
  │     L1/L2/RRF cache stages retain full fields; pick is applied only at final return
  └── commitSearchSideEffects() → returns _meta.searchEventId
        Delegated to SearchSideEffects module. Search event persistence + SearchParamAdaptor learning.
        search() applies the final common SearchScope filter before ranking and token trimming;
        this step only records and returns searchEventId.
```

`pickFields` removes fields outside the 19-item whitelist (`id, content, type, importance, topic, ..., key_id, key_name`). It is not applied to cache stages (L1 warm hits, RRF intermediate objects) to preserve cache efficiency.

**Deterministic ranking contract:** Search, RRF, reranker, graph, and context injection preserve each path's existing descending primary score. Only ties use `created_at DESC, id ASC`. Write paths populate `created_at` by default, and the SQL deliberately omits explicit `NULLS LAST` so existing PostgreSQL descending indexes remain usable. Exceptional null values follow PostgreSQL's default `NULLS FIRST` order in both SQL and JavaScript. Unranked Redis Set candidates contribute equal RRF scores, and hydration candidates use the same comparator, so cold DB and warm-cache results have the same ID order. Working Memory preserves its existing `added_at DESC NULLS LAST, id ASC` shape. `recall` retains offset cursors to preserve rolling-deployment compatibility and the established semantics of dynamic reranker candidate sets, while reusing the cursor's fixed `anchorTime` for reranker recency boosts. ANN vector search keeps a distance-only SQL ordering for index eligibility and deterministically sorts distance ties within the selected candidate set in JavaScript.

**SearchScope contract:** The `SearchScope.fromQuery(sq)` static factory creates a scope instance from the normalized sq returned by `_buildSearchQuery()`. The `scope.applyTo(fragment)` method checks workspace, caseId, resolutionStatus, phase, affect, type, topic, and isAnchor simultaneously and returns false to exclude a fragment from results. HotCache, L3, and graph prefilters plus the final common filter in `search()` share the same contract, covering hydration and auxiliary search paths as well.

---

## MemoryEvaluator

When the server starts, the MemoryEvaluator worker runs in the background. It is a singleton started via `getMemoryEvaluator().start()`. On SIGTERM/SIGINT, it stops as part of the graceful shutdown flow.

The worker polls the Redis queue `memory_evaluation` every 5 seconds. It waits when the queue is empty. When a job is dequeued, it calls Gemini CLI (`geminiCLIJson`) to evaluate the fragment content's soundness. Evaluation results are used to update the utility_score and verified_at in the fragments table.

New fragments are enqueued for evaluation when stored via remember. However, fact, procedure, error, and episode types are excluded. Only decision, preference, and relation types are evaluated. When the queue length exceeds `EVALUATOR_MAX_QUEUE` (default 100), the oldest excess jobs move to a deferred list (`memory_evaluation_deferred`, capped at 10000) that is drained when the queue is empty. No evaluation result (`quality_verified`) is written for them, so promotion is not affected. Once the deferred list is full, the remaining jobs stay unevaluated. Evaluation is decoupled from storage, so it does not affect remember call response time.

In environments where Gemini CLI is not installed, the worker starts but skips evaluation tasks.

---

## MemoryConsolidator

Fragment storage flow: When `remember()` is called, ConflictResolver's `autoLinkOnRemember` immediately creates `related` links with fragments sharing the same topic. When the `embedding_ready` event fires, GraphLinker adds semantic similarity-based links. MemoryConsolidator is a separate periodic pipeline that maintains this link network.

A maintenance pipeline that runs when the memory_consolidate tool is invoked or the internal scheduler triggers (every 8 hours by default, adjustable via CONSOLIDATE_INTERVAL_MS).

Stages are declared as a `stageDefs` array. Adding a new stage requires only a single push to the array; `TOTAL_STAGES = stageDefs.length` is computed automatically, and progress event counts update accordingly. The current 32 stages execute in the following order. Each cycle gets a `cycleId` (UUID with a `cyc-` prefix). Stages that close fragments (duplicate merge, semantic dedup, compression, contradiction resolution, supersession detection, split originals), create fragments (split children), promote anchors or lower EMA record the change in `consolidation_changes` (migration-082) in the same SQL statement as the change. The admin API `POST /consolidation/cycles/:id/rollback` reverts one cycle from these records (it reopens closed fragments and removes that cycle's supersession links, deletes the split children it created, clears anchor promotions and restores lowered EMA values).

1. `ttl_transition`: the tier at storage time is set by `FragmentFactory`: preference and a requested importance of 0.8 or more give permanent (the value before the per-type importance cap). This stage pins the preference type to permanent, and hub fragments with 5 or more `linked_to` entries are promoted to permanent. Promoting an importance>=0.8 fragment to permanent requires `quality_verified` to be TRUE, or NULL with an anchor or importance>=0.9; FALSE always blocks it (Circuit Breaker pattern). Warm fragments with importance<0.3 or no access for 30+ days are demoted to cold. Permanent fragments with is_anchor=false + importance<0.5 + 180 days without access are demoted to cold (parole)
2. `ema_decay`: with `MEMENTO_EMA_DECAY=on` (default) it sets `ema_activation` to 0 for non-anchor fragments not accessed for more than 60 days and halves it once per idle period for the 30 to 60 day range (when `ema_last_updated` is earlier than the last access + 30 days). Each changed fragment records its previous value in `consolidation_changes` (action `ema_decayed`) so a cycle rollback restores it; if a later access raised the value further, rollback keeps the larger value. It runs before the next stage because the decay half-life reads EMA
3. `importance_decay`: PostgreSQL `POWER()` SQL. Formula: `importance * 2^(-dt / halfLife)`. dt from `COALESCE(last_decay_at, accessed_at, created_at)`. Per-type half-lives: procedure:30d, fact:60d, decision:90d, error:45d, preference:120d, relation:90d, others:60d. The half-life is multiplied by `1 + ema_activation * 0.5` (limited to 1 to 2). Excludes `is_anchor=true` and the permanent tier, minimum 0.05 guaranteed. By default the target rows are locked with `FOR NO KEY UPDATE` and updated in id-ascending batches (`MEMENTO_SCORE_UPDATE_BATCH`, default 200), and every batch uses the single reference time of the first query. A batch size of 0 uses a single UPDATE statement. When `MEMENTO_DECAY_MIN_DELTA` is above 0, rows whose decay amount is smaller than that value are skipped, and rows last decayed more than 24 hours ago are always updated
4. `expired_delete`: 5-condition composite GC. (a) utility_score < 0.15 + 60 days inactive, (b) isolated fact/decision fragments, (c) legacy condition (importance < 0.1, 90 days), (d) resolved error fragments, (e) NULL type fragments. 7-day gracePeriod protection, originals that still have split children are kept, excludes `is_anchor=true` and `permanent` tier. The single implementation is `FragmentGC.deleteExpired`: it first deletes working memory rows past their retention (`source=wm-fallback`, 24 hours after creation), then deletes candidates in chunks of 100 in ascending `utility_score` order. It stops at whichever comes first: the per-cycle cap (`MEMENTO_GC_MAX_DELETE_PER_CYCLE`, default 4000), the time budget (`MEMENTO_GC_TIME_BUDGET_MS`, default 60000) or running out of candidates. A chunk runs an id-ordered lock statement and a statement deleting only the locked rows in one transaction (lock wait 3 seconds). Right after cleanup the number of remaining candidates is recorded in the `memento_gc_backlog` gauge. With `MEMENTO_GC_THROUGHPUT=off`, 50 rows are deleted per cycle in one statement Deleted rows go through the same cleanup as forget (`cleanupDeletedRows`): references in other fragments' `linked_to`, case summary copies (replaced with `[삭제됨]`), digests that list them as a source, server-written contradiction resolution fragments and Redis index entries are removed, and a failed step increments `memento_delete_cleanup_failures_total{step}`
5. `retention_expire`: deletes fragments older than `max_age_days` of the per-key and per-workspace retention policy (`key_retention_policies`, migration-078). A workspace row that sets no period follows the whole-key row, and `no_expiry` scopes (migration-084) are never deleted. Anchors are kept, and it uses the same per-cycle cap, time budget, chunk locking and post-delete cleanup as expired deletion
6. `dead_reference_sweep`: removes ids of missing fragments from `linked_to`. Scans in id order, 500 rows per batch for up to 40 batches, locks each batch in id order and keeps the order of the remaining references. Adds the removed count to `memento_dead_references_swept_total`
7. `orphan_copy_sweep`: replaces case_events summaries whose source fragment no longer exists with `[삭제됨]` (`purgeOrphanCaseSummaries`), covering cleanups that failed after a delete
8. `gc_preview` — counts GC candidates by type; written to results.gcCandidatesByType as a Map
9. `split_long_fragments` — splits over-length fragments. Each child gets a `fragment_lineage` row (relation=split) and a change record; if either cannot be written the split is rolled back. Closing the original by a split is a structural change and does not change the children's support state. Fragments with a slot keyword (`slot:<name>`) are not split. If the original was closed or gained a slot after it was picked, the children are deleted and the original is left as it was (outcome `source_changed`)
10. `merge_duplicates` — merges duplicates by content_hash. Group key is `(key_id, workspace, content_hash)` and only open fragments are grouped. Master key (key_id IS NULL) fragments are excluded from auto-merge. Post-GROUP BY scope mismatch assertion re-validates to block cross-tenant merges. Duplicates are closed (`valid_to`) rather than deleted and get a `superseded_by` link to the survivor
11. `semantic_dedup` — reads the vectors of each topic, workspace and key_id group once, computes the cosine of every pair in memory, and merges, through the gate, pairs with cosine >= 0.92 among each fragment's exact top 3. The survivor is the one with the larger (created_at, id). A group that had nothing to merge in an earlier cycle is skipped while its content stays the same (`MEMENTO_DEDUP_SKIP_UNCHANGED`; a group whose third and fourth neighbors have equal similarity is examined every time). Topics left when the stage exceeds `DEDUP_TIME_BUDGET_MS` move to the next cycle
12. `compress_old_fragments` — groups long-unaccessed low-importance fragments by topic, then KNN-compresses
13. `embeddings_backfill` — async embedding generation for fragments with NULL embedding
14. `retro_link` — GraphLinker.retroLink() retroactively links up to 20 orphan fragments (have embedding, no links)
15. `utility_score_update`: updates scores with `importance * (1 + ln(max(access_count,1))) / age_months^0.3`. Only rows whose stored value actually changes are written, in id-ascending batches, and when `MEMENTO_UTILITY_MIN_DELTA` is above 0 rows whose difference from the stored value is at most that value are not rewritten either
16. `requeue_high_ema` — registers ema_activation>0.3 AND importance<0.4 fragments for MemoryEvaluator re-evaluation
17. `promote_anchors` — promotes fragments with access_count >= 10 + importance >= 0.8 to `is_anchor=true`. `MEMENTO_AUTO_PROMOTE_ANCHORS=false` skips only this stage with reason `disabled_by_config` (default: true).
18. `detect_contradictions`: 3-stage hybrid contradiction detection. pgvector cosine > 0.85 candidate extraction -> mDeBERTa NLI -> Gemini CLI escalation. A contradiction adds a `contradicts` link, halves the importance of the older side and closes it via `superseded_by`; an anchor on the older side is left open. Resolution records go to the `contradiction_audit` topic, which contradiction and supersession detection skip. The record function is a `rememberAudit` callback injected by `MemoryManager` through `MemoryConsolidator`; `ContradictionDetector` does not import the facade. A missing or failed callback does not roll back the resolution. Results are returned as separate `nliResolvedDirectly` and `nliSkippedAsNonContra` counts
19. `detect_supersessions`: Gemini CLI judges supersession relationships for fragment pairs with embedding similarity 0.7~0.85. GraphLinker never creates supersession from similarity alone; it links candidates above 0.7 as `related` only. Fragments are superseded only by this judgment or by an explicit `supersedes` argument to remember
20. `build_digests`: builds, by rule, a timeline for each topic group with at least 5 valid fragments and a preference profile for each group with at least 2 preference fragments into `fragment_digest` (migration-066). No LLM call. A digest whose source ids and content hashes did not change is not rewritten, and a digest not rewritten in this cycle whose sources are no longer all valid is deleted. Up to 200 groups per cycle, most recently active first. Skipped with `MEMENTO_DIGEST=off`
21. `session_lessons`: between-session consolidation. Runs only with `MEMENTO_SESSION_LESSONS=on` (default off). It picks up to 5 cases per cycle that reached a verification result, a milestone or a closing event in the last 24 hours, sends their event log to the LLM chain for lesson proposals, and stores them only as pending review (`consolidation_proposal`) with origin `consolidation`. Evidence fragments are recorded as lineage and creation as cycle change records. A proposal whose content already exists is not counted as created. With the switch off the LLM module is not loaded
22. `process_pending_contradictions` — when Gemini CLI is available, dequeues up to 10 items from Redis pending queue for re-evaluation
23. `feedback_report` — generates aggregated usefulness report from tool_feedback/task_feedback. When at least one irrelevant judgement exists, appends a cause distribution table (not_stored/search_miss/scope_leak/topic_mismatch/not_needed/other/unreported), and not_needed judgements are left out of the relevance and sufficiency denominators; the task-level section adds the outcome distribution, the number of sessions reporting an outcome, sessions judged by a human evaluator, and sessions carrying unmet requirements. It warns against over-reading the success rate when outcomes go unreported, and flags possible self-report bias when the success rate is 100% while unreported sessions outnumber reported ones
24. `feedback_calibration` — halves the importance of non-anchor fragments with zero accesses older than 90 days (floor 0.05). Skipped when Redis is not ready. Feedback does not change importance: tool_feedback adjusts the EMA of the named fragments immediately and records the judgments in `tool_feedback_fragments`
25. `prune_keyword_indexes` — removes orphaned Redis keyword indexes
26. `collect_stale_fragments` — collects fragments past their verification cycle; written to results.stale_fragments
27. `purge_stale_reflections`: among topic='session_reflect' fragments, keeps the latest 5 per type and deletes the rest with 30+ days age + importance < 0.55 (max 30 per cycle). Deleted rows go through the same cleanup as `expired_delete`
28. `gc_search_events` — garbage-collects old search events
29. `gc_consolidation_changes` — deletes consolidation change records older than 30 days. Cycles older than that cannot be rolled back
30. `gc_use_events` — deletes use events (`fragment_use_events`) older than 180 days
31. `daily_metrics` — writes per-key experience signal metrics for the finished day (UTC yesterday) into `memory_daily_metrics`: observed use rate (share of fragments returned by recall that day that got a use event that day), feedback report rate, lesson return rate, lesson helped rate and 30-day unused rate, each with numerator and denominator. Days already computed are skipped. When the 30-day unused rate's window (30 days before the day) starts before use events were first recorded (the time migration-083 was applied), the value is NULL and `detail` carries `insufficient_window` and `observed_from`, because a window that covers unrecorded time overstates the unused rate
32. `lesson_probe` — checks lessons once a day and stores the result in the `detail` of `memory_daily_metrics` (metric `lesson_probe`): lessons that are not in the same key top 5 when searched with their stored cue vector (`cue_missed`), other procedures with cosine 0.9 or more to the lesson body (`interference`), and lessons with 2 or more `not_applicable` reports (`not_applicable`). It creates no embeddings and changes no fragments, access records or EMA

**Retention mode**: automatic cleanup can be turned off per scope (`lib/memory/consolidate/RetentionGuard.js`). A scope is manual when any of these holds: global `MEMENTO_RETENTION_MODE=manual`, `key_retention_policies.auto_lifecycle=FALSE` on the whole key or on the workspace (migration-084), or a pending resume (`auto_resume_at`, or `MEMENTO_RETENTION_AUTO_AFTER` in the future). In a manual scope, `expired_delete`, `purge_stale_reflections`, the `permanent_cold` demotion, `merge_duplicates`, `semantic_dedup`, `detect_supersessions`, contradiction resolution (pending reprocessing included), `split_long_fragments`, `compress_old_fragments`, exact-duplicate closing right after a write (GraphLinker) and automatic review rejection pick no targets. A contradiction keeps its loser open with only a `contradicts` link, so it stays unresolved in the conflicts screen. With global manual, the stages that only delete or close end as `skipped` (reason `retention_manual` or `retention_resume_pending`) and `memento_lifecycle_skipped_total{stage,reason}` increases. Other work in the same stages (working memory cleanup, permanent promotion, warm to cold) and ranking signals (importance decay, EMA) keep running. `retention_expire` is a period set by an administrator and runs in manual scopes too. The period comes from the workspace row when it sets one (days or `no_expiry`), otherwise from the whole-key row. With no manual scope rows at all, target queries get no extra condition. That fact is cached for 60 seconds and cleared by key cache invalidation. Separately from the retention mode, `MEMENTO_RETENTION_PROTECT_PART_OF` (default true) makes `expired_delete`, the `permanent_cold` demotion and `compress_old_fragments` skip fragments in a live part_of group (the parent is open, an open child exists, or an open sibling points to the same parent). Semantic dedup moves links to the surviving fragment and supersession closes an old fact in favour of a newer one, so they do not get this condition.

Deleted or closed even in manual: forget, retention period expiry, working memory rows, remember `supersedes` and `slot` replacement, consolidation rollback, direct delete, merge and conflict resolution in the admin console, and CLI `cleanup --include-manual`. A `contradicts` pair made in manual is left out of automatic re-detection after switching back to auto, so it is resolved in the conflicts screen.

### compressOldFragments (KNN Batch Parallelization)

`ConsolidatorGC.compressOldFragments()` groups long-unaccessed, low-importance fragments by topic, then forms similarity groups via KNN (cosine >= 0.80) and compresses them into representative fragments. The KNN neighbor lookup uses `BATCH_SIZE=20` unit `Promise.all` parallelism. Within each batch, pgvector KNN queries for each fragment execute concurrently, significantly reducing processing time compared to linear execution as the number of target fragments grows. Individual query failures are isolated via `.catch(() => ({ rows: [] }))` so they do not block the entire batch.

---

## Session and Authentication Internals

### forget/amend/link Error Unification Pattern

The forget, amend, link, and fragment_history operations first look up the fragment via `store.getById(id, agentId, keyId, groupKeyIds)`. The SQL query includes a `key_id` condition, so other tenants' fragments are filtered out at the SELECT stage. When the result is null, the same error message is returned regardless of whether the fragment actually exists.

| Operation | Error message |
|-----------|--------------|
| `forget(id=...)` | `"Fragment not found or no permission"` |
| `amend(id=...)` | `"Fragment not found or no permission"` |
| `link(fromId=..., toId=...)` | `"One or both fragments not found or no permission"` |
| `fragment_history(id=...)` | `"Fragment not found or no permission"` |

This pattern prevents existence oracle vulnerabilities. Even if an attacker guesses another tenant's fragment ID, they cannot distinguish between "not found" and "no permission".

### injectSessionContext Helper

Exported from `lib/handlers/mcp-handler.js` and also imported for reuse in the SSE handler (`sse-handler.js`).

```js
injectSessionContext(msg, { sessionId, sessionKeyId, sessionGroupKeyIds,
                             sessionPermissions, sessionDefaultWorkspace });
```

Only operates on the `tools/call` method. First deletes client-sent `_keyId`, `_groupKeyIds`, `_sessionId`, `_permissions`, `_defaultWorkspace` fields, then re-injects them with the server's authentication result. This completely blocks any path for clients to forge session context.

### AdminEsmLoadError Sentinel Pattern

`tests/unit/admin-test-helper.js`'s `loadAdmin()` loads `assets/admin/admin.js` via Node.js `vm.runInContext`. Because admin.js is an ESM entry point (with import/export statements), the vm sandbox throws a SyntaxError since it does not support ESM syntax.

To handle this explicitly, `AdminEsmLoadError` is thrown when an ESM file is detected. Test files catch this error and switch to `describe.skip`. The guard distinguishing real errors from the sentinel:

```js
} catch (e) {
  if (!(e instanceof AdminEsmLoadError)) throw e;
}
const _describe = _adminLoaded ? describe : describe.skip;
```

Admin module tests are planned to migrate to directly importing `assets/admin/modules/*` in the future.

### updateTtlTier key_id Isolation

`FragmentWriter.updateTtlTier` accepts a `keyId` parameter and appends a `key_id` condition to the UPDATE query. This blocks cross-key access where a different API key could modify the TTL tier of fragments it does not own. When keyId is null, only master-key-owned fragments (`key_id IS NULL`) are targeted.

### Workspace Filter Propagation

`FragmentSearch._buildSearchQuery()` normalizes the `workspace` value into `sq.workspace`. `_executeSearch()` passes it to L2 (keyword/topic) search options and as the `workspace` field of the L3 `searchBySemantic` options object. `searchBySemantic` takes `(queryEmbedding, opts)` rather than positional filters, and `opts` also carries the explicit `type` / `topic` scope.

All six `FragmentReader` methods — `searchByKeywords`, `searchByTopic`, `searchBySemantic`, `searchByTimeRange`, `searchAsOf`, and `searchBySource` — support the `(workspace = $N OR workspace IS NULL)` condition. `_searchTemporal` also passes `workspace: sq.workspace` to `searchByTimeRange`.

`MemoryManager` workspace resolution priority: `params.workspace ?? params._defaultWorkspace ?? null`. `_defaultWorkspace` is read from `api_keys.default_workspace` at auth time, stored in the session, and injected as `args._defaultWorkspace` on each tool call.

### Session Auto-Recovery

When a "Session not found" or "Session expired" error occurs in the session store, the server immediately runs a re-authentication flow. On successful re-authentication, the original `sessionId` sent by the client is passed directly to `createStreamableSessionWithId` so the session is recreated under the same ID. The client experiences no interruption. Log format: `[Streamable] Session recovered with same-id: <sessionId> (keyId: ...)`.

**keyId cross-validation:** Before performing recovery, the server reads the existing session data from Redis. If the existing session is found and `session.keyId !== authResult.keyId`, it returns 403 Forbidden and refuses recovery. `recordTenantIsolationBlocked("session_recover_keyid_mismatch")` and `recordSessionRecovery("keyid_mismatch")` are called. If Redis is disabled or the existing session is absent, validation is skipped and same-ID recovery proceeds.

Legacy SSE sessions also apply a sliding window: `expiresAt` is refreshed to `now + SESSION_TTL_MS` on every validated request.

### Session Idle Reflect

`cleanupExpiredSessions` runs `autoReflect(sessionId)` for sessions that have been inactive longer than `MCP_IDLE_REFLECT_HOURS` (default 24h) before checking expiry. This prevents memory loss in long-lived sessions (30-day TTL) that accumulate activity without an intermediate reflect.

Trigger condition: `(now - session.lastAccessedAt) > idleThresholdMs` AND (`session.lastReflectedAt` is absent OR `(now - session.lastReflectedAt) > idleThresholdMs`). On success, `session.lastReflectedAt = now` is set to prevent duplicate runs. Failures are ignored and the loop continues. Metric: `mcp_session_idle_reflect_total`.

### SessionActivityTracker.getUnreflectedSessions Upper Bound

`getUnreflectedSessions(limit)` in `lib/memory/processors/SessionActivityTracker.js` scans Redis for `frag:activity:*` keys. To prevent infinite iteration over a large keyspace, a `MAX_SCANS=20` upper bound is enforced. Each SCAN call passes `COUNT 50`, so at most 20 × 50 = 1,000 keys are processed before stopping. Early exit also occurs when `limit` is reached first.

### Redis TTL Sync

`validateStreamableSession` uses the actual remaining TTL read from Redis instead of a fixed `CACHE_SESSION_TTL` when refreshing a session. As a session approaches expiration, its remaining lifetime is preserved accurately after each refresh.

### API Key State Recheck

When an MCP session opened with an API key is used, `getCachedKeyState` rereads the key's existence, `status` and `permissions` every `MEMENTO_SESSION_KEY_RECHECK_MS` (default 30000, 0 disables the recheck) (`lib/admin/key-state-cache.js`). A session whose key was deactivated or deleted is closed and receives 404 `Session not found`, and permission changes take effect in open sessions. When a key's status or permissions are changed through the admin API, or a key is deleted, `invalidateKeyState` clears the cache, and deactivation and deletion close that key's sessions in this process immediately. If the lookup fails the session keeps its stored identity.

### Session ID Receipt Policy

`MEMENTO_SESSION_ID_POLICY` (`warn`, `enforce` default) sets how session IDs are received (`lib/session-id.js`). Under `warn`, an ID received in the query string (`?sessionId=`, `?mcp-session-id=`) and the automatic recovery of an ID that does not have the server-issued format (UUID) only produce a warning log and are handled normally. Under `enforce`, a query ID receives 400 and the recovery of a non-UUID ID receives 404. UUID sessions sent in the `MCP-Session-Id` header and Legacy `/message?sessionId=` are not affected. Logs and reflect prompts show only the first 8 characters of a session ID (`lib/logging/session-ref.js`).

### SSE Disconnect

When an SSE stream closes (`res.on('close')`), the server removes only the SSE response object; the session itself is kept alive. The session persists until its Redis TTL expires, allowing a reconnecting client to resume the same session.

### OAuth security model — identities without a keyId are not master

Authentication preserves an explicit `isMaster` decision instead of inferring master access from `keyId=null`. Direct access-key and explicit auth-disabled sessions are master; API-key-bound OAuth sessions carry their key, group, workspace, and permissions. A generic non-API-key OAuth session remains `isMaster=false`. Only a server started without an access key accepts it, and even then the missing key/permission identity causes memory tools and resource reads to fail closed. The current API-key/OAuth schema does not support binding a non-default agent identity.

OAuth authentication uses `bound_key_id` via `validateApiKeyById`. A token that is not bound to a key is rejected on a server started with an access key. A raw API key is never accepted as `client_id`; `/authorize` rejects it with `invalid_client`.

### OAuth name-based client_id Binding

On `POST /register`, when the `Authorization: Bearer <API key>` header is valid:

- `client_id = "<name>_<keyIdHex8>"`: the API key `name` field plus the first 8 hex characters of the UUID as a suffix. URL-safe, unpredictable, collision-free.
- `client_name = "apikey:<keyId UUID>"`: an internal server binding marker. It reuses the existing `client_name` column of the `oauth_clients` table, with no schema change.

During `/authorize`, the registered client is looked up with `getClient(client_id)`; when `client_name` matches the `apikey:<uuid>` pattern, validity is checked with `validateApiKeyById(uuid)`. On success `bound_key_id` is recorded in codeData and propagated through `/token` issuance. `validateAccessToken` also returns `bound_key_id`.

When the header is missing or invalid, a random client_id is generated as a fallback, and the token is then rejected by the `REJECT_NONAPIKEY_OAUTH` policy.

Existing Redis tokens that registered the raw API key as client_id have `bound_key_id=null`, so they are handled normally by the second-priority `is_api_key` path (backward compatibility).

**AUTO-REGISTRATION blocked**: on `/authorize` GET, when the `redirect_uri` of an unregistered `client_id` is not in the trusted list (default trusted origins, `OAUTH_TRUSTED_ORIGINS`, `OAUTH_ALLOWED_REDIRECT_URIS`, localhost), `MCP_ALLOW_AUTO_DCR_REGISTER=false` (default) rejects it with `invalid_client` instead of registering it. Such clients must be registered in advance via `POST /register` (RFC 7591), and each block increments the `mcp_oauth_auto_register_blocked_total` counter. A `redirect_uri` in the trusted list is registered automatically, but a token that is not bound to a key is rejected by the `MCP_REJECT_NONAPIKEY_OAUTH` policy. A `client_id` in raw API key format is only verified as a key and is not stored as a client row.

**Direct ACCESS_KEY use**: the `Authorization: Bearer <ACCESS_KEY>` header is handled by `safeCompare` before the OAuth branch, so it is unrelated to the branches above.

### OAuth refresh_token is_api_key Propagation

When refreshing a token via `POST /token` with `grant_type=refresh_token`, the `is_api_key` flag from the original token is propagated to the newly issued access_token and refresh_token. API key-based clients retain the same isolation context after a refresh.

### SESSION_TTL_MINUTES Default

The `SESSION_TTL_MINUTES` environment variable defaults to 43200 minutes (30 days). Sessions use a sliding window: the TTL is extended on every tool use, so sessions expire only after 30 days of inactivity. Actively used sessions effectively never expire.

### initialize request pre-auth IP rate limit

`handleMcpPost` applies an IP-based rate limit to session-less (`!sessionId`) `initialize` requests before calling `_createInitializeSession()` (and the authentication / `api_keys` lookup inside it). When `rateLimiter.allow(clientIp, null)` returns false, the handler immediately returns 429 (with a `Retry-After` header) and increments the `mcp_initialize_ip_rate_limited_total` counter via `recordInitializeIpRateLimited()`. The goal is to stop a burst of unauthenticated initialize requests from reaching the DB lookup stage.

This pre-check uses the IP bucket with `keyId=null`; `DualRateLimiter`'s IP bucket and key bucket are independent (an authenticated key bucket for the same IP is consumed separately). Initialize requests that pass the pre-check are excluded from the later general rate-limit branch (`!isInitializeRequest(msg) && !rateLimiter.allow(clientIp, sessionKeyId)`), so the same IP bucket is not double-consumed. `GET /sse` (legacy SSE connection) is also limited per client IP using the same IP bucket (`RATE_LIMIT_PER_IP`) and returns 429 with `Retry-After` when exceeded. Each rejection increments the `mcp_sse_rate_limited_total` counter (no labels) and writes one warning line that carries no client-supplied values.

---

## EmbeddingCache (Query Embedding Cache)

Caches query text embedding vectors in Redis within `FragmentSearch._searchL3()` to reduce latency on repeated searches.

**Key pattern:** `emb:q:{first 16 chars of SHA-256}`. Identical query text always maps to the same key.

**Value format:** `Float32Array` is binary-serialized to `Buffer` for storage. On retrieval, it is deserialized back to `number[]`.

**TTL:** Default 3600 seconds (1 hour). Adjustable via the constructor's `ttlSeconds` option.

**Fault isolation:** All Redis calls are wrapped in try-catch, returning null/ignored on failure. Cache failures do not block the search flow. When Redis is not configured (status === "stub"), it always operates as a cache miss.

---

## Embedding Call Hardening (`lib/memory/embedding/embedding.js`)

Both `generateEmbedding` and `generateBatchEmbeddings` wrap external embedding API calls with two layers.

**Per-call absolute timeout:** `client.embeddings.create()` is called with `AbortSignal.timeout(EMBEDDING_TIMEOUT_MS)` (default 8000ms). The OpenAI-compatible client's own retry logic (`EMBEDDING_MAX_RETRIES`, default 0) defaults to 0 so it does not stack with this timeout — enabling retries would let semaphore hold time accumulate as timeout × retry count.

**Process-wide concurrency semaphore:** `getSemaphore("embedding", EMBEDDING_CONCURRENCY, EMBEDDING_SEM_WAIT_MS)` (`lib/llm/util/semaphore.js`) caps concurrent calls (6 slots by default, FIFO wait queue). When acquiring a slot exceeds `EMBEDDING_SEM_WAIT_MS` (default 3000ms), the call is rejected and `recordEmbeddingSemaphoreWaitExceeded()` increments the `mcp_embedding_semaphore_wait_exceeded_total` counter. This prevents embedding service latency from propagating into the process-wide request queue.

Call order is `acquire() → embeddings.create(with timeout) → release()`, with `release()` guaranteed in a `finally` block.

---

## Reranker (Cross-Encoder Reranking)

A cross-encoder re-scores the front of the final recall ranking (`computeRecallScore`): `RERANKER_WINDOW` candidates, 30 by default and 10 for `multilingual-small`. The best `RERANKER_TOP_K` go first and the remaining candidates follow in their original order. The token budget is filled in the reranked order. `preloadReranker()` is called asynchronously at server startup to prepare the model before the first recall request.

**Dual mode:**
- `RERANKER_URL` set: external HTTP service. Requests are sent as `POST /rerank { query, texts[], documents[] }` with both fields included; responses may be either `{ scores[] }` or the TEI (text-embeddings-inference) style `[{ index, score }]` array. `/health` only checks the status code, so an empty body (TEI) is accepted.
- Not set: `@huggingface/transformers` + ONNX in-process

**In-Process Model Selection (`RERANKER_MODEL`):**

| Value | Model | Size | Language | Recommended for |
|-------|-------|------|----------|-----------------|
| `minilm` (default) | Xenova/ms-marco-MiniLM-L-6-v2 | ~80MB | English only | English users |
| `multilingual-small` | Horizon-Labs/multilingual-reranker-small | ~270MB (q8) | multilingual (incl. Korean) | Korean and multilingual users |
| `bge-m3` | onnx-community/bge-reranker-v2-m3-ONNX | ~280MB (q4) | 100+ languages (incl. Korean) | GPU-backed external service |

**The in-process reranker is disabled by default (`MEMENTO_RERANKER_ENABLED=true` to enable)** because re-scoring 10 candidates takes about half a second on CPU. With the multilingual model `multilingual-small` the ranks change as follows (embedding `multilingual-e5-small`, storage times spread over a year).

| Data | Reranker | Rank 1 | Top 5 | Top 10 |
|-|-|-|-|-|
| Korean goldset, 100 questions | off | 87.0% | 96.0% | 99.0% |
| | on | 98.0% | 99.0% | 99.0% |
| Held-out data not used for tuning, 27 questions | off | 63.0% | 81.5% | 85.2% |
| | on | 85.2% | 85.2% | 85.2% |

Median recall time goes from 46-119ms to 456-631ms.

> Choose `multilingual-small` for Korean or mixed-language memories. `minilm` was trained only on the English MS MARCO dataset, cannot judge non-English query-document pairs, and lowers their ranks when enabled. `bge-m3` takes several seconds to rerank 30 candidates on CPU, so run it behind a GPU-backed external service configured through `RERANKER_URL`. External rerankers work regardless of the switch.

**Policy after external failures (`RERANKER_EXTERNAL_FALLBACK`):** After 3 consecutive failures, one of two policies applies.
- `skip` (default): does not switch to in-process; external calls are simply skipped for `RERANKER_EXTERNAL_COOLDOWN_MS` (default 60s), and `rerank()` returns the candidates in the order it received them. This avoids shifting the bottleneck onto the CPU-heavy in-process model during a traffic burst. After the cooldown expires, the next recall retries the external call once; success resumes normal operation, failure re-enters cooldown.
- `inprocess` (opt-in, the previous default behavior): switches to in-process ONNX mode. Stays in-process until server restart even after the external service recovers.

In either mode, if scores cannot be retrieved, the candidates are returned in their original order (graceful degradation).

**Final score:** `sigmoid(logit) * recency_boost`. `recency_boost = 1 + 0.2 * (recency - 0.5)`, where recency decays linearly from 1.0 to 0.1 over 365 days since creation (boost range [0.92, 1.1]).

---

## QuotaChecker (Fragment Quota Check) Cache-First Path

`QuotaChecker.check(keyId)` judges in two tiers on remember() entry.

1. **Tier 1 — cache judgment (no lock):** looks up current usage via `getUsage(keyId)` (10-second TTL in-memory cache). If `limit === null` (unlimited), passes immediately. If `remaining` is greater than `QUOTA_NEAR_LIMIT_MARGIN` (default 10), it increments the `mcp_quota_cache_pass_total` counter via `recordQuotaCachePass()` and passes with no transaction.
2. **Tier 2 — precise check (only near the limit):** if `remaining` is at or below the margin, falls through to the existing transaction path that locks the row with `SELECT … FOR UPDATE` and re-verifies the COUNT. On overflow, it rolls back and throws `fragment_limit_exceeded`. On success, it calls `invalidateUsageCache(keyId)` right after COMMIT — this prevents the next check from reusing a stale count now that one more fragment is about to be inserted, forcing the next call to re-fetch the latest COUNT.

Most requests, being far from their limit, are processed without a FOR UPDATE lock, reducing remember() contention; the lock is taken only in the near-limit range where accuracy matters.

---

## TemporalLinker (Time-Based Auto-Linking)

Runs asynchronously in the `MemoryManager._autoLinkOnRemember()` chain on every `remember()` call. Creates `temporal` links between the new fragment and existing fragments within ±24h that share the same `topic` (up to 5 links).

**Weight formula:** `max(0.3, 1.0 - hours/24)` — 0h=1.0, 12h=0.5, 24h=0.3.

**API key isolation:** `options.keyId` is forwarded as `key_id = ANY($n)` in the SQL query so that fragments owned by other API keys are never linked. Key scope SQL conditions are generated by the shared helper `keyScopeClause(params, column, { keyId, groupKeyIds })` in `lib/memory/keyScope.js`. GraphLinker, FragmentSearch, `getById`, `findCaseIdBySessionTopic`, `findErrorFragmentsBySessionTopic`, and all other paths requiring key filtering are unified through this helper.

`fragment_links.weight` is a real-typed column supporting float weights (migration-023).

---

## CaseEventStore

A dedicated store that records and queries semantic milestones in the case_events table. Injected into `MemoryManager` and used through the `reconstructHistory()` path.

**Key methods:**

| Method | Description |
|--------|-------------|
| `append(event)` | Records a new event. `event` requires `case_id`, `event_type` and `summary` and accepts `session_id`, `entity_keys`, `source_fragment_id`, `source_search_event_id` and `key_id`. sequence_no is `MAX(sequence_no) + 1` within the same case_id, and when a source fragment exists its agent_id and workspace are recorded on the event |
| `addEdge(fromId, toId, edgeType, confidence)` | Adds a DAG edge between events |
| `addEvidence(fragmentId, eventId, kind)` | Records a fragment-event evidence join |
| `getByCase(caseId, opts)` | Queries event list scoped to a case (occurred_at ascending) |
| `getBySession(sessionId, opts)` | Queries event list scoped to a session |
| `getEdgesByEvents(eventIds)` | Batch queries all edges for a list of event IDs |

**9 event_types:**

- `milestone_reached` — Goal milestone reached
- `hypothesis_proposed` — Hypothesis proposed
- `hypothesis_rejected` — Hypothesis rejected
- `decision_committed` — Decision committed
- `error_observed` — Error observed
- `fix_attempted` — Fix attempted
- `verification_passed` — Verification passed
- `verification_failed` — Verification failed
- `case_closed`: closing event recorded when `amend` changes a fragment with a case_id to resolved

**Ordering:** Inside one transaction the sequence_no is set with `SELECT COALESCE(MAX(sequence_no), -1) + 1` before the INSERT. Because the isolation level is READ COMMITTED, sequence_no values can collide when events are inserted into the same case concurrently, and ordering is preserved by `created_at`. An `event_type` that is not in `CASE_EVENT_TYPES` is rejected.

---

## HistoryReconstructor

Collects fragments and events based on `case_id` or `entity` keywords and reconstructs a chronological narrative. Called from `MemoryManager.reconstructHistory()`.

**`reconstruct(params)` return structure:**

| Field | Description |
|-------|-------------|
| `ordered_timeline` | Fragment list (created_at ascending) |
| `causal_chains` | Causal chain array projected via BFS |
| `unresolved_branches` | List of unresolved branches |
| `supporting_fragments` | Evidence fragments for causal chains |
| `case_events` | Event list for the given case/session |
| `event_dag` | case_event_edges DAG representation |
| `summary` | Narrative summary text |

**BFS causal chain algorithm:**

Constructs a unified graph from `caused_by` / `resolved_by` edges in `fragment_links` and edges of the same types in `case_event_edges`. Performs BFS from start nodes to extract all reachable causal chains. Cycles are blocked via a visited set.

**Unresolved branch detection:**

Collected via OR of these two conditions:
- Fragments with `fragments.resolution_status = 'open'`
- Events with `case_events.event_type = 'error_observed'` that have no outgoing `resolved_by` edge

---

## ReconsolidationEngine (Dynamic Link Updates)

`lib/memory/link/ReconsolidationEngine.js` dynamically updates the weight and confidence of fragment_links and records change history in the link_reconsolidations table.

**reconsolidate(linkId, action, opts) — 5 actions:**

| action | weight delta | confidence delta | additional effect |
|--------|-------------|-----------------|------------------|
| reinforce | +0.2 | +0.05 | |
| decay | -0.15 | -0.1 | |
| quarantine | -0.3 | -0.1 | quarantine_state = 'soft' |
| restore | +0.3 | +0.05 | quarantine_state = 'released' |
| soft_delete | 0 | 0 | deleted_at = NOW() |

Weight is clamped to [0, 2]; confidence is clamped to [0, 1].

**Rate-limit:** decay/quarantine actions on the same link_id are blocked for 60 seconds (in-memory Map, lastDecayAt).

**quarantineAdjacentLinks(fromId, toId, keyId):** Called by ConflictResolver on contradicts detection. Soft-quarantines all related/temporal links between the two conflicting fragments.

**ENABLE_RECONSOLIDATION env var:** Must be set to `true` to activate (default: false). When disabled, neither tool_feedback nor ConflictResolver calls reconsolidate.

---

## EpisodeContinuityService (Episode Continuity)

`lib/memory/processors/EpisodeContinuityService.js` inserts a case_events milestone on reflect() calls and connects it to the previous episode via a preceded_by edge.

**linkEpisodeMilestone(episodeFragmentId, agentId, keyId, sessionId):**

1. Queries the first 200 characters of the fragment as summary, and its workspace and topic to decide the chain scope (only within the agent_id and key_id scope)
2. Inserts a milestone_reached event into case_events (ON CONFLICT idempotency_key DO NOTHING — deduplication)
3. The chain scope is the workspace when present, otherwise the topic. When neither exists no chain is created (prevents cross-project mislinking)
4. Reads the previous milestone eventId of the scope (`agentId:keyId:scopeType:scopeValue`) from the cache, or from the DB excluding the event just inserted when absent. If found, inserts a preceded_by edge
5. Stores the current eventId in the per-scope cache (insertion-order LRU, capped at `MAX_TRACKED_SCOPES=1000`, TTL `EPISODE_CONTINUITY_CACHE_TTL_MS` default 5000ms. Re-insertion refreshes an entry's position; the oldest entry is evicted once the cap is exceeded)

**idempotency_key format:** `milestone:{agentId}:{sessionId}:{fragmentId}` — prevents duplicate events on server restart.

Called fire-and-forget after MemoryManager.reflect() completes. Failures do not affect the reflect result.

---

## SpreadingActivation (Spreading Activation)

`lib/memory/signals/SpreadingActivation.js` proactively activates relevant fragments from the current conversation context (contextText). Based on the ACT-R Spreading Activation model.

**activateByContext(contextText, agentId, keyId, sessionId):**

1. Extracts up to 8 keywords from contextText via FragmentFactory.extractKeywords()
2. Queries seed fragments (up to 10) via keywords GIN index (valid_to IS NULL, key_id isolation applied)
3. Runs 1-hop graph spread via fetchGraphNeighbors() (up to 10 fragments)
4. Queues activated fragment IDs in activationQueue → drainQueue() updates activation_score +0.1, accessed_at/access_count

**Cache:** 10-minute TTL keyed by `{agentId}:{keyId}:{sessionId}`. Prevents duplicate activation of already-activated fragments within the same session.

Called fire-and-forget from MemoryManager.recall(). Only active when `ENABLE_SPREADING_ACTIVATION=true` (default: false).

---

## Contradiction Detection Pipeline

A 3-stage hybrid architecture that suppresses O(N^2) LLM comparison costs while maintaining precision.

```
On new fragment storage
       |
pgvector cosine similarity > 0.85 candidate filter
       |
mDeBERTa NLI (in-process ONNX / external HTTP service)
  +-- contradiction >= 0.8  -> Immediate resolution (superseded_by link + valid_to update)
  +-- entailment   >= 0.6   -> Confirmed unrelated (no link created)
  +-- Other (ambiguous)     -> Gemini CLI escalation
       |
Temporal axis (valid_from/valid_to, superseded_by) preserves existing data
```

- **Cost efficiency**: 99% of candidates handled by NLI; LLM calls occur only for numerical/domain contradictions
- **Presentation order**: the A/B order of the two fragments sent to the LLM is set by a hash of the id pair. A pair always gets the same order, and neither the new fragment nor the smaller id always goes first
- **Zero data loss**: Temporal columns manage versioning instead of deleting fragments
- **Implementation files**: `lib/memory/signals/NLIClassifier.js`, `lib/memory/consolidate/MemoryConsolidator.js`
- **Environment variable**: When `NLI_SERVICE_URL` is unset, ONNX in-process is used automatically (~280MB, downloaded on first run)

---

## Smart Recall

Three auto-learning subsystems operate in the remember/recall pipeline.

### ProactiveRecall (RememberPostProcessor)

The final stage of the remember() post-processing pipeline. Performs L1/L3 search using the stored fragment's keywords, and creates `related_to` links when keyword overlap with existing fragments >= 0.5.

- Search: `FragmentSearch.search({ keywords, tokenBudget: 400, fragmentCount: 5 })`
- Link criteria: `|shared_keywords| / max(|new_kw|, |candidate_kw|) >= 0.5`
- Fire-and-forget: tracked via `_proactiveRecallPromise` (for test stability)
- No embedding used: embeddings have not yet been generated at remember() time, so only the keyword path is used

### CaseRewardBackprop (CaseEventStore -> CaseRewardBackprop)

When a verification event is added to case_events, atomically adjusts the importance of the evidence fragments linked to that event (fragment_evidence `supports`, `produced_by`). The reward is `delta x confidence`, and `contradicts` evidence is excluded.

- SQL: `UPDATE fragments f SET importance = LEAST(1.0, GREATEST(0.0, f.importance + $delta * w.confidence)) FROM (SELECT fragment_id, MAX(confidence) ... FROM fragment_evidence WHERE event_id = $1 AND kind IN ('supports','produced_by') GROUP BY fragment_id) w WHERE ...`. A fragment with several evidence rows is adjusted once, with its highest confidence
- Concurrency: UPDATE FROM is atomic via row locking. No read-modify-write race condition.
- Trigger: fire-and-forget after `CaseEventStore.append()` writes the event and its evidence in one transaction and commits, so the reward never runs before the evidence exists
- Singleton: `getBackprop()` (shared for server lifetime)
- Environment variable: `MEMENTO_CASE_BACKPROP_ENABLED=true` is required to activate (default: false). Also exported as the `CASE_BACKPROP_ENABLED` constant from `lib/config.js`. When disabled, the backprop call after append() is treated as a no-op.

### SearchParamAdaptor (FragmentSearch -> SearchParamAdaptor)

Records result counts for each search call in the `search_param_thresholds` table and atomically adjusts minSimilarity via a DB-level CASE expression.

- Table: `agent_memory.search_param_thresholds` (migration-029, 099)
- Key: `(key_id, query_type, hour_bucket, embedding_model)` — key_id=-1 for master/global default. Only rows of the current embedding model are read
- Learning: applied after `sample_count >= 50`
- Adaptation: `avg_result < 1 -> -0.01`, `avg_result > 8 -> +0.01` (symmetric, [0.10, 0.60])
- UPSERT: single INSERT...ON CONFLICT DO UPDATE without SELECT (TOCTOU-free)
- Integration: Promise attached in `_buildSearchQuery()`, awaited in `_searchL3()`

---

## Symbolic Memory Layer Internals

The Symbolic Memory Layer section in architecture.md covers the overall design. This chapter focuses on implementation details of each module.

### SymbolicMetrics

`lib/symbolic/SymbolicMetrics.js`. Registers 4 prom-client metrics immediately on module load:
- `memento_symbolic_claim_extracted_total` (labels: extractor, polarity)
- `memento_symbolic_warning_total` (labels: rule, severity)
- `memento_symbolic_gate_blocked_total` (labels: phase, reason)
- `memento_proactive_gate_verdict_total` (labels: current, proposed)
- `memento_symbolic_op_latency_ms` histogram (labels: op, buckets: 1~500ms)

Four helper methods unify external calls: `recordClaim(extractor, polarity)`, `recordWarning(rule, severity)`, `recordGateBlock(phase, reason)`, `observeLatency(op, ms)`. Supports both singleton `symbolicMetrics` export and DI injection simultaneously.

### ClaimExtractor

`lib/symbolic/ClaimExtractor.js`. Calls `MorphemeIndex.tokenize` asynchronously and falls back to whitespace splitting on failure. Polarity determination priority is `uncertain > negative > positive`; when a negative marker is present, positive markers co-existing are still resolved as negative. The original text and a whitespace-removed version are both checked simultaneously to absorb whitespace variations. Rule-based extractor confidence range is 0.5~0.8; the uncertain interval is 0.4~0.5.

### ClaimStore

`lib/symbolic/ClaimStore.js`. Uses `TEXT key_id` and applies `key_id IS NOT DISTINCT FROM $N` pattern for tenant isolation in all queries. This operator treats NULL=NULL as true, handling master (NULL) and tenant (TEXT) in a single branch without divergence. The prohibited `(key_id IS NULL OR key_id = $N)` pattern is not used.

At the `insert` entry point, a `fragment.key_id !== ctx.keyId` mismatch is checked and a `TENANT_ISOLATION_VIOLATION` exception is thrown. `findPolarityConflicts` queries positive↔negative pairs on the same (subject, predicate, COALESCE(object,'')) tuple based on a confidence threshold. Two partial unique indexes replicated in migration-032 (one for master NULL, one for tenant TEXT) block cross-tenant leakage through the ON CONFLICT path.

### ClaimConflictDetector

`lib/symbolic/ClaimConflictDetector.js`. Delegates SQL logic to `ClaimStore.findPolarityConflicts` and is solely responsible for severity calculation, metrics recording, and result normalization (single responsibility). Severity determination: 1 conflict → `low`, 2~3 → `medium`, 4 or more → `high`. ClaimStore exceptions are absorbed here, returning `degraded=true` to avoid blocking the neural path fallback. DI: `({ claimStore, metrics })`.

### LinkIntegrityChecker

`lib/symbolic/LinkIntegrityChecker.js`. Reuses the `sessionLinker.wouldCreateCycle(fromId, toId, agentId, keyId)` 4-arg signature. `DIRECTIONAL_RELATIONS = {caused_by, resolved_by, superseded_by, preceded_by}` — types outside this set early-return, avoiding unnecessary cycle checks for undirected links. Advisory only: `hasCycle=true` does not block. DI: `({ sessionLinker })`.

### ExplanationBuilder

`lib/symbolic/ExplanationBuilder.js`. The `annotate(fragments, searchContext)` entry point returns an immutable copy (`{ ...fragment, explanations: reasons }`) via `fragments.map`. The original fragment object (Hot Cache, shared reference with FragmentStore) is never mutated. `reasonBuilder` is replaceable via DI; the default is `buildReasonCodes` from `rules/v1/explain.js`. Empty input returns no-op to minimize GC load. The singleton `explanationBuilder` export is shared with `FragmentSearch`.

### PolicyRules

`lib/symbolic/PolicyRules.js`. Implements 5 predicates as pure synchronous functions:
1. `decisionHasRationale`: for decision type, `linked_to >= 2` or `RATIONALE_REGEX` match
2. `errorHasResolutionPath`: for error type, `CAUSE_FIX_REGEX` match or `resolution_status` present
3. `procedureHasStepMarkers`: for procedure type, step markers (`STEP_MARKER_REGEX`) or a cause and its fix
4. `caseIdHasResolutionStatus`: fragment whose case_id came from the caller and that is missing `resolution_status`
5. `fragmentHasWorkspace`: no workspace from the argument, the session or the key default

`check(fragment)` returns: `[{ rule, severity, detail, ruleVersion }]`. No DB queries; pure JS synchronous.

### CbrEligibility

`lib/symbolic/CbrEligibility.js`. Applies 4 constraints decidable synchronously from in-memory fragment fields without asynchronous DB queries: `tenant_match`, `has_case_id`, `not_quarantine` (quarantine_state !== 'soft'), `resolved_state` (resolution_status is `resolved` or null/undefined). For each blocked fragment, calls `symbolicMetrics.recordGateBlock('cbr', reason)`. DI: `({ metrics })`.

### 2 Rule Files (lib/symbolic/rules/v1/)

**explain.js**: `buildReasonCodes(fragment, searchContext)` function. Input: fragment (including searchPath, layerLatency metadata) + searchContext. Output: array of up to 3 reason codes. L3 morpheme path → `direct_keyword_match`, pgvector L2 → `semantic_similarity`, graph 1-hop → `graph_neighbor_1hop`, timeRange match → `temporal_proximity`, case cohort → `case_cohort_member`, EMA activation (`>= 0.5`) → `recent_activity_ema`.

**proactive-gate.js**: `evaluateProactiveGate({ source, target, keyId }, _ctx)`. Checks in cost-ascending order: `invalid_target` → `quarantine` → `cohort_mismatch` → `workspace_mismatch` → `case_policy` → `polarity_conflict`. `ClaimConflictDetector` throws are fail-open (returns allowed=true). Returns: `{ allowed, reason, ruleVersion }`.

### RememberPostProcessor 8-Stage Pipeline and _extractSymbolicClaims Invocation Path

The `run()` method in `lib/memory/write/RememberPostProcessor.js` executes 8 stages sequentially. Stage 8 is Symbolic claim extraction, proceeding as `this._symbolicClaimPromise = this._extractSymbolicClaims(...).catch(...)` fire-and-forget. It does not block the main pipeline; failures do not affect memory storage.

`_extractSymbolicClaims(fragment, { agentId, keyId })`: `SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.claimExtraction` guard → `ClaimExtractor.extract` → `ClaimStore.insert`. TENANT_ISOLATION_VIOLATION exceptions call `symbolicMetrics.recordGateBlock("claim_extraction", "tenant_violation")` and are then swallowed. On successful claim, `symbolicMetrics.recordClaim(extractor, polarity)` is called.

### FragmentSearch Hook Chain Insertion Points

Three hooks run in order inside `search()` in `lib/memory/read/FragmentSearch.js`, right after the probabilistic result:
1. **shadow hook**: `SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.shadow` → records `symbolicMetrics.observeLatency("shadow_recall", ...)` only
2. **explain hook**: `SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.explain` → `explanationBuilder.annotate(clean, { searchPath, layerLatency, query, caseContext })`
3. **cbr filter**: `SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.cbrFilter && sq.caseId` → `cbrEligibility.filter(clean, sq)`. Pre-filter `rawResultCount` is preserved separately to protect the SearchParamAdaptor learning signal.

### ConflictResolver.checkAssertionConsistency and validationWarnings Addition

`checkAssertionConsistency` in `lib/memory/write/ConflictResolver.js` runs the Jaccard pipeline (`JACCARD_THRESHOLD=0.3`, up to 10 fragments within a 7-day window) together with a symbolic polarity conflict check. Within the `SYMBOLIC_CONFIG.enabled && SYMBOLIC_CONFIG.polarityConflict` guard, `ClaimConflictDetector.detectPolarityConflicts` is called; exceptions are logged with logWarn and swallowed. `conflictWith` IDs found in polarity conflicts are merged into `supersedeCandidates`. The return type is a 3-tuple `{ assertionStatus, supersedeCandidates, validationWarnings }`, returning `validationWarnings: []` as an empty array when the flag is off.

---

## MCP 2025-06-18 Spec Compliance

### Session 404 Response

The MCP 2025-06-18 spec requires the server to return HTTP 404 for requests that carry a sessionId after the server has terminated that session.

Implementation: `lib/handlers/mcp-handler.js#handleMcpPost`

When a `sessionId` header is present but `validateStreamableSession` fails, HTTP 404 + JSON-RPC `-32000 "Session not found"` is returned on the following two paths:

- `reason === "Session not found"` && authentication failure: the session does not exist and re-authentication also fails, so recovery is not possible
- `reason === "Session expired"` && authentication failure: the session has expired and recovery is not possible

When authentication succeeds (recoverable), the request proceeds through the same-ID re-creation path and no 404 is returned. A keyId mismatch returns 403.

Metric: `mcp_session_404_total` (no labels)

### API Key Store Lookup Failure Metrics

When an `api_keys` lookup fails before a key decision can be made, `mcp_auth_store_errors_total{operation}` is incremented. `operation` takes three values: `validate_raw_key` (raw key lookup), `validate_by_id` (key id lookup) and `session_recheck` (key state recheck of an open session). Initialize and session auto-recovery that could not be decided are also counted in `memento_auth_denied_total{reason="store_unavailable"}`. When a session recheck lookup fails the session keeps its stored identity, lookups for the same key are skipped for 5 seconds, and the warning and metric are emitted once in that window.

### Origin Header Validation (DNS rebinding defense)

With `MCP_STRICT_ORIGIN=true`, `isOriginAllowed(req)` is evaluated at the top of the POST/GET/DELETE `/mcp` entry points. The function lives in `lib/handlers/_common.js`.

Allowed when:
- No Origin header (non-browser clients such as CLI/curl)
- `STRICT_ORIGIN=false` (default, opt-in)
- The Origin is in the allowlist: `https://claude.ai`, `https://chatgpt.com`, `https://platform.openai.com`, the `OAUTH_TRUSTED_ORIGINS` list, the `ALLOWED_ORIGINS` Set

Rejected when: any other Origin -> HTTP 403 + JSON-RPC `-32000 "Origin not allowed"`

Metric: `mcp_origin_rejected_total` (label: `origin`)

### initialize Protocol Version Negotiation

The result of `initialize` negotiation (`negotiateProtocolVersion`) is always one of the supported list (2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05). With no version specified the newest supported version (the default) is used, and a value in the supported list is used as is. A value that is not in YYYY-MM-DD format negotiates to the oldest supported version, and a well-formed date that is not in the list negotiates to the closest supported version at or below it (the oldest when none). The `requested_version` and `negotiated_version` label values of `mcp_protocol_version_negotiations_total` are a supported version, `none` (not specified) or `other` (any other value).

### MCP-Protocol-Version Header Validation

After initialize, the `MCP-Protocol-Version` header is checked on every request. Implementation: `lib/handlers/mcp-handler.js#handleMcpPost`

Processing order:
1. `method === "initialize"`: header validation is skipped (pre-negotiation stage)
2. No header: spec fallback uses `2025-03-26`, an info log is written, and the request passes
3. Header present and not in `SUPPORTED_PROTOCOL_VERSIONS`: HTTP 400 + `-32000 "Unsupported protocol version"`
4. Header present and different from the session `negotiatedVersion`: the request is not rejected; the session value is reset to the header value and the request passes. Metric `mcp_protocol_version_reanchored_total` (labels: `from`, `to`)
5. Pass: the existing path continues

`negotiatedVersion` storage: after `dispatchJsonRpc` completes, `result.protocolVersion` of the initialize response is stored in `streamableSessions.get(sessionId).negotiatedVersion`.

The session data field `negotiatedVersion` is initialized to `null` in `lib/sessions.js#createStreamableSessionWithId`.

Metric: `mcp_protocol_version_rejected_total` (label: `version`)

### Session-less Non-initialize Requests

A request other than initialize that arrives without a session ID is not dispatched; the handler answers HTTP 400 with JSON-RPC `-32000 "Session required. ..."`. Implementation: `lib/handlers/mcp-handler.js#handleMcpPost`

A client that tries the MCP 2026-07-28 revision first falls back to initialize when the 400 body is not an error defined by that revision (`-32020` HeaderMismatch, `-32021` MissingRequiredClientCapability, `-32022` UnsupportedProtocolVersion). `-32000` lies in the implementation-defined range (`-32000` to `-32019`), so this response identifies a legacy server. The server emits no code in the `-32020` to `-32099` range and does not handle `server/discover` (`tests/structure/protocol-era.test.js`).

Independently of the response, `classifyModernProtocolAttempt` records whether the MCP-Protocol-Version header is outside the supported list (`header`), whether `params._meta` carries `io.modelcontextprotocol/protocolVersion` (`meta`), or both (`header_and_meta`). For an array (batch) body, the `meta` signal applies when any element carries the `_meta` version, and the request is counted once.

Metric: `memento_modern_protocol_attempts_total` (label: `signal`)

---

## Mode System Internals

### ModeRegistry Initialization

On server startup, `initModeRegistry()` reads all `lib/memory/modes/*.json` files and populates an in-memory Map. Four presets are shipped by default.

| Preset | Blocked Tools | Use Case |
|--------|-------------|---------|
| `recall-only` | remember, batch_remember, amend, forget, link, unlink, reflect, memory_consolidate | Read-only clients |
| `write-only` | recall, context, reconstruct_history, graph_explore, fragment_history, search_traces, memory_stats | Write-only pipelines |
| `onboarding` | (none; all tools exposed + beginner guide via `skill_guide_override`) | New-user guidance |
| `audit` | remember, batch_remember, amend, forget, link, unlink, reflect (requiresMaster=true) | Master-key audit sessions |

Each JSON file schema: `{ name, description, excluded_tools[], fixed_tools[], skill_guide_override?, requiresMaster? }`.

### Session Mode Resolution Priority

`_resolveMode(req, msg, dbDefaultMode, keyId)` determines the mode in this order:

1. `X-Memento-Mode` request header (highest priority) — applied if the value is a registered preset name, otherwise null
2. `params.mode` field in an `initialize` request
3. `api_keys.default_mode` DB column (migration-034)

The resolved mode is stored in the session object and reused for all subsequent requests within the same session.

### tools/list Filtering

`filterTools(tools, presetName, isMaster)` removes tools in the `excluded_tools` set and returns the filtered list. Presets with `requiresMaster=true` apply only to explicitly authenticated master sessions (`isMaster === true`). API-key sessions ignore master-only presets but still apply permission and master-only tool filtering.

When assembling the `get_skill_guide` response, `getSkillGuideOverride(presetName, isMaster)` returns the `skill_guide_override` string from the preset. If present, this overrides the default skill guide text.

---

## RecallSuggestionEngine Internals

`lib/memory/read/RecallSuggestionEngine.js`. Called after `MemoryManager.recall()` completes in a fail-open manner. On exception, returns null so the recall response itself is unaffected.

The engine injects a `_suggestion` field into the recall response as a non-invasive hint. Four rules are evaluated in priority order; the first match returns immediately (no duplicate suggestions).

| Rule Code | Detection Condition | Recommended Tool |
|-----------|-------------------|-----------------|
| `repeat_query` | Same key sends the same search conditions ≥3 times within 5 minutes | reconstruct_history or graph_explore |
| `empty_result_no_context` | 0 results + no contextText | recall (add contextText) |
| `page_cut_by_budget` | count given + no tokenBudget + budget returned fewer items | recall (continue with nextCursor) |

The `repeat_query` rule counts calls per key and search conditions over the past 5 minutes in process memory. Cursor calls are not counted.

---

## Affective Tagging Internals

`fragments.affect` column (migration-034). Allowed enum: `neutral | frustration | confidence | surprise | doubt | satisfaction`. Default: `neutral`.

- **Write path**: `FragmentWriter` calls `sanitizeAffect(value)` to coerce any value outside the allowed enum to `neutral` before INSERT/UPDATE.
- **Search filter**: `FragmentReader` search methods accept an `affect` parameter. A single string applies `= $N`; an array applies `= ANY($N::text[])`.
- **Index**: `idx_frag_affect` partial index (`affect IS NOT NULL AND affect != 'neutral'`) indexes only non-neutral values (the minority), keeping index size minimal while preserving query performance for filtered searches.

---

## Tool Meta Registry Internals

Each `TOOL_REGISTRY` entry in `lib/tool-registry.js` has a `meta` field. `meta` is used inside the server and is not included in the tool definitions (name, description, inputSchema) of `tools/list` responses.

| Field | Type | Description |
|-------|------|-------------|
| `capabilities` | string[] | Functional labels describing what the tool does |
| `riskLevel` | `"safe"` \| `"caution"` \| `"destructive"` | Risk grade of the tool |
| `requiresMaster` | boolean | Whether the tool requires a master key. A tool with `true` is left out of `tools/list` and the OpenAPI tool list for non-master sessions, and `tools/call` is rejected unless the session is a master session |
| `beta` | boolean | Whether the tool is experimental |
| `idempotent` | boolean | Whether the tool is safe to retry |

The `x-mcp-tools` list of `GET /openapi.json` holds the tool list matching the authentication level, and master-only tools appear only for master authentication.

---

## Token-Based Session Reuse Internals

When the same Bearer token is used for consecutive `initialize` requests, the server reuses the existing active session instead of creating a new one.

**Cache key derivation (`deriveTokenKey`):**

```
hash = sha256(bearer_token).hex[:16]
tokenKey = "{keyId|'master'}:{hash}"
Redis key = "token_session:{tokenKey}"
```

The raw token is never stored; only the sha256 truncated hash is used as the key.

**Session reuse flow:**

1. On `initialize`, derive `tokenKey` from the request
2. `getSessionIdByToken(tokenKey)` → look up existing sessionId in Redis
3. If a valid session exists, return the same sessionId (no new session created)
4. If no session or expired, create a new session and call `bindTokenToSession(tokenKey, sessionId, ttlSec)`

Redis key TTL is synchronized with session TTL (default 30-day sliding). When Redis is disabled, token session reuse is inactive and every `initialize` creates a new session.

---

## Local transformers Embedding Pipeline Internals

When `EMBEDDING_PROVIDER=transformers` is set, `lib/memory/embedding/LocalTransformersEmbedder.js` handles embedding generation.

**Initialization flow:**

```
getLocalEmbedder(modelId, dimensions)
  → check singleton Map (_singletons)
  → if absent: new LocalTransformersEmbedder({ modelId, dimensions })
  → pipeline("feature-extraction", modelId, { dtype: "q8" }) — lazy load
```

The `@huggingface/transformers` `pipeline()` function is called with `dtype: "q8"`, loading the model in INT8 quantized form to halve memory usage.

**Embedding generation:**

```js
const output = await this._pipeline(text, { pooling: "mean", normalize: true });
```

`pooling: "mean"` averages token vectors; `normalize: true` applies L2 normalization. The result is passed through `normalizeL2()` again to correct floating-point drift.

**Init in-flight deduplication and inference serialization:** Overlapping `init()` calls share the same `_initPromise`, preventing duplicate pipeline loads. Because the ONNX pipeline is a single instance, `_enqueue(job)` serializes `embed`/`embedBatch` calls into a FIFO chain. A failing job does not break the chain; the caller still receives the original result.

**embedBatch batch inference:** `embedBatch(texts)` passes an array of inputs to the pipeline in a single inference call. If the output supports `tolist()`, it is used to split per-text vectors; otherwise `_chunkFlat` falls back to evenly slicing the flat array by text count. `generateBatchEmbeddings` in `lib/memory/embedding/embedding.js` calls this `embedBatch` in `batchSize` chunks when the transformers provider is active.

**Shared runtime with Reranker/NLIClassifier:** All three modules use `@huggingface/transformers` but load different pipeline tasks (`feature-extraction` / `text-ranking` / `zero-shot-classification`). The ONNX Runtime instance is shared within the process, so additional memory overhead is minimal.

**Memory budget reference:**

| Component | Model | Size (Q8) |
|-----------|-------|----------|
| LocalEmbedder (e5-small) | Xenova/multilingual-e5-small | ~150 MB |
| LocalEmbedder (e5-base) | Xenova/multilingual-e5-base | ~300 MB |
| Reranker (minilm) | Xenova/ms-marco-MiniLM-L-6-v2 | ~80 MB |
| Reranker (multilingual-small) | Horizon-Labs/multilingual-reranker-small | ~270 MB |
| Reranker (bge-m3) | onnx-community/bge-reranker-v2-m3-ONNX | ~280 MB |
| NLIClassifier | Xenova/mDeBERTa-v3-base-mnli-xnli | ~250 MB |

---

## Storage Access

Storage access is handled by `getPrimaryPool` and `queryWithAgentVector` in `lib/tools/db.js`. `getPrimaryPool()` returns the primary connection pool, and `queryWithAgentVector(agentId, sql, params, opts)` runs a query with vector type support after setting `SET LOCAL app.current_agent_id`. `withTransaction(pool, fn)` runs the `fn(client)` callback wrapped in BEGIN/COMMIT/ROLLBACK.

---

## LLM Dispatcher

`lib/llm/index.js` exports `dispatchChain(chain, prompt, options, deps)`.

```js
export async function dispatchChain(chain, prompt, options = {}, deps = {})
```

The chain is an array of provider configurations. Providers are tried in order; on success the result is returned immediately. On failure (429, semaphore timeout, error), execution moves to the next fallback provider.

The CLI boundary has three layers. `lib/llm/providers/*CliProvider.js` implements the provider contract, while `lib/llm/runners/*.js` only checks binaries and executes processes. `lib/gemini.js` remains as the entry module for the LLM morpheme path. Providers statically import only raw runners, and only the chain-level availability functions in `lib/gemini.js` dynamically import the dispatcher. Structure tests reject raw-runner calls outside providers and `lib/gemini.js`, and reject every static or dynamic import cycle.

**Concurrency control:** `getSemaphore(chainKey, limit, waitMs)` acquires a per-provider independent semaphore. The chainKey is composed of `provider|baseUrl|model|apiKeyHash`. Exceeding `LLM_CONCURRENCY_WAIT_MS` (default 30000ms) records the current provider as failed and tries the next. Chain deadline is calculated from `deps.startedAt` and `LLM_CHAIN_TIMEOUT_MS`; when remaining time reaches 0 the chain terminates immediately.

## Agent scope and snapshot migration

`resolveAgentScope` validates explicit `_isMaster=true` for peer requests at scope resolution, enforcing the same master contract for CLI/embedded callers. Omitting agentId selects default; specifying one selects that agent plus default. Legacy unbound compatibility defaults to true for this transition release; each relaxed request emits a warning and increments `mcp_legacy_unbound_agent_scope_total`. After migration, setting false rejects non-default agent requests from ordinary API keys.

Migration-047 only adds snapshot columns to `fragment_versions`/`case_events`. Inspect pending warnings from `migrate`, stop old writers, then run the CLI backfill. NULL snapshots are quarantined from reads, including peer reads. Backfill recounts after a zero-update batch; remaining backfillable or sourceMissing/sourceDeleted rows produce `SNAPSHOT_BACKFILL_INCOMPLETE`. Shared normalization moves the fragment and version agent snapshots in one transaction. Rollback drops snapshot columns but does not undo normalization.

Old sessions require reconnection and initialize. Old sessions reused without bearer credentials and without isMaster are denied tool access. `memory://stats`/`memory://topics` aggregate only current default-agent fragments and expose no master peer input. `search_traces`/`reconstruct_history` also default to the default-agent scope.

## Process Error Guards

`installProcessGuards({ proc, logError, onFatal })` in `lib/process-guards.js` installs process-wide listeners at server startup (server.js).

- `unhandledRejection`: records the reason (message/stack) with `logError` and keeps the process alive. This keeps sporadic rejections in a long-running daemon from escalating into a full outage.
- `uncaughtException`: records the error and calls `onFatal` only once. `onFatal` is not called again if a second exception occurs during shutdown (re-entry guard).

`createShutdownGuard({ deadlineMs, run, exit, logError })` runs the shutdown procedure only once, and later signals only log `Shutdown already in progress`. If `run` does not finish within `deadlineMs` (`MEMENTO_SHUTDOWN_DEADLINE_MS`, default 60000), it logs `Deadline exceeded, forcing exit` and exits with code 1. A `deadlineMs` of 0 sets no cap.

The server.js `onFatal` calls `gracefulShutdown("uncaughtException", { exitCode: 1 })` and arms a 35-second forced `process.exit(1)` timer (unref) in case the drain hangs. `gracefulShutdown(signal, { exitCode })` exits with 0 on the SIGTERM/SIGINT path and 1 on the uncaught path, so systemd `Restart=on-failure` restarts only on crashes.

## outbox producer and consumer contract

Rules for modules that use the transactional outbox in `lib/outbox`. Settings and operating procedures are in [configuration.en.md](configuration.en.md#outbox).

- Producers call `enqueue(client, event)` with the same transaction connection as the business change. The first argument is a connection variable or `<identifier>.client`, never a pool object (`tests/structure/outbox-enqueue.test.js`). Only events without a business change use `enqueueStandalone(pool, event)`.
- Producers decide whether to write by their consumer's switch. For example, when the audit promotion consumer is turned off and registers no handler, its topic's events are not produced.
- Every process that runs the worker registers every consumer's handler. The handler-less topic rule is evaluated by each worker process against its own registered list, so never-claimed rows of a topic missing in one process can move to dead-letter (`no_handler`) after `MEMENTO_OUTBOX_UNHANDLED_DAYS` (rows that were ever claimed, and processes with no registered handler at all, are not evaluated). Such rows are returned to pending with the SQL in [configuration.en.md](configuration.en.md#outbox).
- A second registration for the same topic is controlled by `registerOutboxHandler(topic, handler, { onDuplicate })`. `error` (default) rejects it, `replace` swaps in the new handler, `chain` calls the new handler with the same event after the earlier one succeeds. When any chained handler fails the whole event is retried, so every chained handler must be idempotent on `idempotencyKey`; the retry limit is the smaller of the two registrations. Unregistering restores the earlier registration (unregister in reverse order).
- For `audit.llm.egress` (LLM egress audit), `lib/llm/egress-audit-handler.js` registers the audit log file handler with `chain` at startup. Another consumer of the same topic (for example a DB audit store) also registers with `chain`, and both receive the event.
- `memento_outbox_delivery_seconds` is measured from the due time before the last claim. For a retried event it covers only the last attempt's wait, so a consumer that needs the delay from creation to effect (for example audit promotion latency) measures the difference between its own write time and `createdAt` itself.
- While `MEMENTO_OUTBOX=off`, `enqueue` returns `null` and writes nothing. Events produced in that time are lost for good and are not written later; rows that were already pending are delivered after the switch is turned back on. Connection and event check errors are thrown regardless of the switch.
- Consumers register a handler once, when their module is loaded, with `registerOutboxHandler(topic, handler, { maxAttempts })`. A second registration for the same topic is an `OutboxHandlerRegistrationError`.
- A handler can receive the same event more than once (claim again after lease expiry, a timed-out handler overlapping its retry, a complete write that did not land within the lease). It stays idempotent with `event.idempotencyKey` (`topic:id`).
- A handler finishes within 15 seconds and stops its work when `signal` is aborted. For input that cannot succeed on retry it throws `OutboxPermanentError`, which moves the event to dead-letter at once.
- A handler assumes no ordering between events. A consumer that needs order (for example a single hash chain) assigns sequence numbers at the time it writes.
- A single event on a latency-sensitive request path can be written with `enqueueAutocommit(pool, event)` as one INSERT statement (autocommit). The statement is its own transaction, so it is committed when the call returns, with no BEGIN and COMMIT round trips.
- Hook reflect (topic `hook.reflect`): the producer is `lib/handlers/hook-handler.js` (`enqueueAutocommit`, the aggregateId is a hash of key, client, session id and event) and the consumer is `lib/hooks/hook-reflect-consumer.js`. `lib/scheduler.js` registers the consumer with `registerHookReflectConsumer()` right before the worker starts. The consumer claims the aggregateId, not `topic:id`, in `idempotency_records`, so the same session and event arriving as a different event is reflected only once. The payload carries not the full excerpt but a summary candidate (the last assistant block masked with the sensitive data rules and cut at 1000 characters) and metadata. `tests/structure/hook-endpoints.test.js` checks that the request path never calls reflect directly.

### Audit promotion (topic `audit.record`)

- Producer: `lib/logging/audit-outbox.js`. Inside a business transaction use `enqueueAudit(client, event)` (throws rule violations and write errors); outside a business change use `recordAudit(event)` (separate transaction, never rejects, records failures as a warning and `memento_audit_enqueue_failed_total`). Neither writes when `MEMENTO_AUDIT_DB=off`. The module statically imports only the payload rules (`audit-event.js`) and loads the config, outbox and database modules on the first write (it adds no static dependencies to the write gate and the tool handlers).
- Admin requests record with `recordAudit` when the response finishes, memory tools right after handling, write gate rejections right after the decision. These events are written in a separate transaction after the business change committed, so a process that ends in between leaves no table row for that event, only the file audit log line written at the same point. New producers that must record atomically with the business change call `enqueueAudit` with the same connection.
- Consumer: `lib/logging/audit-consumer.js`. Because it reads the switch, it is registered once with `registerAuditConsumer()` right before the scheduler starts the outbox worker, not when the module is loaded. The handler validates again with `readAuditPayload` (failure is an `OutboxPermanentError`) and appends to the end of the chain with `AuditStore.append(record, idempotencyKey)` after locking the table.
- Handler chains: when a topic has several handlers, register with `registerOutboxHandler(topic, handler, { onDuplicate: "chain" })` (the default `error` rejects a second registration, `replace` swaps it). A chain calls the later handler with the same event after the earlier one succeeds; when one fails the whole event is retried, so every chained handler must be idempotent. An audit topic with a different payload format is chained into the audit chain with `registerAuditTopic(topic, toAuditEvent)` (`lib/logging/audit-consumer.js`). `registerAuditConsumer()` chains the external transfer audit topic `audit.llm.egress` with `egressAuditEvent`, so it is called together with the file log handler of the same topic.
- Retention: `AuditStore.cleanup` deletes the leading part under the same table lock as appends and writes a retention checkpoint row (`audit.retention.prune`, `boundarySeq`, `boundaryHash`) at the end of the chain in the same transaction. Verification accepts a leading gap only when that checkpoint matches the remaining first row.
- When adding an admin route, declare it in `lib/admin/admin-route-table.js`. For a new handler module, also register the module and its handlers in explicit order in `lib/admin/admin-handler-registry.js`. Except for the direct `admin-routes` and `admin-user-auth` modules, the registry must exactly match the route-table module set; startup rejects missing, extra or duplicate registrations. Declare an audit action for every non-GET route. Handlers attach the created resource id and before/after values with `noteAdminAudit(res, { targetId, detail })`.
