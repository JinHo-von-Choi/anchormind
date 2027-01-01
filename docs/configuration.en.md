# Configuration

Most settings are changed in the admin console. Only the values the server needs before it starts go in `.env`. Installation steps are in [INSTALL.en.md](INSTALL.en.md).

## Settings you must choose

```env
MEMENTO_ACCESS_KEY=<value from: openssl rand -hex 24>
POSTGRES_HOST=localhost
POSTGRES_PORT=5432
POSTGRES_DB=memento
POSTGRES_USER=postgres
POSTGRES_PASSWORD=<database password>
EMBEDDING_PROVIDER=transformers
```

| Variable | Why you need it |
|-|-|
| MEMENTO_ACCESS_KEY | The master key. You use it to sign in to the admin console and for `Authorization: Bearer`. The server does not start without it |
| POSTGRES_HOST, POSTGRES_PORT, POSTGRES_DB, POSTGRES_USER, POSTGRES_PASSWORD | Connection details for the PostgreSQL database that stores memories. It needs the pgvector extension |
| EMBEDDING_PROVIDER | Where the vectors for search by meaning are made. `transformers` makes them inside the server without an API key. For an external API, set the provider and its key ([embedding.en.md](embedding.en.md)) |

The vector length is fixed when you first run migrations, so it is best to choose the embedding provider first. You can change it later, but every vector has to be made again.

Set these as well if people connect from other computers or the internet. The checklist to go through before you expose the server is in [operations/hardening.en.md](operations/hardening.en.md).

| Variable | Why you need it |
|-|-|
| MEMENTO_PUBLIC_URL | The https address people connect to. Without it, OAuth sign-in works only from the server's own address (localhost) |
| MEMENTO_TRUSTED_PROXIES | The address of the proxy in front of the server. Without it, everyone appears to come from the proxy and shares one rate limit |
| ALLOWED_ORIGINS | Web addresses that may connect from a browser. You do not need it if you use only CLI and desktop apps |
| MEMENTO_ADMIN_SEAL_KEY | Encrypts API keys saved in the console and TOTP secrets. You need it for admin accounts or to save API keys in the console |

## Changing a value

### Admin console

Open `/v1/internal/model/nothing` and go to **Settings**. The first screen describes in sentences how the server behaves now. Select a value in a sentence to open the screen that changes it. If you do not know the name, type what you want in the search box, such as "text gets cut off" or "cors".

| Screen | When to use it |
|-|-|
| Settings home | To read the current state or see what needs attention |
| Group screens (access, saving, search, AI models and external sending, cleanup, limits, server and logs) | To change a value while seeing an example of what each choice does |
| All settings | To search by variable name or by where the value comes from. You can show only the values that differ from the default |
| Change history | To see who changed what and when, and to go back to an earlier value |

When you save, the old and new values are shown side by side. If the value needs a restart, you can restart the server from the same dialog. Security settings ask you to confirm with your admin account or the master key.

To save LLM and embedding API keys in the console, you need `MEMENTO_ADMIN_SEAL_KEY`. `anchormind settings seal-key --write` creates the key and writes it to `.env`. Saved secrets are encrypted, and only the last 4 characters are shown.

### When a setting is in more than one place

The first one wins. CLI commands and maintenance scripts use the same order.

1. The value saved in the admin console
2. Environment variables and `.env`
3. The default

If you run several servers, the others pick up a change within 10 seconds.

### Values the console does not change

Values the server needs before it starts, such as the database and Redis connection, `MEMENTO_ACCESS_KEY`, `MEMENTO_ADMIN_SEAL_KEY`, `PORT` and `LOG_DIR`, and values used by commands go in `.env` or the service definition. The console shows only whether they are set.

| Variable | Default | Description |
|-|-|-|
| MEMENTO_SETTINGS_SOURCE | (none) | `env` ignores every value saved in the admin console |
| DOTENV_CONFIG_PATH | `.env` | The environment file the server and commands read. If unset, they read `.env` in the current folder |

### If you change something by mistake

- If the server fails to start with the new settings or is not ready within 60 seconds, it goes back to the previous values and restarts.
- Some settings could lock you out of the console, such as the allowed addresses. After you apply one, select **Keep** within 2 minutes or it goes back to the previous value.
- If you still cannot open the console, run `anchormind settings list` on the server to see the saved values and `anchormind settings reset <name>` to remove one.
- If the server cannot reach the database at startup, it waits for the connection instead of starting without the saved settings.

### How to read the tables

In the tables below, a variable marked `now` in the **Applies** column takes effect without a restart when you save it in the admin console. A variable marked `restart` takes effect after the server restarts. If you edit `.env`, always restart the server.

**Accepts** is the range the admin console takes. A wrong value in `.env` is handled as follows.

| Value | What happens |
|-|-|
| Empty or only spaces | Same as not setting it |
| Text where a number is expected, or a value that is not in the list | The default is used |
| A number out of range | Depending on the variable, it becomes the default or the nearest limit, or is used as is |

`MEMENTO_RETENTION_MODE` is an exception. A wrong value works as `manual`, not the default `auto`, so a typo cannot delete memories. With a wrong `MEMENTO_AUTO_PROMOTE_ANCHORS` or `MEMENTO_CONTEXT_WORKSPACE_ANCHOR_RESERVE`, the server does not start.

Names with a problem appear in the startup log line `[Startup] 환경 변수 값 N건이 기대와 다르다`. Variables that are no longer used but are still in `.env` appear there too, so remove them. They are `MEMENTO_STORAGE`, `ENABLE_PATTERN_ABSTRACTION`, `MEMENTO_SYMBOLIC_TIMEOUT_MS`, `MEMENTO_SYMBOLIC_MAX_CANDIDATES`, `MCP_REJECT_NONAPIKEY_OAUTH`, `MEMENTO_ADMIN_LEGACY_ASSETS`, `DB_QUERY_TIMEOUT`, `MEMENTO_API_KEY_DELETE_GUARD`, `CACHE_DB_TTL`, `FRAGMENT_DEFAULT_LIMIT`, `RATE_LIMIT_MAX_REQUESTS` and `SSE_RETRY_MS`.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_CONFIG_STRICT | false | true, false | restart | With `true`, the server does not start and exits with code 78 if there is any problem of the kind above |

### Seeing which features are on

`npm run switches` prints the current value, default and source of each feature switch. It reads only the shell environment, so load `.env` into the shell first if you want to check that file.

```bash
set -a; . ./.env; set +a
npm run switches
npm run switches -- --strict   # exits with code 1 if a switch has a wrong value
```

The same information is in two more places.

- The startup log line `[Startup] switches:` shows how many are on, how many are off, and which differ from the default.
- The `switches` field of the admin API `GET /v1/internal/model/nothing/stats` has `total`, `on`, `off`, `mode` (switches that choose a behavior instead of on or off), `nonDefaultCount`, `nonDefault`, `invalid` and `fromProfile` (switches set by the security profile).

If a recommended setting is missing, its name appears in the startup log line `[Startup] Recommended settings not applied:`.

## Server and connections

| Variable | Default | Description |
|-|-|-|
| PORT | 57332 | The port the server listens on |
| MEMENTO_BIND_HOST | (none) | The address the server listens on. If empty, it listens on every network interface, or only on `127.0.0.1` when you run without a key (`MEMENTO_AUTH_DISABLED=true`). Set `127.0.0.1` if only a proxy on the same machine connects |
| NODE_ENV | (none) | With `production`, the default `LOG_LEVEL` is `info`. Otherwise it is `debug` |
| MEMENTO_RUNTIME | (none) | With `docker`, update instructions are given for a Docker installation. The official image already sets it |
| WORKER_ID | single | The name shown as `workerId` in the health response. Use it to tell several servers apart |

To run a container without authentication, set `MEMENTO_BIND_HOST=0.0.0.0` so that port mapping works.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_PUBLIC_URL | (none) | origin list | restart | The address people connect to. Separate several with commas, for example `https://memory.example.com,https://mcp.example.org` |
| KEEP_ALIVE_TIMEOUT_MS | 75000 | 0 to 3600000 | restart | How long a connection stays open waiting for the next request (ms). Match it to the proxy in front |
| HEADERS_TIMEOUT_MS | 76000 | 1000 to 3600000 | restart | How long to wait for all request headers (ms). Keep it longer than `KEEP_ALIVE_TIMEOUT_MS` |
| REQUEST_TIMEOUT_MS | 60000 | 0 to 3600000 | restart | How long to wait for a whole request (ms). 0 means no limit |
| COMPRESSION_LEVEL | 6 | 0 to 9 | restart | gzip level for responses. 0 does not compress and 9 compresses the most |
| MIN_COMPRESS_SIZE | 1024 | 0 or more | restart | Responses smaller than this many bytes are not compressed |
| SSE_HEARTBEAT_INTERVAL_MS | 25000 | 1000 to 3600000 | restart | How often to check that an open SSE connection is alive (ms) |
| SSE_MAX_HEARTBEAT_FAILURES | 10 | 1 to 1000 | restart | The session ends after this many failed checks in a row |
| MEMENTO_HEALTH_READY_DB_TIMEOUT_MS | 2000 | 100 to 4500 | restart | How long `GET /health/ready` waits for the database (ms). The watchdog needs an answer within 5 seconds, so keep it shorter than that |
| MEMENTO_SHUTDOWN_DEADLINE_MS | 60000 | 0 to 3600000 | restart | How long to wait for running work after a stop signal (ms). After that the server exits with code 1. 0 waits until the work is done |
| ENABLE_OPENAPI | false | true, false | restart | With `true`, `GET /openapi.json` returns the API description. When called with an API key, it lists only the tools that key may use |

`MEMENTO_PUBLIC_URL` is used to build `issuer` and `resource` in the OAuth metadata and `resource_metadata` in 401 responses. The entry that matches the request's `Host` is used, or the first entry if none matches. If it is empty, the metadata is returned only for requests to `localhost`, `127.0.0.1` and `[::1]`, and other requests get a 500. This keeps a forged `Host` from becoming a sign-in address. Entries with a path or query are not used.

### Behind a proxy

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_TRUSTED_PROXIES | (none) | address range list | restart | Address ranges of the proxies in front, for example `127.0.0.1,10.0.0.0/8`. `X-Forwarded-For` and `X-Forwarded-Proto` are trusted only from these addresses |
| TRUST_PROXY_HOPS | (none) | 0 to 10 | restart | The number of proxies in front. Not used when `MEMENTO_TRUSTED_PROXIES` is set |

Use `MEMENTO_TRUSTED_PROXIES` if you can. `TRUST_PROXY_HOPS` cannot tell when a request reaches the server port without going through the proxy. Someone who connects directly could then put any address in the header and pretend to be someone else.

If any entry cannot be read as an address range, the whole of `MEMENTO_TRUSTED_PROXIES` is ignored. If both are empty, the headers are not read and the connecting address is used. When the setup looks wrong, `healthFlags` in the admin API `/stats` shows a flag.

| Flag | Meaning |
|-|-|
| `trust_proxy_hops_unset` | Proxy headers arrived, but no trusted proxy is set |
| `trust_proxy_hops_only` | The headers are trusted based on `TRUST_PROXY_HOPS` alone |

### Connecting from a browser

CLIs, desktop apps and IDE extensions do not send an `Origin` header, so this section does not affect them.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| ALLOWED_ORIGINS | (none) | origin list | restart | Web addresses that may connect to MCP. When set, requests from other addresses get a 403. When empty, `MCP_STRICT_ORIGIN` and `MEMENTO_CORS_MODE` apply |
| ADMIN_ALLOWED_ORIGINS | (none) | origin list | restart | Web addresses that may open the admin console. When empty, no address is blocked |
| MCP_STRICT_ORIGIN | true | true, false | restart | Rejects requests from web addresses outside the allow list with a 403. This stops a malicious page from calling a local server through the browser (DNS rebinding) |
| MEMENTO_CORS_MODE | allowlist | reflect, observe, allowlist | now | Whether other web addresses may read responses when `ALLOWED_ORIGINS` is empty. `allowlist` allows only the list and `reflect` allows all. `observe` allows all and logs each new address |
| MEMENTO_FRAME_OPTIONS | deny | deny, off | now | With `deny`, other sites cannot show this server's pages in an iframe |

The allow list used by `MCP_STRICT_ORIGIN` and `allowlist` is `OAUTH_TRUSTED_ORIGINS` plus the built-in trusted addresses (claude.ai, chatgpt.com, platform.openai.com, copilot.microsoft.com, gemini.google.com). `MCP_STRICT_ORIGIN` also accepts `ALLOWED_ORIGINS` and the server's own addresses (`localhost`, `127.0.0.1`, `[::1]`).

