# Before You Expose the Server

This page lists, in order, what to do before you open the server to the internet or a team network. If you use it only on your own machine, the first step is enough.

## Steps

1. **Choose the listen address.** With `MEMENTO_BIND_HOST` empty, the server accepts connections on every interface. Set it to `127.0.0.1` if only your machine or a proxy on the same host connects.
2. **Use a long, random master key.** Generate one with `openssl rand -hex 32` and put it in `MEMENTO_ACCESS_KEY`. The server does not start when this value is empty. `MEMENTO_AUTH_DISABLED=true` runs without a key and treats every request as the master key, so use it only for development.
3. **Put the server behind a reverse proxy that handles TLS.** Set the HSTS header on the proxy too.
4. **Tell the server the proxy address.** Put the proxy address (for example `127.0.0.1`) in `MEMENTO_TRUSTED_PROXIES`. Only requests that come through the proxy then take their address from `X-Forwarded-For`. Requests that reach the server port directly are judged by their socket address. If you leave it empty behind a proxy, every request appears to come from the proxy and per-IP limits stop separating clients. Without a proxy, leave it empty. `TRUST_PROXY_HOPS` also works, but it cannot recognize a direct connection, so make sure only the proxy can reach the server port.
5. **Set the public address.** Put the address clients connect to (for example `https://memory.example.com`) in `MEMENTO_PUBLIC_URL`. When it is empty, the server returns OAuth metadata only to loopback connections, so external clients cannot sign in.
6. **Restrict browser access.** See "Origin settings" below.
7. **Turn warnings into rejections.** See "Settings that reject or only log" below.
8. **Create admin accounts.** With password and TOTP accounts, people do not have to share the master key. The steps are in the [admin console guide](../admin-console-guide.md) (Korean).
9. **Restart the server and check the exposure.** Run the commands in "Check the exposure" below.

## Origin settings

Desktop apps, CLIs, and IDE extensions (Claude Code, Cursor, Windsurf, Continue, Cline, Zed, gemini CLI, and so on) do not send an `Origin` header. If you use only these clients, set only `ADMIN_ALLOWED_ORIGINS`.

| Variable | Default | Role |
|-|-|-|
| `ALLOWED_ORIGINS` | none | Browser origins that may connect. When set, requests from other origins get 403 on every path, so include the admin console address too |
| `MCP_STRICT_ORIGIN` | `true` | Rejects requests to `/mcp` with 403 unless the origin is a trusted domain, in `ALLOWED_ORIGINS`, or loopback |
| `ADMIN_ALLOWED_ORIGINS` | none | Origins that may use the admin console. When empty, the origin is not checked, so list the console address or block access at the proxy or firewall |
| `OAUTH_TRUSTED_ORIGINS` | none | Origins to add to the trusted domains. They are approved without a consent screen, so if one origin hosts several apps, list full URIs in `OAUTH_ALLOWED_REDIRECT_URIS` |
| `MEMENTO_CORS_MODE` | `allowlist` | How CORS headers are added when `ALLOWED_ORIGINS` is empty. `allowlist` adds them only for trusted domains, and `reflect` adds them for every origin. `observe` works like `reflect` and logs each origin the first time it appears |

The trusted domains are claude.ai, chatgpt.com, platform.openai.com, copilot.microsoft.com, gemini.google.com, and the origins in `OAUTH_TRUSTED_ORIGINS`.

Put only the origins you use in `ALLOWED_ORIGINS`, with the `https://` prefix. Common candidates are claude.ai, claude.com, chatgpt.com, chat.openai.com, copilot.microsoft.com, gemini.google.com, aistudio.google.com, www.perplexity.ai, cursor.com, codeium.com, windsurf.com, sourcegraph.com, and typingmind.com.

## Settings that reject or only log

`warn` logs a warning and lets the request pass. `enforce` rejects it. `MEMENTO_ANCHOR_PERMISSION` and `MEMENTO_DIRECTIVE_ORIGIN_GATE` default to `warn`. You can also change these settings on the settings screen of the admin console.

