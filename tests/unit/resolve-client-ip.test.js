import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compileCidrList } from "../../lib/http/cidr.js";

process.env.TRUST_PROXY_HOPS = "1";
const { resolveClientIp, getClientIp } = await import("../../lib/http/helpers.js");
const { checkKeyAddress } = await import("../../lib/admin/key-cidr.js");

describe("resolveClientIp (TRUST_PROXY_HOPS=1)", () => {
  it("첫 항목 대신 프록시가 덧붙인 마지막 항목을 채택한다", () => {
    const req = { headers: { "x-forwarded-for": "6.6.6.6, 203.0.113.9" }, socket: { remoteAddress: "127.0.0.1" } };
    assert.equal(resolveClientIp(req), "203.0.113.9");
  });

  it("헤더가 없으면 소켓 주소로 판정한다", () => {
    const req = { headers: {}, socket: { remoteAddress: "127.0.0.1" } };
    assert.equal(resolveClientIp(req), "127.0.0.1");
  });
});

/**
 * 직접 접속한 클라이언트가 X-Forwarded-For로 키 허용 대역(10.0.0.0/8) 안의 주소를 주장하는 경우.
 * 미설정과 신뢰 프록시 목록 구성에서는 통과하지 못하고, hop 수 구성은 직접 접속을 구별하지 못한다.
 */
describe("위조 헤더와 키 허용 대역", () => {
  const ALLOWED = ["10.0.0.0/8"];
  const PROXIES = compileCidrList(["127.0.0.1", "192.0.2.0/24"]);
  const direct  = { headers: { "x-forwarded-for": "10.1.2.3" }, socket: { remoteAddress: "203.0.113.7" } };

  it("신뢰 설정이 없으면 헤더를 쓰지 않아 대역을 통과하지 못한다", () => {
    assert.equal(checkKeyAddress(ALLOWED, getClientIp(direct, undefined)).allowed, false);
  });

  it("신뢰 프록시 목록이 있으면 목록 밖 소켓의 헤더를 쓰지 않는다", () => {
    assert.equal(getClientIp(direct, undefined, PROXIES), "203.0.113.7");
    assert.equal(checkKeyAddress(ALLOWED, getClientIp(direct, 1, PROXIES)).allowed, false);
  });

  it("hop 수 구성은 직접 접속의 헤더를 그대로 채택한다", () => {
    assert.equal(checkKeyAddress(ALLOWED, getClientIp(direct, 1)).allowed, true);
  });
});

describe("신뢰 프록시 목록 판정", () => {
  const PROXIES = compileCidrList(["127.0.0.1", "192.0.2.0/24"]);
  const via     = (xff, socket = "127.0.0.1") => ({ headers: { "x-forwarded-for": xff }, socket: { remoteAddress: socket } });

  it("오른쪽부터 신뢰 프록시를 건너뛰고 처음 나오는 주소를 쓴다", () => {
    assert.equal(getClientIp(via("6.6.6.6, 203.0.113.9"), undefined, PROXIES), "203.0.113.9");
    assert.equal(getClientIp(via("6.6.6.6, 203.0.113.9, 192.0.2.10"), undefined, PROXIES), "203.0.113.9");
  });

  it("IPv4 매핑 소켓 주소도 신뢰 프록시로 판정한다", () => {
    assert.equal(getClientIp(via("203.0.113.9", "::ffff:127.0.0.1"), undefined, PROXIES), "203.0.113.9");
  });

  it("체인이 모두 신뢰 프록시면 가장 왼쪽 주소를 쓴다", () => {
    assert.equal(getClientIp(via("192.0.2.1, 192.0.2.2"), undefined, PROXIES), "192.0.2.1");
  });

  it("고른 자리의 항목이 주소가 아니면 소켓 주소를 쓴다", () => {
    assert.equal(getClientIp(via("6.6.6.6, bad value"), undefined, PROXIES), "127.0.0.1");
  });

  it("헤더가 없으면 소켓 주소를 쓴다", () => {
    assert.equal(getClientIp({ headers: {}, socket: { remoteAddress: "127.0.0.1" } }, undefined, PROXIES), "127.0.0.1");
  });
});
