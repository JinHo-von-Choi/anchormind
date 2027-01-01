#!/usr/bin/env node
/**
 * post-migrate-flexible-embedding-dims.js — embedding 컬럼 차원 동시 조정
 *
 * 작성자: 최진호
 * 작성일: 2026-03-08
 * 수정일: 2026-08-12 ((타입, 차원) 쌍 판정·dry-run·테이블별 트랜잭션 도입)
 * 수정일: 2026-10-22 (morpheme_dict는 HNSW 색인을 만들지 않는다, migration-070)
 *
 * 목적: EMBEDDING_DIMENSIONS, EMBEDDING_STORAGE 환경변수에 따라 fragments + morpheme_dict +
 *       fragment_synthetic_query + fragment_segment 테이블의
 *       embedding 컬럼 타입을 동시에 조정한다.
 *       - ≤2000차원: vector(N), EMBEDDING_STORAGE=halfvec이면 halfvec(N) + HNSW 인덱스
 *       - >2000차원: halfvec(N) + HNSW 인덱스 (pgvector ≥0.7.0 필요)
 * 호출 조건: EMBEDDING_DIMENSIONS 변경 또는 EMBEDDING_PROVIDER 전환 시
 * 빈도: 조건부 1회
 * 의존: DATABASE_URL, EMBEDDING_DIMENSIONS
 * 관련 문서: docs/operations/upgrade-notes.md, docs/operations/maintenance.md
 *
 * 사용:
 *   node scripts/post-migrate-flexible-embedding-dims.js --dry-run   # 판정만 출력
 *   node scripts/post-migrate-flexible-embedding-dims.js             # 실제 변환
 *
 * 주의:
 * - 차원이 바뀌면 해당 테이블의 기존 임베딩이 전량 NULL로 초기화된다. 차원이 같고 저장 형식(vector, halfvec)만
 *   바뀌면 값을 형변환해 그대로 옮긴다(재임베딩 없음). 표를 다시 쓰고 HNSW 색인을 다시 만드는 동안 그 표는
 *   잠기므로 점검 시간에 실행한다.
 * - fragments는 서버 스케줄러(processOrphanFragments, 5분 주기·배치 500)가 자동
 *   재임베딩을 시작하므로 변환 직후부터 임베딩 API 비용이 발생한다. 비용 통제가
 *   필요하면 변환 전 서버를 내리거나 스케줄러를 비활성화하라.
 * - fragment_synthetic_query(예상 질문과 교훈 단서)도 같은 주기에 서버가 저장된 질문 문구로 다시 임베딩한다.
 * - morpheme_dict와 fragment_segment는 자동 재임베딩 경로가 없다. 변환 후
 *   node scripts/backfill-morpheme-dict.js 와, 구간 색인을 쓰면
 *   node scripts/backfill-fragment-segments.js --apply 를 별도 실행하라.
 * - halfvec 열에도 실행 경로의 ::vector 값은 암묵 변환으로 비교, 대입되고 HNSW halfvec 색인을 쓴다
 *   (pgvector 0.8, 쓰기, 백필, 형태소 등록, 의미 검색 질의 형태로 확인).
 */

import { shutdownPool }         from "../lib/tools/db.js";
import { withOwnerClient }      from "../lib/tools/db-owner.js";
import { EMBEDDING_DIMENSIONS, EMBEDDING_STORAGE } from "../lib/config.js";
import { resolveEmbeddingColumnSpec, embeddingColumnMismatch, fetchEmbeddingColumn }
  from "../lib/memory/embedding/column-spec.js";

const SCHEMA  = "agent_memory";
const DRY_RUN = process.argv.includes("--dry-run");

/**
 * 모든 임베딩 테이블을 갱신. ef_construction은 기본 스키마(128)와 정합 유지.
 * morpheme_dict는 형태소 키로만 조회하므로 HNSW 색인을 두지 않는다(indexName null). 예전 설치에 남은
 * 색인은 dropIndexName으로 지운다.
 */
const TABLES = [
  { table: "fragments",                 indexName: "idx_frag_embedding",          whereClause: "WHERE embedding IS NOT NULL" },
  { table: "morpheme_dict",             indexName: null, dropIndexName: "idx_morpheme_dict_embedding", whereClause: "" },
  { table: "fragment_synthetic_query",  indexName: "idx_fsq_embedding_hnsw",      whereClause: "WHERE embedding IS NOT NULL" },
  { table: "fragment_segment",          indexName: "idx_fseg_embedding_hnsw",     whereClause: "WHERE embedding IS NOT NULL" }
];
const HNSW_M = 16;
const HNSW_EF_CONSTRUCTION = 128;

