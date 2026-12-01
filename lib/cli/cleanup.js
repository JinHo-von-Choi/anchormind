import { ensureDatabaseUrl } from "./_database-url.js";

export const usage = [
  "Usage: memento-mcp cleanup [options]",
  "",
  "Remove noise fragments (low-quality, short content). Default: dry-run.",
  "",
  "Options:",
  "  --execute          Actually delete (without this flag, only previews deletions)",
  "  --include-nli      Also remove NLI-conflict fragments",
  "  --include-manual   Also remove fragments in scopes whose automatic cleanup is off",
  "                     (MEMENTO_RETENTION_MODE=manual or `memento-mcp retention set ... --auto-cleanup off`)",
  "",
  "Examples:",
  "  memento-mcp cleanup",
  "  memento-mcp cleanup --execute",
  "  memento-mcp cleanup --execute --include-nli",
].join("\n");

export default async function cleanup(args) {
  ensureDatabaseUrl();

  /** cleanup-noise.js reads process.argv.slice(2) directly */
  const savedArgv = process.argv;
  try {
    process.argv = ["node", "cleanup-noise.js", ...buildFlags(args)];
    await import("../../scripts/cleanup-noise.js");
  } finally {
    process.argv = savedArgv;
  }
}

function buildFlags(args) {
  const flags = [];
  if (args.execute)    flags.push("--execute");
  if (args["include-nli"] === true || args.includeNli) flags.push("--include-nli");
  if (args["include-manual"] === true || args.includeManual) flags.push("--include-manual");
  return flags;
}
