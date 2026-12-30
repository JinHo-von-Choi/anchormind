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
  "  --lossy-splits     Instead of removing noise, restore long fragments whose split lost a file name,",
  "                     path or identifier. Shows the targets; add --execute to restore them",
  "",
  "Examples:",
  "  memento-mcp cleanup",
  "  memento-mcp cleanup --execute",
  "  memento-mcp cleanup --execute --include-nli",
  "  memento-mcp cleanup --lossy-splits",
].join("\n");

export default async function cleanup(args) {
  ensureDatabaseUrl();
  if (args["lossy-splits"] === true || args.lossySplits) return repairSplits(args.execute === true);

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

/** 나누면서 이름을 잃은 기억을 보여 주고, execute면 원본을 되살린다. */
async function repairSplits(execute) {
  const { listLossySplits, restoreSplitParent } = await import("../memory/consolidate/SplitRepair.js");
  const { shutdownPool } = await import("../tools/db.js");
  const { redisClient }  = await import("../redis.js");
  try {
    const splits = await listLossySplits();
    for (const { id, workspace, childIds, lost } of splits) {
      console.log(`${id}  workspace=${workspace ?? "-"}  children=${childIds.length}  lost: ${lost.join(", ")}`);
    }
    if (!execute) {
      console.log(`${splits.length} fragment(s) can be restored. Run again with --execute to restore them and close their children.`);
      return;
    }
    let restored = 0;
    for (const split of splits) if (await restoreSplitParent(split)) restored++;
    console.log(`Restored ${restored} of ${splits.length} fragment(s).`);
  } finally {
    await shutdownPool();
    redisClient.disconnect?.();
  }
}
