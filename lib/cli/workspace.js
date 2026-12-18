/**
 * CLI: workspace - 키별 workspace 별칭과 병합
 *
 * 서브명령:
 *   suggest [--key KEY]                         별칭 후보(경로형 workspace와 같은 이름의 일반 workspace)
 *   aliases <key>                               키의 별칭 목록
 *   alias <key> <alias> <workspace|none>        별칭 설정(none은 삭제)
 *   merge <key> <from> <to> [--confirm]         from 파편을 모두 to로 합친다(--confirm 없으면 미리보기)
 *   move <key> <to> --from W|--from-global ...  고른 파편만 to로 옮긴다(--confirm 없으면 미리보기)
 * <key>는 id 또는 이름이다. 바꾸는 명령은 관리 API와 같은 이름의 감사 이벤트를 outbox에 남긴다.
 *
 * 로컬 전용이며 서버와 같은 DB 설정(.env)으로 붙는다. Redis가 켜져 있으면 별칭 변경을 실행 중인 서버에 알린다.
 *
 * 작성자: 최진호
 * 작성일: 2026-11-04
 */

import { readFile }                     from "node:fs/promises";
import { shutdownPool }                 from "../tools/db.js";
import { listApiKeys }                  from "../admin/ApiKeyStore.js";
import {
  listWorkspaceAliases, setWorkspaceAlias, suggestWorkspaceAliases, normalizeAliasInput, WorkspaceAliasError
} from "../admin/WorkspaceAliasStore.js";
import { pickOne, GroupCliError }       from "./group.js";
import { broadcastKeyInvalidation }     from "../keys/invalidation.js";
import { suggestMoves }                 from "../admin/workspace-overview.js";
import { runCliJob, recordCliAudit, closeRedisClient } from "./_jobs.js";

export const usage = [
  "Usage: memento-mcp workspace <subcommand> [options]",
  "",
  "Manage per-key workspace aliases and merge workspaces that split under several names",
  "(local only, uses the server .env database settings).",
  "",
  "Subcommands:",
  "  suggest [--key KEY]                    Alias candidates: path-like workspaces whose last segment is",
  "                                         already a workspace of the same key",
  "  aliases <key>                          List a key's aliases",
  "  alias <key> <alias> <workspace|none>   Map requests for <alias> to <workspace> (none removes the alias)",
  "  merge <key> <from> <to> [--confirm]    Move fragments stored under <from> to <to>. Without --confirm",
  "                                         only previews. A live fragment whose content is already live",
  "                                         under <to> stays under <from> and is closed; if <to> only has",
  "                                         a closed copy, it stays as it is. A retention policy set on",
  "                                         <from> moves to <to>; if <to> has one too, the stricter",
  "                                         keeping rule wins (cleanup off, no expiry, longer period).",
  "  move <key> <to> --from W|--from-global Move only some fragments to <to> (retention policies stay)",
  "      --session ID | --topic T | --ids FILE   Narrow the selection (FILE has one fragment id per line)",
  "      --suggest                          Only fragments whose session used <to> and no other workspace;",
  "                                         without <to>, list the suggested workspaces",
  "      --include-anchors                  Include anchors",
  "      --confirm                          Apply. Without it only previews",
  "",
  "<key> accepts an id or a name.",
  "",
  "Options:",
  "  --json   Print the result as JSON"
].join("\n");

/** 병합으로 옮기는 보존 정책 한 줄 */
function policyLine({ result }) {
  const expiry  = result.no_expiry ? "no expiry" : (result.max_age_days ? `delete after ${result.max_age_days} days` : "expiry inherited");
  const resumes = result.auto_resume_at && new Date(result.auto_resume_at).getTime() > Date.now();
  const cleanup = !result.auto_lifecycle ? "auto cleanup off"
    : (resumes ? `auto cleanup resumes ${result.auto_resume_at}` : "auto cleanup on");
  return `retention policy for ${result.workspace}: ${cleanup}, ${expiry}`;
}

