/**
 * MorphemeIndex - 형태소 사전 관리 및 형태소 기반 임베딩 조회
 *
 * 작성자: 최진호
 * 작성일: 2026-03-10
 * 수정일: 2026-05-22 (로컬 형태소 분석기 전환: MorphemeTokenizer 라우팅)
 *
 * tokenize()는 MorphemeTokenizer의 로컬 스크립트 라우팅 분석기에 위임한다.
 * 입력 텍스트를 유니코드 스크립트 런(한글/라틴/한자/가나)으로 분할하고
 * 각 런을 해당 언어 분석기(garu-ko/PorterStemmer/jieba/kuromoji)로 라우팅한다.
 * 분석기는 최초 사용 시 지연 로드되는 싱글톤이다.
 *
 * 토크나이저 경로는 MEMENTO_MORPHEME_TOKENIZER 환경변수로 선택한다.
 *   - local (기본값): 로컬 분석기 경유, 평균 ~1 ms/call, 한글+영어 상주 RSS ~25 MB
 *   - llm: 레거시 Gemini CLI 경로(_tokenizeViaLLM), 환경변수 미설정 시 _fallbackTokenize로 degrade
 *
 * ${SCHEMA}.morpheme_dict 테이블에 형태소별 임베딩을 캐시한다.
 *
 * 임베딩 등록:
 *   - getOrRegisterEmbeddings: generateBatchEmbeddings 1회 호출로 hot-path 지연 제거
 *   - multi-row INSERT 1회 (ON CONFLICT DO NOTHING)
 *   - 배치 실패 시 regex 파싱으로 문제 항목 격리 후 재시도 또는 단건 fallback
 *   - 청크 크기: 200건 또는 256KB 누적 중 먼저 도달
 */

import { getPrimaryPool }                                     from "../../tools/db.js";
import { generateEmbedding, generateBatchEmbeddings,
         vectorToSql, EMBEDDING_ENABLED }                    from "./embedding.js";
import { tokenizeLocal }                                     from "./MorphemeTokenizer.js";
import { MEMORY_CONFIG }                                     from "../../../config/memory.js";
import { logInfo, logWarn }                                  from "../../logger.js";
import { SCHEMA } from "../schema.js";
import { trackBackgroundWork } from "../../background-work.js";

/** 배치 임베딩 생성 상한 (200건 또는 256KB 누적 중 먼저 도달) */
const MAX_BATCH_MORPHEMES = 200;
const MAX_BATCH_CHARS     = 256 * 1024;

/**
 * 임베딩 프로바이더 장애 시 등록 폭주를 막는 프로세스 내 가드.
 * - 쿨다운: 프로바이더 오류 감지 시 지수 백오프로 신규 등록을 중단한다.
 * - inFlight: 동시 recall이 같은 형태소를 중복 임베딩 요청하지 않게 한다.
 */
const EMBED_COOLDOWN_BASE_MS = 30_000;
const EMBED_COOLDOWN_MAX_MS  = 600_000;
let   embedCooldownUntil     = 0;
let   embedCooldownMs        = EMBED_COOLDOWN_BASE_MS;
const inFlightMorphemes      = new Set();

/** 프로바이더 오류 분류. permanent(인증·권한)와 transient(한도·서버·네트워크)만 쿨다운 대상이다. */
function classifyEmbedError(message) {
  const msg = String(message || "");
  if (/\b(401|403)\b|unauthorized|invalid[_ ]api[_ ]key|incorrect api key/i.test(msg)) {
    return "permanent";
  }
  if (/\b(429|5\d\d)\b|rate.?limit|timed?.?out|econn|enotfound|eai_again|socket|network/i.test(msg)) {
    return "transient";
  }
  return "other";
}

function activateEmbedCooldown(kind, message) {
  embedCooldownUntil = Date.now() + embedCooldownMs;
  logWarn(`[MorphemeIndex] 임베딩 프로바이더 오류(${kind}), ${Math.round(embedCooldownMs / 1000)}초 신규 등록 중단: ${message}`);
  embedCooldownMs = Math.min(embedCooldownMs * 2, EMBED_COOLDOWN_MAX_MS);
}

function resetEmbedCooldown() {
  embedCooldownMs    = EMBED_COOLDOWN_BASE_MS;
  embedCooldownUntil = 0;
}