async function migrateTable(client, { table, indexName, dropIndexName, whereClause }, spec) {
  const current  = await fetchEmbeddingColumn(client, SCHEMA, table);
  const mismatch = embeddingColumnMismatch(current, spec);

  const currentDesc = current
    ? `${current.udtName}(${current.declaredDim ?? "무차원"})`
    : "컬럼 없음";
  console.log(`embedding-dims: ${table} — 현재 ${currentDesc}, 목표 ${spec.colType}`);

  if (!current) {
    console.log(`embedding-dims: ${table} — embedding 컬럼 없음, 스킵`);
    return { table, action: "skip" };
  }
  if (!mismatch) {
    console.log(`embedding-dims: ${table} — 이미 ${spec.colType}, 스킵`);
    return { table, action: "skip" };
  }

  if (DRY_RUN) {
    console.log(`embedding-dims: ${table} — [dry-run] 변환 필요 (${mismatch.reason}: ${mismatch.detail})`);
    return { table, action: "would-convert", mismatch };
  }

  /**
   * DROP INDEX → ALTER COLUMN → CREATE INDEX를 한 트랜잭션으로 묶는다.
   * 중간 실패 시 롤백되어 "임베딩 전량 NULL + 인덱스 없음" 중간 상태가 남지 않는다.
   * 차원이 같고 형식만 바뀌면(type_mismatch) 값을 형변환해 옮긴다.
   */
  const keepValues = mismatch.reason === "type_mismatch" && current.declaredDim === spec.dims;
  try {
    await client.query("BEGIN");
    console.log(`embedding-dims: ${table} — 변환 중: ${mismatch.detail} (${keepValues ? "값 형변환 유지" : "임베딩 데이터 NULL 초기화"})`);
    await client.query(`DROP INDEX IF EXISTS ${SCHEMA}.${indexName ?? dropIndexName}`);
    await client.query(
      `ALTER TABLE ${SCHEMA}.${table}
       ALTER COLUMN embedding TYPE ${spec.colType} USING ${keepValues ? `embedding::${spec.colType}` : "NULL"}`
    );
    if (indexName) {
      const whereExpr = whereClause ? `\n       ${whereClause}` : "";
      await client.query(
        `CREATE INDEX ${indexName}
         ON ${SCHEMA}.${table}
         USING hnsw (embedding ${spec.opsType})
         WITH (m = ${HNSW_M}, ef_construction = ${HNSW_EF_CONSTRUCTION})${whereExpr}`
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    // ROLLBACK 실패만 무시하고 원래 오류를 다시 던진다
    await client.query("ROLLBACK").catch(() => {});
    throw new Error(`${table} 변환 실패(롤백됨): ${err.message}`, { cause: err });
  }

  console.log(`embedding-dims: ${table} → ${spec.colType} 완료`);
  return { table, action: "converted", keptValues: keepValues };
}

/** 변환 후 상태 검증: NULL 수와 인덱스 유효성 출력 */
async function verifyTable(client, { table, indexName }) {
  const { rows: [nulls] } = await client.query(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE embedding IS NULL)::int AS null_rows
     FROM ${SCHEMA}.${table}`
  );
  if (!indexName) {
    console.log(`검증: ${table} — 행 ${nulls.total}, embedding NULL ${nulls.null_rows}, 인덱스 미사용`);
    return;
  }
  const { rows: idx } = await client.query(
    `SELECT i.indisvalid FROM pg_index i
     JOIN pg_class c ON c.oid = i.indexrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relname = $2`,
    [SCHEMA, indexName]
  );
  const idxState = idx.length === 0 ? "없음" : (idx[0].indisvalid ? "유효" : "무효(invalid)");
  console.log(`검증: ${table} — 행 ${nulls.total}, embedding NULL ${nulls.null_rows}, 인덱스 ${idxState}`);
}

/** 열을 바꾸는 일이라 표 소유자의 연결로 한다. */
async function convertAll(client) {
  const dims = EMBEDDING_DIMENSIONS;
  const spec = resolveEmbeddingColumnSpec(dims, EMBEDDING_STORAGE);

  console.log(`EMBEDDING_DIMENSIONS = ${dims}, EMBEDDING_STORAGE = ${EMBEDDING_STORAGE}`);
  console.log(`목표 컬럼 타입 → ${spec.colType}${DRY_RUN ? " [dry-run]" : ""}`);

  const results = [];
  for (const tableSpec of TABLES) {
    results.push(await migrateTable(client, tableSpec, spec));
  }

  if (DRY_RUN) {
    console.log("\ndry-run 종료. 변경은 적용되지 않았다.");
    return;
  }

  const converted = results.filter(r => r.action === "converted");
  if (converted.length > 0) {
    console.log("");
    for (const tableSpec of TABLES) {
      await verifyTable(client, tableSpec);
    }
    console.log("\n마이그레이션 완료.");
    if (converted.some(r => !r.keptValues)) {
      console.log("- fragments, fragment_synthetic_query: 서버를 켜면 5분마다 500개씩 다시 임베딩한다. 유료 API면 비용이 든다.");
      console.log("- morpheme_dict: node scripts/backfill-morpheme-dict.js 를 실행한다.");
      console.log("- fragment_segment: 긴 본문의 구간 색인을 쓰면 node scripts/backfill-fragment-segments.js --apply --limit=100000 을 실행한다.");
    } else {
      console.log("- 저장 형식만 바뀌어 기존 임베딩을 그대로 옮겼다. 재임베딩은 필요 없다.");
    }
  } else {
    console.log("\n변경 사항 없음.");
  }
}

async function main() {
  try {
    await withOwnerClient(convertAll);
  } finally {
    await shutdownPool();
  }
}

main().catch(err => {
  console.error(`마이그레이션 중단: ${err.message}`);
  process.exit(1);
});
