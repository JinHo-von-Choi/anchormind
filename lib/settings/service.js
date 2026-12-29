/**
 * 관리자 화면의 설정 읽기와 바꾸기
 *
 * 값을 보여 줄 때는 지금 서버가 쓰는 값과 저장한 값, 값을 정한 곳을 함께 낸다. 비밀값은 원문을 돌려주지 않는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { SETTINGS, effectiveValues, isLive, needsConfirm, settingOf } from "../../config/settings.js";
import { baseEnv, currentEnv, runningEnv } from "./overlay.js";
import { resolveStored, storedSettingsDisabled } from "./boot.js";
import { canSeal, openSetting, sealSetting, secretTail } from "./secrets.js";
import {
  confirmRevisions, inTransaction, latestRevision, listRevisions, openRevisions, readRevision, readSettings, rollbackRevision, saveRevision
} from "./store.js";
import { checkTogether, checkValue } from "./validate.js";
import { probeStartup } from "./probe.js";
import { syncSettingsNow } from "./sync.js";

/** 이용자에게 그대로 보일 수 있는 오류 */
export class SettingsError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name  = "SettingsError";
    this.status = status;
    this.code  = code;
    this.extra = extra;
  }
}

/* 저장한 값과 환경을 합쳐 읽기 */

/** 저장한 값을 얹은 환경. 다음에 기동하면 이 값으로 뜬다. */
async function savedState(db) {
  const rows           = await readSettings(db);
  const { values, problems } = resolveStored(rows, baseEnv());
  const env = { ...baseEnv() };
  for (const [name, value] of values) env[name] = value;
  return { rows, values, env, problems };
}

/** 값의 출처. 저장한 값, 환경 변수(.env 포함), 보안 수준, 기본값 순서로 본다. */
function sourceOf(name, stored, env) {
  if (stored.has(name)) return "stored";
  const raw = env[name];
  return raw !== undefined && raw.trim() !== "" ? "env" : "default";
}

/** 예비 LLM 목록에서 키를 뺀 모양 */
export function maskProviders(raw) {
  try {
    return JSON.parse(raw || "[]").map((item, from) => ({
      from,
      provider : String((typeof item === "string" ? item : item?.provider) ?? "").toLowerCase(),
      model    : item?.model ?? "",
      baseUrl  : item?.baseUrl ?? "",
      timeoutMs: item?.timeoutMs ?? null,
      hasKey   : Boolean(item?.apiKey),
      keyTail  : secretTail(item?.apiKey)
    }));
  } catch {
    return [];
  }
}

function secretView(entry, env, view) {
  const raw = env[entry.name] ?? "";
  view.set  = raw.trim() !== "";
  if (entry.type === "providers") view.items = maskProviders(raw);
  else view.tail = secretTail(raw);
}

/** 설정 하나를 화면에 보일 모양으로 바꾼다. */
function viewOf(entry, { row, saved, savedEnv, stored, running, returned }) {
  const { name, label, topic, exposure } = entry;
  if (exposure === "startup" || exposure === "command") return { name, label, topic, exposure, set: saved.get(name).set };
  const view = {
    name, label, topic, exposure, help: entry.help, type: entry.type, live: entry.live, confirm: entry.confirm,
    security: entry.security, sends: Boolean(entry.sends), words: entry.words ?? "", source: sourceOf(name, stored, baseEnv()),
    updatedAt: row?.updated_at ?? null, updatedBy: row?.updated_by ?? null
  };
  if (exposure === "secret") {
    secretView(entry, savedEnv, view);
    view.pending = !entry.live && (savedEnv[name] ?? "") !== (runningEnv()[name] ?? "");
    return view;
  }
  const value = saved.get(name);
  Object.assign(view, {
    value: value.value, isDefault: value.isDefault, default: entry.default === null ? "" : String(entry.default ?? ""),
    fallback: entry.fallback ?? "", values: entry.values, say: entry.say, min: entry.min, max: entry.max, unit: entry.unit ?? ""
  });
  view.running = running.get(name).value;
  view.pending = !entry.live && view.running !== view.value;
  if (stored.has(name)) view.returnsTo = returned.get(name).value;
  return view;
}

