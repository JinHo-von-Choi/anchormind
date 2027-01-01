# API Reference

[한국어](api-reference.md)

Look up the arguments and responses of the MCP tools, the HTTP endpoints, and the admin API here. For environment variables and their defaults, see [Configuration](configuration.en.md). For what stays compatible between releases, see [Versioning policy](api-versioning.en.md).

## Connecting and authentication

An MCP client sends JSON-RPC requests to `/mcp`.

1. Send `initialize` with `POST /mcp`. The `MCP-Session-Id` response header is the session ID.
2. Send `Authorization: Bearer <key>` and `MCP-Session-Id` with every later request.
3. Send `DELETE /mcp` to disconnect.

There are two kinds of keys.

| Key | Where it comes from | What it can do |
|-|-|-|
| Master key | The `MEMENTO_ACCESS_KEY` environment variable | Every tool and the admin API |
| API key (`mmcp_...`) | The admin console or the [admin API](#api-keys) | The tools allowed by the key's `permissions` and `allowed_workspaces` |

A client that cannot set the `Authorization` header sends the key in the `memento-access-key` header or in `params.accessKey` of `initialize`. A client that signs in through a browser connects with [OAuth](#oauth-20).

A request without credentials gets 401 with a `WWW-Authenticate: Bearer resource_metadata="<URL>"` header. OAuth clients use that URL to find where to sign in.

### Protocol versions

The server supports four MCP versions.

| Version | What it added |
|-|-|
| `2025-11-25` | Tasks abstraction, long-running work |
| `2025-06-18` | Structured tool output, server-initiated interaction |
| `2025-03-26` | OAuth 2.1, Streamable HTTP |
| `2024-11-05` | First version, Legacy SSE |

If the version the client sends in `initialize` is on the list, the server uses it. Otherwise the server uses the newest version older than the one requested, or `2024-11-05` if there is none.

## HTTP endpoints

The admin API (`/v1/internal/model/nothing/...`) has [its own section](#admin-api).

| Method | Path | What it does |
|-|-|-|
| POST | /mcp | Receives JSON-RPC requests. Needs the `MCP-Session-Id` header except for `initialize` |
| GET | /mcp | Opens the SSE stream from server to client |
| DELETE | /mcp | Ends the session |
| GET | /sse | Opens a Legacy SSE session |
| POST | /message?sessionId= | Sends a JSON-RPC request to a Legacy SSE session. The response arrives on the SSE stream |
| POST | /session/rotate | Issues a new session ID. See [replacing a session ID](#post-sessionrotate) |
| GET | /health | State of the server, the database, and Redis |
| GET | /health/live | 200 while the process is alive |
| GET | /health/ready | 200 when the server can handle requests, otherwise 503 |
| GET | /metrics | Prometheus metrics. Needs the master key if one is set |
| GET | /openapi.json | OpenAPI 3.1.0 document. Served only when `ENABLE_OPENAPI=true`, otherwise 404 |
| GET, HEAD | /.well-known/oauth-authorization-server | OAuth authorization server metadata |
| GET, HEAD | /.well-known/oauth-protected-resource | OAuth protected resource metadata |
| GET, POST | /authorize | OAuth authorization and consent page |
| POST | /token | Issues and refreshes OAuth tokens |
| POST | /register | Registers an OAuth client |
| POST | /hooks/{client}/{event} | Receives hook requests from coding agents. See [Hooks](getting-started/hooks.en.md) |

- `/sse` authenticates with the `Authorization` header. With `MEMENTO_SSE_QUERY_KEY=allow` it also accepts `/sse?accessKey=<master key>`. A key in a URL ends up in proxy access logs, so the default is `deny` (401).
- An SSE stream carries `: ping` every 25 seconds. The server closes the session after 10 failed pings in a row. Change the interval with `SSE_HEARTBEAT_INTERVAL_MS`.
- `/openapi.json` needs authentication. The master key sees everything including the admin API. An API key sees only the tools it can use.
- In `/hooks/{client}/{event}`, `client` is `claude-code` or `codex` and `event` is `SessionStart`, `Stop`, or `SessionEnd`. `SessionStart` returns 200 with the memory to inject in `hookSpecificOutput.additionalContext`. The other two queue a session summary and return 202. With `MEMENTO_HOOK_ENDPOINTS=off` the path returns 404.

### Health checks

| Path | Authentication | Response |
|-|-|-|
| `/health` | Optional | Only `status` and `timestamp` without a key. The master key also sees each service and worker |
| `/health/live` | None | Always 200 `{status: "alive", uptime}`. Does not check the database or Redis |
| `/health/ready` | None | 200 `{status: "ready"}` or 503 `{status: "not_ready", reason}` |

`/health` returns 503 when the server cannot reach PostgreSQL. When it cannot reach Redis, it returns 200 and `degraded`, because only the cache and working memory stop while storing and searching continue. Redis turned off with `REDIS_ENABLED=false` shows as `disabled` and counts as healthy.

`/health/ready` checks that the database answers within `MEMENTO_HEALTH_READY_DB_TIMEOUT_MS` (default 2000). `reason` is `db_timeout` or `db_error`.

## Request limits

| Limit | Where it applies | When exceeded |
|-|-|-|
| Requests per minute per IP (`RATE_LIMIT_PER_IP`, default 30) | Shared by `/sse`, `/token`, `/register`, `/authorize`, and `initialize` | 429 and `Retry-After` |
| OAuth client registrations per hour (`MEMENTO_DCR_MAX_PER_HOUR`, default 100, 0 means no limit) | `/register`. Registrations with and without an API key are counted separately | 429 `too_many_requests` and `Retry-After` |
| Session ID replacements (`MEMENTO_ROTATE_RATE_LIMIT_PER_MIN`, default 5 per minute) | `/session/rotate` | 429 and `Retry-After` |
| Daily calls per key (`daily_limit`) | Requests made with an API key | 401 |
| Fragments per key or group (`fragment_limit`) | Tools that store | `fragment_limit_exceeded` |

When a key with a fragment limit calls a tool, response headers tell how much room is left. The usage is cached for 10 seconds. Keys without a limit and the master key do not get these headers.

| Header | Value |
|-|-|
| `X-RateLimit-Limit` | How many fragments the key can store |
| `X-RateLimit-Remaining` | How many more fragments the key can store |
| `X-RateLimit-Resource` | Always `fragments` |

## Sessions

### Session reuse

If you reconnect without `MCP-Session-Id` but with the same key, you continue the session you had. A client that sends the `X-Memento-Workspace` header has one session per header value. A client that reports its working folder (`roots`) gets a new session every time it connects.

### Session workspace

A call without `workspace` uses the session workspace. If there is none, it uses the key's `default_workspace`. To store a memory for every project, send an empty string as `workspace`.

The session workspace is the first of these that is set:

1. The `X-Memento-Workspace` header of the `initialize` request. Percent-encode values that are not ASCII.
2. The first folder the server gets by asking a client that announced `roots`. The `GET /mcp` stream must be open.
3. The value of the first successful call in the session that included `workspace`.

To switch projects, call `context(workspace=...)`. The session workspace changes to that value.

- When several clients share one session through the same key, the first call and `context` do not change the session workspace. Send `workspace` with every call, or send the header.
- A call whose workspace differs from the session's is processed with the value you sent, and `_meta.warnings` includes `workspace_switched`.
- If you send a path that is not a project, such as a home or temporary folder, the server uses the session workspace or the key default instead and adds `workspace_not_project`. If neither exists, it uses the name you sent. Add more such paths with `MEMENTO_WORKSPACE_REJECT_PATTERNS`.
- With `MEMENTO_SESSION_WORKSPACE=off` the server does not use a session workspace.

### Device name

The device name in the `X-Memento-Device` header is recorded on the fragments you store. When recall returns a `fact` stored on another device, it carries `device_warning`. The CLI and hooks send the host name automatically.

### When a session stops working

| Situation | Response | Setting |
|-|-|-|
| The request has no key or a wrong key | 401 and `WWW-Authenticate` | `MEMENTO_SESSION_CREDENTIAL_CHECK` |
| The session was created with another key | 403 | `MEMENTO_SESSION_CREDENTIAL_CHECK` |
| The key was turned off or deleted | 404 `Session not found` (JSON-RPC `-32000`) | `MEMENTO_SESSION_KEY_RECHECK_MS` (default 30000) |
| The session ID was sent in the URL | 400 | `MEMENTO_SESSION_ID_POLICY` |
| The session ID does not exist and is not a UUID | 404 | `MEMENTO_SESSION_ID_POLICY` |
| The key store cannot be read, so the server cannot decide | 401, or 503 with `Retry-After: 10` | `MEMENTO_AUTH_STORE_UNAVAILABLE_STATUS` |

The server rereads the key's status, permissions, default workspace, and groups every `MEMENTO_SESSION_KEY_RECHECK_MS`, so changes reach open sessions. If you set this to `0`, group permissions stay as they were when the session was created, and the session cannot `amend` or `forget` another member's fragments.

A fragment's `session_id` can look like `<session ID>#<number>`. When a session is idle for a long time or grows long, the server splits it and reflects the earlier part automatically (`MEMENTO_SESSION_SEGMENT`).

### POST /session/rotate

If a session ID may have leaked, replace the ID and keep the connection state. You can also use the [`session_rotate`](#mcp-tool-session_rotate) tool.

```http
POST /session/rotate HTTP/1.1
Authorization: Bearer <API key or master key>
Mcp-Session-Id: <session ID to replace>
Content-Type: application/json

{ "reason": "suspected_leak" }
```

```json
{
  "oldSessionId": "aabbcc11-...-8899ddee",
  "newSessionId": "ffeedd22-...-3344ccbb",
  "expiresAt": 1776774896789,
  "reason": "suspected_leak"
}
```

`reason` goes into the audit log. It is at most 256 characters and defaults to `explicit_rotate`.

| Status | Reason |
|-|-|
| 400 | The `Mcp-Session-Id` header is missing |
| 401 | The key is missing or wrong, or the session has expired |
| 403 | The `Origin` is not allowed, or the session belongs to another key |
| 404 | No such session |
| 429 | Too many replacements in one minute |
| 503 | The new session could not be saved |

A request without an `Origin` header is accepted only from the machine the server runs on. With an `Origin`, localhost is always allowed. Any other origin is allowed when `ALLOWED_ORIGINS` and `ADMIN_ALLOWED_ORIGINS` are both empty, or when it is listed in either one.

The metric `mcp_session_rotation_total{outcome}` counts results (`rotated`, `not_found`, `expired`, `forbidden`, `unavailable`, `error`), and `mcp_rotate_rate_limited_total` counts requests over the limit.

## Tool permissions

Each tool needs a permission. The master key can call every tool. An API key can call the tools covered by its `permissions`.

| Permission | Tools |
|-|-|
| `read` | recall, context, graph_explore, fragment_history, slot_list, reconstruct_history, search_traces, batch_status, get_skill_guide, session_rotate |
| `write` | remember, batch_remember, amend, forget, link, unlink, reflect, tool_feedback |
| Master only | memory_stats, memory_consolidate, check_update, apply_update |

Calling a tool without permission returns JSON-RPC error `-32001` and the reason. Master-only tools do not appear in an API key's `tools/list`.

If a key has `allowed_workspaces`, the read tools and `resources/read` read only those workspaces and global fragments. Asking for another workspace is rejected with `-32001`, along with the workspaces you can read and a corrected example call. With `MEMENTO_WORKSPACE_READ_AUTHZ=warn` the server does not reject; it only counts `memento_workspace_read_authz_total{outcome="would_deny"}` and logs a warning.

If you point `amend` or `link` at another key's fragment that you cannot read, you get `Fragment not found or no permission`. `forget` returns `deleted: 0`, the same as for a missing fragment. Either way you cannot tell whether the fragment exists.

`system` and `admin` are reserved values of `agentId`. An API key that uses them gets `-32001`. With `MEMENTO_RESERVED_AGENT_IDS=warn` the server only logs a warning.

### Mode preset

A preset reduces the tools a session sees in `tools/list`. For example, you can hide the storing tools from an agent that only searches.

| Preset | Use | Hidden tools |
|-|-|-|
| `recall-only` | Agents that only search | remember, batch_remember, amend, forget, link, unlink, reflect, memory_consolidate |
| `write-only` | Data collection | recall, context, reconstruct_history, graph_explore, fragment_history, slot_list, search_traces, memory_stats |
| `onboarding` | First-time users | None. `get_skill_guide` returns a beginner's guide |
| `audit` | Auditing. Master key only | remember, batch_remember, amend, forget, link, unlink, reflect |

There are three ways to set it.

- The `X-Memento-Mode: recall-only` header
- `params.mode` in `initialize`
- The key's `default_mode` ([key policy](#patch-v1internalmodelnothingkeysidpolicy))

A preset only hides tools from the list. A hidden tool can still be called by name, so to block writing, give the key only the `read` permission.

If an API key asks for `audit`, the server does not create a session and returns 403 and `-32001`. With `MEMENTO_WORKSPACE_READ_AUTHZ=warn` it ignores the preset and shows every tool.

## Listing and calling tools

### tools/list

Each item has `name`, `title`, `annotations`, `description`, and `inputSchema`. `recall`, `context`, and `remember` come first and the rest are in name order. `annotations` are the standard MCP hints. Clients use them to decide whether to ask the user before running a tool.

| Tool | readOnlyHint | destructiveHint | idempotentHint | openWorldHint |
|-|-|-|-|-|
| `recall` | Y | N | Y | N |
| `context` | Y | N | Y | N |
| `remember` | N | N | N | N |
| `amend` | N | Y | N | N |
| `apply_update` | N | Y | N | Y |
| `batch_remember` | N | N | N | N |
| `batch_status` | Y | N | Y | N |
| `check_update` | Y | N | Y | Y |
| `forget` | N | Y | Y | N |
| `fragment_history` | Y | N | Y | N |
| `get_skill_guide` | Y | N | Y | N |
| `graph_explore` | Y | N | Y | N |
| `link` | N | N | Y | N |
| `memory_consolidate` | N | Y | N | N |
| `memory_stats` | Y | N | Y | N |
| `reconstruct_history` | Y | N | Y | N |
| `reflect` | N | N | N | N |
| `search_traces` | Y | N | Y | N |
| `session_rotate` | N | N | N | N |
| `slot_list` | Y | N | Y | N |
| `tool_feedback` | N | N | N | N |
| `unlink` | N | Y | Y | N |

- `recall` does not change what a memory says, but it records access counts, access times, and the search.
- `remember` and `batch_remember` close an existing fragment only when you send `supersedes`. A closed fragment cannot be changed with `amend`.
- The two tools with `openWorldHint` `Y` contact a repository outside the server.

### When an argument is wrong

The server checks the type, allowed values, length, and required arguments, and looks for unknown names. If something does not match, it does not run the tool. It returns a tool result with `isError: true` that says how to fix the call. The server writes `fix` in Korean.

```json
{
  "success": false,
  "code": "INVALID_ARGUMENT",
  "error": "content length 398 exceeds the stored limit 300",
  "problems": [{ "param": "content", "rule": "content_too_long", "limit": 300, "actual": 398 }],
  "fix": "본문은 300자까지 저장합니다(보낸 본문 398자). 다음 가운데 하나로 다시 보내세요.\n- 98자 이상 줄이기\n- 사실별로 나눠 batch_remember로 보내기\n- 작업 경과라면 type=\"episode\"로 보내기(1000자까지)",
  "example": { "tool": "remember", "arguments": { "content": "...", "topic": "...", "type": "fact" } },
  "retryable": true
}
```

| Field | Description |
|-|-|
| `code` | `INVALID_ARGUMENT` (format, length, missing workspace) or `SYMBOLIC_POLICY_VIOLATION` (policy rule, sensitive data, anchor permission) |
| `problems` | The arguments and the rules they broke. All of them are listed |
| `violations` | Names of the policies, when a policy caused the rejection |
| `fix` | How to fix it |
| `example` | An example of the corrected call |
| `retryable` | Whether you can fix the call and try again. `false` from the third rejection of the same argument in one session |

- `batch_remember` and `reflect` reject only the items with a problem and store the rest. The rejected items carry the same fields.
- With `MEMENTO_TOOL_ARGS_VALIDATION=warn` the server only logs a warning and runs the call. With `MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN=true` it runs calls with unknown names and lists the unused names in `_meta.ignored_args`. An `origin` outside the allowed values is rejected regardless of these settings.
- With `MEMENTO_INPUT_ERROR_FORMAT=protocol` the same errors come as JSON-RPC error `-32602`. Policy rejections are `-32003`.
- Unknown tools, authentication errors, and permission errors are always JSON-RPC errors.
- Internal errors appear only as `Internal error`. The details are in the server log.

The server corrects arguments that can mean only one thing and reports each correction in `_meta.corrected_args` (`from`, `to`, `rule`). Examples are `types` with a single value sent to `recall` instead of `type`, names that differ only in case or underscores, arrays sent as JSON strings, and booleans and numbers sent as strings such as `"true"` or `"5"`. If an alias and the real name carry different values, the call is rejected.

### Sending the same request again

For a write you may have to resend because no response arrived, include `idempotencyKey` (at most 128 characters). The server processes the same key only once.

| Tool | Response to the repeated call |
|-|-|
| `remember` | The id of the fragment already stored, with `idempotent: true` and `existing: true` |
| An item of `batch_remember` | The id of the fragment already stored |
| `amend`, `reflect`, `tool_feedback` | The first response with `idempotentReplay: true`. Responses are kept for 7 days |

Each API key has its own set of `idempotencyKey` values. Failed calls and `amend` dry runs are not recorded, so you can reuse the value.

### ping

The server answers a `ping` request with an empty object `{}`.

## Response guidance

Along with the result, the server tells you what happened and what to do next in `_meta.hints`. Each item has three fields.

| Field | Content |
|-|-|
| `signal` | Name of the guidance (see the tables below) |
| `suggestion` | A sentence that says what happened and what to do. Written in Korean |
| `example` | The next call to send. `tool` is the tool name and `arguments` are its arguments |

```json
{
  "_meta": {
    "searchEventId": 1234,
    "hints": [
      {
        "signal": "no_results",
        "suggestion": "이번 검색에서 찾지 못했습니다. type 조건에 맞는 것만 찾았으므로, 조건을 빼면 나올 수 있습니다.",
        "example": { "tool": "recall", "arguments": { "text": "<<보낸 text 그대로>>", "workspace": "my-project" } }
      }
    ]
  }
}
```

Replace the parts marked `<<…>>` in `example` with real values. If you send them as they are, the call is rejected. The same guidance about the same fragment comes only once per session.

**What happened.** All that apply are sent.

| signal | Meaning |
|-|-|
| `items_rejected` | You stored several items and some of them were not stored |
| `working_memory_unavailable` | A temporary memory for this session could not be stored |
| `working_memory_fallback` | A temporary memory was stored in PostgreSQL instead of Redis |
| `found_outside_topic` | Nothing in the topic you gave, but another topic has it. `fragments` is empty and up to 3 fragments are in `_meta.outside_topic` |
| `found_in_other_workspace` | Found in another workspace. The fragments are in `other_workspaces` |

**What to do next.** Only one is sent at a time. If several apply, you get the one highest in the table.

| signal | When it comes | What to do |
|-|-|-|
| `contradiction_pending` | A fragment you found disagrees with another fragment | Read both and check which one is right |
| `active_errors` | An error you received at session start does not say whether it was solved | If it was solved, use amend to mark it resolved and write how |
| `caseIdHasResolutionStatus` | A fragment that belongs to a task (`caseId`) has no status | Set the status with amend: open (in progress), resolved, or abandoned |
| `stored_not_found` | You stored an answer, but searching with the earlier unanswered question still does not find it | If what you stored answers that question, add the words of the question to its keywords |
| `topic_mismatch` | The topic you gave has no fragments, but a topic with a similar name exists | Search again with that topic |
| `no_results` | The search found nothing | Remove a condition or search with other words |
| `empty_context` | You received no fragments at session start | Check that the workspace name is right |
| `page_cut_by_budget` | You received fewer items than you asked for because the text is long | If you need more, continue with `nextCursor` |
| `repeat_query` | You ran the same search 3 or more times within 5 minutes | Use the results you have or change the search |
| `missing_detail`, `outdated`, `truncated`, `too_few`, `not_stored`, `search_miss` | You gave this reason in `tool_feedback` | The example shows the next call for that reason |
| `irrelevance_reason_missing`, `insufficiency_reason_missing` | You did not give a reason in `tool_feedback` | Send it again with the same `search_event_id` and a reason |
| `unanswered_questions` | Unanswered questions remain when you end the session (reflect) | If you found the answer, store it |
| `recurring_mistake` | Calls were rejected several times for the same reason in the last 14 days | Call the tool the way the guidance says |
| `feedback_sampled` | The server asks you to rate a store, update, or delete | Fill in the blanks of `example` and call `tool_feedback` |

`stored_not_found` and `unanswered_questions` come only when Redis is available and the client gets a new session each time it connects. Clients that announce `roots` in `initialize` do. When several conversations share one session, their questions could get mixed up, so the server does not send these two.

`feedback_sampled` comes now and then after a successful `remember`, `amend`, or `forget`. The chance is 10% for remember and 25% for amend and forget, at most twice per session and once every 15 minutes. Turn it off with `MEMENTO_FEEDBACK_SAMPLING=false`.

`_meta` also contains:

| Field | Content |
|-|-|
| `searchEventId` | Number of this search. Pass it to `tool_feedback` as `search_event_id` |
| `serverTime` | The server's current time: `iso`, `epoch_ms`, `display_kst`, `timezone`. recall and context always include it so that the model does not guess today's date wrong |
| `warnings` | Notes from processing, such as `workspace_switched` and `workspace_not_project` |
| `corrected_args` | Arguments the server corrected |
| `ignored_args` | Names of arguments the tool does not have and did not use |

## Common arguments

| Name | Type | Description |
|-|-|-|
| `workspace` | string | Project name. Reading covers that workspace and global fragments. If omitted, the [session workspace](#session-workspace) is used, then the key's default. With neither, only global fragments are searched |
| `allWorkspaces` | boolean | Master key only. `true` reads every workspace. An API key that sends it gets a permission error |
| `agentId` | string | A name for keeping memories separate per agent. Reading returns fragments of that agent and of `default`. If omitted, it is `default` |
| `includePeerAgents` | boolean | Master key only. `true` also reads fragments of other `agentId` values. An API key that sends it gets a permission error |

- If you store with `workspace` and search without it, the fragment seems to have disappeared. Use the same value for both.
- An API key that uses an `agentId` other than `default` leaves a warning. Set `MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE=false` to allow it for the master key only.

## MCP tool: context

Call it when a session starts. It returns pinned memories (anchors), preferences, errors, procedures, decisions, and the summary of the last session, chosen to fit `tokenBudget`.

| Name | Type | Required | Description |
|-|-|-|-|
| workspace | string | - | Project name. It becomes the session workspace |
| structured | boolean | - | `true` returns the memories grouped by kind. The default, false, returns a list of fragments and `injectionText` |
| tokenBudget | number | - | Target number of tokens to receive. Default 2000 |
| view | string | - | `index` shows only the first sentence of each fragment, up to 60 characters, so more fragments fit in the same budget. Default `full` |
| types | string[] | - | Types to receive. Default preference, error, procedure, decision |
| sessionId | string | - | Also returns the working memory of this session |
| allWorkspaces, agentId, includePeerAgents | string, boolean | - | [Common arguments](#common-arguments) |
| includeKeyName | boolean | - | Adds `key_id` and the key's name `key_name` to each fragment. Does not apply to `structured=true` |

Response with `structured=true`:

```json
{
  "success": true,
  "anchors": { "permanent": [{ "id": "frag-a1", "content": "...", "type": "preference" }] },
  "core": { "preferences": [], "errors": [], "decisions": [], "procedures": [] },
  "learning": { "recent": [] },
  "working": { "current_session": [] },
  "rankedInjection": { "items": [{ "rank": 1, "id": "frag-a1", "anchor": true }, { "rank": 2, "id": "frag-b2", "score": 0.81 }] },
  "lessonIndex": [{ "id": "frag-c3", "cue": "when a deployment stops halfway", "reliability": 0.75, "n": 2 }],
  "budget": { "requested": 2000, "used": 1840, "exceededByGuaranteed": 0, "anchor": { "used": 620, "limit": 1000, "exceeded": false } },
  "injectionText": "...",
  "_meta": { "searchEventId": null, "hints": [], "serverTime": { "iso": "..." } }
}
```

Each text appears once, in one of the four sections. `rankedInjection.items` has only the rank and id. `injectionText` has only system notices.

Without `structured` you get a `fragments` list and `injectionText`. `injectionText` is text you can put into a prompt as it is. It is divided into `[ANCHOR MEMORY]`, `[CORE MEMORY]`, `[LEARNING MEMORY]`, `[WORKING MEMORY]`, `[LESSON INDEX]`, and `[SYSTEM HINT]`. Token counts and item counts per section are in `totalTokens`, `count`, `anchorTokens`, `coreTokens`, `learningTokens`, `wmTokens`, `anchorCount`, `learningCount`, and `wmCount`.

### Budget

Anchors and one item of each type are included even when they exceed the budget, so that essential memories are not dropped for length. The excess is in `budget.exceededByGuaranteed`. `budget.used` counts field names too when `structured=true`, and only the texts otherwise.

Anchors come every time, so they are counted separately.

| `budget.anchor` field | Description |
|-|-|
| `used` | Tokens of the anchors you received |
| `limit` | Recommended limit. `MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET` (default 1000) |
| `exceeded` | Whether the limit was exceeded |
| `demote_candidates` | When exceeded, ids of fragments that are good candidates to unpin. At most 5 |

### Lesson index

You also receive a list of lessons from past work. `[LESSON INDEX]` in `injectionText` has one line per lesson, `- [id] when to use it`, and the `lessonIndex` field has the same content (`id`, `cue`, `reliability`, `n`). If a line fits the current situation, open its text with `recall(ids=[...])`.

- The most reliable lessons come first. Lessons that failed several times or lost their evidence are left out.
- The maximum number of lines is `MEMENTO_LESSON_INDEX_LIMIT` (default 8). Fewer appear when little budget is left.
- Turn it off with `MEMENTO_LESSON_INDEX=off`. With `ab`, only some sessions see it so that you can compare the effect. `lessonIndexArm` (`on`, `off`) tells which group the session is in.

### Dates and sources in memory lines

Each memory line in `injectionText` ends with the date it was stored and its assertion status. Anchor and core lines also show the origin.

```
- Check staging before deploying (2026-09-30, observed, user_stated)
```

Dates are in UTC. Turn this off with `MEMENTO_CONTEXT_ANNOTATE=off`.

Fragments with trust tier 1 or lower do not enter the anchors or core. This keeps text from external documents from being used as instructions without a check. The tier is set by the [origin in remember](#origin-and-trust-tier).

### What was selected

| `_meta` field | Description |
|-|-|
| `anchorSelection` | How many anchors were chosen from the workspace and from global: `totalLimit`, `workspaceReserve`, `reserveApplied`, `candidates`, `selected`, `excluded`, `loadStatus`, `partial`. `selected.reservedWorkspace` is the number picked first for the workspace |
| `coreSelection` | Number of core fragments left out because of their trust tier: `partial`, `loadStatus.trust`, `excluded.lowTrust`, `excluded.missing` |
| `retention.mode` | Present only when automatic cleanup is off for this scope |

If `partial` is `true`, some lookups failed. Counts that could not be made are `null`. Core fragments whose tier could not be checked are left out and counted in the metric `memento_context_core_trust_excluded_total{reason}` (`low_trust`, `missing`, `lookup_failed`).

## MCP tool: recall

Finds stored memories. Call it first when you start a new topic, change a setting, or hit an error. Use `keywords` when you know the exact name and `text` for a question. If you have both, send both.

### What to find

| Name | Type | Required | Description |
|-|-|-|-|
| text | string | - | A question in natural language. Finds memories with a similar meaning |
| query | string | - | Alias of `text`. If both are sent, `text` is used |
| keywords | string[] | - | Keywords to find |
| ids | string[] | - | Ids of fragments to open. At most 20 at a time |
| topic | string | - | Only fragments of this topic |
| type | string | - | One of fact, decision, error, preference, procedure, relation, episode |
| slot | string | - | The slot name used in remember. Finds its current and past values |
| caseId | string | - | Only fragments of this case |
| phase | string | - | Stage of work (planning, debugging, verification, and so on) |
| resolutionStatus | string | - | open, resolved, abandoned |
| affect | string \| string[] | - | neutral, frustration, confidence, surprise, doubt, satisfaction |
| isAnchor | boolean | - | `true` for anchors only, `false` for everything else |
| minImportance | number | - | Only fragments with at least this importance (0 to 1) |
| depth | string | - | `high-level` searches decision and episode; `tool-level` searches procedure, error, and fact. The default `detail` searches every type |
| timeRange | object | - | `{from, to, basis}` in ISO 8601 or natural language. `basis` is `created` (default) for the time of storing or `event` for the time the event happened |
| asOf | string | - | Puts fragments close to this time (ISO 8601) first. Use `timeRange` to limit the period |
| threshold | number | - | Drops results with a similarity below this value (0 to 1). Keyword matches, which have no similarity, stay |
| includeSuperseded | boolean | - | Also searches closed fragments. Default false |
| intent | string | - | Kind of question. See [Kinds of questions](#kinds-of-questions) |
| contextText | string | - | Context of the current conversation. Raises the rank of related memories. Used when `ENABLE_SPREADING_ACTIVATION=true` |

- If you send only `keywords` without `text`, the server also searches by meaning. Memories with similar content are found even when their stored keywords differ. Turn the search by meaning off with `MEMENTO_KEYWORD_SEMANTIC_FALLBACK=false`.
- `ids` cannot be combined with other search conditions. Ids that could not be opened are in `missing_ids`.

### Where to search

| Name | Type | Required | Description |
|-|-|-|-|
| workspace | string | - | [Common arguments](#common-arguments) |
| workspaces | string[] | - | Other workspaces to search as well. At most 10. Their results are separate, in `other_workspaces` |
| searchOtherWorkspaces | boolean | - | `true` searches every other workspace this key can read |
| allWorkspaces, agentId, includePeerAgents | string, boolean | - | [Common arguments](#common-arguments) |
| excludeSeen | boolean | - | Whether to leave out fragments you already received from context in the same session. Default true |
| sessionId | string | - | The same session ID you passed to context. If omitted, the connected session is used |

Up to 5 fragments left out by `excludeSeen` are listed in `alreadySeen` with their id and first sentence. If you need the text again, open it with `recall(ids=[...])`.

### How much and in what form

| Name | Type | Required | Description |
|-|-|-|-|
| tokenBudget | number | - | Maximum tokens of text in one response. Default 1000 |
| pageSize | number | - | Number of items per response. Default 20, maximum 50 |
| limit | number | - | Alias of `pageSize`. If both are sent, `pageSize` is used |
| cursor | string | - | `nextCursor` of the previous response. Continues with the next results |
| order | string | - | `rank` (default) orders by relevance, `chronological` by when the events happened |
| fields | string[] | - | Names of the fields to receive. Only these fields are returned. See [Response fields](#response-fields) |
| format | string | - | `pack` returns text ready to put into a prompt. See [Answer pack](#answer-pack) |
| includeLinks | boolean | - | Adds linked fragments to the results and shows up to 3 links per fragment in `linked`. Default true |
| linkRelationType | string | - | Relation of the linked fragments to include: related, caused_by (cause), resolved_by (solution), part_of (group), contradicts (conflict) |
| includeHistory | boolean | - | Puts previous values right after a fragment whose value changed, with `state: "superseded"`. At most 5, outside the budget. Default false |
| includeContext | boolean | - | Adds the context at the time of storing (`context_summary`) and fragments stored just before and after (`nearby_context`). The top 3 also get `stitched_context` |
| includeKeywords | boolean | - | Adds the keywords of each fragment |
| includeKeyName | boolean | - | Adds the `key_id` and name `key_name` of the key that stored the fragment. Default false |
| caseMode | boolean | - | Returns similar past tasks instead of fragments. See [Case search](#case-search) |
| maxCases | number | - | Number of cases to receive. Default 5, maximum 10 |

- `tokenBudget` counts the text of linked fragments too. It does not count field names and the like, so the actual response is larger. Results that did not fit can be received with `nextCursor`.
- Even if memories change while you page through, fragments you already received do not come again.
- With `linkRelationType` you get only that relation. Without it, solutions come first, then causes, then related fragments that were linked by hand. Similar fragments the server linked automatically appear only when you ask for `related`.

### recall response

```json
{
  "success": true,
  "fragments": [
    {
      "id": "frag-abc123",
      "content": "Fixed the 502 by changing the nginx upstream port from 8080 to 15001",
      "type": "procedure",
      "topic": "nginx",
      "importance": 0.8,
      "similarity": 0.83,
      "created_at": "2026-04-20T09:12Z",
      "workspace": "my-project"
    }
  ],
  "count": 1,
  "totalCount": 4,
  "nextCursor": "eyJ...",
  "hasMore": true,
  "totalTokens": 31,
  "searchPath": "L1:3 → L2:4 → L3:6",
  "_meta": { "searchEventId": 1234, "hints": [], "evidence": { "status": "supported" }, "serverTime": { "iso": "..." } }
}
```

| Field | Description |
|-|-|
| `totalCount` | Number of results you can receive by paging to the end. A fragment that exceeds `tokenBudget` by itself is not counted |
| `nextCursor`, `hasMore` | Cursor for the next results and whether any are left. `null` and `false` at the end |
| `searchPath` | Which searches found how many items |
| `missing_ids` | Entries of `ids` that could not be opened |
| `alreadySeen` | Id and first sentence of fragments left out by `excludeSeen` |
| `other_workspaces` | Fragments found in other workspaces. At most 5 |

`other_workspaces` comes automatically when the current workspace does not have enough evidence. With `MEMENTO_RECALL_OTHER_WORKSPACES=off` it comes only when you send `workspaces` or `searchOtherWorkspaces`. A key with `allowed_workspaces` searches only within that list.

### Response fields

Without `fields`, the response is shortened. Empty values, `age_days`, `access_count`, and `confidence` are left out, times stop at the minute, and `importance` and `similarity` have two decimals. Fields you name in `fields` come in full.

Names you can use in `fields`:

| Group | Names |
|-|-|
| Basic | `id`, `content`, `type`, `topic`, `keywords`, `importance`, `workspace`, `case_id`, `context_summary`, `affect` |
| Time | `created_at`, `age_days`, `valid_to`, `mention_time`, `event_time`, `event_time_end`, `event_time_precision` |
| Usage | `access_count`, `ema_activation`, `confidence` |
| Key | `key_id`, `key_name` |
| Links | `linked`, `explanations`, `derived_from` |
| Origin and state | `origin`, `trust_tier`, `state`, `superseded_by`, `conflicts_with`, `support_state`, `support_reason` |

Some fields appear only in certain situations.

| Field | Meaning |
|-|-|
| `source: "linked"`, `linked_from` | Included because it is linked to a fragment the search found |
| `state: "conflict"`, `conflicts_with` | Another fragment disagrees and nobody has decided which is right. Up to 5 ids |
| `state: "superseded"`, `superseded_by` | A previous value included by `includeHistory` |
| `stale_warning` | An old memory. Check that it still holds |
| `workspace_warning` | A `fact` confirmed in another workspace |
| `device_warning` | A `fact` stored on another device |
| `pending_review`, `low_trust` | Waiting for an administrator's review. Visible only to the key that stored it |
| `review_rejected` | Rejected in review. Visible only with `includeSuperseded` |
| `support_state`, `support_reason`, `derived_from` | The source it was based on changed (`stale`) or was deleted (`revoked`). The reason is `parent_amended`, `parent_forgotten`, or `parent_rejected` |
| `lesson_outcome` | Results of applying the lesson: `helped`, `failed`, `not_applicable`, `n`, `reliability`, `state`. `state` is `recent_failure` if the last use failed |

`stitched_context` gathers fragments stored in the same session within 30 minutes before and after (`pre`, `post`) and fragments connected by cause and effect (`causal`). `delta_min` is the difference in minutes from the target fragment.

```json
{
  "stitched_context": {
    "target": { "id": "frag-abc", "created_at": "2026-08-25T14:02:00.000Z" },
    "pre":    [{ "id": "frag-pre",  "content": "...", "type": "error",     "created_at": "...", "delta_min": -4 }],
    "post":   [{ "id": "frag-post", "content": "...", "type": "procedure", "created_at": "...", "delta_min": 8 }],
    "causal": [{ "id": "frag-cause", "relation_type": "resolved_by", "direction": "out", "content": "..." }]
  }
}
```

`explanations` tells why a fragment was returned. With `MEMENTO_SYMBOLIC_EXPLAIN=true` you get up to 3 entries of `{code, detail, ruleVersion}`.

| code | Reason |
|-|-|
| `direct_keyword_match` | A keyword matched |
| `semantic_similarity` | The meaning is similar |
| `graph_neighbor_1hop` | It is linked to a fragment that was found |
| `temporal_proximity` | It is close in time |
| `case_cohort_member` | It belongs to the same case |
| `recent_activity_ema` | It was used often recently |

### Whether the evidence is enough

`_meta.evidence` tells whether you can rely on the results for your answer. `caseMode` does not have it.

| Field | Description |
|-|-|
| `status` | `supported` (enough), `partial` (only some), `conflicting` (memories disagree), `no_evidence` (none) |
| `weak_match` | `true` means what you are looking for is probably not stored. Read the text before using it |
| `coverage`, `uncovered_terms` | How many words of the question appear in the results, and the words that do not. If `partial`, search again with those words |
| `intent`, `intent_source` | Kind of question, and whether the server decided it (`auto`) or the caller set it (`explicit`) |
| `bundle` | Comes for questions about counts, order, or current values. See [Kinds of questions](#kinds-of-questions) |
| `digests` | Comes when the server has a prepared summary: `kind` (`topic_timeline`, `preference_profile`), `subject`, `item_count`, `updated_at`, `content`. Turn it off with `MEMENTO_DIGEST=off` |

`partial` means that at least half of the key words of the question are missing from the top 5 results, or that none of the top 5 was found by both the keyword search and the search by meaning.

### Kinds of questions

If you omit `intent` (`auto`), the server decides it from the words of the question. The kind changes the defaults of other arguments. Arguments you send yourself keep their value.

| intent | Example words | Changed default |
|-|-|-|
| `lookup` | Any other question | None |
| `aggregate` | "몇 번", "총", "how many" | `pageSize` of at least 30 |
| `temporal` | "언제", "순서", "before", "after" | `order: "chronological"` |
| `state` | "지금", "바뀌", "used to" | `includeHistory: true` |

For anything other than `lookup`, you get `_meta.evidence.bundle`. `rows` lists the results in order of events (`id`, `time`, `time_basis`, `precision`, `mentioned`, `state`, `conflicts_with`, `preview`), `distinct_count` counts identical texts once, and `duplicate_ids` are the repeated fragments. If `coverage` is `truncated`, there are results you have not received yet.

### Answer pack

With `format: "pack"` you get `pack` instead of `fragments`. Use it to put memories into another model's prompt. Delimiters are added and special characters are replaced so that the text is not read as instructions.

| Field | Description |
|-|-|
| `version`, `policy_id` | Format version (`v0`) and name of the introduction (`memento-pack-policy-v1`) |
| `text` | Text for the prompt. After the introduction, each fragment has `<<<MEMORY ...>>>`, its text, and `<<<END MEMORY>>>` |
| `items` | Attributes of the fragments in the order of `text`. The text itself is only in `text` |
| `groups` | Groups `{key, ids}`, by `case:<caseId>` or `topic:<topic>`. Not grouped with `order: "chronological"` |
| `partial` | `true` if origin or supersession could not be looked up and is missing |
| `estimatedTokens` | Tokens of the whole pack |

Attributes in `items`:

| Attribute | Description |
|-|-|
| `id`, `type`, `topic`, `case_id`, `source` | Values of the fragment |
| `date` | Day it was stored (UTC, `YYYY-MM-DD`) |
| `status` | `valid` or `superseded` |
| `mentioned`, `event` | The day it was said and when the event happened. A period is `start..end`. `null` if unknown |
| `assertion` | `observed`, `inferred`, `verified`, `rejected` |
| `origin` | Origin. Only with `MEMENTO_PROVENANCE=on` |
| `conflicts_with`, `superseded_by`, `supersedes` | Ids of related fragments. At most 5 |
| `truncated` | Whether the text was cut. Text is limited to 1000 characters and attributes to 120 |
| `stale_warning`, `workspace_warning`, `validation_warnings`, `review` | Only when they apply |

Fields added by `fields`, `includeKeywords`, or `includeContext`, and `linked`, are not in the pack. The introduction and attributes make the response larger than the default format when there are few results. It cannot be used with `caseMode`.

### Case search

With `caseMode=true` you get past tasks that solved similar problems, grouped by `caseId`. There are no `fragments` and no cursor.

```json
{
  "success": true,
  "caseMode": true,
  "cases": [{
    "case_id": "abc-123",
    "goal": "Fix nginx 502",
    "outcome": "Corrected the upstream port",
    "resolution_status": "resolved",
    "events": [
      {"event_type": "error_observed", "summary": "502 Bad Gateway"},
      {"event_type": "fix_attempted", "summary": "Edited nginx.conf"},
      {"event_type": "verification_passed", "summary": "Got 200 OK"}
    ],
    "fragment_count": 5,
    "relevance_score": 3
  }],
  "caseCount": 1
}
```

`fragment_count` counts only the fragments that match the search. Each case has at most 20 `events`, of these kinds:

| event_type | Meaning |
|-|-|
| `milestone_reached` | An important step was finished |
| `hypothesis_proposed` | A hypothesis was made |
| `hypothesis_rejected` | A hypothesis was dropped |
| `decision_committed` | A decision was made |
| `error_observed` | An error was seen |
| `fix_attempted` | A fix was tried |
| `verification_passed` | A check passed |
| `verification_failed` | A check failed |
| `case_closed` | The task ended |

## MCP tool: remember

Stores one fact. Call it as soon as a decision, the cause of an error, or a solution is confirmed. Store several facts separately. In one fragment, facts hide each other in search, and a change to one means rewriting them all.

| Name | Type | Required | Description |
|-|-|-|-|
| content | string | yes | What to remember. Up to 300 characters, or 1000 for an episode |
| topic | string | yes | Topic. Usually the project name |
| type | string | yes | fact, decision, error, preference, procedure, relation, episode |
| keywords | string[] | - | Words for searching. Words taken from the text are added after them, up to 10 in total |
| importance | number | - | Importance from 0 to 1. If omitted, the default for the type |
| workspace | string | - | [Common arguments](#common-arguments). An empty string stores it globally |
| slot | string | - | Name for a fact whose value changes (`subject.attribute`, at most 128 characters). Storing to the same slot again closes the previous value |
| supersedes | string[] | - | Ids of fragments this memory replaces. They are closed and their importance is halved |
| linkedTo | string[] | - | Ids of fragments to link |
| isAnchor | boolean | - | `true` pins it. Its importance does not decay, cleanup does not delete it, and context always includes it |
| origin | string | - | Where the memory came from. See [Origin and trust tier](#origin-and-trust-tier) |
| assertionStatus | string | - | observed (default), inferred (a guess), verified (checked), rejected (wrong) |
| caseId | string | - | A name that groups the steps of one task. If omitted, the session ID is used |
| goal | string | - | Goal of the task. For episode |
| outcome | string | - | Result of the task |
| phase | string | - | Stage of work (planning, debugging, verification, and so on) |
| resolutionStatus | string | - | open, resolved, abandoned |
| contextSummary | string | - | How this memory came about, in 1 or 2 sentences |
| affect | string | - | State at the time: neutral (default), frustration, confidence, surprise, doubt, satisfaction |
| mentionTime | string | - | When this was said or seen (ISO 8601). Use it when you copy an old conversation |
| eventTime | string | - | When the event happened. See [Event time](#event-time) |
| eventTimeEnd | string | - | End of an event that lasted (ISO 8601). This moment is not included |
| scope | string | - | `permanent` (default) or `session`. `session` is working memory kept for 24 hours and needs `sessionId` |
| sessionId | string | - | Session ID. Keeps fragments of the same session in order of time |
| source | string | - | Free text about the source, such as a tool name |
| agentId | string | - | [Common arguments](#common-arguments) |
| overflow | string | - | For text over the limit, `reject` (default) refuses it and `truncate` cuts it and stores the rest |
| idempotencyKey | string | - | [Sending the same request again](#sending-the-same-request-again) |
| dryRun | boolean | - | `true` shows the result without storing |

```json
{
  "success": true,
  "id": "frag-...",
  "keywords": ["nginx", "502"],
  "ttl_tier": "warm",
  "scope": "permanent",
  "conflicts": []
}
```

These fields appear when they apply. All of them are notices after storing, so do not store the same content again.

| Field | Meaning |
|-|-|
| `duplicate_of` | The same text already exists, so nothing new was stored. `id` is the existing fragment too |
| `slot_superseded` | The previous value of the slot was closed. This is the id of the closed fragment |
| `auto_case_id` | You sent no `caseId`, so the server attached it to an open error task of the same session |
| `validation_warnings` | Names of the rules it broke. See [Storing warnings](#storing-warnings) |
| `importance_capped` | Stored with lower importance. `{requested, stored, reason}`, where the reason is `type_limit` (limit for the type) or `short_content` (short text) |
| `content_truncated` | The text was cut by `overflow=truncate`. `{original_length, stored_length}` |
| `quota` | Little room is left before the limit. `{used, limit, remaining, scope, groupId?}` |
| `working_memory` | Where a `scope=session` memory went: `redis`, `postgres-fallback`, or `none` (not stored) |

- Hooks and scripts that cannot read a rejection and correct the call should use `overflow="truncate"`. Change the default with `MEMENTO_CONTENT_OVERFLOW`.
- Importance has a limit per type: 0.6 for error and procedure, 0.7 for fact, decision, relation, and episode, and 0.9 for preference. Text shorter than 20 characters gets 0.2. It rises again with use, so you do not need to correct it. Anchors have no limit.
- The storage tier (`ttl_tier`) is decided by the importance before the limit is applied. A fragment stored with 0.8 or more becomes `permanent` and is not deleted automatically.
- Whether a text already exists is judged within the workspace. With `MEMENTO_DEDUP_SCOPE=key` it is judged across the whole key. With `MEMENTO_REMEMBER_DUPLICATE_GUARD=true` the existing fragment is left untouched and you only get `existing: true` and `duplicate` (`same_scope`, `other_workspace`, `closed`, `unknown`). The metric `mcp_remember_duplicate_total{kind}` counts duplicates.
- If `working_memory` is `none`, the memory was not kept. Store it again with `scope=permanent`.
- How the workspace was chosen is recorded on the fragment as `workspace_source`: `explicit` (argument), `session` (session), `key_default` (key default), or `unscoped` (none).

Response with `dryRun=true`:

```json
{
  "dryRun": true,
  "simulated": {
    "fragment": { "content": "...", "type": "fact", "topic": "..." },
    "conflicts": [],
    "validation_warnings": [],
    "quota": { "limit": 5000, "current": 120, "remaining": 4880, "resetAt": null }
  }
}
```

`conflicts` lists existing fragments of the same topic with a similarity above 0.8. There are at most 10, each with `existing_id`, `existing_content` (first 100 characters), `similarity`, and `recommendation`.

### Origin and trust tier

`origin` says where a memory came from, and `trust_tier` says how far to trust it. The tier is the lower of what the origin and the key's permissions allow.

| origin | Meaning | Keys with `trusted_origin`, master key | Other keys |
|-|-|-|-|
| `user_stated` | The user said it | 3 | 2 |
| `agent_inferred` | The agent inferred it | 2 | 2 |
| `tool_output` | A tool returned it | 2 | 2 |
| `consolidation`, `import` | It was made by cleanup or imported | 2 | 2 |
| `external_content` | It came from outside, such as a web page | 1 | 1 |

If you omit `origin`, the tier is 2. Fragments with tier 1 or lower do not appear in the anchors or core of context. With `MEMENTO_PROVENANCE=off` the server ignores `origin`.

### Event time

`eventTime` accepts `2026`, `2026-03`, `2026-03-14`, an ISO time, or expressions such as `yesterday`, `3 days ago`, and `last week`. Relative expressions are counted from `mentionTime`, or from now if there is none.

If you omit `eventTime`, the server takes it from a date expression in the text. If there are several, it uses the first one that points to a day other than the reference time. It does not use forms such as `10/12`, where month and day cannot be told apart. Turn this off with `MEMENTO_EVENT_TIME_EXTRACT=off`.

The precision is kept in `event_time_precision` (`minute`, `day`, `week`, `month`, `year`). For `week` and wider, `event_time_end` holds the end. A value the server cannot read is dropped, and `validation_warnings` gets `mentionTimeInvalid`, `eventTimeInvalid`, or `eventTimeEndInvalid`.

### Storing warnings

| Warning | Meaning | When it blocks storing |
|-|-|-|
| `caseIdHasResolutionStatus` | You sent `caseId` without `resolutionStatus` | Hard gate keys |
| `fragmentHasWorkspace` | No workspace could be decided. Not shown if you sent an empty string to store globally | Hard gate keys with `MEMENTO_WORKSPACE_GATE=true` |
| `workspaceNotAllowed` | The workspace is not in the key's `allowed_workspaces` | Hard gate keys with `MEMENTO_WORKSPACE_GATE=true` |
| `sensitive.<rule>` | A value such as a password or key was masked before storing | Hard gate keys, or `MEMENTO_SENSITIVE_SCAN=reject`. Only for certain matches |
| `anchorPermissionRequired`, `anchorLimitExceeded`, `anchorLookupFailed` | You may not pin anchors or reached the limit. It was stored as a normal fragment | `MEMENTO_ANCHOR_PERMISSION=enforce` |
| `review.<reason>` | Waiting for an administrator's review. Until then only the key that stored it can see it | - |
| `contentTruncated` | The text was cut | - |
| `quotaNearLimit` | The fragment limit is near. `MEMENTO_QUOTA_WARN_RATIO` (default 0.1) | - |

The first two are checked only when `MEMENTO_SYMBOLIC_POLICY_RULES=true`. A hard gate key is one with `symbolic_hard_gate` turned on in its [key policy](#patch-v1internalmodelnothingkeysidpolicy). A blocked store returns `SYMBOLIC_POLICY_VIOLATION`.

Text shorter than 10 characters with fewer than 3 words, text that is only a URL, and a store without a workspace (`MEMENTO_MISSING_WORKSPACE=reject`, the default) are rejected with `INVALID_ARGUMENT`.

## MCP tool: batch_remember

Stores up to 200 fragments at once. Items with a problem are rejected and the rest are stored.

| Name | Type | Required | Description |
|-|-|-|-|
| fragments | object[] | yes | Fragments to store. At most 200 |
| workspace | string | - | Value for items without `workspace` |
| agentId | string | - | [Common arguments](#common-arguments) |
| overflow | string | - | Same as remember |
| async | boolean | - | `true` checks only the format, queues the items, and answers right away. Default false |
| stream | boolean | - | Kept for old clients. Has no effect |

Each item needs `content`, `topic`, and `type`. It can also have `importance`, `keywords`, `workspace`, `idempotencyKey`, `origin`, `mentionTime`, `eventTime`, and `eventTimeEnd`, with the same meaning as in remember.

```json
{
  "success": true,
  "inserted": 1,
  "skipped": 1,
  "results": [
    { "index": 0, "id": "frag-...", "success": true },
    { "index": 1, "id": null, "success": false, "error": "Content too short: length < 10 and word count < 3", "problems": [{ "param": "content", "rule": "content_too_short" }] }
  ]
}
```

`results` is in the order you sent. Warnings are in the item's `validation_warnings`. Cut texts show in `content_truncated` and in the total `truncated_count`. `quota` is added when the limit is near.

| Item error | Reason |
|-|-|
| `content is required`, `type is required` | A required value is missing |
| `content length N exceeds max 4000` | The text is longer than 4000 characters |
| `content length N exceeds the stored limit 300` | Over the storing limit. 1000 characters for an episode |
| `Content too short: length < 10 and word count < 3` | The text is too short |
| `Content is URL-only without context` | The text is only a URL |
| `fragment_limit_exceeded` | The fragment limit was reached. `fragment_limit`, `current_count`, `quota_scope`, and `rejected_by_quota` are added at the top level |
| `policy_violation: <rule>` | A policy of a hard gate key blocked it |

Response with `async=true`:

```json
{
  "async": true,
  "accepted": 5,
  "rejected": [{ "index": 3, "error": "Content too short: length < 10 and word count < 3" }],
  "jobId": "brw-3f2b8c1e-..."
}
```

Call `batch_status` with `jobId` to see whether storing has finished. If no item was accepted, `jobId` is `null`. If Redis is off, the items are stored right away even with `async`.

## MCP tool: batch_status

Checks whether a store requested with `batch_remember(async=true)` has finished.

| Name | Type | Required | Description |
|-|-|-|-|
| jobId | string | yes | The `jobId` returned by `batch_remember` |

```json
{
  "success": true,
  "jobId": "brw-3f2b8c1e-...",
  "status": { "state": "completed", "accepted": "5", "inserted": "5", "skipped": "0", "ts": "1750000012345" }
}
```

| `status` field | Description |
|-|-|
| `state` | `queued`, `processing`, `completed`, `dead` (failed after three tries) |
| `accepted` | Number of fragments requested |
| `inserted`, `skipped` | Number stored and number skipped |
| `error` | Last error |
| `ts` | Time of the last change (epoch ms) |

All values are strings. `status` is `null` for a missing or old `jobId`, for a job made by another key, and on a server with Redis off.

## MCP tool: amend

Changes a stored memory. Call it when a fact changes or an error is solved. The id and links stay, and only the fields you send change.

| Name | Type | Required | Description |
|-|-|-|-|
| id | string | yes | Fragment to change |
| content | string | - | New text. Same length limit as remember |
| topic | string | - | New topic |
| keywords | string[] | - | New keyword list. Replaces the whole list |
| type | string | - | fact, decision, error, preference, procedure, relation |
| importance | number | - | New importance (0 to 1) |
| isAnchor | boolean | - | Pins or unpins it as an anchor |
| assertionStatus | string | - | observed, inferred, verified, rejected |
| resolutionStatus | string | - | open, resolved, abandoned |
| outcome | string | - | How it was solved, or the result |
| phase | string | - | Stage of work |
| mentionTime | string | - | Same as remember |
| eventTime | string | - | Same as remember, but not taken from the text automatically |
| eventTimeEnd | string | - | Accepted only together with `eventTime` |
| supersedes | boolean | - | Has no effect. To replace another fragment, use `supersedes` in remember |
| overflow | string | - | Same as remember |
| agentId | string | - | [Common arguments](#common-arguments) |
| idempotencyKey | string | - | [Sending the same request again](#sending-the-same-request-again) |
| dryRun | boolean | - | `true` changes nothing and shows the result in `simulated.would_be_fragment` |

```json
{ "success": true, "updated": true, "fragment": { "id": "frag-...", "content": "...", "resolution_status": "resolved" } }
```

If it could not be changed, you get `updated: false` and a `code`.

| code | Meaning |
|-|-|
| `fragment_not_found` | The fragment does not exist or you cannot read it |
| `not_owner` | It belongs to another key and you do not have the `amend` permission |
| `fragment_expired` | It is already closed. The time is in `validTo` |
| `duplicate` | The new text equals another fragment. That fragment is `existingId`; `merged: true` if they were merged |
| `revision_conflict` | Another request changed it first. Read it again and resend |

- The previous content is available from `fragment_history`. Previous values of the anchor flag and `assertionStatus` are not kept.
- When you change the text, lessons and split fragments that came from it are marked `stale`. When you change `assertionStatus` to `rejected`, they are marked `revoked`. Both drop out of context. `derived_marked` is the number marked.
- `validation_warnings` lists only warnings caused by the fields you changed.
- If a fragment has a `caseId`, changing it to `verified` or `rejected` records the check in the case, and changing it to `resolved` records that the case ended.

## MCP tool: forget

Deletes a memory. Call it when the user asks you to forget something or when it should not have been stored. Do not delete solved errors; close them with `amend`. Send either `id` or `topic`.

| Name | Type | Required | Description |
|-|-|-|-|
| id | string | - | Fragment to delete |
| fragment_id, fragmentId | string | - | Aliases of `id`. If both are sent, `id` is used |
| topic | string | - | Deletes fragments of this topic, up to 200 at a time |
| workspace | string | - | Workspace for deleting by `topic`. If omitted, the session workspace, the key default, then global |
| force | boolean | - | `true` also deletes `permanent` fragments. Default false |
| agentId | string | - | [Common arguments](#common-arguments) |
| dryRun | boolean | - | `true` deletes nothing and shows what would be deleted |

```json
{ "success": true, "deleted": 1, "protected": 0, "purged": { "case_summaries": 2, "audit_fragments": 1, "digests": 0, "derived_revoked": 0 } }
```

| Situation | Response |
|-|-|
| A `permanent` fragment without `force` | `deleted: 0`, `protected: 1`, `reason` |
| Already deleted, missing, or not readable | `deleted: 0`, `protected: 0` |
| You can read it through a group but do not have the `forget` permission | `deleted: 0` and `error`. `isError` is `true` |

- `permanent` fragments are preferences, fragments stored with importance 0.8 or more, and fragments promoted during cleanup. A fragment is promoted when it has 5 or more links, or when it passed the quality check and has importance 0.8 or more. Check `ttl_tier` in the remember response or a dry run. An anchor is protected only when its tier is `permanent`.
- Deleting by `topic` removes 200 deletable fragments first. Call it again if some remain. `protected` counts the `permanent` fragments kept and the fragments of other keys.
- Records that copied the deleted content are cleaned up too, and `purged` gives the counts. Case summaries (`case_summaries`) are replaced with `[삭제됨]`, and conflict records (`audit_fragments`) and digests (`digests`) are deleted. With `MEMENTO_FORGET_CASCADE=off` this is skipped.
- Lessons and split fragments that came from the deleted fragment are not deleted. They are marked `revoked` (`derived_revoked`) and no longer appear in context.

The dry run response depends on what you send.

| You send | `simulated` |
|-|-|
| `id` | `fragment`, `linked_count`, `would_delete`, `reason` |
| `topic` | `topic`, `would_delete`, `protected`, `linked_count`, `fragment_ids`, `purged` |
| Both | The result for `id`, and `topic_targets` with the result for `topic` without that fragment |
| Neither | `null` and `error: "id or topic is required"` |

## MCP tool: link

Records how two fragments are related. When you link memories that belong together, such as an error and its solution, recall shows them together.

| Name | Type | Required | Description |
|-|-|-|-|
| fromId | string | yes | Starting fragment |
| toId | string | yes | Target fragment |
| relationType | string | - | Relation. Default `related` |
| weight | number | - | Strength of the relation, 0 to 1. Default 1 |
| workspace | string | - | When linking a fragment of a group member who shares only some workspaces, send that workspace |
| agentId | string | - | [Common arguments](#common-arguments) |
| dryRun | boolean | - | `true` links nothing and shows the result in `simulated` (`fromId`, `toId`, `relationType`, `would_link`, `ownership_ok`) |

| relationType | From → to |
|-|-|
| `related` | Two related fragments |
| `caused_by` | Cause → effect |
| `resolved_by` | Error → solution |
| `part_of` | Part → group |
| `contradicts` | Two fragments that disagree |

```json
{ "success": true, "linked": true, "relationType": "resolved_by" }
```

- If a more specific relation already exists, it is kept. `relationType` shows the actual relation and `requestedRelationType` the one you sent.
- Linking with `resolved_by` lowers the importance of the error fragment to 0.5 if it was higher, so that solved errors do not keep coming first.

## MCP tool: unlink

Removes a wrong link. The fragments and other links do not change, and you can link them again with `link`.

| Name | Type | Required | Description |
|-|-|-|-|
| fromId | string | yes | Starting fragment |
| toId | string | yes | Target fragment |
| relationType | string | yes | Relation to remove. The five of link plus `superseded_by`, `co_retrieved`, and `temporal`. It must match the current relation |
| workspace | string | - | Same as link |
| agentId | string | - | [Common arguments](#common-arguments) |
| dryRun | boolean | - | `true` removes nothing and shows the result in `simulated` (`would_unlink`, `reason`) |

| Situation | Response |
|-|-|
| Removed | `{success: true, unlinked: true, relationType}` |
| No link | `{success: true, unlinked: false, reason: "not_found"}` |
| Different relation | `{success: true, unlinked: false, reason: "relation_mismatch", currentRelationType}` |
| A fragment is missing or not visible | `{success: false, unlinked: false, error}` |
| It belongs to another key and you do not have the `link` permission | `{success: false, unlinked: false, code: "not_owner", error}` |
| The relation cannot be removed | `{success: false, unlinked: false, code: "relation_protected", error}` |
| No such relation name | `{success: false, unlinked: false, code: "invalid_relation", error}` |

`contradicts` goes away only when the conflict is resolved. `superseded_by` of a closed fragment is its replacement history and cannot be removed. The server does not automatically recreate a link you removed.

## MCP tool: reflect

Stores what you learned when a task or session ends. Each item becomes one fragment, so write one fact per item. Send at least one of `summary` and `sessionId`.

| Name | Type | Required | Description |
|-|-|-|-|
| summary | string \| string[] | - | Facts learned in this session. Send them as an array |
| decisions | string[] | - | Decisions |
| errors_resolved | string[] | - | Solved errors. Write them as `cause: X → fix: Y` |
| new_procedures | string[] | - | New procedures |
| open_questions | string[] | - | Open questions |
| narrative_summary | string | - | The whole session in 3 to 5 sentences. Stored as an episode. If omitted, it is made from `summary` |
| lessons | (object \| "NO_ENTRY")[] | - | Lessons useful for other work. At most 20. See [Lessons](#lessons) |
| lessons_applied | object[] | - | Lessons you tried this time and how they went. At most 20. See [Lessons](#lessons) |
| task_effectiveness | object | - | Result of the task. See [Task result](#task-result) |
| sessionId | string | - | Also stores the working memory of this session. Content already stored is not stored again |
| workspace | string | - | [Common arguments](#common-arguments) |
| caseId | string | - | Case to attach the fragments to. If the session already has a case, that one is used |
| agentId | string | - | [Common arguments](#common-arguments) |
| overflow | string | - | Same as remember |
| idempotencyKey | string | - | [Sending the same request again](#sending-the-same-request-again) |

```json
{
  "success": true,
  "count": 5,
  "fragments": [{ "id": "frag-...", "content": "...", "type": "fact", "keywords": ["..."] }],
  "breakdown": { "summary": 2, "decisions": 1, "errors": 0, "procedures": 1, "questions": 1, "episode": 1, "lessons": 1, "lessons_no_entry": 0, "lessons_rejected": 0 },
  "groups": [{ "workspace": "memento-mcp", "topic": "session_reflect", "caseId": "debug-recall-2026-08-16", "fragmentIds": ["frag-...", "frag-..."] }],
  "_meta": { "searchEventId": null, "hints": [], "link_suggestions": [], "serverTime": { "iso": "..." } }
}
```

- `breakdown` is the number stored per kind. `episode` and the `lessons` entries appear only when you sent those items.
- With `sessionId`, memories with different workspaces, cases, or topics are stored separately, and `groups` has the result per group.
- An error taken from the session is stored as `resolved` only if its text starts with `[해결됨]`, and as `open` otherwise.
- If a session ends without `reflect`, the server summarizes it automatically. The result is stored under the session's key, in the session's workspace if it used only one. Sessions of keys without write permission are not summarized.

### Lessons

An item of `lessons` is `{cue, lesson, evidence, confidence, evidenceIds}`. If `cue`, `lesson`, or `evidence` is empty, it is not stored and counts in `lessons_rejected`. If there is no lesson to keep, send `"NO_ENTRY"`.

| Field | Description |
|-|-|
| `cue` | When to use it. At most 300 characters |
| `lesson` | What to do then. Write it so that someone can try it and check the result |
| `evidence` | What you observed that supports it |
| `confidence` | `high`, `medium` (default), `low`. Importance is 0.8, 0.7, and 0.6, and `low` is stored as a guess (`inferred`) |
| `evidenceIds` | Ids of supporting fragments. At most 10. If one is deleted the lesson becomes `revoked`, and if one is changed it becomes `stale`; both drop out of context |

A lesson is stored as a procedure fragment and is found later when you describe a similar situation with `recall(text=...)`.

In `lessons_applied`, send how a lesson went as `{id, outcome}`.

| outcome | Meaning |
|-|-|
| `helped` | Following it solved the problem |
| `failed` | Following it did not solve the problem |
| `not_applicable` | The situation was different, so it was not used |

These results change the lesson's `reliability`. A lesson with more `failed` than `helped` drops out of context. A lesson with fewer than 3 `helped` drops out only if it failed in at least two different sessions. Sending the same lesson again in the same session replaces the earlier result. `lessons_applied` and `lessons_applied_ignored` in `breakdown` count the accepted and ignored entries.

### Task result

Fields of `task_effectiveness`:

| Name | Type | Description |
|-|-|-|
| outcome | string | `completed` (all done), `partial`, `blocked` (stopped by something external), `abandoned`, `unknown` |
| evaluator | string | Who judged it: `agent` (default), `automatic` (tests or builds), `human` (the user) |
| evidence | string | Basis of the judgment. Stored up to 1000 characters |
| unmet_requirements | string[] | What was not finished. Stored up to 20 items of 200 characters each |
| overall_success | boolean | If omitted, `true` when `outcome` is `completed` |
| tool_highlights | string[] | Tools that helped |
| tool_pain_points | string[] | Tools that were hard to use |

The collected results are in `evaluation` of `memory_stats`.

### Link suggestions

`_meta.link_suggestions` lists pairs of fragments that may belong together but that the server was not sure about. Read both and use `link` only for the right ones.

| Field | Description |
|-|-|
| `fromId`, `toId`, `relationType` | The candidate |
| `reason` | Why it was not linked automatically (`schema_fit_failed`) |
| `meta.score` | How much the keywords overlap (0 to 1). Not a probability |
| `meta.margin` | Distance to the next candidate. `null` if there is only one |
| `meta.signals`, `meta.scoreVersion` | Values used for the score and version of the calculation |
| `meta.relationHint` | Present for pairs of an error and a decision. Pass it to `link` as it is to link the error to its solution |

Each group has up to `MEMENTO_LINK_SUGGEST_MAX` (default 3) suggestions, and `_meta.link_suggestions_omitted` is the number left out. Pairs with an overlap below `MEMENTO_LINK_SUGGEST_MIN_OVERLAP` (default 0.4) are not suggested.

## MCP tool: tool_feedback

Tells the server whether a tool's result was useful. Call it after using recall results, and it affects the ranking of later searches.

| Name | Type | Required | Description |
|-|-|-|-|
| tool_name | string | yes | Tool to rate |
| relevant | boolean | yes | Whether the result was about what you were looking for |
| sufficient | boolean | yes | Whether it was enough to finish the work |
| search_event_id | integer \| string | - | `_meta.searchEventId` of the recall response |
| searchEventId | integer \| string | - | Alias of `search_event_id`. If both are sent, `search_event_id` is used |
| fragment_ids | string[] | - | Fragments to rate. Their rank rises or falls with `relevant` |
| fragment_judgments | object[] | - | Rates each fragment separately. `{id, relevant}`, at most 50. Use it instead of `fragment_ids` |
| irrelevance_reason | string | - | Reason for `relevant=false` |
| insufficiency_reason | string | - | Reason for `relevant=true`, `sufficient=false` |
| suggestion | string | - | What to improve. Stored up to 100 characters |
| context | string | - | What the situation was. Stored up to 50 characters |
| session_id | string | - | Session ID |
| trigger_type | string | - | `voluntary` (default) or `sampled` (when answering the server's request) |
| idempotencyKey | string | - | [Sending the same request again](#sending-the-same-request-again) |

| `irrelevance_reason` | Meaning |
|-|-|
| `not_stored` | It was never stored |
| `search_miss` | It was stored but not found |
| `scope_leak` | A memory of another project came up |
| `topic_mismatch` | Another topic came up |
| `not_needed` | The work did not need a memory. Does not lower the fragments' rank |
| `other` | Anything else |

| `insufficiency_reason` | Meaning |
|-|-|
| `missing_detail` | What you needed was not there |
| `outdated` | It no longer matched |
| `truncated` | The text was cut |
| `too_few` | Only some of it came up |
| `other` | Anything else |

```json
{ "success": true, "id": 812, "tool_name": "recall", "relevant": true, "sufficient": true, "fragments_judged": 2 }
```

- If you left out the reason, send the feedback again with the same `search_event_id` and the reason. It is added to the earlier feedback and you get `reason_added`.
- If you send `search_event_id` with `fragment_judgments`, only fragments from that search are accepted. `fragments_ignored` is the number not accepted.

## MCP tool: graph_explore

Follows causes and solutions starting from an error fragment. It covers fragments linked directly with `caused_by` and `resolved_by`.

| Name | Type | Required | Description |
|-|-|-|-|
| startId | string | yes | Fragment to start from. Usually an error |
| workspace, allWorkspaces, agentId, includePeerAgents | string, boolean | - | [Common arguments](#common-arguments) |

```json
{
  "success": true,
  "startId": "frag-err",
  "nodes": [{ "id": "frag-err", "type": "error", "content": "..." }, { "id": "frag-fix", "type": "procedure", "content": "..." }],
  "edges": [{ "from": "frag-err", "to": "frag-fix", "relation_type": "resolved_by" }],
  "count": 2
}
```

A missing or invisible fragment returns `Fragment not found or no permission`. If you stored the fragment with `workspace`, send the same value here.

## MCP tool: fragment_history

Shows what a fragment said before it was changed and which fragments replaced it.

| Name | Type | Required | Description |
|-|-|-|-|
| id | string | yes | Fragment to look up |
| workspace, allWorkspaces, agentId, includePeerAgents | string, boolean | - | [Common arguments](#common-arguments) |

```json
{
  "success": true,
  "current": { "id": "frag-abc", "content": "..." },
  "versions": [
    { "fragment_id": "frag-abc", "content": "...", "topic": "...", "keywords": [], "type": "fact", "importance": 0.6, "amended_by": "default", "amended_at": "...", "agent_id": "default", "workspace": "my-project" }
  ],
  "superseded_by_chain": [{ "to_id": "frag-def", "content": "...", "created_at": "...", "valid_from": "..." }]
}
```

## MCP tool: reconstruct_history

Shows how one task went, in order of time. Send either `caseId` or `entity`.

| Name | Type | Required | Description |
|-|-|-|-|
| caseId | string | - | Case to show |
| entity | string | - | Finds it by topic instead of `caseId`. A partial match is enough |
| timeRange | object | - | `{from, to}` in ISO 8601 |
| query | string | - | Only fragments that contain this word |
| limit | number | - | Default 100, maximum 500 |
| workspace, allWorkspaces, agentId, includePeerAgents | string, boolean | - | [Common arguments](#common-arguments) |

| Response field | Description |
|-|-|
| `ordered_timeline` | Fragments in order of time. `agent_id` tells who stored each one |
| `causal_chains` | Fragments connected by cause and solution |
| `unresolved_branches` | Branches not solved yet |
| `supporting_fragments` | Fragments used as evidence |
| `case_events`, `event_dag` | Events of the case and the order between them |
| `summary` | Summary |

## MCP tool: search_traces

Finds fragments that contain the exact characters. Use it for a fragment recall does not find, or to see every fragment of a case or session.

| Name | Type | Required | Description |
|-|-|-|-|
| keyword | string | - | Characters in the text |
| event_type, eventType | string | - | Fragment type (fact, error, decision, and so on) |
| entity_key, entityKey | string | - | Topic. A partial match is enough |
| case_id, caseId | string | - | Case |
| session_id, sessionId | string | - | Session |
| time_range | object | - | `{from, to}` in ISO 8601 |
| limit | number | - | Default 20, maximum 100 |
| workspace, allWorkspaces, agentId, includePeerAgents | string, boolean | - | [Common arguments](#common-arguments) |

The response is `{ "success": true, "traces": [...], "count": 3 }`.

## MCP tool: slot_list

Lists the values stored with `remember(slot=...)`. Read the content with `recall(slot=...)` or `fragment_history(id=currentId)`.

| Name | Type | Required | Description |
|-|-|-|-|
| prefix | string | - | Only slots that start with these characters. Case does not matter |
| workspace | string | - | [Common arguments](#common-arguments) |
| agentId | string | - | [Common arguments](#common-arguments) |
| limit | integer | - | Default 100, maximum 500 |
| cursor | string | - | `nextCursor` of the previous response |

The response is `{ success, slots, nextCursor }`. `nextCursor` is `null` at the end. Each key, workspace, and `agentId` has its own slots.

| Field | Description |
|-|-|
| `slot` | Name |
| `keyId`, `workspace`, `agentId` | Where it is stored |
| `currentId`, `currentAt` | Fragment of the current value and when it was stored. `null` if there is no current value |
| `updatedAt` | When it was last stored |
| `openCount` | Number of open values. Usually 1 |
| `pastCount` | Number of past values |
| `split` | `true` if the same name exists separately in several places |

## MCP tool: get_skill_guide

Teaches an agent how to use the memory tools. Call it when the platform has no instructions of its own for them.

| Name | Type | Required | Description |
|-|-|-|-|
| section | string | - | Returns only this part |

`section` is one of overview, lifecycle, keywords, search, episode, multiplatform, collaboration, codex, tools, importance, experiential, cbr, triggers, workspace, antipatterns.

The response is `{ success, content, section, mode }`. If you omit `section`, you get the whole guide. If the session has a [mode preset](#mode-preset), you get the guide for that preset instead.

## MCP tool: session_rotate

Issues a new session ID. Use it when a session ID has leaked.

| Name | Type | Required | Description |
|-|-|-|-|
| reason | string | - | Reason for the audit log. At most 256 characters. Default `user_request` |

```json
{ "success": true, "newSessionId": "ffeedd22-...", "expiresAt": 1776774896789, "rotatedAt": 1776771296789 }
```

The key's permissions and groups are read again. The workspace and mode carry over.

## MCP tool: memory_stats

Shows statistics for the whole store. The numbers combine the memories of every key, so only the master key can call it. It takes no arguments.

`stats` in the response has fragment counts per tier (`permanent`, `hot`, `warm`, `cold`) and per type, and also:

| Field | Content |
|-|-|
| `searchLatencyMs` | Time taken by searches |
| `searchObservability` | Search records of the last 30 days |
| `evaluation` | Search quality and task results |
| `workspaces` | Distribution over workspaces |

Fields of `stats.evaluation`. Rates are `null` when there is no data.

| Field | Description |
|-|-|
| `rolling_session_relevance_rate` | Share rated relevant over the last 100 sessions |
| `rolling_precision_at_5` | Same value as above. It will be removed |
| `deprecated_metrics` | Names that will be removed and their new names |
| `sufficient_rate` | Share rated sufficient |
| `sample_sessions` | Number of sessions behind the rates |
| `task_success_rate` | Share of tasks that succeeded in the last 30 days |
| `task_sessions` | Number of task results reported in the last 30 days |
| `task_completed_rate` | Share of `completed` among tasks that reported `outcome` |
| `task_outcome_reported` | Number of tasks that reported `outcome` |
| `task_outcome_counts` | Count per `outcome`. Tasks that did not report one are `unreported` |
| `irrelevance_breakdown` | Count per reason for irrelevant results: `total_irrelevant`, `reported`, `counts` |

In `irrelevance_breakdown.counts`, many `not_stored` means things are not being stored, many `search_miss` means the search does not find them, and many `scope_leak` means workspaces are getting mixed.

Fields of `stats.workspaces`:

| Field | Description |
|-|-|
| `distribution.top` | Workspaces with the most fragments: `workspace`, `count`, `anchors`, `anchor_tokens` |
| `distribution.null_count` | Fragments without a workspace |
| `distribution.null_anchors`, `distribution.null_anchor_tokens` | Number and tokens of anchors without a workspace |
| `distribution.distinct_count` | Number of workspaces |
| `key_fill_rate` | Share of fragments with a workspace, per key: `key_id`, `key_name`, `total`, `with_workspace`, `fill_rate` |
| `session_fragment_distribution` | Fragments stored per session in the last 30 days: `p50`, `p90`, `max`, `sample_sessions` |

## MCP tool: memory_consolidate

Cleans up memories. It moves old fragments to lower tiers, deletes expired ones, and merges duplicates. The server does the same every 8 hours by default, so call it only when you need a cleanup right away. Master key only.

| Name | Type | Required | Description |
|-|-|-|-|
| stream | boolean | - | Kept for old clients. Has no effect |

The response has the number changed at each stage, and `cycleId`, `stages` (`name`, `durationMs`, `affected`, `status`), `queued`, and `queueWaitMs`. If the result is wrong, [undo it](#review-and-cleanup) with `cycleId`.

It takes longer with more fragments. If a cleanup is already running, it waits for that one to finish. When merging duplicates, it does not merge if the fragment to be dropped has a name or number that the other one lacks.

## MCP tool: check_update

Checks for a new version. Master key only.

| Name | Type | Required | Description |
|-|-|-|-|
| force | boolean | - | `true` checks again instead of using the saved result. Default false |

```json
{
  "currentVersion": "11.0.0",
  "latestVersion": "11.0.1",
  "updateAvailable": true,
  "changes": [{ "sha": "abc1234", "message": "..." }],
  "installType": "git",
  "updateCommand": "...",
  "fromCache": false
}
```

`installType` is one of `git`, `npm-local`, `npm-global`, `docker`, `unknown`.

## MCP tool: apply_update

Installs a new version, one step at a time. Call `check_update` first. Master key only.

| Name | Type | Required | Description |
|-|-|-|-|
| step | string | yes | `fetch` (download), `install` (dependencies), `migrate` (database migration) |
| dryRun | boolean | - | Default `true`, which only shows the commands. Send `false` to run them |

Back up the database before `migrate`. The order and how to go back are in the [upgrade notes](operations/upgrade-notes.en.md).

## Prompts

Get these with `prompts/list` and `prompts/get`.

| Name | Argument | Content |
|-|-|-|
| `analyze-session` | `focus` (optional) | Finds decisions, errors, and procedures worth storing in the current conversation |
| `retrieve-relevant-memory` | `topic` (required) | Finds memories about a topic by keyword and by meaning |
| `onboarding` | - | Explains when and how to use the memory tools |

## Resources

Get these with `resources/list` and `resources/read`.

| URI | Content |
|-|-|
| `memory://stats` | Number of fragments this key and workspace can see, per type and tier |
| `memory://topics` | List of topics in the same scope |
| `memory://config` | Search weights and retention rules |
| `memory://active-session` | Tools called in this session. Needs Redis |

`memory://stats` and `memory://topics` count only open fragments of the `default` agent.

## Usage example

A request that searches for memories after connecting:

```bash
curl -X POST http://localhost:57332/mcp \
  -H "Authorization: Bearer $MEMENTO_ACCESS_KEY" \
  -H "MCP-Session-Id: $SESSION_ID" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0", "id": 1, "method": "tools/call",
    "params": {
      "name": "recall",
      "arguments": { "keywords": ["nginx", "502"], "fields": ["id", "content", "importance", "type"], "workspace": "my-project" }
    }
  }'
```

The tool's result is a JSON string in `result.content[0].text`.

A session usually goes like this.

1. At the start, get the important memories with `context(structured=true, workspace=...)`.
2. When a new topic comes up, search with `recall`. If you used what you found, send `tool_feedback`.
3. When a decision, the cause of an error, or a procedure is confirmed, store it with `remember`.
4. When an error is solved, close its fragment with `amend(resolutionStatus="resolved", outcome="how it was solved")`.
5. At the end, store what is left with `reflect`.

## OAuth 2.0

MCP clients that sign in through a browser use this. It is the Authorization Code flow with PKCE. Clients register with RFC 7591 dynamic registration or a Client ID Metadata Document.

1. The client reads the addresses from `/.well-known/oauth-authorization-server`.
2. It registers itself with `POST /register`. With a Client ID Metadata Document, this step is skipped.
3. It sends the user's browser to `GET /authorize`. When the user allows access, it receives a `code`.
4. It exchanges the `code` for an access token with `POST /token`.

### GET /.well-known/oauth-authorization-server

```json
{
  "issuer": "https://{domain}",
  "authorization_endpoint": "https://{domain}/authorize",
  "token_endpoint": "https://{domain}/token",
  "registration_endpoint": "https://{domain}/register",
  "client_id_metadata_document_supported": true,
  "response_types_supported": ["code"],
  "grant_types_supported": ["authorization_code", "refresh_token"],
  "code_challenge_methods_supported": ["S256"],
  "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
  "scopes_supported": ["mcp"],
  "service_documentation": "https://{domain}/docs"
}
```

### POST /register

```json
{
  "client_name": "Claude",
  "redirect_uris": ["https://claude.ai/api/mcp/auth_callback"]
}
```

Response 201:

```json
{
  "client_id": "mmcp_...",
  "client_name": "Claude",
  "redirect_uris": ["https://claude.ai/api/mcp/auth_callback"],
  "grant_types": ["authorization_code"],
  "token_endpoint_auth_method": "none"
}
```

If you send `Authorization: Bearer <API key>` with it, the client is bound to that key. Tokens issued to this client use that key's memories. `client_id` becomes `<name>_<first 8 characters of the key ID>` and `token_endpoint_auth_method` becomes `client_secret_post`.

Without `redirect_uris` you get 400 `invalid_client_metadata`.

### GET /authorize

The query parameters are `response_type=code`, `client_id`, `redirect_uri`, `code_challenge`, `code_challenge_method=S256`, and `state` (optional).

When the user agrees, the `code` is passed to `redirect_uri`. The consent page is skipped if `redirect_uri` is localhost or listed in `OAUTH_TRUSTED_ORIGINS` or `OAUTH_ALLOWED_REDIRECT_URIS`. A client bound to an API key always asks for consent.

An unregistered `client_id` is registered automatically only if its `redirect_uri` is on the allow list or `MCP_ALLOW_AUTO_DCR_REGISTER=true`. Sending the master key or an API key as `client_id` returns `invalid_client`. Send a key as `client_secret`.

If `client_id` is an https URL with a path, the server uses the JSON document at that URL (Client ID Metadata Document) as the registration.

- `client_id` in the document must equal the URL.
- The server connects only to https addresses that resolve to public IPs. It does not follow redirects and reads at most 64KB within 5 seconds.
- The document is cached for its `Cache-Control: max-age` (5 minutes to 24 hours, default 1 hour).
- If you need a token for a particular API key, send that key to `/token` as `client_secret`.

### POST /authorize

This is the form sent by the consent page. It sends `decision` (`allow` or `deny`) together with the parameters of `GET /authorize`.

| Result | Where the browser goes |
|-|-|
| Allowed | `redirect_uri?code=<code>&state=<state>` |
| Denied | `redirect_uri?error=access_denied&error_description=User%20denied%20access&state=<state>` |
| `redirect_uri` is missing or not registered | Nowhere; 400 JSON. With `MEMENTO_OAUTH_REDIRECT_CHECK=warn`, it goes to an unregistered address too and only logs a warning |

### POST /token

It accepts the `authorization_code` exchange and the `refresh_token` refresh as `application/x-www-form-urlencoded` or `application/json`.

- Exchanging a code needs `client_id` and the PKCE `code_verifier`. Without `client_id` you get 400 `invalid_request` and the code stays valid.
- A client bound to an API key must send the same key as `client_secret` or as the password of `Authorization: Basic`. Otherwise you get 401 `invalid_client`.
- Other errors (`invalid_request`, `invalid_grant`, and so on) are 400.
- An access token is valid for `OAUTH_ACCESS_TOKEN_TTL_SECONDS`. If that is not set, it lasts as long as `SESSION_TTL_MINUTES`. A refresh token lasts twice `SESSION_TTL_MINUTES`.

## Admin API

This is the REST API the admin console uses. For how to use the screens, see the [admin console guide](admin-console-guide.md) (Korean).

### Authentication and common responses

Call it with `Authorization: Bearer <master key>` or with the session cookie from signing in to the admin console. An API key can call only `/me` and `/me/explain`. Which routes an administrator account can call depends on its role. The "Capability" column in the tables shows what each route needs. Roles are in [Admin permissions](#admin-permissions).

- Every response has `X-Request-ID`. Use it to find the same request in the server log.
- An error is `{ "error": "..." }`. For wrong input, `field` tells which value was wrong.
- With `Accept: application/problem+json`, errors come as `type`, `title`, `status`, `requestId`. `code` is added if there is an error code, and `supported` for an unsupported format.
- A body that is too large returns 413.
- `POST /auth`, `POST /auth/totp`, `POST /auth/logout`, `POST /admin-users`, `POST /admin-users/bootstrap`, `POST /keys`, `POST /import`, `POST /import/resumable`, `GET /me`, and `GET /me/explain` are limited per IP. Over the limit you get 429.

### Console and sign-in

| Method | Path | What it does | Capability |
|-|-|-|-|
| GET | /v1/internal/model/nothing | The admin console. Before signing in, 401 and the sign-in page | - |
| GET | /v1/internal/model/nothing/assets/* | Static files of the console | - |
| POST | /v1/internal/model/nothing/csp-report | Content security policy violation reports sent by the browser | - |
| POST | /v1/internal/model/nothing/auth | Sign in | - |
| POST | /v1/internal/model/nothing/auth/totp | Finishes TOTP enrollment. `{ enrollToken, code }`. Returns 10 recovery codes once | - |
| POST | /v1/internal/model/nothing/auth/logout | Sign out | signed in |
| GET | /v1/internal/model/nothing/me | My roles and capabilities | signed in |
| GET | /v1/internal/model/nothing/me/explain?cap=&workspace= | Why I can or cannot use one capability | signed in |

To sign in with the master key, put it in the `Authorization` header. An administrator account sends the JSON body `{ "username", "password", "totp" }` without that header. `recoveryCode` can replace `totp`. If there are no accounts, or with `MEMENTO_ADMIN_USERS=off`, only the master key is accepted.

| Sign-in result | Response |
|-|-|
| Success | 200 `{ ok, user: { id, username }, csrf }` and the cookies `mmcp_admin` and `mmcp_csrf` |
| An owner or admin has not enrolled TOTP yet | 200 `{ enrollRequired: true, enrollToken, secret, otpauthUri, expiresInSec }`. Finish with `POST /auth/totp` |
| The name, password, or code is wrong | 401 `Invalid credentials`. It does not say which one |
| 5 failures in a row (`MEMENTO_ADMIN_AUTH_BACKOFF=on`) | 429 and `Retry-After`. The wait grows from 1 to 60 seconds, and even a correct key is refused during it |
| The TOTP sealing key is missing | 503 `totp_seal_key_missing` |

A request made with the cookie, other than GET, needs `X-CSRF-Token: <value of mmcp_csrf>` and an `Origin` that is the server's own or listed in `ADMIN_ALLOWED_ORIGINS`. Otherwise you get 403 `csrf_origin_missing`, `csrf_origin_mismatch`, `csrf_token_missing`, or `csrf_token_mismatch`.

Response of `GET /me`:

```json
{
  "principal": { "kind": "admin_session", "id": "<account ID>", "roles": ["viewer"], "username": "ops" },
  "capabilities": [{ "cap": "mem.read", "mode": "W", "range": { "all": false, "workspaces": ["team-a"] } }]
}
```

`GET /me/explain` returns `allowed`, `cap`, `workspace`, `principal`, `mode`, `redact`, `range`, `deniedAt`, `reason`, and `steps`. An unknown capability or a malformed workspace name is 400.

### Administrator accounts

All of these need the `admin_user.manage` capability.

| Method | Path | What it does |
|-|-|-|
| GET | /v1/internal/model/nothing/admin-users | List of accounts |
| POST | /v1/internal/model/nothing/admin-users/bootstrap | Creates the first owner. Works only with the master key while there are no accounts |
| POST | /v1/internal/model/nothing/admin-users | Creates an account. `{ username, password, roles }` |
| PATCH | /v1/internal/model/nothing/admin-users/:id | Changes the status (`active`, `disabled`) and password |
| DELETE | /v1/internal/model/nothing/admin-users/:id | Deletes an account |
| PUT | /v1/internal/model/nothing/admin-users/:id/roles | Changes the roles. `{ roles: [{ role, workspace? }] }` |
| POST | /v1/internal/model/nothing/admin-users/:id/totp-reset | Clears TOTP and recovery codes and signs the account out |
| DELETE | /v1/internal/model/nothing/admin-users/:id/sessions | Ends every sign-in of this account |

An account has `id`, `username`, `status`, `roles`, `totpEnabled`, `createdAt`, `updatedAt`, `lastLoginAt`, and `createdBy`.

| Error | Reason |
|-|-|
| 400 `field: password` | `too_short`, `too_long`, `blank`, `control_char` |
| 400 `field: username` | `format` |
| 400 `field: roles` | `unknown_role`, `owner_must_be_global`, `workspace_format` |
| 404 | No such account |
| 409 `last_owner` | The last owner cannot be deleted, disabled, or demoted |
| 409 `username_taken` | The name is in use |
| 409 `bootstrap_required`, `already_bootstrapped` | The first account does not exist yet, or already exists |
| 503 | Password processing is busy. Try again shortly |

### API keys

| Method | Path | What it does | Capability |
|-|-|-|-|
| GET | /v1/internal/model/nothing/keys | List of keys. Pick some with `ids` (comma-separated, at most 100) | `key.manage` |
| POST | /v1/internal/model/nothing/keys | Creates a key. The raw key appears only once, in this response | `key.manage` |
| PUT | /v1/internal/model/nothing/keys/:id | Turns a key on or off. `{ status: "active" \| "inactive" }` | `key.manage` |
| PATCH | /v1/internal/model/nothing/keys/:id | Changes the expiry, owner, and allowed addresses | `key.manage` |
| DELETE | /v1/internal/model/nothing/keys/:id | Deletes a key. 204 | `key.manage` |
| POST | /v1/internal/model/nothing/keys/:id/rotate | Issues a new raw key | `key.manage` |
| POST | /v1/internal/model/nothing/keys/:id/revoke | Revokes a key for good | `key.manage` |
| POST | /v1/internal/model/nothing/keys/:id/access-review | Records that you reviewed the key's access | `key.manage` |
| GET | /v1/internal/model/nothing/keys/:id/stats | Usage statistics | `key.manage` |
| GET | /v1/internal/model/nothing/keys/:id/access | Keys it can read through groups, and sharing | `key.manage` |
| PUT | /v1/internal/model/nothing/keys/:id/daily-limit | Calls per day. `{ daily_limit: 50000 }` | `key.policy` |
| PUT | /v1/internal/model/nothing/keys/:id/permissions | Permissions. `{ permissions: ["read", "write"] }` | `key.policy` |
| PUT | /v1/internal/model/nothing/keys/:id/fragment-limit | Fragment limit. `{ fragment_limit: 5000 }`; `null` means no limit | `key.policy` |
| PATCH | /v1/internal/model/nothing/keys/:id/workspace | Default workspace. `{ workspace: "name" }`; `null` clears it | `key.policy` |
| PATCH | /v1/internal/model/nothing/keys/:id/policy | Default mode, allowed workspaces, external transfer, and so on | `key.policy` |
| GET | /v1/internal/model/nothing/keys/:id/retention | List of retention periods | `key.policy` |
| PUT | /v1/internal/model/nothing/keys/:id/retention | Sets a retention period | `key.policy` |
| GET | /v1/internal/model/nothing/keys/:id/retention/scopes | Automatic cleanup settings per workspace | `key.policy` |
| PUT | /v1/internal/model/nothing/keys/:id/retention/scopes | Automatic cleanup settings of one workspace | `key.policy` |
| GET | /v1/internal/model/nothing/keys/:id/retention/preview | Number of fragments that would change if automatic cleanup were on | `key.policy` |
| GET | /v1/internal/model/nothing/keys/:id/workspace-aliases | Workspace aliases | `key.policy` |
| PUT | /v1/internal/model/nothing/keys/:id/workspace-aliases | Sets an alias. `{ alias, workspace }`; `workspace: null` deletes it | `key.policy` |
| GET | /v1/internal/model/nothing/keys/:id/workspaces | Fragment counts and state per workspace | `mem.read` |
| GET | /v1/internal/model/nothing/keys/:id/workspace-moves | Suggestions for fragments to move to another workspace | `mem.read` |
| GET | /v1/internal/model/nothing/keys/:id/memory-usage | Number of fragments, history records, and jobs | `mem.read` |

Each key in `GET /keys` has its permissions and limits, its policy (`default_mode`, `allowed_workspaces`, `symbolic_hard_gate`), and its lifetime (`expires_at`, `description`, `owner`, `kind`, `allowed_cidrs`, `revoked_at`, `revoked_by`, `revoke_reason`, `access_reviewed_at`, `access_reviewed_by`, `rotation_overlap_until`).

The body of `POST /keys` has `name` (required), `permissions`, `daily_limit`, `fragment_limit`, and the [lifetime](#key-lifetime) fields.

Turning off or deleting a key closes its open sessions at once. A key that has fragments (including the trash), reconsolidation history, or unfinished jobs cannot be deleted. You get 409 `{ error: "key_in_use", fragments, trashed, reconsolidations, jobs }`. Move or empty them first with [jobs over many fragments](#jobs-over-many-fragments).

A limit below the number of fragments in use returns 400 `limit_below_usage`.

#### Permissions

`permissions` needs at least one of `read` and `write`. The other values are optional additions. The server returns 400 for an empty array, `null`, or an array with only optional values. If you omit it in `POST /keys`, the default permissions are used.

| Value | Meaning |
|-|-|
| `read` | Can use the reading tools |
| `write` | Can use the storing, changing, and deleting tools |
| `anchor` | Can pin fragments as anchors (`MEMENTO_ANCHOR_PERMISSION`) |
| `trusted_origin` | Memories stored with `origin: "user_stated"` get trust tier 3. Without it the maximum is 2 (`MEMENTO_PROVENANCE`) |
| `review_off` | Memories stored by this key never go to review (`MEMENTO_REVIEW_QUEUE`) |
| `review_all` | All memories stored by this key go to review. Cannot be combined with `review_off` |

#### Key lifetime

Set these with `PATCH /keys/:id` or `POST /keys`. Only the fields you send change, and an empty string is the same as `null`.

| Field | Value | Description |
|-|-|-|
| `expires_at` | ISO 8601 time with a time zone, or `null` | The key is refused from this time on. Without `Z` or an offset such as `+09:00` you get 400 |
| `description` | At most 500 characters | Description |
| `owner` | At most 128 characters | Owner |
| `kind` | `^[a-z][a-z0-9_-]{0,31}$` | Kind of key |
| `allowed_cidrs` | Array of IP ranges (at most 64) or `null` | Accepts requests only from these addresses. An empty array blocks every address |

A request from outside `allowed_cidrs` gets 401, the same as a wrong key. Open sessions close at the next check. If the server is behind a proxy, set `MEMENTO_TRUSTED_PROXIES` first. With only `TRUST_PROXY_HOPS`, a client can fake its address in `X-Forwarded-For`.

The metric `memento_auth_denied_total{reason}` shows why requests were refused, such as `key_expired`, `key_revoked`, `key_rotated`, and `cidr_denied`. `memento_api_key_lookup_total{source}` counts whether a key was found in the new storage (`secret`) or the old one (`legacy`). Expiry and rotation are judged by the clock of the application server.

#### Key rotation

`POST /keys/:id/rotate` creates a new key and lets the old one work for a while. Replace the key in your clients during that time.

1. Send `{ "graceHours": 24 }`. It is a whole number from 0 to 720, and defaults to `MEMENTO_KEY_ROTATION_GRACE_HOURS` (24).
2. Put the `raw_key` from the response into your clients. It appears only once.
3. After `previous_valid_until`, the old key gets 401.

```json
{ "id": "...", "name": "ci-runner", "key_prefix": "mmcp_cirunner_", "raw_key": "mmcp_cirunner_...", "previous_valid_until": "2026-10-04T12:00:00.000Z", "retired_secrets": 1 }
```

- After `previous_valid_until`, sessions and OAuth tokens opened before it also end. Sessions opened with the new key are cut once too, but when the client authenticates again with the new key it continues the same session.
- Refresh tokens return `invalid_grant`. If you send the new key as `client_secret` when refreshing, they keep working.
- With `graceHours: 0` the old key and its sessions end at once. `closed_sessions` is the number of sessions closed.
- With `MEMENTO_SESSION_KEY_RECHECK_MS=0`, open sessions are not closed when the overlap ends.
- A revoked key returns 409 `key_revoked`.

#### Revoking keys and reviewing access

`POST /keys/:id/revoke` takes `{ "reason": "..." }` (1 to 500 characters). It blocks the key at once and closes its sessions. **It cannot be undone.** A key already revoked returns 409 `already_revoked`. Turning a revoked key on with `PUT /keys/:id` returns 409 `key_revoked`.

If the rotation or revocation succeeds but the sessions cannot be closed, the response has `warning: "session_close_failed"`. The remaining sessions close at the next check.

`POST /keys/:id/access-review` has no body. The current time and the caller are saved in `access_reviewed_at` and `access_reviewed_by`.

#### Retention and automatic cleanup

`PUT /keys/:id/retention` takes `{ workspace, max_age_days }`. Fragments older than `max_age_days` (1 to 36500) are deleted at the next cleanup. `workspace: null` covers the whole key, and a value set for a workspace wins. `max_age_days: null` removes the period. Anchors are never deleted.

`PUT /keys/:id/retention/scopes` changes automatic cleanup for one workspace.

| Field | Description |
|-|-|
| `workspace` | `null` is the whole key |
| `autoLifecycle` | `false` stops automatic deleting, merging, and tier lowering. Also needs the `retention.manage` capability |
| `resumeAfterDays` | How many days to wait when you turn cleanup back on. 0 to 90, default 7. Use that time to check which fragments would change |
| `noExpiry` | `true` keeps fragments past the retention period |

Response of `GET /keys/:id/retention/scopes`:

| Field | Description |
|-|-|
| `scopes` | Stored values (`max_age_days`, `no_expiry`, `auto_lifecycle`, `auto_resume_at`) and the values in effect, `effective` (`mode`, `modeSource`, `expiry`, `expirySource`) |
| `keyEffective`, `global` | Values in effect for the whole key and the whole server |
| `workspaces` | The key's workspaces and their fragment counts. Top 50 |
| `quota` | Fragment limit and usage |

Before turning cleanup on, check how much would change with `GET /keys/:id/retention/preview?workspace=`. It changes nothing. `counts` has `expiredDelete`, `permanentDemote`, `reflectionPurge`, `reviewExpire`, `exactDuplicates`, and `retentionExpire`. Stages that cannot be counted in advance are in `notCounted`.

| Method | Path | What it does | Capability |
|-|-|-|-|
| GET | /v1/internal/model/nothing/retention/scopes | Workspaces of all keys where cleanup is off, waiting to resume, or set not to expire. At most 500 | `key.policy` |
| GET | /v1/internal/model/nothing/workspace-aliases/suggestions | Workspaces that could be joined by an alias. Pick a key with `key_id` | `key.policy` |

#### Workspaces and usage

- A request that uses an alias is processed under the real name. An alias of an alias is not allowed (400).
- `GET /keys/:id/workspaces` shows, for each workspace, the number of fragments (open, closed, in the trash, anchors, waiting for review), when something was last stored, and its state (`global`, `key_default`, `not_project`, `alias`, `spelling`, `same_name`). With `master` as `:id`, it shows the master key's fragments.
- `GET /keys/:id/workspace-moves?from=` suggests moving fragments to the workspace used by other fragments of the same session. An empty `from` covers global fragments.
- `GET /keys/:id/memory-usage` returns `live`, `closed`, `trash`, `held`, `anchors`, `pending`, and the number of reconsolidation records and unfinished jobs.
- `usage` in `GET /keys/:id/stats` has `requests30d`, `toolCalls7d`, `toolCalls30d`, `byTool30d`, `lastToolCallDate`, and `daily`. Requests include connecting and listing tools.
- `GET /keys/:id/access` has `readableKeyIds` (other keys it can read), `groupGrants` (other keys it can change), `groupShareScopes` (keys that share only some workspaces), and `sharedReads` (when other keys read this key's fragments). Set the period of `sharedReads` with `days` (1 to 90, default 7).

### PATCH /v1/internal/model/nothing/keys/:id/policy

Changes a key's policy. Only the fields you send change. Unknown fields and an empty object are 400.

```json
{ "default_mode": "recall-only", "allowed_workspaces": ["proj-a", "proj-b"], "symbolic_hard_gate": true }
```

| Field | Value | Description |
|-|-|-|
| `default_mode` | `recall-only`, `write-only`, `onboarding`, `null` | [Preset](#mode-preset) for sessions that do not set a mode. The master-only `audit` is 400 |
| `allowed_workspaces` | Array of strings or `null` | Workspaces the key can use. `null` means no restriction |
| `symbolic_hard_gate` | boolean | `true` refuses to store fragments that have a [storing warning](#storing-warnings) |
| `egress_policy` | Object or `null` | Whether memories may be sent to an external LLM. `null` means no policy. Also needs the `egress.policy` capability |

`allowed_workspaces` holds at most 64 entries after duplicates are removed, each at most 128 characters. Empty strings, leading or trailing spaces, and control characters are 400. Reading is limited to the listed workspaces and global fragments. Storing outside the list leaves a `workspaceNotAllowed` warning, and is rejected only for a key with `symbolic_hard_gate` on while `MEMENTO_WORKSPACE_GATE=true`. With an empty array, every workspace is outside the list. Storing without a workspace always passes.

`egress_policy` looks like this. Every field is optional. `approved_providers` holds at most 32 entries and `workspaces` at most 64. How it is applied is under "External transfer policy" in [Configuration](configuration.en.md).

```json
{
  "local_only": false,
  "approved_providers": ["gemini-cli"],
  "workspaces": { "secret-project": { "local_only": true } }
}
```

The response is the changed policy.

```json
{ "success": true, "default_mode": "recall-only", "allowed_workspaces": ["proj-a", "proj-b"], "symbolic_hard_gate": true }
```

The new policy applies within about 30 seconds at the latest. The server caches key information for 30 seconds, and a lookup already in flight when you make the change can leave the old value in the cache. `default_mode` applies to sessions opened after that.

A missing key is 404. Sending `egress_policy` to a database without the migration is 409.

### Key groups

A group lets several keys share memories. Keys that are not in the same group cannot read each other's fragments even if they use the same workspace name.

| Method | Path | What it does | Capability |
|-|-|-|-|
| GET | /v1/internal/model/nothing/groups | List of groups with member counts and fragment limits | `key.manage` |
| POST | /v1/internal/model/nothing/groups | Creates a group. `{ name, description? }` | `key.manage` |
| DELETE | /v1/internal/model/nothing/groups/:id | Deletes a group | `key.manage` |
| GET | /v1/internal/model/nothing/groups/:id/members | Members and their permissions | `key.manage` |
| POST | /v1/internal/model/nothing/groups/:id/members | Adds a key. `{ key_id, permissions?, shared_workspaces? }` | `key.manage` |
| PATCH | /v1/internal/model/nothing/groups/:gid/members/:kid | Changes a member's permissions and shared workspaces. `{ permissions?, shared_workspaces? }` | `key.manage` |
| DELETE | /v1/internal/model/nothing/groups/:gid/members/:kid | Removes a key | `key.manage` |
| GET | /v1/internal/model/nothing/groups/:id/effective-access | What members can really do with each other's fragments (`read`, `link`, `amend`, `forget`, `sharedWorkspaces`) | `key.manage` |
| PUT | /v1/internal/model/nothing/groups/:id/fragment-limit | Fragment limit for the whole group. `{ fragment_limit }` | `key.policy` |

| Member permission | Meaning | Default |
|-|-|-|
| `read` | Read fragments shared by other members | yes |
| `share` | Let other members read my fragments | yes |
| `link` | Link fragments I can read | yes |
| `amend` | Change fragments I can read | - |
| `forget` | Delete fragments I can read, by id | - |

- A can read B's fragments when A has `read` and B has `share`. Deleting by `topic` with `forget` removes only your own fragments, whatever the permissions.
- With `shared_workspaces`, only requests for those workspaces see them, together with global fragments. If omitted, everything is shared. For a key in two groups, the scopes are combined.
- When the content is the same, your own fragment comes before a shared one.
- If another key changes the text of a fragment, its trust tier drops by one. It does not go below 1.
- With a limit, the fragments of all members are counted together, and the list shows the total in `fragment_count`. At the limit, storing is rejected with `fragment_limit_exceeded` (`scope: "group"`). A limit below the current count is 400 `limit_below_usage`.
- Changing a member's permissions returns `{ keyId, groupId, permissions, previous }`. `previous` is the permissions before the change.
- An unknown permission name is 400 `invalid_group_permissions`. Changing a key that is not a member is 404.

### Fragments

| Method | Path | What it does | Capability |
|-|-|-|-|
| GET | /v1/internal/model/nothing/memory/overview | Total number of fragments, distribution by type and topic, recent activity | `mem.read` |
| GET | /v1/internal/model/nothing/activity | The 10 most recent activities | `mem.read` |
| GET | /v1/internal/model/nothing/memory/fragments | List of fragments | `mem.read` |
| POST | /v1/internal/model/nothing/memory/fragments | Creates a fragment. 201 | `mem.write` |
| GET | /v1/internal/model/nothing/memory/fragments/:id | One fragment. Send `revision` back when you change it | `mem.read` |
| GET | /v1/internal/model/nothing/memory/fragments/:id/history | History of changes | `mem.read` |
| PATCH | /v1/internal/model/nothing/memory/fragments/:id | Changes a fragment | `mem.write` |
| DELETE | /v1/internal/model/nothing/memory/fragments/:id | Deletes it for good. `dryRun=true` previews; `force=true` also deletes `permanent` fragments | `mem.delete.hard` |
| GET | /v1/internal/model/nothing/memory/graph?topic=&limit= | Fragments and links (`nodes`, `edges`). `limit` is 10 to 1000, default 50 | `mem.read` |
| GET | /v1/internal/model/nothing/memory/as-of?as_of=&key_ids= | Fragments open at that time. At most 200, most important first | `mem.read` |
| GET | /v1/internal/model/nothing/memory/cross-links | Links between different workspaces. `key_id`, `workspace`, `limit`, `offset`. `producer` tells how the link was made | `mem.read` |
| GET | /v1/internal/model/nothing/memory/orphaned-keys | Number of fragments stored by keys that were deleted | `mem.read` |

The body of `POST` is `{ key_id, content, topic, type, keywords?, importance? }`. Over the limit it is 409.

The body of `PATCH` is `{ content?, topic?, type?, keywords?, importance?, is_anchor?, assertion_status?, revision?, dryRun? }`. If you send the `revision` you received when reading, you do not overwrite someone else's change.

| Error | Reason |
|-|-|
| 404 | No such fragment |
| 409 `revision_conflict` | It changed in the meantime. The current values are in `current` |
| 409 `duplicate_content` | A fragment with the same text exists |
| 409 `permanent_protected` | You tried to delete a `permanent` fragment without `force` |

#### Fragment list filters

These are the query parameters of `GET /memory/fragments`. The `filter` of [jobs over many fragments](#jobs-over-many-fragments) and [Export](#export) use the same names.

| Name | Description |
|-|-|
| `key_id`, `key_ids`, `group_id` | One key, several keys (comma-separated), or a group. The master key is `master` |
| `workspace_mode`, `workspace` | `all` (default), `global` (fragments without a workspace), `named` (fragments in `workspace`). With only `workspace`, it is `named` |
| `status` | `active` (open), `closed`, `trash`, `held` (on hold), `pending` (waiting for review), `anchor`, `orphaned` (key deleted), `all`. If omitted, everything except the trash and held fragments |
| `q`, `topic`, `client` | Text, topic, and the client that stored it. A partial match is enough |
| `type`, `case_id`, `assertion_status`, `ttl_tier` | Fragments with exactly this value |
| `session_id` | Session ID or the reference from the session list |
| `created_from`, `created_to` | Period of storing |
| `is_anchor`, `min_access_count` | Whether it is an anchor, minimum number of accesses |
| `ids` | Fragment ids (comma-separated) |
| `suggested_workspace` | Fragments whose session's other fragments use only this workspace |

These parameters decide how you receive the list.

| Name | Description |
|-|-|
| `page`, `limit` | Page number (default 1) and items per page (1 to 100, default 20) |
| `cursor` | Start with `cursor=` and then send `nextCursor` of the response |
| `include_total=false` | Skips counting and returns `hasMore` instead of `total` |
| `count_only=true` | Returns only the count |
| `detail=true` | Also returns `assertion_status`, `ttl_tier`, `is_anchor`, `case_id`, `accessed_at`, `valid_to`, `affect`, `workspace`, `workspace_source`, `session_id`, `observed_client`, `review_state`, `trash_kind`, `trash` |

The default response is `items`, `total`, `page`, `limit`. An item has `id`, `topic`, `type`, `key_id`, `agent_id`, `content` (first 200 characters), `keywords`, `access_count`, `importance`, and `created_at`.

For a long list, use `cursor`. The response is `items`, `hasMore`, `nextCursor`, `limit`, and you send the same filters when you continue. If the filters or your permissions change, you get 400 `invalid_cursor`; start again with `cursor=`. Cursors are signed with `MEMENTO_ACCESS_KEY`, so a server without it returns 503 `cursor_unavailable`.

### Jobs over many fragments

To move or delete many fragments at once, preview, run, and undo if needed. The server saves the previous values of each fragment and processes 200 at a time.

| Method | Path | What it does | Capability |
|-|-|-|-|
| POST | /v1/internal/model/nothing/memory/jobs/preview | Creates a job and counts its targets. 201 | `job.dry_run` |
| GET | /v1/internal/model/nothing/memory/jobs | List of jobs. `status`, `key_id`, `limit` | `mem.read` |
| GET | /v1/internal/model/nothing/memory/jobs/:id | One job and its progress | `mem.read` |
| GET | /v1/internal/model/nothing/memory/jobs/:id/items | Result per fragment. `state`, `limit` (at most 200), `offset` | `mem.read` |
| POST | /v1/internal/model/nothing/memory/jobs/:id/apply | Runs it. 202 | `job.apply` |
| POST | /v1/internal/model/nothing/memory/jobs/:id/pause | Pauses it. The current batch is finished. 202 | `job.apply` |
| POST | /v1/internal/model/nothing/memory/jobs/:id/resume | Continues a paused or failed job. 202 | `job.apply` |
| POST | /v1/internal/model/nothing/memory/jobs/:id/rollback | Undoes the processed fragments. 202 | `job.apply` |

1. Send `{ kind, params, selection }` to `preview`. `selection` is `{ ids: [...] }` or `{ filter: {...} }`. In the response, `id` is the job ID and `planned` is the number to process. Check `summary` for fragments left out and why, conflicts, and links that would break.
2. Call `apply`. For more than 100 fragments or a permanent delete, put `planned` in `confirmCount`. To move fragments to another key, put the name of the receiving key in `confirmName`.
3. Follow the progress with `GET /memory/jobs/:id`. Fragments that changed after the preview are left alone and marked as conflicts.
4. If something went wrong, call `rollback`. Fragments that changed again afterwards stay as they are.

The `state` of a fragment is `planned`, `excluded`, `conflict`, `done`, `undone`, `undo_conflict`, or `related`.

| kind | What it does | params | Also needs |
|-|-|-|-|
| `move` | Moves to another workspace | `to` (`null` is global) | `mem.bulk`, `mem.write` |
| `merge` | Merges a whole workspace into another. Closed fragments and retention periods move too | `keyId`, `from`, `to`, `createAlias` | `mem.bulk`, `mem.merge` |
| `trash` | Moves to the trash. With `hold: true`, to a hold area that is never emptied automatically | `hold` | `mem.bulk`, `mem.delete.soft` |
| `restore` | Takes out of the trash or hold area | `workspace` (if omitted, the original place) | `mem.bulk`, `mem.delete.soft` |
| `purge` | Deletes for good. **It cannot be undone** | `historyOfKey` (when emptying a key, also deletes its reconsolidation history) | `mem.bulk`, `mem.delete.hard` |
| `transfer` | Moves or copies to another key | `toKey`, `copy`, `workspace`, `demoteAnchors` | `mem.bulk`, `mem.write`, `key.manage` |
| `unlink` | Removes links. Put link ids or the filters of `/memory/cross-links` in `selection` | - | `mem.bulk`, `mem.write` |

- `move`, `trash`, `purge`, and `transfer` leave out anchors, fragments waiting for review, and fragments in workspaces with automatic cleanup off. Include them with `includeAnchors`, `includePending`, and `includeProtected`.
- If the destination has a fragment with the same text, that one is kept and the one being moved is closed.
- After `transfer`, search records, feedback, and review decisions stay with the original key.

### Review and cleanup

| Method | Path | What it does | Capability |
|-|-|-|-|
| GET | /v1/internal/model/nothing/review | Fragments waiting for review, oldest first | `review.decide` |
| POST | /v1/internal/model/nothing/review/:id/approve | Approves | `review.decide` |
| POST | /v1/internal/model/nothing/review/:id/reject | Rejects. The fragment is closed | `review.decide` |
| POST | /v1/internal/model/nothing/review/batch | Decides several at once. `{ decision: "approve" \| "reject", ids (at most 100), note? }` → `{ decided, skipped }` | `review.decide` |
| GET | /v1/internal/model/nothing/memory/conflicts | Pairs of fragments that disagree. The 100 most recent | `mem.read` |
| POST | /v1/internal/model/nothing/memory/conflicts/:id/resolve | Decides which one is right | `mem.write` |
| GET | /v1/internal/model/nothing/consolidation/cycles | Recent automatic cleanups and how much they changed. `limit` (1 to 100, default 20) | `mem.read` |
| POST | /v1/internal/model/nothing/consolidation/cycles/:id/rollback | Undoes one automatic cleanup | `mem.bulk` |

**Review.** Narrow the list with `key_id`, `workspace_mode`, `workspace`, `limit` (1 to 200, default 50), and `cursor`. An item has `id`, `key_id`, `key_name`, `agent_id`, `workspace`, `type`, `topic`, `content_preview` (500 characters), `review_reasons`, `origin`, `trust_tier`, `is_anchor`, `created_at`, and `auto_reject_at`. A fragment nobody decides on for 30 days is rejected automatically.

| `review_reasons` | Why it came to review |
|-|-|
| `instruction_override` | The text tries to change the agent's instructions |
| `low_trust_directive`, `low_authority_directive` | It is an instruction from a source with low trust or low authority |
| `consolidation_proposal` | It is a change proposed by automatic cleanup |
| `anchor_unauthorized`, `anchor_requested` | A key that may not pin anchors asked for one, or an anchor request came with it |
| `mode_all` | The key that stored it has `review_all` |

Everything in the body of approve and reject is optional.

| Field | Description |
|-|-|
| `note` | A note to keep. At most 500 characters |
| `idempotencyKey` | Keeps the same decision from being processed twice. Can also be sent in the `Idempotency-Key` header |
| `applyAnchor` | Whether to pin the fragment as an anchor when approving. If omitted, it is pinned only when the key that stored it may pin anchors |

With `key_ids` in the query, only fragments of those keys can be decided. The response has `decisionId`, `fragmentId`, `decision`, `reviewer`, `keyId`, `decidedAt`, `replayed`, `anchorApplied`, and `anchorReason`. `anchorReason` is one of `not_requested`, `permitted`, `master`, `permission`, `limit`, `permission_off`, `explicit`, `explicit_required`, `declined`. A missing fragment is 404. A fragment already decided, or an `idempotencyKey` used for another decision, is 409.

**Conflicts.** Narrow the list with `status=open`, `key_id`, `workspace_mode`, and `workspace`. An item has `id`, the `*_id`, `*_preview`, `*_topic`, `*_valid_to`, `*_anchor`, and `*_workspace` of both fragments, and the outcome in `decision`, `reason`, and `resolved_at`. Send `{ decision, reason? }` to `resolve`. `decision` is `keep_left`, `keep_right`, `keep_both`, or `defer`. When you keep one side, the other is closed. If the side to be closed is an anchor you get 409, so unpin it first. For a pair already decided you get the first decision and `replayed: true`.

**Automatic cleanup.** An item has `cycle_id`, `started_at`, `changes`, `rolled_back`, and `by_stage`, and is kept for 30 days. Undoing reopens closed fragments, deletes fragments created by splitting, and unpins anchors that were pinned automatically. Links and access counts that moved to a merged fragment do not come back. The response has `cycle_id`, `reopened`, `deleted`, `unanchored`, `missing`, and `skipped`. A cleanup already undone or missing is 404.

### Search

| Method | Path | What it does | Capability |
|-|-|-|-|
| POST | /v1/internal/model/nothing/search | Searches the memories of the chosen keys the way recall does | `mem.read` |
| GET | /v1/internal/model/nothing/search-events | Summary of searches in the last `days` days (1 to 365, default 30) | `quality.read` |
| GET | /v1/internal/model/nothing/search-events/recent | Recent searches. `key_ids`, `days` (1 to 30, default 7), `limit` (1 to 200, default 50), `cursor` | `quality.read` |
| GET | /v1/internal/model/nothing/search-events/:id | Record of one search | `quality.read` |
| POST | /v1/internal/model/nothing/search-events/:id/feedback | Rates that search. `{ relevant, sufficient, reason }` | `quality.read` |
| POST | /v1/internal/model/nothing/search-events/:id/replay | Checks whether the fragments chosen then still exist. `{ memory: "off" \| "current" }` | `quality.read` |
| GET | /v1/internal/model/nothing/memory/search-events | Search quality in the last `days` days (1 to 365, default 7) | `quality.read` |
| GET | /v1/internal/model/nothing/memory/anomalies | Fragments and searches that need attention | `quality.read` |

The body of `POST /search` has `key_ids`, `keywords`, `text`, `type`, `topic`, `workspace_mode`, `workspace`, `pageSize`, `include_peer_agents`, and `sideEffects`. With `sideEffects: "none"`, no search record or access count is kept and `searchEventId` is `null`. `access` keeps only the access count, and `all` (default) keeps both. The response is `{ fragments, searchPath, searchEventId, count, totalCount }`.

| Path | Response |
|-|-|
| `/search-events` | Number of searches, average number of results, share without results, latency (p50, p95), number of feedbacks |
| `/search-events/recent` | `events` (`id`, `key_id`, `created_at`, `result_count`, `search_path`, `latency_ms`, `query_type`) and `nextCursor` |
| `/search-events/:id` | `event` (the fields of `recent` and `candidate_count`, `budget_kept`, `selected_fragment_ids`, `selection_reasons`, `filter_keys`) |
| `/search-events/:id/feedback` | `feedback` and `replayed`. If already rated, the first values |
| `/search-events/:id/replay` | `replay` (`eventId`, `mode`, `sideEffects`, `replayKind`, `originalSelectedCount`, `selected`, `unavailableIds`, `searchPath`, `recordedAt`) |
| `/memory/search-events` | `totalSearches`, `avgRelevance`, `avgSufficiency`, `failedQueries` (the 10 most recent), `searchMetrics`, `pathDistribution`, `latency`, `topKeywords`, `zeroResultRate` |
| `/memory/anomalies` | `qualityUnverified`, `staleFragments`, `staleDays`, `openConflicts`, `failedSearchCount`, `failedSearchDays`, `failedSearches` |

A missing search record is 404. `replay` uses only the saved ids and reasons and does not search again. The text of the question is not stored.

### Sessions and logs

| Method | Path | What it does | Capability |
|-|-|-|-|
| GET | /v1/internal/model/nothing/stats | Dashboard statistics | `usage.read` |
| GET | /v1/internal/model/nothing/metrics-summary | Summary of metrics | `usage.read` |
| GET | /v1/internal/model/nothing/sessions | List of sessions and the number not reflected yet | `usage.read` |
| GET | /v1/internal/model/nothing/sessions/:id | Searches and feedback of a session | `usage.read` |
| POST | /v1/internal/model/nothing/sessions/:id/reflect | Reflects a session now | `job.apply` |
| DELETE | /v1/internal/model/nothing/sessions/:id | Ends a session | `job.apply` |
| POST | /v1/internal/model/nothing/sessions/cleanup | Removes expired sessions | `job.apply` |
| POST | /v1/internal/model/nothing/sessions/reflect-all | Reflects every remaining session | `job.apply` |
| GET | /v1/internal/model/nothing/logs/files | List of log files | `logs.read` |
| GET | /v1/internal/model/nothing/logs/read | End of a log. `file` (required), `tail` (1 to 1000, default 200), `level`, `search` | `logs.read` |
| GET | /v1/internal/model/nothing/logs/stats | Count per level, recent errors, disk usage | `logs.read` |

`/stats` has the number of fragments, `apiCallsToday`, `toolCallsToday`, system usage, `searchMetrics`, `observability`, `queues`, `healthFlags`, and `switches`.

In session paths, `:id` is the reference shown in the list (16 hexadecimal digits), not the session ID. Anyone with a session ID could take over the session, so the list does not show it.

### Server settings

Changes to settings are recorded and can be undone. Each setting is explained in the [admin console guide](admin-console-guide.md) (Korean).

| Method | Path | What it does | Capability |
|-|-|-|-|
| GET | /v1/internal/model/nothing/settings | Settings with current values, recent changes, and items that need attention. With `brief=1`, only settings and values | `settings.read` |
| GET | /v1/internal/model/nothing/settings/state | Changes waiting to be applied and the result of the last start. `{ revision, servers, open, last }` | `settings.read` |
| POST | /v1/internal/model/nothing/settings/check | Checks without saving. `{ changes }` → `names`, `problems`, `impacts`, `stepUp` | `settings.write` |
| POST | /v1/internal/model/nothing/settings | Saves | `settings.write` |
| GET | /v1/internal/model/nothing/settings/revisions | 30 changes. `before` for older ones. `{ revisions, more }` | `settings.read` |
| POST | /v1/internal/model/nothing/settings/revisions/:id/undo | Undoes that change. `{ id, status, skipped }` | `settings.write` |
| POST | /v1/internal/model/nothing/settings/confirm | Confirms a change that affects access to the console. `{ kept }` | `settings.security` |
| POST | /v1/internal/model/nothing/settings/restart | Restarts the server. 202 | `settings.security` |
| POST | /v1/internal/model/nothing/settings/test/llm | Tries to connect to the LLM. `{ provider, proof }` | `settings.security` |
| POST | /v1/internal/model/nothing/settings/attention/:item/keep | Leaves an item that needs attention as it is. `{ reason, count }` | `settings.write` |
| DELETE | /v1/internal/model/nothing/settings/attention/:item/keep | Shows the item again | `settings.write` |
| GET | /v1/internal/model/nothing/settings/embedding | The job that changes the embedding model. `{ rebuild }` | `settings.read` |
| POST | /v1/internal/model/nothing/settings/embedding/preview | Number of vectors to rebuild and the time it takes. `{ values, proof }` | `settings.security` |
| POST | /v1/internal/model/nothing/settings/embedding | Starts building vectors with the new model. 202 | `settings.security` |
| POST | /v1/internal/model/nothing/settings/embedding/:id/apply | Switches to the finished vectors. `{ id, restarting }` | `settings.security` |
| POST | /v1/internal/model/nothing/settings/embedding/:id/:action | `pause`, `resume`, `cancel`, `drop-previous` (deletes the previous vectors) | `settings.security` |

Body of `POST /settings`:

| Field | Description |
|-|-|
| `changes` | Settings and their new values |
| `reason` | Why you are changing them. At most 300 characters |
| `base` | The `revision` you had when you opened the page. If someone changed the settings in the meantime, nothing is saved |
| `restart` | `true` restarts after saving. Needs the `settings.security` capability |
| `proof` | Proof for signing in again: one of `{ masterKey }`, `{ totp }`, `{ recoveryCode }`, `{ password }` |

The response is `{ saved, id, status, needsRestart, restarting }`.

Changing a security setting or restarting asks you to authenticate again. If `proof` is needed and missing, you get 403 `step_up_required` and `method` (`master_key`, `totp`, `password`). After that you are not asked again for 5 minutes. API requests that send the master key directly are not asked.

| Error | Reason |
|-|-|
| 400 `invalid_settings` | A value is wrong. `problems` has the reason for each |
| 400 `no_changes`, `invalid_value` | Nothing changed, or the format is wrong |
| 400 `key_required` | The provider or address of a model changed, so its key must be entered again |
| 400 `reason_required` | `keep` has no reason |
| 403 `step_up_failed` | Authenticating again failed |
| 404 `not_found` | No such change, item, or job |
| 409 `stale` | Someone else changed the settings. Load the new values and save again |
| 409 `applying` | The server is restarting with new settings |
| 409 `settings_disabled` | `MEMENTO_SETTINGS_SOURCE=env`, so saved settings are not used |
| 409 `already_undone`, `changed_since` | It was already undone, or everything in it was changed again later |
| 409 `restart_unsupported` | The server cannot restart itself in this environment |
| 409 `already_running`, `wrong_state` | An embedding job exists already, or the action is not possible now |
| 429 `step_up_throttled` | Authenticating again failed too many times |
| 503 `migration_required` | The settings table is missing. Run the migrations |
| 503 `step_up_unavailable` | The TOTP sealing key is missing |

### Export

`GET /v1/internal/model/nothing/export` returns fragments as JSON Lines (`application/x-ndjson`). It needs the `export.data` capability. The file format is in the [versioning policy](api-versioning.en.md).

| Parameter | Description |
|-|-|
| `key_id`, `key_ids`, `group_id` | Keys to export. One of them is required |
| `confirm=full` | Exports everything without choosing a key |
| `topic`, `type`, and so on | [Fragment list filters](#fragment-list-filters). If `status` is omitted, only open fragments |
| `format_version` | `2` (default) or `1`. If omitted, the `version` in `Accept` |
| `include_links` | `false` leaves out links |
| `include_versions` | `true` also includes the history of changes |

| Method | Path | What it does | Capability |
|-|-|-|-|
| GET | /v1/internal/model/nothing/export | Export | `export.data` |
| POST | /v1/internal/model/nothing/import | Import | `import.data` |
| POST | /v1/internal/model/nothing/import/resumable?resume_id= | Import that can continue after a disconnect | `import.data` |
| GET | /v1/internal/model/nothing/import/resumable?resume_id= | State of a resumable import | `import.data` |

The `X-Memento-Export-Format-Version` response header is the actual format version. An unsupported version is 406 `unsupported_export_version`. If an error happens midway, the connection closes without the end line. Importing a file without an end line gives the warning `trailer_missing`.

### Import

Parameters of `POST /import`:

| Parameter | Description |
|-|-|
| `key_id` | Key to store under. If omitted, the fragments belong to the master key |
| `dryRun` | `true` only counts the results without storing |
| `restore` | `trusted` restores importance, tier, and quality results exactly as in the file. Only for format version 2 files, and not for a JSON body |

Send the body in one of two ways.

| `Content-Type` | Body | Limit |
|-|-|-|
| `application/x-ndjson`, `application/jsonl` | The exported file as it is | 64 MiB |
| `application/json` | `{"fragments": [...], "links": [...], "versions": [...]}`. `links` and `versions` are optional | 2 MiB |

A fragment needs `content` and `topic`. If `type` is omitted, it is `fact`.

- The `key_id` in the file is not used. If the `key_id` parameter names a missing key, you get 404.
- The response comes after everything is done. For a large file, raise the timeout of the proxy in front (`proxy_read_timeout` in nginx) or use a [resumable import](#resumable-import).
- It uses about three times the file size in memory.
- `dryRun` locks the fragments until it finishes. Run it when it does not overlap with other work, about 5000 fragments per file.
- Which values of the file are kept and which are recalculated is in the [versioning policy](api-versioning.en.md).

```json
{
  "dryRun": false,
  "restore": false,
  "format": { "version": 2 },
  "lines": 12,
  "imported": 9, "duplicates": 2, "skipped": 2, "rejected": 1, "errors": 0,
  "rejected_by_reason": { "input_invalid": 1 },
  "fragments": { "imported": 9, "duplicates": 2, "rejected": 1, "errors": 0 },
  "links": { "imported": 5, "duplicates": 0, "rejected": 0, "errors": 0 },
  "versions": { "imported": 0, "duplicates": 0, "rejected": 0, "errors": 0 },
  "transformed": 0,
  "transformed_by_reason": {},
  "ignored": { "key_id": 0, "is_anchor": 0 },
  "embedding_queued": 9,
  "warnings": [],
  "rejected_samples": [{ "entity": "fragments", "reason": "input_invalid", "line": 4, "detail": "..." }],
  "error_samples": []
}
```

| Field | Description |
|-|-|
| `imported`, `duplicates`, `rejected`, `errors` | Newly stored, already present, rejected, and failed because of a server error. Each fragment counts once |
| `skipped` | Same as `duplicates` |
| `transformed` | Number stored with a changed value. `transformed_by_reason` splits it into `content` (masked or cut) and `importance` (limit for the type) |
| `ignored` | Number of `key_id` and `is_anchor` values in the file that were not used |
| `embedding_queued` | Number of fragments waiting for a search vector |
| `rejected_samples`, `error_samples` | Examples of rejections and errors. At most 20 rejections |

| Rejection reason | Meaning |
|-|-|
| `invalid_json` | The line is not JSON |
| `invalid_record` | The line is of an unknown kind |
| `invalid_row` | `content` or `topic` is missing |
| `input_invalid` | The text is too short or over 4000 characters, or the keywords have a wrong format |
| `policy_violation` | A policy of a hard gate key blocked it |
| `id_conflict` | The same id exists with another text |
| `idempotency_conflict` | Another fragment uses the same `idempotency_key` |
| `database_rejected` | The database does not accept the value |
| `link_invalid`, `link_endpoint_missing` | The link has a wrong value, or a fragment at one end is missing |
| `version_fragment_missing` | The fragment of the history record is missing |

| Error of the whole request | Meaning |
|-|-|
| 400 `unsupported_format_version` | The format version cannot be read |
| 400 `no_valid_records` | Not a single line could be recognized |
| 400 | The JSON body is broken or the `restore` value is wrong |
| 413 | The body is too large |
| 500 | It failed midway. The results so far are in `partial` |

Importing the same file again counts the existing fragments as `duplicates` and moves on.

#### Resumable import

If the connection drops while importing a large file, you do not start over.

1. Make a UUID and send the exported file to `POST /import/resumable?resume_id=<UUID>`. `dryRun` is not available.
2. If it is cut off, send it again with the same UUID, file, and target. It continues after the last stored line.
3. If the import has already finished, you get the saved result.

`GET /import/resumable?resume_id=<UUID>` returns the state as `{ status, line, report? }`. `running` means it is in progress, `pending` means it continues when you send the file again, and `completed` means it is done.

| Error | What to do |
|-|-|
| 404 `import_job_not_found` | Check the UUID. If you run servers of different versions, send it to one that has this feature |
| 409 `import_in_progress` | Send it again after the earlier request finishes |
| 409 `import_resume_mismatch` | Check that the file, the target key, and the signed-in account are the same as at first |

### Audit

The audit log records changes made through the admin API, sign-ins, storing, changing, deleting, and linking memories, pinning anchors, and rejected stores. Each record contains the hash of the one before, so verification reveals records changed or removed in the middle. What is recorded and for how long is set in [Configuration](configuration.en.md).

| Method | Path | What it does | Capability |
|-|-|-|-|
| GET | /v1/internal/model/nothing/audit | Records, newest first | `audit.read` |
| GET | /v1/internal/model/nothing/audit/export?format=jsonl | Downloads records as JSON Lines, oldest first | `audit.export` |
| POST | /v1/internal/model/nothing/audit/verify | Checks that the hashes connect | `audit.read` |

| Parameter | Description |
|-|-|
| `action` | Name of the action (`admin.key.policy_update`) or a prefix ending in `.*` (`memory.*`) |
| `actor` | `master`, `anonymous`, `system`, or a key ID |
| `target_type`, `target_id` | Kind of target (`api_key`, `key_group`, `fragment`, `topic`, `session`) and its ID |
| `outcome` | `success`, `failure`, `denied` |
| `workspace` | Workspace name |
| `from`, `to` | Period (ISO time). `to` is not included |
| `before` | Records before this `seq`. Send `nextBefore` of the response for the next page |
| `limit` | 1 to 200, default 50. Not used for export |

The name of an admin API action is a prefix and an operation joined by a dot, such as `admin.key.rotate`.

| Prefix | Operations |
|-|-|
| `admin.auth`, `admin.auth.*` | `totp_enroll`, `logout` |
| `admin.user.*` | `bootstrap`, `create`, `update`, `delete`, `roles_update`, `sessions_revoke`, `totp_reset` |
| `admin.key.*` | `create`, `delete`, `status_update`, `lifecycle_update`, `rotate`, `revoke`, `access_review`, `permissions_update`, `policy_update`, `daily_limit_update`, `fragment_limit_update`, `workspace_update`, `workspace_alias_update`, `retention_update`, `retention_scope_update` |
| `admin.group.*` | `create`, `delete`, `member_add`, `member_remove`, `member_permissions`, `fragment_limit_update` |
| `admin.memory.*` | `fragment_create`, `fragment_update`, `fragment_delete`, `conflict_resolve`, `search`, `search_feedback`, `search_replay`, `job_preview`, `job_start`, `job_pause`, `job_resume`, `job_rollback` |
| `admin.session.*` | `reflect`, `reflect_all`, `close`, `cleanup` |
| `admin.settings.*` | `check`, `change`, `undo`, `confirm`, `restart`, `test_llm`, `attention_keep`, `attention_reopen`, `embedding_preview`, `embedding_start`, `embedding_apply`, `embedding_action` |
| `admin.export`, `admin.import`, `admin.import.resume`, `admin.audit.*` | `export`, `verify` |
| `review.*`, `consolidation.*` | `approve`, `reject`, `batch`, `rollback` |

The response is `{ events, nextBefore }`. A record has `seq`, `sourceEvent`, `occurredAt`, `recordedAt`, `action`, `outcome`, `actorKind`, `actorKeyId`, `actorSession` (first 8 characters), `actorIp`, `targetType`, `targetId`, `workspace`, `detail`, `prevHash`, and `rowHash`. If the audit table is missing you get 503; run the migrations.

Verify from the beginning, or in parts with `{ "fromSeq": n, "maxRows": n }`. `maxRows` is at most 1000000.

```json
{
  "ok": false, "checked": 41, "firstSeq": 1, "lastSeq": 41,
  "anchor": "genesis", "anchorHash": "000...0", "headHash": null,
  "complete": false, "broken": { "seq": 42, "reason": "row_hash_mismatch" }
}
```

| Field | Description |
|-|-|
| `ok` | `true` if no record is broken |
| `complete` | `true` if it checked to the end, `false` if it stopped at `maxRows` |
| `anchor` | Where it started: `genesis` (the beginning), `checkpoint` (where records past the retention period were removed), `previous_row` (just before `fromSeq`) |
| `broken` | The first break. `reason` is `row_hash_mismatch`, `prev_hash_mismatch`, `seq_gap`, or `prefix_mismatch` (the beginning is missing) |

### Admin permissions

An administrator account has roles. A role is a set of capabilities, given for everything or for one workspace. With several roles, the capabilities are combined. The master key is the same as an owner.

| Role | Capabilities |
|-|-|
| owner | All |
| admin | All except `legal_hold.manage`, `erasure.execute`, `admin_user.manage`, `system.update`, `settings.security` |
| reviewer | `mem.read`, `review.decide` |
| auditor | `mem.read` and `export.data` (text is masked), `audit.read`, `audit.export`, `usage.read`, `quality.read` |
| viewer | `mem.read`, `usage.read`, `quality.read` |
| service | `mem.read`, `mem.write`, `mem.anchor`, `mem.delete.soft`. The role of an API key that calls `/me` |

These are the capabilities.

| Group | Capabilities |
|-|-|
| Memory | `mem.read`, `mem.write`, `mem.anchor`, `mem.delete.soft`, `mem.delete.hard`, `mem.bulk`, `mem.merge`, `review.decide`, `quality.read` |
| Data | `export.data`, `import.data`, `retention.manage`, `legal_hold.manage`, `erasure.request`, `erasure.execute` |
| Keys and workspaces | `key.manage`, `key.policy`, `egress.policy`, `ws.create`, `ws.quota`, `oauth_client.manage` |
| Jobs | `job.dry_run`, `job.apply`, `webhook.manage` |
| Operations | `audit.read`, `audit.export`, `usage.read`, `logs.read`, `admin_user.manage`, `system.update`, `settings.read`, `settings.write`, `settings.security` |

- An account with a role for a workspace calls `/memory/overview`, the list and details of `/memory/fragments`, and `/memory/graph` with the `workspace` parameter. An account with a role for a group sees its own group and members. Every other route needs a role for everything. Otherwise you get 403 `full_scope_required` or the refusal below.
- A refusal is 403 `{ "error": "Forbidden", "cap", "deniedAt", "reason" }`. `deniedAt` is the step that stopped it (`principal`, `capability`, `deny`, `workspace`). `GET /me/explain` shows the reason in detail.
- An auditor sees text values as `{ "redacted": true, "sha256", "length" }`. Ids, types, times, and numbers are visible.
- `mode` in `GET /me` is how far a capability reaches: `O` the whole range given, `W` the given workspaces, `M` with text masked, `S` your own key.

## Related documents

- [Configuration](configuration.en.md): environment variables and defaults
- [Versioning policy](api-versioning.en.md): compatibility rules and the export file format
- [Admin console guide](admin-console-guide.md): how to use the admin screens (Korean)
- [Architecture](architecture.en.md): how search and cleanup work
- [Embeddings](embedding.en.md): choosing and changing the embedding model
- [Testing](testing.md): test environments and how to run them (Korean)
