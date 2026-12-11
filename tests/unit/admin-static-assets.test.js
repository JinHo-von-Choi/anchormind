/**
 * Admin 정적 자산 서빙 테스트
 *
 * 작성자: 최진호
 * 작성일: 2026-03-26
 *
 * 인증 테스트(401)는 MEMENTO_ACCESS_KEY 환경변수가 모듈 로드 전에 설정되어야 한다.
 * 전체 suite 실행 시 config.js 캐시로 인해 인증 테스트가 skip될 수 있으며,
 * 이 경우 단독 실행으로 검증: MEMENTO_ACCESS_KEY=test node --test tests/unit/admin-static-assets.test.js
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleAdminStatic, pickEncoding } from "../../lib/admin/admin-routes.js";
import zlib from "node:zlib";
import { ACCESS_KEY } from "../../lib/config.js";

const TEST_KEY = ACCESS_KEY || "test-fallback-key";

/** mock request */
function mockReq(urlPath, { masterKey = null } = {}) {
  const headers = {};
  if (masterKey) headers.authorization = `Bearer ${masterKey}`;
  return { method: "GET", url: urlPath, headers };
}

/** mock response (콜백 기반) */
function mockRes(cb) {
  const res = {
    statusCode: 200,
    _headers:   {},
    setHeader(k, v) { res._headers[k.toLowerCase()] = v; },
    end(data) {
      res._body = data;
      cb(res);
    },
  };
  return res;
}

describe("handleAdminStatic", () => {

  it("serves admin.css with text/css content-type", (_, done) => {
    const req = mockReq("/v1/internal/model/nothing/assets/admin.css", { masterKey: TEST_KEY });
    const res = mockRes((r) => {
      assert.strictEqual(r.statusCode, 200);
      assert.strictEqual(r._headers["content-type"], "text/css");
      done();
    });
    handleAdminStatic(req, res);
  });

  it("serves admin.js with application/javascript content-type", (_, done) => {
    const req = mockReq("/v1/internal/model/nothing/assets/admin.js", { masterKey: TEST_KEY });
    const res = mockRes((r) => {
      assert.strictEqual(r.statusCode, 200);
      assert.strictEqual(r._headers["content-type"], "application/javascript");
      done();
    });
    handleAdminStatic(req, res);
  });

  it("rejects path traversal attempts with 403", (_, done) => {
    const req = mockReq("/v1/internal/model/nothing/assets/../../../etc/passwd", { masterKey: TEST_KEY });
    const res = mockRes((r) => {
      assert.ok(r.statusCode === 403 || r.statusCode === 404,
        `Expected 403 or 404, got ${r.statusCode}`);
      done();
    });
    handleAdminStatic(req, res);
  });

  it("rejects disallowed extensions with 404", (_, done) => {
    const req = mockReq("/v1/internal/model/nothing/assets/script.sh", { masterKey: TEST_KEY });
    const res = mockRes((r) => {
      assert.strictEqual(r.statusCode, 404);
      done();
    });
    handleAdminStatic(req, res);
  });

  it("serves assets without auth (browser resource requests have no auth header)", (_, done) => {
    const req = mockReq("/v1/internal/model/nothing/assets/admin.css");
    const res = mockRes((r) => {
      assert.strictEqual(r.statusCode, 200);
      done();
    });
    handleAdminStatic(req, res);
  });

  it("returns 404 for non-existent file", (_, done) => {
    const req = mockReq("/v1/internal/model/nothing/assets/nonexistent.css", { masterKey: TEST_KEY });
    const res = mockRes((r) => {
      assert.strictEqual(r.statusCode, 404);
      done();
    });
    handleAdminStatic(req, res);
  });
});

describe("관리 콘솔 자산 압축", () => {
  const serve = (urlPath, headers) => new Promise((resolve) => {
    handleAdminStatic({ method: "GET", url: urlPath, headers }, mockRes(resolve));
  });

  it("Accept-Encoding에서 br을 먼저 고르고 q=0으로 거절한 형식은 고르지 않는다", () => {
    assert.equal(pickEncoding("gzip, deflate, br"), "br");
    assert.equal(pickEncoding("br;q=0, gzip"), "gzip");
    assert.equal(pickEncoding("*"), "br");
    assert.equal(pickEncoding("*;q=0"), null);
    assert.equal(pickEncoding("identity"), null);
    assert.equal(pickEncoding(undefined), null);
  });

  it("br을 받는 브라우저에는 압축본을 보내고, 풀면 원본과 같다", async () => {
    const plain = await serve("/v1/internal/model/nothing/assets/admin.css", {});
    const br    = await serve("/v1/internal/model/nothing/assets/admin.css", { "accept-encoding": "gzip, br" });
    assert.equal(plain._headers["content-encoding"], undefined);
    assert.equal(br._headers["content-encoding"], "br");
    assert.match(br._headers.vary, /Accept-Encoding/);
    assert.notEqual(br._headers.etag, plain._headers.etag);
    assert.ok(br._body.length < plain._body.length);
    assert.deepEqual(zlib.brotliDecompressSync(br._body), plain._body);
  });

  it("압축본의 ETag로 다시 물으면 304를 준다", async () => {
    const first  = await serve("/v1/internal/model/nothing/assets/admin.css", { "accept-encoding": "gzip" });
    const second = await serve("/v1/internal/model/nothing/assets/admin.css", { "accept-encoding": "gzip", "if-none-match": first._headers.etag });
    assert.equal(second.statusCode, 304);
  });

  it("글꼴 파일은 font/woff2로 압축 없이 보낸다", async () => {
    const res = await serve("/v1/internal/model/nothing/assets/fonts/material-symbols-outlined.woff2", { "accept-encoding": "br" });
    assert.equal(res.statusCode, 200);
    assert.equal(res._headers["content-type"], "font/woff2");
    assert.equal(res._headers["content-encoding"], undefined);
  });
});
