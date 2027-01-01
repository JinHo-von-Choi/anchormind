/**
 * EmbeddingWorker - Redis 큐 기반 비동기 임베딩 생성 워커
 *
 * 작성자: 최진호
 * 작성일: 2026-03-07
 * 수정일: 2026-04-27
 * 수정일: 2026-10-03 (배치 저장은 잠금 문장을 앞세운 트랜잭션으로 실행)
 * 수정일: 2026-10-05 (배치 크기·간격·연속 처리를 환경 변수로 조정, 처리 건수 반환)
 *
 * FragmentStore.insert()의 인라인 임베딩을 제거하고,
 * Redis 큐에서 파편 ID를 소비하여 임베딩을 생성한 뒤 DB에 저장한다.
 * 임베딩 완료 시 `embedding_ready` 이벤트를 발행한다.
 *
 * _embedMany 배치화 - N건을 generateBatchEmbeddings 1회 호출로 처리.
 * batch 400 응답의 input[N] 인덱스 파싱으로 해당 행 dead-letter 이동 후 나머지 재batch.
 * 인덱스 미명시 에러는 단건 fallback(_embedOne).
 */

import { MEMORY_CONFIG }   from "../../../config/memory.js";
import { redisClient }     from "../../redis.js";
import { queryWithAgentVector } from "../../tools/db.js";
import { NOT_WM_ROW }            from "../WorkingMemorySql.js";
import { fragmentRowLock }      from "../write/rowLock.js";
import {
  generateEmbedding,
  generateBatchEmbeddings,
  prepareTextForEmbedding,
  vectorToSql,
  EMBEDDING_ENABLED
} from "./embedding.js";
import { logWarn, logError } from "../../logger.js";
import { EmbeddingCache }       from "./EmbeddingCache.js";
import { expandAssistantQuery } from "../read/assistant-query.js";
import { PollingWorker }       from "../workers/PollingWorker.js";
import { SCHEMA } from "../schema.js";
import { embeddingDeadLetters } from "./embedding-metrics.js";
import { ignoreError } from "../../ignored-errors.js";

/**
 * dead 항목의 fragmentId. JSON이 아니거나 fragmentId가 없으면 null이다.
 *
 * @param {string} item
 * @returns {string|null}
 */
function deadLetterFragmentId(item) {
  try {
    const id = JSON.parse(item)?.fragmentId;
    return typeof id === "string" && id ? id : null;
  } catch (err) {
    logWarn(`[EmbeddingWorker] dead 항목 형식 오류: ${err.message}`);
    return null;
  }
}

const readyEvent = ({ id, sessionId }) => ({ fragmentId: id, ...(sessionId ? { sessionId } : {}) });

export class EmbeddingWorker extends PollingWorker {
  constructor() {
    super({
      name         : "EmbeddingWorker",
      intervalMs   : MEMORY_CONFIG.embeddingWorker.intervalMs,
      idleOnlyDelay: MEMORY_CONFIG.embeddingWorker.idleOnlyDelay
    });
    this.config = MEMORY_CONFIG.embeddingWorker;
    /** remember 동기 경로(detectConflicts)가 채운 벡터를 재사용하기 위한 캐시 */
    this.embeddingCache = new EmbeddingCache({ redis: redisClient });
  }

  /**
   * 임베딩 API가 설정되지 않으면 기동하지 않는다.
   *
   * @returns {boolean}
   */
  _shouldStart() {
    if (!EMBEDDING_ENABLED) {
      logWarn("[EmbeddingWorker] 임베딩 API가 설정되지 않아 워커를 비활성화합니다. EMBEDDING_API_KEY 또는 EMBEDDING_BASE_URL을 설정하세요.");
      return false;
    }
    return true;
  }

  /**
   * 캐시 조회 키 = 임베딩 생성 입력.
   * FragmentSearch._searchL3/detectConflicts와 동일하게 expandAssistantQuery 확장 후
   * prepareTextForEmbedding(_, 500)로 준비하여 캐시 키 불일치 미스를 방지한다.
   *
   * @param {string} content
   * @returns {string}
   */
  _cacheKeyText(content) {
    const { text } = expandAssistantQuery(content);
    return prepareTextForEmbedding(text, 500);
  }