/**
 * 같은 값으로 다시 해도 실패하는 DB 오류인지. 값 형식(22), 제약(23), 문법과 권한(42) 오류가 그렇다.
 *
 * @param {{code?: string}} err
 */
function isPermanentDbError(err) {
  return /^(22|23|42)/.test(err?.code ?? "");
}

export class MorphemeIndex {

  /**
   * 텍스트를 형태소 목록으로 분리
   *
   * MEMENTO_MORPHEME_TOKENIZER=local(기본값) 시 MorphemeTokenizer 로컬 분석기 경유.
   * MEMENTO_MORPHEME_TOKENIZER=llm 시 레거시 Gemini CLI 경로(_tokenizeViaLLM) 사용.
   * 분석기 오류 발생 시 _fallbackTokenize로 graceful degrade.
   *
   * @param {string} text
   * @param {{ keyId?: string|null, workspace?: string|null }} [context] - LLM 경로의 외부 전송 정책 문맥(텍스트의 키와 workspace)
   * @returns {Promise<string[]>} 형태소 목록 (기본형)
   */
  async tokenize(text, context = {}) {
    const cfg     = MEMORY_CONFIG.morphemeIndex || {};
    const maxMorp = cfg.maxMorphemes || 10;

    if ((cfg.tokenizer || "local") === "local") {
      try {
        const m = await tokenizeLocal(text, maxMorp);
        return m.length > 0 ? m : this._fallbackTokenize(text);
      } catch (err) {
        logWarn(`[MorphemeIndex] local tokenize failed: ${err.message}`);
        return this._fallbackTokenize(text);
      }
    }
    return this._tokenizeViaLLM(text, maxMorp, context);   // 롤백 경로 (env=llm)
  }

  /** @private 레거시 LLM 경로 (MEMENTO_MORPHEME_TOKENIZER=llm 시에만 사용) */
  async _tokenizeViaLLM(text, maxMorp, context = {}) {
    const { geminiCLIJson, isGeminiCLIAvailable } = await import("../../gemini.js");
    if (!await isGeminiCLIAvailable()) return this._fallbackTokenize(text);

    const cfg = MEMORY_CONFIG.morphemeIndex || {};

    const systemPrompt =
      "You are a JSON array generator for morpheme extraction. " +
      "Your ONLY output MUST be a valid JSON array of strings. " +
      "Do NOT include markdown fences, explanations, reasoning, preambles, or ANY other text. " +
      "Output must be directly parseable by JSON.parse(). " +
      "Format: [\"item1\",\"item2\",\"item3\"]";

    const userPrompt =
      `Extract base-form morphemes from the following text (Korean and/or English).\n` +
      `Include: nouns, verb roots, adjective roots\n` +
      `Exclude: particles (조사), endings (어미), conjunctions, pronouns, stopwords\n` +
      `Maximum ${maxMorp} items. Each item 1-20 characters.\n\n` +
      `Example 1:\n` +
      `Input: "나는 오늘 서울에서 커피를 마셨다"\n` +
      `Output: ["오늘","서울","커피","마시"]\n\n` +
      `Example 2:\n` +
      `Input: "The quick brown fox jumps over lazy dog"\n` +
      `Output: ["quick","brown","fox","jump","lazy","dog"]\n\n` +
      `Now process this input:\n` +
      `Input: "${text.replace(/"/g, '\\"')}"\n` +
      `Output:`;

    try {
      const result = await geminiCLIJson(userPrompt, {
        timeoutMs   : cfg.geminiTimeoutMs || 45_000,
        systemPrompt,
        egress      : { stage: "morpheme", keyId: context.keyId, workspace: context.workspace ?? null }
      });
      if (!Array.isArray(result)) return this._fallbackTokenize(text);
      return result.filter(m => typeof m === "string" && m.trim().length > 0).slice(0, maxMorp);
    } catch (err) {
      logWarn(`[MorphemeIndex] tokenize failed: ${err.message}`);
      return this._fallbackTokenize(text);
    }
  }

  /**
   * Gemini 불가 시 단순 공백 분리 fallback
   */
  _fallbackTokenize(text) {
    const stopwords = new Set(["이", "그", "저", "것", "수", "등", "및", "를", "을", "에",
      "의", "가", "는", "은", "도", "로", "와", "과", "한", "하",
      "the", "a", "an", "is", "are", "was", "were"]);
    return text.toLowerCase()
      .replace(/[^\w\sㄱ-ㅎ가-힣]/g, " ")
      .split(/\s+/)
      .filter(w => w.length > 1 && !stopwords.has(w))
      .slice(0, 10);
  }

