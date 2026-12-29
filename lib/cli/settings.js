/**
 * CLI: settings - 관리자 화면에서 저장한 설정 보기와 지우기
 *
 *   list                 저장한 설정과 값
 *   reset <이름>         저장한 값을 지워 .env나 기본값으로 돌아간다. 재시작이 필요한 항목은 그렇다고 알린다
 *   seal-key [--write]   비밀값을 저장할 때 쓰는 봉인 키를 만든다
 *
 * 잘못 저장한 값 때문에 화면에 들어가지 못할 때 서버에서 쓴다. 저장한 값을 모두 무시하고 띄우려면
 * MEMENTO_SETTINGS_SOURCE=env로 시작한다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { randomBytes } from "node:crypto";
import path from "node:path";

import { isLive, settingOf } from "../../config/settings.js";
import { withSettingsClient } from "../settings/connect.js";
import { inTransaction, readSettings, saveRevision } from "../settings/store.js";
import { baseEnv } from "../settings/overlay.js";
import { updateEnvFile } from "./_envFile.js";

export const usage = [
  "Usage: memento-mcp settings <subcommand>",
  "",
  "Show and remove the settings saved in the admin console (local only, uses the server .env database settings).",
  "",
  "Subcommands:",
  "  list                    Saved settings and their values",
  "  reset <NAME>            Remove a saved value and go back to .env or the default",
  "  seal-key [--write]      Create the key that encrypts saved secrets (MEMENTO_ADMIN_SEAL_KEY)",
  "",
  "Start the server with MEMENTO_SETTINGS_SOURCE=env to ignore every saved setting.",
  "",
  "Options:",
  "  --json    Print the result as JSON (list)",
  "  --write   Write the key to the .env file in the current directory (or DOTENV_CONFIG_PATH)"
].join("\n");

async function list(args) {
  const rows  = await withSettingsClient(baseEnv(), readSettings);
  const shown = rows.map((r) => ({
    name: r.name, label: settingOf(r.name)?.label ?? "", value: r.sealed ? "(비밀값)" : r.value, by: r.updated_by, at: new Date(r.updated_at).toISOString()
  }));
  if (args.json) {
    console.log(JSON.stringify(shown, null, 2));
    return;
  }
  if (shown.length === 0) console.log("관리자 화면에서 저장한 설정이 없다.");
  for (const row of shown) console.log(`${row.name}=${row.value}\n  ${row.label} (${row.by}, ${row.at})`);
}

async function reset(name) {
  if (!name) throw new Error("지울 설정의 이름을 적는다. 예: anchormind settings reset ALLOWED_ORIGINS");
  const saved = await withSettingsClient(baseEnv(), (db) => inTransaction(db, () => saveRevision(db, {
    items: [{ name, entry: null }], actor: "서버 명령", reason: "anchormind settings reset", isLive, needsConfirm: () => false
  })));
  if (!saved) {
    console.log(`${name}은 저장한 값이 없다.`);
    return;
  }
  const raw = baseEnv()[name];
  console.log(`${name}의 저장한 값을 지웠다. 이제 ${raw ? ".env나 환경 변수에 적힌 값" : "기본값"}을 쓴다.`);
  console.log(isLive(name) ? "실행 중인 서버에는 10초 안에 적용된다." : "서버를 다시 시작하면 적용된다.");
}

function sealKey(args) {
  if (baseEnv().MEMENTO_ADMIN_SEAL_KEY) {
    console.log("봉인 키가 이미 있다. 바꾸면 저장한 비밀값과 관리자 TOTP를 풀 수 없으므로 그대로 쓴다.");
    return;
  }
  const value = `v1:${randomBytes(32).toString("base64")}`;
  if (!args.write) {
    console.log(`.env에 아래 줄을 넣고 서버를 다시 시작한다. 잃어버리면 저장한 비밀값을 풀 수 없으니 따로 보관한다.\n\nMEMENTO_ADMIN_SEAL_KEY=${value}`);
    return;
  }
  const file = updateEnvFile(process.env.DOTENV_CONFIG_PATH || path.resolve(".env"), { MEMENTO_ADMIN_SEAL_KEY: value });
  console.log(`${file}에 봉인 키를 적었다. 서버를 다시 시작하면 화면에서 비밀값을 저장할 수 있다. 잃어버리면 풀 수 없으니 따로 보관한다.`);
}

export default async function settings(args) {
  const [command, name] = args._;
  if (command === "list") return list(args);
  if (command === "reset") return reset(name);
  if (command === "seal-key") return sealKey(args);
  console.log(usage);
  process.exitCode = command ? 1 : 0;
}
