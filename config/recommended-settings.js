/**
 * 운영 권장 설정 점검
 *
 * 작성자: 최진호
 * 작성일: 2026-10-03
 */

/**
 * hop 수만으로 전달 헤더를 믿는가. 신뢰 프록시 목록이 있으면 hop 수를 쓰지 않는다.
 *
 * @param {NodeJS.ProcessEnv} env
 * @returns {boolean}
 */
function hopsOnly(env) {
  const hops = Number(env.TRUST_PROXY_HOPS);
  return Number.isInteger(hops) && hops >= 1 && !String(env.MEMENTO_TRUSTED_PROXIES ?? "").trim();
}

/**
 * 운영 권장 설정 중 적용되지 않은 항목 이름 목록. 값은 싣지 않는다.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function recommendedSettingsGap(env = process.env) {
  const gap = [];
  if (hopsOnly(env))                                      gap.push("MEMENTO_TRUSTED_PROXIES");
  if (["reflect", "observe"].includes(env.MEMENTO_CORS_MODE)) gap.push("MEMENTO_CORS_MODE=allowlist");
  if (env.MCP_STRICT_ORIGIN === "false")                 gap.push("MCP_STRICT_ORIGIN=true");
  if (["warn", "off"].includes(env.MEMENTO_SESSION_CREDENTIAL_CHECK)) gap.push("MEMENTO_SESSION_CREDENTIAL_CHECK=enforce");
  if (env.MEMENTO_FRAME_OPTIONS === "off")               gap.push("MEMENTO_FRAME_OPTIONS=deny");
  if (env.MEMENTO_OAUTH_REDIRECT_CHECK === "warn")       gap.push("MEMENTO_OAUTH_REDIRECT_CHECK=enforce");
  if (env.MEMENTO_SSE_QUERY_KEY === "allow")             gap.push("MEMENTO_SSE_QUERY_KEY=deny");
  if (["warn", "off"].includes(env.MEMENTO_TOOL_ARGS_VALIDATION))    gap.push("MEMENTO_TOOL_ARGS_VALIDATION=enforce");
  return gap;
}