  /**
   * 형태소 목록의 임베딩을 사전에서 조회.
   * 사전에 없는 형태소는 배치 임베딩 API 1회 호출 후 multi-row INSERT로 등록한다.
   *
   * - 사전 검증: 빈 문자열/null/non-string 형태소 제거
   * - generateBatchEmbeddings 1회 호출 (transformers provider는 내부 단건 fallback 자동)
   * - HTTP 400 부분 실패 시 /Invalid 'input\[N\]'/ 파싱으로 문제 항목 격리 후 나머지 재시도
   * - 인덱스 미명시 에러는 단건 fallback 경로
   * - multi-row INSERT 1회: ON CONFLICT 시 NULL 행만 조건부 UPDATE(유효 임베딩 보존)
   * - 청크: MAX_BATCH_MORPHEMES(200건) 또는 누적 MAX_BATCH_CHARS(256KB) 중 먼저 도달
   * - 반환 vectors[]는 입력 morphemes 순서 보존 (기존 계약)
   *
   * @param {string[]} morphemes
   * @param {{vectors?: boolean, register?: "wait"|"background"}} [opts] - vectors가 false면 등록만 한다. 저장된 벡터를
   *   읽지 않고 등록 결과를 돌려준다. register가 "background"면 사전에 없는 형태소의 등록을 기다리지 않고, 이미 있는
   *   벡터만 돌려준다. 검색처럼 응답을 기다리는 경로가 쓴다
   * @returns {Promise<number[][]|{pending: string[], paused: boolean}>} 임베딩 벡터 목록. vectors가 false면
   *   pending은 이번에 등록하지 못했지만 다시 하면 될 수 있는 형태소, paused는 프로바이더 장애 대기 중인지다
   */
  async getOrRegisterEmbeddings(morphemes, { vectors: needVectors = true, register = "wait" } = {}) {
    const nothing = () => (needVectors ? [] : { pending: [], paused: false });
    if (!EMBEDDING_ENABLED || morphemes.length === 0) return nothing();

    const pool = getPrimaryPool();
    if (!pool) return nothing();

    /** 사전 검증: non-string / 공백만 형태소 제거. 같은 형태소가 두 번 들어가면 INSERT 전체가 실패한다. */
    const valid = [...new Set(morphemes.filter(m => typeof m === "string" && m.trim().length > 0))];
    if (valid.length === 0) return nothing();

    /** embedding IS NULL 행은 과거 계산 실패의 잔재이므로 히트가 아니라 miss로 취급한다.
     *  NULL을 히트로 간주하면 재계산 없이 영구 네거티브 캐시가 된다. */
    const columns  = needVectors ? "morpheme, embedding::text" : "morpheme";
    const existing = await pool.query(
      `SELECT ${columns} FROM ${SCHEMA}.morpheme_dict
       WHERE morpheme = ANY($1) AND embedding IS NOT NULL`,
      [valid]
    );

    const found   = new Map(existing.rows.map(r => [r.morpheme, r.embedding]));
    let   missing = valid.filter(m => !found.has(m));

    /** 프로바이더 장애 쿨다운 중에는 신규 임베딩 시도를 생략하고(폭주 방지),
     *  다른 호출이 이미 등록 중인 형태소는 중복 API 호출을 만들지 않는다. */
    const paused  = Date.now() < embedCooldownUntil;
    const pending = new Set(missing.filter(m => paused || inFlightMorphemes.has(m)));
    missing       = missing.filter(m => !pending.has(m));

    /** 입력 순서 유지하여 벡터 목록 반환 (invalid 항목은 사전에 없어 결과에서 빠진다) */
    const vectorsOf = () => morphemes.map(m => found.get(m)).filter(Boolean)
      .map(v => (typeof v === "string" ? JSON.parse(v) : v));

    if (missing.length > 0) {
      for (const m of missing) inFlightMorphemes.add(m);
      /** 등록 결과는 별도 Map에 모은다. 백그라운드 등록이 이미 돌려준 결과를 건드리지 않게 하기 위해서다. */
      const registered  = new Map();
      const registering = this._batchRegister(missing, registered, pool, pending)
        .finally(() => { for (const m of missing) inFlightMorphemes.delete(m); });
      if (register === "background" && needVectors) {
        /** 이번 질의는 사전에 있는 형태소만으로 평균을 낸다. 등록이 끝나면 다음 질의부터 쓴다. */
        const result = vectorsOf();
        trackBackgroundWork(registering.catch(err => logWarn(`[MorphemeIndex] background register failed: ${err.message}`)));
        return result;
      }
      await registering;
      for (const [m, v] of registered) found.set(m, v);
    }

    if (!needVectors) return { pending: [...pending], paused: Date.now() < embedCooldownUntil };
    return vectorsOf();
  }