/**
 * 모든 설정의 지금 값.
 *
 * @param {import("pg").Pool} db
 * @returns {Promise<{ revision: number, disabled: boolean, canSeal: boolean, settings: object[], problems: object[], open: object[] }>}
 */
export async function readSnapshot(db) {
  const state   = await savedState(db);
  const rowOf   = new Map(state.rows.map((r) => [r.name, r]));
  const context = {
    saved   : effectiveValues(state.env), savedEnv: state.env, stored: state.values,
    running : effectiveValues(currentEnv()), returned: effectiveValues(baseEnv())
  };
  return {
    revision: await latestRevision(db),
    disabled: storedSettingsDisabled(baseEnv()),
    canSeal : canSeal(baseEnv()),
    settings: SETTINGS.map((entry) => viewOf(entry, { ...context, row: rowOf.get(entry.name) })),
    problems: state.problems,
    open    : (await openRevisions(db)).map(describeRevision)
  };
}

/* 바꿀 값 검사 */

/** 예비 LLM 목록의 키를 채운다. 키를 다시 적지 않은 줄은 저장된 키를 쓰되, 주소나 제공자를 바꿨으면 새 키를 요구한다. */
export function mergeProviders(items, currentRaw) {
  if (!Array.isArray(items)) throw new SettingsError(400, "invalid_value", "예비 모델 목록의 형식이 틀렸다");
  let current = [];
  try {
    current = JSON.parse(currentRaw || "[]");
  } catch {
    current = [];
  }
  return items.map((item, i) => {
    const before = Number.isInteger(item.from) && current[item.from] && typeof current[item.from] === "object" ? current[item.from] : null;
    const next   = { ...(before ?? {}), provider: item.provider, model: item.model || undefined, baseUrl: item.baseUrl || undefined, timeoutMs: item.timeoutMs || undefined };
    if (item.apiKey) next.apiKey = String(item.apiKey).trim();
    else if (before?.apiKey) {
      const moved = (before.baseUrl ?? "") !== (item.baseUrl ?? "") || String(before.provider).toLowerCase() !== String(item.provider).toLowerCase();
      if (moved) throw new SettingsError(400, "key_required", `${i + 1}번째 모델의 제공자나 주소를 바꿨으므로 키를 다시 넣는다`);
    }
    return Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined && v !== null));
  });
}

/** 화면이 보낸 변경을 검사해 평문 값으로 바꾼다. value가 null이면 저장한 값을 지운다. */
function normalizeChanges(input, env) {
  if (!Array.isArray(input) || input.length === 0) throw new SettingsError(400, "no_changes", "바꾼 설정이 없다");
  const values   = new Map();
  const problems = [];
  for (const change of input) {
    const entry = settingOf(change?.name);
    if (!entry || !["edit", "secret"].includes(entry.exposure)) {
      problems.push({ name: String(change?.name ?? "").slice(0, 80), message: "화면에서 바꿀 수 없는 설정이다" });
      continue;
    }
    if (change.value === null) {
      values.set(entry.name, null);
      continue;
    }
    const raw = entry.type === "providers" && Array.isArray(change.value)
      ? JSON.stringify(mergeProviders(change.value, env[entry.name]))
      : change.value;
    const checked = checkValue(entry.name, raw);
    if (checked.message) problems.push({ name: entry.name, message: checked.message });
    else values.set(entry.name, checked.value);
  }
  return { values, problems };
}

/** 바꾼 뒤의 환경 */
function envAfter(savedEnv, values) {
  const env = { ...savedEnv };
  for (const [name, value] of values) {
    if (value === null) env[name] = baseEnv()[name];
    else env[name] = value;
  }
  return env;
}

/** 설정 모듈을 새 값으로 불러와 본다. 바꾼 항목의 문제와 기동을 막는 오류만 알린다. */
async function preflightProblems(env, touched) {
  const outcome = await probeStartup(env);
  if (outcome.error) {
    return [{ name: null, message: `이 값으로는 서버가 시작되지 않는다: ${outcome.error}` }];
  }
  return outcome.result.issues.filter((i) => touched.has(i.name)).map((i) => ({ name: i.name, message: "서버가 이 값을 받아들이지 않는다" }));
}

/**
 * 저장하기 전 검사.
 *
 * @param {import("pg").Pool} db
 * @param {Array<{ name: string, value: unknown }>} changes
 * @returns {Promise<{ values: Map<string, string|null>, problems: Array<{ name: string|null, message: string }>, restart: boolean, confirm: boolean, security: boolean }>}
 */
