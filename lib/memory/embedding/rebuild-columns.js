/**
 * 벡터 열 바꿔 끼우기
 *
 * 새 모델의 벡터는 embedding_next 열에 채운다. 다 채우면 색인을 만들고, 새 설정으로 기동할 때 이름만 바꿔
 * embedding을 새 열로 삼는다. 쓰던 열은 embedding_prev로 남겨 두므로, 설정을 되돌리면 이름을 다시 바꾼다.
 *
 * 본문이 바뀐 파편의 벡터는 쓸모가 없어진다. 트리거가 두 열을 함께 비워 두면, 채우는 작업이나 임베딩 워커가
 * 다시 만든다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { SCHEMA } from "../schema.js";
import { resolveEmbeddingColumnSpec } from "./column-spec.js";
import { ignoreError } from "../../ignored-errors.js";

/** 벡터를 저장하는 표. index가 null인 표는 의미 검색 색인을 두지 않는다. */
export const VECTOR_TABLES = Object.freeze([
  { table: "fragments",                key: "id",       index: "idx_frag_embedding" },
  { table: "fragment_synthetic_query", key: "id",       index: "idx_fsq_embedding_hnsw" },
  { table: "fragment_segment",         key: "id",       index: "idx_fseg_embedding_hnsw" },
  { table: "morpheme_dict",            key: "morpheme", index: null }
]);

const FUNCTION     = `${SCHEMA}.clear_spare_embeddings`;
const TRIGGER      = "trg_clear_spare_embeddings";
const LOCK_TIMEOUT = "10s";
const HNSW_OPTIONS = "m = 16, ef_construction = 128";

async function columnsOf(db, table) {
  const { rows } = await db.query(
    `SELECT a.attname AS name FROM pg_attribute a
      WHERE a.attrelid = $1::regclass AND a.attname = ANY($2) AND NOT a.attisdropped`,
    [`${SCHEMA}.${table}`, ["embedding", "embedding_next", "embedding_prev"]]);
  return new Set(rows.map((r) => r.name));
}

/** 본문이 바뀌면 여벌 열을 비우는 트리거를 지금 있는 열에 맞춘다. */
async function syncTrigger(db) {
  const columns = await columnsOf(db, "fragments");
  const spare   = ["embedding_next", "embedding_prev"].filter((name) => columns.has(name));
  await db.query(`DROP TRIGGER IF EXISTS ${TRIGGER} ON ${SCHEMA}.fragments`);
  if (spare.length === 0) {
    await db.query(`DROP FUNCTION IF EXISTS ${FUNCTION}()`);
    return;
  }
  await db.query(
    `CREATE OR REPLACE FUNCTION ${FUNCTION}() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       ${spare.map((name) => `NEW.${name} := NULL;`).join(" ")}
       RETURN NEW;
     END $$`);
  await db.query(
    `CREATE TRIGGER ${TRIGGER} BEFORE UPDATE OF content ON ${SCHEMA}.fragments
       FOR EACH ROW WHEN (OLD.content IS DISTINCT FROM NEW.content) EXECUTE FUNCTION ${FUNCTION}()`);
}

async function inShortTransaction(db, work) {
  await db.query("BEGIN");
  try {
    await db.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
    await work();
    await db.query("COMMIT");
  } catch (err) {
    // 원래 오류를 다시 던지므로 ROLLBACK 실패는 덮는다
    await db.query("ROLLBACK").catch(ignoreError("embedding_rebuild.rollback"));
    throw err;
  }
}

/** 새 벡터를 채울 열을 만든다. 전에 바꾸고 남긴 여벌 열은 지운다. */
export function addNextColumns(db, { dimensions, storage }) {
  const { colType } = resolveEmbeddingColumnSpec(dimensions, storage);
  return inShortTransaction(db, async () => {
    for (const { table } of VECTOR_TABLES) {
      await db.query(
        `ALTER TABLE ${SCHEMA}.${table} DROP COLUMN IF EXISTS embedding_next, DROP COLUMN IF EXISTS embedding_prev, ADD COLUMN embedding_next ${colType}`);
    }
    await syncTrigger(db);
  });
}

/** 여벌 열을 지운다. */
export function dropSpareColumns(db) {
  return inShortTransaction(db, async () => {
    for (const { table } of VECTOR_TABLES) {
      await db.query(`ALTER TABLE ${SCHEMA}.${table} DROP COLUMN IF EXISTS embedding_next, DROP COLUMN IF EXISTS embedding_prev`);
    }
    await syncTrigger(db);
  });
}

/** 채운 열에 의미 검색 색인을 만든다. 쓰기를 막지 않도록 CONCURRENTLY로 만들고, 중간에 멈춘 색인은 다시 만든다. */
export async function buildNextIndexes(db, { dimensions, storage }) {
  const { opsType } = resolveEmbeddingColumnSpec(dimensions, storage);
  for (const { table, index } of VECTOR_TABLES) {
    if (!index) continue;
    const { rows } = await db.query("SELECT i.indisvalid AS valid FROM pg_index i WHERE i.indexrelid = to_regclass($1)", [`${SCHEMA}.${index}_next`]);
    if (rows[0]?.valid) continue;
    await db.query(`DROP INDEX IF EXISTS ${SCHEMA}.${index}_next`);
    await db.query(
      `CREATE INDEX CONCURRENTLY ${index}_next ON ${SCHEMA}.${table} USING hnsw (embedding_next ${opsType})
         WITH (${HNSW_OPTIONS}) WHERE embedding_next IS NOT NULL`);
  }
}

async function renameIndex(db, from, to) {
  await db.query(`ALTER INDEX IF EXISTS ${SCHEMA}.${from} RENAME TO ${to}`);
}

async function renameAll(db, { table, index }, from, to) {
  await db.query(`ALTER TABLE ${SCHEMA}.${table} RENAME COLUMN ${from.column} TO ${to.column}`);
  if (index) await renameIndex(db, `${index}${from.suffix}`, `${index}${to.suffix}`);
}

const LIVE = { column: "embedding",      suffix: "" };
const NEXT = { column: "embedding_next", suffix: "_next" };
const PREV = { column: "embedding_prev", suffix: "_prev" };

/** 새 열을 쓰기 시작한다. settle은 같은 트랜잭션에서 작업 상태와 임베딩 프로파일을 적는다. */
export function swapToNext(db, settle) {
  return inShortTransaction(db, async () => {
    for (const spec of VECTOR_TABLES) {
      await renameAll(db, spec, LIVE, PREV);
      await renameAll(db, spec, NEXT, LIVE);
    }
    await syncTrigger(db);
    await settle(db);
  });
}

/** 쓰던 열로 돌아가고 새 열을 지운다. */
export function swapBack(db, settle) {
  return inShortTransaction(db, async () => {
    for (const spec of VECTOR_TABLES) {
      await db.query(`ALTER TABLE ${SCHEMA}.${spec.table} DROP COLUMN embedding`);
      await renameAll(db, spec, PREV, LIVE);
    }
    await syncTrigger(db);
    await settle(db);
  });
}

/** 되돌릴 때 쓸 이전 벡터가 남아 있는지 */
export async function hasPreviousVectors(db) {
  return (await columnsOf(db, "fragments")).has("embedding_prev");
}
