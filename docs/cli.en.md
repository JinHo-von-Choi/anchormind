# CLI

## Overview

`bin/memento.js` is the CLI entry point for operating and querying the memory server directly from the terminal, without a running server instance (for most commands). When installed globally, run it as `anchormind`; the `memento-mcp` command works identically.

```bash
node bin/memento.js <command> [options]
# or
npm run cli -- <command> [options]
```

All commands read environment variables from the `.env` file (`DATABASE_URL`, etc.). Load them before running:

```bash
export $(grep -v '^#' .env | grep '=' | xargs)
node bin/memento.js stats
```

---

## Global Flags

Flags available for all subcommands.

| Flag | Description |
|------|-------------|
| `--help`, `-h` | Print detailed help for the current subcommand |
| `--format table\|json\|csv` | Output format. Defaults to `table` in TTY, `json` when piped or redirected |
| `--json` | Alias for `--format json` (backward compatible) |
| `--remote URL` | Remote MCP server URL. Falls back to `MEMENTO_CLI_REMOTE` env var when not set |
| `--key KEY` | Bearer API key for remote server authentication. Falls back to `MEMENTO_CLI_KEY` env var |
| `--timeout ms` | Remote HTTP request timeout (default: 30000ms) |
| `--verbose` | Print stack traces on error |

Every command except `serve` sends server logs to stderr (the CLI sets `MEMENTO_LOG_STDERR=true` before loading the command module). stdout carries only the command result, so `--json` output can be piped as is. A `MEMENTO_LOG_STDERR` value already present in the environment is respected.

### Remote Access Environment Variables

| Variable | Description |
|----------|-------------|
| `MEMENTO_CLI_REMOTE` | MCP server URL to use when `--remote` is not specified |
| `MEMENTO_CLI_KEY` | API key to use when `--key` is not specified |
| `CLAUDE_PLUGIN_OPTION_SERVER_URL`, `CLAUDE_PLUGIN_OPTION_API_KEY` | `hook` only. The userConfig values (`server_url`, `api_key`) that Claude Code passes to plugin hook processes. Only when both are present do they take precedence over the `MEMENTO_CLI_REMOTE`, `MEMENTO_CLI_KEY` pair; when only one is present both are ignored with a warning. Not set by hand |

`hook` and `init` do not load the `.env` of the current directory. `hook` reads the server URL and key only from command arguments or process environment variables, as a pair from one source. The files `init` creates do not depend on environment variables.

---

## Command Classification

### Local-only (remote access not supported)

`serve`, `migrate`, `cleanup`, `backfill`, `health`, `update`, `export`, `import`, `benchmark`, `anchor-scope`, `audit`, `admin`, `group`, `workspace`, `key`, `retention`, `settings`, and `db` access the DB or process directly and return an error when used with `--remote`.

### Remote-capable

`recall`, `remember`, `stats`, `inspect`, `session` can be executed through a remote MCP server via `--remote URL --key KEY`.

`hook` works only against a remote server. `--remote` (or `MEMENTO_CLI_REMOTE`) and `--key` (or `MEMENTO_CLI_KEY`) are required.

`init` does not contact a server; it only creates local files.

---

## Command Reference

| Command | Description | Remote |
|---------|-------------|--------|
| `serve` | Start the MCP server | No |
| `migrate` | Run DB migrations | No |
| `cleanup [--execute]` | Clean up noisy fragments (dry-run by default) | No |
| `backfill` | Backfill missing embeddings | No |
| `stats` | Fragment / anchor / topic statistics | Yes |
| `health` | Local connectivity diagnostics or public remote readiness | Yes |
| `recall <query>` | Terminal recall | Yes |
| `context` | Full or compact context | Yes |
| `remember <content>` | Terminal remember | Yes |
| `inspect <id>` | Fragment detail + 1-hop links | Yes |
| `session <sub>` | Session list / show / delete / rotate (master key required) | Yes |
| `update [--execute] [--redetect]` | Check and apply updates (dry-run by default) | No |
| `export [--topic x] [--type t] [--format-version n]` | Dump fragments as JSONL (format version 2 by default) | No |
| `import [--input FILE] [--key id] [--restore] [--resume UUID]` | Import JSONL | No |
| `completion <shell>` | Print bash/zsh completion script | Yes |
| `benchmark [--goldset FILE]` | Measure recall quality against a goldset | No |
| `anchor-scope [--execute]` | Inventory and normalize approved shared anchors, snapshot backfill (dry-run by default) | No |
| `hook <event> --client <name>` | Claude Code and Codex command hook runner (`SessionStart`, `Stop`, `SessionEnd`) | Remote only |
| `init --target <claude\|codex>` | Create the Claude Code or Codex plugin as a local marketplace (dry-run by default, `--write` to write) | Not applicable |
| `audit verify [--from-seq N] [--max-rows N]` | Verify the audit hash chain (exit code 1 when broken) | No |
| `admin recover [--user NAME] [--confirm]` | Emergency recovery for admin accounts (revoke all sessions, reset TOTP, explicit target) | No |
| `group <sub>` | Manage key groups, member permissions and group fragment limits (list, create, delete, members, add, set, remove, limit) | No |
| `workspace <sub>` | Per-key workspace aliases, merges and fragment moves (suggest, aliases, alias, merge, move) | No |
| `key <sub>` | Move the memory of a key to another key or empty it (transfer, purge) | No |
| `retention <sub>` | Automatic cleanup on/off and no expiry per key or workspace (status, preview, set) | No |
| `settings <sub>` | Show and remove settings saved in the admin console, create the seal key (list, reset, seal-key) | No |
| `db separate-role` | Create a DB role that does not own the tables for the server to use | No |

---

## Command Details

### serve

Start the MCP server in the foreground.

```bash
node bin/memento.js serve
# or
npm start
```

Set the `PORT` environment variable to override the default port (57332).

Help:

```bash
node bin/memento.js serve --help
```

### migrate

Run all pending `lib/memory/migrations/migration-*.sql` files in order. Already-applied migrations are skipped.

```bash
node bin/memento.js migrate
# or
npm run migrate
```

Applied migrations are tracked in `agent_memory.schema_migrations`.

Help:

```bash
node bin/memento.js migrate --help
```

### cleanup