| Variable | Default | What happens when it rejects |
|-|-|-|
| `MEMENTO_ANCHOR_PERMISSION` (`off`, `warn`, `enforce`) | `warn` | Rejects setting an anchor from a key without the `anchor` permission or at its anchor limit. `warn` saves a normal fragment instead |
| `MEMENTO_DIRECTIVE_ORIGIN_GATE` (`off`, `warn`, `enforce`) | `warn` | Leaves out of the CORE and Learning sections of `context` any preference or procedure that came from tool output, agent inference, consolidation, or import. This keeps outside text from acting as a rule |
| `MEMENTO_TOOL_ARGS_VALIDATION` (`off`, `warn`, `enforce`) | `enforce` | Does not run a tool call whose arguments do not match the `tools/list` schema. The response says how to fix it |
| `MEMENTO_SESSION_ID_POLICY` (`warn`, `enforce`) | `enforce` | Rejects a session ID in the query string with 400, and a session ID that is not in the server's format (UUID) with 404 |
| `MEMENTO_RESERVED_AGENT_IDS` (`warn`, `enforce`) | `enforce` | Rejects API key requests that use an internal agentId (`system`, `admin`) with -32001. The master key may use them |
| `MEMENTO_WORKSPACE_READ_AUTHZ` (`off`, `warn`, `enforce`) | `enforce` | Rejects reads outside the key's `allowed_workspaces`, and master-only presets requested by an API key session, with -32001. The error lists the workspaces the key can read |
| `MEMENTO_SESSION_CREDENTIAL_CHECK` (`off`, `warn`, `enforce`) | `enforce` | Rejects a session request without a valid key or token with 401, and one with a different key than the session's with 403. Knowing a session ID is not enough to use the session |
| `MEMENTO_OAUTH_REDIRECT_CHECK` (`warn`, `enforce`) | `enforce` | When `/authorize` fails, returns 400 JSON instead of redirecting to an unregistered `redirect_uri` |
| `MEMENTO_SSE_QUERY_KEY` (`allow`, `deny`) | `deny` | Rejects a key sent as `?accessKey=` on the legacy SSE endpoint with 401. Keys in URLs often end up in proxy logs |
| `MEMENTO_ADMIN_AUTH_BACKOFF` (`on`, `off`) | `on` | After more than 5 admin authentication failures in a row, delays the next attempt by up to 60 seconds. During the delay, even a correct key gets 429 (`Retry-After`) |
| `MEMENTO_FRAME_OPTIONS` (`deny`, `off`) | `deny` | Adds `X-Frame-Options: DENY` so other sites cannot put the pages in a frame |

`MEMENTO_ADMIN_AUTH_BACKOFF` delays only the address that failed. If you use only `TRUST_PROXY_HOPS`, the server cannot trust the address and delays every attempt.

### Switching all at once: `MEMENTO_SECURITY_PROFILE=strict`

With `MEMENTO_SECURITY_PROFILE=strict`, the settings below take their rejecting value unless you set them yourself. Only the first three differ from the default profile (`standard`).

| Variable | Value under `strict` |
|-|-|
| `MEMENTO_ANCHOR_PERMISSION`, `MEMENTO_DIRECTIVE_ORIGIN_GATE` | `enforce` |
| `MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE` | `false` (default `true`). Rejects a regular API key that claims another agentId |
| `MEMENTO_WORKSPACE_READ_AUTHZ`, `MEMENTO_TOOL_ARGS_VALIDATION`, `MEMENTO_RESERVED_AGENT_IDS`, `MEMENTO_SESSION_ID_POLICY` | `enforce` |
| `MEMENTO_MISSING_WORKSPACE` | `reject` |

A value you set yourself wins over the profile. If you set `MEMENTO_ANCHOR_PERMISSION=warn` together with `strict`, only that setting stays at `warn`. To see which values apply, check the value source column of `npm run switches` and `profile=strict (N from profile)` in the startup log.

## Check the exposure

Check which address the server listens on and whether the related variables are set. The second command prints `<set>` instead of the values.

