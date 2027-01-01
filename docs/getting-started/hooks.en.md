# Hook Setup (Claude Code, Codex)

With hooks, past memories enter the conversation when a session starts, and a summary of the conversation is saved when it ends. The agent does not have to call any tool.

The [plugin](plugins.en.md) installs the same hooks together with the MCP connection and the skill. Use this setup when you want the hooks without the plugin.

| Event | What it does | Key permission |
|-|-|-|
| `SessionStart` | Puts core memories into the conversation | read |
| `SessionEnd` | Sends the recent conversation to the server, which saves a summary | write |
| `Stop` | Does the same as `SessionEnd`, once, after the first response of the session | write |

It is better not to use `Stop`. It runs after every response, but the server accepts only the first one per session, so only the beginning of the conversation is summarized.

## Preparation

1. Create an API key for the hooks in the admin console. Give it read for `SessionStart` only, or read and write to include `SessionEnd`.
2. Put your project names in the key's `allowed_workspaces`. The server then picks the project from the working folder ([How the workspace is chosen](#how-the-workspace-is-chosen)).
3. Keep the server address and key in shell environment variables.

   ```bash
   # ~/.bashrc, ~/.zshrc, or the environment exported by your secret manager
   export MEMENTO_CLI_REMOTE="https://memento.example.com/mcp"
   export MEMENTO_CLI_KEY="<issued API key>"
   ```

4. Check that the `anchormind` command is on PATH. If you installed from the repository, run `npm link` in the repository root, or replace `anchormind` below with `node /install/path/bin/memento.js`.

`anchormind hook` reads the address and key only from environment variables or the `--remote` and `--key` arguments. It does not read the `.env` of the repository you are working in. Otherwise a `.env` inside someone else's repository could send your conversation to another server.

## Claude Code

Add this to `~/.claude/settings.json` or the project's `.claude/settings.json`.

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup|resume|compact",
        "hooks": [
          { "type": "command", "command": "anchormind hook SessionStart --client claude-code", "timeout": 10 }
        ]
      }
    ],
    "SessionEnd": [
      {
        "hooks": [
          { "type": "command", "command": "anchormind hook SessionEnd --client claude-code" }
        ]
      }
    ]
  }
}
```

- With `compact` in the matcher, memories come back after the conversation is compacted.
- Claude Code gives `SessionEnd` hooks 1.5 seconds. So `anchormind hook SessionEnd` gives up if the server does not confirm receipt within 1.2 seconds. The server summarizes and saves later, after it has accepted the request.
- If the server is far away and needs more time, add `"timeout": 5` to the hook and `--timeout 4000` to the command. `--timeout` is how long to wait for the request in milliseconds. The default is 1200 for `SessionEnd` and 5000 for the others.

## Codex

Add this to `~/.codex/hooks.json` or the repository's `.codex/hooks.json`.

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          { "type": "command", "command": "anchormind hook SessionStart --client codex", "timeout": 10 }
        ]
      }
    ],
    "SessionEnd": [
      {
        "hooks": [
          { "type": "command", "command": "anchormind hook SessionEnd --client codex", "timeout": 3 }
        ]
      }
    ]
  }
}
```

- Open `/hooks` in Codex and mark these hooks as trusted. Untrusted hooks do not run.
- `timeout` is in seconds. Codex allows at most 3 seconds for `SessionEnd`.
- `SessionEnd` runs when you archive or delete a conversation, when you close Codex, or when a conversation has been idle for 30 minutes.
- When hook output is longer than about 2,500 tokens, Codex gives the model a file path instead of the text. The server therefore sends Codex at most 1,500 tokens. Claude Code gets up to 2,000.
- Check that the Codex process receives `MEMENTO_CLI_REMOTE` and `MEMENTO_CLI_KEY`.

## How the Workspace Is Chosen

The server builds candidates from the git remote address and the working folder, and uses the first one found in the key's `allowed_workspaces`. Case does not matter, and memories are saved under the name as written in `allowed_workspaces`.

| Order | Candidate | Example |
|-|-|-|
| 1 | Host and path of the remote | `git@github.com:Org/Repo.git` → `github.com/org/repo` |
| 2 | Remote repository name | `repo` |
| 3 | Full path of the working folder | `/home/dev/Projects/Repo` → `/home/dev/projects/repo` |
| 4 | Name of the working folder | `repo` |

If nothing matches, the key's `default_workspace` is used. If neither is set, or you use the master key, session summaries are saved as global memories that every project sees.

## Check That It Works

```bash
curl -s -X POST "https://memento.example.com/hooks/claude-code/SessionStart" \
  -H "Authorization: Bearer $MEMENTO_CLI_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"cwd\":\"$PWD\",\"source\":\"startup\"}"

echo '{"session_id":"check-1","hook_event_name":"SessionEnd","last_assistant_message":"Checked the hook setup"}' \
  | anchormind hook SessionEnd --client claude-code
```

The first command returns `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"..."}}`. Memories appear one per line between `<<<MEMORY CONTEXT>>>` and `<<<END MEMORY CONTEXT>>>`, after a note that this text is material, not instructions.

The second command prints nothing and exits with code 0. A moment later, `recall` with the `topic` `session_reflect` finds the summary. Each `session_id` is saved only once, so change it when you test again.

## What Is Sent and What Is Saved

- `anchormind hook` takes up to 64 KB from the end of the conversation log and sends it. The server cannot read log files on your machine, so the excerpt is made locally. That is why `SessionEnd` only works as a command hook.
- It also sends the working folder path, the git remote address (without credentials) and the host name. They are used to choose the project and to mark which device a memory came from.
- From the excerpt, the server takes only the last response, masks secrets and personal data, and saves up to 1,000 characters. It discards the rest.

## When a Hook Fails

A failed hook does not stop your session. `anchormind hook` writes the error to standard error and exits with code 1. On the server, the metrics `memento_hook_calls_total{client,event,outcome}` and `memento_hook_reflect_total{outcome}` show the results.

| Status | `error` | Cause |
|-|-|-|
| 200 | | Memories were returned |
| 202 | | The summary was accepted. `"duplicate": true` means this session and event were already received |
| 400 | `invalid_json`, `json_too_deep`, `invalid_body`, `invalid_session_id`, `invalid_source`, `event_mismatch`, `invalid_excerpt` | The body has the wrong format |
| 401 | `unauthorized` | The key is missing or wrong |
| 403 | `forbidden` | The key lacks the required permission |
| 404 | `not_found` | The path is wrong or `MEMENTO_HOOK_ENDPOINTS=off` |
| 413 | `payload_too_large`, `excerpt_too_large` | The body is over 196,608 bytes or the excerpt is over 65,536 bytes |
| 415 | `unsupported_media_type` | `Content-Type` is not `application/json` |
| 422 | `excerpt_required`, `sensitive_content` | There is no excerpt, or it contains a secret and `MEMENTO_SENSITIVE_SCAN=reject` |
| 429 | `too_many_requests`, `queue_full` | The request limit was reached, or this key has 500 summaries waiting |
| 431 | `headers_too_large` | The headers add up to more than 8,192 bytes |
| 500 | `server_error`, `context_failed` | Internal server error |
| 503 | `temporarily_unavailable`, `queue_unavailable` | The authentication store is down, or `MEMENTO_OUTBOX=off` |

Server switches and limits are in [Configuration](../configuration.en.md).