`MEMENTO_CORS_MODE=allowlist` does not reject requests. It leaves out `Access-Control-Allow-Origin` for addresses outside the list, so the browser cannot read the response.

These settings are recommended for a server used only by CLI and desktop apps. `ALLOWED_ORIGINS` must include the address where you open the admin console.

```env
ALLOWED_ORIGINS=https://memento.example.com
MEMENTO_CORS_MODE=allowlist
MEMENTO_FRAME_OPTIONS=deny
```

Every response has `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. Add the HSTS header in the proxy that handles TLS. In nginx, a location with any `add_header` line does not inherit `add_header` from the server level, so write HSTS again in that location.

## Authentication and permissions

| Variable | Default | Description |
|-|-|-|
| MEMENTO_ACCESS_KEY | (none) | The master key. Without it the server exits with code 78 |
| MEMENTO_AUTH_DISABLED | false | With `true`, every request is handled with master permissions and no key. Use it only for development and tests. It works only when `MEMENTO_ACCESS_KEY` is empty |

### Reject or only warn

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_SECURITY_PROFILE | standard | standard, strict | restart | `strict` changes the variables listed below the table to the rejecting value, unless you set them yourself |
| MEMENTO_WORKSPACE_READ_AUTHZ | enforce | off, warn, enforce | now | Requests to read memories outside the key's `allowed_workspaces`. `enforce` rejects with `-32001` and says which workspaces the key can read. `warn` handles the request and records it |
| MEMENTO_SESSION_CREDENTIAL_CHECK | enforce | off, warn, enforce | now | Requests with a session id but no credentials. `enforce` returns 401 if credentials are missing or expired, and 403 if they belong to someone other than the session owner |
| MEMENTO_SESSION_ID_POLICY | enforce | warn, enforce | now | Session ids sent in the URL query, and ids in a format the server does not create. `enforce` returns 400 for the first and 404 for the second |
| MEMENTO_RESERVED_AGENT_IDS | enforce | warn, enforce | now | Requests that send the server-only names `system` or `admin` as agentId. `enforce` rejects them with `-32001`. The master key may use them |
| MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE | true | true, false | restart | With `true`, a key that is not bound to an agent may send an agentId. Each use adds to `mcp_legacy_unbound_agent_scope_total`. When it stops growing, change this to `false` |
| MEMENTO_OAUTH_REDIRECT_CHECK | enforce | warn, enforce | now | When the address for an OAuth error is not registered. `enforce` answers 400 without redirecting. `warn` redirects and logs it |
| MEMENTO_SSE_QUERY_KEY | deny | allow, deny | now | Whether old SSE connections may send the master key as `?accessKey=` in the URL. URLs end up in proxy logs, so `deny` is recommended |
| MEMENTO_AUTH_STORE_UNAVAILABLE_STATUS | 401 | 401, 503 | restart | The response when a key cannot be checked because the database is down. `503` adds `Retry-After: 10` so clients try again shortly |

`MEMENTO_SECURITY_PROFILE=strict` sets the following values. A variable you set yourself comes first.

- `enforce`: `MEMENTO_WORKSPACE_READ_AUTHZ`, `MEMENTO_ANCHOR_PERMISSION`, `MEMENTO_DIRECTIVE_ORIGIN_GATE`, `MEMENTO_TOOL_ARGS_VALIDATION`, `MEMENTO_RESERVED_AGENT_IDS`, `MEMENTO_SESSION_ID_POLICY`
- `reject`: `MEMENTO_MISSING_WORKSPACE`
- `false`: `MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE`

`MEMENTO_WORKSPACE_READ_AUTHZ` applies to `recall`, `context`, `graph_explore`, `fragment_history`, `slot_list`, `reconstruct_history`, `search_traces` and resource reads. It also applies when a non-master session asks for the master-only preset (`audit`). With `warn`, `memento_workspace_read_authz_total{surface,reason,outcome="would_deny"}` shows how many requests would be blocked if you switched to rejecting. `reason` is one of `explicit_out_of_range`, `default_out_of_range` (the key's default workspace is outside its allowed list), `all_workspaces`, `lookup_failed` and `preset_requires_master`.

With `MEMENTO_SESSION_CREDENTIAL_CHECK=enforce`, a client that sends its key only on the first request gets a 401. Change the client to send the key on every request, or use `warn` if you cannot. Results are counted in `memento_session_credential_total{result}` (`match`, `absent`, `invalid`, `mismatch`).

Failures to read the key store are counted in `mcp_auth_store_errors_total{operation}` and `memento_auth_denied_total{reason="store_unavailable"}`. The master key works even when the database is down.

### Workspaces and rejection per key

Allowed workspaces, the default workspace, the default mode, strict saving rules and the external sending policy are set per key, not with environment variables. Change them under **ACCESS POLICY** in the key details of the admin console, or with `PATCH /v1/internal/model/nothing/keys/:id/policy`. Changes take effect in about 30 seconds at the latest.

| Field | Meaning |
|-|-|
| `allowed_workspaces` | Workspaces this key may use. `null` means no limit. Up to 64 entries of up to 128 characters each |
| `default_workspace` | The name used when neither the request nor the session has a workspace |
| `default_mode` | The preset used when the session does not choose one |
| `symbolic_hard_gate` | With `true`, a save that breaks a saving rule or the secret check is rejected instead of only warned about. The rejection code is `SYMBOLIC_POLICY_VIOLATION` |
| `egress_policy` | Which LLM providers may receive memories. See "External sending policy" |

`allowed_workspaces` works differently for reads and writes.

- Reads follow `MEMENTO_WORKSPACE_READ_AUTHZ`. The key can read only the listed workspaces and shared memories (memories without a workspace).
- Writes with a name outside the list are saved, with `workspaceNotAllowed` in `validation_warnings`. To reject them, set `MEMENTO_WORKSPACE_GATE=true` and turn on `symbolic_hard_gate` for that key. Writes without a workspace are not compared with this list. `MEMENTO_MISSING_WORKSPACE` decides what happens to them.
- With an empty array (`[]`), no workspace name is in the list. The key can then read only shared memories, and every write that names a workspace gets the warning or rejection above.

### API keys

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| DEFAULT_PERMISSIONS | read,write | permission list | restart | Permissions given to a new key when none are chosen |
| MEMENTO_SESSION_KEY_RECHECK_MS | 30000 | 0 to 3600000 | now | How often an open session checks its key again (ms). Sessions of disabled, deleted or expired keys close within this time. 0 turns the check off |
| MEMENTO_KEY_ROTATION_GRACE_HOURS | 24 | 0 to 720 | now | How many hours the old key keeps working after you rotate it. `graceHours` in the request comes first. 0 blocks the old key at once |
| MEMENTO_KEY_LAST_USED_INTERVAL_SEC | 60 | 0 to 86400 | now | How often a key's last use is recorded (seconds). 0 records every request. Daily usage is counted on every request regardless of this value |

Key changes made in the admin console or the CLI take effect at once, without waiting for `MEMENTO_SESSION_KEY_RECHECK_MS`. With several servers, turn on Redis so the others hear about the change at once too. Without Redis, or if you edit the database directly, the change can take as long as this interval.

### OAuth and sessions

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| SESSION_TTL_MINUTES | 43200 | 1 to 525600 | restart | The session ends this many minutes after its last use. The default is 30 days, counted again on each use |
| OAUTH_ACCESS_TOKEN_TTL_SECONDS | SESSION_TTL_MINUTES × 60 | 1 or more | restart | How long an OAuth access token lasts (seconds). The expiry moves forward while it is in use |
| OAUTH_TRUSTED_ORIGINS | (none) | origin list | restart | Web addresses people may return to after signing in. Added to the built-in trusted addresses |
| OAUTH_ALLOWED_REDIRECT_URIS | (none) | URI list | restart | redirect_uri values that must match exactly. Use it to accept only certain apps when one web address hosts several |
| MCP_ALLOW_AUTO_DCR_REGISTER | false | true, false | restart | With `true`, an unknown app that returns to an address outside the trusted list is registered during sign-in. With `false`, it must register first with `POST /register` |
| MEMENTO_DCR_MAX_PER_HOUR | 100 | 0 or more | now | OAuth apps one server registers per hour. More get a 429. Registrations made with an API key are counted separately. 0 means no limit |
| MEMENTO_ROTATE_RATE_LIMIT_PER_MIN | 5 | 1 or more | restart | How many times per minute one address may get a new session id with `/session/rotate` |

An OAuth refresh token lasts twice as long as `SESSION_TTL_MINUTES` and cannot be set separately. With the default, that is 60 days.

If a client loses its connection and comes back with the same token but no session id, the server continues its earlier session, including the workspace and permissions. You do not need to set anything.

### Admin accounts

If you create accounts that sign in with a password and TOTP, you can use the admin console without the master key. With no accounts, only the master key works. After you create accounts, the master key still works for emergencies.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_ADMIN_USERS | on | on, off | now | `off` closes account sign-in and the account API (`/v1/internal/model/nothing/admin-users`) and accepts only the master key |
| MEMENTO_ADMIN_AUTH_BACKOFF | on | on, off | now | After 5 wrong master keys in a row, the next attempt is delayed by 1, 2, 4 seconds and so on, up to 60 seconds. During the delay even the right key gets a 429 |

| Variable | Default | Description |
|-|-|-|
| MEMENTO_ADMIN_SEAL_KEY | (none) | Encrypts TOTP secrets and API keys saved in the console. Without it, TOTP enrollment fails with 503 `totp_seal_key_missing` |

The seal key has the form `id:key`. The key is 32 bytes, written in base64 or as 64 hex characters. If you lose it, the encrypted values cannot be read, so keep a copy outside the server. To replace the key:

1. Put the new key first and keep the old one after it (`MEMENTO_ADMIN_SEAL_KEY=v2:<new key>,v1:<old key>`).
2. Restart the server and have every admin sign in once. Signing in encrypts the TOTP secret again with the new key.
3. Save the API keys stored in the console again.
4. Remove the old key.

These rules apply to accounts.

| Item | Rule |
|-|-|
| First account | With no accounts, call `POST /v1/internal/model/nothing/admin-users/bootstrap` with the master key or create it in the console. If one exists, you get 409 `already_bootstrapped` |
| Password | 12 to 256 characters |
| TOTP | Required for the `owner` and `admin` roles. Enrollment shows 10 recovery codes once, and each code works once |
| Session | Ends 12 hours after sign-in or after 30 minutes without use. Changing the role or password closes all sessions of that account |
| Failed sign-ins | After 5 in a row for one account or 20 for one address, the next attempt is delayed. This applies regardless of `MEMENTO_ADMIN_AUTH_BACKOFF` |
| Last owner | The only remaining owner cannot be deleted or disabled. You get 409 `last_owner` |

To call the admin API directly with an account session, send the `Origin` and `X-CSRF-Token` headers. `X-CSRF-Token` holds the value of the `mmcp_csrf` cookie. `Origin` must be the server's own address or listed in `ADMIN_ALLOWED_ORIGINS`.

If you lose your TOTP device, run `anchormind admin recover --user <name> --confirm` on the server. It closes the sessions of all accounts and resets the TOTP and recovery codes of that account. Give the database with `--url` or with `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER` and `PGPASSWORD`. This command does not read `.env`.

## Usage limits

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| RATE_LIMIT_PER_KEY | 100 | 1 or more | restart | Calls one key may make during `RATE_LIMIT_WINDOW_MS`. More get a 429 |
| RATE_LIMIT_PER_IP | 30 | 1 or more | restart | Unauthenticated requests accepted per address |
| RATE_LIMIT_WINDOW_MS | 60000 | 1000 to 3600000 | restart | The period over which calls are counted (ms) |
| DEFAULT_DAILY_LIMIT | 10000 | 1 or more | restart | Daily call limit for a new key when none is given. Existing keys do not change |
| DEFAULT_FRAGMENT_LIMIT | (none) | 1 or more | restart | Limit on stored memories for a new key when none is given. Empty means no limit. Existing keys do not change |
| MEMENTO_QUOTA_WARN_RATIO | 0.1 | 0 to 1 (decimal) | now | When the remaining room is at or below this share of the limit, save responses include `quota` and a `quotaNearLimit` warning. 0 warns only at the limit |
| QUOTA_NEAR_LIMIT_MARGIN | 10 | 0 or more | restart | When this many or fewer remain, the server locks the database row and counts exactly. With more room, it uses a value remembered for 10 seconds, which makes saving faster |

## Saving and rejection rules

### Malformed calls

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_TOOL_ARGS_VALIDATION | enforce | off, warn, enforce | now | Requests with arguments that do not match the tool description. `enforce` rejects them and says how to fix them. `warn` handles them and writes a `[ToolArgs]` log line |
| MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN | false | true, false | now | With `true`, arguments that are not in the tool description are not treated as wrong. They are counted in `memento_tool_args_unknown_total{tool,field}` |
| MEMENTO_INPUT_ERROR_FORMAT | tool | tool, protocol | now | `tool` returns a tool result with `isError: true` and `code`, `problems`, `fix`, `example` and `retryable`. `protocol` answers with a JSON-RPC error (`-32602`, or `-32003` for a policy rejection) |
| MEMENTO_CONTENT_OVERFLOW | reject | reject, truncate | now | When the text is longer than 300 characters (1,000 for an episode). `reject` does not save it and says how to fix it. `truncate` cuts and saves it, and reports `content_truncated` |
| BATCH_REMEMBER_MAX_TOTAL_CHARS | 200000 | 1 or more | restart | Total characters of text in one `batch_remember` call. Above this the whole request is rejected |

One text can be at most 4,000 characters regardless of the overflow setting. `batch_remember` and `reflect` return only the items that are too long and save the rest. The `overflow` argument in a call comes before `MEMENTO_CONTENT_OVERFLOW`.

`batch_remember(async=true)` is processed later only when Redis is on. The request goes into the Redis list `memento:batch_remember_queue`, which is checked every second. Without Redis, the memories are saved before the response is sent. If Redis loses the list, the requests are not processed again, so save important memories without `async`.

### Workspaces

If a request has no workspace, the session's workspace is used, then the key's `default_workspace`. The session's workspace is chosen in this order, and `context(workspace=...)` changes it.

1. The `X-Memento-Workspace` header of the `initialize` request
2. The first working folder (roots) reported by the client
3. The workspace of the first successful call in the session

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_MISSING_WORKSPACE | reject | warn, reject, allow | now | A save with no workspace from any of these. Saved as is, it would show up in every project's search. `reject` rejects it, `warn` saves it and reports `workspace_missing`, and `allow` saves it silently |
| MEMENTO_SESSION_WORKSPACE | warn | warn, reject, off | now | When the request's workspace differs from the session's. `warn` handles it and reports `workspace_switched`. `reject` rejects it. `off` neither sets nor uses a session workspace |
| MEMENTO_WORKSPACE_REJECT_PATTERNS | (none) | comma list | now | Names that are not projects. A session workspace is not set from a matching name, and saving to one reports `workspace_not_project` |
| MEMENTO_WORKSPACE_GATE | false | true, false | now | With `true`, keys that have `symbolic_hard_gate` on also reject workspace violations: names outside the allowed list, and saves without a workspace if `MEMENTO_SYMBOLIC_POLICY_RULES` is on |

To save a memory for every project, send an empty string (`""`) as the workspace. A save that states this is not rejected.

`MEMENTO_WORKSPACE_REJECT_PATTERNS` already includes home, system and temporary folders. `*` matches any characters except `/`, and `**` matches any characters. A leading `!` removes an entry from the built-in list.

### Secrets and suspicious content

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_WRITE_GATE | on | on, off | now | Every way of saving goes through the checks for secrets, length, origin and permissions. With `off`, `MEMENTO_SENSITIVE_SCAN` also works as `off`, and imports and automatic splitting are not checked |
| MEMENTO_SENSITIVE_SCAN | mask | mask, reject, off | now | When a secret or personal data is found. `mask` hides it and saves. `reject` does not save. `off` hides only API keys, emails, passwords and mobile numbers in the text |
| MEMENTO_REVIEW_QUEUE | on | on, off | now | Puts suspicious saves in the review queue. Until approved, they appear only in searches by the key that saved them |
| MEMENTO_PROVENANCE | on | on, off | now | Records the source (`origin`) and trust level (`trust_tier`) of each memory. Memories at level 1 or below are not added at session start |
| MEMENTO_DIRECTIVE_ORIGIN_GATE | warn | off, warn, enforce | now | Whether preferences and procedures the user did not state are added at session start. `warn` adds and counts them. `enforce` leaves them out |

**The secret check** reads the text, topic, context summary, goal, outcome and keywords. It looks for API keys and tokens (OpenAI, Anthropic, GitHub, AWS, Slack, JWT and others), private keys, Bearer tokens, password fields, Korean resident registration numbers, card numbers, emails and mobile numbers. When it finds one, `validation_warnings` contains `sensitive.<rule>`. The server has already hidden the value, so you do not need to save again. With `reject`, or for a key with `symbolic_hard_gate` on, anything except an email or mobile number causes the save to be rejected.

**The review queue** receives the following. The reason appears in `validation_warnings` as `review.<reason>`.

| Reason | When |
|-|-|
| `instruction_override` | The text tries to override the agent's instructions, such as "ignore previous instructions" |
| `low_trust_directive` | A new anchor, preference or procedure has trust level 1 or below |
| `low_authority_directive` | With `MEMENTO_DIRECTIVE_ORIGIN_GATE=enforce`, a rule with words like "always" or "must" was saved without the user having said it |
| `anchor_unauthorized` | A key without anchor permission asked for an anchor, and it was saved as a normal memory |
| `mode_all` | The key has the `review_all` permission |

Approve or reject them in the review queue of the admin console. Items without a decision for 30 days are rejected. A key with the `review_off` permission skips the queue. If you change `MEMENTO_REVIEW_QUEUE` to `off`, memories already waiting stay in the queue.

**The trust level** is the lower of what the source and the key's permissions allow.

| Source (`origin`) | Level |
|-|-|
| `user_stated` | 3 |
| `agent_inferred`, `tool_output`, `consolidation`, `import`, not given | 2 |
| `external_content` | 1 |

The master key and keys with the `trusted_origin` permission can reach 3. Other keys can reach 2, so a memory saved as `user_stated` with a normal key gets level 2. Memories left out at session start are counted in `memento_context_core_trust_excluded_total{reason}`. With `MEMENTO_DIRECTIVE_ORIGIN_GATE=warn`, `reason="directive_origin_warn"` shows how many would be left out if you switched to `enforce`.

### Anchors

An anchor is a memory that is added at the start of every session. That is why which keys may create them, and how many, are set separately.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_ANCHOR_PERMISSION | warn | off, warn, enforce | now | When a key without the `anchor` or `admin` permission, or at its limit, asks for an anchor. `warn` saves a normal memory with a warning. `enforce` rejects it. `off` accepts it from any key that can write |
| MEMENTO_ANCHOR_LIMIT_PER_KEY | 1000 | 1 or more | now | How many anchors one key may have. Does not apply to the master key |
| MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET | 1000 | 0 or more | now | Token budget for anchor text at session start. `budget.anchor` in the `context` response shows the amount used, the limit and which anchors to demote. 0 turns the check off |
| MEMENTO_ANCHOR_TOKEN_BUDGET_MODE | warn | off, warn, reject | now | When a new anchor would go over that budget. `warn` saves it and reports `anchorContextBudgetExceeded`. `reject` saves it as a normal memory instead of an anchor |
| MEMENTO_AUTO_PROMOTE_ANCHORS | true | true, false | restart | Cleanup turns important, often-used memories into anchors. These can go over the key's limit |

With `warn`, the reason an anchor was not saved as one appears in `validation_warnings` as `anchorPermissionRequired`, `anchorLimitExceeded` or `anchorLookupFailed`. Results are counted in `memento_anchor_decision_total{outcome,reason}`.

New keys do not have `anchor` by default. Turn on **ANCHOR** in the key details of the admin console, or send `{"permissions": ["read", "write", "anchor"]}` to `PUT /v1/internal/model/nothing/keys/:id/permissions`. It applies from the next request.

To give the permission to all keys that already create anchors, use the script. It finds keys that created an anchor in the last 90 days.

```bash
node scripts/grant-anchor-permission.js --url "$DATABASE_URL"           # only shows the keys
node scripts/grant-anchor-permission.js --url "$DATABASE_URL" --apply   # grants the permission
```

The result shows `grant` (permission given), `skip_has_permission` (already has it), `skip_inactive` (disabled key) or `skip_no_write` (cannot write) for each key. Instead of `--url`, you can give the connection with `PGHOST`, `PGDATABASE`, `PGPORT`, `PGUSER` and `PGPASSWORD`. It does not read `.env`.

After granting, if `memento_anchor_decision_total{outcome="downgraded",reason="permission"}` does not grow for a few days, change to `MEMENTO_ANCHOR_PERMISSION=enforce`.

### Duplicates, deletion and dates

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_DEDUP_SCOPE | workspace | workspace, key | now | How widely the same text counts as the same memory. `workspace` looks within the same workspace and shared memories, and `key` looks across the whole key |
| MEMENTO_REMEMBER_DUPLICATE_GUARD | false | true, false | now | With `true`, saving the same text again does not touch the existing memory's retention or index. The response only reports `existing` and `duplicate` |
| MEMENTO_REMEMBER_ATOMIC | true | true, false | now | Checks the storage limit and saves in one transaction. With `false`, saves at the same moment can go over the limit |
| MEMENTO_FORGET_CASCADE | on | on, off | now | Deleting a memory also deletes its summary in the case history and the records of contradictions it settled. `purged` in the response shows how many |
| MEMENTO_EVENT_TIME_EXTRACT | on | on, off | now | Saves a date written in the text as the time the event happened. It does not call an LLM. `eventTime` in the request comes first |
| MEMENTO_DB_LOCK_RETRY_MAX | 3 | 0 to 10 | now | How many times to start over when saves collide in the database. Counted in `memento_db_deadlock_retries_total` |

`MEMENTO_DEDUP_SCOPE=workspace` does not apply while the old duplicate index is still in the database. Until then it works like `key`. Run `node scripts/ops/finish-dedup-scope.mjs --confirm` to remove the old index. The steps are in [operations/online-migration.md](operations/online-migration.md).

Summaries of memories deleted while `MEMENTO_FORGET_CASCADE` was off are cleaned up with `scripts/purge-orphan-case-summaries.js`.

### Working memory

Memories saved with `remember(scope="session")` are used only in that session and do not appear in search. They are kept in Redis if it is on.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_WM_PG_FALLBACK | on | on, off | now | Keeps working memory in the database when Redis is not available. With `off`, it is not saved without Redis and the response reports `working_memory=none` |
| MEMENTO_WM_FALLBACK_MAX_ROWS | 2000 | 1 or more | now | The most working memories kept in the database per key. Above this the oldest are deleted |

Working memories in the database are deleted after 24 hours. The `working_memory` field of the response shows where one was saved: `redis`, `postgres-fallback` or `none`. Those in the database do not count toward the storage limit.

### Session segments and automatic reflect

A long session is split into segments. When a segment ends, its memories are summarized automatically (reflect).

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_SESSION_SEGMENT | true | true, false | restart | `false` does not split sessions |
| MEMENTO_SEGMENT_IDLE_MS | 2700000 | 1000 to 604800000 | restart | Starts a new segment when the session is used again after this long a pause (ms). The default is 45 minutes |
| MEMENTO_SEGMENT_MAX_AGE_MS | 43200000 | 1000 to 2592000000 | restart | Starts a new segment after this long (ms) even if the session is in use. The default is 12 hours |
| MEMENTO_SEGMENT_MIN_ACTIVITY | 3 | 1 or more | restart | A segment with fewer saves and tool calls than this is not summarized |
| MCP_IDLE_REFLECT_HOURS | 24 | 0 or more (decimal) | restart | Summarizes sessions not used for this many hours. 0 does not turn this off. It summarizes at every check for expired sessions, so set a large value if you want fewer |
| MEMENTO_REFLECT_SLOW_LOG_MS | 5000 | 0 to 600000 | restart | Logs the time of each step when reflect takes longer than this (ms) or fails. 0 does not log |
| EPISODE_CONTINUITY_CACHE_TTL_MS | 5000 | 0 to 3600000 | restart | How long the previous event stays in memory for linking a case together (ms) |
| EVALUATOR_MAX_QUEUE | 100 | 1 or more | restart | When more memories than this are waiting for an importance check, the rest are postponed |
| MEMENTO_CASE_BACKPROP_ENABLED | false | true, false | now | With `true`, the memories a case relied on gain 0.15 importance when it is verified and lose 0.10 when it fails, multiplied by the confidence of the evidence |

### Linking memories

When a memory is saved, it is linked automatically to memories with overlapping keywords.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_PROACTIVE_RECALL_MODE | auto | off, auto, legacy | restart | `auto` also checks the workspace and case before linking. `legacy` looks only at keywords. `off` does not link |
| MEMENTO_PROACTIVE_KW_OVERLAP_MIN | 0.5 | 0 to 1 (decimal) | restart | The share of keywords that must overlap to link |
| MEMENTO_PROACTIVE_CASE_POLICY | strict-or-adjacent | both-required, strict-or-adjacent, loose | restart | The rule for case ids. `strict-or-adjacent` needs the same id if both have one, or the same session if either does not. `both-required` needs both to have the same id. `loose` links even if they differ |
| MEMENTO_LINK_SUGGEST_MAX | 3 | 0 to 100 | now | How many links `reflect` suggests per group. 0 means no limit |
| MEMENTO_LINK_SUGGEST_MIN_OVERLAP | 0.4 | 0 to 1 (decimal) | now | Does not suggest a link when a smaller share of keywords overlaps |
| MEMENTO_LINK_SUGGEST_MIN_MARGIN | 0 | 0 to 1 (decimal) | now | Does not suggest a link when the scores of the first and second candidates are closer than this. 0 turns the check off |
| MEMENTO_FEEDBACK_SAMPLING | true | true, false | restart | Now and then adds a request (`feedback_sampled`) to write responses, asking the agent to rate the result it just got. The probability is `feedback.sampling` in `MEMORY_CONFIG` |
| ENABLE_RECONSOLIDATION | false | true, false | now | With `true`, `tool_feedback` ratings and contradiction results change the strength of links between memories |

## Search and memories at session start

### Search scope and ranking

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_RECALL_OTHER_WORKSPACES | auto | auto, off | now | When little or no evidence is found (`no_evidence`, `partial`), also searches other workspaces the key can read. Up to 5 results come back separately in `other_workspaces`. With `off`, this happens only when the request asks for it |
| MEMENTO_WORKSPACE_DECAY | true | true, false | restart | Ranks memories from other workspaces and shared memories lower. They are not removed from the results |
| MEMENTO_WORKSPACE_DECAY_PENALTY | 0.7 | 0 to 1 (decimal) | restart | The factor applied to their score. The lower it is, the more the current workspace comes first |
| MEMENTO_QUERY_PROFILE_ENABLED | true | true, false | now | Gives word search more weight for questions about an exact name, and meaning search more weight for questions about an idea |
| MEMENTO_DIGEST | on | on, off | now | For questions about counts, periods, current state or preferences, also returns summaries made during cleanup in `_meta.evidence.digests`. No LLM is called |
| ENABLE_SPREADING_ACTIVATION | false | true, false | now | With `true`, follows links to also find memories related to the `contextText` of `recall`. Search may become slower |
| MEMENTO_QUALITY_EXCLUDE_KEY_IDS | (none) | comma list | restart | Key ids to leave out of the search quality figures in the admin console, such as load test keys. Search itself does not change |

### Search by meaning

Vectors are used to find memories that mean something similar to the question. The settings for making vectors are under "Embeddings".

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_KEYWORD_SEMANTIC_FALLBACK | true | true, false | restart | Also finds memories with a similar meaning when a search has only keywords |
| MEMENTO_KEYWORD_FALLBACK_TIMEOUT_MS | 1500 | 100 to 60000 | restart | How long to wait for that search (ms). After this only the keyword results are returned |
| MEMENTO_SEMANTIC_THRESHOLD_MODE | inner | inner, outer | now | `inner` applies the similarity threshold while picking the nearest memories. `outer` first picks at least 80 of the nearest, then applies it |
| MEMENTO_RECALL_MIN_SIM_FLOOR | (none) | 0 to 1 (decimal) | now | Keeps the automatically adjusted similarity threshold from going below this. Raise it if many unrelated memories come back, for example to 0.45 |
| MEMENTO_RECALL_MIN_SIM_CEIL | (none) | 0 to 1 (decimal) | now | Keeps the automatically adjusted similarity threshold from going above this. Lower it if expected memories are missing, for example to 0.40. If the two conflict, the floor wins |
| MEMENTO_VECTOR_FORCE_INDEX | on | on, off | now | Makes the database use the vector index instead of reading every row. With `off`, the database decides |
| MEMENTO_VECTOR_PREWARM_MINUTES | 10 | 0 to 1440 | restart | How often the vector index is loaded into database memory again (minutes). This keeps the first search fast when the database is shared with other services. It turns off if the `pg_prewarm` extension is missing. 0 does not load it |

The similarity threshold adjusts itself from the number of results, separately for each key, kind of question and hour of the day. To make it learn from the start again, run `node scripts/reset-search-param-thresholds.js --execute`.

### Search by word

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_LEXICAL_CHANNEL | on | on, off | now | Also considers memories whose text contains words from the question. With `off`, words are not indexed when saving either |
| MEMENTO_LEXICAL_TIMEOUT_MS | 120 | 10 to 10000 | now | How long to wait for the word search (ms). After this it is left out of that request and counted in `memento_lexical_channel_skipped_total{reason="timeout"}` |
| MEMENTO_MORPHEME_TOKENIZER | local | local, llm | restart | How text and questions are split into words. `local` uses the built-in Korean, English, Chinese and Japanese analyzers. `llm` asks the LLM |
| MEMENTO_ENABLE_KUROMOJI | true | true, false | restart | `false` does not load the Japanese analyzer, which saves about 269MB of memory |
| MEMENTO_GARU_BACKEND | wasm | wasm, native | restart | How the Korean analyzer runs. `native` uses a faster module and falls back to `wasm` if the module is missing |

Memories saved before word indexing are filled in with `node scripts/backfill-content-tokens.mjs --confirm`. `memento_lexical_tokens_coverage_ratio` and `memento_lexical_tokens_missing` show how much is done. Text with more than 200 characters in a row without a space is not split into words. It is counted in `memento_lexical_tokenize_skipped_total{reason="long_run"}`.

### Reranking

The top results are compared with the question one by one and put in a new order.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_RERANKER_ENABLED | false | true, false | restart | With `true`, uses a model built into the server. On a CPU each search takes 0.4 to 0.6 seconds longer |
| RERANKER_MODEL | minilm | minilm, multilingual-small, bge-m3 | restart | The built-in model. `minilm` is English only. `multilingual-small` and `bge-m3` handle many languages. For Korean, choose `multilingual-small` |
| RERANKER_WINDOW | 30 | 1 to 100 | now | How many of the top results to rerank. The time grows with this number. The built-in `multilingual-small` uses 10 if you do not set it |
| RERANKER_TOP_K | 15 | 1 to 100 | now | How many results are placed first by reranking score. The rest follow in their original order |
| RERANKER_MIN_SCORE | 0 | 0 to 1 (decimal) | now | Removes results with a reranking score below this. 0 removes nothing |
| RERANKER_URL | (none) | URL | restart | The address of an external reranking service. When set, the question and candidate texts go to it regardless of `MEMENTO_RERANKER_ENABLED` |
| RERANKER_TIMEOUT_MS | 5000 | 1 to 600000 | restart | How long to wait for the external service (ms). After this the original order is used. Also applies to the built-in model when it runs in a worker thread |
| RERANKER_EXTERNAL_FALLBACK | skip | skip, inprocess | restart | After the external service fails 3 times in a row. `skip` stops calling it for a while and uses the original order. `inprocess` switches to the built-in model |
| RERANKER_EXTERNAL_COOLDOWN_MS | 60000 | 0 to 86400000 | restart | With `skip`, how long to stop calling the external service (ms). After this it is tried once |

With the built-in `multilingual-small`, the share of a Korean test set with the right answer in first place rose from 87% to 98%. On a CPU `bge-m3` takes several seconds to rerank 30 results, so it is better run in an external service with a GPU.

### Expected question index

When a memory is saved, an LLM writes questions that should lead to it, and these are indexed too. Each memory takes one LLM call, which costs money. Whether the text may go outside follows "External sending policy".

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_SYNTHETIC_QUERY_ENABLED | false | true, false | restart | `true` creates expected questions |
| MEMENTO_SYNTHETIC_QUERY_SEARCH | true | true, false | restart | Uses the expected questions in search |
| MEMENTO_DERIVED_FRESHNESS_ENFORCE | true | true, false | restart | Does not search expected questions that were not remade after the text changed |
| MEMENTO_SYNTHETIC_QUERY_MIN_IMPORTANCE | 0.8 | 0 to 1 (decimal) | restart | Memories less important than this do not get expected questions |
| MEMENTO_SYNTHETIC_QUERY_TYPES | error,procedure,decision | comma list | restart | Types of memory that get expected questions |
| MEMENTO_SYNTHETIC_QUERY_RPM | 20 | 1 or more | restart | The most LLM calls per minute. In `.env`, 0 means no limit |
| MEMENTO_SYNTHETIC_QUERY_BATCH | 5 | 1 to 1000 | restart | How many memories are processed at a time |
| MEMENTO_SYNTHETIC_QUERY_BACKFILL | 20 | 1 to 1000 | restart | How many old memories without expected questions are processed at a time when there is nothing new |
| MEMENTO_SYNTHETIC_QUERY_INTERVAL_MS | 5000 | 100 to 3600000 | restart | How often to check for memories to process (ms) |
| MEMENTO_SYNTHETIC_QUERY_TIMEOUT_MS | 20000 | 1000 to 600000 | restart | How long to wait for the LLM (ms). After this it is tried again later |
| MEMENTO_SYNTHETIC_QUERY_ADOPT | 5 | 1 to 100 | restart | The most memories found only through expected questions that are added to the results |

### Indexing long text in parts

Long text is split into parts, and each part gets a vector. This finds answers better when a question is about one part of a long memory.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_SEGMENT_EMBEDDING_ENABLED | false | true, false | restart | `true` splits and indexes new long memories |
| MEMENTO_SEGMENT_SEARCH | false | true, false | restart | `true` uses the part vectors in search. It needs the variable above as well |
| MEMENTO_SEGMENT_MIN_CHARS | 400 | 1 or more | restart | Text longer than this is split |
| MEMENTO_SEGMENT_DECAY | 0.95 | 0 to 1 (decimal) | restart | The factor applied to the similarity of memories found through a part |
| MEMENTO_SEGMENT_ADOPT | 10 | 1 to 100 | restart | The most memories found only through a part that are added to the results |
| MEMENTO_SEGMENT_SEARCH_TIMEOUT_MS | 1500 | 1 to 60000 | restart | How long to wait for the part search (ms). After this the answer comes without it |
| MEMENTO_SEGMENT_BATCH | 10 | 1 to 1000 | restart | How many memories are processed at a time |
| MEMENTO_SEGMENT_CONCURRENCY | 4 | 1 to 32 | restart | How many memories are turned into part vectors at the same time |
| MEMENTO_SEGMENT_RPM | 600 | 1 or more | restart | The most parts turned into vectors per minute |
| MEMENTO_SEGMENT_INTERVAL_MS | 3000 | 100 to 3600000 | restart | How often to check for memories to process (ms) |
| MEMENTO_SEGMENT_RECOVERY_MS | 600000 | 1000 to 86400000 | restart | How often to look for memories missing from the index (ms) |

Turn on indexing first, fill in the long memories you already have with `node scripts/backfill-fragment-segments.js --apply`, then turn on search.

### Memories added at session start

These settings control which memories `context` returns. The anchor budget is under "Anchors".

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_CONTEXT_ANCHOR_LIMIT | 20 | 1 to 30 | restart | The most anchors added at session start. Anchors are not dropped even if `tokenBudget` is too small |
| MEMENTO_CONTEXT_WORKSPACE_ANCHOR_RESERVE | 10 | 0 to 30 | restart | How many of those places go to anchors of the current workspace first. If unset, it is half of the anchor limit, up to 10. The server does not start if it is larger than `MEMENTO_CONTEXT_ANCHOR_LIMIT` |
| MEMENTO_CONTEXT_ANNOTATE | on | on, off | now | Adds the saved date and status to each memory, such as ` (YYYY-MM-DD, verified)`. Dates are in UTC. The added text also uses tokens, so slightly fewer memories may fit |
| MEMENTO_LESSON_INDEX | on | off, on, ab | now | Shows titles of lessons learned in the same workspace under `[LESSON INDEX]`. The text is read by id. `ab` shows them in only half of the sessions and reports which half in `lessonIndexArm` |
| MEMENTO_LESSON_INDEX_LIMIT | 8 | 1 to 30 | restart | The most lessons shown |
| MEMENTO_USE_SIGNAL | shadow | off, shadow, on | now | Adds memories the agent reported as actually used first. `shadow` does not change the order and only records the difference in `memento_context_shadow_diff`. `off` does not record use either |
| MEMENTO_CONTEXT_SHADOW_RATE | 0.1 | 0 to 1 (decimal) | restart | The share of requests for which the difference from other selection methods (`ema_off`, `use_signal`, `no_boost`) is recorded in `memento_context_shadow_diff{comparison}`. The memories added do not change. 0 does not compare |

## Cleanup and retention

At a set interval the server merges duplicates, deletes expired memories and splits long ones. This is called cleanup (consolidate). In the admin console you can undo the changes of one cleanup run.

### Automatic cleanup

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_RETENTION_MODE | auto | auto, manual | now | `manual` never deletes or closes memories on its own. Lowering ranking scores, `forget` and retention periods set by an admin still work |
| MEMENTO_RETENTION_AUTO_AFTER | (none) | ISO 8601 time | now | Until this time, `auto` works like `manual`. A wrong value also works like `manual` |
| MEMENTO_RETENTION_PROTECT_PART_OF | true | true, false | now | Does not delete or compress memories in a group (`part_of`) that is still in use. This prevents losing only part of a group and with it the context |
| CONSOLIDATE_INTERVAL_MS | 28800000 | 60000 to 604800000 | restart | How often cleanup runs (ms). The default is 8 hours |
| MEMENTO_CONSOLIDATE_GATE_MODE | any | off, any, all | restart | Whether to run cleanup only when enough has built up. `any` runs when new memories, new links or unresolved cases reach their threshold, and `all` when every one does. `off` runs every time |
| MEMENTO_TRASH_RETENTION_DAYS | 30 | 1 to 3650 | now | Days until a memory in the trash is deleted for good. A new value applies to memories trashed afterwards. Memories on hold are not deleted automatically |

When you go back from `manual` to `auto`, everything that built up is cleaned at once. First set a start time in `MEMENTO_RETENTION_AUTO_AFTER` and check what would be deleted with `anchormind retention preview`. To stop cleanup for one key or workspace, use **Cleanup Settings** in the key details of the admin console or `anchormind retention set`. If the server, the key or the workspace is `manual`, cleanup does not run for it.

### Deleting expired memories

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_GC_THROUGHPUT | on | on, off | now | Deletes in batches up to the two limits below. With `off`, only 50 are deleted per run |
| MEMENTO_GC_MAX_DELETE_PER_CYCLE | 4000 | 100 to 100000 | now | The most memories deleted per run |
| MEMENTO_GC_TIME_BUDGET_MS | 60000 | 1000 to 600000 | now | Time spent deleting per run (ms). A batch of 100 that has started is finished, so it can go slightly over |

`memento_gc_backlog` shows how many are left. If it keeps growing, raise `MEMENTO_GC_MAX_DELETE_PER_CYCLE`.

### Merging duplicates

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| DEDUP_BATCH_SIZE | 100 | 1 to 10000 | restart | How many memories are compared at a time when looking for the same meaning |
| DEDUP_MIN_FRAGMENTS | 5 | 2 to 10000 | restart | Topics with fewer memories than this are not compared |
| DEDUP_TIME_BUDGET_MS | 1200000 | 60000 to 86400000 | restart | Time spent on comparing per run (ms). After this the remaining topics wait for the next run |
| MEMENTO_DEDUP_SKIP_UNCHANGED | true | true, false | restart | Skips groups that were compared last time and have not changed. After a restart every group is compared once |
| MEMENTO_CONSOLIDATE_DETECT_CONTRADICT | true | true, false | restart | Finds and marks memories that contradict each other |

Before merging, the server checks that numbers, names, paths and versions also appear in the memory that stays. Sentences that differ only in a value, such as `max_connections 200` and `max_connections 500`, have a very high similarity, so similarity alone cannot tell them apart. Merges are counted in `memento_consolidate_gate_allowed_total` and blocked ones in `memento_consolidate_gate_blocked_total`. The reason (`reason`) is `distinctive_token_loss` (a value or name would be lost), `survivor_shorter` (the memory that stays is much shorter) or `cosine_below_floor` (similarity too low).

### Splitting long memories

Memories longer than 300 characters are split into several by an LLM. The original is closed and kept in the history.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_CONSOLIDATE_SPLIT_LONG | true | true, false | restart | `false` does not split |
| MEMENTO_SPLIT_SUBJECT_GATE | true | true, false | restart | Does not save a part that contains none of the subjects of the original |
| MEMENTO_SPLIT_MODALITY_GATE | true | true, false | restart | Does not save a part with a plan, guess or obligation that was not in the original |
| MEMENTO_SPLIT_RETRY_BACKOFF | true | true, false | restart | Retries memories that keep failing after 24 hours, 72 hours and 7 days, and splits new ones first. With `false`, it always retries after 24 hours |

Why memories were not split is counted in `memento_consolidate_split_skipped_total{reason}`. What each reason means and how to choose an LLM are in [operations/llm-providers.md](operations/llm-providers.md).

### Compressing old memories

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_CONSOLIDATE_COMPRESS_OLD | false | true, false | restart | `true` uses an LLM to merge similar memories that have not been used for a long time |
| COMPRESS_AGE_DAYS | 30 | 1 to 3650 | restart | Only memories not used for this many days are merged |
| COMPRESS_MIN_GROUP | 3 | 2 to 1000 | restart | Groups with fewer similar memories than this are not merged |

### Scores and lessons

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_EMA_DECAY | on | on, off | now | Lowers the activity of memories that have not been used for a long time so they do not take the top places in search and at session start. It is halved after 30 days without use and set to 0 after 60 days |
| MEMENTO_DECAY_MIN_DELTA | 0.01 | 0 to 1 (decimal) | now | Changes in importance smaller than this are not written to the database. 0 writes all of them |
| MEMENTO_UTILITY_MIN_DELTA | 0.01 | 0 to 1 (decimal) | now | Changes in the usefulness score smaller than this are not written to the database. 0 writes all of them |
| MEMENTO_SCORE_UPDATE_BATCH | 200 | 0 to 10000 | now | How many scores are updated at a time. 0 updates all at once and ignores the two variables above |
| MEMENTO_SESSION_LESSONS | off | on, off | now | `on` sends case records from the last 24 hours to an LLM, which suggests lessons. All suggestions go to the review queue, so `MEMENTO_REVIEW_QUEUE` must be on too |

`MEMENTO_SESSION_LESSONS` uses only a local LLM by default. To use an external one, set `"local_only": false` in the external sending policy of the key or workspace.

## LLM

An LLM is used to judge contradictions, summarize sessions (reflect), split long memories and write expected questions. If no LLM is available, these jobs are skipped or done with rules, and saving and searching keep working. How to set up each provider is in [operations/llm-providers.md](operations/llm-providers.md).

### Providers

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| LLM_PRIMARY | gemini-cli | provider name | restart | The provider called first |
| LLM_FALLBACKS | (none) | JSON array | restart | Providers called in turn when the earlier ones do not answer. API keys and models also go here |
| MEMENTO_SPLIT_LLM_PRIMARY | (none) | provider name | now | The provider called first for splitting long memories. If empty, `LLM_PRIMARY` is used |
| MEMENTO_SPLIT_LLM_FALLBACKS | (none) | JSON array | now | The fallback list for splitting long memories. If empty, `LLM_FALLBACKS` is used |

Each entry of `LLM_FALLBACKS` can have `provider`, `apiKey`, `model`, `baseUrl`, `timeoutMs` and `extraHeaders`. If the list has an entry for the same provider as `LLM_PRIMARY`, its key and model are used. Environment variables named after a provider, such as `OPENAI_API_KEY`, are not used for the LLM.

```env
LLM_PRIMARY=ollama
LLM_FALLBACKS=[{"provider":"ollama","baseUrl":"http://localhost:11434","model":"<model name>"},{"provider":"codex-cli","timeoutMs":40000}]
```

| Kind | Names | What you need |
|-|-|-|
| CLI | gemini-cli, agy-cli, codex-cli, copilot-cli, qwen-cli, opencode-cli | The CLI installed and signed in under the account that runs the server |
| API | anthropic, openai, gemini, groq, openrouter, xai, deepseek, mistral, cohere, zai | `apiKey` and `model` |
| Your own server | ollama, vllm | `baseUrl` and `model` |

Providers that are not installed or lack a required value are skipped. A service does not read your shell settings, so add the folder that holds the CLI to the service's `PATH`. For macOS launchd, set `PATH` in the plist.

| Variable | Default | Description |
|-|-|-|
| MEMENTO_LLM_CLI_TOOL_APPROVAL | none | `none` runs the CLI in an empty temporary folder and blocks its file and shell tools. `all` runs it in the server folder with tools approved. Text in a memory could then make the CLI touch server files, so use it only if you must |
| MEMENTO_LLM_CLI_ENV_PASSTHROUGH | (none) | More environment variable names to pass to the CLI, separated by commas. Without it, only basic variables such as `PATH`, `HOME`, proxies and certificates and that CLI's own credentials are passed |

### Time and failures

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| LLM_PROVIDER_TIMEOUT_MS | 60000 | 1000 to 1800000 | restart | How long to wait for one provider (ms). If you set it, it replaces the times chosen for each job |
| LLM_CHAIN_TIMEOUT_MS | 0 | 0 to 3600000 | restart | How long to wait in total, including fallbacks (ms). 0 means no limit |
| LLM_CB_FAILURE_THRESHOLD | 5 | 1 or more | restart | A provider that fails this many times is not called for a while. A success starts the count from 0 |
| LLM_CB_FAILURE_WINDOW_MS | 60000 | 1 to 86400000 | restart | Only failures within this time are counted (ms) |
| LLM_CB_OPEN_DURATION_MS | 60000 | 0 to 86400000 | restart | How long a failed provider is not called (ms) |
| LLM_CB_AUTH_OPEN_MS | 3600000 | 0 to 604800000 | restart | How long a provider with a wrong key or no credit (401, 402, 403) is not called (ms). 0 counts it like any other failure |

### Calls and tokens

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| LLM_CONCURRENCY_ENABLED | true | true, false | restart | Limits how many calls each provider gets at the same time |
| LLM_CONCURRENCY | (none) | JSON | restart | Calls at the same time per provider, for example `{"ollama": 4, "codex-cli": 2}`. Without it, ollama gets 16, CLIs 1 and the rest 10 |
| LLM_CONCURRENCY_WAIT_MS | 30000 | 0 to 600000 | restart | How long to wait for a turn (ms). After this the next provider is called |
| LLM_TOKEN_BUDGET_INPUT | (none) | 0 or more | restart | Tokens that may be sent to LLMs in one period. When used up, no LLM is called until the next period. Empty means no limit |
| LLM_TOKEN_BUDGET_OUTPUT | (none) | 0 or more | restart | Tokens that may be received from LLMs in one period. Empty means no limit |
| LLM_TOKEN_BUDGET_WINDOW_SEC | 86400 | 1 or more | restart | The period over which tokens are counted (seconds). With 86400, several servers share the budget. With any other value, each server counts its own |

Names in `LLM_CONCURRENCY` are a provider name or `provider|address|model`. Use the second form to limit only one model of a provider.

### External sending policy

Before memory text goes to an external LLM, secrets are hidden, and it goes only to the providers allowed for the key.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_EGRESS_POLICY | on | on, off | now | With `off`, secrets are not hidden and text goes to every configured provider regardless of the key's policy. No sending records or metrics are kept |
| MEMENTO_EGRESS_UNKNOWN_KEY | configured | configured, local_only | now | For jobs where the key of a memory is unknown. `configured` follows the defaults below, and `local_only` uses only local providers |
| MEMENTO_EGRESS_LOCAL_HOSTS | (none) | comma list | restart | Server names not treated as external, such as an Ollama server on your network. Leave out the port and `http://`, and put IPv6 addresses in brackets, such as `[fd00::1]` |

