/**
 * Client ID Metadata Document 조회 시험. DNS 조회와 요청은 대역으로 바꾼다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-01
 */
import { describe, it, beforeEach } from "node:test";
import assert                       from "node:assert/strict";

process.env.DOTENV_CONFIG_PATH      ??= ".env.test";
process.env.MEMENTO_METRICS_DEFAULT ??= "off";

const { isMetadataDocumentClientId, isBlockedAddress, fetchClientMetadata, _resetClientMetadataCache }
  = await import("../../lib/oauth-client-metadata.js");

const CLIENT_ID = "https://app.example/oauth/client.json";
const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
const docFetch  = (doc, { status = 200, headers = {} } = {}) => {
  const calls = [];
  const fetch = async (url, address) => {
    calls.push({ url: String(url), address });
    return { status, headers, body: typeof doc === "string" ? doc : JSON.stringify(doc) };
  };
  return { fetch, calls };
};

beforeEach(() => _resetClientMetadataCache());

describe("isMetadataDocumentClientId", () => {
  it("경로가 있는 https URL만 메타데이터 문서 client_id로 본다", () => {
    assert.equal(isMetadataDocumentClientId(CLIENT_ID), true);
    for (const id of ["http://app.example/c.json", "https://app.example/", "https://app.example/c.json#x",
      "https://u:p@app.example/c.json", "plain-client", null]) {
      assert.equal(isMetadataDocumentClientId(id), false, String(id));
    }
  });
});

describe("isBlockedAddress", () => {
  it("사설, 루프백, 링크 로컬, 매핑된 IPv4 주소를 막고 공용 주소는 통과시킨다", () => {
    for (const a of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.0.235", "100.64.0.1", "0.0.0.0",
      "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "::ffff:169.254.169.254"]) {
      assert.equal(isBlockedAddress(a), true, a);
    }
    for (const a of ["93.184.216.34", "2606:4700::1111", "::ffff:93.184.216.34"]) assert.equal(isBlockedAddress(a), false, a);
  });
});

describe("fetchClientMetadata", () => {
  const doc = { client_id: CLIENT_ID, client_name: "Example", redirect_uris: ["https://app.example/cb"] };

  it("공용 주소의 문서를 받아 등록 정보로 돌려주고, 검사한 주소로 연결하며, 이름에 호스트를 붙인다", async () => {
    const { fetch, calls } = docFetch(doc);
    const client = await fetchClientMetadata(CLIENT_ID, { resolve: publicDns, fetch });
    assert.deepEqual(client, { client_id: CLIENT_ID, client_name: "Example (app.example)", redirect_uris: ["https://app.example/cb"] });
    assert.equal(calls[0].address, "93.184.216.34");
  });

  it("호스트가 내부 주소로 풀리면 요청하지 않고 거부한다", async () => {
    const { fetch, calls } = docFetch(doc);
    const resolve = async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }];
    await assert.rejects(fetchClientMetadata(CLIENT_ID, { resolve, fetch }), /non-public/);
    assert.equal(calls.length, 0);
  });

  it("문서의 client_id가 URL과 다르거나, redirect_uris가 맞지 않거나, 200이 아니면 거부한다", async () => {
    const cases = [
      docFetch({ ...doc, client_id: "https://other.example/c.json" }),
      docFetch({ ...doc, redirect_uris: ["javascript:alert(1)"] }),
      docFetch(doc, { status: 302 }),
      docFetch("not json")
    ];
    for (const { fetch } of cases) {
      _resetClientMetadataCache();
      await assert.rejects(fetchClientMetadata(CLIENT_ID, { resolve: publicDns, fetch }));
    }
  });

  it("Cache-Control max-age 동안은 다시 받지 않는다", async () => {
    const { fetch, calls } = docFetch(doc, { headers: { "cache-control": "max-age=600" } });
    await fetchClientMetadata(CLIENT_ID, { resolve: publicDns, fetch, now: 0 });
    await fetchClientMetadata(CLIENT_ID, { resolve: publicDns, fetch, now: 599_000 });
    assert.equal(calls.length, 1);
    await fetchClientMetadata(CLIENT_ID, { resolve: publicDns, fetch, now: 601_000 });
    assert.equal(calls.length, 2);
  });
});
