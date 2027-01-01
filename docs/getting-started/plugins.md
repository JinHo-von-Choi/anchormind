# 플러그인 설치 (Claude Code, Codex)

플러그인을 설치하면 AnchorMind를 쓰는 데 필요한 설정이 한 번에 들어간다. 훅만 직접 걸고 싶으면 [훅 설정](hooks.md)을 따른다.

| 들어가는 것 | Claude Code | Codex |
|-|-|-|
| MCP 연결 | 플러그인에 들어 있다. 주소와 키는 설치할 때 묻는다 | `~/.codex/config.toml`에 직접 넣는다 |
| 훅 | 세션 시작 때 기억 넣기, 종료 때 요약 저장 | 같다 |
| 스킬 | 기억 도구 사용 규칙 | 에이전트가 `get_skill_guide` 도구로 읽는다 |
| 키를 두는 곳 | 운영체제 보안 저장소 | 환경 변수 `MEMENTO_CLI_KEY` |

API 키는 어떤 플러그인 파일에도 들어가지 않는다.

## 준비

1. 관리자 화면에서 API 키를 만든다. read와 write 권한을 주고, `allowed_workspaces`에 프로젝트 이름을 넣는다. 서버가 작업 폴더를 보고 프로젝트를 고르는 순서는 [훅 설정](hooks.md#workspace가-정해지는-순서)에 있다.
2. `anchormind` 명령을 PATH에 넣는다. 저장소 최상위에서 `npm link`를 실행하거나 `npm install -g anchormind-mcp`로 설치한다. 훅이 이 명령을 실행한다.
3. 서버 주소와 키를 셸 환경 변수로 둔다.

   ```bash
   # ~/.bashrc, ~/.zshrc 또는 비밀 관리 도구가 내보내는 환경
   export MEMENTO_CLI_REMOTE="https://memento.example.com/mcp"
   export MEMENTO_CLI_KEY="<발급한 API 키>"
   ```

## Claude Code

```bash
anchormind init --target claude --write
claude plugin marketplace add ~/.anchormind/claude-code
claude plugin install anchormind@anchormind-local
```

플러그인을 켤 때 Claude Code가 두 값을 묻는다.

| 값 | 내용 | 저장되는 곳 |
|-|-|-|
| `server_url` | MCP 주소, 예: `https://memento.example.com/mcp` | `settings.json`의 `pluginConfigs` |
| `api_key` | API 키 | 운영체제 보안 저장소 |

묻는 화면 대신 명령으로 넣으려면 환경 변수의 값을 표준 입력으로 준다. 이렇게 하면 키가 셸 기록에 남지 않는다.

```bash
node -e 'process.stdout.write(JSON.stringify({ server_url: process.env.MEMENTO_CLI_REMOTE, api_key: process.env.MEMENTO_CLI_KEY }))' \
  | claude plugin configure anchormind@anchormind-local --values-stdin
```

새 세션을 열어 `/mcp`에 `anchormind`가 연결되어 있는지 본다.

- 훅도 같은 주소와 키를 쓴다. Claude Code가 `CLAUDE_PLUGIN_OPTION_SERVER_URL`, `CLAUDE_PLUGIN_OPTION_API_KEY`로 넘겨 주고, 둘 다 있으면 `MEMENTO_CLI_REMOTE`, `MEMENTO_CLI_KEY`보다 먼저 쓴다.
- `~/.claude/settings.json`에 [훅](hooks.md)을 직접 걸어 두었으면 지운다. 두 곳에 있으면 기억이 두 번 들어가고 요약도 두 번 저장된다.
- 설치하지 않고 시험하려면 저장소에서 `claude --plugin-dir integrations/claude-code`를 실행한다.
- 파일이 올바른지는 `claude plugin validate ~/.anchormind/claude-code`로 검사한다.

## Codex

```bash
anchormind init --target codex --url "$MEMENTO_CLI_REMOTE" --write
codex plugin marketplace add ~/.anchormind/codex
codex plugin add anchormind@anchormind-local
codex mcp add anchormind --url "$MEMENTO_CLI_REMOTE" --bearer-token-env-var MEMENTO_CLI_KEY
```

마지막 줄은 `~/.codex/config.toml`에 MCP 서버를 등록한다. 직접 적으면 이렇게 된다.

```toml
[mcp_servers.anchormind]
url = "https://memento.example.com/mcp"
bearer_token_env_var = "MEMENTO_CLI_KEY"
```

MCP 연결을 플러그인에 넣지 않은 이유는 Codex 플러그인의 `mcp.json`이 헤더에 환경 변수를 채워 주지 않아서다. 넣으려면 키를 파일에 그대로 적어야 한다.

설치한 뒤 Codex에서 `/hooks`를 열어 플러그인 훅을 신뢰한다고 표시한다. 신뢰하지 않은 훅은 실행되지 않는다. Codex를 실행하는 환경에 `MEMENTO_CLI_REMOTE`와 `MEMENTO_CLI_KEY`가 있어야 MCP 연결과 훅이 동작한다.

## `anchormind init` 옵션

`--write`가 없으면 만들 파일과 기존 파일과의 차이만 보여 주고 아무것도 쓰지 않는다.

| 옵션 | 하는 일 |
|-|-|
| `--target claude\|codex` | 어느 클라이언트의 플러그인을 만들지 정한다 |
| `--dir <경로>` | 만들 위치. 기본은 `~/.anchormind/claude-code`, `~/.anchormind/codex` |
| `--url <주소>` | Codex 안내에 넣을 MCP 주소 |
| `--write` | 파일을 쓴다 |
| `--force` | 내용이 다른 기존 파일도 바꾼다. 디렉터리나 심볼릭 링크는 바꾸지 않는다 |

기존 파일과 내용이 다르면 `conflict`로 표시하고 멈춘다. 직접 고친 파일이 지워지지 않게 하기 위해서다.

## 업데이트

서버 버전을 올렸으면 플러그인 파일도 다시 만든다. 직접 고친 파일이 있으면 먼저 `--write` 없이 실행해 차이를 본다.

```bash
# Claude Code (다시 시작하면 적용된다)
anchormind init --target claude --write --force
claude plugin update anchormind@anchormind-local

# Codex
anchormind init --target codex --write --force
codex plugin remove anchormind@anchormind-local
codex plugin add anchormind@anchormind-local
```

## 문제 해결

| 증상 | 확인할 것 |
|-|-|
| 세션을 시작해도 기억이 들어오지 않는다 | `which anchormind`, 키의 read 권한, 서버의 `MEMENTO_HOOK_ENDPOINTS=on` |
| 세션이 끝나도 요약이 남지 않는다 | 키의 write 권한, 서버 지표 `memento_hook_reflect_total{outcome}` |
| 다른 프로젝트의 기억이 섞인다 | 키의 `allowed_workspaces`와 `default_workspace` |
| `init`이 `conflict`로 멈춘다 | 차이를 보고 직접 고친 내용이 없으면 `--write --force`로 다시 실행한다 |
| Codex 훅이 실행되지 않는다 | `/hooks`에서 신뢰했는지, `config.toml`의 `[features]`에 `hooks = false`가 있는지 |

훅이 돌려주는 오류 코드는 [훅 설정](hooks.md#실패했을-때)에 있다.