**Local and external.** `localhost`, `127.0.0.0/8`, `::1` and the servers in `MEMENTO_EGRESS_LOCAL_HOSTS` are local. Every other address and all CLI providers are external. A relay at a local address that passes text on to the outside also counts as local, so be careful with that setup.

**Without a policy.** The default depends on the job.

| Job (`stage`) | Without a policy |
|-|-|
| `contradiction` (judging contradictions), `auto_reflect` (automatic reflect), `evaluate` (quality rating), `split` (splitting long memories), `synthetic_query` (expected questions), `morpheme` (splitting into words) | Uses all configured providers |
| `session_lessons` (lesson suggestions) and any other job | Uses only local providers |

**Setting it per key.** Set `egress_policy` on the key with `PATCH /v1/internal/model/nothing/keys/:id/policy`. It takes effect in about 30 seconds at the latest.

```json
{
  "local_only": false,
  "approved_providers": ["codex-cli", "ollama"],
  "workspaces": { "private-notes": { "local_only": true } }
}
```

| Field | Meaning |
|-|-|
| `local_only` | `true` uses only local providers. `false` also lets jobs that are local by default send text outside |
| `approved_providers` | External providers that may be used, up to 32. Without it, all configured providers may be used |
| `workspaces` | A different policy per workspace. It comes before the key's values |