  /**
   * 신규 형태소 목록을 청크 단위로 나눠 배치 등록.
   *
   * @param {string[]}                     missing
   * @param {Map<string, number[]|string>} found
   * @param {import('pg').Pool}            pool
   * @param {Set<string>}                  [pending] - 다시 하면 될 수 있는 실패를 담는다
   */
  async _batchRegister(missing, found, pool, pending = new Set()) {
    const chunks = [];
    let   chunk  = [];
    let   chars  = 0;

    for (const m of missing) {
      if (chunk.length >= MAX_BATCH_MORPHEMES ||
          (chars + m.length > MAX_BATCH_CHARS && chunk.length > 0)) {
        chunks.push(chunk);
        chunk = [];
        chars = 0;
      }
      chunk.push(m);
      chars += m.length;
    }
    if (chunk.length > 0) chunks.push(chunk);

    for (const c of chunks) {
      await this._registerChunk(c, found, pool, pending);
    }
  }

  /**
   * 단일 청크: 배치 임베딩 생성 → multi-row INSERT 1회.
   * 배치 실패 시 문제 항목 격리 또는 단건 fallback.
   *
   * @param {string[]}                     batch
   * @param {Map<string, number[]|string>} found
   * @param {import('pg').Pool}            pool
   * @param {Set<string>}                  [pending]
   */
  async _registerChunk(batch, found, pool, pending = new Set()) {
    let vecs;
    try {
      vecs = await generateBatchEmbeddings(batch);
    } catch (err) {
      const badIdxs = this._parseBadIndexes(err.message ?? String(err));
      if (badIdxs.size > 0) {
        const cleaned = batch.filter((_, i) => !badIdxs.has(i));
        for (const idx of badIdxs) {
          logWarn(`[MorphemeIndex] 배치 오류로 형태소 격리: "${batch[idx]}"`);
        }
        if (cleaned.length > 0) {
          logWarn(`[MorphemeIndex] ${badIdxs.size}개 격리 후 ${cleaned.length}개 재시도`);
          await this._registerChunk(cleaned, found, pool, pending);
        }
      } else {
        /** 프로바이더 계층 장애(인증·한도·서버·네트워크)는 단건 fallback으로 넘기지 않는다.
         *  배치 1회 실패가 단건 200회 + 클라이언트 재시도로 증폭되는 것을 차단한다. */
        const kind = classifyEmbedError(err.message);
        if (kind !== "other") {
          activateEmbedCooldown(kind, err.message);
          for (const m of batch) pending.add(m);
          return;
        }
        logWarn(`[MorphemeIndex] 배치 실패, 단건 fallback: ${err.message}`);
        await this._fallbackSingleRegister(batch, found, pool, pending);
      }
      return;
    }

    if (!vecs || vecs.length !== batch.length) {
      logWarn("[MorphemeIndex] 배치 응답 길이 불일치 — 단건 fallback");
      await this._fallbackSingleRegister(batch, found, pool, pending);
      return;
    }

    /** multi-row INSERT: VALUES ($1,$2::vector), ($3,$4::vector), ... */
    const valuePlaceholders = [];
    const params            = [];
    let   pidx              = 1;

    for (let i = 0; i < batch.length; i++) {
      valuePlaceholders.push(`($${pidx}, $${pidx + 1}::vector)`);
      params.push(batch[i], vectorToSql(vecs[i]));
      pidx += 2;
      found.set(batch[i], vecs[i]);
    }

    try {
      /** NULL 행은 조건부 UPDATE로 치유한다. DO NOTHING이면 기존 NULL이 영구 잔존한다.
       *  유효 임베딩이 이미 있는 행은 덮어쓰지 않는다(프로바이더·차원 혼합 방지). */
      await pool.query(
        `INSERT INTO ${SCHEMA}.morpheme_dict (morpheme, embedding)
         VALUES ${valuePlaceholders.join(", ")}
         ON CONFLICT (morpheme) DO UPDATE SET embedding = EXCLUDED.embedding
         WHERE morpheme_dict.embedding IS NULL`,
        params
      );
      resetEmbedCooldown();
      logInfo(`[MorphemeIndex] ${batch.length}개 형태소 일괄 등록 완료`);
    } catch (insertErr) {
      logWarn(`[MorphemeIndex] multi-row INSERT 실패: ${insertErr.message}`);
      /** 저장할 수 없는 값이 섞였으면 하나씩 저장해 그 값만 뺀다. 일시적인 오류면 전부 나중에 다시 한다. */
      if (isPermanentDbError(insertErr)) await this._fallbackSingleRegister(batch, found, pool, pending, vecs);
      else for (const m of batch) pending.add(m);
    }
  }

