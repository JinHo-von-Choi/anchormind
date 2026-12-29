/**
 * 임베딩 모델 바꾸기
 *
 * 모델을 바꾸면 저장된 벡터를 모두 새 모델로 다시 만들어야 한다. 서버는 지금 벡터로 계속 검색하고, 이 작업이
 * 여벌 열(rebuild-columns.js)에 새 벡터를 채운다. 다 채우면 ready가 되고, 운영자가 적용하면 새 설정을 저장하고
 * 재시작한다. 열은 새 설정으로 기동할 때 바꿔 끼운다. 새 설정으로 뜨지 못해 이전 설정으로 돌아가거나 나중에
 * 되돌리면 이전 열로 되돌린다.
 *
 * 상태: running(만드는 중) -> ready(적용 대기) -> swapped(적용). paused는 멈춤, cancelled는 취소다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { randomUUID } from "node:crypto";

import { SCHEMA } from "../schema.js";
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL, EMBEDDING_PROVIDER } from "../../config.js";
import { logError, logInfo, logWarn } from "../../logger.js";
import { queryScoped, ROW_SUBJECT } from "../../tools/row-scope.js";
import { withOwnerClient } from "../../tools/db-owner.js";
import { baseEnv, runningEnv } from "../../settings/overlay.js";
import { resolveStored } from "../../settings/boot.js";
import { readSettings } from "../../settings/store.js";
import { canSeal, openSetting, sealSetting } from "../../settings/secrets.js";
import { RebuildEncoder } from "./rebuild-encoder.js";
import { vectorToSql } from "./embedding.js";
import { ignoreError } from "../../ignored-errors.js";
import {
  VECTOR_TABLES, addNextColumns, buildNextIndexes, dropSpareColumns, hasPreviousVectors, swapBack, swapToNext
} from "./rebuild-columns.js";

const T_REBUILDS = `${SCHEMA}.embedding_rebuilds`;
const T_PROFILE  = `${SCHEMA}.embedding_profile`;

const BATCH_SIZE     = 64;
const MAX_FAILURES   = 5;
const RETRY_BASE_MS  = 2_000;
const PREVIEW_LIMIT  = 50_000;
const PREVIEW_BATCH  = 32;
const LOCK_KEY       = 731103;

/** 쓴 만큼 요금이 나오는 제공자 */
const PAID_PROVIDERS = new Set(["openai", "gemini", "cloudflare"]);

/** 화면이 보내는 이름. 키만 비밀값이다. */
const EMBEDDING_NAMES = Object.freeze(["EMBEDDING_PROVIDER", "EMBEDDING_MODEL", "EMBEDDING_DIMENSIONS", "EMBEDDING_BASE_URL", "EMBEDDING_API_KEY"]);
export const EMBEDDING_PROVIDERS = Object.freeze(["openai", "gemini", "ollama", "localai", "cloudflare", "transformers", "custom"]);
const HAS_CONTROL     = /\p{Cc}/u;
const PREVIEW_TEXT    = "이 문장은 새 임베딩 모델의 속도를 재려고 보내는 시험 문장이다. 저장된 기억의 내용은 들어 있지 않다.";

/** 화면에 그대로 보이는 오류 */
export class RebuildError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name   = "RebuildError";
    this.status = status;
    this.code   = code;
  }
}

const invalid = (message) => new RebuildError(400, "invalid_value", message);

/* 새 설정 */

/**
 * 화면이 보낸 값을 검사한다. 적지 않은 값은 비운 것으로 저장해, 이전 제공자의 모델 이름이나 주소가 새 제공자에
 * 섞이지 않게 한다. 키는 비우면 지금 키를 그대로 쓴다.
 *
 * @param {Record<string, unknown>} input
 * @returns {Map<string, string>}
 */