Delete noisy fragments that satisfy `util_score`, `importance`, and inactivity conditions.

```bash
node bin/memento.js cleanup            # dry-run (preview only)
node bin/memento.js cleanup --execute  # execute deletions
node bin/memento.js cleanup --execute --include-nli  # also delete NLI-conflict fragments
node bin/memento.js cleanup --execute --include-manual  # also delete fragments in scopes with automatic cleanup off
node bin/memento.js cleanup --lossy-splits  # list fragments that lost details when split
```

Fragments in scopes with automatic cleanup off (`MEMENTO_RETENTION_MODE=manual`, `retention set --auto-cleanup off`, Cleanup Settings in the admin console) are skipped by default, and the preview shows how many were skipped. `--include-manual` deletes them too. Deletion uses the same delete statement as forget and also cleans up links, case copies and index entries of the deleted fragments.

The server splits a long fragment into several shorter ones. `--lossy-splits` lists the ones that lost a file name, path or identifier in the process. With `--execute`, the fragment from before the split is used again and the split ones no longer appear in searches. Noise is not removed when this option is given.

Alternative direct invocation:

```bash
node scripts/cleanup-noise.js --dry-run
node scripts/cleanup-noise.js --execute
```

### backfill

Generate embeddings for existing fragments that have none. Requires an embedding API key or a local transformers provider.

```bash
node bin/memento.js backfill
# or
npm run backfill:embeddings
```

### stats

Print fragment count, anchor count, and topic distribution.

```bash
# TTY environment -- table format (default)
node bin/memento.js stats

# JSON format
node bin/memento.js stats --format json

# CSV format
node bin/memento.js stats --format csv

# --json alias (same as --format json)
node bin/memento.js stats --json

# Remote server query
node bin/memento.js stats --remote https://memento.example.com/mcp --key mmcp_xxx
```

`--format table` prints a key/value table (Fragments, Anchors, Active, Expired, Topics, Avg utility, Noise ratio) followed by a table of the top 5 topics. When some scope has automatic cleanup off or the global mode is manual, an `Auto cleanup off` row (scopes and fragments in them) and `retention` in JSON are added.

Example output (`--format json`, local):

```json
{
  "fragments": 1204,
  "anchors": 38,
  "active": 1180,
  "expired": 24,
  "topics": 12,
  "avgUtility": 0.62,
  "noiseEstimate": { "count": 9, "ratio": 0.7 },
  "topTopics": [{ "topic": "infra", "fragments": 210 }]
}
```

`stats` in `--remote` mode calls the server's `memory_stats` tool, so it needs a master key, and the output is the statistics object the server returns.

Help:

```bash
node bin/memento.js stats --help
```

### health

Diagnose DB connectivity, Redis status, and embedding provider availability.

```bash
node bin/memento.js health
node bin/memento.js health --format json
node bin/memento.js health --strict --check-rls --json
node bin/memento.js health --remote https://memento.example.com/mcp --strict
```

When an environment variable has a bad value, `Config` rows show the variable name, the problem and the value used instead (`configIssues` with `--format json`). For example, a mistyped `MEMENTO_RETENTION_MODE` shows up here as read as manual. The original value is not shown.

`--strict` exits with code 1 when a required check fails, migrations are pending, or the server is unready. JSON reports database-only migration records in `migrations.databaseOnly`. `--check-rls` checks row security for the local database role. Remote mode reads the server's public health or readiness status.

Strict local readiness requires HTTP 200 and a JSON `status: "ready"`. Database checks use a five-second statement timeout and the complete local diagnostic has a 12-second deadline.

### context

`anchormind context --view index --workspace <name>` prints a compact context index as JSON. The default is `--view full`. Use `--remote` and `--key` to call a remote server.

### recall

Search fragments from the terminal. Works directly against the local DB without a running server. Use `--remote` to route through a remote MCP server.

Use `--pack` to print the compact MCP answer pack as JSON.

```bash
# Basic search
node bin/memento.js recall "search query"

# With options
node bin/memento.js recall "nginx error" --topic my-project --limit 5

# Time range filter
node bin/memento.js recall "recent entries" --time-range 2026-01-01,2026-12-31

# Output format
node bin/memento.js recall "query" --format table
node bin/memento.js recall "query" --format json
node bin/memento.js recall "query" --format csv

# Remote server
node bin/memento.js recall "query" --remote https://memento.example.com/mcp --key mmcp_xxx

# Via environment variables
MEMENTO_CLI_REMOTE=https://memento.example.com/mcp MEMENTO_CLI_KEY=mmcp_xxx \
  node bin/memento.js recall "query"
```

Options:

| Flag | Description |
|------|-------------|
| `--topic <t>` | Topic filter |
| `--type <t>` | Fragment type filter (fact, decision, error, preference, procedure, relation) |
| `--limit <n>` | Maximum results to return (default: 10) |
| `--time-range from,to` | Date range filter (ISO 8601) |
| `--workspace <name>` | Search that workspace plus global (NULL) fragments |
| `--all-workspaces` | Master-only explicit cross-workspace search |
| `--include-peer-agents` | Master-only. Include fragments of all agents within the key/workspace scope |

Without a workspace or key default, recall searches global (NULL) fragments only. If writes used an explicit workspace, pass that same `--workspace` when reading; an empty-result hint calls out this scope difference. Use `--all-workspaces` explicitly for the former master-wide behavior.

Help:

```bash
node bin/memento.js recall --help
```

### remember

Store a fragment from the terminal. Use `--remote` to store on a remote server.

```bash
# Basic store
node bin/memento.js remember "pg_hba.conf must be configured for remote connections" --topic infra --type fact

# Procedure store
node bin/memento.js remember "deployment complete" --topic deploy-2026 --type procedure

# With idempotency key (prevents duplicate storage)
node bin/memento.js remember "nginx restart, port 443 healthy" --topic infra --type fact \
  --idempotency-key "infra-nginx-restart-2026-04-20"

# Remote server
node bin/memento.js remember "deployment complete" --topic deploy-2026 --type procedure \
  --remote https://memento.example.com/mcp --key mmcp_xxx
```

Options:

