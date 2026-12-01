/**
 * OAuth Client ID Metadata Document(CIMD) 조회
 *
 * 작성자: 최진호
 * 작성일: 2026-12-01
 *
 * client_id가 https URL이면 그 주소의 JSON 문서가 클라이언트 등록 정보다(MCP 2025-11-25 인가 명세).
 * 문서의 client_id가 그 URL과 같아야 하고, redirect_uris는 동적 등록과 같은 규칙으로 검사한다.
 *
 * 서버가 임의 주소로 요청을 보내게 되므로 SSRF를 막는다.
 *   - https만, 리다이렉트는 따르지 않는다.
 *   - 호스트를 DNS로 풀어 사설, 루프백, 링크 로컬, 멀티캐스트, 미지정 주소가 하나라도 있으면 거부한다.
 *   - 검사한 주소로 바로 연결한다(DNS 리바인딩 방지). TLS 인증서는 원래 호스트 이름으로 검증한다.
 *   - 응답은 64KB, 시간은 5초로 제한하고, 결과는 Cache-Control max-age(5분~24시간, 기본 1시간) 동안 캐시한다.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import https                   from "node:https";
import net                     from "node:net";
import { isRegistrableRedirectList } from "./oauth-redirect.js";

const MAX_BYTES      = 64 * 1024;
const TIMEOUT_MS     = 5000;
const MIN_TTL_MS     = 5 * 60 * 1000;
const MAX_TTL_MS     = 24 * 60 * 60 * 1000;
const DEFAULT_TTL_MS = 60 * 60 * 1000;
const CACHE_LIMIT    = 1000;

/** url → { client, expiresAt } */
const _cache = new Map();

/**
 * CIMD 형식의 client_id인가. https이고 경로가 있으며 조각, 사용자 정보, 비표준 표기가 없어야 한다.
 * @param {unknown} clientId
 * @returns {boolean}
 */
export function isMetadataDocumentClientId(clientId) {
  if (typeof clientId !== "string" || !URL.canParse(clientId)) return false;
  const url = new URL(clientId);
  return url.protocol === "https:" && url.pathname !== "/" && !url.hash && !url.username && !url.password
    && url.href === clientId;
}

/** IPv4 주소가 공용 인터넷 주소가 아닌가 */
function isPrivateIpv4(address) {
  const [a, b] = address.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0)
    || (a === 198 && (b === 18 || b === 19));
}

/**
 * 연결해서는 안 되는 주소인가. IPv4에 매핑된 IPv6 주소는 IPv4로 판정한다.
 * @param {string} address
 * @returns {boolean}
 */
export function isBlockedAddress(address) {
  const lower  = address.toLowerCase();
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]);
  if (net.isIPv4(lower)) return isPrivateIpv4(lower);
  if (!net.isIPv6(lower)) return true;
  return lower === "::" || lower === "::1"
    || /^f[cd]/.test(lower)          // 고유 로컬 fc00::/7
    || /^fe[89ab]/.test(lower)       // 링크 로컬 fe80::/10
    || lower.startsWith("ff")        // 멀티캐스트
    || lower.startsWith("64:ff9b:")  // NAT64는 내부 IPv4로 이어질 수 있다
    || lower.startsWith("2001:db8:");
}

/** Cache-Control max-age를 캐시 시간으로 바꾼다 */
function cacheTtl(header) {
  const match = /max-age=(\d+)/i.exec(String(header || ""));
  if (!match) return DEFAULT_TTL_MS;
  return Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, Number(match[1]) * 1000));
}

/**
 * 검사한 주소로 GET 요청을 보내고 본문을 읽는다. 리다이렉트는 따르지 않는다.
 * @returns {Promise<{ status: number, headers: object, body: string }>}
 */
function fetchPinned(url, address, family) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method : "GET",
      headers: { accept: "application/json" },
      timeout: TIMEOUT_MS,
      /** Node는 all: true로 부르면 주소 배열을, 아니면 주소 하나를 기대한다 */
      lookup : (_host, opts, callback) => (opts?.all ? callback(null, [{ address, family }]) : callback(null, address, family))
    }, (res) => {
      let size = 0;
      const chunks = [];
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          req.destroy(new Error("metadata document too large"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("metadata document request timed out")));
    req.on("error", reject);
    req.end();
  });
}

/**
 * 문서를 클라이언트 등록 정보로 바꾼다. 맞지 않으면 던진다.
 * @returns {{ client_id: string, client_name: string, redirect_uris: string[] }}
 */
function clientFromDocument(clientId, body) {
  let doc;
  try {
    doc = JSON.parse(body);
  } catch {
    throw new Error("metadata document is not JSON");
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error("metadata document is not an object");
  if (doc.client_id !== clientId) throw new Error("metadata document client_id does not match its URL");
  if (!isRegistrableRedirectList(doc.redirect_uris)) throw new Error("metadata document redirect_uris are not acceptable");
  /** 동의 화면에는 문서가 정한 이름과 함께 실제 호스트를 보여 이름을 사칭하지 못하게 한다 */
  const host = new URL(clientId).host;
  const name = typeof doc.client_name === "string" && doc.client_name.trim() ? doc.client_name.trim().slice(0, 128) : "";
  return { client_id: clientId, client_name: name ? `${name} (${host})` : host, redirect_uris: doc.redirect_uris };
}

/**
 * client_id URL의 메타데이터 문서를 받아 클라이언트 등록 정보로 돌려준다. 받을 수 없거나 맞지 않으면 던진다.
 *
 * @param {string} clientId
 * @param {{ resolve?: Function, fetch?: Function, now?: number }} [deps] - 시험에서 DNS 조회와 요청을 바꾼다
 * @returns {Promise<{ client_id: string, client_name: string, redirect_uris: string[] }>}
 */
export async function fetchClientMetadata(clientId, { resolve = dnsLookup, fetch = fetchPinned, now = Date.now() } = {}) {
  if (!isMetadataDocumentClientId(clientId)) throw new Error("client_id is not a metadata document URL");
  const cached = _cache.get(clientId);
  if (cached && cached.expiresAt > now) return cached.client;

  const url       = new URL(clientId);
  const addresses = await resolve(url.hostname, { all: true, verbatim: true });
  if (addresses.length === 0 || addresses.some(({ address }) => isBlockedAddress(address))) {
    throw new Error("metadata document host resolves to a non-public address");
  }
  const { address, family } = addresses[0];
  const res = await fetch(url, address, family);
  if (res.status !== 200) throw new Error(`metadata document request returned ${res.status}`);

  const client = clientFromDocument(clientId, res.body);
  if (_cache.size >= CACHE_LIMIT) _cache.delete(_cache.keys().next().value);
  _cache.set(clientId, { client, expiresAt: now + cacheTtl(res.headers?.["cache-control"]) });
  return client;
}

/** 시험에서 캐시를 비운다 */
export function _resetClientMetadataCache() {
  _cache.clear();
}