function normalizeTarget(input) {
  const values = new Map(EMBEDDING_NAMES.map((name) => [name, String(input[name] ?? "").trim()]));
  const provider = values.get("EMBEDDING_PROVIDER").toLowerCase();
  if (!EMBEDDING_PROVIDERS.includes(provider)) throw invalid(`제공자는 ${EMBEDDING_PROVIDERS.join(", ")} 가운데 고른다`);
  values.set("EMBEDDING_PROVIDER", provider);
  const dims = values.get("EMBEDDING_DIMENSIONS");
  if (dims !== "" && !/^[1-9]\d{0,3}$/.test(dims)) throw invalid("차원 수는 1~9999 사이 숫자로 적는다");
  const url = values.get("EMBEDDING_BASE_URL");
  if (url !== "" && !/^https?:\/\/[^\s@]+$/.test(url)) throw invalid("주소는 https:// 또는 http://로 시작하고 계정 정보가 없어야 한다");
  if (provider === "custom" && (url === "" || values.get("EMBEDDING_MODEL") === "")) throw invalid("직접 정한 서비스는 주소와 모델 이름이 필요하다");
  if ([...values.values()].some((v) => v.length > 500 || HAS_CONTROL.test(v))) throw invalid("값이 너무 길거나 제어 문자가 있다");
  if (values.get("EMBEDDING_API_KEY") === "") values.delete("EMBEDDING_API_KEY");
  return values;
}

/** 저장한 설정과 새 임베딩 값을 얹은 환경 */
async function targetEnv(pool, values) {
  const stored = resolveStored(await readSettings(pool), baseEnv()).values;
  return { ...baseEnv(), ...Object.fromEntries(stored), ...Object.fromEntries(values) };
}

/** 저장된 키를 다른 주소로 보내지 않는다. 주소나 제공자를 바꾸면 키를 새로 받는다. */
function assertKeyStays(values, env) {
  if (values.has("EMBEDDING_API_KEY") || !env.EMBEDDING_API_KEY) return;
  const moved = values.get("EMBEDDING_PROVIDER") !== EMBEDDING_PROVIDER || values.get("EMBEDDING_BASE_URL") !== (runningEnv().EMBEDDING_BASE_URL ?? "");
  if (!moved) return;
  if (["transformers", "ollama", "localai"].includes(values.get("EMBEDDING_PROVIDER"))) values.set("EMBEDDING_API_KEY", "");
  else throw invalid("제공자나 주소를 바꾸면 새 주소에서 쓸 API 키를 다시 넣는다");
}

function assertSealable(values) {
  if (values.get("EMBEDDING_API_KEY") && !canSeal(baseEnv())) throw invalid("봉인 키(MEMENTO_ADMIN_SEAL_KEY)가 없어 API 키를 저장할 수 없다");
}

const sealTarget = (values) => Object.fromEntries([...values].map(([name, value]) => (
  name === "EMBEDDING_API_KEY" && value !== "" ? [name, { value: sealSetting(baseEnv(), name, value), sealed: true }] : [name, { value, sealed: false }])));

const openTarget = (settings) => new Map(Object.entries(settings).map(([name, entry]) =>
  [name, entry.sealed ? openSetting(baseEnv(), name, entry.value) : entry.value]));

/* 미리 보기 */

async function countVectors(pool) {
  const counts = {};
  for (const { table } of VECTOR_TABLES) {
    const { rows } = await queryScoped(pool, `SELECT count(embedding)::int AS n FROM ${SCHEMA}.${table}`, [], ROW_SUBJECT.SYSTEM);
    counts[table] = rows[0].n;
  }
  return counts;
}

/** 새 모델에 연결해 차원 수와 속도를 잰다. */
async function measure(env) {
  const encoder = new RebuildEncoder(env);
  try {
    const limit = new Promise((_, reject) => { setTimeout(() => reject(new Error("timeout")), PREVIEW_LIMIT).unref(); });
    const warm  = await Promise.race([encoder.encode([PREVIEW_TEXT]), limit]);
    const began = Date.now();
    await Promise.race([encoder.encode(Array.from({ length: PREVIEW_BATCH }, (_, i) => `${PREVIEW_TEXT} ${i}`)), limit]);
    return { ...await encoder.ready, dimensions: warm[0].length, perSecond: PREVIEW_BATCH / Math.max((Date.now() - began) / 1000, 0.001) };
  } finally {
    encoder.close();
  }
}

