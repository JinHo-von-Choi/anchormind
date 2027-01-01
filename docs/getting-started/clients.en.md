# Connecting Clients

AnchorMind is an MCP server that speaks Streamable HTTP. Any client connects with these two values.

| Value | Content |
|-|-|
| Server URL | `http://localhost:57332/mcp`, or the server's address when you connect from another machine |
| Header | `Authorization: Bearer <access key>` |

Use an API key (`mmcp_…`) created in the admin console as the access key. The master key (`MEMENTO_ACCESS_KEY`) also works if you are the only user, but it can reach every memory and every admin function. Give out API keys when several agents or people use the server. An API key sees 18 tools and the master key sees 22.

| Client | Where to configure | Authentication |
|-|-|-|
| Claude Code | `claude mcp add` command or `.mcp.json` in the project | Header |
| Codex CLI, Codex Desktop | `~/.codex/config.toml` | Key in an environment variable |
| Cursor | `.cursor/mcp.json` or `~/.cursor/mcp.json` | Header |
| GitHub Copilot in VS Code | `.vscode/mcp.json` (the top-level key is `servers`, not `mcpServers`) | Header |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` (the URL field is `serverUrl`) | Header |
| Continue | `~/.continue/config.yaml` | Header |
| Claude.ai web, Claude Desktop | Add custom connector under Connectors in Settings | OAuth |
| ChatGPT | Add an app in developer mode | OAuth |

## Claude Code

```bash
claude mcp add anchormind http://localhost:57332/mcp \
  --transport http \
  --scope user \
  --header "Authorization: Bearer YOUR_ACCESS_KEY"
```

Without `--transport http`, the server is registered as a local command (stdio) and does not connect. When `claude mcp list` shows `Connected`, restart Claude Code. `claude mcp get anchormind` shows the settings and `claude mcp remove anchormind --scope user` removes them.

`--scope` decides where the registration applies.

| Where it applies | Scope | Stored in |
|-|-|-|
| All my projects | `--scope user` | `~/.claude.json` |
| This folder only | `--scope local` (default) | `~/.claude.json` |
| A team that shares the project | `--scope project` | `.mcp.json` in the repository |

You can also write `.mcp.json` yourself. The file is committed to the repository, so put the name of an environment variable in it instead of the key.

```json
{
  "mcpServers": {
    "anchormind": {
      "type": "http",
      "url": "http://localhost:57332/mcp",
      "headers": {
        "Authorization": "Bearer ${ANCHORMIND_KEY}"
      }
    }
  }
}
```

Claude Code does not read servers listed under `mcpServers` in `~/.claude/settings.json`. To install the MCP connection, hooks and skill together, use the [plugin](plugins.en.md).

## Codex

In `~/.codex/config.toml`, write the name of the environment variable that holds the key.

```toml
[mcp_servers.anchormind]
url = "http://localhost:57332/mcp"
bearer_token_env_var = "MEMENTO_CLI_KEY"
```

Or add it with a command.

```bash
codex mcp add anchormind --url http://localhost:57332/mcp --bearer-token-env-var MEMENTO_CLI_KEY
```

Codex does not show MCP tools to the model directly. The model has to search for them. With only the connection, it does not use memory unless you ask directly, as in "what did we do last time?". Also set up the [instructions](#make-the-agent-use-memory-on-its-own) below or the [hooks](hooks.en.md).

## Claude.ai Web, Claude Desktop, ChatGPT

These services connect from their own servers, so AnchorMind must be at an HTTPS address reachable from the internet. Set `MEMENTO_PUBLIC_URL` on the server to that address (for example `https://memento.example.com`), then enter these values when you add the connector.

| Field | Value |
|-|-|
| Server URL | `https://memento.example.com/mcp` |
| OAuth client ID | A name you will recognize, such as `claude-web` |
| OAuth client secret | An API key (`mmcp_…`) |

- Put the API key in the secret. In the client ID it is rejected with `invalid_client`.
- If the secret is empty, the server cannot tell whose memory to use and refuses the connection.
- Web clients do not report a working folder. Set `default_workspace` on the key so that saves without a workspace go to that project.

Requests that return to `claude.ai`, `chatgpt.com`, `platform.openai.com`, `copilot.microsoft.com` or `gemini.google.com` are approved without a consent screen. Add the origin of any other service to `OAUTH_TRUSTED_ORIGINS`.

### Registering a client yourself

Programs that use dynamic client registration (RFC 7591) register with `POST /register`. If they send an API key as `Authorization: Bearer`, the client is bound to that key. A key-bound client goes through the consent screen every time it connects, and must send the same key to `POST /token` as `client_secret` or through Basic authentication. Otherwise it gets 401 `invalid_client`.

Each process accepts up to `MEMENTO_DCR_MAX_PER_HOUR` registrations per hour (default 100, 0 for no limit). Above that it returns 429, and `Retry-After` gives the seconds to wait. Key-bound registrations are counted separately.

## Telling the Server the Project and Device

When one key serves several projects or devices, add these headers.

| Header | Value | Effect |
|-|-|-|
| `X-Memento-Workspace` | Project name (the git top-level folder name) | Calls that leave out the workspace still save to and search this project |
| `X-Memento-Device` | Device name | Facts saved on another device come with a note to check them again |

```json
{
  "mcpServers": {
    "anchormind": {
      "type": "http",
      "url": "http://localhost:57332/mcp",
      "headers": {
        "Authorization": "Bearer ${ANCHORMIND_KEY}",
        "X-Memento-Workspace": "my-project",
        "X-Memento-Device": "laptop"
      }
    }
  }
}
```

The value differs per project, so put it in a project file such as `.mcp.json` or `.cursor/mcp.json`. Percent-encode non-ASCII names. If a client reports its working folders (`roots`), the server asks for the folder and sets the workspace without a header.

## Make the Agent Use Memory on Its Own

With only the connection, the agent uses memory when it decides to. There are two ways to make it use memory every time, and you can use both.

1. Install the [plugin](plugins.en.md) or the [hooks](hooks.en.md). Memories are loaded when a session starts and a summary is saved when it ends. This works in Claude Code and Codex.
2. Add this text to the instruction file: `CLAUDE.md` for Claude Code, `~/.codex/AGENTS.md` or the project's `AGENTS.md` for Codex.

   ```markdown
   # AnchorMind memory

   The AnchorMind MCP server (`anchormind`) is connected. If its tools are not listed, find them by searching the tools for `anchormind`.

   - At the start of a task, call `context` to load past memory.
   - Before working on past work, settings or errors, use `recall` to find related memory.
   - When a decision, the cause and fix of an error, or a user preference is settled, save it with `remember`.
   - When the task is done, leave a summary with `reflect`. Put lessons worth reusing elsewhere in `lessons` as situation (cue), action (lesson) and evidence.
   ```

If the tools do not show up, search with a broad query such as `anchormind context recall remember reflect` and a limit of 20 or more. The agent can read more detailed usage rules with the `get_skill_guide` tool.

## When It Does Not Connect

| Symptom | What to check |
|-|-|
| `claude mcp list` does not show the server | Check whether you wrote it in `settings.json`, and register it again with `claude mcp add` |
| It is not `Connected` | See whether `curl http://localhost:57332/health` answers |
| `401 Unauthorized` | Check that the key is correct and active in the admin console |
| `404 Session not found` | The session expired or the key was turned off. Reconnect the client |

Other symptoms are in [Troubleshooting](troubleshooting.md) (Korean).