| Flag | Description |
|------|-------------|
| `--topic <t>` | Topic tag (recommended) |
| `--type <t>` | Fragment type (fact, decision, error, preference, procedure, relation; default: fact) |
| `--importance <n>` | Importance score 0.0--1.0 (type default when omitted) |
| `--keywords <a,b,c>` | Comma-separated keywords |
| `--source <name>` | Source label (default: cli) |
| `--stdin` | Read the content from stdin (auto-detected when not a TTY, max 1MB) |
| `--idempotency-key <k>` | Skip storage if a fragment with this key already exists |

Local mode (no `--remote`) passes the same semantic write gate as the server remember and writes through FragmentWriter.

- Email addresses, password fields, mobile phone numbers, API keys and tokens, private keys, resident registration numbers and card numbers are masked (`MEMENTO_SENSITIVE_SCAN`).
- Content longer than 300 characters (1000 for episode) is not stored and the output says how to fix it. `--overflow truncate` cuts and stores it.
- Supplied keywords are lowercased and merged with keywords extracted from the content.
- When the same content already exists in the duplicate detection scope (`MEMENTO_DEDUP_SCOPE`, by default the same workspace or a global fragment), no new row is created and the existing fragment id is printed.
- importance is stored with the same per-type cap as server writes (the output shows the requested value).
- content_hash is the full sha256 of the content (64 hex characters), the same as server writes.
- PolicyRules warnings, if any, are included as `validation_warnings` in the `--json` output.

Help:

```bash
node bin/memento.js remember --help
```

### inspect

Print full metadata and 1-hop links for a fragment by ID.

```bash
node bin/memento.js inspect frag-00abc123
node bin/memento.js inspect frag-00abc123 --format json
node bin/memento.js inspect frag-00abc123 --format table

# Remote server
node bin/memento.js inspect frag-00abc123 --remote https://memento.example.com/mcp --key mmcp_xxx
```

Help:

```bash
node bin/memento.js inspect --help
```

### session

Inspects active sessions, force-closes them, or rotates their IDs. All subcommands require the master key (`MEMENTO_ACCESS_KEY`). In remote mode (`--remote` / `--key`) the CLI calls the Admin HTTP API directly.

Four subcommands.

```bash
# Active session list (default limit 50)
memento-mcp session list [--limit N] [--workspace X] [--format table|json|csv]

# Single session detail (keyId, createdAt, lastAccessedAt, expiresAt, heartbeat)
memento-mcp session show <sessionId>

# Force-close a session (autoReflect included)
memento-mcp session delete <sessionId>

# Rotate session ID (session fixation defense)
memento-mcp session rotate <sessionId> [--reason "suspected_leak"]
```

`session rotate` rebinds only the ID while preserving the Redis-stored session state. In-progress work and memory fragments are unaffected. `reason` is up to 128 chars of audit-log text (CLI default `user_request`; a direct HTTP call defaults to `explicit_rotate`).

Rotate endpoint policy:

- HTTP: `POST /session/rotate` (body: `{ "reason": "..." }`)
- Auth: `Authorization: Bearer <API key or master key>` plus `Mcp-Session-Id` header for target session
- Origin check: without an `Origin` header only requests from a loopback socket are accepted. When `ALLOWED_ORIGINS` or `ADMIN_ALLOWED_ORIGINS` is set, an Origin outside both lists gets 403
- Rate limit: `MEMENTO_ROTATE_RATE_LIMIT_PER_MIN` per IP per minute (default 5); exceeding returns 429
- Metrics: `mcp_session_rotation_total` (label: `outcome`, values: `rotated`, `not_found`, `expired`, `forbidden`, `unavailable`, `error`), `mcp_rotate_rate_limited_total`

The CLI surfaces `HTTP 429` on stderr when the rate limit is exceeded. The same limit applies to remote mode.

Example output (list, table format):

```
SESSION ID                       KEY ID    WORKSPACE  CREATED              LAST ACCESSED        TTL (min)
----------------------------------------------------------------------------------------------------------
aabbcc11-2233-4455-6677-8899ddee  default   paysvc     2026-04-21T10:12:03  2026-04-21T12:34:56  41520
bbccdd22-3344-5566-7788-99aaeeff  mmcp_xx   -          2026-04-21T11:00:00  2026-04-21T12:30:00  41500
```

Use `--help` to inspect subcommand-level options.

```bash
memento-mcp session --help
memento-mcp session list --help
memento-mcp session rotate --help
```

### update

Check for and optionally apply server updates.

```bash
node bin/memento.js update              # dry-run: check available updates
node bin/memento.js update --execute    # apply the update
node bin/memento.js update --redetect   # re-detect install type, then update
```

Help:

```bash
node bin/memento.js update --help
```

### export

Dump fragments as JSONL for backup or migration. The default is format version 2 (header line, fragment lines with all columns, link lines, end line); the structure is defined in the [API and Export Format Version Policy](api-versioning.en.md).

```bash
node bin/memento.js export --topic memento-mcp --type fact > out.jsonl
node bin/memento.js export --since 2026-04-01 --output backup.jsonl
node bin/memento.js export --key <key_id> --limit 500
node bin/memento.js export --group team-a --output team-a.jsonl
node bin/memento.js export --include-versions --output full.jsonl
node bin/memento.js export --format-version 1 --output legacy.jsonl
```

Main options: `--key <key_id>`, `--group <id|name>` (fragments of every member key of the group; not combined with `--key`), `--topic`, `--type`, `--since <ISO>`, `--limit <n>`, `--output <FILE>`, `--format-version <1|2>`, `--no-links` (leave out link lines), `--include-versions` (add amendment history lines), `--json` (emit array).

- Fragments are read in id ordered batches and written line by line.
- Only links that are not deleted and whose two ends are both exported are written. Narrowing the scope with `--topic`, `--type`, `--since` or `--limit` drops links to fragments outside it.
- Format version 1 carries the 17 fragment columns only.

Help:

```bash
node bin/memento.js export --help
```

### import

Read fragments (with links and amendment history) from a JSONL file or stdin and load them. Reads format version 2 files (export output) and version 1 files (fragment lines without a header, accepted until 2027-10-03).

```bash
node bin/memento.js import --input out.jsonl
cat out.jsonl | node bin/memento.js import
node bin/memento.js import --input out.jsonl --idempotent --dry-run
node bin/memento.js import --input out.jsonl --key <key_id>
node bin/memento.js import --input full.jsonl --restore
```

