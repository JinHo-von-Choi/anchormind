/**
 * OpenCode CLI raw runner (memento-mcp)
 *
 * public API:
 *   _rawIsOpenCodeCLIAvailable() -- checks for the local `opencode` binary
 *   runOpenCodeCLI()             -- low-level CLI call for OpenCodeCliProvider
 */

import { execFile } from "node:child_process";
import { buildCliEnv } from "../util/cli-env.js";
import { cliToolApprovalMode, cliWorkDir } from "../util/cli-approval.js";
import { isCliInstalled, runCliProcess, stderrOrStdoutDetail } from "../util/cli-process.js";

let _openCodeRunFlagsCached = null;

/**
 * Check whether the OpenCode CLI binary is installed.
 *
 * @returns {Promise<boolean>}
 */
export function _rawIsOpenCodeCLIAvailable() {
  return isCliInstalled("opencode");
}

/**
 * Run OpenCode in non-interactive mode and return stdout.
 *
 * @param {string} prompt
 * @param {object} [options={}]
 * @param {number} [options.timeoutMs=60000]
 * @param {string} [options.model]   - provider/model value passed to `--model`
 * @param {string} [options.agent]   - optional OpenCode agent
 * @param {string} [options.variant] - optional model variant
 * @param {string} [options.cwd]     - working directory for OpenCode context
 *                                     (default: server directory when the approval mode is "all", otherwise an empty temp directory)
 * @returns {Promise<string>}
 */
export async function runOpenCodeCLI(prompt, options = {}) {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const approval  = cliToolApprovalMode();
  const cwd       = options.cwd ?? (approval === "all" ? process.cwd() : cliWorkDir());
  const flags     = await _getOpenCodeRunFlagSupport();

  const args = ["run", "--format", "default"];
  if (flags.dir) args.push("--dir", cwd);
  if (flags.pure) args.push("--pure");
  if (options.model) args.push("--model", options.model);
  if (options.agent) {
    assertOpenCodeFlagSupported(flags.agent, "--agent");
    args.push("--agent", options.agent);
  }
  if (options.variant && flags.variant) args.push("--variant", options.variant);
  args.push(prompt);

  const { stdout } = await runCliProcess({
    command   : "opencode",
    label     : "OpenCode CLI",
    args,
    env       : buildCliEnv("opencode", approval === "all"
      ? { NO_COLOR: "1" }
      : { NO_COLOR: "1", OPENCODE_PERMISSION: JSON.stringify({ "*": "deny" }) }),
    cwd       : approval === "all" ? (flags.dir ? undefined : cwd) : cliWorkDir(),
    timeoutMs,
    exitDetail: stderrOrStdoutDetail
  });
  return stdout.trim();
}

export async function _getOpenCodeRunFlagSupport() {
  if (_openCodeRunFlagsCached !== null) return _openCodeRunFlagsCached;

  try {
    const help = await execFileOutput("opencode", ["run", "--help"], 5_000);
    _openCodeRunFlagsCached = {
      agent  : help.includes("--agent"),
      dir    : help.includes("--dir"),
      pure   : help.includes("--pure"),
      variant: help.includes("--variant")
    };
  // 도움말 조회 실패 시 기본 실행 옵션을 쓴다
  } catch {
    _openCodeRunFlagsCached = {
      agent  : false,
      dir    : false,
      pure   : false,
      variant: false
    };
  }

  return _openCodeRunFlagsCached;
}

function assertOpenCodeFlagSupported(supported, flag) {
  if (!supported) {
    throw new Error(`OpenCode CLI does not support ${flag}; upgrade opencode or remove the matching provider option`);
  }
}

function execFileOutput(command, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout }, (err, stdout, stderr) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(`${stdout}\n${stderr}`);
    });
  });
}
