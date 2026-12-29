/**
 * 지원하는 LLM 제공자 이름
 *
 * 제공자 구현을 불러오지 않고 이름만 쓰는 곳(설정 검사, 관리자 화면)을 위해 따로 둔다.
 * lib/llm/registry.js의 구현 표와 이름이 다르면 서버가 기동하지 않는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

/** 서버에 설치한 명령으로 부르는 제공자. 키와 주소를 쓰지 않는다. */
export const CLI_PROVIDER_NAMES = Object.freeze(["gemini-cli", "agy-cli", "codex-cli", "copilot-cli", "qwen-cli", "opencode-cli"]);

/** 직접 운영하는 서버로 부르는 제공자. 주소가 필요하다. */
export const SELF_HOSTED_PROVIDER_NAMES = Object.freeze(["ollama", "vllm"]);

export const LLM_PROVIDER_NAMES = Object.freeze([
  "openai", "anthropic", "gemini", "groq", "openrouter", "xai", "deepseek", "mistral", "cohere", "zai",
  ...SELF_HOSTED_PROVIDER_NAMES, ...CLI_PROVIDER_NAMES
]);