  /**
   * 배치 실패 시 단건 fallback: 형태소 하나씩 개별 처리.
   *
   * @param {string[]}                     batch
   * @param {Map<string, number[]|string>} found
   * @param {import('pg').Pool}            pool
   * @param {Set<string>}                  [pending]
   * @param {number[][]}                   [vecs] - 이미 받은 벡터. 있으면 다시 계산하지 않는다
   */
  async _fallbackSingleRegister(batch, found, pool, pending = new Set(), vecs = []) {
    for (const [i, morpheme] of batch.entries()) {
      let vec;
      try {
        vec = vecs[i] ?? await generateEmbedding(morpheme);
      } catch (err) {
        logWarn(`[MorphemeIndex] embed 실패 "${morpheme}": ${err.message}`);
        /** 프로바이더 계층 장애면 남은 단건 시도를 중단하고 쿨다운으로 전환한다. */
        const kind = classifyEmbedError(err.message);
        if (kind !== "other") {
          activateEmbedCooldown(kind, err.message);
          for (const m of batch.slice(i)) pending.add(m);
          return;
        }
        /** 프로바이더가 거절한 형태소는 다시 해도 실패하므로 pending에 넣지 않는다. */
        continue;
      }

      try {
        await pool.query(
          `INSERT INTO ${SCHEMA}.morpheme_dict (morpheme, embedding)
           VALUES ($1, $2::vector)
           ON CONFLICT (morpheme) DO UPDATE SET embedding = EXCLUDED.embedding
           WHERE morpheme_dict.embedding IS NULL`,
          [morpheme, vectorToSql(vec)]
        );
        found.set(morpheme, vec);
        logInfo(`[MorphemeIndex] 단건 등록: "${morpheme}"`);
      } catch (err) {
        logWarn(`[MorphemeIndex] 저장 실패 "${morpheme}": ${err.message}`);
        if (!isPermanentDbError(err)) pending.add(morpheme);
      }
    }
  }

  /**
   * OpenAI HTTP 400 에러 메시지에서 문제 입력 인덱스를 파싱한다.
   * 형식: "Invalid 'input[N]': ..."
   *
   * @param {string} errMsg
   * @returns {Set<number>}
   */
  _parseBadIndexes(errMsg) {
    const badSet = new Set();
    const re     = /Invalid\s+'input\[(\d+)\]'/gi;
    let   m;
    while ((m = re.exec(errMsg)) !== null) {
      badSet.add(parseInt(m[1], 10));
    }
    return badSet;
  }

  /**
   * 벡터 목록의 평균 벡터 계산
   *
   * @param {number[][]} vectors
   * @returns {number[]|null}
   */
  averageVectors(vectors) {
    if (vectors.length === 0) return null;
    const dim = vectors[0].length;
    const sum = new Array(dim).fill(0);
    for (const v of vectors) {
      for (let i = 0; i < dim; i++) sum[i] += v[i];
    }
    return sum.map(x => x / vectors.length);
  }

  /**
   * 텍스트 → 형태소 분리 → 임베딩 평균 벡터 반환
   * remember() 시 비동기 형태소 등록에도 사용
   *
   * @param {string} text
   * @param {{ keyId?: string|null, workspace?: string|null }} [context] - LLM 형태소 경로의 외부 전송 정책 문맥
   * @returns {Promise<number[]|null>}
   */
  async textToMorphemeVector(text, context = {}) {
    const morphemes = await this.tokenize(text, context);
    if (morphemes.length === 0) return null;
    const vectors = await this.getOrRegisterEmbeddings(morphemes, { register: "background" });
    return this.averageVectors(vectors);
  }
}
