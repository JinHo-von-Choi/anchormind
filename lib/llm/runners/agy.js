/**
 * Google Antigravity CLI client for AnchorMind.
 *
 * The CLI runs in print-only, plan, and sandbox modes because this provider
 * is used only for JSON generation from memory prompts. It must never edit
 * the service working directory or approve tool calls.
 */

import { buildCliEnv } from "../util/cli-env.js";
import { cliToolApprovalMode, cliWorkDir } from "../util/cli-approval.js";
import { isCliInstalled, runCliProcess } from "../util/cli-process.js";

export function _rawIsAgyCLIAvailable(timeoutMs = null) {
  return isCliInstalled("agy", timeoutMs);
}

/**
 * Builds a non-interactive, read-only Antigravity invocation.
 *
 * @param {string} prompt
 * @param {{model?: string}} [options]
 * @returns {string[]}
 */
export function buildAgyArgs(prompt, options = {}) {
  const args = [
    "--output-format", "text",
    "--mode", "plan",
    "--sandbox"
  ];

  if (options.model) args.push("--model", options.model);
  // agy treats tokens after --print as the prompt, so all execution flags
  // must precede it to prevent them from being interpreted as model input.
  args.push("--print", prompt);
  return args;
}

/**
 * Runs Antigravity CLI in constrained print mode and returns its final text.
 *
 * @param {string} stdinContent
 * @param {string} prompt
 * @param {{timeoutMs?: number, model?: string}} [options]
 * @returns {Promise<string>}
 */
export async function runAgyCLI(stdinContent, prompt, options = {}) {
  const timeoutMs = options.timeoutMs || 120_000;
  const args      = buildAgyArgs(prompt, options);

  const { stdout } = await runCliProcess({
    command   : "agy",
    label     : "Antigravity CLI",
    args,
    env       : buildCliEnv("agy", { NO_COLOR: "1" }),
    cwd       : cliToolApprovalMode() === "all" ? undefined : cliWorkDir(),
    stdin     : stdinContent || "",
    timeoutMs,
    exitDetail: ({ stderr }) => stderr.trim().slice(0, 1000)
  });
  return stdout.trim();
}
