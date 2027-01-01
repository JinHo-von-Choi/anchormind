# Plugin Install (Claude Code, Codex)

The plugin installs everything you need to use AnchorMind in one step. If you only want the hooks, follow [Hook Setup](hooks.en.md).

| What is installed | Claude Code | Codex |
|-|-|-|
| MCP connection | Included. The address and key are asked for during installation | You add it to `~/.codex/config.toml` |
| Hooks | Load memories at session start, save a summary at session end | Same |
| Skill | Rules for using the memory tools | The agent reads them with the `get_skill_guide` tool |
| Where the key is kept | Operating system credential store | Environment variable `MEMENTO_CLI_KEY` |

The API key is never written to a plugin file.

## Preparation

1. Create an API key in the admin console. Give it read and write permission and put your project names in `allowed_workspaces`. How the server picks a project from the working folder is in [Hook Setup](hooks.en.md#how-the-workspace-is-chosen).
2. Put the `anchormind` command on PATH. Run `npm link` in the repository root, or install it with `npm install -g anchormind-mcp`. The hooks run this command.
3. Keep the server address and key in shell environment variables.

   ```bash
   # ~/.bashrc, ~/.zshrc, or the environment exported by your secret manager
   export MEMENTO_CLI_REMOTE="https://memento.example.com/mcp"
   export MEMENTO_CLI_KEY="<issued API key>"
   ```

## Claude Code

```bash
anchormind init --target claude --write
claude plugin marketplace add ~/.anchormind/claude-code
claude plugin install anchormind@anchormind-local
```

Claude Code asks for two values when you enable the plugin.

| Value | Content | Stored in |
|-|-|-|
| `server_url` | MCP address, for example `https://memento.example.com/mcp` | `pluginConfigs` in `settings.json` |
| `api_key` | API key | Operating system credential store |

To set them with a command instead, pass the environment variables on standard input. The key then stays out of your shell history.

```bash
node -e 'process.stdout.write(JSON.stringify({ server_url: process.env.MEMENTO_CLI_REMOTE, api_key: process.env.MEMENTO_CLI_KEY }))' \
  | claude plugin configure anchormind@anchormind-local --values-stdin
```

Open a new session and check that `/mcp` shows `anchormind` as connected.

- The hooks use the same address and key. Claude Code passes them as `CLAUDE_PLUGIN_OPTION_SERVER_URL` and `CLAUDE_PLUGIN_OPTION_API_KEY`. When both are set, they take precedence over `MEMENTO_CLI_REMOTE` and `MEMENTO_CLI_KEY`.
- If you added the [hooks](hooks.en.md) to `~/.claude/settings.json` by hand, remove them. With both in place, memories are loaded twice and the summary is saved twice.
- To try the plugin without installing it, run `claude --plugin-dir integrations/claude-code` in the repository.
- `claude plugin validate ~/.anchormind/claude-code` checks that the files are valid.

## Codex

```bash
anchormind init --target codex --url "$MEMENTO_CLI_REMOTE" --write
codex plugin marketplace add ~/.anchormind/codex
codex plugin add anchormind@anchormind-local
codex mcp add anchormind --url "$MEMENTO_CLI_REMOTE" --bearer-token-env-var MEMENTO_CLI_KEY
```

The last line registers the MCP server in `~/.codex/config.toml`. Written by hand, the entry looks like this.

```toml
[mcp_servers.anchormind]
url = "https://memento.example.com/mcp"
bearer_token_env_var = "MEMENTO_CLI_KEY"
```

The MCP connection is not part of the plugin because `mcp.json` in a Codex plugin does not fill environment variables into headers. You would have to write the key into the file.

After installing, open `/hooks` in Codex and mark the plugin hooks as trusted. Untrusted hooks do not run. The MCP connection and the hooks both need `MEMENTO_CLI_REMOTE` and `MEMENTO_CLI_KEY` in the environment that starts Codex.

## `anchormind init` Options

Without `--write`, it only shows the files it would create and how they differ from existing files.

| Option | What it does |
|-|-|
| `--target claude\|codex` | Chooses which client's plugin to create |
| `--dir <path>` | Where to create it. Default: `~/.anchormind/claude-code`, `~/.anchormind/codex` |
| `--url <address>` | MCP address to show in the Codex instructions |
| `--write` | Writes the files |
| `--force` | Also replaces existing files whose content differs. It does not replace directories or symbolic links |

If an existing file differs, `init` marks it as `conflict` and stops, so files you edited are not lost.

## Updating

After you upgrade the server, create the plugin files again. If you edited any of them, run the command without `--write` first to see the differences.

```bash
# Claude Code (applies after a restart)
anchormind init --target claude --write --force
claude plugin update anchormind@anchormind-local

# Codex
anchormind init --target codex --write --force
codex plugin remove anchormind@anchormind-local
codex plugin add anchormind@anchormind-local
```

## Troubleshooting

| Symptom | What to check |
|-|-|
| No memories appear at session start | `which anchormind`, read permission on the key, `MEMENTO_HOOK_ENDPOINTS=on` on the server |
| No summary is saved at session end | Write permission on the key, server metric `memento_hook_reflect_total{outcome}` |
| Memories from another project are mixed in | `allowed_workspaces` and `default_workspace` on the key |
| `init` stops with `conflict` | Look at the differences. If you made no edits, run it again with `--write --force` |
| Codex hooks do not run | Whether you trusted them in `/hooks`, and whether `[features]` in `config.toml` has `hooks = false` |

The error codes that hooks return are in [Hook Setup](hooks.en.md#when-a-hook-fails).
