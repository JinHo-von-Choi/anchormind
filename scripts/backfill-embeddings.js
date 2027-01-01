#!/usr/bin/env node
/**
 * backfill-embeddings.js — 기존 파편 임베딩 일괄 생성
 *
 * 작성자: 최진호
 * 작성일: 2026-03-07
 * 수정일: 2027-01-02 (실패한 파편을 되풀이해 고르지 않는다)
 *
 * 목적: agent_memory.fragments 테이블에서 embedding IS NULL인 파편에 임베딩 벡터를 일괄 생성한다.
 * 호출 조건: EMBEDDING_PROVIDER 변경 후 기존 파편 재임베딩, 임베딩 API 장애 복구 후 누락 파편 처리
 * 빈도: 조건부 1회
 * 의존: DATABASE_URL, EMBEDDING_API_KEY(또는 OPENAI_API_KEY) 또는 EMBEDDING_PROVIDER=transformers
 * 관련 문서: docs/operations/upgrade-notes.md, docs/operations/maintenance.md
 *
 * 중요도와 관계없이 embedding IS NULL인 모든 파편을 10개씩, 500ms 간격으로 처리한다. 실패한 파편은 건너뛰고
 * 나머지를 마친 뒤 다시 시도한다. 다시 시도해도 하나도 성공하지 못하거나 잇달아 20번 실패하면 멈추고 종료 코드 1을 낸다.
 */

import { getPrimaryPool, queryWithAgentVector } from "../lib/tools/db.js";
import { NOT_WM_ROW } from "../lib/memory/WorkingMemorySql.js";
import {
  generateEmbedding, prepareTextForEmbedding,
  vectorToSql, EMBEDDING_ENABLED
} from "../lib/memory/embedding/embedding.js";

const SCHEMA         = "agent_memory";
const BATCH          = 10;
const DELAY_MS       = 500;
const FAILURE_STREAK = 20;

/** 파편 하나의 벡터를 만들어 넣는다. 그사이 본문이 바뀌었거나 다른 곳에서 채웠으면 false다. */
async function embedRow(row) {
  const vec = await generateEmbedding(prepareTextForEmbedding(row.content, 500));
  const { rowCount } = await queryWithAgentVector("system",
    `UPDATE ${SCHEMA}.fragments SET embedding = $2::vector WHERE id = $1 AND content = $3 AND embedding IS NULL`,
    [row.id, vectorToSql(vec), row.content],
    "write"
  );
  return rowCount > 0;
}

/**
 * 벡터가 없는 파편을 한 번씩 처리한다.
 *
 * @param {number} before 앞서 만든 벡터 수(진행 표시용)
 * @returns {Promise<{ done: number, left: string[] }>} left는 벡터를 넣지 못한 파편 id
 */
async function runPass(before) {
  const left = [];
  let done   = 0;
  let streak = 0;

  for (;;) {
    const { rows } = await queryWithAgentVector("system",
      `SELECT id, content FROM ${SCHEMA}.fragments
       WHERE embedding IS NULL
         AND ${NOT_WM_ROW}
         AND NOT (id = ANY($2::text[]))
       ORDER BY importance DESC, created_at DESC
       LIMIT $1`,
      [BATCH, left]
    );
    if (rows.length === 0) return { done, left };

    for (const row of rows) {
      try {
        if (await embedRow(row)) done++;
        else left.push(row.id);
        streak = 0;
        process.stdout.write(`\rEmbedded: ${before + done} (failed: ${left.length})`);
      } catch (err) {
        left.push(row.id);
        console.warn(`\nFailed ${row.id}: ${err.message}`);
        if (++streak >= FAILURE_STREAK) {
          throw new Error(`임베딩이 잇달아 ${FAILURE_STREAK}번 실패해 멈췄습니다. 마지막 오류: ${err.message}`, { cause: err });
        }
      }
    }

    await new Promise(r => setTimeout(r, DELAY_MS));
  }
}

async function main() {
  if (!EMBEDDING_ENABLED) {
    console.error("임베딩 API가 설정되지 않았습니다. EMBEDDING_API_KEY(또는 OPENAI_API_KEY) 또는 EMBEDDING_BASE_URL을 설정하세요.");
    process.exit(1);
  }

  let total = 0;
  let pass;
  do {
    pass   = await runPass(total);
    total += pass.done;
  } while (pass.left.length > 0 && pass.done > 0);

  console.log(`\nDone. Total: ${total}, Failed: ${pass.left.length}`);
  if (pass.left.length > 0) console.error(`벡터를 만들지 못한 파편이 ${pass.left.length}개 남았습니다. 위에 나온 오류를 고친 뒤 다시 실행하세요.`);

  const pool = getPrimaryPool();
  if (pool) await pool.end();
  process.exit(pass.left.length > 0 ? 1 : 0);
}

main().catch(err => {
  console.error(`\n${err.message}`);
  process.exit(1);
});
