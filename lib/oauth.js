/**
 * OAuth 2.0 + PKCE 인증 모듈
 *
 * 작성자: 최진호
 * 작성일: 2026-01-30
 * 수정일: 2026-02-13 (Redis 통합)
 *
 * MCP 프로토콜 사양에 따른 OAuth 2.1 구현
 * - RFC8414: Authorization Server Metadata
 * - RFC9728: Protected Resource Metadata
 * - PKCE (RFC7636)
 */

import crypto from "crypto";
import { ACCESS_KEY, REDIS_ENABLED, OAUTH_ALLOWED_REDIRECT_URIS, OAUTH_TRUSTED_ORIGINS, OAUTH_TOKEN_TTL_SECONDS, OAUTH_REFRESH_TTL_SECONDS } from "./config.js";
import { logInfo, logWarn } from "./logger.js";
import { safeCompare } from "./safe-compare.js";
import { getClient, validateRedirectUri } from "./admin/OAuthClientStore.js";
import {
  saveOAuthCode,
  consumeOAuthCode,
  saveOAuthToken,
  getOAuthToken,
  consumeOAuthToken,
  deleteOAuthToken
} from "./redis.js";
import { recordOAuthBoundClientAuthorized, recordOAuthRawKeyClient, recordOAuthClientIdUnchecked } from "./metrics.js";

/**
 * redirect_uri 허용 여부 판정
 * 1. localhost/127.0.0.1 → 항상 허용
 * 2. OAUTH_TRUSTED_ORIGINS → origin(도메인) 단위 허용 (동적 경로 대응)
 * 3. OAUTH_ALLOWED_REDIRECT_URIS → 정확 URI 일치 (하위 호환)
 */
export function isAllowedRedirectUri(uri) {
  if (!uri) return false;
  try {
    const parsed = new URL(uri);
    if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") return true;
    const origin = parsed.origin;
    if (OAUTH_TRUSTED_ORIGINS.includes(origin)) return true;
  // 형식이 틀린 주소는 허용하지 않는다
  } catch { return false; }
  return OAUTH_ALLOWED_REDIRECT_URIS.includes(uri);
}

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

/** 인증 코드 저장소 (메모리 - fallback) */
const authCodes         = new Map();

/** 액세스 토큰 저장소 (메모리 - fallback) */
const accessTokens      = new Map();

/** 로그에 남길 오류 코드. 메시지에는 질의나 값이 섞일 수 있어 코드만 쓴다. */
const errorCode = (err) => err?.code ?? "none";

/** 코드/토큰 만료 시간 */
const CODE_TTL_MS       = 10 * 60 * 1000;
const CODE_TTL_SECONDS  = 600;
const TOKEN_TTL_SECONDS   = OAUTH_TOKEN_TTL_SECONDS;
const TOKEN_TTL_MS        = OAUTH_TOKEN_TTL_SECONDS * 1000;
const REFRESH_TTL_SECONDS = OAUTH_REFRESH_TTL_SECONDS;

/**
 * Base64URL 인코딩
 */
