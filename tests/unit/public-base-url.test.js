/**
 * OAuth 공개 주소(publicBaseUrl) 판정 시험.
 * MEMENTO_PUBLIC_URL은 모듈 적재 때 읽으므로 설정마다 자식 프로세스에서 판정한다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-01
 */
import { describe, it }  from "node:test";
import assert            from "node:assert/strict";
import { execFileSync }  from "node:child_process";

const ROOT = new URL("../../", import.meta.url);

/** 주어진 MEMENTO_PUBLIC_URL로 Host마다 publicBaseUrl과 401 응답의 WWW-Authenticate를 구한다. */
function probe(publicUrl, hosts) {
  const script = `
    const { publicBaseUrl, resourceMetadataChallenge } = await import("./lib/http/helpers.js");
    const out = ${JSON.stringify(hosts)}.map((host) => {
      const req = { headers: { host }, socket: { remoteAddress: "127.0.0.1" } };
      return [publicBaseUrl(req), resourceMetadataChallenge(req)];
    });
    process.stdout.write("@@" + JSON.stringify(out));`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, DOTENV_CONFIG_PATH: "/nonexistent.env", MEMENTO_METRICS_DEFAULT: "off",
      ...(publicUrl === null ? {} : { MEMENTO_PUBLIC_URL: publicUrl }) },
    encoding: "utf8"
  });
  return JSON.parse(out.slice(out.lastIndexOf("@@") + 2));
}

describe("publicBaseUrl", () => {
  it("공개 주소가 없으면 루프백 Host만 요청으로 만들고 다른 Host에는 주소를 내지 않는다", () => {
    const [[local, localChallenge], [spoofed, spoofedChallenge]] = probe(null, ["localhost:57332", "evil.example"]);
    assert.equal(local, "http://localhost:57332");
    assert.match(localChallenge, /resource_metadata="http:\/\/localhost:57332\//);
    assert.equal(spoofed, null);
    assert.equal(spoofedChallenge, "Bearer");
  });

  it("공개 주소 목록에서 요청 Host와 같은 항목을 고르고, 없으면 첫 항목을 쓴다", () => {
    const [[a], [b], [spoofed]] = probe("https://a.example,https://b.example", ["b.example", "a.example", "evil.example"]);
    assert.equal(a, "https://b.example");
    assert.equal(b, "https://a.example");
    assert.equal(spoofed, "https://a.example");
  });
});
