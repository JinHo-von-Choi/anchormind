# Windows 설치

Windows에서는 WSL2의 Ubuntu에 설치하는 것을 권한다. 설치 스크립트와 문서의 명령이 모두 Bash 기준이라 그대로 쓸 수 있다. WSL2를 쓸 수 없으면 PowerShell에서 직접 설치한다. 이때 `setup.sh`는 쓸 수 없다.

## WSL2에 설치하기

1. 관리자 PowerShell에서 WSL2를 설치하고 Windows를 다시 시작한다. Ubuntu를 한 번 실행해 사용자 계정을 만든다.

   ```powershell
   wsl --install -d Ubuntu
   ```

2. Ubuntu에서 필요한 패키지를 설치하고 Node.js 24 이상을 넣는다.

   ```bash
   sudo apt update
   sudo apt install -y git curl python3 postgresql-client
   ```

3. [설치 가이드](../INSTALL.md)의 순서를 Ubuntu 안에서 그대로 따른다. 저장소는 홈 폴더(`~`) 아래에 받는다. `/mnt/c/...` 아래에 두면 파일을 읽고 쓰는 속도가 크게 떨어진다.

서버는 WSL 안에서 돌지만 Windows에서도 `http://localhost:57332`로 접속된다. Windows에 설치한 Claude Code나 Cursor에는 `http://localhost:57332/mcp`를 그대로 등록한다. Windows에서 접속되는지는 PowerShell에서 확인한다.

```powershell
Invoke-RestMethod -Uri "http://localhost:57332/health"
```

## PowerShell에서 설치하기

Node.js 24 이상과 pgvector가 들어 있는 PostgreSQL이 필요하다. PostgreSQL은 Docker Desktop으로 띄우는 것이 가장 쉽다. `psql`을 직접 쓰려면 PostgreSQL의 `bin` 폴더를 PATH에 넣는다.

```powershell
docker run -d --name anchormind-db -p 5432:5432 -e POSTGRES_PASSWORD=change-me -e POSTGRES_DB=memento -v anchormind-pgdata:/var/lib/postgresql/data pgvector/pgvector:pg15
docker exec anchormind-db psql -U postgres -d memento -c "CREATE EXTENSION IF NOT EXISTS vector"

git clone https://github.com/JinHo-von-Choi/anchormind.git
cd anchormind
npm install
Copy-Item .env.example .env
node bin/memento.js settings seal-key --write
```

`.env`에서 `MEMENTO_ACCESS_KEY`를 바꾸고 끝에 있는 임베딩 세 줄의 주석을 푼다. 값의 뜻은 [설치 가이드](../INSTALL.md)에 있다. 그다음 테이블을 만들고 서버를 띄운다.

```powershell
npm run migrate
node scripts/post-migrate-flexible-embedding-dims.js
node server.js
```

여러 프로젝트를 API 키 하나로 쓸 거라면 [설치 가이드](../INSTALL.md)의 4번에 있는 `finish-dedup-scope.mjs`도 실행한다. 접속 정보는 `$env:PGHOST = 'localhost'`처럼 정한다.

### 저장해 보기

PowerShell에서는 `ConvertTo-Json`으로 본문을 만들면 따옴표 문제가 없다.

```powershell
$url     = "http://localhost:57332/mcp"
$headers = @{ Authorization = "Bearer change-me"; "Content-Type" = "application/json" }

$init = @{
  jsonrpc = "2.0"; id = 0; method = "initialize"
  params  = @{ protocolVersion = "2025-11-25"; capabilities = @{}; clientInfo = @{ name = "powershell"; version = "1" } }
} | ConvertTo-Json -Depth 6
$res = Invoke-WebRequest -Method Post -Uri $url -Headers $headers -Body $init -UseBasicParsing
$headers["MCP-Session-Id"] = @($res.Headers["MCP-Session-Id"])[0]

$body = @{
  jsonrpc = "2.0"; id = 1; method = "tools/call"
  params  = @{ name = "remember"; arguments = @{ workspace = "first-run"; topic = "first-run"; type = "fact"; content = "The first remember call works." } }
} | ConvertTo-Json -Depth 6
Invoke-RestMethod -Method Post -Uri $url -Headers $headers -Body $body
```

한글 본문을 보낼 때 글자가 깨지면 `-Body ([Text.Encoding]::UTF8.GetBytes($body))`로 바꾼다. Windows PowerShell 5.1은 본문을 UTF-8로 보내지 않는다.

## 다른 컴퓨터의 서버에 CLI로 접속하기

환경 변수를 정하는 문법만 다르고 명령은 같다.

| 셸 | 환경 변수 |
|-|-|
| PowerShell | `$env:MEMENTO_CLI_REMOTE = 'https://memento.example.com/mcp'` |
| WSL2의 Bash | `export MEMENTO_CLI_REMOTE=https://memento.example.com/mcp` |

`MEMENTO_CLI_KEY`도 같은 방법으로 정한다. PowerShell에서는 값에 `$`가 있으면 큰따옴표 안에서 변수로 읽히므로 작은따옴표로 감싼다.

```powershell
node bin/memento.js stats
node bin/memento.js recall "검색어"
```

## 컴퓨터를 켤 때 자동으로 시작하기

Docker로 계속 운영하면 된다. Docker Desktop 설정에서 "Start Docker Desktop when you sign in"을 켜고 compose에 `restart: unless-stopped`를 두면 로그인한 뒤 서버가 다시 뜬다. 설정은 [Production Docker](../operations/production-docker.md)에 있다.