/** 파편 일부를 다른 workspace로 옮긴다. */
async function move(key, pos, args) {
  const from = typeof args.from === "string" ? args.from : null;
  if ((from === null) === (args["from-global"] !== true)) throw new GroupCliError("one of --from W or --from-global is required");
  const to = pos[1];
  if (to === undefined) {
    if (args.suggest !== true) throw new GroupCliError("move needs <to>");
    const { total, suggestions } = await suggestMoves(key.id, from);
    return {
      data: { total, suggestions },
      text: suggestions.map((s) => `${s.workspace}  ${s.count} fragments`).join("\n") || `(no suggestion for ${total} fragments)`
    };
  }
  const narrow = [typeof args.session === "string", typeof args.topic === "string", typeof args.ids === "string"].filter(Boolean).length;
  if (narrow > 1) throw new GroupCliError("use only one of --session, --topic and --ids");
  const filter = {
    key_id: key.id, status: "active",
    ...(from === null ? { workspace_mode: "global" } : { workspace_mode: "named", workspace: from }),
    ...(typeof args.session === "string" ? { session_id: args.session } : {}),
    ...(typeof args.topic === "string"   ? { topic: args.topic }        : {}),
    ...(args.suggest === true            ? { suggested_workspace: to }  : {}),
    ...(typeof args.ids === "string"
      ? { ids: (await readFile(args.ids, "utf8")).split(/\s+/).filter(Boolean).join(",") } : {})
  };
  return runCliJob({ kind: "move", params: { to, includeAnchors: args["include-anchors"] === true }, selection: { filter } },
    { confirm: args.confirm === true, auditKey: key.id, auditDetail: { from, to } });
}

/** workspace 전체를 합친다. */
function merge(key, pos, args) {
  const [, from, to] = pos;
  if (!from || !to) throw new GroupCliError("merge needs <from> and <to>");
  return runCliJob({ kind: "merge", params: { keyId: key.id, from, to } }, {
    confirm     : args.confirm === true,
    auditKey    : key.id,
    auditAction : "admin.key.workspace_merge",
    auditDetail : { from, to },
    previewExtra: (job) => (job.summary.effects.retentionPolicy ? [policyLine(job.summary.effects.retentionPolicy)] : [])
  });
}

/**
 * @param {string} sub
 * @param {string[]} pos
 * @param {object} args
 * @returns {Promise<{ text: string, data: unknown }>}
 */
async function run(sub, pos, args) {
  if (sub === "suggest") {
    const keyId = typeof args.key === "string" ? pickOne(await listApiKeys(), args.key, "key").id : null;
    const list  = await suggestWorkspaceAliases(keyId);
    return {
      data: list,
      text: list.map((s) => `${s.keyId}  ${s.alias} -> ${s.workspace}  (${s.aliasFragments} / ${s.workspaceFragments} fragments)`).join("\n")
        || "(no candidates)"
    };
  }

  const key = pickOne(await listApiKeys(), pos[0], "key");
  if (sub === "aliases") {
    const list = await listWorkspaceAliases(key.id);
    return { data: list, text: list.map((a) => `${a.alias} -> ${a.workspace}`).join("\n") || "(no aliases)" };
  }
  if (sub === "alias") {
    if (pos[2] === undefined) throw new GroupCliError("alias needs <alias> and <workspace|none>");
    const result = await setWorkspaceAlias(key.id, normalizeAliasInput(pos[1], pos[2] === "none" ? null : pos[2]));
    await recordCliAudit("admin.key.workspace_alias_update", key.id, { alias: result.alias, before: { workspace: result.previous }, after: { workspace: result.workspace } });
    await broadcastKeyInvalidation([key.id]);
    return { data: result, text: `${key.name}  ${result.alias}: ${result.previous ?? "(none)"} -> ${result.workspace ?? "(none)"}` };
  }
  if (sub === "merge") return merge(key, pos, args);
  if (sub === "move")  return move(key, pos, args);
  throw new GroupCliError(`unknown workspace subcommand: ${sub}`);
}

/**
 * @param {object} args parseArgs 결과
 * @param {{ out?: Function }} [deps]
 */
export default async function workspace(args, { out = console.log } = {}) {
  const [sub, ...pos] = args._ ?? [];
  if (!sub) throw new GroupCliError('subcommand is required. Run "memento-mcp workspace --help"');
  try {
    const result = await run(sub, pos.map(String), args);
    out(args.json ? JSON.stringify(result.data, null, 2) : result.text);
    return result.data;
  } catch (err) {
    if (err instanceof WorkspaceAliasError) throw new GroupCliError(err.message);
    throw err;
  } finally {
    await shutdownPool();
    await closeRedisClient();
  }
}
