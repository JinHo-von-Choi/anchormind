/**
 * Admin: 서버 설정 라우트
 *
 *   GET    /settings                          질문, 지금 값, 최근 기록, 확인이 필요한 것, 실행 중인 서버. brief=1이면 질문과 지금 값만
 *   GET    /settings/state                    적용을 기다리는 동안 화면이 되풀이해 읽는 상태(변경 번호, 서버 목록)
 *   POST   /settings/check                    저장하지 않고 값만 검사한다
 *   POST   /settings                          저장한다. restart가 true면 이어서 재시작한다
 *   GET    /settings/revisions                바꾼 기록
 *   POST   /settings/revisions/:id/undo       이전 값으로 되돌린다
 *   POST   /settings/confirm                  화면 접속에 영향을 주는 변경을 확정한다
 *   POST   /settings/restart                  서버를 다시 시작한다
 *   POST   /settings/test/llm                 저장하기 전의 값으로 LLM에 연결해 본다
 *   POST   /settings/attention/:item/keep     확인이 필요한 것을 이대로 둔다(다시 보이게 하려면 DELETE)
 *   POST   /settings/embedding/preview        모델을 바꿀 때 다시 만들 벡터 수와 걸릴 시간
 *   POST   /settings/embedding                벡터를 다시 만들기 시작한다
 *   GET    /settings/embedding                진행 상태
 *   POST   /settings/embedding/:id/apply      새 벡터를 쓰기 시작한다(설정을 저장하고 재시작)
 *   POST   /settings/embedding/:id/:action    멈추기, 이어 하기, 취소, 이전 벡터 지우기
 *
 * 보안 항목과 외부로 보내는 주소, 비밀값, 재시작은 settings.security 능력과 다시 인증(admin-step-up.js)이 필요하다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { readJsonBody } from "../utils.js";
import { logError } from "../logger.js";
import { REDIS_ENABLED, DEFAULT_DAILY_LIMIT, EMBEDDING_PROVIDER, EMBEDDING_MODEL, EMBEDDING_DIMENSIONS } from "../config.js";
import { getPrimaryPool } from "../tools/db.js";
import { getSessionCounts } from "../sessions.js";
import { QUESTIONS, TOPIC_SUMMARIES } from "../../config/setting-questions.js";
import { TOPICS, effectiveValues, settingOf } from "../../config/settings.js";
import { LLM_PROVIDER_NAMES, CLI_PROVIDER_NAMES, SELF_HOSTED_PROVIDER_NAMES } from "../llm/provider-names.js";
import {
  SettingsError, auditDetail, checkChanges, describeRevision, keepRevisions, mergeProviders, readHistory, readSnapshot, revisionTouchesSecurity,
  saveChanges, savedEnv, undoRevision
} from "../settings/service.js";
import { latestRevision, listRevisions, openRevisions } from "../settings/store.js";
import { listInstances, requestRestart, syncSettingsNow } from "../settings/sync.js";
import { canReexec } from "../settings/restart.js";
import { describeProbe, probeLlm } from "../settings/probe.js";
import { recentByQuestion } from "../settings/recent.js";
import { ATTENTION_ITEMS, acknowledge, findAttention, unacknowledge } from "../settings/attention.js";
import { keyOverrides } from "../settings/key-overrides.js";
import { retentionImpact } from "./RetentionPolicyStore.js";
import {
  EMBEDDING_PROVIDERS, RebuildError, cancelRebuild, currentRebuild, dropPreviousVectors, pauseRebuild, previewRebuild, readySettings, resumeRebuild, startRebuild
} from "../memory/embedding/rebuild.js";
import { safeErrorMessage, ADMIN_BASE } from "./admin-auth.js";
import { noteAdminAudit } from "./admin-audit-actions.js";
import { adminPrincipalOf, decide, requireCapability, requireFullScope } from "./AdminAuthz.js";
import { requireStepUp, stepUpMethod } from "./admin-step-up.js";

const MAX_REASON_LENGTH = 300;
const HISTORY_PAGE      = 30;

function send(res, status, body) {
  res.statusCode = status;
  res.end(JSON.stringify(body));
}

/** 기록에 남길 행위자 이름 */
const actorName = (principal) => (principal.kind === "master" ? "마스터 키" : principal.username);

function reasonOf(body) {
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  return reason === "" ? null : reason.slice(0, MAX_REASON_LENGTH);
}