```bash
ss -ltnp | grep ':57332'
grep -E '^(MEMENTO_ACCESS_KEY|MEMENTO_BIND_HOST|MEMENTO_PUBLIC_URL|MEMENTO_TRUSTED_PROXIES|TRUST_PROXY_HOPS|ALLOWED_ORIGINS|ADMIN_ALLOWED_ORIGINS|MCP_STRICT_ORIGIN|MEMENTO_CORS_MODE|MEMENTO_SSE_QUERY_KEY|MEMENTO_OAUTH_REDIRECT_CHECK|MEMENTO_FRAME_OPTIONS)=' .env | sed -E 's/=.*/=<set>/'
```

`*:57332` or `0.0.0.0:57332` means the server accepts connections on every interface. If only the proxy should connect, go back to step 1.

```bash
curl -si http://localhost:57332/health | head
curl -si -H 'Origin: https://evil.example' http://localhost:57332/mcp | head
```

The first request should return 200 and the second 403. If the second does not return 403, `MCP_STRICT_ORIGIN` is `false` and `ALLOWED_ORIGINS` is empty.

## Protections that are always on

- Unknown tools: a tool name that is not in the permission table is rejected whatever permissions the key has.
- Per-key isolation: `forget`, `amend`, `link`, `unlink`, and `fragment_history` work only on fragments of the requesting key. For another key's fragment, the answer is the same as "not found", so callers cannot tell whether it exists.
- Internal fields: if a client sends fields such as `_keyId` or `_permissions`, the server overwrites them with its own authentication result.
- Key state: open sessions check their key again every `MEMENTO_SESSION_KEY_RECHECK_MS` (default 30000 ms, 0 turns it off). If you deactivate or delete a key, its sessions close and get 404 `Session not found`. Permission changes also apply to open sessions.
- Key lifetime: expiry dates, allowed address ranges, rotation, and revocation are supported. Sessions of a revoked key close at once.
- Admin API: each request is checked against the capability its route needs, and only owners can use routes missing from the table. Owners and admins need TOTP, and session cookies are protected with `SameSite=Strict` and a CSRF token.
- Low-trust content: fragments with a low `trust_tier` are not put in ANCHOR or CORE. Saves with text that tries to override instructions go to the review queue.
- Request limits: 100 requests per minute for each API key (`RATE_LIMIT_PER_KEY`) and 30 per minute for each IP without a key (`RATE_LIMIT_PER_IP`). `initialize`, `GET /sse`, `/token`, `/register`, `/authorize`, and admin console sign-in, key creation, and import also count toward the IP limit. Over the limit, clients get 429 with `Retry-After`.
- Client registration: `/register` and `GET /authorize` together accept up to `MEMENTO_DCR_MAX_PER_HOUR` registrations per hour (default 100, 0 for no limit).
- Audit log: tool calls are recorded with the key, the first 8 characters of the session ID, and the IP. Changes made through the admin API and admin authentication successes and failures are recorded too.
- Response headers: every response has `X-Content-Type-Options: nosniff` and a `Referrer-Policy`.
- OpenAPI: `ENABLE_OPENAPI=true` opens `GET /openapi.json`. The master key gets every path, and an API key gets only the paths its permissions allow.

## After you open it

| What to do | Document |
|-|-|
| Collect `/health` and `/metrics` and set alerts | [monitoring.md](monitoring.md) (Korean) |
| Back up every day and test that you can restore | [backup-restore.md](backup-restore.md) (Korean) |
| Restart the server with `memento-watchdog.sh` when it stops responding | [maintenance.md](maintenance.md) (Korean) |
| Run `anchormind audit verify` to check that the audit log was not changed. It exits with code 1 if it was | [cli.en.md](../cli.en.md) |
| Run `npm run switches -- --strict` to find invalid settings. It exits with code 1 if there are any | [configuration.en.md](../configuration.en.md) |
| Turn on row-level security to isolate keys in the database as well | [row-level-security.md](row-level-security.md) (Korean) |

If no admin account can sign in, run `anchormind admin recover --confirm` on the server.