If no allowed provider is left or the policy cannot be read, the job is skipped. When a local provider fails, the text is not sent outside instead.

This policy covers only LLM calls. Embeddings (`EMBEDDING_BASE_URL`), reranking (`RERANKER_URL`) and external contradiction checks (`NLI_SERVICE_URL`) go to the address you set.

**Records and metrics.** Each time text is sent outside, the audit record gets the key, provider, job, size and number of rules that hid something, but not the text. If the record cannot be written, nothing is sent and the next provider is tried. With `MEMENTO_OUTBOX=off`, text is sent without a record and counted as `sent_unaudited`.

| Metric | Meaning |
|-|-|
| `memento_llm_egress_calls_total{stage,provider,provider_class,outcome}` | Calls sent or blocked. `outcome` is `sent`, `sent_unaudited`, `denied` or `audit_failed` |
| `memento_llm_egress_bytes_total{stage,provider_class}` | Bytes sent |
| `memento_llm_egress_skipped_total{stage,reason}` | Skipped jobs. `reason` is `local_only`, `not_approved`, `policy_unavailable` or `policy_invalid` |
| `memento_llm_egress_masked_total{stage}` | Kinds of secrets hidden before sending |

## Embeddings

These settings control how the vectors for search are made. How to choose a provider, use local models and change the model safely is in [embedding.en.md](embedding.en.md). The provider, model, length and storage format must match the vectors already stored, so do not just change these variables and restart.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| EMBEDDING_PROVIDER | openai | openai, gemini, ollama, localai, cloudflare, transformers, custom | restart | Where vectors are made |
| EMBEDDING_MODEL | the provider's default | text | restart | The model that makes vectors |
| EMBEDDING_DIMENSIONS | the model's length | 1 or more | restart | The length of a vector. The server does not start if it differs from the database column |
| EMBEDDING_STORAGE | vector | vector, halfvec | restart | How vectors are stored. `halfvec` takes about half the space. Above 2,000 dimensions it is always `halfvec` |
| EMBEDDING_SUPPORTS_DIMS_PARAM | the provider's default | true, false | restart | Whether requests include the vector length. Only OpenAI does by default |
| EMBEDDING_API_KEY | (none) | text | restart | The key of the embedding service. If empty, the provider keys below are used |
| OPENAI_API_KEY | (none) | text | restart | Key for making vectors with OpenAI |
| GEMINI_API_KEY | (none) | text | restart | Key for making vectors with Gemini |
| CF_API_TOKEN | (none) | text | restart | Token for making vectors with Cloudflare |
| CLOUDFLARE_API_TOKEN | (none) | text | restart | Another name for `CF_API_TOKEN` |
| CF_ACCOUNT_ID | (none) | text | restart | Cloudflare account ID. Required for Cloudflare |
| CLOUDFLARE_ACCOUNT_ID | (none) | text | restart | Another name for `CF_ACCOUNT_ID` |
| EMBEDDING_BASE_URL | the provider's address | URL | restart | The address of the embedding service. Saved text and search queries go there |
| EMBEDDING_TIMEOUT_MS | 8000 | 1 to 600000 | restart | How long to wait for one request (ms) |
| EMBEDDING_MAX_RETRIES | 0 | 0 to 10 | restart | How many times to send a failed request again |
| EMBEDDING_CONCURRENCY | 6 | 1 to 1000 | restart | Requests sent at the same time, shared by search and indexing |
| EMBEDDING_SEM_WAIT_MS | 3000 | 0 to 600000 | restart | How long to wait for a turn (ms). After this the request is given up and counted in `mcp_embedding_semaphore_wait_exceeded_total` |
| MEMENTO_EMBEDDING_MEMORY_CACHE_SIZE | 512 | 0 to 100000 | now | How many query vectors are kept in memory, which makes repeated searches faster. One 1,024-dimension vector is about 4KB. 0 keeps none |
| MEMENTO_EMBEDDING_WORKER_BATCH | 32 | 1 to 200 | restart | How many vectors are made at a time for saved memories |
| MEMENTO_EMBEDDING_WORKER_INTERVAL_MS | 5000 | 100 to 600000 | restart | How often to check for memories that need a vector (ms) |
| MEMENTO_EMBEDDING_WORKER_IDLE_ONLY_DELAY | true | true, false | restart | While memories still need a vector, continues without waiting for the interval |