export async function checkChanges(db, changes) {
  const { env } = await savedState(db);
  const { values, problems } = normalizeChanges(changes, env);
  const touched = new Set(values.keys());
  const next    = envAfter(env, values);
  const secret  = [...values].some(([name, value]) => value !== null && settingOf(name).exposure === "secret");
  if (secret && !canSeal(baseEnv())) {
    problems.push({ name: [...values.keys()].find((n) => settingOf(n).exposure === "secret"), message: "봉인 키(MEMENTO_ADMIN_SEAL_KEY)가 없어 비밀값을 저장할 수 없다" });
  }
  problems.push(...checkTogether(effectiveValues(next), touched));
  const restart = [...touched].some((name) => !isLive(name));
  if (problems.length === 0 && restart) problems.push(...await preflightProblems(next, touched));
  return {
    values, problems, restart,
    confirm : [...touched].some(needsConfirm),
    security: [...touched].some((name) => settingOf(name).security)
  };
}

/* 저장과 되돌리기 */

function assertWritable() {
  if (storedSettingsDisabled(baseEnv())) {
    throw new SettingsError(409, "settings_disabled", "MEMENTO_SETTINGS_SOURCE=env로 실행 중이라 저장한 설정을 쓰지 않는다. 이 값을 지우고 다시 시작하면 바꿀 수 있다");
  }
}

/** 다른 사람이 먼저 바꿨거나 서버가 새 설정으로 기동하는 중이면 저장하지 않는다. */
async function assertCurrent(client, base) {
  const latest = await latestRevision(client);
  if (base !== null && base !== undefined && Number(base) !== latest) {
    throw new SettingsError(409, "stale", "그사이 다른 사람이 설정을 바꿨다. 새 값을 불러온 뒤 다시 저장한다", { revision: latest });
  }
  if ((await openRevisions(client)).some((r) => r.status === "applying")) {
    throw new SettingsError(409, "applying", "서버가 새 설정으로 다시 시작하는 중이다. 끝난 뒤에 저장한다");
  }
}

/** 비밀값이면 봉인한다. null은 저장한 값을 지운다는 뜻이다. */
export function sealIfSecret(name, value) {
  if (value === null) return null;
  const sealed = settingOf(name).exposure === "secret";
  return { value: sealed ? sealSetting(baseEnv(), name, value) : value, sealed };
}

/** 봉인문은 저장할 때마다 달라지므로, 저장된 비밀값과 원문이 같은 항목은 뺀다. */
async function dropSameSecrets(client, items, values) {
  const rows = new Map((await readSettings(client)).filter((r) => r.sealed).map((r) => [r.name, r.value]));
  return items.filter(({ name, entry }) => {
    if (!entry?.sealed || !rows.has(name)) return true;
    try {
      return openSetting(baseEnv(), name, rows.get(name)) !== values.get(name);
    } catch {
      return true;
    }
  });
}

async function withClient(pool, work) {
  const client = await pool.connect();
  try {
    return await inTransaction(client, () => work(client));
  } finally {
    client.release();
  }
}

/**
 * 검사를 통과한 값을 저장하고 바로 적용할 항목을 적용한다.
 *
 * @param {import("pg").Pool} pool
 * @param {{ values: Map<string, string|null>, actor: string, reason?: string|null, base?: number|null }} input
 * @returns {Promise<{ id: number, status: string, changes: object[] }|null>}
 */
export async function saveChanges(pool, { values, actor, reason = null, base = null }) {
  assertWritable();
  const saved = await withClient(pool, async (client) => {
    await assertCurrent(client, base);
    const items = [...values].map(([name, value]) => ({ name, entry: sealIfSecret(name, value) }));
    return saveRevision(client, { items: await dropSameSecrets(client, items, values), actor, reason, isLive, needsConfirm });
  });
  if (saved) await syncSettingsNow(pool);
  return saved;
}

/**
 * 변경 묶음을 되돌린다. 아직 적용하지 않은 묶음은 취소하고, 적용한 묶음은 이전 값으로 새 묶음을 만든다.
 * 그 뒤에 다시 바뀐 항목은 그대로 둔다.
 *
 * @param {import("pg").Pool} pool
 * @param {number} id
 * @param {{ actor: string, reason?: string|null }} input
 * @returns {Promise<{ id: number, status: string, changes: object[], skipped: string[] }>}
 */
