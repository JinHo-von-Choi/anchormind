# Upgrade Notes

How to move a server you already use to a new version. For a first installation, see the [installation guide](../INSTALL.en.md).

## Common procedure

1. Back up the database. Options and recovery are in [Backup and restore](backup-restore.md) (Korean).
   ```bash
   scripts/ops/backup.sh --label pre-migration
   ```
2. Get the new code.
   ```bash
   git pull origin main
   npm install
   ```
3. Apply the migrations. Do this before restarting the server, because the new code uses the new columns.
   ```bash
   npm run migrate
   ```
4. Restart the server the way you run it (systemd, pm2, docker and so on).
5. Check the state.
   ```bash
   anchormind health
   ```

`npm run migrate` applies only the migrations that are not applied yet, in number order. The command is the same when you skip several versions. It reads the connection from `.env`, trying `MEMENTO_DB_OWNER_URL`, `DATABASE_URL` and `POSTGRES_*` in that order. A migration that fails to get its lock is not recorded as applied, so run the same command again.

`anchormind update` covers steps 2 and 3. Without options it only shows what it would do; with `--execute` it asks before each step and runs it. Backing up and restarting are still up to you.

When a default changes, a value you set in `.env` stays in effect.

Most upgrades end here. If a row in the table below applies to you, do the work in that section too.

## When extra work is needed

`SELECT max(filename) FROM agent_memory.schema_migrations;` shows how far your database is. A migration with a higher number than that is applied in this upgrade.