Main options: `--input <FILE>`, `--key <key_id>` (target key, master scope when omitted), `--idempotent`, `--dry-run`, `--restore`, `--json`.

Use `--input FILE --resume UUID` to save progress in committed batches. After interruption, repeat the command with the same UUID, file, DB role, and options. A completed job returns its saved report. `--resume` requires a file and cannot be combined with `--dry-run`.

Each fragment line passes the semantic write gate (outside the transaction) and is written through FragmentWriter in its own transaction.

- Email addresses, password fields, mobile phone numbers, API keys and tokens, private keys, resident registration numbers and card numbers are masked, and content longer than 300 characters (1000 for episode) is truncated when stored. Keywords are lowercased.
- The key written is chosen by `--key`; the `key_id` of a file row is never read (it is counted in `ignored.key_id`). The CLI runs with the DB account of the server host, which is the owner path, so `is_anchor` follows the file.
- Counts are imported (newly written), duplicates (same content already stored in the duplicate detection scope, `MEMENTO_DEDUP_SCOPE`), rejected (typed reason) and errors (failures that are not about the row); a row falls in exactly one. `skipped` in `--json` equals `duplicates`.
- Rows the gate does not accept (missing or too short content, more than 4000 characters, malformed keywords, policy violations on a hard-gate key) and rows the database rejects because of their values (CHECK constraints on type, assertion_status and so on) are counted per reason in `rejected_by_reason`, and the import continues with the next line.
- A row whose id exists with different content is rejected as `id_conflict`. `--idempotent` counts only the same id within the same key as a duplicate; an id owned by another key is `id_conflict`. An `idempotency_key` used by another row is rejected as `idempotency_conflict`. When the same row is imported concurrently it is checked once more and counted as a duplicate when the content is the same.
- Input with no header line, no end line and only lines that are not JSON or not records is refused without writing anything and the command exits with code 1.
- A newly written row whose values differ from the file is counted as `transformed` (reason `content`: the gate changed the content, `importance`: the per-type cap lowered the value).
- A link line is written only when both end fragments were handled in the same run. An end that maps to an existing fragment because the content matches links to the existing fragment's id. Amendment history lines attach only to fragments created in this run.
- `--dry-run` processes through the same path and rolls the transaction back at the end. The counts equal those of a real run and no gate metrics are recorded. It is one transaction and holds the locks of the rows it wrote until it ends, so split files into about 5000 fragment lines each. The DB is contacted (input the gate rejects entirely does not connect).
- `--restore` restores stored values. It works only on format version 2 files, skips the minimum quality check and the storage length cut, and writes `importance`, `ttl_tier` and `workspace_source` as in the file. Secret masking still applies while `MEMENTO_WRITE_GATE` is on (when it is off content is neither trimmed nor masked), and one audit log line with the `outcome` (completed, failed) and the counts so far is written whether the run ends or stops on an error. Content is trimmed at both ends, so it is not byte exact. Use it to restore existing rows that a normal import would change or reject under the same `content_hash`.
- `created_at` and `valid_from` use the file value; access counts and the verification time take the values at import time. Embeddings are created by the server's embedding backfill.

Help:

```bash
node bin/memento.js import --help
```

### completion

Print a bash/zsh completion script to stdout.

```bash
node bin/memento.js completion bash >> ~/.bashrc
node bin/memento.js completion zsh  >> ~/.zshrc
source <(node bin/memento.js completion bash)
```

Supported shells: `bash`, `zsh` (bash-compat mode).

Help:

```bash
node bin/memento.js completion --help
```

### hook

Runs from Claude Code and Codex command hooks. Reads the hook JSON that the harness passes on standard input and sends it to the server's `POST /hooks/<client>/<event>`. Server behavior and limits are in [configuration.en.md](configuration.en.md#hook-endpoints), harness setup examples in [getting-started/hooks.en.md](getting-started/hooks.en.md).

```bash
anchormind hook SessionStart --client claude-code
anchormind hook SessionEnd   --client codex --timeout 3000
```

| Option | Description |
|-|-|
| `<event>` | `SessionStart`, `Stop`, `SessionEnd` |
| `--client` | `claude-code`, `codex` |
| `--remote`, `--key` | Server MCP URL and API key. Without them the process environment variables `MEMENTO_CLI_REMOTE` and `MEMENTO_CLI_KEY` are used. Pass the key through the environment instead of the command line (command-line arguments are visible in the process list). Unlike other commands, `hook` does not read the `.env` file of the working directory (harnesses run hooks inside the repository being worked on, so a repository `.env` must not change where the key and excerpt are sent), and it does not check for updates. In a Claude Code plugin hook, the plugin settings pair (`CLAUDE_PLUGIN_OPTION_SERVER_URL`, `CLAUDE_PLUGIN_OPTION_API_KEY`) takes precedence over the `MEMENTO_CLI_*` pair when both are present; when only one is present both are ignored with a warning |
| `--timeout` | Request timeout (ms). Default 1200 for `SessionEnd` (inside the 1.5 second Claude Code SessionEnd hook budget), 5000 otherwise |

- `SessionStart`: writes the server response `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"..."}}` to standard output unchanged.
- `Stop`, `SessionEnd`: takes user and assistant messages (tool calls and results excluded) from the last 4 MiB of the input's `transcript_path` file and sends an excerpt of up to 65536 bytes, newest messages first. When the file cannot be read it uses `last_assistant_message`; when there is nothing to send it ends without a request. Nothing is written to standard output.
- The fields sent to the server are `hook_event_name`, `session_id`, `cwd`, `source` (SessionStart), `git_remote` and `excerpt`. `git_remote` is `remote.origin.url` of the `cwd` repository with credentials and port removed; `transcript_path` is not sent.
- Failures (argument errors, connection failures, non-2xx responses) are written to standard error as `[hook] server responded <status> (<error code>)` and exit with code 1. Both harnesses treat 1 as a non-blocking error (2, which means blocking, is never used).

### init

Creates the Claude Code or Codex plugin from `integrations/` as a local plugin marketplace directory. Installation steps are in [getting-started/plugins.en.md](getting-started/plugins.en.md).

```bash
anchormind init --target claude                    # print the files and diff only (dry-run)
anchormind init --target claude --write            # write to ~/.anchormind/claude-code
anchormind init --target codex --dir ./mk --url https://memento.example.com/mcp --write
```