  /**
   * Redis 큐에서 batchSize개 ID를 추출하고 임베딩 생성
   */
  async _processBatch() {
    const queueRedisKey = `queue:${this.config.queueKey}`;
    const ids           = [];
    /** 파편 id → 저장한 호출의 세션 */
    const sessions      = new Map();

    for (let i = 0; i < this.config.batchSize; i++) {
      const raw = await redisClient.rpop(queueRedisKey);
      if (!raw) break;

      try {
        const data = JSON.parse(raw);
        if (data.fragmentId) {
          ids.push(data.fragmentId);
          if (data.sessionId) sessions.set(data.fragmentId, data.sessionId);
        }
      } catch (err) {
        logWarn(`[EmbeddingWorker] Invalid queue item: ${raw} - ${err.message}`);
      }
    }

    if (ids.length === 0) return 0;

    /** DB에서 embedding IS NULL인 파편만 조회 */
    const { rows } = await queryWithAgentVector("system",
      `SELECT id, content, content_hash FROM ${SCHEMA}.fragments
       WHERE id = ANY($1) AND embedding IS NULL`,
      [ids]
    );

    await this._embedMany(rows.map(row => (sessions.has(row.id) ? { ...row, sessionId: sessions.get(row.id) } : row)));
    return ids.length;
  }

  /**
   * embedding IS NULL인 파편을 직접 조회하여 임베딩 생성 (consolidate 및 백필 스케줄러 공용)
   *
   * @param {number} limit - 최대 처리 파편 수
   * @returns {Promise<number>} 생성된 임베딩 수
   */
  async processOrphanFragments(limit = 10) {
    if (!EMBEDDING_ENABLED) return 0;

    const { rows } = await queryWithAgentVector("system",
      `SELECT id, content, content_hash FROM ${SCHEMA}.fragments
       WHERE embedding IS NULL
         AND ${NOT_WM_ROW}
       ORDER BY importance DESC, created_at DESC
       LIMIT $1`,
      [limit]
    );

    if (rows.length > 0) {
      try {
        await this._embedMany(rows);
      } catch (err) {
        logWarn(`[EmbeddingWorker] processOrphanFragments _embedMany error: ${err.message}`);
      }
    }
    /** 백필로 임베딩이 채워진 파편의 dead 항목을 지우고 남은 수를 게이지로 낸다. */
    await this.reconcileDeadLetters()
      .catch(err => logWarn(`[EmbeddingWorker] dead 목록 정리 실패: ${err.message}`));
    return rows.length;
  }

  /**
   * 벡터가 비어 있는 예상 질문과 교훈 단서를 저장된 질문 문구로 다시 임베딩한다.
   * 임베딩 열의 차원을 바꾸면 행은 남고 벡터만 비는데, 합성 역질의 백필은 행이 없는 파편만 찾으므로 여기서 채운다.
   *
   * @param {number} [limit=500]
   * @returns {Promise<number>} 채운 벡터 수
   */
  async refillQueryVectors(limit = 500) {
    if (!EMBEDDING_ENABLED) return 0;

    const { rows } = await queryWithAgentVector("system",
      `SELECT id, query_text FROM ${SCHEMA}.fragment_synthetic_query
       WHERE embedding IS NULL
       ORDER BY id
       LIMIT $1`,
      [limit]
    );

    let filled = 0;
    for (let i = 0; i < rows.length; i += 100) {
      const chunk = rows.slice(i, i + 100);
      const vecs  = await generateBatchEmbeddings(chunk.map(row => prepareTextForEmbedding(row.query_text, 500)));
      const { rowCount } = await queryWithAgentVector("system",
        `UPDATE ${SCHEMA}.fragment_synthetic_query AS q
            SET embedding = v.vec::vector
           FROM unnest($1::bigint[], $2::text[]) AS v(id, vec)
          WHERE q.id = v.id AND q.embedding IS NULL`,
        [chunk.map(row => row.id), vecs.map(vectorToSql)],
        "write"
      );
      filled += rowCount;
    }
    return filled;
  }

  /**
   * dead 목록을 지금 파편 상태와 맞춘다. 파편이 없거나 임베딩이 채워진 항목은 지우고(같은 파편의 중복 항목 포함),
   * 임베딩이 아직 비어 있는 파편의 항목은 남긴다. 그런 파편은 processOrphanFragments가 다시 집는다.
   * 형식이 맞지 않는 항목은 판정할 수 없으므로 남긴다. 정리 뒤 남은 길이를 게이지로 낸다.
   *
   * @param {number} [limit=200] 한 번에 보는 항목 수
   * @returns {Promise<number>} 지운 항목 수
   */
  async reconcileDeadLetters(limit = 200) {
    if (!redisClient || redisClient.status === "stub") return 0;
    const key   = `queue:${this.config.queueKey}:dead`;
    const items = await redisClient.lrange(key, 0, limit - 1);
    const byId  = new Map();
    for (const item of items) {
      const id = deadLetterFragmentId(item);
      if (!id) continue;
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id).push(item);
    }