export async function undoRevision(pool, id, { actor, reason = null }) {
  assertWritable();
  const result = await withClient(pool, async (client) => {
    await assertCurrent(client, null);
    const target = await readRevision(client, id);
    if (!target) throw new SettingsError(404, "not_found", "변경 기록을 찾을 수 없다");
    if (["failed", "reverted"].includes(target.status)) throw new SettingsError(409, "already_undone", "이미 이전 값으로 돌아간 변경이다");
    if (target.status === "waiting") {
      await rollbackRevision(client, target, "reverted", "적용하기 전에 취소했다");
      return { id: Number(target.id), status: "reverted", changes: target.changes, skipped: [] };
    }
    const now     = new Map((await readSettings(client)).map((r) => [r.name, r]));
    const same    = (c) => (c.after === null ? !now.has(c.name) : now.get(c.name)?.value === c.after.value);
    const items   = target.changes.filter(same).map((c) => ({ name: c.name, entry: c.before }));
    const skipped = target.changes.filter((c) => !same(c)).map((c) => c.name);
    if (items.length === 0) throw new SettingsError(409, "changed_since", "그 뒤에 모두 다시 바뀌어 되돌릴 값이 없다");
    const saved = await saveRevision(client, { items, actor, reason, isLive, needsConfirm, reverts: Number(target.id) });
    return { ...saved, skipped };
  });
  await syncSettingsNow(pool);
  return result;
}

/** 화면 접속에 영향을 주는 변경을 확정한다. */
export async function keepRevisions(pool) {
  return confirmRevisions(pool);
}

/* 바꾼 기록 */

/** 변경 전후 값. 저장한 값이 없었으면 그때 쓰이던 환경 변수나 기본값을 보여 준다. */
function sideOf(name, entry, fallback) {
  if (settingOf(name)?.exposure === "secret" || entry?.sealed) return { secret: true, set: entry !== null };
  if (entry !== null) return { value: entry.value, source: "stored" };
  return { value: fallback.get(name)?.value ?? "", source: sourceOf(name, new Map(), baseEnv()) };
}

/** @param {object} row server_setting_revisions의 행 */
export function describeRevision(row) {
  const fallback = effectiveValues(baseEnv());
  return {
    id: Number(row.id), status: row.status, reason: row.reason, needsRestart: row.needs_restart, reverts: row.reverts === null ? null : Number(row.reverts),
    by: row.created_by, at: row.created_at, confirmUntil: row.confirm_until, error: row.error, undone: Boolean(row.undone),
    changes: row.changes.map((c) => {
      const entry = settingOf(c.name);
      return {
        name: c.name, label: entry?.label ?? c.name, topic: entry?.topic ?? null, security: entry?.security ?? false,
        before: sideOf(c.name, c.before, fallback), after: sideOf(c.name, c.after, fallback)
      };
    })
  };
}

export async function readHistory(db, options) {
  return (await listRevisions(db, options)).map(describeRevision);
}

/** 이 변경을 되돌리는 데 보안 능력이 필요한지 */
export async function revisionTouchesSecurity(db, id) {
  const row = await readRevision(db, id);
  return Boolean(row?.changes.some((c) => settingOf(c.name)?.security));
}

/**
 * 감사 기록에 남길 "이름: 이전 값 -> 새 값" 목록. 감사 기록의 배열은 문자열 같은 단일 값만 받는다.
 * 비밀값은 바뀌었다는 사실만 남긴다.
 *
 * @param {Array<{ name: string, before: object|null, after: object|null }>} changes
 * @returns {string[]}
 */
export function auditDetail(changes) {
  const show = (name, entry) => {
    if (entry === null) return "(기본값)";
    return entry.sealed || settingOf(name)?.exposure === "secret" ? "(비밀값)" : String(entry.value);
  };
  return changes.map((c) => `${c.name}: ${show(c.name, c.before)} -> ${show(c.name, c.after)}`);
}

/** 저장한 값까지 얹은 환경. 연결 시험이 쓴다. */
export async function savedEnv(db) {
  return (await savedState(db)).env;
}