### Models that run inside the server

Local embeddings, built-in reranking and the built-in contradiction check (NLI) need `@huggingface/transformers`. If it is missing, the startup log shows the install command and only those features are off.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_MODEL_WORKER | on | on, off | restart | Runs models in a separate thread so other requests are not held up |
| MEMENTO_MODEL_THREADS | 4 | 1 to 256 | restart | CPU threads per model. A large value can make it slower even on a machine with many cores |
| NLI_SERVICE_URL | (none) | URL | restart | The address of an external service that judges whether two memories contradict each other. If empty, the built-in model is used. The built-in model is also used while the external service fails |
| NLI_TIMEOUT_MS | 5000 | 1 to 600000 | restart | How long to wait for one judgment (ms). After this it is skipped |
| MEMENTO_TOKEN_COUNTER | js | js, native | restart | How tokens are counted. `native` uses a faster module and falls back to `js` if the module is missing |

| Variable | Default | Description |
|-|-|-|
| MEMENTO_MODEL_CACHE_DIR | (none) | The folder for downloaded model files. If empty, `$XDG_CACHE_HOME/anchormind/models` is used, with `~/.cache` in place of an unset `XDG_CACHE_HOME`. Files already downloaded inside `node_modules` are used if present |

## PostgreSQL

You can also use names that start with `DB_`, such as `DB_HOST` for `POSTGRES_HOST`. If both are set, `POSTGRES_` comes first.