| Situation | Section |
|------|-----------|
| migration-053 to 060 are applied, and you have API keys that store anchors or existing memories | [1](#1-anchor-permission-admin-accounts-body-lexical-search-migration-053-to-060) |
| migration-050 is applied, and you have existing memories | [2](#2-duplicate-scope-switch-migration-050) |
| migration-047 is applied, and you have existing memories | [3](#3-agent-scope-switch-migration-047) |
| You change the embedding provider, model, dimension or storage format | [4](#4-after-changing-the-embedding-provider-model-or-dimension) |
| You have millions of memories or links and cannot stop writes while indexes are built | [5](#5-very-large-production-databases) |
| migration-074 is applied, and an admin account has a workspace binding | [6](#6-admin-workspace-bindings-migration-074) |
| A client connects to the legacy SSE with `?accessKey=`, or you have OAuth clients | [7](#7-switches-whose-default-is-now-reject) |
| migration-090 to 093 are applied, and you have many rows or have collected tool feedback | [8](#8-slot-list-and-conflict-list-indexes-migration-090-to-093) |
| migration-094 to 098 are applied, and you delete API keys or created the server's database role by hand | [9](#9-session-workspace-and-admin-jobs-migration-094-to-098) |
| migration-099 to 101 are applied, and you have code that calls the tools directly | [10](#10-rejection-responses-and-search-ranking-migration-099-to-101) |
| migration-102 and 103 are applied, and you wrote your own client or have scripts that call the admin API | [11](#11-session-request-authentication-and-console-settings-migration-102-103) |
| You have code that reads server responses, or you have stored long memories (v11.0.0) | [12](#12-fields-removed-or-moved-in-search-responses-v1100) |

The commands under `scripts/ops/` and the backfill commands in section 1 do not read `.env`, so that they never change the wrong database by accident. Set the target once before you run them. The commands below assume these values are set.

```bash
export PGHOST=<host> PGPORT=<port> PGDATABASE=<db> PGUSER=<user> PGPASSWORD=<password>
```

## 1. Anchor permission, admin accounts, body lexical search (migration-053 to 060)

An API key now needs the `anchor` permission to store anchors, the memories that are always loaded first. Admin accounts that sign in with a password and TOTP are added, and `recall` also finds memories by words in their body.

1. Before you deploy, give the `anchor` permission to the keys that stored anchors in the last 90 days. Look at the targets first, then apply with `--apply`.
   ```bash
   node scripts/grant-anchor-permission.js
   node scripts/grant-anchor-permission.js --apply
   ```
2. On a database with many rows, build the indexes in [section 5](#5-very-large-production-databases) first.
3. Run `npm run migrate` and restart the server.
4. Fill the search tokens of existing memories and copy the key hashes into the new table. If either command is interrupted, run it again.
   ```bash
   node scripts/backfill-content-tokens.mjs --confirm
   node scripts/ops/backfill-key-secrets.mjs --confirm
   ```
5. If summaries of memories you already deleted remain in the event records, replace them with `[삭제됨]` ("deleted"). A replaced summary can only be recovered from a backup.
   ```bash
   node scripts/purge-orphan-case-summaries.js
   node scripts/purge-orphan-case-summaries.js --execute --i-have-a-backup
   ```
6. To use admin accounts, set `MEMENTO_ADMIN_SEAL_KEY`. It is a 32-byte value written as base64 or 64 hex characters; `openssl rand -hex 32` makes one. Without it, accounts that use TOTP cannot sign in (503), so keep a copy outside the server. Do not leave it in the repository or in logs.
7. Create the first owner account by calling `POST /v1/internal/model/nothing/admin-users/bootstrap` with the master key. Until you create an account, sign in with the master key as before.

Check: step 4 is done when `memento_lexical_tokens_missing` in `/metrics` gets close to 0 and `memento_api_key_lookup_total{source="legacy"}` stops growing.

`MEMENTO_ANCHOR_PERMISSION` defaults to `warn`. When a key without the permission stores an anchor, the server stores it as a normal memory and logs a warning. That is why step 1 comes before the deploy. Watch for about two weeks, and once `memento_anchor_decision_total{outcome="downgraded",reason="permission"}` stops growing you can switch to `enforce`, which rejects the write.

Going back: when you return to the previous version, leave the new columns and tables in place. The old code does not read them.

## 2. Duplicate scope switch (migration-050)

The same text used to be stored once per API key. Now it is stored once per workspace (`MEMENTO_DEDUP_SCOPE=workspace`, the default). The per-key indexes remain after the migration, and the new rule applies only after you drop them. This is also true for a new installation.

```bash
node scripts/ops/finish-dedup-scope.mjs            # show what it would do
node scripts/ops/finish-dedup-scope.mjs --confirm  # switch
```

Check: the switch is done when the index state printed at the end lists only `uq_frag_hash_ws_per_key` and `uq_frag_hash_ws_master` as valid. The new rule applies within a minute.

To go back to the per-key rule, set `MEMENTO_DEDUP_SCOPE=key`. [online-migration.md](online-migration.md#중복-판정-범위-전환) (Korean) has the full procedure.

## 3. Agent scope switch (migration-047)

If you leave out `agentId` or send `default`, the memory is shared by everyone with the same key and workspace. With any other value, only that agent sees it. Normally you leave it out. `includePeerAgents=true`, which also reads other agents' memories, works only with the master key.

1. Run `npm run migrate`.
2. Move every server to the new code and make sure no old code still writes to the database.
3. Fill the agent and workspace of old change history and event records. Until then, existing change history can look empty.
   ```bash
   anchormind anchor-scope --backfill-snapshots                               # show what is left
   anchormind anchor-scope --backfill-snapshots --execute --approve-backfill  # fill
   ```
4. Reconnect the clients. Sessions that were already open can fail with `-32001`; start again from `initialize`.

One run handles up to 1,000 batches, and `--batch-size` (1 to 10,000, default 500) sets the batch size. Run it again if rows are left. Rows whose original memory was deleted cannot be filled, so you see `SNAPSHOT_BACKFILL_INCOMPLETE` with the counts `sourceMissing` and `sourceDeleted`. Running again does not change those rows, and they stay out of query results.

`MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE` defaults to `true`, so clients that send an `agentId` other than `default` keep working. In this mode, agents that share a key can send each other's `agentId`. Set it to `false` once `mcp_legacy_unbound_agent_scope_total` stops growing.

To move existing anchors into the shared scope, write a classification file. In `{"shared": ["<id>"], "private": ["<id>"]}`, only the ids under `shared` change.

```bash
anchormind anchor-scope --classifications <file>                             # preview
anchormind anchor-scope --classifications <file> --execute --approve-shared  # move
```

Add `--include-non-anchors` to move memories that are not anchors too. The moved agent values stay even if you go back to the old code, so back up before you run it.

## 4. After changing the embedding provider, model or dimension

Vectors from different models cannot be compared, so every stored embedding has to be made again. If you change the model on the settings page of the admin console, the server keeps searching with the current embeddings while it makes the new ones, then swaps them in. With that method you do not need the commands below. The full steps for moving to a local model are in the [embedding guide](../embedding.en.md).

To change it with commands, follow these steps. The tables are locked while the columns change, so stop the server first.

1. Set `EMBEDDING_PROVIDER`, `EMBEDDING_MODEL` and `EMBEDDING_DIMENSIONS` in `.env` to the new values.
2. Match the columns to the new dimension. Existing embeddings in tables whose dimension changes are erased here.
   ```bash
   node scripts/post-migrate-flexible-embedding-dims.js --dry-run
   node scripts/post-migrate-flexible-embedding-dims.js
   ```
   If the new model has the same dimension, this command has nothing to do, so clear the old embeddings yourself.
   ```sql
   UPDATE agent_memory.fragments                SET embedding = NULL;
   UPDATE agent_memory.morpheme_dict            SET embedding = NULL;
   UPDATE agent_memory.fragment_segment         SET embedding = NULL;
   UPDATE agent_memory.fragment_synthetic_query SET embedding = NULL;
   ```
3. Make the embeddings again and record the current settings. An external embedding API charges for this step.
   ```bash
   node scripts/backfill-embeddings.js
   node scripts/backfill-morpheme-dict.js
   node scripts/backfill-fragment-segments.js --apply
   node scripts/check-embedding-consistency.js --record
   ```
   Once the server is running, it makes the embeddings of synthetic queries again, 500 every 5 minutes.

For a model with more than 2000 dimensions (for example `gemini-embedding-001` with 3072), the columns become `halfvec`, which needs pgvector 0.7.0 or later. To change only the storage format with `EMBEDDING_STORAGE=halfvec`, run step 2 alone. The existing values are converted, so no embedding is made again.

Check: you are done when the server starts without an `[embedding-consistency]` error or a re-embedding warning.

## 5. Very large production databases

While `npm run migrate` builds an index, nothing can be written to that table. If the table is too large for that, build the indexes online before `npm run migrate`. The migration skips an index that already exists.

```bash
node scripts/ops/online-index.mjs --dry-run --index <index name>
node scripts/ops/online-index.mjs --confirm --index <index name> --data-dir <PostgreSQL data directory>
```

You can give `--index` more than once. If the database is on another machine, use `--free-bytes <free bytes>` instead of `--data-dir`. If it stops because of a long open transaction such as a backup, wait for that to finish and run the same command again. All options are in [online-migration.md](online-migration.md) (Korean).

Build only the indexes of the migrations applied in this upgrade.

| Migration | Index names | Do first |
|-|-|-|
| 050 | `uq_frag_hash_ws_per_key`, `uq_frag_hash_ws_master` | |
| 054 | `idx_ce_source_fragment_id` | |
| 065 | `idx_fragments_world_time` | A below |
| 085 | `idx_fragment_links_part_of_from`, `idx_fragment_links_part_of_to` | |
| 092 | `idx_fragments_slot` | B below |
| 093 | `idx_fragment_links_contradicts` | |
| 100 | `idx_fragments_content_tokens` | C below |

These commands create only the columns and the function that the indexes use. It is fine for `npm run migrate` to run the same statements again later.

```bash
# A. columns for 065
psql -1 -c "SET LOCAL lock_timeout = '3s'" -c "ALTER TABLE agent_memory.fragments
  ADD COLUMN IF NOT EXISTS mention_time TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS event_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS event_time_end TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS event_time_precision TEXT"

# B. function used by 092
psql -1 -f lib/memory/migrations/migration-091-fragment-slots-function.sql

# C. column for 100
psql -1 -f lib/memory/migrations/migration-053-content-tokens.sql
```

On an old database where migration-034 is not applied yet, run this SQL yourself in `psql`.

```sql
ALTER TABLE agent_memory.fragments ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_fragments_idempotency_tenant
  ON agent_memory.fragments (key_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND key_id IS NOT NULL;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_fragments_idempotency_master
  ON agent_memory.fragments (idempotency_key)
  WHERE idempotency_key IS NOT NULL AND key_id IS NULL;
```

migration-037 drops the vector index and builds it again, so you cannot build it in advance. If 037 is applied in this upgrade, plan a maintenance window.

Check: the indexes you built must not appear in this query. An index that appears here failed while it was being built.

```sql
SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
 WHERE c.relnamespace = 'agent_memory'::regnamespace AND NOT i.indisvalid;
```

### Faster access updates right away (migration-072)

migration-072 leaves 10% of each `fragments` page free (fillfactor 90), so that recall can update access records without touching the indexes. It applies to newly written pages, so the effect appears slowly when you have many rows. To apply it now, rewrite the table with [pg_repack](https://reorg.github.io/pg_repack/). Do not use `VACUUM FULL`, which locks the table until it finishes. `n_tup_hot_upd / n_tup_upd` in `pg_stat_user_tables` shows the effect.

```bash
pg_repack --table=agent_memory.fragments --no-order <connection options>
```

## 6. Admin workspace bindings (migration-074)

A workspace binding on an admin account must now name a key group too. Each key picks its own workspace names, so a name alone would also open the memories of other keys that use the same name. Existing bindings without a group remain but grant nothing, so those accounts cannot see the workspace.

1. Find the accounts.
   ```sql
   SELECT u.username, b.role, b.workspace
     FROM agent_memory.admin_role_bindings b
     JOIN agent_memory.admin_users u ON u.id = b.user_id
    WHERE b.workspace IS NOT NULL AND b.group_id IS NULL;
   ```
2. If there is no group yet, create one with the keys that use that workspace.
3. On the admin accounts screen of the console, enter the binding again under ROLES as `role@g:<group id>/<workspace>`. `PUT /v1/internal/model/nothing/admin-users/:id/roles` does the same.

Check: the query in step 1 returns no rows.

## 7. Switches whose default is now reject

| Switch | Old default | New default | What changes |
|-|-|-|-|
| `MEMENTO_OAUTH_REDIRECT_CHECK` | `warn` | `enforce` | When `redirect_uri` is not registered, `/authorize` returns 400 JSON instead of redirecting there |
| `MEMENTO_SSE_QUERY_KEY` | `allow` | `deny` | `GET /sse?accessKey=` gets 401. Clients send the key in the `Authorization: Bearer` header |

If a client cannot be changed yet, set `MEMENTO_OAUTH_REDIRECT_CHECK=warn` and `MEMENTO_SSE_QUERY_KEY=allow` in `.env` and restart.

## 8. Slot list and conflict list indexes (migration-090 to 093)

On a database with many rows, build `idx_fragments_slot` and `idx_fragment_links_contradicts` before `npm run migrate`, following [section 5](#5-very-large-production-databases). `idx_fragments_slot` uses the function from migration-091, so create the function first. With few rows, the common procedure is enough.

From this version, `tool_feedback` stores tool names without the server prefix (`anchormind_mcp_`, `anchormind.` and so on). Fix the names stored earlier with this command.

```bash
node scripts/normalize-feedback-tool-names.js            # show how many would change
node scripts/normalize-feedback-tool-names.js --execute  # fix them
```

## 9. Session workspace and admin jobs (migration-094 to 098)

- An API key that still has memories cannot be deleted. First move them to another key with `anchormind key transfer`, or empty the key with `anchormind key purge`. Remove `MEMENTO_API_KEY_DELETE_GUARD` from `.env` if it is there.
- If you created the server's database role by hand, grant it SELECT, INSERT, UPDATE and DELETE on `admin_jobs`, `admin_job_items` and `fragment_trash` after the migration. A role created by `anchormind db separate-role` gets them automatically.
- If memories point to keys that were already deleted, migration-094 creates the foreign key as `NOT VALID`. New memories and key deletions are still checked.

## 10. Rejection responses and search ranking (migration-099 to 101)

On a database with many rows, build `idx_fragments_content_tokens` before `npm run migrate`, following [section 5](#5-very-large-production-databases).

### Switches with a new default

| Switch | Old behavior | New default | What changes |
|-|-|-|-|
| `MEMENTO_TOOL_ARGS_VALIDATION` | `warn` | `enforce` | A call that does not match the input schema is not executed; the response names the wrong arguments and how to fix them |
| `MEMENTO_MISSING_WORKSPACE` | `warn` | `reject` | remember, batch_remember and reflect are not stored when the workspace is unknown |
| `MEMENTO_CONTENT_OVERFLOW` | cut and store | `reject` | Content over 300 characters (1,000 for episode) is not stored. `truncate` cuts it and stores it |
| `MEMENTO_INPUT_ERROR_FORMAT` | JSON-RPC error | `tool` | Rejections arrive as a tool result with `isError: true`. Set `protocol` if a client handles `-32602` or `-32003` itself |

The workspace comes from the call argument, then the session, then the key's `default_workspace`. If a key serves one project, give the key a `default_workspace`. Store memories meant for every project with `workspace: ""`.

### Response shape

- `context(structured=true)` returns each memory once, under `core`, `working`, `anchors` or `learning`. The top-level `fragments` list is gone and `rankedInjection.items` has only the rank and id, so read the content from those four sections. Fields that are empty or have the default value, and internal columns such as `keywords`, `ttl_tier` and `access_count`, are left out.
- `importance_capped` in a remember response means the importance was lowered because of the type or the content length.

### Search ranking

In the ranking, similarity now weighs 0.6 instead of 0.3 and recency 0.1 instead of 0.3. An old memory that matches the question therefore comes first. If you edited `ranking` in `config/memory.js`, review the values against the [configuration guide](../configuration.en.md).

The similarity threshold that search learns by itself is now kept per embedding model. Values learned earlier are not used, and new values apply after 50 searches.

## 11. Session request authentication and console settings (migration-102, 103)

### Security settings whose default is now reject

| Switch | Old default | New default | What changes |
|-|-|-|-|
| `MEMENTO_WORKSPACE_READ_AUTHZ` | `warn` | `enforce` | Reads outside a key's allowed workspaces are rejected, and the response lists the workspaces the key can read |
| `MEMENTO_RESERVED_AGENT_IDS` | `warn` | `enforce` | API-key requests that use `system` or `admin` as `agentId` are rejected |
| `MEMENTO_SESSION_ID_POLICY` | `warn` | `enforce` | A session ID in the query string gets 400, and recovery of a session ID that is not a UUID gets 404 |

`MEMENTO_SESSION_CREDENTIAL_CHECK=enforce` (default) now also rejects session requests without a key with 401. Clients that sent the key only on the first `initialize` must send `Authorization: Bearer <key>` on every request. If you cannot change a client yet, or you use the legacy SSE with `MEMENTO_SSE_QUERY_KEY=allow`, set `MEMENTO_SESSION_CREDENTIAL_CHECK=warn`.

This query finds the keys that have allowed workspaces. If a client of such a key also read a workspace outside the list, add it to the list in the key detail of the admin console. `memento_workspace_read_authz_total` shows whether anything was rejected.

```sql
SELECT id, name, allowed_workspaces, default_workspace
  FROM agent_memory.api_keys
 WHERE status = 'active' AND allowed_workspaces IS NOT NULL;
```

### Session ids in the admin API

`GET /sessions`, the logs and the search event responses return a 16-character reference instead of the session id. The session detail, reflect and terminate paths take this reference too. Scripts that called the admin API with a session id should use the value from the list.

### Settings

- Settings saved in the admin console take precedence over `.env`. Until you save something there, `.env` and environment variables are used as before. How to go back is in the [configuration guide](../configuration.en.md).
- To save secrets such as LLM API keys in the console, create a seal key with `anchormind settings seal-key --write` and restart the server. An existing `MEMENTO_ADMIN_SEAL_KEY` is used as is.
- When the database cannot be reached at startup, the server waits for it instead of exiting. Meanwhile `/health/live` returns 200 and `/health/ready` 503.
- `CACHE_DB_TTL`, `FRAGMENT_DEFAULT_LIMIT`, `RATE_LIMIT_MAX_REQUESTS` and `SSE_RETRY_MS` are no longer read. A warning appears at startup while they are set, and with `MEMENTO_CONFIG_STRICT=true` the server does not start, so remove them from `.env`.
- Installs that set `LLM_TOKEN_BUDGET_INPUT` or `LLM_TOKEN_BUDGET_OUTPUT` stop calling LLMs once the limit is reached, until the next period.
- `.env.example` is the only example environment file. Scripts that copied `.env.example.minimal` need the new name.

### Separating the database role

PostgreSQL does not apply row-level security while the server connects as the table owner. `anchormind db separate-role --write` creates a separate role for the server. The server works as before without it. Steps are in [Row-level security](row-level-security.md) (Korean). migration-103 makes searches faster on servers separated this way.

## 12. Fields removed or moved in search responses (v11.0.0)

There is no database migration and no new setting. Restart the server and the update is applied. If you only connect agents such as Claude Code or Cursor, you have no code to change either.

### Fields no longer in search results

Recall results no longer contain `age_days`, `access_count`, `confidence` or fields with an empty value. If you need one, name it in `fields`. With `fields`, **only the fields you name** are returned, so list every field you use.

```json
{ "text": "deployment steps", "fields": ["id", "content", "created_at", "access_count"] }
```

### Shorter values

| Value | Before | After |
|-|-|-|
| Times | `2026-01-15T09:30:12.345Z` | `2026-01-15T09:30Z` |
| `importance`, `similarity` | `0.7312455` | `0.73` |

Fields named in `fields` keep their full values. Response JSON no longer has line breaks or indentation. If a script cuts the response by character position, change it to parse the JSON.

### Moved guidance

All guidance from the server is in `_meta.hints`.

| Read before | Read now |
|-|-|
| `_meta.suggestion`, `_meta.fixes` | `_meta.hints[].suggestion` (explanation), `_meta.hints[].example` (example call) |
| `_meta.hints[].args`, `_meta.hints[].trigger` | `_meta.hints[].example` |

Replace the parts marked `<<…>>` in `example` with real values before sending it. A call that still contains them is rejected.

### Linked memories shown with results

Memories that the server linked automatically because their content is similar are not shown with search results. Pass `linkRelationType="related"` to recall if you need them.

### Restoring memories that lost details when split

The server splits a long memory into several shorter ones. In earlier versions, file names, paths or identifiers were sometimes lost in the split. From v11.0.0, a memory is not split if any of these would be lost. Restore memories split earlier with this command.

```bash
anchormind cleanup --lossy-splits            # list memories that lost details
anchormind cleanup --lossy-splits --execute  # go back to the memory as it was before the split
```

## Working with migration files directly

- The header comment of each SQL file in `lib/memory/migrations/` says what the migration changes. Number 046 was never used, so there is no such file.
- To apply a single file, use `psql -1 "$DATABASE_URL" -f lib/memory/migrations/<file>`. It leaves no record of being applied, so use `npm run migrate` when you can.
- Name a rollback SQL file `rollback-migration-NNN-*.sql`. `npm run migrate` runs only `migration-*.sql`.
- Rules for writing a new migration file are in [migration-conventions.md](../migration-conventions.md) (Korean).
- To normalize very old embeddings once, run `node scripts/normalize-vectors.js`. `node scripts/cleanup-noise.js`, which finds and deletes memories with almost no content, is described in [Maintenance](maintenance.md) (Korean).