/** 보안 능력과 다시 인증을 요구한다. 통과하지 못하면 응답을 쓰고 false다. */
async function requireSecurity(req, res, proof) {
  const principal = adminPrincipalOf(req);
  if (!requireCapability(req, res, { principal, cap: "settings.security" })) return false;
  const outcome = await requireStepUp(req, principal, proof);
  if (!outcome.ok) send(res, outcome.status, outcome.body);
  return outcome.ok;
}

const providerList = () => LLM_PROVIDER_NAMES.map((name) => ({
  name, cli: CLI_PROVIDER_NAMES.includes(name), selfHosted: SELF_HOSTED_PROVIDER_NAMES.includes(name)
}));

const embeddingNow = () => ({ provider: EMBEDDING_PROVIDER, model: EMBEDDING_MODEL, dimensions: EMBEDDING_DIMENSIONS, providers: EMBEDDING_PROVIDERS });

const QUESTION_VARS = new Set(QUESTIONS.flatMap((q) => q.vars));
const differs       = (s) => s.help !== undefined && (s.exposure === "secret" ? s.set : !s.isDefault);

/** 다른 화면이 설정 한 줄을 보여 줄 때 쓰는 짧은 응답 */
async function getBrief(res, pool) {
  const { settings, disabled } = await readSnapshot(pool);
  send(res, 200, {
    brief: true, disabled, questions: QUESTIONS, embedding: embeddingNow(), providers: providerList(),
    settings: settings.filter((s) => QUESTION_VARS.has(s.name)), changed: settings.filter(differs).length
  });
}

async function getSettings(req, res, _m, url) {
  const pool      = getPrimaryPool();
  const principal = adminPrincipalOf(req);
  if (url.searchParams.get("brief") === "1") {
    await getBrief(res, pool);
    return;
  }
  const raw       = await savedEnv(pool);
  const [snapshot, recent, overrides, servers, rebuild, method, last] = await Promise.all([
    readSnapshot(pool), recentByQuestion(pool), keyOverrides(pool, { dailyLimit: DEFAULT_DAILY_LIMIT }),
    listInstances(pool), currentRebuild(pool), stepUpMethod(req, principal), listRevisions(pool, { limit: 1 })
  ]);
  const attention = await findAttention(pool, { env: effectiveValues(raw), raw, counts: recent.counts });
  send(res, 200, {
    ...snapshot, topics: TOPICS, summaries: TOPIC_SUMMARIES, questions: QUESTIONS, recent: recent.byQuestion, overrides, attention, servers, rebuild,
    last: last.map(describeRevision), embedding: embeddingNow(),
    providers: providerList(), stepUp: method,
    can: { write: decide(principal, "settings.write").allowed, security: decide(principal, "settings.security").allowed },
    restart: { possible: canReexec, sessions: getSessionCounts().total, keepsSessions: REDIS_ENABLED }
  });
}

async function getState(req, res) {
  const pool = getPrimaryPool();
  const [revision, servers, open, recentRows] = await Promise.all([
    latestRevision(pool), listInstances(pool), openRevisions(pool), listRevisions(pool, { limit: 3 })
  ]);
  send(res, 200, { revision, servers, open: open.map(describeRevision), last: recentRows.map(describeRevision) });
}

/** 바꾼 뒤에 일어날 일 가운데 저장 전에 세어 볼 수 있는 것 */
async function impactsOf(values) {
  const impacts = {};
  if (values.get("MEMENTO_RETENTION_MODE") === "auto") impacts.retention = await retentionImpact();
  return impacts;
}

async function postCheck(req, res) {
  const body   = await readJsonBody(req);
  const result = await checkChanges(getPrimaryPool(), body?.changes);
  const { values, ...rest } = result;
  send(res, 200, { ...rest, names: [...values.keys()], impacts: await impactsOf(values), stepUp: await stepUpMethod(req, adminPrincipalOf(req)) });
}

async function postSettings(req, res) {
  const body    = await readJsonBody(req);
  const pool    = getPrimaryPool();
  const checked = await checkChanges(pool, body?.changes);
  if (checked.problems.length > 0) {
    send(res, 400, { error: "invalid_settings", problems: checked.problems });
    return;
  }
  const restart = body.restart === true;
  if ((checked.security || restart) && !await requireSecurity(req, res, body.proof)) return;
  const saved = await saveChanges(pool, {
    values: checked.values, actor: actorName(adminPrincipalOf(req)), reason: reasonOf(body), base: body.base ?? null
  });
  if (saved) noteAdminAudit(res, { targetId: String(saved.id), detail: { reason: reasonOf(body), changes: auditDetail(saved.changes) } });
  const restarting = Boolean(saved) && restart && checked.restart && canReexec;
  if (restarting) await restartSoon(pool);
  send(res, 200, { saved: Boolean(saved), id: saved?.id ?? null, status: saved?.status ?? "ok", needsRestart: Boolean(saved) && checked.restart, restarting });
}

