/**
 * 세션 workspace 시험
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 */
import { describe, it, beforeEach } from "node:test";
import assert                       from "node:assert/strict";

process.env.DOTENV_CONFIG_PATH ??= ".env.test";
process.env.REDIS_ENABLED      ??= "false";

const {
  bindSessionWorkspace, checkWorkspaceSwitch, notProjectWarning, rememberSessionWorkspace, renameSessionWorkspace,
  rootPath, rootsRequestFor, sessionWorkspaceContext, sessionWorkspaceName
} = await import("../../lib/session-workspace.js");
const { deriveTokenKey }          = await import("../../lib/handlers/mcp-handler.js");
const { applyTrustedToolContext } = await import("../../lib/jsonrpc.js");
const { resolveWorkspaceAliases } = await import("../../lib/keys/workspace-alias.js");

const { currentWorkspaceNames, reflectStorageScope } = await import("../../lib/memory/processors/AutoReflect.js");

/** 마스터 세션으로 시험한다. 마스터는 허용 목록이 없어 DB를 읽지 않는다. */
function sessionData(session, extra = {}) {
  return {
    authenticated: true, keyId: null, groupKeyIds: null, permissions: null, defaultWorkspace: "key-default",
    mode: null, sessionId: "s", isMaster: true, ...sessionWorkspaceContext(session), ...extra
  };
}

describe("세션 workspace", () => {
  beforeEach(() => { delete process.env.MEMENTO_SESSION_WORKSPACE; });

  it("처음 쓴 workspace가 세션 값이 되어 키 기본값보다 먼저 쓰이고, context만 그 값을 바꾼다", async () => {
    const session = {};
    await rememberSessionWorkspace("remember", { workspace: "alpha" }, sessionData(session));
    assert.equal(sessionWorkspaceName(session), "alpha");
    assert.equal(applyTrustedToolContext({ arguments: {} }, sessionData(session))._defaultWorkspace, "alpha");

    await rememberSessionWorkspace("remember", { workspace: "beta" }, sessionData(session));
    assert.equal(sessionWorkspaceName(session), "alpha");
    assert.equal(checkWorkspaceSwitch("remember", { workspace: "beta" }, sessionData(session)).code, "workspace_switched");

    await rememberSessionWorkspace("context", { workspace: "beta" }, sessionData(session));
    assert.equal(sessionWorkspaceName(session), "beta");
  });

  it("빈 문자열은 전역을 뜻하는 값으로 남아 세션 workspace로 바뀌지 않는다", async () => {
    const args = { workspace: "", fragments: [{ workspace: "" }, { workspace: "/home/u" }] };
    await resolveWorkspaceAliases(args, null);
    assert.deepEqual(args, { workspace: "", fragments: [{ workspace: "" }, {}] });
  });

  it("여러 클라이언트가 함께 쓰는 세션에는 묶지 않는다", async () => {
    const session = { workspaceShared: true };
    await rememberSessionWorkspace("context", { workspace: "alpha" }, sessionData(session));
    assert.equal(sessionWorkspaceName(session), null);
    assert.equal(applyTrustedToolContext({ arguments: {} }, sessionData(session))._defaultWorkspace, "key-default");
  });

  it("reject는 일괄 저장 항목의 다른 workspace도 거부하고, off는 세션 값을 쓰지 않는다", () => {
    const session = { sessionWorkspace: { name: "alpha", source: "header" } };
    process.env.MEMENTO_SESSION_WORKSPACE = "reject";
    assert.throws(() => checkWorkspaceSwitch("batch_remember", { fragments: [{ workspace: "beta" }] }, sessionData(session)), { code: -32602 });
    process.env.MEMENTO_SESSION_WORKSPACE = "off";
    assert.equal(checkWorkspaceSwitch("remember", { workspace: "beta" }, sessionData(session)), null);
    assert.equal(sessionWorkspaceName(session), null);
  });

  it("홈 폴더는 세션에 묶지 않고, 먼저 정한 값은 뒤의 신호가 바꾸지 않는다", async () => {
    const session = {};
    assert.equal(await bindSessionWorkspace(session, null, "/home/someone", "roots"), false);
    assert.equal(await bindSessionWorkspace(session, null, "alpha", "header"), true);
    assert.equal(await bindSessionWorkspace(session, null, "beta", "roots"), false);
    assert.equal(sessionWorkspaceName(session), "alpha");
    assert.match(notProjectWarning({ notProject: ["/home/someone"], kept: [] }, sessionData(session)).message, /"alpha" was used instead/);
    const fresh = {};
    await rememberSessionWorkspace("remember", { workspace: "/home/someone" }, sessionData(fresh));
    assert.equal(sessionWorkspaceName(fresh), null);
  });

  it("루트 폴더로 정한 세션에서 폴더 이름을 쓰면 같은 프로젝트로 보고 그 이름으로 맞춘다", async () => {
    const session = { sessionWorkspace: { name: "/work/alpha", source: "roots" } };
    assert.equal(checkWorkspaceSwitch("remember", { workspace: "alpha" }, sessionData(session)), null);
    await rememberSessionWorkspace("remember", { workspace: "alpha" }, sessionData(session));
    assert.equal(sessionWorkspaceName(session), "alpha");
  });

  it("세션 도중에 합친 workspace는 세션 값과 자동 요약 모두 새 이름을 쓴다", async () => {
    const aliasesOf = async () => new Map([["/w/alpha", "alpha"]]);
    const session   = { sessionWorkspace: { name: "/w/alpha", source: "first" } };
    const data      = sessionData(session, { keyId: "k", groupKeyIds: ["k"], permissions: ["read", "write"], isMaster: false });
    await renameSessionWorkspace(data, aliasesOf);
    assert.equal(sessionWorkspaceName(session), "alpha");
    assert.equal(checkWorkspaceSwitch("recall", { workspace: "alpha" }, data), null);
    assert.equal(applyTrustedToolContext({ arguments: {} }, data)._defaultWorkspace, "alpha");

    const named = await currentWorkspaceNames({ keyId: "k", workspace: "/w/alpha" }, { workspaces: ["/w/alpha", "alpha"] }, aliasesOf);
    const scope = reflectStorageScope(named.context, named.activity);
    assert.equal(scope.workspace, "alpha");
    assert.equal(scope._defaultWorkspace, "alpha");
  });

  it("file URI를 경로로 바꾸고, roots/list는 기능을 알린 세션에 한 번만 보낸다", () => {
    assert.equal(rootPath("file:///C:/Work/My%20App"), "C:/Work/My App");
    assert.equal(rootPath("file:///srv/app"), "/srv/app");
    assert.equal(rootPath("https://example.com/a"), null);
    const session = { rootsAnnounced: true };
    assert.equal(rootsRequestFor(session).method, "roots/list");
    assert.equal(rootsRequestFor(session), null);
    assert.equal(rootsRequestFor({}), null);
  });

  it("같은 토큰이라도 프로젝트를 알리는 클라이언트는 세션을 나눠 쓴다", () => {
    const init = (capabilities) => ({ method: "initialize", params: { capabilities } });
    const req  = (workspace) => ({ headers: { authorization: "Bearer t", ...(workspace ? { "x-memento-workspace": workspace } : {}) } });
    const auth = { keyId: "k" };
    assert.equal(deriveTokenKey(req(), init({ roots: {} }), auth), null);
    assert.notEqual(deriveTokenKey(req("alpha"), init({ roots: {} }), auth), deriveTokenKey(req("beta"), init({ roots: {} }), auth));
    assert.equal(deriveTokenKey(req(), init({}), auth), deriveTokenKey(req(), init({}), auth));
  });
});