function connectionError(err) {
  if (err.message === "timeout") return invalid("50초 안에 답이 없다. 모델을 처음 쓰면 내려받는 시간이 걸리므로 잠시 뒤 다시 확인한다");
  return invalid(`새 모델에 연결하지 못했다: ${err.message}`);
}

/**
 * 새 모델에 연결해 보고, 다시 만들 벡터 수와 걸릴 시간을 어림한다.
 *
 * @returns {Promise<object>}
 */
export async function previewRebuild(pool, input) {
  const values = normalizeTarget(input);
  const env    = await targetEnv(pool, values);
  assertKeyStays(values, env);
  const speed  = await measure({ ...env, ...Object.fromEntries(values) }).catch((err) => { throw connectionError(err); });
  const counts = await countVectors(pool);
  const total  = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return {
    provider: speed.provider, model: speed.model, dimensions: speed.dimensions, counts, total,
    seconds : Math.ceil(total / speed.perSecond), paid: PAID_PROVIDERS.has(speed.provider), address: values.get("EMBEDDING_BASE_URL"),
    current : { provider: EMBEDDING_PROVIDER, model: EMBEDDING_MODEL, dimensions: EMBEDDING_DIMENSIONS },
    same    : speed.provider === EMBEDDING_PROVIDER && speed.model === EMBEDDING_MODEL && speed.dimensions === EMBEDDING_DIMENSIONS
  };
}

/* 작업 상태 */

const shape = (row) => row && {
  id: row.id, status: row.status, provider: row.provider, model: row.model, dimensions: row.dimensions, progress: row.progress,
  error: row.error, by: row.created_by, at: row.created_at, finishedAt: row.finished_at
};

async function readRebuild(pool, id) {
  const { rows } = await pool.query(`SELECT * FROM ${T_REBUILDS} WHERE id = $1`, [id]);
  if (!rows[0]) throw new RebuildError(404, "not_found", "작업을 찾을 수 없다");
  return rows[0];
}

/** 진행 중인 작업이나, 이전 벡터가 남아 있는 마지막 작업. 없으면 null */
export async function currentRebuild(pool) {
  const { rows } = await pool.query(`SELECT * FROM ${T_REBUILDS} WHERE status IN ('running', 'paused', 'ready', 'swapped') ORDER BY created_at DESC LIMIT 1`);
  if (!rows[0]) return null;
  return { ...shape(rows[0]), hasPrevious: rows[0].status === "swapped" && await hasPreviousVectors(pool) };
}

async function setStatus(pool, id, status, { error = null, from }) {
  const { rows } = await pool.query(
    `UPDATE ${T_REBUILDS} SET status = $2, error = $3, finished_at = CASE WHEN $2 IN ('swapped', 'cancelled') THEN NOW() END
      WHERE id = $1 AND status = ANY($4) RETURNING *`, [id, status, error, from]);
  if (!rows[0]) throw new RebuildError(409, "wrong_state", "지금 상태에서는 할 수 없다. 화면을 새로 고친다");
  return shape(rows[0]);
}

const saveProgress = (pool, id, progress) => pool.query(`UPDATE ${T_REBUILDS} SET progress = progress || $2::jsonb WHERE id = $1`, [id, JSON.stringify(progress)]);

/* 벡터 채우기 */