/** 응답을 보낸 뒤 재시작한다. 요청은 DB에 적고 각 서버가 차례를 보고 다시 시작한다. */
async function restartSoon(pool) {
  await requestRestart(pool);
  setTimeout(() => { void syncSettingsNow(pool); }, 300).unref();
}

async function postRestart(req, res) {
  const body = await readJsonBody(req);
  if (!await requireSecurity(req, res, body?.proof)) return;
  if (!canReexec) throw new SettingsError(409, "restart_unsupported", "이 운영체제에서는 화면에서 다시 시작할 수 없다. 서버에서 직접 다시 시작한다");
  await restartSoon(getPrimaryPool());
  send(res, 202, { restarting: true });
}

async function getRevisions(req, res, _m, url) {
  const before = Number(url.searchParams.get("before"));
  const list   = await readHistory(getPrimaryPool(), { limit: HISTORY_PAGE + 1, before: Number.isInteger(before) && before > 0 ? before : null });
  send(res, 200, { revisions: list.slice(0, HISTORY_PAGE), more: list.length > HISTORY_PAGE });
}

async function postUndo(req, res, m) {
  const body = await readJsonBody(req);
  const pool = getPrimaryPool();
  const id   = Number(m[1]);
  if (await revisionTouchesSecurity(pool, id) && !await requireSecurity(req, res, body?.proof)) return;
  const result = await undoRevision(pool, id, { actor: actorName(adminPrincipalOf(req)), reason: reasonOf(body) });
  noteAdminAudit(res, { targetId: String(id), detail: { reason: reasonOf(body), changes: auditDetail(result.changes) } });
  send(res, 200, { id: result.id, status: result.status, skipped: result.skipped.map((name) => settingOf(name)?.label ?? name) });
}

async function postConfirm(req, res) {
  const kept = await keepRevisions(getPrimaryPool());
  send(res, 200, { kept });
}

/** 저장된 키를 쓰는 시험은 제공자와 주소가 그대로일 때만 된다(mergeProviders). 새 주소로 저장된 키가 나가지 않게 한다. */
async function postTestLlm(req, res) {
  const body = await readJsonBody(req);
  if (!await requireSecurity(req, res, body?.proof)) return;
  const env      = await savedEnv(getPrimaryPool());
  const [target] = mergeProviders([body.provider ?? {}], env.LLM_FALLBACKS);
  if (!LLM_PROVIDER_NAMES.includes(target.provider)) throw new SettingsError(400, "invalid_value", "지원하지 않는 제공자다");
  send(res, 200, describeProbe(await probeLlm(env, target), [target.apiKey]));
}

async function postKeep(req, res, m) {
  const item = m[1];
  if (!ATTENTION_ITEMS.includes(item)) throw new SettingsError(404, "not_found", "확인 항목이 없다");
  const body   = await readJsonBody(req);
  const reason = reasonOf(body);
  if (!reason) throw new SettingsError(400, "reason_required", "이대로 두는 이유를 적는다");
  await acknowledge(getPrimaryPool(), { item, reason, count: Math.max(0, Math.round(Number(body.count) || 0)), actor: actorName(adminPrincipalOf(req)) });
  noteAdminAudit(res, { targetId: item, detail: { reason } });
  send(res, 200, { kept: true });
}

async function deleteKeep(req, res, m) {
  await unacknowledge(getPrimaryPool(), m[1]);
  noteAdminAudit(res, { targetId: m[1] });
  send(res, 200, { kept: false });
}

async function postEmbeddingPreview(req, res) {
  const body = await readJsonBody(req);
  if (!await requireSecurity(req, res, body?.proof)) return;
  send(res, 200, await previewRebuild(getPrimaryPool(), body.values ?? {}));
}

async function postEmbeddingStart(req, res) {
  const body = await readJsonBody(req);
  if (!await requireSecurity(req, res, body?.proof)) return;
  const job = await startRebuild(getPrimaryPool(), body.values ?? {}, { actor: actorName(adminPrincipalOf(req)) });
  noteAdminAudit(res, { targetId: job.id, detail: { provider: job.provider, model: job.model, dimensions: job.dimensions } });
  send(res, 202, job);
}

const getEmbedding = async (req, res) => send(res, 200, { rebuild: await currentRebuild(getPrimaryPool()) });

