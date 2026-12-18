/**
 * CLI: key - 키 하나의 기억 옮기기와 비우기
 *
 * 서브명령:
 *   transfer <from-key> <to-key> --workspace W|--global|--all [--to-workspace W] [--keep-source] [--confirm]
 *   purge <key> [--workspace W|--global] [--include-anchors] [--permanent] [--keep-active] [--confirm]
 * <key>는 id 또는 이름이다. --confirm이 없으면 미리보기만 한다.
 *
 * 로컬 전용이며 서버와 같은 DB 설정(.env)으로 붙는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 */

import { shutdownPool }                    from "../tools/db.js";
import { listApiKeys, updateApiKeyStatus } from "../admin/ApiKeyStore.js";
import { keyMemoryUsage }                  from "../admin/workspace-overview.js";
import { broadcastKeyInvalidation }        from "../keys/invalidation.js";
import { pickOne, GroupCliError }          from "./group.js";
import { runCliJob, recordCliAudit, closeRedisClient } from "./_jobs.js";

export const usage = [
  "Usage: memento-mcp key <subcommand> [options]",
  "",
  "Move or empty the memory of one API key (local only, uses the server .env database settings).",
  "Without --confirm both commands only show a preview.",
  "",
  "Subcommands:",
  "  transfer <from-key> <to-key>   Move fragments to another key",
  "    --workspace W | --global | --all   Which fragments (required)",
  "    --to-workspace W                   Store them under this workspace of the target key",
  "    --keep-source                      Copy instead of move",
  "    --include-anchors                  Include anchors (the target key needs the anchor permission)",
  "  purge <key>                    Move the key's fragments to the trash",
  "    --workspace W | --global           Only these fragments (default: all)",
  "    --include-anchors                  Include anchors",
  "    --permanent                        Delete at once instead of using the trash; cannot be undone",
  "    --keep-active                      Do not deactivate the key when purging all its memory",
  "",
  "<key> accepts an id or a name.",
  "",
  "Options:",
  "  --confirm   Apply",
  "  --json      Print the result as JSON"
].join("\n");

/** 범위 옵션을 필터로 바꾼다. */
function scopeFilter(keyId, args, { required }) {
  const chosen = [typeof args.workspace === "string", args.global === true, args.all === true].filter(Boolean).length;
  if (chosen > 1) throw new GroupCliError("use only one of --workspace, --global and --all");
  if (required && chosen === 0) throw new GroupCliError("one of --workspace W, --global or --all is required");
  const base = { key_id: keyId, status: "all" };
  if (typeof args.workspace === "string") return { ...base, workspace_mode: "named", workspace: args.workspace };
  if (args.global === true)               return { ...base, workspace_mode: "global" };
  return base;
}

async function transfer(keys, pos, args) {
  const from = pickOne(keys, pos[0], "from-key");
  const to   = pickOne(keys, pos[1], "to-key");
  if (from.id === to.id) throw new GroupCliError("from-key and to-key must differ");
  return runCliJob({
    kind     : "transfer",
    params   : {
      toKey: to.id, copy: args["keep-source"] === true, includeAnchors: args["include-anchors"] === true,
      ...(typeof args["to-workspace"] === "string" ? { workspace: args["to-workspace"] } : {})
    },
    selection: { filter: { ...scopeFilter(from.id, args, { required: true }), status: args["keep-source"] === true ? "active" : undefined } }
  }, { confirm: args.confirm === true, auditKey: from.id, auditDetail: { toKey: to.id } });
}

async function purge(keys, pos, args) {
  const key       = pickOne(keys, pos[0], "key");
  const permanent = args.permanent === true;
  const filter    = scopeFilter(key.id, args, { required: false });
  const whole     = filter.workspace_mode === undefined;
  const usageNow  = await keyMemoryUsage(key.id);
  const readers   = usageNow.readers.map((r) => `${r.reader_name ?? r.reader_key_id ?? "master"} (${r.fragments} fragments)`);
  const disable   = whole && args["keep-active"] !== true && key.status === "active";
  return runCliJob({
    kind     : permanent ? "purge" : "trash",
    params   : {
      includeAnchors: args["include-anchors"] === true, includePending: true, includeProtected: true,
      ...(permanent && whole ? { historyOfKey: key.id } : {})
    },
    selection: { filter }
  }, {
    confirm     : args.confirm === true,
    auditKey    : key.id,
    previewExtra: () => [
      readers.length > 0 ? `read by other keys in the last ${usageNow.readersDays} days: ${readers.join(", ")}` : null,
      disable ? "the key will be deactivated first" : null
    ].filter(Boolean),
    beforeStart : async () => {
      if (!disable) return;
      await updateApiKeyStatus(key.id, "inactive");
      await broadcastKeyInvalidation([key.id]);
      await recordCliAudit("admin.key.status_update", key.id, { status: "inactive" });
    }
  });
}

/**
 * @param {object} args parseArgs 결과
 * @param {{ out?: Function }} [deps]
 */
export default async function key(args, { out = console.log } = {}) {
  const [sub, ...rest] = args._ ?? [];
  const commands = { transfer, purge };
  if (!sub || !Object.hasOwn(commands, sub)) {
    throw new GroupCliError(sub ? `unknown key subcommand: ${sub}` : 'subcommand is required. Run "memento-mcp key --help"');
  }
  try {
    const result = await commands[sub](await listApiKeys(), rest.map(String), args);
    out(args.json ? JSON.stringify(result.data, null, 2) : result.text);
    return result.data;
  } finally {
    await shutdownPool();
    await closeRedisClient();
  }
}
