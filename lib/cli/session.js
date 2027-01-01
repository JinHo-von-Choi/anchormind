/**
 * CLI: session - 세션 조회·정리·교체
 *
 * 서브명령:
 *   list [--limit N] [--workspace X]   활성 세션 목록
 *   show <참조값>                      특정 세션 상세
 *   delete <참조값>                    세션 강제 종료
 *   rotate <세션 ID> [--reason X]      세션 ID 교체 (Session Fixation 방지)
 *
 * 세션은 서버 프로세스의 메모리에 있으므로 모든 서브명령은 실행 중인 서버에 HTTP로 묻는다. --remote가 없으면
 * 이 장비의 서버(127.0.0.1:PORT)에 MEMENTO_ACCESS_KEY로 붙는다.
 * list, show, delete는 관리 API를, rotate는 그 세션으로 부르는 session_rotate 도구를 쓴다.
 *
 * 작성자: 최진호
 * 작성일: 2026-04-20
 * 수정일: 2027-01-02
 */

import { request as nodeHttpRequest }  from "node:http";
import { request as nodeHttpsRequest } from "node:https";
import { resolveFormat, renderTable, renderFieldTable, renderJson, renderCsv } from "./_format.js";
import { McpClient } from "./_mcpClient.js";

/** session_rotate의 reason 상한과 같다 */
const REASON_MAX_CHARS = 256;

/** list가 보여 주는 참조값의 모양. 실제 세션 ID는 UUID다. */
const HANDLE_PATTERN   = /^[0-9a-f]{16}$/;

/**
 * Admin HTTP 요청 실행 (GET / DELETE).
 *
 * @param {string} baseUrl   - 서버 base URL (예: http://localhost:57332)
 * @param {string} key       - Bearer 토큰
 * @param {string} method    - "GET" | "DELETE"
 * @param {string} path      - /v1/internal/model/nothing/sessions[/:id]
 * @param {number} timeoutMs
 * @returns {Promise<{ statusCode: number, body: string }>}
 */
