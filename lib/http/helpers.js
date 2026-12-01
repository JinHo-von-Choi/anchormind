/**
 * HTTP 스트림 / 요청 헬퍼
 *
 * 작성자: 최진호
 * 작성일: 2026-03-09
 */

import { isIP }                              from "node:net";
import { ALLOWED_ORIGINS, TRUST_PROXY_HOPS, TRUSTED_PROXIES, PUBLIC_URLS, PORT, frameOptionsMode } from "../config.js";
import { compileCidrList, addressInList } from "./cidr.js";
import { recordCorsDenied } from "../metrics.js";
import { logWarn }         from "../logger.js";

const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** 인증 저장소 일시 장애 응답의 Retry-After(초) */
export const AUTH_STORE_RETRY_AFTER_SEC = 10;

/**
 * SSE 메시지 작성
 */
export function sseWrite(res, event, data) {
  if (res.destroyed || !res.writable) return false;
  try {
    res.write(`event: ${event}\ndata: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
    return true;
  // 쓰기 실패를 false로 돌려 호출부가 연결 종료로 처리한다
  } catch {
    return false;
  }
}

/**
 * Progress streaming SSE 이벤트 작성 (M4)
 *
 * @param {import('http').ServerResponse} res
 * @param {"progress"|"result"|"error"} type
 * @param {object} data
 * @returns {boolean}
 */
export function writeSSEEvent(res, type, data) {
  if (res.destroyed || !res.writable) return false;
  try {
    const payload = JSON.stringify({ type, ...data });
    res.write(`data: ${payload}\n\n`);
    return true;
  // 쓰기 실패를 false로 돌려 호출부가 연결 종료로 처리한다
  } catch {
    return false;
  }
}

/**
 * SSE 응답 헤더를 설정하고 flushHeaders 한다.
 *
 * @param {import('http').ServerResponse} res
 */
export function initSSEResponse(res) {
  res.setHeader("Content-Type",  "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection",    "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
}

/**
 * Raw Body 읽기 (2MB 상한) — JSON 파싱 없이 문자열 반환
 */
export function readRawBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size               = 0;
    let rejected           = false;
    const chunks           = [];

    req.on("data", (chunk) => {
      if (rejected) return;
      size                += chunk.length;
      if (size > maxBytes) {
        rejected           = true;
        req.removeAllListeners("data");
        req.resume();
        const err          = new Error("Payload too large");
        err.statusCode     = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (rejected) return;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => {
      if (!rejected) reject(err);
    });
  });
}

/**
 * JSON Body 읽기 (2MB 상한)
 */
export function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size               = 0;
    let rejected           = false;
    const chunks           = [];

    req.on("data", (chunk) => {
      if (rejected) return;
      size                += chunk.length;
      if (size > maxBytes) {
        rejected           = true;
        req.removeAllListeners("data");
        req.resume();
        const err          = new Error("Payload too large");
        err.statusCode     = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (rejected) return;
      try {
        const body         = Buffer.concat(chunks).toString("utf8");
        resolve(JSON.parse(body || "null"));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", (err) => {
      if (!rejected) reject(err);
    });
  });
}

/** IPv6 텍스트 표기의 최대 길이(IPv4 매핑 형식 포함) */
const MAX_IP_TEXT_LENGTH = 45;

/** 잘못된 전달 주소 항목 경고 상태. 프로세스 수명 동안 한 번만 경고한다. */
const invalidEntryDiagnostic = { warned: false };

/**
 * 채택한 항목이 IPv4 또는 IPv6 주소 표기일 때만 돌려준다. 그 밖의 값은 null이며,
 * 값 자체는 기록하지 않고 프로세스당 한 번만 고정 문구로 경고한다.
 *
 * @param {string|undefined} entry
 * @returns {string|null}
 */
function validIpOrNull(entry) {
  if (entry && entry.length <= MAX_IP_TEXT_LENGTH && isIP(entry)) return entry;
  if (!invalidEntryDiagnostic.warned) {
    invalidEntryDiagnostic.warned = true;
    logWarn("[Proxy] forwarded address entry is not a valid IP address; using the socket address (check the trusted proxy settings and the proxy header format)");
  }
  return null;
}

/** 신뢰 프록시 목록. 설정이 없거나 잘못됐으면 null이다. */
const TRUSTED_PROXY_LIST = TRUSTED_PROXIES ? compileCidrList(TRUSTED_PROXIES) : null;

/**
 * 전달 헤더를 어떤 기준으로 믿는지.
 *   - "proxies": MEMENTO_TRUSTED_PROXIES. 소켓 상대 주소가 목록에 들 때만 읽는다.
 *   - "hops":    TRUST_PROXY_HOPS. 직접 접속을 구별하지 못한다.
 *   - "none":    둘 다 없다. 전달 헤더로 주소를 정하지 않는다.
 *
 * @returns {"proxies"|"hops"|"none"}
 */
export function proxyTrustMode() {
  if (TRUSTED_PROXY_LIST) return "proxies";
  return TRUST_PROXY_HOPS === undefined ? "none" : "hops";
}

/**
 * X-Forwarded-For 체인을 항목 배열로 만든다. 빈 항목은 버린다.
 *
 * @param {unknown} xff
 * @returns {string[]}
 */
function forwardedChain(xff) {
  return String(xff)
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * 신뢰 프록시 목록으로 클라이언트 주소를 고른다. 소켓 상대 주소가 목록 밖이면 헤더를 보지 않는다.
 * 체인은 오른쪽부터 보면서 신뢰 프록시 주소를 건너뛰고, 처음 나오는 신뢰하지 않는 주소를 쓴다.
 * 그 자리의 항목이 주소 표기가 아니면 소켓 주소를 쓴다.
 *
 * @param {string} fallback  소켓 상대 주소
 * @param {unknown} xff
 * @param {import("node:net").BlockList} trusted
 * @returns {string}
 */
function clientIpFromTrustedProxies(fallback, xff, trusted) {
  if (!xff || !addressInList(trusted, fallback)) return fallback;
  const chain = forwardedChain(xff);
  for (let i = chain.length - 1; i >= 0; i--) {
    const entry = validIpOrNull(chain[i]);
    if (!entry) return fallback;
    if (!addressInList(trusted, entry)) return entry;
  }
  return validIpOrNull(chain[0]) || fallback;
}

/**
 * 클라이언트 IP를 추출한다.
 *
 * 동작 모드:
 *   - trusted가 있으면: 소켓 상대 주소가 신뢰 프록시일 때만 체인을 오른쪽부터 읽는다.
 *   - hops === undefined (기본): XFF를 읽지 않고 socket.remoteAddress를 쓴다.
 *   - hops === 0: XFF 무시, socket.remoteAddress 사용.
 *   - hops >= 1: XFF 체인의 우측에서 hops번째 항목 채택.
 *
 * 채택한 항목이 IPv4/IPv6 주소 표기(45자 이하)가 아니면 socket.remoteAddress를 쓴다.
 *
 * @param {import('http').IncomingMessage} req
 * @param {number|undefined} hops
 * @param {import("node:net").BlockList|null} [trusted]
 * @returns {string}
 */
export function getClientIp(req, hops, trusted = null) {
  const fallback = req.socket?.remoteAddress || "unknown";
  const xff      = req.headers["x-forwarded-for"];

  if (trusted) return clientIpFromTrustedProxies(fallback, xff, trusted);
  if (hops === undefined || hops < 1 || !xff) return fallback;

  const chain = forwardedChain(xff);
  if (chain.length === 0) return fallback;

  const idx = Math.max(0, chain.length - hops);
  return validIpOrNull(chain[idx]) || fallback;
}

/**
 * 설정된 신뢰 프록시 목록이나 hop 수로 클라이언트 IP를 판정한다.
 *
 * @param {import('http').IncomingMessage} req
 * @returns {string}
 */
export function resolveClientIp(req) {
  noteForwardedHeader(req);
  return getClientIp(req, TRUST_PROXY_HOPS, TRUSTED_PROXY_LIST);
}

/**
 * 이 요청의 전달 헤더(X-Forwarded-Proto 등)를 믿어도 되는가.
 * 신뢰 프록시 목록이 있으면 소켓 상대 주소가 목록에 들어야 한다. hop 수가 1 이상이면 믿는다.
 * 둘 다 없는 설치는 호환을 위해 믿되, 전달 헤더를 받았다는 진단을 남긴다.
 *
 * @param {import('http').IncomingMessage} req
 * @returns {boolean}
 */
function forwardedHeadersTrusted(req) {
  const mode = proxyTrustMode();
  if (mode === "proxies") return addressInList(TRUSTED_PROXY_LIST, req.socket?.remoteAddress);
  if (mode === "hops") return TRUST_PROXY_HOPS >= 1;
  return true;
}

/**
 * 요청의 스킴. TLS 연결이면 https, 믿을 수 있는 전달 헤더가 https면 https, 그 밖은 http다.
 *
 * @param {import('http').IncomingMessage} req
 * @returns {"https"|"http"}
 */
export function requestProto(req) {
  if (req.socket?.encrypted) return "https";
  if (!forwardedHeadersTrusted(req)) return "http";
  const proto = String(req.headers?.["x-forwarded-proto"] ?? "").split(",")[0].trim().toLowerCase();
  return proto === "https" ? "https" : "http";
}

/** Host 헤더 값이 루프백 주소(localhost, 127.0.0.1, [::1])인가. 포트는 보지 않는다 */
function isLoopbackHost(host) {
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
  return ["localhost", "127.0.0.1", "[::1]"].includes(name);
}

/**
 * 외부에서 이 서버를 부르는 주소(origin).
 * MEMENTO_PUBLIC_URL 목록이 있으면 요청 Host와 같은 항목, 없으면 첫 항목이다. 목록이 비어 있으면 루프백 Host만
 * 요청 스킴과 Host로 만들고, 그 밖의 Host는 null이다. 위조한 Host가 OAuth issuer와 resource가 되지 않게 한다.
 *
 * @param {import('http').IncomingMessage} req
 * @returns {string|null}
 */
export function publicBaseUrl(req) {
  const host = String(req.headers?.host || "").toLowerCase();
  if (PUBLIC_URLS.length > 0) return PUBLIC_URLS.find((origin) => new URL(origin).host === host) ?? PUBLIC_URLS[0];
  if (!host) return `${requestProto(req)}://localhost:${PORT}`;
  return isLoopbackHost(host) ? `${requestProto(req)}://${host}` : null;
}

/**
 * 401 응답의 WWW-Authenticate 값. 보호 자원 메타데이터 위치를 알린다(RFC 9728).
 *
 * @param {import('http').IncomingMessage} req
 * @returns {string}
 */
export function resourceMetadataChallenge(req) {
  const base = publicBaseUrl(req);
  return base ? `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` : "Bearer";
}

/** 프록시 설정 진단 상태. 프로세스 수명 동안 한 번만 경고한다. */
const proxyDiagnostic = { forwardedSeenWithoutHops: false, hopsWarned: false };

/**
 * 전달 헤더를 처음 받았을 때 설정 상태에 따라 한 번 경고한다.
 *   - 신뢰 설정이 없으면: 헤더를 쓰지 않으므로 프록시 뒤 설치는 모든 클라이언트가 프록시 주소로 보인다.
 *   - hop 수만 있으면: 직접 접속한 클라이언트가 헤더로 주소를 고를 수 있다.
 *
 * @param {import('http').IncomingMessage} req
 */
export function noteForwardedHeader(req) {
  if (!req.headers?.["x-forwarded-for"]) return;
  const mode = proxyTrustMode();
  if (mode === "none" && !proxyDiagnostic.forwardedSeenWithoutHops) {
    proxyDiagnostic.forwardedSeenWithoutHops = true;
    logWarn("[Proxy] X-Forwarded-For received but no proxy is trusted; the socket address is used as the client address. " +
      "Behind a reverse proxy, set MEMENTO_TRUSTED_PROXIES to the proxy addresses.");
  } else if (mode === "hops" && TRUST_PROXY_HOPS >= 1 && !proxyDiagnostic.hopsWarned) {
    proxyDiagnostic.hopsWarned = true;
    logWarn("[Proxy] TRUST_PROXY_HOPS cannot tell a direct connection from a proxied one; a client that reaches the server port " +
      "directly can choose its address. Set MEMENTO_TRUSTED_PROXIES to the proxy addresses.");
  }
}

/**
 * 관리 진단용 상태.
 * @returns {{ trustMode: "proxies"|"hops"|"none", hopsConfigured: boolean, forwardedSeenWithoutHops: boolean }}
 */
export function getProxyDiagnostic() {
  return {
    trustMode               : proxyTrustMode(),
    hopsConfigured          : TRUST_PROXY_HOPS !== undefined,
    forwardedSeenWithoutHops: proxyDiagnostic.forwardedSeenWithoutHops
  };
}

/**
 * 관리 /stats healthFlags에 더할 프록시 진단 표식.
 *   - trust_proxy_hops_unset: 신뢰 설정 없이 X-Forwarded-For를 받았다.
 *   - trust_proxy_hops_only:  hop 수만으로 전달 헤더를 믿는다.
 *
 * @returns {string[]}
 */
export function proxyHealthFlags() {
  const flags = [];
  if (proxyDiagnostic.forwardedSeenWithoutHops) flags.push("trust_proxy_hops_unset");
  if (proxyTrustMode() === "hops" && TRUST_PROXY_HOPS >= 1) flags.push("trust_proxy_hops_only");
  return flags;
}

export { recommendedSettingsGap } from "../../config/recommended-settings.js";

/**
 * 모든 응답에 붙이는 공통 헤더.
 * HSTS는 TLS를 종단하는 리버스 프록시가 붙이므로 여기서 다루지 않는다.
 * 프레임 제한은 MEMENTO_FRAME_OPTIONS가 off가 아닐 때(기본 deny) 붙인다.
 *
 * @param {import('http').ServerResponse} res
 */
export function applyBaseResponseHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy",        "no-referrer");
  if (frameOptionsMode() === "deny") {
    res.setHeader("X-Frame-Options", "DENY");
  }
}

/**
 * Origin 검증
 * Origin 헤더가 없으면 비브라우저 클라이언트(curl, 네이티브 HTTP)로 간주하여 허용.
 * ALLOWED_ORIGINS 미설정 시 모든 Origin 허용 (MCP 클라이언트 호환성).
 */
export function validateOrigin(req, res) {
  const origin              = req.headers.origin;

  if (!origin) {
    return true;
  }

  /** ALLOWED_ORIGINS 미설정 시 모든 Origin 허용 (MCP 클라이언트 호환성) */
  if (ALLOWED_ORIGINS.size === 0) {
    return true;
  }

  if (!ALLOWED_ORIGINS.has(String(origin))) {
    recordCorsDenied("origin_not_allowed");
    res.statusCode         = 403;
    res.end("Forbidden (Origin not allowed)");
    return false;
  }

  return true;
}

/**
 * 인증 결과가 저장소 조회 실패이고 설정이 503이면 503을, 아니면 null을 돌려준다.
 *
 * @param {{ valid: boolean, unavailable?: boolean }} authResult
 * @param {401|503} configuredStatus - AUTH_STORE_UNAVAILABLE_STATUS
 * @returns {503|null}
 */
export function authStoreUnavailableStatus(authResult, configuredStatus) {
  if (authResult?.valid === true || authResult?.unavailable !== true) return null;
  return configuredStatus === 503 ? 503 : null;
}