| Option | Description |
|-|-|
| `--target` | `claude`, `codex` |
| `--dir` | Marketplace directory. Default `~/.anchormind/claude-code` or `~/.anchormind/codex` |
| `--url` | MCP server URL shown in the Codex `config.toml` snippet. A URL with credentials is rejected |
| `--write` | Write the files. Without it nothing is written |
| `--force` | With `--write`, replace existing files whose content differs |

- Each file is reported with a status: `create` (new file), `unchanged` (same content, skipped), `conflict` (different content; `--write` without `--force` writes no file at all and exits with code 1), `blocked` (some component of the path under `--dir` is a symbolic link, or the final path is not a regular file; never written). `create` and `conflict` are followed by a line diff against the existing content.
- `--write` first checks that every location is writable (if any is not, nothing is written), then writes each file to a temporary file in the same directory and renames it into place. If a write fails midway, the files and directories created by this run are removed, replaced files are restored to their previous content, and the command exits with code 1.
- It warns when `anchormind` is not on PATH (the command the plugin hooks run). When the reader closes the output early (`| head`), the exit code still follows the write result.
- Files created: for Claude Code, `.claude-plugin/marketplace.json` (marketplace `anchormind-local`) and, under `plugins/anchormind/`, `.claude-plugin/plugin.json`, `.mcp.json`, `hooks/hooks.json`, `skills/anchormind/SKILL.md`. For Codex, `.agents/plugins/marketplace.json` and, under `plugins/anchormind/`, `plugin.json`, `hooks/hooks.json`.
- The API key is never written to a file and `--key` is not accepted. Claude Code asks for `api_key` when the plugin is enabled and keeps it in the secure credential store. For Codex, the `config.toml` snippet names only the environment variable (`bearer_token_env_var = "MEMENTO_CLI_KEY"`).
- It does not contact a server and does not load the `.env` of the current directory.

### audit

Recompute the `admin_audit_events` audit hash chain in seq order. Connects to the database with the same environment variables as the server.

```bash
node bin/memento.js audit verify
node bin/memento.js audit verify --from-seq 5000 --max-rows 100000
node bin/memento.js audit verify --json
```

| Option | Description |
|-|-|
| `--from-seq <n>` | Start at this seq and also check that it links to the `row_hash` of the row just before it. Without it, start at the first remaining row |
| `--max-rows <n>` | Check at most this many rows (default 1000000) |
| `--json` | Print the result object as JSON |