/** 다시 만들 행을 읽는다. 구간은 부모 본문에서 잘라 쓴다. */
const SOURCES = Object.freeze({
  fragments               : { sql: `SELECT t.id AS key, t.content AS text, t.content_hash AS stamp FROM ${SCHEMA}.fragments t` },
  fragment_synthetic_query: { sql: `SELECT t.id::text AS key, t.query_text AS text, NULL AS stamp FROM ${SCHEMA}.fragment_synthetic_query t` },
  fragment_segment        : {
    sql : `SELECT t.id::text AS key, f.content AS text, NULL AS stamp, t.seg_start, t.seg_end
             FROM ${SCHEMA}.fragment_segment t JOIN ${SCHEMA}.fragments f ON f.id = t.fragment_id`,
    text: (row) => row.text.slice(row.seg_start, row.seg_end)
  },
  morpheme_dict           : { sql: `SELECT t.morpheme AS key, t.morpheme AS text, NULL AS stamp FROM ${SCHEMA}.morpheme_dict t` }
});

async function nextRows(pool, { table, key }) {
  const { rows } = await queryScoped(pool,
    `${SOURCES[table].sql} WHERE t.embedding IS NOT NULL AND t.embedding_next IS NULL ORDER BY t.${key} LIMIT ${BATCH_SIZE}`, [], ROW_SUBJECT.SYSTEM);
  return rows;
}

/** 읽은 뒤에 본문이 바뀐 파편에는 쓰지 않는다. */
async function storeRows(pool, { table, key }, rows, vectors) {
  const type  = table === "fragments" || table === "morpheme_dict" ? "text" : "bigint";
  const stale = table === "fragments" ? "AND t.content_hash = v.stamp" : "";
  await queryScoped(pool,
    `UPDATE ${SCHEMA}.${table} t SET embedding_next = v.vector::vector
       FROM unnest($1::${type}[], $2::text[], $3::text[]) AS v(key, vector, stamp)
      WHERE t.${key} = v.key ${stale}`,
    [rows.map((r) => r.key), vectors.map(vectorToSql), rows.map((r) => r.stamp)], ROW_SUBJECT.SYSTEM);
}

/** 이 프로세스가 돌리는 작업. 다른 서버가 돌리는지는 DB 잠금으로 안다. */
let active = null;

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });

async function encodeWithRetry(encoder, texts, control) {
  for (let failures = 0; ; ) {
    try {
      return await encoder.encode(texts);
    } catch (err) {
      failures++;
      if (failures >= MAX_FAILURES || control.stopped) throw err;
      logWarn(`[EmbeddingRebuild] 벡터를 만들지 못해 다시 시도한다(${failures}/${MAX_FAILURES}): ${err.message}`);
      await wait(RETRY_BASE_MS * 2 ** (failures - 1));
    }
  }
}

async function fillTable(pool, spec, encoder, { control, progress, id }) {
  const toText = SOURCES[spec.table].text ?? ((row) => row.text);
  while (!control.stopped) {
    const rows = await nextRows(pool, spec);
    if (rows.length === 0) return;
    const vectors = await encodeWithRetry(encoder, rows.map(toText), control);
    await storeRows(pool, spec, rows, vectors);
    progress.done += rows.length;
    if (Date.now() - progress.savedAt > 2_000) {
      progress.savedAt = Date.now();
      await saveProgress(pool, id, { done: progress.done, total: progress.total, phase: "fill" });
    }
  }
}

async function countDone(pool) {
  let done = 0;
  for (const { table } of VECTOR_TABLES) {
    const { rows } = await queryScoped(pool, `SELECT count(embedding_next)::int AS n FROM ${SCHEMA}.${table}`, [], ROW_SUBJECT.SYSTEM);
    done += rows[0].n;
  }
  return done;
}

async function fillAll(pool, job, control) {
  const encoder  = new RebuildEncoder(await targetEnv(pool, openTarget(job.settings)));
  const total    = Object.values(await countVectors(pool)).reduce((sum, n) => sum + n, 0);
  const progress = { done: await countDone(pool), total, savedAt: 0 };
  try {
    for (const spec of VECTOR_TABLES) await fillTable(pool, spec, encoder, { control, progress, id: job.id });
  } finally {
    encoder.close();
  }
  return progress;
}