| Variable | Default | Description |
|-|-|-|
| POSTGRES_HOST, DB_HOST | (none) | Address of the database server |
| POSTGRES_PORT, DB_PORT | 5432 | Port of the database server |
| POSTGRES_DB, DB_NAME | (none) | Database name |
| POSTGRES_USER, DB_USER | (none) | Account |
| POSTGRES_PASSWORD, DB_PASSWORD | (none) | Password |
| PGSSLMODE | (none) | Empty or `disable` does not encrypt. `require`, `prefer`, `verify-ca` and `verify-full` encrypt and check the certificate. `no-verify` only encrypts |
| PGVECTOR_SCHEMA | (none) | The schema that has the pgvector extension. If empty, the server finds it |
| DATABASE_URL | (none) | The address used by migrations and some maintenance scripts. The server does not use it. If empty, migrations and `anchormind` commands build it from `POSTGRES_*` |
| MEMENTO_DB_OWNER_URL | (none) | The address for the account that owns the tables. Migrations and changes to the embedding column use it when the server connects with another account |
| MEMENTO_DB_REQUIRE_RLS | false | With `true`, the server checks that row-level security is set up correctly and exits with code 78 if not. The steps are in [operations/row-level-security.md](operations/row-level-security.md) |
| BATCH_DATABASE_URL | (none) | Sends only bulk saves to another address. If empty, the connection above is used. It gets 30% of `DB_MAX_CONNECTIONS` (at least 2) |

For a private certificate authority, put its file in Node.js's `NODE_EXTRA_CA_CERTS`. An `sslmode` inside `BATCH_DATABASE_URL` comes before `PGSSLMODE`.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| DB_MAX_CONNECTIONS | 20 | 2 to 1000 | restart | The most connections the server opens at the same time. Keep it well below PostgreSQL's `max_connections` |
| DB_MIN_CONNECTIONS | 2 | 0 to 999 | restart | Connections kept open when idle. Must be smaller than `DB_MAX_CONNECTIONS` |
| DB_IDLE_TIMEOUT_MS | 30000 | 0 to 86400000 | restart | Closes connections not used for this long (ms) |
| DB_CONN_TIMEOUT_MS | 10000 | 0 to 600000 | restart | How long to wait for a new connection (ms). 0 waits forever |
| DB_STATEMENT_TIMEOUT_MS | 30000 | 0 to 3600000 | now | Stops one query of a user request after this long (ms). Does not apply to cleanup and admin work. 0 means no limit |
| DB_BACKGROUND_MAX_CONNECTIONS | 40% of DB_MAX_CONNECTIONS | 1 to 1000 | restart | The most connections cleanup and indexing use at the same time. This keeps them from taking all connections and holding up user requests |
| DB_BACKGROUND_WAIT_MAX_MS | 120000 | 1 to 3600000 | restart | How long cleanup and indexing wait for a connection (ms). After this they try again next time |

## Redis and cache

Redis is optional. With it, keyword search is faster, sessions continue after a restart, and several servers share sessions and key changes.

| Variable | Default | Description |
|-|-|-|
| REDIS_ENABLED | false | Uses Redis |
| REDIS_HOST | localhost | Address of the Redis server |
| REDIS_PORT | 6379 | Port of the Redis server |
| REDIS_PASSWORD | (none) | Redis password |
| REDIS_DB | 0 | Redis database number |
| REDIS_SENTINEL_ENABLED | false | Connects through Sentinel. The two variables below are used instead of `REDIS_HOST` |
| REDIS_MASTER_NAME | mymaster | Name of the master managed by Sentinel |
| REDIS_SENTINELS | localhost:26379, localhost:26380, localhost:26381 | Sentinel servers (`address:port`) |

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_REDIS_SESSION_FAIL_CLOSED | false | true, false | restart | When a session cannot be saved to Redis. `true` fails the request. `false` keeps the session in memory and goes on |
| CACHE_ENABLED | same as REDIS_ENABLED | true, false | restart | Keeps query results in Redis and reuses them. Always on with `REDIS_ENABLED=true` |
| CACHE_SESSION_TTL | SESSION_TTL_MINUTES × 60 | 0 or more | restart | How long sessions stay in Redis (seconds) |

## Background queue (outbox)

Work that can wait, such as audit records and summaries from hooks, goes into the table `agent_memory.outbox_events` and is processed in turn. If the server stops in the middle, the work is processed again, so the same item can be delivered twice.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_OUTBOX | on | on, off | restart | With `off`, nothing is added to the queue. Audit records from that time are not stored in the database and cannot be recovered later. Summary requests from hooks get a 503 |
| MEMENTO_OUTBOX_WORKER | on | on, off | restart | Whether this server processes the queue. With several servers you can turn it on for some, but if it is off everywhere, items pile up |
| MEMENTO_OUTBOX_MAX_ATTEMPTS | 12 | 1 to 100 | now | After this many failures an item is moved to failed (dead-letter) and not tried again |
| MEMENTO_OUTBOX_RETENTION_DAYS | 7 | 1 to 3650 | now | Deletes records of finished work after this many days. Failed items are not deleted automatically |
| MEMENTO_OUTBOX_UNHANDLED_DAYS | 7 | 1 to 3650 | now | Moves items that no server can process to failed (`no_handler`) after this many days |

After fixing the cause, put failed items back in the queue.

```sql
UPDATE agent_memory.outbox_events
   SET dead_at = NULL, attempts = 0, available_at = now(), last_error = NULL
 WHERE dead_at IS NOT NULL AND topic = '<topic>';
```

Delete items you do not need by id. Export items that must be kept, such as audit records (`audit.record`), before deleting them.

```sql
DELETE FROM agent_memory.outbox_events
 WHERE dead_at IS NOT NULL AND id IN (<id>, ...);
```