function adminHttp(baseUrl, key, method, path, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u        = new URL(path, baseUrl);
    const protocol = u.protocol;
    const hostname = u.hostname;
    const port     = u.port ? parseInt(u.port, 10) : (protocol === "https:" ? 443 : 80);
    const reqPath  = u.pathname + u.search;
    const fn       = protocol === "https:" ? nodeHttpsRequest : nodeHttpRequest;

    const req = fn(
      {
        hostname,
        port,
        path    : reqPath,
        method,
        headers : {
          "Authorization": `Bearer ${key}`,
          "Content-Type" : "application/json",
          "Accept"       : "application/json",
        },
      },
      (res) => {
        const chunks = [];
        res.on("data",  (c) => chunks.push(c));
        res.on("end",   ()  => resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      }
    );

    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Admin request timed out after ${timeoutMs}ms`)));
    req.on("error", reject);
    req.end();
  });
}

/**
 * 세션 ID를 바꾼다. 세션을 만든 키로 불러야 한다.
 *
 * @returns {Promise<{ oldSessionId: string, newSessionId: string, expiresAt: number, reason: string }>}
 */
async function rotate({ url, key, timeoutMs }, sessionId, reason) {
  const client = new McpClient(new URL("/mcp", url).href, key, { timeoutMs, sessionId });
  const result = await client.call("session_rotate", { reason }).catch((err) => {
    if (!err.message.includes("Credential does not match the session")) throw err;
    throw new Error("이 세션을 연 키가 아닙니다. 세션을 열 때 쓴 API 키를 --key로 주세요.", { cause: err });
  });
  if (!result.newSessionId) throw new Error("서버가 새 세션 ID를 돌려주지 않았습니다.");
  return { oldSessionId: sessionId, newSessionId: result.newSessionId, expiresAt: result.expiresAt, reason };
}

/** 세션 목록 조회 */
async function fetchList({ url, key, timeoutMs }) {
  const resp = await adminHttp(url, key, "GET", "/v1/internal/model/nothing/sessions", timeoutMs);
  if (resp.statusCode !== 200) {
    throw new Error(`Admin GET /sessions failed (HTTP ${resp.statusCode}): ${resp.body.slice(0, 200)}`);
  }
  return JSON.parse(resp.body);
}

/** 세션 상세 조회 */
async function fetchShow({ url, key, timeoutMs }, sessionId) {
  const path = `/v1/internal/model/nothing/sessions/${sessionId}`;
  const resp = await adminHttp(url, key, "GET", path, timeoutMs);
  if (resp.statusCode === 404) return null;
  if (resp.statusCode !== 200) {
    throw new Error(`Admin GET /sessions/${sessionId} failed (HTTP ${resp.statusCode}): ${resp.body.slice(0, 200)}`);
  }
  return JSON.parse(resp.body);
}

/** 세션 삭제 */
async function fetchDelete({ url, key, timeoutMs }, sessionId) {
  const path = `/v1/internal/model/nothing/sessions/${sessionId}`;
  const resp = await adminHttp(url, key, "DELETE", path, timeoutMs);
  if (resp.statusCode === 404) return { ok: false, reason: "Session not found" };
  if (resp.statusCode !== 200) {
    throw new Error(`Admin DELETE /sessions/${sessionId} failed (HTTP ${resp.statusCode}): ${resp.body.slice(0, 200)}`);
  }
  return JSON.parse(resp.body);
}

/** epoch ms → ISO string. 없으면 "--" */
function fmtTs(ts) {
  if (!ts) return "--";
  return new Date(ts).toISOString();
}

/** 세션 레코드를 표시용 plain 객체로 변환 */
function formatSessionRow(s) {
  return {
    sessionId      : s.sessionId,
    type           : s.type           ?? "--",
    authenticated  : String(s.authenticated ?? false),
    keyId          : s.keyId          ?? "--",
    workspace      : s.workspace      ?? "--",
    createdAt      : fmtTs(s.createdAt),
    expiresAt      : fmtTs(s.expiresAt),
    lastAccessedAt : fmtTs(s.lastAccessedAt),
  };
}

const LIST_COLUMNS = ["sessionId", "type", "authenticated", "keyId", "workspace", "createdAt", "expiresAt", "lastAccessedAt"];

/** list 서브명령 */
async function cmdList(args, target) {
  const limit     = args.limit ? parseInt(args.limit, 10) : undefined;
  const workspace = args.workspace ?? null;
  const fmt       = resolveFormat(args);

  let sessions = (await fetchList(target)).sessions ?? [];
  if (workspace) sessions = sessions.filter(s => s.workspace === workspace);

  if (limit !== undefined && !isNaN(limit)) {
    sessions = sessions.slice(0, limit);
  }

  const rows = sessions.map(formatSessionRow);

  if (fmt === "json") {
    console.log(renderJson(rows));
    return;
  }

  if (fmt === "csv") {
    console.log(rows.length > 0 ? renderCsv(rows, LIST_COLUMNS) : "(no data)");
    return;
  }

  console.log(rows.length > 0 ? renderTable(rows, LIST_COLUMNS) : "(no active sessions)");
}

/** show 서브명령 */
async function cmdShow(args, target) {
  const sessionId = args._[1];
  if (!sessionId) {
    console.error("Usage: memento-mcp session show <ref>");
    process.exit(1);
  }

  const fmt  = resolveFormat(args);
  const data = await fetchShow(target, sessionId);

  if (!data) {
    console.error(`Session not found: ${sessionId}`);
    process.exit(1);
  }

  if (fmt === "json") {
    console.log(renderJson(data));
    return;
  }

  const fieldObj = {
    sessionId      : data.sessionId      ?? sessionId,
    type           : data.type           ?? "--",
    authenticated  : String(data.authenticated ?? false),
    keyId          : data.keyId          ?? "--",
    createdAt      : fmtTs(data.createdAt),
    expiresAt      : fmtTs(data.expiresAt),
    lastAccessedAt : fmtTs(data.lastAccessedAt),
    workspace      : data.workspace      ?? "--",
    mode           : data.mode           ?? "--",
  };

  if (fmt === "csv") {
    console.log(renderCsv([fieldObj], Object.keys(fieldObj)));
    return;
  }

  console.log(`Session: ${fieldObj.sessionId}`);
  console.log(renderFieldTable(fieldObj));

  if (Array.isArray(data.searchEvents) && data.searchEvents.length > 0) {
    console.log(`\nRecent search events (${data.searchEvents.length}):`);
    console.log(renderTable(data.searchEvents, ["id", "query_type", "result_count", "latency_ms", "created_at"]));
  }
}

/** delete 서브명령 */
async function cmdDelete(args, target) {
  const sessionId = args._[1];
  if (!sessionId) {
    console.error("Usage: memento-mcp session delete <ref>");
    process.exit(1);
  }

  const fmt    = resolveFormat(args);
  const result = await fetchDelete(target, sessionId);

  if (fmt === "json") {
    console.log(renderJson(result));
    return;
  }

  if (result.ok) {
    console.log(`Session ${sessionId} deleted.`);
  } else {
    console.error(`Failed: ${result.reason ?? "unknown error"}`);
    process.exit(1);
  }
}

/** rotate 서브명령 */
async function cmdRotate(args, target) {
  const sessionId = args._[1];
  if (!sessionId) {
    console.error("Usage: memento-mcp session rotate <sessionId> [--reason X]");
    process.exit(1);
  }

  if (HANDLE_PATTERN.test(sessionId)) {
    console.error("list에 나온 참조값으로는 바꿀 수 없습니다. 클라이언트가 MCP-Session-Id 헤더로 보내는 세션 ID를 넣으세요.");
    process.exit(1);
  }

  const reason = (typeof args.reason === "string" && args.reason.trim())
    ? args.reason.trim().slice(0, REASON_MAX_CHARS)
    : "user_request";

  const fmt    = resolveFormat(args);
  const result = await rotate(target, sessionId, reason);

  if (fmt === "json") {
    console.log(renderJson(result));
    return;
  }

  const fieldObj = {
    oldSessionId : result.oldSessionId,
    newSessionId : result.newSessionId,
    expiresAt    : fmtTs(result.expiresAt),
    reason       : result.reason,
  };

  if (fmt === "csv") {
    console.log(renderCsv([fieldObj], Object.keys(fieldObj)));
    return;
  }

  console.log(`Session rotated: ${fieldObj.oldSessionId} -> ${fieldObj.newSessionId}`);
  console.log(renderFieldTable(fieldObj));
}

export const usage = [
  "Usage: memento-mcp session <subcommand> [options]",
  "",
  "Manage active sessions of a running server.",
  "",
  "Subcommands:",
  "  list                              List active sessions",
  "  show <ref>                        Show session detail (<ref> is the sessionId column of list)",
  "  delete <ref>                      Force-close a session",
  "  rotate <sessionId> [--reason X]   Issue a new session ID (needs the real MCP-Session-Id and the key that opened it)",
  "",
  "Options:",
  "  --limit N                  Max sessions to return (list only)",
  "  --workspace X              Filter by workspace (list only)",
  "  --reason X                 Rotate reason (rotate only, default: user_request)",
  "  --format table|json|csv    Output format (default: table if TTY, json otherwise)",
  "  --json                     Shorthand for --format json",
  "  --remote <URL>             Server URL (default: http://127.0.0.1:<PORT>, env: MEMENTO_CLI_REMOTE)",
  "  --key <KEY>                Bearer token (default without --remote: MEMENTO_ACCESS_KEY, env: MEMENTO_CLI_KEY)",
  "  --timeout <ms>             Request timeout in ms (default: 30000)",
  "",
  "Examples:",
  "  memento-mcp session list",
  "  memento-mcp session list --workspace my-project --format json",
  "  memento-mcp session show 0123456789abcdef",
  "  memento-mcp session delete 0123456789abcdef",
  "  memento-mcp session rotate 6f1c2a34-... --reason suspected_leak --key mmcp_xxx",
  "  memento-mcp session list --remote https://memento.example.com --key mmcp_xxx",
].join("\n");

export default async function session(args) {
  const sub = args._[0];

  if (!sub || args.help || args.h) {
    console.log(usage);
    process.exit(0);
  }

  const target = await resolveTarget(args);
  if (!target.key) {
    console.error(target.local
      ? "MEMENTO_ACCESS_KEY가 비어 있습니다. --key <KEY>로 마스터 키를 주세요."
      : "--remote 사용 시 --key <KEY> 또는 MEMENTO_CLI_KEY 환경변수가 필요합니다.");
    process.exit(1);
  }

  try {
    await runSubcommand(sub, args, target);
  } catch (err) {
    if (err.code !== "ECONNREFUSED") throw err;
    throw new Error(`서버에 연결하지 못했습니다(${target.url}). 서버가 켜져 있는지 확인하거나 --remote로 주소를 주세요.`, { cause: err });
  }
}

/**
 * 요청을 보낼 서버. 원격 주소가 없으면 이 장비의 서버다. 원격 서버에는 로컬 마스터 키를 보내지 않는다.
 *
 * @returns {Promise<{ url: string, key: string|undefined, timeoutMs: number, local: boolean }>}
 */
async function resolveTarget(args) {
  const remote    = args.remote || process.env.MEMENTO_CLI_REMOTE;
  const key       = args.key    || process.env.MEMENTO_CLI_KEY;
  const timeoutMs = args.timeout ? parseInt(args.timeout, 10) : 30_000;
  if (remote) return { url: remote, key, timeoutMs, local: false };
  const { PORT, ACCESS_KEY } = await import("../config.js");
  return { url: `http://127.0.0.1:${PORT}`, key: key || ACCESS_KEY, timeoutMs, local: true };
}

async function runSubcommand(sub, args, target) {
  switch (sub) {
    case "list":
      await cmdList(args, target);
      break;
    case "show":
      await cmdShow(args, target);
      break;
    case "delete":
      await cmdDelete(args, target);
      break;
    case "rotate":
      await cmdRotate(args, target);
      break;
    default:
      console.error(`Unknown subcommand: ${sub}`);
      console.error('Available: list, show, delete, rotate. Run "memento-mcp session --help" for usage.');
      process.exit(1);
  }
}