async function runJob(pool, job, control) {
  const storage  = job.progress.storage ?? "vector";
  const progress = await fillAll(pool, job, control);
  if (control.stopped) return;
  await saveProgress(pool, job.id, { done: progress.done, total: progress.total, phase: "index" });
  await withOwnerClient((db) => buildNextIndexes(db, { dimensions: job.dimensions, storage }));
  if (control.stopped) return;
  await saveProgress(pool, job.id, { done: progress.done, total: progress.total, phase: "ready" });
  await setStatus(pool, job.id, "ready", { from: ["running"] });
  logInfo(`[EmbeddingRebuild] 새 벡터 ${progress.done}개를 만들었다. 설정 화면에서 적용한다`);
}

/** 같은 작업을 두 서버가 함께 돌리지 않게 잠금을 쥐고 돌린다. */
async function runLocked(pool, id, control) {
  const holder = await pool.connect();
  try {
    const { rows } = await holder.query("SELECT pg_try_advisory_lock($1) AS got", [LOCK_KEY]);
    if (!rows[0].got) return;
    try {
      const job = await readRebuild(pool, id);
      if (job.status === "running") await runJob(pool, job, control);
    } finally {
      await holder.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]);
    }
  } finally {
    holder.release();
  }
}

function launch(pool, id) {
  if (active) return;
  const control = { stopped: false };
  active = {
    control,
    done: runLocked(pool, id, control).catch(async (err) => {
      logError("[EmbeddingRebuild] 벡터를 다시 만들다 멈췄다", err);
      await setStatus(pool, id, "paused", { error: err.message.slice(0, 500), from: ["running"] }).catch(ignoreError("embedding_rebuild.pause"));
    }).finally(() => { active = null; })
  };
}

async function stopActive() {
  if (!active) return;
  active.control.stopped = true;
  await active.done;
}

/* 화면의 동작 */

/** 새 벡터를 만들기 시작한다. */
export async function startRebuild(pool, input, { actor }) {
  const values = normalizeTarget(input);
  assertSealable(values);
  const env    = await targetEnv(pool, values);
  assertKeyStays(values, env);
  const speed  = await measure({ ...env, ...Object.fromEntries(values) }).catch((err) => { throw connectionError(err); });
  const { rows: open } = await pool.query(`SELECT 1 FROM ${T_REBUILDS} WHERE status IN ('running', 'paused', 'ready')`);
  if (open.length > 0) throw new RebuildError(409, "already_running", "이미 진행 중인 작업이 있다");
  values.set("EMBEDDING_DIMENSIONS", String(speed.dimensions));
  await withOwnerClient((db) => addNextColumns(db, { dimensions: speed.dimensions, storage: speed.storage }));
  const { rows } = await pool.query(
    `INSERT INTO ${T_REBUILDS} (id, status, provider, model, dimensions, settings, progress, created_by)
     VALUES ($1, 'running', $2, $3, $4, $5::jsonb, $6::jsonb, $7) RETURNING *`,
    [randomUUID(), speed.provider, speed.model, speed.dimensions, JSON.stringify(sealTarget(values)), JSON.stringify({ phase: "fill", storage: speed.storage }), actor]);
  launch(pool, rows[0].id);
  return shape(rows[0]);
}

export async function pauseRebuild(pool, id) {
  const job = await setStatus(pool, id, "paused", { from: ["running"] });
  await stopActive();
  return job;
}

export async function resumeRebuild(pool, id) {
  const job = await setStatus(pool, id, "running", { from: ["paused"] });
  launch(pool, id);
  return job;
}

export async function cancelRebuild(pool, id) {
  const job = await setStatus(pool, id, "cancelled", { from: ["running", "paused", "ready"] });
  await stopActive();
  await withOwnerClient(dropSpareColumns);
  return job;
}