An intact chain prints the number of checked rows, the anchor (`genesis`, or `checkpoint` after retention cleanup) and the last `row_hash` (`head`) and exits with code 0. A broken chain prints the first broken seq and the reason (`row_hash_mismatch`, `prev_hash_mismatch`, `seq_gap`, `prefix_mismatch`) and exits with code 1. The chain structure is in [configuration.en.md](configuration.en.md#audit-table).

### admin

Emergency recovery for admin accounts. Revokes every admin account session and, with `--user`, resets that account's TOTP and recovery codes (the account enrolls TOTP again at its next login). In the same transaction it writes the audit event `admin.recover` (detail `priority: high`) to the outbox; the server's outbox worker moves it into the audit chain. The master key login works regardless of this command.

The target comes only from `--url` or `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`. This command does not read the `.env` file of the current directory or the `DOTENV_CONFIG_PATH` file, and without a target it ends without connecting (exit code 1). Without `--confirm` it prints the plan and does not connect.

```bash
PGHOST=db.internal PGDATABASE=memento PGUSER=memento PGPASSWORD=... anchormind admin recover --user ops-owner
PGHOST=db.internal PGDATABASE=memento PGUSER=memento PGPASSWORD=... anchormind admin recover --user ops-owner --confirm
anchormind admin recover --url postgres://memento@db.internal:5432/memento --confirm --json
```

| Option | Description |
|-|-|
| `--url <postgres://...>` | Target. Without it, the PG environment variables |
| `--user <username>` | Account whose TOTP and recovery codes are reset. An unknown account changes nothing and exits with code 1 |
| `--confirm` | Apply the changes |
| `--json` | Print the result (`revokedSessions`, `userId`, `outboxId`) as JSON |

---

### group

Manages API key groups and member permissions. It is local only and connects with the server's database settings (`.env`). `<group>` and `<key>` accept an id or a name; when a name matches several entries, use the id. Commands that change something write the same audit events as the admin API, with `channel: "cli"` in the detail. With Redis enabled the changed member keys are announced to running servers at once; otherwise the server applies the change within `MEMENTO_SESSION_KEY_RECHECK_MS` (30 seconds by default).

```bash
memento-mcp group list
memento-mcp group create team-a --description "Team A agents"
memento-mcp group add team-a codex-key                         # default permissions read,share,link
memento-mcp group add team-a reviewer-key --permissions read   # reads only, does not expose its own fragments
memento-mcp group set team-a lead-key --permissions read,share,link,amend,forget
memento-mcp group members team-a
memento-mcp group set team-a codex-key --shared-workspaces proj-a,proj-b   # share opens only these two workspaces
memento-mcp group set team-a codex-key --shared-workspaces all             # share everything again
memento-mcp group limit team-a 50000                           # limit on all member keys' fragments
memento-mcp group limit team-a none
memento-mcp group remove team-a codex-key
memento-mcp group delete team-a --confirm                      # removes memberships; keys and fragments stay
```

| Permission | Meaning |
|-|-|
| `read` | Read fragments of other members that have `share` |
| `share` | Let members that have `read` see this key's fragments |
| `link` | Link fragments of other members this key can read |
| `amend` | Amend fragments of other members this key can read |
| `forget` | Forget fragments of other members this key can read, by id (forget by topic deletes only the key's own fragments) |

An unknown name in `--permissions` changes nothing and exits with code 1. `--json` prints the result as JSON.

`--shared-workspaces` takes the workspaces this member shares, separated by commas; `all` shares everything. With a list, other members read this member's fragments only when they request one of those workspaces. `limit` caps the fragments of all member keys. Once it is reached, member keys' writes are refused with `fragment_limit_exceeded`, and the limit cannot be set below the current count.

| Command | Audit event |
|-|-|
| `create`, `delete` | `admin.group.create`, `admin.group.delete` |
| `add`, `set`, `remove` | `admin.group.member_add`, `admin.group.member_permissions`, `admin.group.member_remove` |
| `limit` | `admin.group.fragment_limit_update` |

### workspace

Brings together, inside one key, a workspace that split under several names. It is local only and `<key>` accepts an id or a name. With an alias, requests for `/home/u/jobs/proj` are handled as `proj`. An alias also applies to sessions that are already open, from their next call. Fragments already stored under the alias name are moved with `merge`. `suggest` lists only paths whose name already exists as a workspace of the same key.

```bash
memento-mcp workspace suggest                                 # path-like workspaces whose last segment is already a workspace of the key
memento-mcp workspace alias codex-key /home/u/jobs/proj proj   # rename requests
memento-mcp workspace aliases codex-key
memento-mcp workspace merge codex-key /home/u/jobs/proj proj   # only counts what would move and close
memento-mcp workspace merge codex-key /home/u/jobs/proj proj --confirm
memento-mcp workspace alias codex-key /home/u/jobs/proj none   # remove the alias
```

`merge` moves one key's fragments under `<from>`, closed rows included, to `<to>`. A fragment whose content is already active under `<to>` stays under `<from>` and is closed; when `<to>` has only a closed copy, the fragment is left as it is. A retention policy on `<from>` (days, no expiry, automatic cleanup) moves to `<to>`. When `<to>` has one too, the two are combined so that keeping wins: cleanup is off if either is off, no expiry is on if either is on, and the longer number of days is kept. The preview shows the combined result. The audit events are `admin.key.workspace_alias_update` and `admin.key.workspace_merge`.

`move` moves only the fragments that match to another workspace. `--from-global` selects global fragments.

```bash
memento-mcp workspace move codex-key --from-global --suggest                          # suggest targets from other fragments of the same session
memento-mcp workspace move codex-key proj --from-global --session <session id>         # preview
memento-mcp workspace move codex-key proj --from-global --session <session id> --confirm
memento-mcp workspace move codex-key proj --from /home/u --topic deploy --confirm
memento-mcp workspace move codex-key proj --from-global --ids ids.txt --confirm       # one id per line
```

Anchors are left out unless `--include-anchors` is given. A finished job can be rolled back from the jobs and trash screen of the admin console.

### key

Local-only commands that move the memory of a key to another key or empty it. `<key>` takes an id or a name, and without `--confirm` they only show a preview.

```bash
memento-mcp key transfer old-key new-key --workspace proj                 # one workspace
memento-mcp key transfer old-key new-key --all --confirm                  # everything
memento-mcp key transfer old-key new-key --global --to-workspace proj --confirm
memento-mcp key transfer old-key new-key --all --keep-source --confirm    # copy
memento-mcp key purge old-key                                             # counts what would go to the trash
memento-mcp key purge old-key --workspace proj --confirm
memento-mcp key purge old-key --permanent --confirm                       # permanent; cannot be undone
```

- After `transfer`, search records, feedback and review decisions stay with the original key.
- `purge` sends fragments to the trash. They are deleted when the retention period ends and can be restored until then.
- Emptying a whole key deactivates it so that nothing new is stored. `--keep-active` leaves it active.
- Anchors are left out unless `--include-anchors` is given. `--json` prints the result as JSON.

### retention

Local-only command that shows and changes automatic cleanup and no expiry for a whole key or one workspace. It connects to the database with the server `.env`, and `<key>` takes an id or a name. In a scope with automatic cleanup off, consolidation and the write path never delete fragments by automatic judgement, never close them by merge or supersession, and never demote permanent fragments to cold. Fragments there are removed only by forget or by an expired retention period.

```bash
memento-mcp retention status                                   # every scope with cleanup off, resume pending or no expiry
memento-mcp retention status --key codex-key                   # applied values and their source for one key
memento-mcp retention preview codex-key --workspace proj       # what the next cycle would touch with cleanup on
memento-mcp retention set codex-key --workspace proj --auto-cleanup off            # only shows the change
memento-mcp retention set codex-key --workspace proj --auto-cleanup off --confirm
memento-mcp retention set codex-key --workspace archive --no-expiry --confirm
memento-mcp retention set codex-key --workspace proj --auto-cleanup on --resume-after-days 7 --confirm
```

- Without `--workspace` the setting applies to the whole key. If the global setting, the whole key or the workspace has cleanup off, the scope is treated as off.
- `--no-expiry` keeps the scope from being deleted by a retention period. `--inherit-expiry` removes no expiry so that the whole-key period applies. Retention days are changed with Set Policy in the admin console or `PUT /keys/:id/retention`.
- Turning cleanup back on starts cleanup after `--resume-after-days` days (default 7, 0 is immediate). Until then the scope is treated as off, so you can run `preview` again and switch it back.
- `preview` counts with the same conditions as the cycle. With part_of group protection on (`MEMENTO_RETENTION_PROTECT_PART_OF`), protected fragments are not counted.
- Without `--confirm` nothing changes, and turning cleanup on or removing no expiry also shows the preview counts.
- A change records the audit event `admin.key.retention_scope_update` in the outbox. With Redis on, running servers apply it at once; without Redis they apply it within a minute.

---

### settings

Show the settings saved in the admin console from the server. Use it when a saved value keeps you out of the console.

```bash
anchormind settings list                      # saved settings, values, who changed them and when
anchormind settings list --json
anchormind settings reset ALLOWED_ORIGINS     # remove a saved value and go back to .env or the default
anchormind settings seal-key --write          # create the key that encrypts saved secrets and write it to .env
```

`list` shows secrets only as `(비밀값)`. `reset` is kept in the change history and tells you when the setting needs a restart. `seal-key` leaves an existing key alone. Start the server with `MEMENTO_SETTINGS_SOURCE=env` to ignore every saved setting.

### db

```bash
anchormind db separate-role --dry-run         # show the SQL only
anchormind db separate-role --write           # create the role and update .env
```

Makes the server connect as a role that does not own the tables, so PostgreSQL row-level security separates API keys a second time. Steps and how to go back are in [row-level-security.md](operations/row-level-security.md).

| Option | Description |
|-|-|
| `--role <name>` | Role to create (default `memento_app`) |
| `--dry-run` | Only show the SQL |
| `--write` | Update `.env` in the current directory (or `DOTENV_CONFIG_PATH`). Without it the values are printed |

---

## Remote Access Examples

Specify `--remote` and `--key` directly, or set environment variables.

```bash
# Direct flags
node bin/memento.js recall "deployment history" \
  --remote https://memento.example.com/mcp \
  --key mmcp_xxx

# Via environment variables
export MEMENTO_CLI_REMOTE=https://memento.example.com/mcp
export MEMENTO_CLI_KEY=mmcp_xxx
node bin/memento.js recall "deployment history"
node bin/memento.js stats
node bin/memento.js remember "deployment complete" --topic deploy --type procedure
```

Using `--remote` or `MEMENTO_CLI_REMOTE` with a local-only command (`serve`, `migrate`, `cleanup`, `backfill`, `health`, `update`, `export`, `import`, `benchmark`, `anchor-scope`, `audit`) returns an error.

---

## Output Format Details

| Format | Characteristics | Recommended for |
|--------|----------------|-----------------|
| `table` | Human-readable aligned table | Direct TTY inspection |
| `json` | Machine-readable JSON | Pipe processing, scripts |
| `csv` | Comma-separated values | Spreadsheets, awk processing |

TTY detection: in pipe or redirect environments (`| jq`, `> out.txt`), `json` is selected automatically even without `--format`.

`recall --format csv` example output:

```
id,type,topic,importance,content
frag-00abc123,fact,infra,0.80,"pg_hba.conf must be configured for remote connections"
frag-00def456,procedure,deploy-2026,0.70,"deployment complete"
```

---

## npm Script Reference

| Script | What it runs |
|--------|-------------|
| `npm start` | `node server.js` (start server) |
| `npm run cli -- <args>` | `node bin/memento.js <args>` |
| `npm run migrate` | `node scripts/migrate.js` |
| `npm run backfill:embeddings` | `node scripts/backfill-embeddings.js` |
| `npm test` | node:test unit tests |
| `npm run test:coverage` | Run the unit tests, then compare line, branch and function coverage totals with `coverage-baseline.json` (`scripts/check-coverage.js`) |
| `npm run test:integration` | Integration and E2E tests (all) |
| `npm run test:integration:llm` | LLM provider integration tests (sequential) |
| `npm run test:e2e` | E2E tests only |
| `npm run test:e2e:local` | Runs `scripts/run-e2e-tests.sh` |
| `npm run test:db` | Real-PostgreSQL tests (row lock order, batch link creation consistency, online indexes and resumable backfill, duplicate detection scope, working memory rows, outbox worker, export and import round trip). Creates and drops a dedicated database per run |
| `npm run test:ci` | `npm test` followed by `npm run test:integration` |
| `npm run lint` | ESLint |
| `npm run lint:ratchet` | `scripts/lint-ratchet.js`. Fails when a per-rule metric grows past the baseline (`scripts/lint-baseline.json`) |
| `npm run lint:migrations` | `scripts/lint-migrations.js`. Checks migration numbering conflicts and convention violations |
| `npm run switches` | `scripts/switch-report.mjs`. Prints the applied value, default and state of every feature switch as a table. `-- --strict` exits with code 1 when a switch has an invalid value |
| `npm run audit:ci` | audit-ci dependency check (`audit-ci.jsonc`) |
| `npm run release -- X.Y.Z` | `scripts/release.js`. Release preparation (version markers, commit, annotated tag). Prints the push and Release commands without running them |

---

## Standalone Script Invocation

### Embedding Consistency Check

```bash
DATABASE_URL=$DATABASE_URL EMBEDDING_DIMENSIONS=1536 \
  node scripts/check-embedding-consistency.js
```

Verifies that the actual vector dimensions stored in `fragments` and `morpheme_dict` match the `EMBEDDING_DIMENSIONS` setting. Prints `PASS` on success or `FAIL` with remediation guidance on mismatch. It also warns that re-embedding is needed when the provider and model of the stored embeddings (`embedding_profile`) differ from the current settings.

```bash
# After re-embedding, record the current settings as the embedding profile
node scripts/check-embedding-consistency.js --record
```

### Vector Dimension Migration (re-run migration-007)

Run after switching embedding providers or changing `EMBEDDING_DIMENSIONS`.

```bash
EMBEDDING_DIMENSIONS=384 DATABASE_URL=$DATABASE_URL \
  node scripts/post-migrate-flexible-embedding-dims.js
```

Updates the vector column dimensions in `fragments`, `morpheme_dict`, and `fragment_synthetic_query` simultaneously. The skip decision compares the (type, declared dimension) pair, and `--dry-run` previews the conversion targets without applying changes. Each table converts inside a transaction and rolls back on mid-step failure. After conversion, `fragments` is re-embedded automatically by the server scheduler, while `morpheme_dict` requires a separate run of `node scripts/backfill-morpheme-dict.js`.

### Embedding Backfill

Re-generate embeddings for fragments with missing or stale vectors.

```bash
node scripts/backfill-embeddings.js
```

### L2 Normalization

Normalize embedding vectors to unit length. Run once after switching providers.

```bash
DATABASE_URL=$DATABASE_URL node scripts/normalize-vectors.js
```

### OAuth client cleanup

Removes old dynamically registered clients that were never used. Clients bound to an API key are excluded. The default is a preview that prints the candidate count and a sample; `--execute` deletes in batches of 200.

```bash
node scripts/purge-oauth-clients.js                         # preview
node scripts/purge-oauth-clients.js --older-than-days 45    # cutoff (default 30)
node scripts/purge-oauth-clients.js --execute               # delete
```

Deletion cannot be undone, so keep a copy of the table with `pg_dump -t agent_memory.oauth_clients` before running it.

### Orphan case_events summary cleanup

Replaces the `summary` of `case_events` rows whose `source_fragment_id` (empty strings excluded) has no row in `fragments` with `[삭제됨]`. Event rows, types, order and edges remain. Closed fragments (`valid_to` set) still have their row and are not targets, and contradiction resolution records are not handled. With `MEMENTO_FORGET_CASCADE=on` (the default) `forget` replaces the summaries in the same transaction, so this script cleans up summaries left by `forget` while the switch is off and by other deletion paths (expiry cleanup, merges).

The target comes only from `--url postgresql://...` or the standard PG environment variables (`PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`). It does not read `.env`, `DOTENV_CONFIG_PATH` or the application settings (`POSTGRES_*`, `DATABASE_URL`), and without a target it refuses with exit code 2 before connecting. The output shows only the host, port and database of the target. The default is a preview that prints the target count and an `event_id` sample (summaries are not printed). A change needs both `--execute` and the backup confirmation flag `--i-have-a-backup`; without the flag it prints the `pg_dump ... -t agent_memory.case_events` command to run and refuses. Changes run in batches of 500 (`--batch`, 1 to 10000) and skip rows locked by other transactions. Exit codes are 0 (success), 1 (execution failure) and 2 (argument or target refused).

```bash
PGHOST=<host> PGDATABASE=<db> PGUSER=<user> PGPASSWORD=<password> \
  node scripts/purge-orphan-case-summaries.js                                   # preview
pg_dump -h <host> -d <db> -t agent_memory.case_events -Fc -f case_events.dump    # backup
PGHOST=<host> PGDATABASE=<db> PGUSER=<user> PGPASSWORD=<password> \
  node scripts/purge-orphan-case-summaries.js --execute --i-have-a-backup       # change
```

Copies that neither this script nor the `forget` deletion cascade handle: contradiction resolution records written while the switch is off hold the first 80 characters of both fragments and are deleted by the cascade when a fragment they point to is forgotten. A resolution record whose fragment was already deleted no longer has that id in `linked_to`, so it cannot be found and its copy remains.

### Import cycle check

```bash
node scripts/import-cycles.js
```

Finds cycles of size 2 or more among the relative imports of `lib`, `config` and `server.js`, and prints the result for static imports only and the result including dynamic imports separately.

### benchmark

Measures recall quality against a goldset of (stored text, paraphrased query) pairs. Seeds the stored texts into an isolated key scope, runs the queries, computes Recall@k / MRR / latency from the rank of the expected fragment, and removes the seeded fragments when finished.

```bash
node bin/memento.js benchmark
node bin/memento.js benchmark --repeat 3 --json
node bin/memento.js benchmark --save-baseline scripts/baseline-recall.json
node bin/memento.js benchmark --baseline scripts/baseline-recall.json
```

Options: `--goldset <path>` (default `tests/fixtures/recall-goldset.jsonl`), `--baseline <path>`, `--save-baseline <path>`, `--limit <n>`, `--repeat <n>`, `--synthetic`, `--page-size <n>`, `--key-scope isolated|corpus`, `--agent-id <id>` (default `benchmark-harness`), `--workspace <name>` (default `__benchmark__`), `--token-budget <n>` (default 4000), `--age-spread <days>` (default 365), `--isolation-probe`, `--no-seed`, `--no-cleanup`, `--format table|json`.

The recall tool itself defaults to a budget of 1,000 tokens, so pass `--token-budget 1000` to see what an agent actually receives. Instead of `store`, an entry may point at its answers with `expected`, a list of other entry ids. An empty `expected` means no answer is stored: the question is left out of the rank metrics, and `metrics.unanswerable` counts how often `evidence.status` still came back as `supported`. `metrics.miss_stages` splits missed queries into not a candidate (`candidate`), outranked (`ranking`) and cut by the token budget (`budget`). `tests/fixtures/recall-goldset-heldout.jsonl` is evaluation data that is not used for tuning, and `scripts/build-locomo-goldset.js` turns LoCoMo conversations into a goldset of the same format.

Goldset entries may carry `mention_days_ago`, `distractor` and `time_range`. `mention_days_ago` seeds the entry that many days in the past, `distractor: true` seeds it without a query, and `time_range` is passed as the recall `timeRange`. The temporal goldset `tests/fixtures/recall-goldset-temporal.jsonl` has 8 queries and 8 distractors.

`--isolation-probe` stores the same texts once more under another harness key, with the same agentId and workspace name, and reports how many of them appear in the evaluated key's recall results as `metrics.isolation.violations`. The value is 0 when isolation holds; anything else makes a `--baseline` comparison a regression. It works in `isolated` mode only.

Before seeding, one line with the target DB (host, port, database) is written to stderr. A run with zero embedded fragments (including `--no-seed`) is refused by `--save-baseline`. The baseline file records the embedding provider, model and dimensions, and a `--baseline` comparison warns when the model or dimensions differ. The `isolated` mode creates the isolation key `benchmark-harness-key` (status `inactive`) row in `api_keys` once.

`--synthetic` generates synthetic reverse queries for the seeded fragments before evaluating, so the augmentation can be measured as a controlled variable. It costs one LLM call per fragment and is therefore off by default.

`--mode action` is an action benchmark. After one tool argument (for example the deploy target host) is updated several times, the argument is filled from the top recall result, and the run counts correct (latest value), stale (an older value) and miss. There are two arms: `slot` stores with the remember `slot` and finds with the recall `slot`; `plain` stores without a slot and finds with the query text and keywords. Each arm reports accuracy, stale rate, mean returned tokens of one recall, and latency p50 and p95. No reader model is called, so results are deterministic and free. The default goldset is `tests/fixtures/action-goldset.jsonl` (entries `{id, arg, query, template, updates[], keywords?}`; updates go into `{v}` in order and the last value is the answer); an entry where one value is part of another is rejected as ambiguous. Seeding uses agentId `action-benchmark`, workspace `__action_benchmark__` and the inactive key `action-benchmark-key`, cleaned at the start and end of each arm.

```bash
node bin/memento.js benchmark --mode action
node bin/memento.js benchmark --mode action --json
```

Exits with code 2 when `--baseline` comparison detects a regression. Tolerances are 2pp for recall and 15% for p95 latency. Repeated evaluations of one seeding show zero spread, but a fresh seeding moves the number by about 1pp, so a tighter tolerance would fire on noise.

| Mode | Candidate set | Reproducible | Use |
|-|-|-|-|
| `isolated` (default) | seeded goldset only | identical across runs | attribution of a change |
| `corpus` | competes with production fragments | varies as the corpus changes | realistic haystack check |

`--repeat` seeds once and evaluates repeatedly, reporting the median and the spread across runs. Seeding is followed by a settle step that waits for morpheme registration and automatic link creation; without it, ranks shift between runs even with identical code.
