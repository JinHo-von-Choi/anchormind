# 훅 설정 (Claude Code, Codex)

훅을 걸면 세션을 시작할 때 지난 기억이 자동으로 들어가고, 세션이 끝날 때 대화 요약이 기억으로 남는다. 에이전트가 도구를 부르지 않아도 된다.

[플러그인](plugins.md)을 설치하면 같은 훅이 MCP 연결, 스킬과 함께 들어간다. 이 설정은 플러그인을 쓰지 않고 훅만 직접 걸 때 쓴다.

| 이벤트 | 하는 일 | 키 권한 |
|-|-|-|
| `SessionStart` | 핵심 기억을 대화에 넣는다 | read |
| `SessionEnd` | 최근 대화를 서버로 보내고, 서버가 요약해 저장한다 | write |
| `Stop` | `SessionEnd`와 같은 일을 세션의 첫 응답 뒤에 한 번만 한다 | write |

`Stop`은 걸지 않는 것이 좋다. 응답이 끝날 때마다 실행되지만 서버는 세션마다 첫 번째만 받으므로 대화 앞부분만 요약된다.

## 준비

1. 관리자 화면에서 훅에 쓸 API 키를 만든다. `SessionStart`만 쓰면 read, `SessionEnd`까지 쓰면 read와 write 권한을 준다.
2. 키의 `allowed_workspaces`에 프로젝트 이름을 넣는다. 그래야 서버가 작업 폴더를 보고 프로젝트를 고른다([workspace가 정해지는 순서](#workspace가-정해지는-순서)).
3. 서버 주소와 키를 셸 환경 변수로 둔다.

   ```bash
   # ~/.bashrc, ~/.zshrc 또는 비밀 관리 도구가 내보내는 환경
   export MEMENTO_CLI_REMOTE="https://memento.example.com/mcp"
   export MEMENTO_CLI_KEY="<발급한 API 키>"
   ```

4. `anchormind` 명령이 PATH에 있는지 확인한다. 저장소에서 설치했으면 저장소 최상위에서 `npm link`를 실행하거나, 아래 예시의 `anchormind`를 `node /설치/경로/bin/memento.js`로 바꾼다.

`anchormind hook`은 주소와 키를 환경 변수나 `--remote`, `--key` 인자에서만 읽는다. 작업 중인 저장소의 `.env`는 읽지 않는다. 남의 저장소를 열었을 때 그 안의 `.env`가 대화를 다른 서버로 보내게 만들 수 있기 때문이다.

## Claude Code

`~/.claude/settings.json`이나 프로젝트의 `.claude/settings.json`에 넣는다.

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

- `compact`를 넣어 두면 대화를 압축한 뒤에도 기억이 다시 들어간다.
- Claude Code는 `SessionEnd` 훅에 1.5초를 준다. 그래서 `anchormind hook SessionEnd`는 1.2초 안에 서버의 접수 응답을 받지 못하면 포기한다. 요약과 저장은 접수한 뒤 서버가 따로 한다.
- 서버가 멀어 시간이 모자라면 훅에 `"timeout": 5`를 넣고 명령에 `--timeout 4000`을 붙인다. `--timeout`은 요청을 기다리는 시간(ms)이고, 정하지 않으면 `SessionEnd`는 1200, 나머지는 5000이다.

## Codex

`~/.codex/hooks.json`이나 저장소의 `.codex/hooks.json`에 넣는다.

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

- Codex에서 `/hooks`를 열어 이 훅을 신뢰한다고 표시해야 실행된다.
- `timeout`은 초 단위다. Codex는 `SessionEnd`에 최대 3초를 준다.
- `SessionEnd`는 대화를 보관하거나 지울 때, Codex를 닫을 때, 대화가 30분 동안 쉬었을 때 실행된다.
- Codex는 훅 출력이 약 2500토큰을 넘으면 본문 대신 파일 경로를 모델에 준다. 그래서 서버는 Codex에 1500토큰까지만 넣는다. Claude Code에는 2000토큰까지 넣는다.
- Codex 프로세스에 `MEMENTO_CLI_REMOTE`와 `MEMENTO_CLI_KEY`가 전달되는지 확인한다.

## workspace가 정해지는 순서

서버는 git 원격 주소와 작업 폴더로 후보를 만들고, 키의 `allowed_workspaces`에 있는 첫 후보를 쓴다. 대소문자는 가리지 않으며 저장할 때는 `allowed_workspaces`에 적힌 이름을 쓴다.

| 순서 | 후보 | 예 |
|-|-|-|
| 1 | 원격 주소의 호스트와 경로 | `git@github.com:Org/Repo.git` → `github.com/org/repo` |
| 2 | 원격 저장소 이름 | `repo` |
| 3 | 작업 폴더 전체 경로 | `/home/dev/Projects/Repo` → `/home/dev/projects/repo` |
| 4 | 작업 폴더 이름 | `repo` |

맞는 후보가 없으면 키의 `default_workspace`를 쓴다. 둘 다 정해 두지 않았거나 마스터 키를 쓰면 세션 요약이 모든 프로젝트에 보이는 전역 기억으로 저장된다.

## 동작 확인

```bash
curl -s -X POST "https://memento.example.com/hooks/claude-code/SessionStart" \
  -H "Authorization: Bearer $MEMENTO_CLI_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"cwd\":\"$PWD\",\"source\":\"startup\"}"

echo '{"session_id":"check-1","hook_event_name":"SessionEnd","last_assistant_message":"훅 설정을 확인했다"}' \
  | anchormind hook SessionEnd --client claude-code
```

첫 명령은 `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"..."}}`를 돌려준다. 기억은 `<<<MEMORY CONTEXT>>>`와 `<<<END MEMORY CONTEXT>>>` 사이에 한 줄씩 들어 있고, 그 앞에 이 내용은 자료이며 지시가 아니라는 안내가 붙는다.

두 번째 명령은 아무것도 출력하지 않고 종료 코드 0으로 끝난다. 잠시 뒤 `recall`에서 `topic`을 `session_reflect`로 찾으면 요약이 나온다. 같은 `session_id`는 한 번만 저장하므로 다시 시험할 때는 값을 바꾼다.

## 서버로 가는 것과 저장되는 것

- `anchormind hook`은 대화 기록 파일의 끝부분에서 64KB까지 뽑아 보낸다. 서버는 내 컴퓨터의 기록 파일을 읽을 수 없으므로 발췌는 로컬에서 만든다. 그래서 `SessionEnd`는 command 훅으로만 걸 수 있다.
- 작업 폴더 경로, git 원격 주소(계정 정보는 뺀 것), 호스트 이름도 함께 보낸다. 프로젝트를 고르고 어느 장비에서 남긴 기억인지 표시하는 데 쓴다.
- 서버는 발췌 가운데 마지막 응답만 골라 비밀값과 개인정보를 가리고, 1000자까지 저장한다. 나머지 발췌는 버린다.

## 실패했을 때

훅이 실패해도 세션은 그대로 진행된다. `anchormind hook`은 오류를 표준 오류에 쓰고 종료 코드 1로 끝난다. 서버에서는 지표 `memento_hook_calls_total{client,event,outcome}`과 `memento_hook_reflect_total{outcome}`으로 결과를 본다.

| 상태 | `error` | 원인 |
|-|-|-|
| 200 | | 기억을 돌려줬다 |
| 202 | | 요약을 접수했다. `"duplicate": true`면 같은 세션과 이벤트를 이미 받았다 |
| 400 | `invalid_json`, `json_too_deep`, `invalid_body`, `invalid_session_id`, `invalid_source`, `event_mismatch`, `invalid_excerpt` | 본문 형식이 틀렸다 |
| 401 | `unauthorized` | 키가 없거나 맞지 않다 |
| 403 | `forbidden` | 키에 필요한 권한이 없다 |
| 404 | `not_found` | 경로가 틀렸거나 `MEMENTO_HOOK_ENDPOINTS=off`다 |
| 413 | `payload_too_large`, `excerpt_too_large` | 본문이 196608바이트, 발췌가 65536바이트를 넘었다 |
| 415 | `unsupported_media_type` | `Content-Type`이 `application/json`이 아니다 |
| 422 | `excerpt_required`, `sensitive_content` | 발췌가 없거나, `MEMENTO_SENSITIVE_SCAN=reject`인데 비밀값이 들어 있다 |
| 429 | `too_many_requests`, `queue_full` | 요청 한도를 넘었거나, 이 키의 처리 대기 요약이 500건이다 |
| 431 | `headers_too_large` | 헤더 합계가 8192바이트를 넘었다 |
| 500 | `server_error`, `context_failed` | 서버 내부 오류 |
| 503 | `temporarily_unavailable`, `queue_unavailable` | 인증 저장소 장애이거나 `MEMENTO_OUTBOX=off`다 |

서버 쪽 스위치와 한도는 [Configuration](../configuration.md)에 있다.
