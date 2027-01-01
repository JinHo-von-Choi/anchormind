# 클라이언트별 연결

AnchorMind는 Streamable HTTP로 통신하는 MCP 서버다. 어느 클라이언트든 아래 두 값을 넣으면 연결된다.

| 값 | 내용 |
|-|-|
| 서버 주소 | `http://localhost:57332/mcp`, 다른 컴퓨터에서 접속하면 그 서버의 주소 |
| 헤더 | `Authorization: Bearer <액세스 키>` |

액세스 키로는 관리자 화면에서 만든 API 키(`mmcp_…`)를 쓴다. 혼자 쓰면 마스터 키(`MEMENTO_ACCESS_KEY`)도 되지만, 마스터 키는 모든 기억과 관리 기능에 접근하므로 여러 에이전트나 사람이 쓰면 API 키를 나눠 준다. 도구는 API 키로 18개, 마스터 키로 22개가 보인다.

| 클라이언트 | 설정하는 곳 | 인증 |
|-|-|-|
| Claude Code | `claude mcp add` 명령 또는 프로젝트의 `.mcp.json` | 헤더 |
| Codex CLI, Codex Desktop | `~/.codex/config.toml` | 환경 변수의 키 |
| Cursor | `.cursor/mcp.json` 또는 `~/.cursor/mcp.json` | 헤더 |
| VS Code GitHub Copilot | `.vscode/mcp.json`(최상위 키가 `mcpServers`가 아니라 `servers`) | 헤더 |
| Windsurf | `~/.codeium/windsurf/mcp_config.json`(주소 항목 이름은 `serverUrl`) | 헤더 |
| Continue | `~/.continue/config.yaml` | 헤더 |
| Claude.ai 웹, Claude Desktop | 설정의 Connectors에서 Add custom connector | OAuth |
| ChatGPT | 개발자 모드의 앱 추가 | OAuth |

## Claude Code

```bash
claude mcp add anchormind http://localhost:57332/mcp \
  --transport http \
  --scope user \
  --header "Authorization: Bearer YOUR_ACCESS_KEY"
```

`--transport http`를 빼면 로컬 명령(stdio)으로 등록되어 연결되지 않는다. 등록한 뒤 `claude mcp list`에 `Connected`가 나오면 Claude Code를 다시 시작한다. `claude mcp get anchormind`로 설정을 보고, `claude mcp remove anchormind --scope user`로 지운다.

`--scope`로 어디까지 쓸지 정한다.

| 쓰는 범위 | 스코프 | 저장되는 곳 |
|-|-|-|
| 내 모든 프로젝트 | `--scope user` | `~/.claude.json` |
| 지금 폴더에서만 | `--scope local`(기본값) | `~/.claude.json` |
| 프로젝트를 함께 쓰는 팀 | `--scope project` | 저장소의 `.mcp.json` |

`.mcp.json`은 직접 써도 된다. 저장소에 커밋하는 파일이므로 키 대신 환경 변수 이름을 적는다.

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

`~/.claude/settings.json`의 `mcpServers`에 적은 서버는 Claude Code가 읽지 않는다. MCP 연결과 훅, 스킬을 한 번에 넣으려면 [플러그인](plugins.md)을 설치한다.

## Codex

`~/.codex/config.toml`에 키가 들어 있는 환경 변수의 이름을 적는다.

```toml
[mcp_servers.anchormind]
url = "http://localhost:57332/mcp"
bearer_token_env_var = "MEMENTO_CLI_KEY"
```

명령으로 넣어도 된다.

```bash
codex mcp add anchormind --url http://localhost:57332/mcp --bearer-token-env-var MEMENTO_CLI_KEY
```

