# CLI

These commands start the server, search and store memory, and manage keys and cleanup from a terminal. Most of them talk to the database directly, so they work even when the server is not running.

```bash
anchormind <command> [options]             # global install; memento-mcp is the same command
node bin/memento.js <command> [options]    # from the repository
npm run cli -- <command> [options]
```

The commands use the same settings as the server. They read `.env` from the current directory, so run them in the folder that has it, or point `DOTENV_CONFIG_PATH` at the file. Variables already set in the shell win over `.env`. `hook`, `init`, and `admin` never read `.env`. Commands that work with memory and keys also apply the settings saved in the admin console.

Add `--help` to any command to see its options.

## Commands

A command marked "Yes" under Remote can talk to another server with `--remote`. A command marked "No" works on the database or the process directly, so run it on the server host.

| Command | What it does | Remote |
|-|-|-|
| [`serve`](#serve) | Starts the server | No |
| [`migrate`](#migrate) | Applies database migrations | No |
| [`health`](#health) | Checks the database, Redis, embedding settings, and the server | Yes |
| [`update`](#update) | Checks for a new version and applies it | No |
| [`settings`](#settings) | Shows or removes settings saved in the admin console | No |
| [`db`](#db) | Creates a database account that row-level security applies to | No |
| [`admin`](#admin) | Recovers admin accounts in an emergency | No |
| [`audit`](#audit) | Checks that the audit log has not been altered | No |
| [`recall`](#recall) | Searches memory | Yes |
| [`context`](#context) | Prints the memory an agent receives at session start | Yes |
| [`remember`](#remember) | Stores a memory | Yes |
| [`inspect`](#inspect) | Shows one fragment and the fragments linked to it | Yes |
| [`stats`](#stats) | Shows fragment counts and topics | Yes |
| [`session`](#session) | Lists or closes active sessions | Yes |
| [`group`](#group) | Manages key groups and member permissions | No |
| [`workspace`](#workspace) | Merges split workspaces or moves fragments | No |
| [`key`](#key) | Moves a key's memory to another key, or empties it | No |
| [`retention`](#retention) | Turns automatic cleanup and expiry on or off by scope | No |
| [`cleanup`](#cleanup) | Deletes short, useless fragments | No |
| [`backfill`](#backfill) | Creates missing embeddings | No |
| [`export`](#export), [`import`](#import) | Writes memory to a file and reads it back | No |
| [`anchor-scope`](#anchor-scope) | Moves anchors that other agents cannot see into the shared scope | No |
| [`hook`](#hook) | Runs inside Claude Code and Codex hooks | Remote only |
| [`init`](#init) | Creates the Claude Code or Codex plugin | No connection |
| [`completion`](#completion) | Prints a shell completion script | No connection |
| [`benchmark`](#benchmark) | Measures search quality | No |

Commands that delete or move data preview by default. Nothing changes until you add `--execute` or `--confirm`.

## Common options

| Option | Description |
|-|-|
| `--help`, `-h` | Prints help for the command |
| `--format table\|json\|csv` | Output format. The default is `table` in a terminal and `json` when you pipe or redirect |
| `--json` | Same as `--format json` |
| `--remote <URL>` | MCP address of the server to use |
| `--key <KEY>` | API key for the remote server |
| `--timeout <ms>` | Remote request timeout. Default 30000; 5000 for `health` |
| `--verbose` | Prints the stack trace on error |

A failed command exits with code 1. Results go to stdout and server logs go to stderr, so you can pipe `--json` output straight into `jq`. Set `MEMENTO_LOG_STDERR` yourself to change where logs go.

Tables cut long values. Use `json` in scripts.

### Remote access environment variables

| Variable | Description |
|-|-|
| `MEMENTO_CLI_REMOTE` | Server address used when `--remote` is missing |
| `MEMENTO_CLI_KEY` | API key used when `--key` is missing |

```bash
export MEMENTO_CLI_REMOTE=https://memento.example.com/mcp
export MEMENTO_CLI_KEY=mmcp_xxx
anchormind recall "deploy history"
```

Command-line arguments show up in the process list, so pass the key through the environment. In a shell where `MEMENTO_CLI_REMOTE` is set, commands without remote support stop with an error. Unset the variable to use them.

## Server and database

### serve

Starts the server in the foreground. It is the same as `npm start`. `PORT` sets the port (default 57332).

```bash
anchormind serve
```

### migrate

Applies pending migrations in number order. Applied files are recorded in `agent_memory.schema_migrations`, so running it again skips them. For the upgrade order, see the [upgrade notes](operations/upgrade-notes.en.md).

```bash
anchormind migrate
```

### health

Checks the database, Redis, embedding settings, migrations, and the running server. If an environment variable has a bad value, the `Config` line (`configIssues` in JSON) shows its name, the problem, and the value used instead. For embeddings it checks only the settings and does not call the provider.

```bash
anchormind health
anchormind health --strict --check-rls --json
anchormind health --remote https://memento.example.com/mcp --strict
```

| Option | Description |
|-|-|
| `--strict` | Exits with code 1 on a failed check, a pending migration, or a server that is not ready. The database check takes at most 5 seconds and the whole run at most 12 |
| `--check-rls` | Checks that row-level security applies to the database account. Local only |

Migrations recorded in the database without a matching file appear in `migrations.databaseOnly` in JSON. In remote mode it reads the server's `/health` without a key, or `/health/ready` with `--strict`.

### update

Checks for a new version and shows the commands it would run.

```bash
anchormind update              # only checks
anchormind update --execute    # downloads, installs, and migrates, asking before each step
```

If it guesses the install type (git, npm, npx) wrong, use `--redetect`. Other commands also print one line after they finish when a new version exists. Turn that check off with `UPDATE_CHECK_DISABLED=true`, or change its interval with `UPDATE_CHECK_INTERVAL_HOURS` (default 24). If you hit the GitHub request limit, set `GITHUB_TOKEN`.

### settings

Shows and removes the settings saved in the admin console. Use it when a bad value keeps you out of the console.

```bash
anchormind settings list                      # saved values, who changed them, and when; secrets are hidden
anchormind settings reset ALLOWED_ORIGINS     # removes the saved value and goes back to .env or the default
anchormind settings seal-key --write          # creates the key that encrypts secrets (MEMENTO_ADMIN_SEAL_KEY) in .env
```

A running server picks up a `reset` within 10 seconds. If the setting needs a restart, the command says so. `seal-key` does not replace an existing key. Without `--write` it only prints the value. To ignore every saved setting, start the server with `MEMENTO_SETTINGS_SOURCE=env`.

### db

Switches the server to an account that does not own the tables. PostgreSQL does not apply row-level security to the table owner, so a separate account is what lets the database itself keep the memory of different keys apart. For the procedure and how to undo it, see [row-level security](operations/row-level-security.md) (Korean).

```bash
anchormind db separate-role --dry-run    # only prints the SQL
anchormind db separate-role --write      # creates the account and updates .env
```

| Option | Description |
|-|-|
| `--role <name>` | Name of the new account. Default `memento_app` |
| `--dry-run` | Only prints the SQL |
| `--write` | Updates `POSTGRES_USER`, `POSTGRES_PASSWORD`, `MEMENTO_DB_OWNER_URL`, and `MEMENTO_DB_REQUIRE_RLS` in `.env` (or the `DOTENV_CONFIG_PATH` file). Without it, the command prints the values |

If the current account cannot create accounts, the command prints the SQL for an administrator to run and exits with code 1.

### admin

Use this when you cannot get into an admin account. It closes every admin session. With `--user` it also resets that account's TOTP and recovery codes, and the account registers TOTP again at the next login. Master key login is not affected.

```bash
export PGHOST=db.internal PGDATABASE=memento PGUSER=memento PGPASSWORD=...
anchormind admin recover --user ops-owner              # only prints the plan
anchormind admin recover --user ops-owner --confirm
```

| Option | Description |
|-|-|
| `--url <postgres://...>` | Target database. Without it, `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, and `PGPASSWORD` are used |
| `--user <name>` | Account whose TOTP and recovery codes are reset. If it does not exist, nothing changes |
| `--confirm` | Applies the changes |
| `--json` | Prints the result (`revokedSessions`, `userId`, `outboxId`) as JSON |

The target is never read from `.env`, so you cannot reset accounts in the wrong database by accident. The command records the audit event `admin.recover`.

### audit

Recomputes the hashes of the audit log (`admin_audit_events`) to find rows that were changed or removed.

```bash
anchormind audit verify
anchormind audit verify --from-seq 5000 --max-rows 100000 --json
```

| Option | Description |
|-|-|
| `--from-seq <n>` | Starts at this number and checks that it links to the row before it |
| `--max-rows <n>` | Maximum rows to check. Default 1000000 |

When the log is intact, you see the number of rows checked, the starting point (`genesis`, or `checkpoint` after old rows were pruned), and the last hash (`head`). When it is broken, you see the first broken number and the reason (`row_hash_mismatch`, `prev_hash_mismatch`, `seq_gap`, `prefix_mismatch`), and the command exits with code 1.

## Reading and storing memory

### recall

Searches memory.

```bash
anchormind recall "nginx error" --workspace my-project --limit 5
anchormind recall "deploy" --time-range 2026-01-01,2026-12-31 --json
```

| Option | Description |
|-|-|
| `--topic <name>` | Filters by topic |
| `--type <type>` | `fact`, `decision`, `error`, `preference`, `procedure`, `relation` |
| `--limit <n>` | Maximum results. Default 10. The token budget is 200 times this number |
| `--time-range <from,to>` | Date range (ISO 8601) |
| `--workspace <name>` | Searches this workspace and global fragments |
| `--all-workspaces` | Searches every workspace. Needs master access |
| `--include-peer-agents` | Also searches other agents' fragments in the same scope. Needs master access |
| `--pack` | Prints the short answer format that agents receive, as JSON |

Without `--workspace`, the key's default workspace is used. If the key has none, only global fragments are searched. When you get no results, first check that you passed the workspace the memory was stored in.

Table and CSV output have the columns `idx`, `id`, `content`, `topic`, `type`, `importance`, `confidence`, `age_days`, and `access`, with the id and content cut short. Use `--json` for full values.

### context

Prints, as JSON, the memory an agent receives when it starts a session. `--view index` prints a short list instead of full content. The default is `--view full`.

```bash
anchormind context --view index --workspace my-project
```

### remember

Stores one memory. Pass the content as an argument or through stdin (up to 1 MB), not both.

```bash
anchormind remember "Edit pg_hba.conf before connecting to PostgreSQL" --topic infra --type procedure
cat note.txt | anchormind remember --topic docs
anchormind remember "Build with make release" --topic build --workspace my-project
```

| Option | Description |
|-|-|
| `--topic <name>` | Topic. Required |
| `--type <type>` | `fact` (default), `decision`, `error`, `preference`, `procedure`, `relation` |
| `--importance <0-1>` | Importance. Without it, the default for the type is used |
| `--keywords <a,b,c>` | Keywords. They are combined with keywords taken from the content |
| `--source <name>` | Source label. Default `cli` |
| `--workspace <name>` | Workspace to store in. An empty value (`--workspace=`) stores a global fragment |
| `--stdin` | Reads from stdin. Turned on automatically when you pipe |
| `--overflow reject\|truncate` | What to do above 300 characters: refuse and explain (default), or cut and store |

Without `--workspace`, a memory stored locally becomes a global fragment and shows up in searches from every project. In remote mode it goes into the key's default workspace. If the key has no default workspace, the server refuses to store it, because `MEMENTO_MISSING_WORKSPACE` defaults to `reject`.

Values such as passwords, tokens, and phone numbers are masked before storing. If the same content already exists, the command prints the existing id instead of creating a new one. Policy warnings appear in `validation_warnings` in `--json` output.

### inspect

Prints every field of one fragment and the fragments directly linked to it.

```bash
anchormind inspect frag-00abc123
```

### stats

Prints the number of fragments, anchors, and expired fragments, the average utility, the share of cleanup candidates, and the most used topics. If automatic cleanup is off in some scopes, their count appears too. Remote mode needs the master key.

```bash
anchormind stats
```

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

## Sessions

### session

Lists and closes the sessions connected to a running server. On the same host as the server it connects with `PORT` and `MEMENTO_ACCESS_KEY` from `.env`, so no options are needed. For a server on another host, pass `--remote` and the master key.

```bash
anchormind session list --workspace my-project
anchormind session show 0123456789abcdef
anchormind session delete 0123456789abcdef
anchormind session list --remote https://memento.example.com --key "$MEMENTO_ACCESS_KEY"
```

The `sessionId` in `list` is a 16-character reference, not the real session ID. The admin API does not return session IDs as they are. Pass this reference to `show` and `delete`. Tables cut it, so copy it from `--json`. In `list`, `--workspace <name>` shows only the sessions that use that workspace, and `--limit <n>` limits the number of rows.

If you think a session ID has leaked, issue a new one.

```bash
anchormind session rotate <session ID> --reason suspected_leak --key <key that opened the session>
```

`rotate` needs the real session ID that the client sends in the `MCP-Session-Id` header, not the reference, and the API key that opened the session in `--key`. `--reason` is kept in the audit log, up to 256 characters. The connection state, such as the workspace, moves to the new ID, so make the client use it.

## Managing keys and scopes

`<key>` and `<group>` accept an id or a name. If several share a name, use the id. All of these commands accept `--json`, and changes are recorded as audit events. With Redis, a running server applies changes at once. Without it, `group` and `workspace` changes apply within `MEMENTO_SESSION_KEY_RECHECK_MS` (default 30 seconds) and `retention` changes within a minute.

### group

Groups keys so that they can read each other's memory. You choose what each member may do.

```bash
anchormind group create team-a --description "Team A agents"
anchormind group add team-a codex-key                           # default permissions: read,share,link
anchormind group set team-a codex-key --permissions read        # read only
anchormind group members team-a
```

| Command | What it does | Audit event |
|-|-|-|
| `list` | Shows groups and their usage | - |
| `create <name>` | Creates a group. `--description` adds a description | `admin.group.create` |
| `delete <group> --confirm` | Deletes only the group. Keys and fragments stay | `admin.group.delete` |
| `members <group>` | Shows members and their permissions | - |
| `add <group> <key>` | Adds a member | `admin.group.member_add` |
| `set <group> <key>` | Changes a member's permissions or shared scope | `admin.group.member_permissions` |
| `remove <group> <key>` | Removes a member | `admin.group.member_remove` |
| `limit <group> <n\|none>` | Limits the total fragments of all members | `admin.group.fragment_limit_update` |

`add` and `set` take these permissions, separated by commas, in `--permissions`.

| Permission | What it allows |
|-|-|
| `read` | Read fragments of other members that have `share` |
| `share` | Show this key's fragments to other members that have `read` |
| `link` | Link fragments of other members that this key can read |
| `amend` | Amend fragments of other members that this key can read |
| `forget` | Delete, by id, fragments of other members that this key can read. Deleting by topic only affects the key's own fragments |

`--shared-workspaces proj-a,proj-b` shares only the fragments in those workspaces. Other members read them only when they ask for that workspace. `all` shares everything (default).

When the limit is reached, member keys can no longer store and get `fragment_limit_exceeded`. You cannot set a limit below the current number of fragments.

### workspace

Brings together one project that was split under several names. An alias changes requests for that name from the next call on. Fragments that are already stored move with `merge`.

```bash
anchormind workspace suggest                                       # finds names worth merging
anchormind workspace alias codex-key /home/u/jobs/proj proj        # changes future requests
anchormind workspace merge codex-key /home/u/jobs/proj proj        # shows how many would move
anchormind workspace merge codex-key /home/u/jobs/proj proj --confirm
```

| Command | What it does |
|-|-|
| `suggest [--key <key>]` | Finds path-like names whose last folder name is already a workspace |
| `aliases <key>` | Shows a key's aliases |
| `alias <key> <alias> <workspace\|none>` | Creates an alias. `none` removes it |
| `merge <key> <from> <to> [--confirm]` | Moves every fragment in `<from>` to `<to>` |
| `move <key> <to> --from <W>\|--from-global [--confirm]` | Moves only matching fragments |

If `<to>` already has the same content, `merge` leaves that fragment in `<from>` and closes it. Retention settings move too. When both sides have them, the one that keeps memory longer wins: cleanup is off if either side has it off, there is no expiry if either side has none, and the longer retention period is used.

Give `move` one of these conditions.

| Option | Fragments to move |
|-|-|
| `--session <id>` | Stored in that session |
| `--topic <name>` | With that topic |
| `--ids <file>` | Listed in the file, one id per line |
| `--suggest` | Stored in a session that used only the `<to>` workspace. Without `<to>`, it suggests where to move |

Anchors stay behind unless you add `--include-anchors`. Work done by `merge`, `move`, and `key` appears in the job list of the admin console, where you can undo it. The audit events are `admin.key.workspace_alias_update`, `admin.key.workspace_merge`, and `admin.memory.job_complete`.

### key

Moves the memory of one key to another, or empties it. Without `--confirm` it only shows how many fragments are affected.

```bash
anchormind key transfer old-key new-key --all --confirm
anchormind key transfer old-key new-key --workspace proj --keep-source --confirm    # copy
anchormind key purge old-key --confirm                                              # move to the trash
```

| Option | Used by | Description |
|-|-|-|
| `--workspace <W>`, `--global`, `--all` | `transfer`, `purge` | Scope. `transfer` needs one of them. `purge` covers the whole key by default |
| `--to-workspace <W>` | `transfer` | Stores the fragments in this workspace of the target key |
| `--keep-source` | `transfer` | Copies instead of moving |
| `--include-anchors` | `transfer`, `purge` | Includes anchors. For `transfer`, the target key needs the `anchor` permission |
| `--permanent` | `purge` | Deletes at once without the trash. This cannot be undone |
| `--keep-active` | `purge` | Leaves the key active. By default the key is deactivated so that new memory does not pile up again |

Fragments in the trash are deleted after the trash period and can be restored until then. Deactivating a key records the audit event `admin.key.status_update`. After a `transfer`, search history, feedback, and review decisions stay with the original key.

### retention

Turns automatic cleanup and expiry on or off for a whole key or one workspace. Where cleanup is off, a fragment disappears only when someone deletes it or its retention period ends.

```bash
anchormind retention status --key codex-key
anchormind retention set codex-key --workspace proj --auto-cleanup off --confirm
anchormind retention preview codex-key --workspace proj     # what the next cleanup would change if turned on
anchormind retention set codex-key --workspace proj --auto-cleanup on --confirm
```

| Option | Description |
|-|-|
| `--workspace <W>` | Applies only to this workspace. Without it, the whole key |
| `--auto-cleanup on\|off` | Turns automatic cleanup on or off |
| `--resume-after-days <n>` | Starts cleanup n days after you turn it back on. Default 7; 0 starts at once |
| `--no-expiry` | Keeps fragments even after the retention period |
| `--inherit-expiry` | Removes "no expiry" and follows the key's retention period |
| `--confirm` | Applies the change |

If cleanup is off globally, for the key, or for the workspace, it does not run in that scope. The 7-day wait gives you time to check `preview` before everything that piled up is deleted at once. Set the retention period in days with Set Policy in the admin console or `PUT /keys/:id/retention`. `status` without `--key` lists every scope that differs from the default. The audit event is `admin.key.retention_scope_update`.

## Cleanup and transfer

### cleanup

Deletes useless fragments, such as ones under 10 characters or empty session summaries. The exact conditions are in the [maintenance guide](operations/maintenance.md#cleanup-noise) (Korean).

```bash
anchormind cleanup              # only lists the targets
anchormind cleanup --execute
```

| Option | Description |
|-|-|
| `--execute` | Deletes the targets |
| `--include-nli` | Also deletes fragments left behind by contradiction checks |
| `--include-manual` | Also deletes fragments where automatic cleanup is off. By default they are skipped and counted |
| `--lossy-splits` | Instead of deleting, finds long fragments that lost a file name, path, or identifier when they were split. With `--execute`, restores the fragment as it was before the split |

### backfill

Creates embeddings for fragments that have none. Use it after changing the embedding provider, or when fragments were stored during a provider outage. The full procedure is in the [maintenance guide](operations/maintenance.md#임베딩) (Korean).

```bash
anchormind backfill
```

### export

Writes memory as one JSON object per line (JSONL), for backup or for moving to another server. Only open fragments are included. The file format is described in the [format version policy](api-versioning.en.md).

```bash
anchormind export --output backup.jsonl
anchormind export --topic infra --type fact > infra.jsonl
```

| Option | Description |
|-|-|
| `--key <key_id>` | Exports only this key's fragments. Without it, everything |
| `--group <id\|name>` | Fragments of every member of a group. Cannot be combined with `--key` |
| `--topic`, `--type`, `--since <ISO>`, `--limit <n>` | Narrow the range. Links to fragments outside it are left out |
| `--output <file>` | Writes to a file instead of stdout |
| `--format-version 1\|2` | Default 2. Version 1 is the older format with fragments only |
| `--no-links` | Leaves out links |
| `--include-versions` | Adds the edit history |
| `--json` | Prints one JSON array instead of JSONL |

### import

Reads a file made by `export`. Format version 1 files are accepted until 2027-10-03.

```bash
anchormind import --input backup.jsonl --dry-run
anchormind import --input backup.jsonl --key <key_id>
```

| Option | Description |
|-|-|
| `--input <file>` | File to read. Without it, stdin |
| `--key <key_id>` | Stores the memory under this key. Without it, the master scope. `key_id` values in the file are not used |
| `--dry-run` | Processes everything the same way, then rolls back. It holds locks until the end, so split the file into about 5000 lines |
| `--idempotent` | Counts a line as a duplicate when the same id exists under the same key. Without it, the line is rejected as `id_conflict` |
| `--resume <UUID>` | Saves progress. After an interruption, run it again with the same UUID, file, and options to continue. Needs `--input` and cannot be combined with `--dry-run` |
| `--restore` | Restores the stored values as they were. Format version 2 only |
| `--json` | Prints the result as JSON |

Imported fragments go through the same checks as fragments stored on the server. Passwords and tokens are masked, content above 300 characters (1000 for `episode`) is cut, and importance is lowered to the limit for the type. To bring back a backup as it was, use `--restore`. It skips the cutting and the importance limit and only masks secrets.

Every line is counted as one of these.

| Item | Meaning |
|-|-|
| `imported` | Stored as new |
| `duplicates` | The same content already exists |
| `rejected` | The line cannot be stored: the content is missing or too short, is over 4000 characters, or has a bad type. `rejected_by_reason` has the count per reason |
| `errors` | A failure that has nothing to do with the line |

Lines stored differently from the file are counted in `transformed` by reason (`content`, `importance`). Rejected lines do not stop the import. The same id with different content is `id_conflict`, and an idempotency key used by another fragment is `idempotency_conflict`. If no line in the file can be read, nothing is stored and the command exits with code 1. Embeddings are not in the file, so the server creates them later. Retention settings are not in the file either, so set them again on the new server.

### anchor-scope

An anchor is an important fragment that cleanup never deletes. This command finds anchors tied to one agent, which other agents cannot see, and moves them into the shared scope. You need it if you stored anchors with an explicit `agentId`. For when to run it during an upgrade, see the [upgrade notes](operations/upgrade-notes.en.md). Output is always JSON and never includes content.

```bash
anchormind anchor-scope                                       # lists the targets
anchormind anchor-scope --classifications approved.json --execute --approve-shared
```

| Option | Description |
|-|-|
| `--classifications <file>` | Your decisions: `{"shared": [id], "private": [id]}`. Only ids in `shared` are moved |
| `--workspace <name>`, `--agent <id>` | Narrow the targets |
| `--include-non-anchors` | Includes fragments that are not anchors |
| `--execute` | Moves the fragments. Needs `--classifications` and `--approve-shared` |
| `--backfill-snapshots` | Fills in missing agent information in the edit history and case records. To run it, add `--execute --approve-backfill` |
| `--batch-size <n>` | Rows handled at once by `--backfill-snapshots`. Default 500, from 1 to 10000 |

If the edit history of a fragment you want to move lacks agent information, the command refuses to run. Run `--backfill-snapshots` first.

## Connecting clients

### hook

Claude Code and Codex run this command from their hooks. It fetches memory when a session starts and sends the recent conversation to the server when it ends. For setup, see [hooks](getting-started/hooks.en.md).

```bash
anchormind hook SessionStart --client claude-code
anchormind hook SessionEnd --client codex --timeout 3000
```

| Option | Description |
|-|-|
| `SessionStart`, `Stop`, `SessionEnd` | Hook event |
| `--client` | `claude-code` or `codex` |
| `--remote`, `--key` | Server address and key. Without them, `MEMENTO_CLI_REMOTE` and `MEMENTO_CLI_KEY` are used |
| `--timeout <ms>` | Default 1200 for `SessionEnd` and 5000 for the rest. Claude Code gives `SessionEnd` hooks only 1.5 seconds |

- `SessionStart` prints the memory from the server to stdout, which puts it into the conversation.
- `Stop` and `SessionEnd` pick recent messages, up to 64 KB, from the end of the transcript file and send them. Tool calls and results are not sent.
- The server receives the event name, session ID, working folder, git remote address (without credentials), and the conversation excerpt.
- On failure it writes one line to stderr and exits with code 1. Both clients treat 1 as a non-blocking error and keep going.
- It does not read `.env`. Hooks run inside the repository you are working in, and that repository's `.env` must not be able to change where your conversation is sent.

Inside the Claude Code plugin, the plugin settings arrive as `CLAUDE_PLUGIN_OPTION_SERVER_URL` and `CLAUDE_PLUGIN_OPTION_API_KEY`. When both are present they win over `MEMENTO_CLI_*`. When only one is present, both are ignored with a warning.

### init

Creates the Claude Code or Codex plugin in a local folder. For installation, see [plugins](getting-started/plugins.en.md).

```bash
anchormind init --target claude            # only lists the files
anchormind init --target claude --write
```

| Option | Description |
|-|-|
| `--target` | `claude` or `codex` |
| `--dir <folder>` | Where to create it. Default `~/.anchormind/claude-code`, `~/.anchormind/codex` |
| `--url <address>` | Server address shown in the Codex `config.toml` instructions |
| `--write` | Writes the files |
| `--force` | Used with `--write`. Replaces existing files that differ |

Each file is printed with a status.

| Status | Meaning |
|-|-|
| `create` | A new file |
| `unchanged` | Already the same |
| `conflict` | A file with different content exists. Without `--force`, nothing is written and the command exits with code 1 |
| `blocked` | A symbolic link or not a regular file. Never written, even with `--force` |

If writing fails partway, it removes the files it created and restores the ones it replaced. The API key is never written to a file. Claude Code asks for it when you enable the plugin and keeps it in the secure store. Codex reads it from the `MEMENTO_CLI_KEY` environment variable.

### completion

Prints a shell completion script for `bash` or `zsh`.

```bash
source <(anchormind completion bash)
```

## Measuring search quality

### benchmark

Searches with questions whose answers are known and measures how high the answer ranks. The questions and answers come from a goldset file. The command stores the answers under a separate key, runs the questions, and deletes what it stored. The procedure and pass criteria are in the [testing guide](testing.md#검색-품질-측정) (Korean). It connects with `POSTGRES_*` and prints the target when it starts. Run it on a disposable database, not in production.

```bash
anchormind benchmark
anchormind benchmark --baseline scripts/baseline-recall.json
```

| Option | Description |
|-|-|
| `--goldset <file>` | Default `tests/fixtures/recall-goldset.jsonl` |
| `--baseline <file>` | Compares with a saved baseline |
| `--save-baseline <file>` | Saves the result as a baseline. Refused when no fragment has an embedding |
| `--limit <n>` | Uses only the first n entries |
| `--repeat <n>` | Stores once, measures n times, and reports the median. Default 1 |
| `--page-size <n>` | Maximum fragments per recall. Default 10 |
| `--token-budget <n>` | Token budget per recall. Default 4000. To see what an agent receives, use 1000, the default of the recall tool |
| `--key-scope isolated\|corpus` | `isolated` (default) ranks only the goldset. `corpus` ranks it together with the other fragments in the database |
| `--age-spread <days>` | Spreads storage times over the past n days. Default 365; 0 stores everything as of now |
| `--isolation-probe` | Stores the same text under another key and counts how many of those fragments leak into the results. It must be 0. Only for `isolated` |
| `--synthetic` | Generates expected questions for the stored fragments before measuring. Calls the LLM once per fragment |
| `--agent-id <id>`, `--workspace <name>` | Where to store. Default `benchmark-harness`, `__benchmark__` |
| `--no-seed`, `--no-cleanup` | Skips storing, or keeps what was stored |
| `--mode action` | Runs the tool argument benchmark |
| `--format table\|json` | Output format |

The command exits with code 2 when Recall drops more than 2 percentage points below the baseline or p95 latency rises more than 15%. It exits with 1 when the baseline cannot be compared.

`--mode action` stores a setting that changed several times, such as a deploy host, and checks whether the top result is the latest value. The latest value counts as `correct`, an older one as `stale`, and neither as `miss`. It reports storage with `slot` and without `slot` separately. The default goldset is `tests/fixtures/action-goldset.jsonl`.

## npm scripts

| Script | What it runs |
|-|-|
| `npm start` | Starts the server |
| `npm run cli -- <args>` | `node bin/memento.js <args>` |
| `npm run migrate` | Applies migrations |
| `npm run backfill:embeddings` | Creates missing embeddings |
| `npm run backfill:synthetic-query-versions` | Brings expected questions up to date |
| `npm run switches` | Prints the current value of every feature switch as a table |
| `npm run build:native` | Builds the Rust tokenizer. Needs cargo |

The operation scripts in `scripts/` are in the [maintenance guide](operations/maintenance.md) (Korean), the test and lint scripts in the [testing guide](testing.md) (Korean), and the release script in [CONTRIBUTING](../CONTRIBUTING.md).
