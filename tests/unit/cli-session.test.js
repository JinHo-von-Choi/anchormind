/**
 * CLI session 서브명령 시험. 임시 HTTP 서버로 보내는 요청과 출력을 확인한다.
 *
 * 작성자: 최진호
 * 작성일: 2026-04-20
 * 수정일: 2027-01-02
 */

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const PREFIX   = "/v1/internal/model/nothing/sessions";
const SESSIONS = [
  { sessionId: "aaaaaaaaaaaaaaaa", type: "streamable", authenticated: true, keyId: "k1", workspace: "ws-alpha", createdAt: 1, expiresAt: 2, lastAccessedAt: 1 },
  { sessionId: "bbbbbbbbbbbbbbbb", type: "legacy", authenticated: false, keyId: null, workspace: null, createdAt: 1, expiresAt: 2, lastAccessedAt: 1 }
];

let server;
let session;
let usage;
let requests = [];

/** 관리 API와 MCP 엔드포인트를 흉내 낸다 */
function respond(req, res, body) {
  requests.push({ method: req.method, url: req.url, headers: req.headers, body });
  const json = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
  if (req.url === "/mcp") {
    const text = JSON.stringify({ success: true, newSessionId: "new-id", expiresAt: 5 });
    return json(200, { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } });
  }
  if (req.url === PREFIX) return json(200, { sessions: SESSIONS });
  const found = SESSIONS.find(s => req.url === `${PREFIX}/${s.sessionId}`);
  if (!found) return json(404, { error: "Session not found" });
  return json(200, req.method === "DELETE" ? { ok: true } : found);
}

before(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => respond(req, res, body));
  });
  await new Promise(resolve => { server.listen(0, "127.0.0.1", resolve); });
  process.env.PORT               = String(server.address().port);
  process.env.MEMENTO_ACCESS_KEY = "local-master";
  delete process.env.MEMENTO_CLI_REMOTE;
  delete process.env.MEMENTO_CLI_KEY;
  ({ default: session, usage } = await import("../../lib/cli/session.js"));
});

after(() => { server.close(); });
beforeEach(() => { requests = []; });

/** 명령을 실행하고 출력과 종료 코드를 모은다. */
async function run(args) {
  const saved = { log: console.log, error: console.error, exit: process.exit };
  const out   = [];
  const err   = [];
  let exitCode = null;
  console.log   = (...a) => out.push(a.join(" "));
  console.error = (...a) => err.push(a.join(" "));
  process.exit  = (code) => { exitCode = code; throw new Error("EXIT"); };
  try {
    await session(args);
  } catch (e) {
    if (e.message !== "EXIT") throw e;
  } finally {
    Object.assign(console, { log: saved.log, error: saved.error });
    process.exit = saved.exit;
  }
  return { out: out.join("\n"), err: err.join("\n"), exitCode };
}

describe("CLI session", () => {
  it("--remote가 없으면 이 장비의 서버에 마스터 키로 묻는다", async () => {
    const { out, exitCode } = await run({ _: ["list"], format: "json" });
    assert.equal(exitCode, null);
    assert.equal(JSON.parse(out).length, 2);
    assert.equal(requests[0].headers.authorization, "Bearer local-master");
  });

  it("list --workspace는 그 workspace의 세션만 남긴다", async () => {
    const { out } = await run({ _: ["list"], workspace: "ws-alpha", format: "json" });
    assert.deepEqual(JSON.parse(out).map(row => [row.sessionId, row.workspace]), [["aaaaaaaaaaaaaaaa", "ws-alpha"]]);
  });

  it("show와 delete는 참조값으로 묻고, 없는 세션이면 종료 코드 1이다", async () => {
    assert.equal(JSON.parse((await run({ _: ["show", "aaaaaaaaaaaaaaaa"], format: "json" })).out).keyId, "k1");
    assert.equal(JSON.parse((await run({ _: ["delete", "aaaaaaaaaaaaaaaa"], format: "json" })).out).ok, true);
    assert.deepEqual(requests.map(r => r.method), ["GET", "DELETE"]);
    assert.equal((await run({ _: ["show", "cccccccccccccccc"], format: "json" })).exitCode, 1);
  });

  it("원격 주소만 주면 로컬 마스터 키를 보내지 않고 키를 요구한다", async () => {
    const { err, exitCode } = await run({ _: ["list"], remote: `http://127.0.0.1:${process.env.PORT}` });
    assert.equal(exitCode, 1);
    assert.match(err, /--key/);
    assert.equal(requests.length, 0);
  });

  it("서버가 꺼져 있으면 주소와 할 일을 알린다", async () => {
    await assert.rejects(run({ _: ["list"], remote: "http://127.0.0.1:1", key: "k" }), /연결하지 못했습니다\(http:\/\/127\.0\.0\.1:1\)/);
  });

  it("모르는 서브명령은 종료 코드 1이다", async () => {
    assert.equal((await run({ _: ["purge"] })).exitCode, 1);
  });
});

describe("CLI session rotate", () => {
  it("바꿀 세션의 ID를 헤더에 넣어 session_rotate를 부른다", async () => {
    const { out } = await run({ _: ["rotate", "11111111-2222-3333-4444-555555555555"], reason: " suspected_leak ", key: "owner", format: "json" });
    assert.equal(JSON.parse(out).newSessionId, "new-id");
    assert.equal(requests.length, 1, "initialize로 새 세션을 열지 않는다");
    assert.equal(requests[0].headers["mcp-session-id"], "11111111-2222-3333-4444-555555555555");
    assert.equal(requests[0].headers.authorization, "Bearer owner");
    assert.deepEqual(JSON.parse(requests[0].body).params, { name: "session_rotate", arguments: { reason: "suspected_leak" } });
  });

  it("세션 ID가 없거나 list의 참조값이면 요청하지 않는다", async () => {
    assert.equal((await run({ _: ["rotate"] })).exitCode, 1);
    assert.match((await run({ _: ["rotate", "aaaaaaaaaaaaaaaa"] })).err, /MCP-Session-Id/);
    assert.equal(requests.length, 0);
  });

  it("도움말에 rotate와 --reason이 있다", () => {
    assert.match(usage, /rotate <sessionId> \[--reason X\]/);
  });
});