Codex는 MCP 도구를 모델에 바로 보여 주지 않고 모델이 도구를 검색해야 찾게 한다. 그래서 연결만 해 두면 "지난번에 뭘 했지?"처럼 직접 묻지 않는 한 기억을 쓰지 않는다. 아래의 [지침](#기억-도구를-스스로-쓰게-하기)이나 [훅](hooks.md)을 함께 설정한다.

## Claude.ai 웹, Claude Desktop, ChatGPT

이 서비스들은 자기 서버에서 접속하므로 AnchorMind가 외부에서 닿는 HTTPS 주소에 있어야 한다. 서버의 `MEMENTO_PUBLIC_URL`에 그 주소(예: `https://memento.example.com`)를 적고, 커넥터를 추가할 때 아래 값을 넣는다.

| 항목 | 값 |
|-|-|
| 서버 URL | `https://memento.example.com/mcp` |
| OAuth 클라이언트 ID | 알아보기 쉬운 이름, 예: `claude-web` |
| OAuth 클라이언트 시크릿 | API 키(`mmcp_…`) |

- API 키는 시크릿에 넣는다. 클라이언트 ID에 넣으면 `invalid_client`로 거부된다.
- 시크릿을 비우면 어느 키의 기억을 쓸지 알 수 없어 연결이 거부된다.
- 웹 클라이언트는 작업 폴더를 알려 주지 않는다. 키에 `default_workspace`를 정해 두면 workspace를 빠뜨린 저장도 그 프로젝트로 들어간다.

`claude.ai`, `chatgpt.com`, `platform.openai.com`, `copilot.microsoft.com`, `gemini.google.com`으로 돌아가는 요청은 동의 화면 없이 승인한다. 다른 서비스는 `OAUTH_TRUSTED_ORIGINS`에 origin을 더한다.

### 클라이언트를 직접 등록하기

동적 클라이언트 등록(RFC 7591)을 쓰는 프로그램은 `POST /register`로 등록한다. 이때 API 키를 `Authorization: Bearer`로 함께 보내면 그 키에 묶인 클라이언트가 된다. 키에 묶인 클라이언트는 연결할 때마다 동의 화면을 거치고, `POST /token`에 같은 키를 `client_secret`이나 Basic 인증으로 보내야 한다. 보내지 않으면 401 `invalid_client`가 온다.

등록은 프로세스마다 시간당 `MEMENTO_DCR_MAX_PER_HOUR`건(기본 100, 0이면 무제한)까지 받는다. 넘으면 429와 함께 `Retry-After`에 기다릴 초가 온다. 키에 묶인 등록은 한도를 따로 센다.

## 프로젝트와 장비 알리기

키 하나를 여러 프로젝트나 여러 장비에서 쓰면 헤더를 더한다.

| 헤더 | 값 | 효과 |
|-|-|-|
| `X-Memento-Workspace` | 프로젝트 이름(git 최상위 폴더 이름) | 에이전트가 workspace를 빠뜨려도 이 프로젝트에 저장하고 찾는다 |
| `X-Memento-Device` | 장비 이름 | 다른 장비에서 저장한 사실을 찾으면 다시 확인하라는 표시가 붙는다 |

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

프로젝트마다 다른 값이므로 `.mcp.json`이나 `.cursor/mcp.json` 같은 프로젝트 설정에 넣는다. 한글 이름은 퍼센트 인코딩으로 적는다. 작업 폴더를 알려 주는(`roots`) 클라이언트는 헤더가 없어도 서버가 폴더를 물어 workspace를 정한다.

## 기억 도구를 스스로 쓰게 하기

연결만 하면 에이전트는 필요하다고 판단할 때만 기억을 쓴다. 매번 쓰게 하는 방법은 두 가지이고 함께 써도 된다.

1. [플러그인](plugins.md)이나 [훅](hooks.md)을 설치한다. 세션을 시작할 때 기억이 자동으로 들어가고 끝날 때 요약이 남는다. Claude Code와 Codex에서 쓸 수 있다.
2. 지침 파일에 아래 내용을 넣는다. Claude Code는 `CLAUDE.md`, Codex는 `~/.codex/AGENTS.md`나 프로젝트의 `AGENTS.md`다.

   ```markdown
   # AnchorMind 기억

   AnchorMind MCP 서버(`anchormind`)가 연결돼 있다. 도구가 목록에 바로 보이지 않으면 도구 검색으로 `anchormind`를 찾아 쓴다.

   - 작업을 시작하면 먼저 `context`로 지난 기억을 불러온다.
   - 과거 작업, 설정, 오류를 다루기 전에 `recall`로 관련 기억을 찾는다.
   - 결정, 해결한 오류의 원인과 해법, 사용자 선호가 확정되면 `remember`로 저장한다.
   - 작업을 마치면 `reflect`로 요약을 남긴다. 다른 작업에서도 쓸 교훈은 `lessons`에 상황(cue), 할 일(lesson), 근거(evidence)로 적는다.
   ```

도구가 안 보이면 `anchormind context recall remember reflect`처럼 넓게 검색하고 결과 수를 20 이상으로 준다. 더 자세한 사용 규칙은 에이전트가 `get_skill_guide` 도구로 읽을 수 있다.

## 연결이 안 될 때

| 증상 | 확인할 것 |
|-|-|
| `claude mcp list`에 서버가 없다 | `settings.json`에 적었는지 확인하고 `claude mcp add`로 다시 등록한다 |
| `Connected`가 아니다 | `curl http://localhost:57332/health`에 응답이 오는지 본다 |
| `401 Unauthorized` | 키가 맞는지, 관리자 화면에서 키가 활성 상태인지 본다 |
| `404 Session not found` | 세션이 만료됐거나 키가 꺼졌다. 클라이언트를 다시 연결한다 |

그 밖의 증상은 [문제 해결](troubleshooting.md)에 있다.
