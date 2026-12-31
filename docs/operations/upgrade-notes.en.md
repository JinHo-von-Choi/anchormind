# Upgrade Notes

Use this for servers that are already installed and need to move to a new version, with the existing data and setup kept in place. First install? See the [README](../../README.en.md#how-do-i-install-it).

## Common procedure

Use this order every time. It keeps migrations ahead of the restart, which matters because the new code expects the new columns to exist.

1. Back up. `scripts/ops/backup.sh --label pre-migration`
2. Get the code.
   ```bash
   git pull origin main
   npm install
   ```
3. Run migrations before restarting. The new code uses the new columns.
   ```bash
   npm run migrate
   ```
4. Restart the service: systemd, pm2, docker, or whatever you use.

`npm run migrate` applies only migrations that have not been applied yet, in order. Same command for old versions. It reads DB connection settings from `.env`.

Most upgrades stop here. Only the cases below need extra work.

## When extra work is needed

| Situation | What to do |
|-----------|-----------|
| Update adds anchor permission, admin accounts, and body lexical search (migration-053 to 060) | [Section 1](#1-anchor-permission-admin-accounts-body-lexical-search-migration-053-to-060) |
| Update changes how duplicates are judged (migration-050) | [Section 2](#2-duplicate-scope-switch-migration-050) |
| Update introduces agent scope (migration-047) | [Section 3](#3-agent-scope-switch-migration-047) |
| You changed the embedding provider, model or dimension | [Section 4](#4-after-changing-the-embedding-provider-model-or-dimension) |
| Production DB has millions of rows | [Section 5](#5-very-large-production-databases) |
| Admin accounts have workspace bindings (migration-074) | [Section 6](#6-admin-workspace-bindings-migration-074) |
| A client connects to legacy SSE with the `?accessKey=` query key, or an OAuth client receives error responses on an unregistered `redirect_uri` | [Section 7 below](#7-switches-whose-default-is-now-reject) |
| Update adds the slot list tool and the conflict list index (migration-090 to 093) | [Section 8](#8-slot-list-and-conflict-list-indexes-migration-090-to-093) |
| Update adds the session workspace and admin jobs (migration-094 to 098) | [Section 9](#9-session-workspace-and-admin-jobs-migration-094-to-098) |
| Update changes rejection responses and search ranking (migration-099 to 101) | [Section 10](#10-rejection-responses-and-search-ranking-migration-099-to-101) |
| Update changes session request authentication and adds settings to the admin console (migration-102, 103) | [Section 11](#11-session-request-authentication-and-console-settings-migration-102-103) |
| Your own code reads server responses, or you have stored long memories (v11.0.0) | [Section 12](#12-fields-removed-or-moved-in-search-responses-v1100) |

## 1. Anchor permission, admin accounts, body lexical search (migration-053 to 060)

What changes:

- Setting an anchor now requires the `anchor` permission on the key.
- Admin accounts can sign in with a password and TOTP.
- `recall` can now match words in the body text.

These migrations only add columns and tables. They do not create indexes on large tables; use `scripts/ops/online-index.mjs` to build those indexes while writes continue.

Order for an existing installation:

1. Before deploying, grant the permission to keys that use anchors.
   ```bash
   node scripts/grant-anchor-permission.js --apply
   ```
2. Before `npm run migrate`, build the `case_events(source_fragment_id)` index. See [online-migration.md](online-migration.md#migration-053--060-배포-순서) for the command.
3. Run `npm run migrate`.
4. After the migration, build the body lexical index. It finishes right away on an empty table.
   ```bash
   node scripts/ops/online-index.mjs --dry-run --index idx_fragments_content_tokens
   PGHOST=<host> PGDATABASE=<db> PGUSER=<user> PGPASSWORD=<password> \
     node scripts/ops/online-index.mjs --confirm --index idx_fragments_content_tokens --data-dir <data directory>
   ```
5. Fill in tokens and key secrets for existing fragments.
   ```bash
   node scripts/backfill-content-tokens.mjs --confirm
   node scripts/ops/backfill-key-secrets.mjs --confirm
   ```

A new server only needs step 4.

Notes:

- Body lexical search is not used by `recall` until the index in step 4 is valid.
- To use admin accounts, first set `MEMENTO_ADMIN_SEAL_KEY` in the environment. It must be 32 bytes, either base64 or 64-char hex; `openssl rand -hex 32` produces a valid value. Keep it in the server environment and in an offline copy, never in the repository or logs.
- Without admin accounts, only master-key sign-in works. Create the first owner by calling `POST /v1/internal/model/nothing/admin-users/bootstrap` with the master key.

Rollback is covered in [online-migration.md](online-migration.md#migration-053--060-배포-순서).

## 2. Duplicate scope switch (migration-050)

What changes: identical text is now judged a duplicate by key plus workspace, rather than by key alone (`MEMENTO_DEDUP_SCOPE=workspace`, the default). Workspace is part of the check.

The migration does not complete the switch by itself. The old per-key indexes remain in place, so you still need to run the finishing command.

```bash
# Without options it only prints what it would do
node scripts/ops/finish-dedup-scope.mjs

# The actual switch. Pass the target through environment variables (this script does not read .env)
PGHOST=<host> PGDATABASE=<db> PGUSER=<user> PGPASSWORD=<password> \
  node scripts/ops/finish-dedup-scope.mjs --confirm
```

To check which indexes exist now:

```sql
SELECT c.relname, i.indisvalid, i.indisready
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
 WHERE c.relnamespace = 'agent_memory'::regnamespace
   AND c.relname IN ('uq_frag_hash_per_key', 'uq_frag_hash_master',
                     'fragments_new_key_id_content_hash_idx', 'fragments_new_content_hash_idx',
                     'uq_frag_hash_ws_per_key', 'uq_frag_hash_ws_master');
```

For a large production DB, build the new index before `npm run migrate`. See the procedure and rollback notes here: [online-migration.md](online-migration.md#중복-판정-범위-전환).

## 3. Agent scope switch (migration-047)

### Concept

- An `agentId` of `default`, or none, is shared memory for the same key and workspace.
- Any other value is memory only that agent sees.
- Ordinary clients should omit `agentId` or use `default`.
- `includePeerAgents=true`, which also shows other agents' memory, is master-key only.

### Existing clients keep working for now

`MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE` defaults to `true`, so clients that already use a non-`default` `agentId` keep working. Each use writes a warning log and increments `mcp_legacy_unbound_agent_scope_total`.

In this mode agents that share one API key cannot be told apart. After migrating your clients, once that counter stops growing, set it to `false` in `.env` to switch to strict mode.

### Upgrade order

1. Apply migration-047 (adds nullable columns).
2. Deploy the new code to every instance and confirm the old code no longer writes.
3. Count the work first.
   ```bash
   memento-mcp anchor-scope --backfill-snapshots
   ```
4. Run the backfill.
   ```bash
   memento-mcp anchor-scope --backfill-snapshots --execute --approve-backfill
   ```

Both `fragment_versions` and `case_events` need this, and `migrate` warns about what remains.

Until it is done, existing change history may look empty. It processes up to 1,000 batches per run, and `--batch-size` is 1 to 10,000 (default 500). If it hits the limit it exits with the committed count, so run the same command again to continue.

Rows whose source is missing or deleted stay quarantined. If any exist the run fails with `SNAPSHOT_BACKFILL_INCOMPLETE` and reports `sourceMissing` and `sourceDeleted` counts. Re-running does not recover them; an administrator has to review them.

### To move existing anchors into the shared scope

1. Preview: `memento-mcp anchor-scope --classifications <file>`. Add `--include-non-anchors` to include ordinary fragments.
2. Execute: prepare an approval JSON with a `shared` list, then pass `--execute --approve-shared`. Items classified `private` or `unconfirmed` are not changed.

### Cautions

- Old sessions must reconnect and run `initialize` again. Old sessions without an authorization header may fail with `-32001`.
- Normalization moves the agent value of fragments and version records in one transaction. Rolling back the migration does not undo normalization. Keep a separate backup if you may need to revert.

## 4. After changing the embedding provider, model or dimension

If you change `EMBEDDING_PROVIDER` or `EMBEDDING_DIMENSIONS` in `.env`, make the vector column dimension match and regenerate embeddings for existing fragments. Keep them in sync.

```bash
EMBEDDING_DIMENSIONS=<new dimension> node scripts/post-migrate-flexible-embedding-dims.js
node scripts/backfill-embeddings.js
```

After re-embedding, record the current settings as the embedding profile. Do the same after switching to a different model of the same dimension: rebuild everything with `backfill-embeddings.js` above, then record. Without it, every startup warns that re-embedding is needed.

```bash
node scripts/check-embedding-consistency.js --record
```

Use the same script for models above 2000 dimensions, including Gemini `gemini-embedding-001` at 3072; for switching to a local model, follow the [local embedding guide](../embedding-local.md). No separate path is needed.

To store the embedding column as halfvec, set `EMBEDDING_STORAGE=halfvec` in `.env` and run the same script. When the dimension stays the same, the script carries the existing values over to halfvec, so nothing is re-embedded. The table is locked during the conversion, so run it when writes are light.

## 5. Very large production databases

The migration-034 bundle runs `CREATE UNIQUE INDEX` inside a transaction. This can lock busy tables. On tables with millions of rows, run these two statements by hand before `npm run migrate` to reduce locking; if the indexes already exist, the migration skips them.

```sql
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_fragments_idempotency_tenant
  ON agent_memory.fragments (key_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND key_id IS NOT NULL;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_fragments_idempotency_master
  ON agent_memory.fragments (idempotency_key)
  WHERE idempotency_key IS NOT NULL AND key_id IS NULL;
```

To confirm, run `\d agent_memory.fragments` in psql and check that both indexes appear.

migration-072 sets the `fragments` fillfactor to 90. The setting applies to newly written pages, so on a table with many existing rows the HOT ratio of recall's access-count updates rises gradually. To apply it at once, rewrite the table in a maintenance window. `VACUUM FULL` holds an exclusive lock for the whole run, so on a production database that cannot stop writes use a tool that holds locks briefly, such as [pg_repack](https://reorg.github.io/pg_repack/).

```bash
pg_repack --table=agent_memory.fragments --no-order <connection options>
```

Check the effect with `n_tup_hot_upd / n_tup_upd` in `pg_stat_user_tables`.

migration-085 creates the partial indexes `idx_fragment_links_part_of_from` and `idx_fragment_links_part_of_to` on `fragment_links`. With millions of links, build them before `npm run migrate` with `node scripts/ops/online-index.mjs --confirm --index idx_fragment_links_part_of_from --index idx_fragment_links_part_of_to` (give the target and `--data-dir` or `--free-bytes`). The migration skips indexes that already exist.

## 6. Admin workspace bindings (migration-074)

From migration-074, a workspace binding on an admin account must carry a group scope. Existing bindings that name only a workspace remain but grant nothing, so those accounts cannot see that workspace after the upgrade. Find them with the query below.

```sql
SELECT u.username, b.role, b.workspace
  FROM agent_memory.admin_role_bindings b
  JOIN agent_memory.admin_users u ON u.id = b.user_id
 WHERE b.workspace IS NOT NULL AND b.group_id IS NULL;
```

For each account found, set the binding again under ROLES on the admin accounts screen of the admin console, in the form `role@g:<group id>/<workspace>`. If there is no group yet, first create one with the keys that use that workspace. The same change can be made with `PUT /v1/internal/model/nothing/admin-users/:id/roles`.

## Working with migration files directly

- To apply one file by hand: `psql $DATABASE_URL -f lib/memory/migrations/<file>`. Use `npm run migrate` when you can; it also records history and handles the opclass replacement.
- migration-046 does not exist. The gap is deliberate.
- If you added a new migration file, run `npm run lint:migrations` first. Conventions are in [migration-conventions.md](../migration-conventions.md).
- Name rollback SQL `rollback-migration-NNN-*.sql`. `migrate` only picks up `migration-*.sql`, so files with the `rollback-` prefix never run automatically.
- Optional cleanup: preview with `node scripts/cleanup-noise.js --dry-run`, then remove noise fragments with `--execute`. For old installations that need one-time embedding normalization, run `node scripts/normalize-vectors.js`.

## 7. Switches whose default is now reject

Two switch defaults change. Installs that set a value in `.env` keep that value.

| Switch | Old default | New default | What changes |
|-|-|-|-|
| `MEMENTO_OAUTH_REDIRECT_CHECK` | `warn` | `enforce` | An error response from `/authorize` returns 400 JSON instead of redirecting to an unregistered `redirect_uri` |
| `MEMENTO_SSE_QUERY_KEY` | `allow` | `deny` | Legacy SSE `GET /sse?accessKey=` gets 401. Clients send the key in the `Authorization: Bearer` header |

To keep the old behavior, set `MEMENTO_OAUTH_REDIRECT_CHECK=warn` and `MEMENTO_SSE_QUERY_KEY=allow` in `.env` and restart.

## 8. Slot list and conflict list indexes (migration-090 to 093)

migration-092 creates a partial index on `fragments` and migration-093 one on `fragment_links`. On a large installation `npm run migrate` blocks writes to the table while it builds them, so build them first with `scripts/ops/online-index.mjs`. The condition of the migration-092 index uses the function `agent_memory.fragment_slots` that migration-091 creates, so run 091 first.

1. Back up. `scripts/ops/backup.sh --label pre-migration`
2. Create the function.
   ```bash
   psql $DATABASE_URL -f lib/memory/migrations/migration-091-fragment-slots-function.sql
   ```
3. Build the two indexes.
   ```bash
   node scripts/ops/online-index.mjs --dry-run --index idx_fragments_slot --index idx_fragment_links_contradicts
   PGHOST=<host> PGDATABASE=<db> PGUSER=<user> PGPASSWORD=<password> \
     node scripts/ops/online-index.mjs --confirm --index idx_fragments_slot --index idx_fragment_links_contradicts --data-dir <data directory>
   ```
4. Run `npm run migrate` and restart the service. 091 recreates the function with the same definition, and the `IF NOT EXISTS` statements in 092 and 093 skip the indexes already built.

A small installation can follow the common steps and just run `npm run migrate`.

From this version feedback tool names are stored without the server prefix (`anchormind_mcp_`, `anchormind.` and so on). To fix names already stored, check the count with `node scripts/normalize-feedback-tool-names.js`, then run it with `--execute`.

## 9. Session workspace and admin jobs (migration-094 to 098)

Follow the common procedure. Check these points first.

- If you used `MEMENTO_API_KEY_DELETE_GUARD=false` to delete keys that still have fragments, move or empty them first with `key transfer` or `key purge`, and remove the setting from your environment file.
- If you run the server under a separate runtime role, grant it SELECT, INSERT, UPDATE and DELETE on `admin_jobs`, `admin_job_items` and `fragment_trash` after the migration ([row-level-security.md](row-level-security.md)).
- Migrations 094 to 098 wait at most 3 seconds for locks on `fragments` and `fragment_links`. If one fails to get its lock, run `npm run migrate` again.
- When fragments point to keys that were already deleted, the foreign key stays `NOT VALID`. New writes and key deletions are still checked.

## 10. Rejection responses and search ranking (migration-099 to 101)

### Switches with a new default

Installs that set a value in `.env` keep that value.

| Switch | Old behavior | New default | What changes |
|-|-|-|-|
| `MEMENTO_TOOL_ARGS_VALIDATION` | `warn` | `enforce` | A call that does not match the tool's input schema is not executed; the response names the wrong arguments and how to fix them |
| `MEMENTO_MISSING_WORKSPACE` | `warn` | `reject` | remember, batch_remember and reflect are not stored when no workspace is known. Store memories meant for every project with `workspace: ""` |
| `MEMENTO_CONTENT_OVERFLOW` | cut and store | `reject` | Content over 300 characters (1,000 for episode) is not stored. `truncate` cuts and stores as before |
| `MEMENTO_INPUT_ERROR_FORMAT` | JSON-RPC error | `tool` | Rejections arrive as a tool result with `isError: true`. Set `protocol` if a client handles `-32602` or `-32003` itself |

The workspace comes from the call argument, then the session, then the key's `default_workspace`. If a key serves a single project, give the key a `default_workspace` and calls without the argument are stored.

### Response shape

- `context(structured=true)` returns each fragment once, under `core`, `working`, `anchors` or `learning`. The top-level `fragments` list is gone and `rankedInjection.items` carries only rank and id, without content. Clients that read content from those two lists should read it from the four sections. Empty fields, default values and internal columns (`keywords`, `ttl_tier`, `access_count` and so on) are left out.
- `importance_capped` in a remember response means the importance was lowered because of the type or the content length.

### Migrations

- migration-099 separates learned similarity thresholds by embedding model. Values learned earlier are not used; new values apply after 50 searches.
- migration-100 creates the content lexical index. On a large installation build it before `npm run migrate`, following [online-migration.md](online-migration.md#본문-어휘-채널). An index that already exists is skipped.
- migration-101 adds the `insufficiency_reason` column to `tool_feedback`.
- All three wait at most 3 seconds for locks. If one fails to get its lock, run `npm run migrate` again.

### Search ranking

Similarity now weighs 0.6 instead of 0.3 in the ranking, and recency 0.1 instead of 0.3, so an old memory that matches the question ranks first. If you edited `ranking` in `config/memory.js`, review the values against [configuration.en.md](../configuration.en.md#per-model-semantic-thresholds-semanticsearchmodelcalibration).

## 11. Session request authentication and console settings (migration-102, 103)

### Security settings whose default is now reject

Installs that set a value in `.env` keep that value.

| Switch | Old default | New default | What changes |
|-|-|-|-|
| `MEMENTO_WORKSPACE_READ_AUTHZ` | `warn` | `enforce` | Reads outside a key's allowed workspaces are rejected, and the response lists the workspaces the key can read |
| `MEMENTO_RESERVED_AGENT_IDS` | `warn` | `enforce` | API-key requests that use `system` or `admin` as `agentId` are rejected |
| `MEMENTO_SESSION_ID_POLICY` | `warn` | `enforce` | A session ID in the query string gets 400, and recovery of a session ID that is not a UUID gets 404 |

`MEMENTO_SESSION_CREDENTIAL_CHECK=enforce` (default) now also rejects session requests without a credential with 401. Clients that sent the key only on the first `initialize` must send `Authorization: Bearer <key>` on every request. If a client cannot be changed yet, or you use the legacy SSE with `MEMENTO_SSE_QUERY_KEY=allow`, set `MEMENTO_SESSION_CREDENTIAL_CHECK=warn`.

This query finds the keys with allowed workspaces. If a client of such a key was reading a workspace outside the list, add it to the list in the key detail of the admin console.

```sql
SELECT id, name, allowed_workspaces, default_workspace
  FROM agent_memory.api_keys
 WHERE status = 'active' AND allowed_workspaces IS NOT NULL;
```

### Session ids in the admin API

`GET /sessions` and the log and search event responses return a 16-character reference instead of the session id. The session detail, reflect and terminate paths take this reference. Scripts that called the admin API with a session id should use the value from the list.

### Settings

- migration-102 creates the tables that hold settings saved in the admin console. Until you save something there, `.env` and environment variables are used as before.
- migration-103 makes the row-level security policies read their session variables once per query instead of once per row. The visible rows stay the same, and searches get faster on servers that connect as a role that does not own the tables.
- Values saved in the console take precedence over `.env`. The order and the ways back are in [configuration.en.md](../configuration.en.md#changing-settings-in-the-admin-console).
- When the database cannot be reached at startup, the server waits for it instead of exiting. Meanwhile `/health/live` returns 200 and `/health/ready` 503.
- To save secrets such as LLM API keys in the console, create a seal key with `anchormind settings seal-key --write` and restart the server. An existing `MEMENTO_ADMIN_SEAL_KEY` is used as is.
- `CACHE_DB_TTL`, `FRAGMENT_DEFAULT_LIMIT`, `RATE_LIMIT_MAX_REQUESTS` and `SSE_RETRY_MS` are no longer read. A warning appears at startup while they are set. With `MEMENTO_CONFIG_STRICT=true`, remove them from `.env` or the server does not start.
- Installs that set `LLM_TOKEN_BUDGET_INPUT` or `LLM_TOKEN_BUDGET_OUTPUT` stop calling LLMs once the limit is reached, until the next period.
- `.env.example` is the only example environment file. Scripts that copied `.env.example.minimal` need the new name.

### Separating the database role

PostgreSQL does not apply row-level security while the server connects as the table owner. `anchormind db separate-role --write` creates a separate role for the server. The server works as before without it. Steps are in [row-level-security.md](row-level-security.md).

## 12. Fields removed or moved in search responses (v11.0.0)

There is no database migration and no new setting. Restart the server and the update is applied. If you only connect agents such as Claude Code or Cursor, you do not need the code changes below.

### Fields no longer in search results

Recall results no longer contain `age_days`, `access_count` or `confidence`. Fields with an empty value are left out too.

If you need one of them, name it in `fields`. With `fields`, **only the fields you name** are returned, so list every field you use.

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

All guidance from the server is now in `_meta.hints`.

| Read before | Read now |
|-|-|
| `_meta.suggestion`, `_meta.fixes` | `_meta.hints[].suggestion` (explanation), `_meta.hints[].example` (example call) |
| `_meta.hints[].args`, `_meta.hints[].trigger` | `_meta.hints[].example` |

Replace the parts marked `<<…>>` in `example` with real values before sending it. A call that still contains them is rejected.

### Linked memories shown with results

Memories that the server linked automatically because their content is similar are no longer shown with search results. Pass `linkRelationType="related"` to recall if you need them.

### Restoring memories that lost details when split

The server splits a long memory into several shorter ones. In earlier versions, file names, paths or identifiers were sometimes lost in the process.

```bash
anchormind cleanup --lossy-splits            # list memories that lost details
anchormind cleanup --lossy-splits --execute  # go back to the memory as it was before the split
```

From v11.0.0, a memory is not split if any of these would be lost.