    let removed = 0;
    if (byId.size > 0) {
      const { rows } = await queryWithAgentVector("system",
        `SELECT id FROM ${SCHEMA}.fragments WHERE id = ANY($1::text[]) AND embedding IS NULL`,
        [[...byId.keys()]]
      );
      const stillMissing = new Set(rows.map(r => r.id));
      for (const [id, entries] of byId) {
        if (stillMissing.has(id)) continue;
        for (const entry of entries) removed += await redisClient.lrem(key, 1, entry);
      }
    }
    embeddingDeadLetters.set(await redisClient.llen(key));
    return removed;
  }

  /**
   * 여러 파편을 배치 임베딩으로 처리하고 multi-row UPDATE로 한 번에 저장한다.
   *
   * 처리 순서:
   * 1. 빈 content 사전 필터링
   * 2. 누적 바이트 256KB / 200건 청크 분할
   * 3. 각 청크에 대해 _embedChunk 호출
   *
   * @param {Array<{id: string, content: string, content_hash: string}>} rows
   */
  async _embedMany(rows) {
    /** 1. 사전 검증: 빈 content 제거 */
    const valid = rows.filter(r => typeof r.content === "string" && r.content.trim().length > 0);

    if (valid.length === 0) return;

    /** 2. 청크 분할 - 누적 바이트 256KB 또는 200건 제한 */
    const BYTE_CAP  = 256 * 1024;
    const COUNT_CAP = 200;

    const chunks = [];
    let   chunk  = [];
    let   bytes  = 0;

    for (const row of valid) {
      const rowBytes = Buffer.byteLength(row.content, "utf8");
      if (chunk.length > 0 && (bytes + rowBytes > BYTE_CAP || chunk.length >= COUNT_CAP)) {
        chunks.push(chunk);
        chunk = [];
        bytes = 0;
      }
      chunk.push(row);
      bytes += rowBytes;
    }
    if (chunk.length > 0) chunks.push(chunk);

    /** 3. 각 청크를 순차 처리 */
    for (const chunkRows of chunks) {
      await this._embedChunk(chunkRows);
    }
  }

  /**
   * 단일 청크(최대 200건)를 배치 임베딩 처리한다.
   * batch 400 에러 시 인덱스 파싱으로 dead-letter 분리 후 재batch 또는 단건 fallback.
   *
   * @param {Array<{id: string, content: string}>} chunkRows
   */
  async _embedChunk(chunkRows) {
    const texts = chunkRows.map(r => this._cacheKeyText(r.content));

    /** 전건 캐시 히트면 배치 API 호출 자체를 생략 (remember detectConflicts가 채운 벡터 재사용).
     *  일부라도 미스면 인덱스 정합(400 복구 로직)을 위해 기존 배치 경로를 그대로 탄다. */
    // Redis 캐시를 읽지 못하면 임베딩을 새로 만든다
    const cachedVecs = await Promise.all(texts.map(t => this.embeddingCache.get(t).catch(ignoreError("embedding.cache_read", null))));
    let   vecs;
    if (cachedVecs.every(v => Array.isArray(v))) {
      vecs = cachedVecs;
    } else {
      try {
        vecs = await generateBatchEmbeddings(texts);
        /** 생성 성공분을 캐시에 채워 후속 재사용 유도 */
        for (let i = 0; i < texts.length; i++) {
          if (Array.isArray(vecs[i])) this.embeddingCache.set(texts[i], vecs[i]);
        }
      } catch (err) {
        /** input[N] 인덱스 파싱 시도 */
        const indexMatch = /Invalid 'input\[(\d+)\]'/.exec(err.message || "");
        if (indexMatch) {
          const badIdx    = parseInt(indexMatch[1], 10);
          const badRow    = chunkRows[badIdx];
          const remaining = chunkRows.filter((_, i) => i !== badIdx);

          /** bad row dead letter로 이동 */
          if (badRow) {
            const deadLetterKey = `queue:${this.config.queueKey}:dead`;
            try {
              await redisClient.lpush(deadLetterKey, JSON.stringify({
                fragmentId: badRow.id,
                error     : err.message,
                failedAt  : new Date().toISOString()
              }));
              logError(`[EmbeddingWorker] Fragment ${badRow.id} (input[${badIdx}]) moved to dead letter`, err);
            } catch (dlqErr) {
              logError("[EmbeddingWorker] Dead letter push failed", dlqErr);
            }
          }

          /** 나머지 재batch (재귀) */
          if (remaining.length > 0) {
            await this._embedChunk(remaining);
          }
          return;
        }

        /** 인덱스 미명시 에러 - 전체 단건 fallback */
        logWarn(`[EmbeddingWorker] _embedChunk batch error (no index), falling back to _embedOne: ${err.message}`);
        for (const row of chunkRows) {
          await this._embedOne(row);
        }
        return;
      }
    }

    /** 4. multi-row UPDATE */
    if (vecs.length === 0) return;

    const valueParts = [];
    const params     = [];
    let   paramIdx   = 2;

    for (let i = 0; i < chunkRows.length && i < vecs.length; i++) {
      const vecStr = vectorToSql(vecs[i]);
      valueParts.push(`($${paramIdx}::text, $${paramIdx + 1}::text, $${paramIdx + 2}::vector)`);
      params.push(chunkRows[i].id, chunkRows[i].content_hash, vecStr);
      paramIdx += 3;
    }

    /**
     * 대상 행은 id 오름차순으로 먼저 잠그고 다음 문장에서 갱신한다($1은 잠근 id). 접근
     * 횟수 갱신과 같은 행 집합을 서로 다른 순서로 잠그지 않도록 순서를 통일한다.
     */
    const sql = `
      WITH v(id, source_hash, vec) AS (
        VALUES ${valueParts.join(", ")}
      )
      UPDATE ${SCHEMA}.fragments AS f
         SET embedding = v.vec::vector
        FROM v
       WHERE f.id = v.id
         AND f.id = ANY($1::text[])
         AND f.content_hash = v.source_hash
         AND f.embedding IS NULL
      RETURNING f.id
    `;
    const lockIds = chunkRows.slice(0, vecs.length).map(r => r.id);

    const updated = await queryWithAgentVector("system", sql, params,
      { lock: fragmentRowLock("embedding", "id = ANY($1::text[])", [lockIds]) });

    /** 5. 최신 원본에 실제로 기록한 행만 완료로 알린다. */
    const writtenIds = new Set((updated.rows ?? []).map(row => row.id));
    for (const row of chunkRows.filter(item => writtenIds.has(item.id))) {
      this.emit("embedding_ready", readyEvent(row));
    }
    this.emit("embedding_batch_done", {
      count     : writtenIds.size,
      staleCount: Math.max(0, Math.min(chunkRows.length, vecs.length) - writtenIds.size)
    });
  }

  /**
   * 단일 파편 임베딩 생성 및 DB 저장
   *
   * @param {Object} row - { id, content, content_hash }
   */
  async _embedOne(row) {
    let lastError = null;

    for (let attempt = 1; attempt <= this.config.retryLimit; attempt++) {
      try {
        const text      = this._cacheKeyText(row.content);
        let   vec       = await this.embeddingCache.get(text);
        if (!vec) {
          vec = await generateEmbedding(text);
          this.embeddingCache.set(text, vec);
        }
        const vecStr    = vectorToSql(vec);

        const updated = await queryWithAgentVector("system",
          `UPDATE ${SCHEMA}.fragments
              SET embedding = $3::vector
            WHERE id = $1 AND content_hash = $2 AND embedding IS NULL
          RETURNING id`,
          [row.id, row.content_hash, vecStr],
          "write"
        );

        if ((updated.rows ?? []).some(result => result.id === row.id)) {
          this.emit("embedding_ready", readyEvent(row));
          return true;
        }
        return false;
      } catch (err) {
        lastError = err;
        logWarn(`[EmbeddingWorker] Attempt ${attempt}/${this.config.retryLimit} failed for ${row.id}: ${err.message}`);

        if (attempt < this.config.retryLimit) {
          await new Promise(r => setTimeout(r, this.config.retryDelayMs));
        }
      }
    }

    /** 재시도 초과 - dead letter 큐로 이동 */
    const deadLetterKey = `queue:${this.config.queueKey}:dead`;
    try {
      await redisClient.lpush(deadLetterKey, JSON.stringify({
        fragmentId: row.id,
        error     : lastError?.message || "unknown",
        failedAt  : new Date().toISOString()
      }));
      logError(`[EmbeddingWorker] Fragment ${row.id} moved to dead letter queue`, lastError);
    } catch (dlqErr) {
      logError("[EmbeddingWorker] Dead letter push failed", dlqErr);
    }
  }
}
