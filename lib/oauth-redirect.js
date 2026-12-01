/**
 * OAuth 클라이언트가 등록할 수 있는 redirect_uri 규칙
 *
 * 작성자: 최진호
 * 작성일: 2026-12-01
 *
 * 동적 클라이언트 등록(RFC 7591)과 Client ID Metadata Document가 같은 규칙을 쓴다.
 */

/** 동적 등록에서 받지 않는 스킴. 브라우저가 코드를 실행하거나 로컬 자원을 여는 스킴이다 */
const FORBIDDEN_REDIRECT_SCHEMES = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:", "about:", "ws:", "wss:", "ftp:"]);

/** 동적 등록 한 번에 받는 redirect_uris 수와 항목 길이 상한 */
const MAX_REGISTERED_REDIRECT_URIS = 10;
const MAX_REDIRECT_URI_LENGTH      = 2048;

/**
 * 동적 클라이언트 등록(RFC 7591)이 받을 수 있는 redirect_uri인가.
 * https는 호스트와 관계없이, http는 루프백 호스트만 받는다(RFC 8252 7.3). 그 밖의 스킴은 앱 전용 스킴으로
 * 받되 코드 실행·로컬 자원 스킴은 거부한다. 조각(#)이 있거나 2048자를 넘으면 거부한다.
 *
 * @param {unknown} uri
 * @returns {boolean}
 */
export function isRegistrableRedirectUri(uri) {
  if (typeof uri !== "string" || uri.length === 0 || uri.length > MAX_REDIRECT_URI_LENGTH) return false;
  if (!URL.canParse(uri)) return false;
  const parsed = new URL(uri);
  if (parsed.hash) return false;
  if (parsed.protocol === "https:") return parsed.hostname.length > 0;
  if (parsed.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  return !FORBIDDEN_REDIRECT_SCHEMES.has(parsed.protocol);
}

/**
 * 동적 등록의 redirect_uris 목록 검사.
 *
 * @param {unknown} uris
 * @returns {boolean}
 */
export function isRegistrableRedirectList(uris) {
  return Array.isArray(uris) && uris.length > 0 && uris.length <= MAX_REGISTERED_REDIRECT_URIS
    && uris.every(isRegistrableRedirectUri);
}