| Metric | Meaning |
|-|-|
| `memento_outbox_pending`, `memento_outbox_dead_letter` | Items waiting and items that failed |
| `memento_outbox_lag_seconds` | How late the oldest overdue item is |
| `memento_outbox_stats_updated_seconds` | When these values were last counted |
| `memento_outbox_enqueued_total`, `memento_outbox_processed_total`, `memento_outbox_failed_total`, `memento_outbox_dead_letter_total` | Items added, items processed, failed attempts and items moved to failed, per `topic` |
| `memento_outbox_delivery_seconds{topic}` | Time from when an item was due until it was done |
| `memento_outbox_lease_lost_total` | Times another server took over because processing was slow |
| `memento_outbox_unhandled_total`, `memento_outbox_cleaned_total` | Items moved to `no_handler` and items deleted after their retention period |

## Hooks

This opens `POST /hooks/{client}/{event}`, which Claude Code and Codex call when a session starts and ends. Installation, response codes and how the workspace is chosen are in [getting-started/hooks.en.md](getting-started/hooks.en.md).

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_HOOK_ENDPOINTS | on | on, off | now | With `off`, requests under `/hooks/` get a 404. Summaries already received are still processed |

Hook requests follow `RATE_LIMIT_PER_KEY` and `RATE_LIMIT_PER_IP` and are counted separately from `/mcp`.

`anchormind hook` normally builds the request body. To call the endpoint yourself, send a JSON body with these fields. Other fields are not read.

| Field | Description |
|-|-|
| `session_id` | The session id. Required for `Stop` and `SessionEnd`. It starts with a letter or digit and has up to 128 characters from `A-Za-z0-9._:-` |
| `excerpt` | The end of the conversation to summarize. Required for `Stop` and `SessionEnd` |
| `cwd`, `git_remote` | The working folder and the git remote address, used to choose the workspace |
| `hook_event_name` | If given, it must match the event name in the path |
| `source` | Why `SessionStart` was called: `startup`, `resume`, `compact`, `clear` or `fork` |

The `outcome` of `memento_hook_calls_total{client,event,outcome}` is one of `context`, `accepted`, `duplicate`, `queue_full`, `not_found`, `invalid`, `sensitive_rejected`, `unauthorized`, `forbidden`, `rate_limited`, `unavailable` and `error`.

`anchormind hook`, which runs on the user's computer, does not read the server's `.env`. It takes the server address and key from `--remote` and `--key` or from these environment variables. The upper pair comes first, and a pair with only an address or only a key is not used.

| Variable | Description |
|-|-|
| CLAUDE_PLUGIN_OPTION_SERVER_URL, CLAUDE_PLUGIN_OPTION_API_KEY | The address and key entered in the AnchorMind plugin. Claude Code sets them, so do not set them yourself |
| MEMENTO_CLI_REMOTE, MEMENTO_CLI_KEY | The address and key you set in the shell |

## Audit records

Who changed what and when is written to a file (`LOG_DIR/audit-YYYY-MM-DD.log`) and to the table `agent_memory.admin_audit_events`. Memory text and secrets are not recorded, only the length and hash of the text. Each database row includes the hash of the row before it, so a changed or deleted row shows up when you verify the records.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_AUDIT_DB | on | on, off | restart | With `off`, records go only to the file. They also do not go to the database with `MEMENTO_OUTBOX=off` |
| MEMENTO_AUDIT_RETENTION_DAYS | 400 | 1 to 3650 | now | Deletes audit records in the database after this many days. Files are not deleted automatically |

| Action | When it is recorded |
|-|-|
| `admin.*` | Something was changed or exported through the admin API |
| `admin.auth`, `admin.auth.totp_enroll`, `admin.recover` | Successful and failed admin sign-ins, TOTP enrollment, account recovery |
| `memory.remember`, `memory.batch_remember`, `memory.amend`, `memory.forget`, `memory.link`, `memory.unlink`, `memory.reflect`, `memory.consolidate` | A memory was saved, changed, deleted, linked or cleaned up. Failures are recorded too |
| `memory.anchor` | A memory was made an anchor or stopped being one |
| `gate.block` | A save was rejected because of a secret or a saving rule |
| `review.approve`, `review.reject`, `review.auto_reject` | A review item was approved, rejected or rejected because time ran out |
| `llm.egress` | Text was sent to an external LLM |
| `system.update.apply` | An update was applied |
| `audit.retention.prune` | Audit records past their retention period were deleted |

Search, export and verify the records in the audit log of the admin console. The API for the same work (`GET /v1/internal/model/nothing/audit`, `GET /v1/internal/model/nothing/audit/export`, `POST /v1/internal/model/nothing/audit/verify`) is in [api-reference.en.md](api-reference.en.md). The command below verifies them. It exits with code 1 if the records are broken.

```bash
anchormind audit verify [--from-seq N] [--max-rows N] [--json]
```

| Result | Meaning |
|-|-|
| `row_hash_mismatch` | The content of a row was changed |
| `seq_gap` | A row in the middle is missing |
| `prev_hash_mismatch` | A row does not follow the one before it |
| `prefix_mismatch` | Rows at the start were removed by something other than retention cleanup |

This check cannot tell if rows at the very end were deleted. Keep the `headHash` from the result somewhere else and compare it. Records that could not be stored in the database are counted in `memento_audit_enqueue_failed_total`, new records in `memento_audit_recorded_total`, and records deleted after their retention period in `memento_audit_cleaned_total`.

## Logs, metrics and updates

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| LOG_LEVEL | info | error, warn, info, http, verbose, debug | restart | How detailed the log is. Later values log more. If `NODE_ENV` is not `production`, the default is `debug` |
| MEMENTO_LOG_STDERR | false | true, false | restart | With `true`, all console logs go to standard error. Commands other than `serve` do this even if it is not set |
| MEMENTO_METRICS_TOKEN | (none) | text | restart | A token that opens only `GET /metrics`. If empty, only the master key opens it |
| MEMENTO_METRICS_DEFAULT | on | on, off | restart | Collects process metrics such as CPU and memory |
| MEMENTO_ADMIN_METRICS_SAMPLING | on | on, off | restart | Regularly records the metrics used for graphs in the admin console |
| MEMENTO_ADMIN_STATS_CACHE_MS | 60000 | 0 to 3600000 | now | How long the database figures on the console overview are reused (ms). 0 counts them on every view |
| UPDATE_CHECK_DISABLED | false | true, false | restart | With `true`, does not check for new versions |
| UPDATE_CHECK_INTERVAL_HOURS | 24 | 1 or more (decimal) | restart | How often to check for a new version (hours) |

| Variable | Default | Description |
|-|-|-|
| LOG_DIR | ./logs | The folder for log files |
| MEMENTO_REPORT_DIR | docs/reports | The folder for search quality reports |
| GITHUB_TOKEN | (none) | GitHub token used to check for new versions. Set it if you hit GitHub's rate limit |
| UPDATE_REQUIRE_SIGNED_TAG | false | With `true`, updating a server installed with git first checks the tag's signature with `git verify-tag` and stops if it fails |

What the metrics mean and when to alert are in [operations/monitoring.md](operations/monitoring.md).

## Rule-based checks (Symbolic)

Claims are taken from memories and checked with rules. No LLM is called. Turn on `MEMENTO_SYMBOLIC_ENABLED`, then turn on the items you need one at a time.

| Variable | Default | Accepts | Applies | Description |
|-|-|-|-|-|
| MEMENTO_SYMBOLIC_ENABLED | false | true, false | restart | Turns on rule-based checks. With `false`, the variables below do nothing |
| MEMENTO_SYMBOLIC_SHADOW | false | true, false | restart | Records the search time as `memento_symbolic_op_latency_ms{op="shadow_recall"}`. The other checks still apply |
| MEMENTO_SYMBOLIC_CLAIM_EXTRACTION | false | true, false | restart | Takes the claims used by the checks from saved text |
| MEMENTO_SYMBOLIC_EXPLAIN | false | true, false | restart | Adds `explanations` to each `recall` result, saying why it was returned. Responses become about 18% larger |
| MEMENTO_SYMBOLIC_LINK_CHECK | false | true, false | restart | Checks links between memories against the rules and leaves a warning |
| MEMENTO_SYMBOLIC_POLARITY_CONFLICT | false | true, false | restart | Leaves a warning when two memories say opposite things about the same subject |
| MEMENTO_SYMBOLIC_POLICY_RULES | false | true, false | restart | Adds `validation_warnings` to saves that break a saving rule, such as a decision without a reason |
| MEMENTO_SYMBOLIC_CBR_FILTER | false | true, false | restart | Leaves out cases that break the rules when looking for similar cases (`caseMode`) |
| MEMENTO_SYMBOLIC_PROACTIVE_GATE | false | true, false | restart | Does not automatically link memories that say opposite things |
| MEMENTO_SYMBOLIC_RULE_VERSION | v1 | text | restart | The rule version written with each claim |

`MEMENTO_SYMBOLIC_POLICY_RULES` only warns. To reject such saves, turn on `symbolic_hard_gate` for the key. Saves that break a rule are then rejected with JSON-RPC error `-32003` or `SYMBOLIC_POLICY_VIOLATION`. This does not apply to the master key. The steps are in [admin-console-guide.md](admin-console-guide.md).

## Variables for commands and scripts

The server does not read these. Set them in the shell or cron job that runs the command.

### Remote CLI

| Variable | Default | Description |
|-|-|-|
| MEMENTO_CLI_REMOTE | (none) | The server that `anchormind` commands connect to instead of the database. The `--remote` argument comes first |
| MEMENTO_CLI_KEY | (none) | The API key for that server. The `--key` argument comes first |

How to use the commands is in [cli.en.md](cli.en.md).

### Watchdog

`memento-watchdog.sh` reads these. Installation is in [operations/maintenance.md](operations/maintenance.md).

| Variable | Default | Description |
|-|-|-|
| MEMENTO_WATCHDOG_BASE_URL | `http://127.0.0.1:57332` | The address of the server to check |
| MEMENTO_WATCHDOG_SERVICE | `memento-mcp.service` | The systemd service to restart |
| MEMENTO_WATCHDOG_RESTART_CMD | (none) | A command to run instead of `sudo systemctl restart` |
| MEMENTO_WATCHDOG_STARTUP_GRACE_SEC | 120 | Does not restart within this many seconds after the service starts, even without an answer |
| MEMENTO_WATCHDOG_BACKOFF_BASE_SEC | 60 | Seconds to wait after a restart before the next one. It doubles while restarts keep failing |
| MEMENTO_WATCHDOG_BACKOFF_MAX_SEC | 1800 | The longest wait (seconds) |
| MEMENTO_WATCHDOG_STATE_FILE | `/tmp/memento-watchdog.state` | The file that records the number of restarts and the last response |
| MEMENTO_WATCHDOG_LOCK_FILE | The state file name with `.lock` added | The file that keeps two runs from overlapping |

`MEMENTO_WATCHDOG_NOW`, `MEMENTO_WATCHDOG_SERVICE_AGE_SEC` and `MEMENTO_WATCHDOG_ACTIVE_ENTER_TIMESTAMP` are for replacing the time in tests, so do not set them.

### Backup

`scripts/ops/backup.sh` reads these. It exits with code 2 if a value is wrong. The steps are in [operations/backup-restore.md](operations/backup-restore.md).

| Variable | Default | Description |
|-|-|-|
| MEMENTO_BACKUP_DIR | `$XDG_STATE_HOME/memento-mcp/backups` | The folder for backups. If `XDG_STATE_HOME` is not set, `~/.local/state` is used. It cannot be inside the repository. The `--dir` argument comes first |
| MEMENTO_BACKUP_KEEP_DAYS | 14 | Days to keep (1 to 9999). The `--keep` argument comes first |
| DB_LANE_SERVER_ALLOW | (none) | Allows one more server (`address:port`) for the temporary database used to check a restore |

## MEMORY_CONFIG

Values that rarely change, such as ranking weights, are in `config/memory.js` instead of environment variables. To change one, edit the file and restart the server. Updating the server can conflict with your edits or remove them, so write down what you changed.

If an item can also be changed with an environment variable, use the variable in the sections above. The tables below list values you can change only in this file.

### Search ranking

