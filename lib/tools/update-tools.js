// lib/tools/update-tools.js
import { checkForUpdate } from "../updater/version-checker.js";
import { UpdateCache }      from "../updater/cache.js";
import { detectInstallType } from "../updater/install-detector.js";
import { UpdateExecutor }   from "../updater/update-executor.js";
import { UPDATE_CHECK_INTERVAL_HOURS, githubToken } from "../config.js";
import { TOOL_HEAD }          from "./tool-head.js";
import { recordAudit }        from "../logging/audit-outbox.js";

const cache = new UpdateCache();

export const checkUpdateDefinition = {
  ...TOOL_HEAD.check_update,
  description: "현재 버전과 최신 GitHub 태그를 비교하여 업데이트 가용 여부를 확인합니다. master key 전용.",
  inputSchema: {
    type: "object",
    properties: {
      force: { type: "boolean", description: "true면 캐시 무시", default: false }
    }
  }
};

export const applyUpdateDefinition = {
  ...TOOL_HEAD.apply_update,
  description: "지정된 단계의 업데이트를 실행합니다. 사용자 동의 후 AI가 호출. master key 전용.",
  inputSchema: {
    type: "object",
    properties: {
      step:   { type: "string", enum: ["fetch", "install", "migrate"], description: "실행할 업데이트 단계" },
      dryRun: { type: "boolean", description: "true(기본)면 명령어 미리보기만", default: true }
    },
    required: ["step"]
  }
};

export async function tool_checkUpdate(args) {
  const force = args.force === true;
  if (!force) {
    const cached = cache.get();
    if (cached && !cache.isExpired(UPDATE_CHECK_INTERVAL_HOURS)) {
      return { ...cached, installType: cached.installType || await detectInstallType(), fromCache: true };
    }
  }
  const result      = await checkForUpdate({ githubToken: githubToken() });
  const installType = await detectInstallType();
  const updateCmd   = _getManualCommand(installType);
  const cacheData   = { ...result, installType, updateCommand: updateCmd };
  cache.set(cacheData);
  return { ...cacheData, fromCache: false };
}

export async function tool_applyUpdate(args) {
  const dryRun = args.dryRun !== false;
  const cached = cache.get();
  if (!cached?.latestVersion) return { success: false, error: "check_update를 먼저 실행하세요." };
  const installType = await detectInstallType();
  const executor    = new UpdateExecutor({ installType, targetVersion: `v${cached.latestVersion}` });
  const result      = await executor.executeStep(args.step, { dryRun });
  if (!dryRun) {
    recordAudit({
      action : "system.update.apply",
      outcome: result?.success === false ? "failure" : "success",
      actor  : args._auditActor,
      detail : { step: String(args.step ?? ""), targetVersion: String(cached.latestVersion), installType: String(installType) }
    });
  }
  return result;
}

function _getManualCommand(type) {
  return ({
    git:          "git pull && npm install",
    "npm-local":  "npm update anchormind-mcp",
    "npm-global": "npm install -g anchormind-mcp@latest",
    docker:       "docker pull jinhovonchoi/anchormind:latest",
    unknown:      "https://github.com/JinHo-von-Choi/anchormind/releases"
  })[type] || "https://github.com/JinHo-von-Choi/anchormind/releases";
}