/** 새 벡터가 준비된 임베딩 설정을 저장하고 재시작한다. 열은 새 설정으로 기동할 때 바뀐다. */
async function postEmbeddingApply(req, res, m) {
  const body = await readJsonBody(req);
  if (!await requireSecurity(req, res, body?.proof)) return;
  const pool  = getPrimaryPool();
  const saved = await saveChanges(pool, {
    values: await readySettings(pool, m[1]), actor: actorName(adminPrincipalOf(req)), reason: reasonOf(body) ?? "임베딩 모델 변경"
  });
  if (saved) noteAdminAudit(res, { targetId: m[1], detail: { action: "apply", changes: auditDetail(saved.changes) } });
  if (canReexec) await restartSoon(pool);
  send(res, 200, { id: saved?.id ?? null, restarting: canReexec });
}

const REBUILD_ACTIONS = { pause: pauseRebuild, resume: resumeRebuild, cancel: cancelRebuild, "drop-previous": dropPreviousVectors };

async function postEmbeddingAction(req, res, m) {
  const body = await readJsonBody(req);
  if (!await requireSecurity(req, res, body?.proof)) return;
  const act = Object.hasOwn(REBUILD_ACTIONS, m[2]) ? REBUILD_ACTIONS[m[2]] : null;
  if (!act) throw new SettingsError(404, "not_found", "할 수 없는 동작이다");
  noteAdminAudit(res, { targetId: m[1], detail: { action: m[2] } });
  send(res, 200, { rebuild: await act(getPrimaryPool(), m[1]) });
}

function sendError(res, err, path) {
  if (err instanceof SettingsError) {
    send(res, err.status, { error: err.code, message: err.message, ...err.extra });
  } else if (err instanceof RebuildError) {
    send(res, err.status, { error: err.code, message: err.message });
  } else if (err.statusCode === 413) {
    send(res, 413, { error: "Payload too large" });
  } else if (err.code === "42P01") {
    send(res, 503, { error: "migration_required", message: "설정 표가 없다. 서버에서 npm run migrate를 실행한 뒤 다시 연다" });
  } else {
    logError(`[Admin] ${path} error:`, err);
    send(res, 500, { error: safeErrorMessage(err) });
  }
}

const exact = (path) => (pathname) => (pathname === `${ADMIN_BASE}${path}` ? [] : null);
const regex = (path) => {
  const re = new RegExp(`^${ADMIN_BASE}${path}$`);
  return (pathname) => pathname.match(re);
};

const ROUTES = Object.freeze([
  { method: "GET",    match: exact("/settings"),                                          handler: getSettings },
  { method: "GET",    match: exact("/settings/state"),                                    handler: getState },
  { method: "POST",   match: exact("/settings/check"),                                    handler: postCheck },
  { method: "POST",   match: exact("/settings"),                                          handler: postSettings },
  { method: "GET",    match: exact("/settings/revisions"),                                handler: getRevisions },
  { method: "POST",   match: regex("/settings/revisions/(\\d{1,18})/undo"),               handler: postUndo },
  { method: "POST",   match: exact("/settings/confirm"),                                  handler: postConfirm },
  { method: "POST",   match: exact("/settings/restart"),                                  handler: postRestart },
  { method: "POST",   match: exact("/settings/test/llm"),                                 handler: postTestLlm },
  { method: "POST",   match: regex("/settings/attention/([a-z_]+)/keep"),                 handler: postKeep },
  { method: "DELETE", match: regex("/settings/attention/([a-z_]+)/keep"),                 handler: deleteKeep },
  { method: "POST",   match: exact("/settings/embedding/preview"),                        handler: postEmbeddingPreview },
  { method: "GET",    match: exact("/settings/embedding"),                                handler: getEmbedding },
  { method: "POST",   match: exact("/settings/embedding"),                                handler: postEmbeddingStart },
  { method: "POST",   match: regex("/settings/embedding/([0-9a-f-]{36})/apply"),          handler: postEmbeddingApply },
  { method: "POST",   match: regex("/settings/embedding/([0-9a-f-]{36})/([a-z-]+)"),      handler: postEmbeddingAction }
]);

/**
 * 이 모듈의 라우트를 찾아 처리한다. 설정은 서버 전체에 영향을 주므로 맡은 범위가 전체여야 한다.
 *
 * @returns {Promise<boolean>} 처리 여부
 */
export async function handleSettings(req, res, url) {
  for (const route of ROUTES) {
    if (req.method !== route.method) continue;
    const m = route.match(url.pathname);
    if (!m) continue;
    if (!requireFullScope(req, res)) return true;
    try {
      await route.handler(req, res, m, url);
    } catch (err) {
      sendError(res, err, url.pathname.slice(ADMIN_BASE.length));
    }
    return true;
  }
  return false;
}