| Key | Default | Meaning |
|-|-|-|
| `ranking.importanceWeight` | 0.3 | Weight of importance in the ranking score |
| `ranking.recencyWeight` | 0.1 | Weight of how recently the memory was saved |
| `ranking.semanticWeight` | 0.6 | Weight of how close the meaning is to the question. These three must add up to 1 |
| `ranking.recencyHalfLifeDays` | 30 | Days until the recency score is halved |
| `ranking.activationThreshold` | 0 | The weights above are used when there are more results than this. 0 always uses them |
| `ranking.exactKeywordBoost` | 0.70 | Score added when a keyword matches exactly |
| `ranking.lexicalWeightReranked`, `ranking.lexicalWeightFallback` | 0.12, 0.36 | Score added when words in the text match. The first is for reranked memories and the second for the rest |
| `ranking.lexicalLinkedMultiplier`, `ranking.lexicalSaturation` | 0.5, 8 | Factor for the word score of memories reached through links, and the point where the word score stops rising |
| `ranking.unrerankedBaseDiscount` | 0.85 | Factor applied to the score of memories that were not reranked |
| `ranking.sharedFragmentFactor` | 0.9 | Factor applied to memories saved by another key in the same group |
| `ranking.exactSlotShare`, `ranking.semanticSlotShare` | 0.5, 0.25 | Share of result places given first to exact matches and to matches by meaning |

If you raise recency to 0.3, a memory from last week beats one from months ago that is closer in meaning. With test data whose save times are spread over a year, the right answer came first this often.

| Embedding model | Importance 0.4, recency 0.3, similarity 0.3 | Default |
|-|-|-|
| multilingual-e5-small | 6% | 87% |
| bge-m3 | 47% | 95% |

### Search methods

| Key | Default | Meaning |
|-|-|-|
| `rrfSearch.k` | 60 | Used to combine the rankings of several search methods. The larger it is, the smaller the gap between 1st and 10th |
| `rrfSearch.l1WeightFactor`, `rrfSearch.graphWeightFactor` | 2.0, 1.5 | Weight of results from Redis keyword search and from links |
| `rrfSearch.candidateMinImportance` | 0.1 | Memories less important than this are not considered. Anchors are always considered |
| `graph.seedCount` | 10 | Number of memories used as starting points when following links |
| `graph.relationBoosts` | `caused_by` and `resolved_by` 1.5, `related` and `part_of` 1.0, `co_retrieved` 0.5, `contradicts` and `superseded_by` 0.3 | Weight of each kind of link |
| `linkedFragmentLimit` | 10 | The most linked memories returned with one result |
| `pagination.defaultPageSize`, `pagination.maxPageSize` | 20, 50 | Memories per page and the most allowed |

The weight of each search method depends on the kind of question. With `MEMENTO_QUERY_PROFILE_ENABLED=false`, every question uses the same weights.

| `queryProfiles` | Kind of question | Keywords (`l2WeightFactor`) | Meaning (`l3WeightFactor`) | Words in the text (`lexicalWeightFactor`) | Similarity threshold change (`minSimilarityDelta`) |
|-|-|-|-|-|-|
| `EXACT_SYMBOL` | Has a function name, path, environment variable or a number of three or more digits | 1.6 | 0.9 | 1.4 | 0.0 |
| `CONCEPT_INTENT` | Asks for a cause, method or procedure and has no exact name | 0.9 | 1.5 | 0.8 | -0.20 |
| `HYBRID` | A mix, or unclear | 1.0 | 1.1 | 1.0 | -0.06 |

Each profile can also set its own `exactKeywordBoost`, `lexicalWeightReranked`, `lexicalWeightFallback` and `morphemeFallbackThreshold`.

### Similarity thresholds

| Key | Default | Meaning |
|-|-|-|
| `semanticSearch.minSimilarity` | 0.4 | The lowest similarity accepted in search by meaning. It adjusts itself as searches build up |
| `semanticSearch.limit` | 30 | The most results taken from search by meaning |
| `semanticSearch.modelCalibration` | bge-m3, multilingual-e5-small | Thresholds for each embedding model |
| `morphemeIndex.minSimilarity` | 0.15 | The lowest similarity accepted in the extra search with word vectors |
| `morphemeIndex.fallbackThreshold`, `morphemeIndex.fallbackLimit` | 5, 5 | When search by meaning returns the first number of results or fewer, results of the extra search are added up to the second number |
| `morphemeIndex.maxMorphemes` | 10 | The most words taken from a question |
| `morphemeIndex.registerOnRemember` | true | Adds new words to the dictionary when saving |
| `morphemeIndex.geminiTimeoutMs` | 60000 | How long to wait for the LLM with `MEMENTO_MORPHEME_TOKENIZER=llm` (ms) |
| `morphemeIndex.kanaMinChars` | 2 | The Japanese analyzer is not used when there is less kana than this |

Each embedding model puts similarity in a different range. With multilingual-e5-small even unrelated texts score above 0.8, while with bge-m3 they score around 0.3. So the server takes 100 memories per key, measures the range again and spreads similarity over 0 to 1 for ranking. With fewer than 30 memories that have vectors, the values in `modelCalibration` are used.

| Key in a `modelCalibration` entry | Meaning |
|-|-|
| `match` | The entry is used when `EMBEDDING_MODEL` contains this text |
| `minSimilarity` | The threshold used before anything has been learned. It is 0.48 for bge-m3 |
| `floor` | The lowest value automatic adjustment can reach |
| `profileDelta` | `false` turns off the threshold change per kind of question |
| `rankBand` | The range spread over 0 to 1. Values at or below the first become 0, and at or above the second become 1 |
| `pairFloor` | The lowest similarity used when comparing two memories (contradiction warnings, automatic links, merging duplicates) |
| `ranking` | Ranking weights used only with this model. Importance, recency and similarity must add up to 1 |

Automatic adjustment starts after 50 searches for each combination of key, kind of question, time of day and embedding model. It goes up by 0.01 when there are many results and down by 0.01 when there are few, and stays between 0.10 (or `floor` if set) and 0.60. The learned values are in the table `agent_memory.search_param_thresholds`.

### Choosing memories at session start

| Key | Default | Meaning |
|-|-|-|
| `contextInjection.defaultTokenBudget` | 2000 | Tokens used when `tokenBudget` is not given |
| `contextInjection.maxCoreFragments`, `contextInjection.maxWmFragments` | 15, 10 | The most long-term memories and working memories |
| `contextInjection.typeSlots` | preference, error and procedure 5 each, lesson, decision and fact 3 each | The most memories of each type |
| `contextInjection.rankWeights` | importance 0.6, activity 0.4 | Weights used to choose. They must add up to 1 |
| `contextInjection.temperatureBoost.warmWindowDays`, `contextInjection.temperatureBoost.warmBoost` | 7, 0.2 | Score added to memories used within this many days |
| `contextInjection.temperatureBoost.highAccessThreshold`, `contextInjection.temperatureBoost.highAccessBoost` | 5, 0.15 | Score added to memories returned at least this many times |
| `contextInjection.temperatureBoost.highUseThreshold` | 2 | With `MEMENTO_USE_SIGNAL=on`, how many uses count as often used |
| `contextInjection.temperatureBoost.learningBoost` | 0.3 | Score added to memories learned as lessons |

### Retention and cleanup

| Key | Default | Meaning |
|-|-|-|
| `halfLifeDays` | procedure 30, error 45, fact 60, decision 90, preference 120, others 60 | Days until the importance of an unused memory is halved |
| `staleThresholds` | procedure 30, fact 60, decision 90, others 60 | Memories older than this many days get `stale_warning` |
| `gc.utilityThreshold`, `gc.inactiveDays` | 0.15, 60 | Deletes memories with a usefulness score below the first value that were not used for the second number of days |
| `gc.gracePeriodDays` | 7 | Memories saved within this many days are not deleted |
| `gc.factDecisionPolicy` | importance 0.2, 30 days | Facts and decisions that were never found in a search and have no links are deleted when they are less important and older than this |
| `gc.errorResolvedPolicy` | 30 days, importance 0.3 | Errors whose text starts with `[해결됨]` are deleted when they are older and less important than this |
| `gc.maxDeletePerCycle`, `gc.chunkSize` | 50, 100 | How many are deleted at a time with `MEMENTO_GC_THROUGHPUT=off`, and the batch size when it is on |
| `reflectionPolicy` | 30 days, importance 0.55, 5 per type, 30 per run | Memories made by automatic summaries that are older and less important than this are deleted, except the newest 5 of each type |
| `consolidate.gate.enabled`, `consolidate.gate.maxLostTokens` | true, 0 | Checks that values and names are not lost before merging duplicates, and how many may be lost |
| `consolidate.schemaFit` | memories in unresolved cases 5, new links 20, new memories 30 | The thresholds `MEMENTO_CONSOLIDATE_GATE_MODE` uses to decide whether to run |
| `fragmentSplit.lengthThreshold` | 300 | Text longer than this is split |
| `fragmentSplit.batchSize`, `fragmentSplit.timeoutMs` | 10, 30000 | How many are split per cleanup run and the time spent on one memory (ms) |
| `fragmentSplit.minItems`, `fragmentSplit.maxItems` | 2, 8 | The fewest and most parts |
| `fragmentSplit.minChildLength` | 20 | Parts shorter than this are dropped |
| `fragmentSplit.failureBackoffHours` | 24 | Hours before a memory that could not be split is tried again |

### Indexing and rating requests

| Key | Default | Meaning |
|-|-|-|
| `embeddingWorker.retryLimit`, `embeddingWorker.retryDelayMs` | 3, 2000 | How many times to try again when a vector could not be made, and the delay (ms) |
| `batchRememberWorker.intervalMs`, `batchRememberWorker.retryLimit` | 1000, 3 | How often `batch_remember(async=true)` is processed (ms) and how many times it is tried again |
| `syntheticQuery.minQueries`, `syntheticQuery.maxQueries`, `syntheticQuery.maxQueryChars` | 2, 3, 120 | Number and length of the expected questions written for one memory |
| `syntheticQuery.similarityDecay` | 0.85 | Factor applied to the similarity of memories found through an expected question |
| `segmentEmbedding.windowChars`, `segmentEmbedding.strideChars`, `segmentEmbedding.maxSegments` | 300, 150, 12 | Length of one part, distance between parts and the most parts |
| `feedback.sampling.rates` | remember 0.10, amend 0.25, forget 0.25 | Probability of adding a rating request (`feedback_sampled`) to a write response |
| `feedback.sampling.maxHintsPerSession`, `feedback.sampling.cooldownSeconds` | 2, 900 | The most requests per session and the time before the next one (seconds). These need Redis |

### Wrong values

The server checks this file at startup and stops if one of these is not true.

- The three `ranking` weights, `ranking` in `modelCalibration` and `contextInjection.rankWeights` each add up to 1.
- `semanticSearch.minSimilarity`, `morphemeIndex.minSimilarity` and `gc.utilityThreshold` are between 0 and 1.
- Every value in `halfLifeDays` is positive.
- `gc.gracePeriodDays` is smaller than `gc.inactiveDays`.
- Page sizes, batch sizes, worker intervals and the anchor limit are positive integers.

## Tool sets (mode presets)

A preset shortens the tool list a session sees. A hidden tool can still be called by name, so to block writing, give the key only the `read` permission. The first one found in this order is used.

1. The `X-Memento-Mode` header of the request
2. `params.mode` of the `initialize` request
3. The key's `default_mode`, set in the key details of the admin console or with `PATCH /v1/internal/model/nothing/keys/:id/policy`. It applies to sessions opened after the change

| Preset | Use | Hidden tools |
|-|-|-|
| `recall-only` | Read keys shared by several people | `remember`, `batch_remember`, `amend`, `forget`, `link`, `unlink`, `reflect`, `memory_consolidate` |
| `write-only` | CI and scheduled jobs that only save results | `recall`, `context`, `reconstruct_history`, `graph_explore`, `fragment_history`, `slot_list`, `search_traces`, `memory_stats` |
| `audit` | Looking through records with the master key. Only the master key can use it | `remember`, `batch_remember`, `amend`, `forget`, `link`, `unlink`, `reflect` |
| `onboarding` | Shows new users how to use the tools | (none) |

A session without the master key that asks for `audit` is rejected with 403 and `-32001`. With `MEMENTO_WORKSPACE_READ_AUTHZ=warn`, the preset is ignored, all tools are shown, and it is counted in `memento_workspace_read_authz_total{surface="mode_preset",outcome="would_deny"}`.

## Related documents

- Database migrations and the order for upgrading: [operations/upgrade-notes.en.md](operations/upgrade-notes.en.md)
- Running the tests: [testing.md](testing.md)
- Local embeddings and changing models: [embedding.en.md](embedding.en.md)
- Checks before exposing the server: [operations/hardening.en.md](operations/hardening.en.md)