function base64UrlEncode(buffer) {
  return buffer.toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

/**
 * PKCE code_challenge 검증 (S256)
 */
function verifyCodeChallenge(codeVerifier, codeChallenge) {
  const hash     = crypto.createHash("sha256").update(codeVerifier).digest();
  const computed = base64UrlEncode(hash);
  return computed === codeChallenge;
}

/**
 * 랜덤 문자열 생성
 */
function generateRandomString(length = 32) {
  return base64UrlEncode(crypto.randomBytes(length));
}

/**
 * Authorization Server Metadata (RFC8414)
 */
export function getAuthServerMetadata(baseUrl) {
  return {
    issuer                                    : baseUrl,
    authorization_endpoint                    : `${baseUrl}/authorize`,
    token_endpoint                            : `${baseUrl}/token`,
    response_types_supported                  : ["code"],
    grant_types_supported                     : ["authorization_code", "refresh_token"],
    code_challenge_methods_supported          : ["S256"],
    token_endpoint_auth_methods_supported     : ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported                          : ["mcp"],
    registration_endpoint                     : `${baseUrl}/register`,
    service_documentation                     : `${baseUrl}/docs`
  };
}

/**
 * Protected Resource Metadata (RFC9728)
 */
export function getResourceMetadata(baseUrl) {
  return {
    resource              : `${baseUrl}/mcp`,
    authorization_servers : [baseUrl],
    scopes_supported      : ["mcp"],
    bearer_methods_supported: ["header"]
  };
}

/**
 * 인가 코드 기록의 클라이언트 식별 필드. 키 원문(마스터 키, API 키)인 client_id는 남기지 않고 식별 표식과 해시로
 * 바꾸며, 이 호환 경로의 사용을 지표로 센다. API 키 원문 경로는 그 키 id로 토큰을 묶는다.
 *
 * @param {string} clientId
 * @param {{ isAccessKey: boolean, rawKeyId: string|null, boundKeyId: string|null }} source
 * @returns {{ client_id: string, client_id_hash: string, bound_key_id: string|null, bound_by_client: boolean }}
 */
function codeClientIdentity(clientId, { isAccessKey, rawKeyId, boundKeyId }) {
  let stored = clientId;
  if (isAccessKey) {
    stored = "master";
    recordOAuthRawKeyClient("master");
  } else if (rawKeyId) {
    stored = `apikey:${rawKeyId}`;
    recordOAuthRawKeyClient("api_key");
  }
  return {
    client_id      : stored,
    client_id_hash : clientIdHash(clientId),
    bound_key_id   : boundKeyId ?? rawKeyId ?? null,
    bound_by_client: boundKeyId !== null
  };
}

/**
 * 토큰 교환에서 같은 client_id인지 비교할 해시. 키 원문인 client_id도 원문 없이 비교할 수 있다.
 *
 * @param {unknown} clientId
 * @returns {string}
 */
function clientIdHash(clientId) {
  return crypto.createHash("sha256").update(String(clientId ?? "")).digest("hex");
}

/**
 * 토큰 교환 요청의 client_id가 인가 코드를 받은 클라이언트와 같은지 본다.
 * 요청에 client_id가 없으면 판정하지 않고(호환) 건수만 센다. 해시가 없는 옛 코드는 저장된 값과 비교한다.
 *
 * @param {{ client_id?: string, client_id_hash?: string }} codeData
 * @param {unknown} requestClientId
 * @returns {boolean} 다른 클라이언트이면 false
 */
function sameClient(codeData, requestClientId) {
  if (requestClientId === undefined || requestClientId === null || requestClientId === "") {
    recordOAuthClientIdUnchecked();
    return true;
  }
  if (codeData.client_id_hash) return safeCompare(clientIdHash(requestClientId), codeData.client_id_hash);
  return safeCompare(String(requestClientId), String(codeData.client_id ?? ""));
}

/**
 * 요청의 resource가 저장된 resource와 다른가(RFC 8707). 둘 중 하나라도 없으면 비교하지 않는다.
 *
 * @param {string|null|undefined} stored
 * @param {unknown} requested
 * @returns {boolean}
 */
function resourceMismatch(stored, requested) {
  return Boolean(stored) && Boolean(requested) && String(stored) !== String(requested);
}

/**
 * 인증 요청 처리 (GET /authorize)
 */
export async function handleAuthorize(params) {
  const {
    response_type,
    client_id,
    redirect_uri,
    code_challenge,
    code_challenge_method,
    state,
    scope,
    resource
  } = params;

  /** 필수 파라미터 검증 */
  if (response_type !== "code") {
    return { success: false, error: "unsupported_response_type", error_description: "Only 'code' response type is supported" };
  }

  if (!redirect_uri) {
    return { success: false, error: "invalid_request", error_description: "redirect_uri is required" };
  }

  if (!code_challenge) {
    return { success: false, error: "invalid_request", error_description: "code_challenge is required (PKCE)" };
  }

  if (code_challenge_method !== "S256") {
    return { success: false, error: "invalid_request", error_description: "Only S256 code_challenge_method is supported" };
  }

  /** client_id 검증: ACCESS_KEY → DB API 키 → DCR 클라이언트(name-based 포함) */
  let oauthClient    = null;
  let isApiKeyClient = false;
  let boundKeyId     = null;
  /** client_id 자체가 API 키 원문인 호환 경로의 키 id. 원문은 저장하지 않고 이 id로 묶는다 */
  let rawKeyId       = null;
  const isAccessKey  = ACCESS_KEY && safeCompare(client_id || "", ACCESS_KEY);

  if (!isAccessKey) {
    /** 1순위: client_id 전체 문자열이 API 키인 경우 (v2.8.3 호환 경로) */
    const { validateApiKeyFromDB, validateApiKeyById } = await import("./admin/ApiKeyStore.js");
    try {
      const apiKeyResult = await validateApiKeyFromDB(client_id);
      if (apiKeyResult.valid) {
        isApiKeyClient = true;
        rawKeyId       = apiKeyResult.keyId;
      }
    } catch (err) {
      logWarn(`[OAuth] API key client lookup failed (code=${errorCode(err)}); continuing as a non-API-key client`);
    }

    if (!isApiKeyClient) {
      /** 2순위: DCR 등록된 클라이언트 조회 (v2.8.4 name-based binding 포함) */
      oauthClient = await getClient(client_id);
      if (oauthClient) {
        /** client_name = "apikey:<uuid>" 패턴이면 bound_key_id 경로 */
        const cnMatch = (oauthClient.client_name || "").match(/^apikey:([0-9a-f-]{36})$/i);
        if (cnMatch) {
          const extractedKeyId = cnMatch[1];
          const expectedSuffix = `_${extractedKeyId.replace(/-/g, "").slice(0, 8)}`.toLowerCase();
          /** 서버가 부여한 client_id 형식일 때만 키 바인딩을 인정한다 */
          if (String(client_id).toLowerCase().endsWith(expectedSuffix)) {
            try {
              const byIdResult = await validateApiKeyById(extractedKeyId);
              if (byIdResult.valid) {
                isApiKeyClient = true;
                boundKeyId     = extractedKeyId;
                recordOAuthBoundClientAuthorized();
              }
            } catch (err) {
              logWarn(`[OAuth] bound API key lookup failed (code=${errorCode(err)}); treating the client as non-API-key`);
            }
          }
        }
      } else {
        /** DCR 없이 접근하는 클라이언트 (claude.ai 등) — redirect_uri가 trusted면 허용 */
        if (!isAllowedRedirectUri(redirect_uri)) {
          return { success: false, error: "invalid_client", error_description: "Invalid client_id" };
        }
        /** anonymous client로 처리 — isApiKeyClient=false, oauthClient=null 유지 */
      }
    }
  }

  /** redirect_uri 검증 */
  if (oauthClient) {
    if (!validateRedirectUri(oauthClient, redirect_uri)) {
      return { success: false, error: "invalid_request", error_description: "redirect_uri not registered for this client" };
    }
  } else if (!isAllowedRedirectUri(redirect_uri)) {
    return { success: false, error: "invalid_request", error_description: "redirect_uri is not allowed" };
  }

  /** 인증 코드 생성 */
  const code = generateRandomString(32);

  const codeData = {
    ...codeClientIdentity(client_id, { isAccessKey, rawKeyId, boundKeyId }),
    redirect_uri,
    code_challenge,
    scope          : scope || "mcp",
    state,
    is_api_key     : isApiKeyClient,
    resource       : resource || null,
    created_at     : Date.now(),
    expires_at     : Date.now() + CODE_TTL_MS
  };

  /** 코드 저장 (Redis 또는 메모리) */
  if (REDIS_ENABLED) {
    await saveOAuthCode(code, codeData, CODE_TTL_SECONDS);
  } else {
    authCodes.set(code, codeData);
  }

  logInfo(`[OAuth] Authorization code issued for client: ${String(codeData.client_id).substring(0, 8)}***`);

  /** 리다이렉트 URL 구성 */
  const redirectUrl = new URL(redirect_uri);
  redirectUrl.searchParams.set("code", code);
  if (state) {
    redirectUrl.searchParams.set("state", state);
  }

  return {
    success    : true,
    code,
    redirectUri: redirect_uri,
    redirect   : redirectUrl.toString()
  };
}

/**
 * /token의 client_secret이 API 키이면 그 키 id. 무효 secret과 조회 실패는 null이며 기존 is_api_key 플래그로 넘어간다.
 *
 * @param {unknown} clientSecret
 * @returns {Promise<string|null>}
 */
async function resolveSecretBoundKeyId(clientSecret) {
  if (!clientSecret || typeof clientSecret !== "string") return null;
  try {
    const { validateApiKeyFromDB } = await import("./admin/ApiKeyStore.js");
    const apiKeyResult = await validateApiKeyFromDB(clientSecret);
    if (!apiKeyResult.valid) return null;
    logInfo(`[OAuth] /token client_secret bound to API key (keyId: ${apiKeyResult.keyId})`);
    return apiKeyResult.keyId;
  } catch (err) {
    logWarn(`[OAuth] /token client_secret key lookup failed (code=${errorCode(err)}); falling back to the is_api_key flag`);
  }
  return null;
}

/**
 * 키에 묶인 refresh token이 그 키의 지난 회전 퇴역 시각보다 먼저 발급됐는지. 요청의 client_secret이 현재 키로
 * 다시 묶었으면(secretBoundKeyId) 판정하지 않는다. 키 조회가 무효이거나 실패하면 이 판정으로 거부하지 않는다
 * (MCP 요청의 키 판정이 거부한다).
 *
 * @param {{ bound_key_id?: string|null, created_at?: number }} tokenData
 * @param {string|null} secretBoundKeyId
 * @returns {Promise<boolean>}
 */
async function refreshBindingRetired(tokenData, secretBoundKeyId) {
  if (secretBoundKeyId || !tokenData.bound_key_id) return false;
  const [{ validateApiKeyById }, { isAccessRetired }] = await Promise.all([
    import("./admin/ApiKeyStore.js"),
    import("./admin/key-lifecycle.js")
  ]);
  const key = await validateApiKeyById(tokenData.bound_key_id);
  return key.valid === true && isAccessRetired(tokenData.created_at ?? null, key.secretRetirements, Date.now());
}

/**
 * 키에 묶인 refresh token의 갱신을 거부할 사유. 거부하지 않으면 null이다.
 * 다른 키의 client_secret으로는 갱신할 수 없고, 키 회전 전에 발급된 토큰도 갱신할 수 없다.
 *
 * @param {{ bound_key_id?: string|null, created_at?: number }} tokenData
 * @param {string|null} secretBoundKeyId
 * @returns {Promise<string|null>}
 */
async function refreshRefusal(tokenData, secretBoundKeyId) {
  if (secretBoundKeyId && tokenData.bound_key_id && secretBoundKeyId !== tokenData.bound_key_id) {
    return "client_secret does not match the key this token is bound to";
  }
  return (await refreshBindingRetired(tokenData, secretBoundKeyId))
    ? "Refresh token was issued before the key was rotated"
    : null;
}

/** 토큰 기록을 지운다(Redis 또는 메모리). */
async function dropOAuthToken(token) {
  if (REDIS_ENABLED) await deleteOAuthToken(token);
  else accessTokens.delete(token);
}

/**
 * 인가 코드 교환을 거부할 사유. 만료, redirect_uri 불일치, 다른 client_id, 다른 resource, PKCE 실패 순으로 본다.
 * 거부하지 않으면 null이다.
 *
 * @param {object} codeData 소비한 인가 코드 기록
 * @param {{ redirect_uri?: string, code_verifier: string, client_id?: string, resource?: string }} request
 * @returns {{ error: string, error_description: string }|null}
 */
function codeGrantRefusal(codeData, { redirect_uri, code_verifier, client_id, resource }) {
  if (Date.now() > codeData.expires_at) return { error: "invalid_grant", error_description: "Authorization code expired" };
  if (codeData.redirect_uri !== redirect_uri) return { error: "invalid_grant", error_description: "redirect_uri mismatch" };
  /** 인가 코드를 받은 클라이언트만 교환할 수 있다 */
  if (!sameClient(codeData, client_id)) return { error: "invalid_grant", error_description: "client_id does not match the authorization code" };
  if (resourceMismatch(codeData.resource, resource)) {
    return { error: "invalid_target", error_description: "resource does not match the authorization request" };
  }
  if (!verifyCodeChallenge(code_verifier, codeData.code_challenge)) {
    return { error: "invalid_grant", error_description: "code_verifier validation failed" };
  }
  return null;
}

/**
 * refresh_token 그랜트. 토큰을 검증하고 거부 판정을 마친 뒤 한 번만 소비해 새 토큰 쌍을 발급한다.
 *
 * @param {{ refresh_token?: string, resource?: string }} params
 * @param {string|null} secretBoundKeyId client_secret이 가리키는 키 id
 * @returns {Promise<object>}
 */
async function refreshTokenGrant({ refresh_token, resource }, secretBoundKeyId) {
  if (!refresh_token) {
    return { success: false, error: "invalid_request", error_description: "refresh_token is required" };
  }

  let tokenData;
  if (REDIS_ENABLED) {
    tokenData = await getOAuthToken(refresh_token);
  } else {
    tokenData = accessTokens.get(refresh_token);
  }

  if (!tokenData || tokenData.type !== "refresh") {
    return { success: false, error: "invalid_grant", error_description: "Invalid refresh token" };
  }

  if (Date.now() > tokenData.expires_at) {
    await dropOAuthToken(refresh_token);
    return { success: false, error: "invalid_grant", error_description: "Refresh token expired" };
  }

  if (resourceMismatch(tokenData.resource, resource)) {
    return { success: false, error: "invalid_target", error_description: "resource does not match the original grant" };
  }

  const refusal = await refreshRefusal(tokenData, secretBoundKeyId);
  if (refusal) return { success: false, error: "invalid_grant", error_description: refusal };

  /**
   * 거부 판정을 마친 뒤 토큰을 소비한다. 거부된 요청은 토큰을 지우지 않고, 같은 토큰으로 동시에 갱신하면
   * 먼저 소비한 한 요청만 새 토큰을 받는다.
   */
  const consumed = REDIS_ENABLED
    ? await consumeOAuthToken(refresh_token)
    : (accessTokens.delete(refresh_token) ? tokenData : null);
  if (!consumed) {
    return { success: false, error: "invalid_grant", error_description: "Invalid refresh token" };
  }

  /** 새 액세스 토큰 발급 */
  const newAccessToken  = generateRandomString(32);
  const newRefreshToken = generateRandomString(32);

  const effectiveBoundId = secretBoundKeyId || tokenData.bound_key_id || null;
  const effectiveIsApiKey = effectiveBoundId ? true : (tokenData.is_api_key || false);

  const newAccessData = {
    type         : "access",
    client_id    : tokenData.client_id,
    scope        : tokenData.scope,
    is_api_key   : effectiveIsApiKey,
    bound_key_id : effectiveBoundId,
    resource     : tokenData.resource || resource || null,
    created_at   : Date.now(),
    expires_at   : Date.now() + TOKEN_TTL_MS
  };

  const newRefreshData = {
    type         : "refresh",
    client_id    : tokenData.client_id,
    scope        : tokenData.scope,
    is_api_key   : effectiveIsApiKey,
    bound_key_id : effectiveBoundId,
    resource     : tokenData.resource || resource || null,
    created_at   : Date.now(),
    expires_at   : Date.now() + REFRESH_TTL_SECONDS * 1000
  };

  if (REDIS_ENABLED) {
    await saveOAuthToken(newAccessToken, newAccessData, TOKEN_TTL_SECONDS);
    await saveOAuthToken(newRefreshToken, newRefreshData, REFRESH_TTL_SECONDS);
  } else {
    accessTokens.set(newAccessToken, newAccessData);
    accessTokens.set(newRefreshToken, newRefreshData);
  }

  return {
    success      : true,
    access_token : newAccessToken,
    token_type   : "Bearer",
    expires_in   : Math.floor(TOKEN_TTL_MS / 1000),
    refresh_token: newRefreshToken,
    scope        : tokenData.scope
  };
}

/**
 * 토큰 요청 처리 (POST /token)
 */
export async function handleToken(params) {
  const {
    grant_type,
    code,
    redirect_uri,
    code_verifier,
    client_secret,
    client_id,
    resource
  } = params;

  /**
   * client_secret으로 API 키 바인딩 추출:
   * claude.ai 등 OAuth 클라이언트는 사용자가 UI에 입력한 API 키를
   * POST /token body의 client_secret 파라미터로 전송한다.
   * 여기서 검증 성공 시 tokenData에 is_api_key=true + bound_key_id를 주입하여
   * 이후 MCP 요청이 정상 tenant 격리된 세션으로 인증되도록 한다.
   */
  const secretBoundKeyId = await resolveSecretBoundKeyId(client_secret);

  /** Refresh Token 처리 */
  if (grant_type === "refresh_token") return refreshTokenGrant(params, secretBoundKeyId);

  /** Authorization Code 처리 */
  if (grant_type !== "authorization_code") {
    return { success: false, error: "unsupported_grant_type", error_description: "Only authorization_code and refresh_token are supported" };
  }

  if (!code) {
    return { success: false, error: "invalid_request", error_description: "code is required" };
  }

  if (!code_verifier) {
    return { success: false, error: "invalid_request", error_description: "code_verifier is required (PKCE)" };
  }

  /** 인증 코드 검증 및 소비 (일회용) */
  let codeData;
  if (REDIS_ENABLED) {
    codeData = await consumeOAuthCode(code);
  } else {
    codeData = authCodes.get(code);
    if (codeData) {
      authCodes.delete(code);
    }
  }

  if (!codeData) {
    return { success: false, error: "invalid_grant", error_description: "Invalid authorization code" };
  }

  const refusal = codeGrantRefusal(codeData, { redirect_uri, code_verifier, client_id, resource });
  if (refusal) return { success: false, ...refusal };

  /** 등록 시점에 키에 묶인 클라이언트는 같은 키를 client_secret으로 제시해야 토큰을 받는다 */
  if (codeData.bound_by_client === true && secretBoundKeyId !== codeData.bound_key_id) {
    return { success: false, error: "invalid_client", error_description: "client authentication required" };
  }

  /** 액세스 토큰 생성 */
  const accessToken  = generateRandomString(32);
  const refreshToken = generateRandomString(32);

  const effectiveBoundId = secretBoundKeyId || codeData.bound_key_id || null;
  const effectiveIsApiKey = effectiveBoundId ? true : (codeData.is_api_key || false);

  const accessData = {
    type         : "access",
    client_id    : codeData.client_id,
    scope        : codeData.scope,
    is_api_key   : effectiveIsApiKey,
    bound_key_id : effectiveBoundId,
    resource     : codeData.resource || resource || null,
    created_at   : Date.now(),
    expires_at   : Date.now() + TOKEN_TTL_MS
  };

  const refreshData = {
    type         : "refresh",
    client_id    : codeData.client_id,
    scope        : codeData.scope,
    is_api_key   : effectiveIsApiKey,
    bound_key_id : effectiveBoundId,
    resource     : codeData.resource || resource || null,
    created_at   : Date.now(),
    expires_at   : Date.now() + REFRESH_TTL_SECONDS * 1000
  };

  if (REDIS_ENABLED) {
    await saveOAuthToken(accessToken, accessData, TOKEN_TTL_SECONDS);
    await saveOAuthToken(refreshToken, refreshData, REFRESH_TTL_SECONDS);
  } else {
    accessTokens.set(accessToken, accessData);
    accessTokens.set(refreshToken, refreshData);
  }

  logInfo(`[OAuth] Access token issued for client: ${codeData.client_id?.substring(0, 8)}***`);

  return {
    success      : true,
    access_token : accessToken,
    token_type   : "Bearer",
    expires_in   : Math.floor(TOKEN_TTL_MS / 1000),
    refresh_token: refreshToken,
    scope        : codeData.scope
  };
}

/**
 * 액세스 토큰 검증
 */
export async function validateAccessToken(token) {
  if (!token) {
    return { valid: false, reason: "No token provided" };
  }

  let tokenData;
  if (REDIS_ENABLED) {
    tokenData = await getOAuthToken(token);
  } else {
    tokenData = accessTokens.get(token);
  }

  if (!tokenData || tokenData.type !== "access") {
    return { valid: false, reason: "Invalid token" };
  }

  if (Date.now() > tokenData.expires_at) {
    if (REDIS_ENABLED) {
      await deleteOAuthToken(token);
    } else {
      accessTokens.delete(token);
    }
    return { valid: false, reason: "Token expired" };
  }

  return { valid: true, client_id: tokenData.client_id, scope: tokenData.scope, is_api_key: tokenData.is_api_key || false, bound_key_id: tokenData.bound_key_id || null, issued_at: tokenData.created_at ?? null };
}

/**
 * 동의 화면 HTML 생성
 * @param {object} params - OAuth 요청 파라미터
 * @param {string} clientName - 표시할 클라이언트 이름
 * @returns {string} HTML 문자열
 */
export function buildConsentHtml(params, clientName) {
  const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return `<!DOCTYPE html>
<html><head><title>Authorize — Memento MCP</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{background:#050a18;color:#e8edf8;font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.card{background:#0c1530;padding:2rem;border-radius:8px;border:1px solid rgba(255,255,255,0.07);max-width:420px;width:90%;text-align:center}
h2{margin:0 0 8px;font-size:1.25rem}
p{color:#94a3b8;font-size:14px;margin:8px 0 24px;line-height:1.5}
.app{color:#e8edf8;font-weight:600}
.scope{background:#1e293b;padding:4px 12px;border-radius:4px;font-size:13px;display:inline-block;margin:8px 4px;color:#8b9dc3}
.actions{margin-top:24px;display:flex;gap:12px;justify-content:center}
button{padding:10px 32px;border:none;border-radius:6px;font-weight:600;cursor:pointer;font-size:14px}
.allow{background:linear-gradient(135deg,#5b8ef0,#8b5cf6);color:#fff}
.allow:hover{opacity:0.9}
.deny{background:transparent;color:#94a3b8;border:1px solid rgba(255,255,255,0.15)}
.deny:hover{border-color:rgba(255,255,255,0.3)}</style>
</head><body><div class="card">
<h2>Authorize Access</h2>
<p><span class="app">${esc(clientName || "An application")}</span> wants to access your Memento MCP server.</p>
<div><span class="scope">${esc(params.scope || "mcp")}</span></div>
<form method="POST" action="/authorize">
<input type="hidden" name="response_type" value="${esc(params.response_type)}">
<input type="hidden" name="client_id" value="${esc(params.client_id)}">
<input type="hidden" name="redirect_uri" value="${esc(params.redirect_uri)}">
<input type="hidden" name="code_challenge" value="${esc(params.code_challenge)}">
<input type="hidden" name="code_challenge_method" value="${esc(params.code_challenge_method)}">
<input type="hidden" name="state" value="${esc(params.state || "")}">
<input type="hidden" name="scope" value="${esc(params.scope || "mcp")}">
<input type="hidden" name="resource" value="${esc(params.resource || "")}">
<div class="actions">
<button type="submit" name="decision" value="allow" class="allow">Allow</button>
<button type="submit" name="decision" value="deny" class="deny">Deny</button>
</div></form></div></body></html>`;
}

/**
 * 만료된 코드/토큰 정리
 */
export function cleanupExpiredOAuthData() {
  const now = Date.now();
  let cleanedCodes  = 0;
  let cleanedTokens = 0;

  for (const [code, data] of authCodes) {
    if (now > data.expires_at) {
      authCodes.delete(code);
      cleanedCodes++;
    }
  }

  for (const [token, data] of accessTokens) {
    if (now > data.expires_at) {
      accessTokens.delete(token);
      cleanedTokens++;
    }
  }

  if (cleanedCodes > 0 || cleanedTokens > 0) {
    logInfo(`[OAuth] Cleaned up ${cleanedCodes} codes, ${cleanedTokens} tokens`);
  }
}