/** 바꾼 뒤 남겨 둔 이전 벡터를 지운다. 지우면 설정을 되돌릴 때 벡터를 다시 만들어야 한다. */
export async function dropPreviousVectors(pool, id) {
  const job = await readRebuild(pool, id);
  if (job.status !== "swapped") throw new RebuildError(409, "wrong_state", "지울 이전 벡터가 없다");
  await withOwnerClient(dropSpareColumns);
  return currentRebuild(pool);
}

/** 적용할 설정 값. 저장은 설정 서비스가 한다. */
export async function readySettings(pool, id) {
  const job = await readRebuild(pool, id);
  if (job.status !== "ready") throw new RebuildError(409, "wrong_state", "새 벡터가 아직 준비되지 않았다");
  return openTarget(job.settings);
}

/** 서버를 다시 시작해 멈춘 작업을 잇는다. */
export async function resumeInterruptedRebuild(pool) {
  const { rows } = await pool.query(`SELECT id FROM ${T_REBUILDS} WHERE status = 'running'`);
  if (rows[0]) launch(pool, rows[0].id);
}

export const stopRebuild = stopActive;

/* 기동할 때 열 맞추기 */

const recordProfile = (db, { provider, model, dimensions }) => db.query(
  `INSERT INTO ${T_PROFILE} (id, provider, model, dimensions, recorded_at) VALUES (1, $1, $2, $3, NOW())
   ON CONFLICT (id) DO UPDATE SET provider = EXCLUDED.provider, model = EXCLUDED.model, dimensions = EXCLUDED.dimensions, recorded_at = NOW()`,
  [provider, model, dimensions]);

const matches = (row) => row.provider === EMBEDDING_PROVIDER && row.model === EMBEDDING_MODEL && row.dimensions === Number(EMBEDDING_DIMENSIONS);

/**
 * 지금 설정에 맞는 벡터 열을 쓴다. 준비된 작업의 모델로 기동하면 새 열을 끼우고, 바꾸기 전 모델로 돌아왔으면
 * 이전 열을 되돌린다.
 *
 * @param {import("pg").Pool} pool
 */
export async function alignVectorColumns(pool) {
  const { rows } = await pool.query(
    `SELECT * FROM ${T_REBUILDS} WHERE status IN ('ready', 'swapped') ORDER BY created_at DESC LIMIT 1`).catch((err) => {
    if (err.code === "42P01") return { rows: [] };
    throw err;
  });
  const job = rows[0];
  if (!job) return;
  if (job.status === "ready" && matches(job)) {
    const { rows: [before] } = await pool.query(`SELECT provider, model, dimensions FROM ${T_PROFILE} WHERE id = 1`);
    await withOwnerClient((db) => swapToNext(db, async () => {
      await recordProfile(db, { provider: EMBEDDING_PROVIDER, model: EMBEDDING_MODEL, dimensions: EMBEDDING_DIMENSIONS });
      await db.query(`UPDATE ${T_REBUILDS} SET status = 'swapped', finished_at = NOW(), progress = progress || $2::jsonb WHERE id = $1`,
        [job.id, JSON.stringify({ previous: before ?? null })]);
    }));
    logInfo(`[EmbeddingRebuild] ${job.provider}/${job.model}의 새 벡터를 쓰기 시작했다`);
  } else if (job.status === "swapped" && job.progress.previous && matches(job.progress.previous) && await hasPreviousVectors(pool)) {
    await withOwnerClient((db) => swapBack(db, async () => {
      await recordProfile(db, job.progress.previous);
      await db.query(`UPDATE ${T_REBUILDS} SET status = 'cancelled', finished_at = NOW(), error = '이전 모델로 되돌렸다' WHERE id = $1`, [job.id]);
    }));
    logInfo("[EmbeddingRebuild] 이전 모델의 벡터로 되돌렸다");
  }
}
