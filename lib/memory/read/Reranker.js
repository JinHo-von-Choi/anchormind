/**
 * Reranker - Cross-Encoder 기반 검색 결과 재정렬 (듀얼 모드)
 *
 * 작성자: 최진호
 * 작성일: 2026-04-02
 *
 * recall의 최종 점수 순위에서 앞쪽 후보를 cross-encoder로 다시 줄 세운다. 나머지 후보는 원래 순서로 그 뒤에 남는다.
 *
 * 모드 1 (External): RERANKER_URL 환경변수가 설정되면 외부 HTTP 서비스를 호출.
 *   - POST /rerank { query, texts[], documents[] } -> { scores[] } 또는 [{ index, score }]
 *   - TEI(text-embeddings-inference)와 { documents } -> { scores } 규격 서버 모두 지원
 *
 * 모드 2 (In-Process): RERANKER_URL 미설정 시 ONNX 모델을 프로세스 내에서 직접 실행.
 *   - @huggingface/transformers + onnxruntime-node (CPU)
 *   - 모델: RERANKER_MODEL(minilm, multilingual-small, bge-m3). 최초 실행 시 자동으로 내려받고 이후 캐시를 쓴다
 *   - cross-encoder: [query, document] 쌍으로 relevance score 출력
 */

import { RERANKER_URL, RERANKER_ENABLED, RERANKER_TIMEOUT_MS, RERANKER_MODEL, RERANKER_EXTERNAL_FALLBACK, RERANKER_EXTERNAL_COOLDOWN_MS, TRANSFORMERS_INSTALLED, modelWorkerEnabled } from "../../config.js";
import { loadTransformers, TRANSFORMERS_INSTALL_HINT } from "../embedding/transformers-runtime.js";
import { ModelWorker } from "../embedding/ModelWorker.js";
import { logInfo, logWarn } from "../../logger.js";
import { byDescendingScore, normalizeCreatedAt } from "./DeterministicRanking.js";
import { ignoreError, noteIgnoredError } from "../../ignored-errors.js";

/** ─── 공유 상태 ─── */
let _mode                      = RERANKER_URL ? "external" : "inprocess";
let _failed                    = false;
let _consecutiveExternalFails  = 0;
/** skip 정책 쿨다운 만료 시각(epoch ms). 0이면 쿨다운 없음. */
let _externalCooldownUntil     = 0;
const EXTERNAL_FAIL_THRESHOLD  = 3;

/** ─── In-Process 전용 상태 ─── */
let _tokenizer = null;
let _model     = null;
let _loading   = null;

/** In-Process 모델 설정 맵 */
const MODEL_CONFIGS = {
  "minilm": { id: "Xenova/ms-marco-MiniLM-L-6-v2",          dtype: "q8" },
  "bge-m3": { id: "onnx-community/bge-reranker-v2-m3-ONNX", dtype: "q4" },
  "multilingual-small": { id: "Horizon-Labs/multilingual-reranker-small", dtype: "q8" },
};

const _selectedModel = MODEL_CONFIGS[RERANKER_MODEL] ?? (() => {
  logWarn(`[Reranker] Unknown RERANKER_MODEL="${RERANKER_MODEL}", falling back to minilm`);
  return MODEL_CONFIGS["minilm"];
})();

/** 작업 스레드 실행기(MEMENTO_MODEL_WORKER=on). 처음 쓸 때 만든다. */
let _worker = null;
function rerankWorker() {
  if (!_worker) _worker = new ModelWorker({ name: "reranker", kind: "pair", modelId: _selectedModel.id, dtype: _selectedModel.dtype });
  return _worker;
}

/** 내장 모델을 적재한다. 작업 스레드를 쓰면 스레드가 적재한다. */
async function loadInProcess() {
  if (modelWorkerEnabled()) {
    await rerankWorker().ready();
    return;
  }
  await loadModel();
}

/** ─── External 모드: HTTP 호출 ─── */

/**
 * 외부 Reranker 서비스로 재정렬 요청
 * @param {string}   query     - 검색 쿼리
 * @param {string[]} documents - 문서 텍스트 배열
 * @returns {Promise<number[] | null>} - relevance scores 배열
 */
async function rerankExternal(query, documents) {
  try {
    const controller = new AbortController();
    const timer      = setTimeout(() => controller.abort(), RERANKER_TIMEOUT_MS);

    const res = await fetch(`${RERANKER_URL}/rerank`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ query, texts: documents, documents }),
      signal:  controller.signal
    });

    clearTimeout(timer);

    if (!res.ok) {
      logWarn(`[Reranker] External service returned ${res.status}`);
      return null;
    }

    const data = await res.json();
    if (Array.isArray(data)) {
      if (data.length === 0) {
        logWarn("[Reranker] External service returned empty result array");
        return null;
      }
      const scores = new Array(documents.length).fill(0);
      for (const r of data) {
        if (Number.isInteger(r?.index) && r.index >= 0 && r.index < scores.length && typeof r.score === "number") {
          scores[r.index] = r.score;
        }
      }
      return scores;
    }
    return data.scores || null;
  } catch (err) {
    if (err.name === "AbortError") {
      logWarn(`[Reranker] External service timeout (${RERANKER_TIMEOUT_MS}ms)`);
    } else {
      logWarn(`[Reranker] External service error: ${err.message}`);
    }
    return null;
  }
}

/** ─── In-Process 모드: ONNX 직접 추론 ─── */

/**
 * 모델 + 토크나이저 싱글턴 로드
 * 최초 호출 시 ~10-20초 (다운로드 + ONNX 초기화), 이후 즉시 반환
 */
async function loadModel() {
  if (_model && _tokenizer) return { tokenizer: _tokenizer, model: _model };
  if (_failed) return null;
  if (_loading) return _loading;

  _loading = (async () => {
    try {
      const { AutoTokenizer, AutoModelForSequenceClassification } = await loadTransformers();

      logInfo(`[Reranker] Loading model: ${_selectedModel.id} ...`);
      const t0 = Date.now();

      _tokenizer = await AutoTokenizer.from_pretrained(_selectedModel.id);
      _model     = await AutoModelForSequenceClassification.from_pretrained(
        _selectedModel.id,
        { dtype: _selectedModel.dtype }
      );

      const sec = ((Date.now() - t0) / 1000).toFixed(1);
      logInfo(`[Reranker] Model ready in ${sec}s`);

      return { tokenizer: _tokenizer, model: _model };
    } catch (err) {
      logWarn(`[Reranker] Model load failed: ${err.message}`);
      _failed = true;
      return null;
    } finally {
      _loading = null;
    }
  })();

  return _loading;
}

/**
 * sigmoid 정규화
 * @param {number} x - raw logit
 * @returns {number} [0, 1]
 */
function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

/**
 * In-process ONNX 추론: query-document 쌍별 relevance score
 * @param {string}   query     - 검색 쿼리
 * @param {string[]} documents - 문서 텍스트 배열
 * @returns {Promise<number[] | null>} - sigmoid 정규화된 scores
 */
async function rerankInProcess(query, documents) {
  if (modelWorkerEnabled()) {
    try {
      const logits = await rerankWorker().run({ text: query, pairs: documents }, RERANKER_TIMEOUT_MS);
      return logits.map(l => sigmoid(l[0]));
    } catch (err) {
      logWarn(`[Reranker] Worker inference skipped: ${err.message}`);
      return null;
    }
  }
  const loaded = await loadModel();
  if (!loaded) return null;

  try {
    const { tokenizer, model } = loaded;
    const scores   = [];
    const deadline = Date.now() + RERANKER_TIMEOUT_MS;

    for (const doc of documents) {
      if (Date.now() > deadline) {
        logWarn(`[Reranker] Inference timeout (${RERANKER_TIMEOUT_MS}ms), keeping original order`);
        return null;
      }
      const inputs = tokenizer(query, {
        text_pair:  doc,
        padding:    true,
        truncation: true
      });

      const output = await model(inputs);
      const logit  = output.logits.data[0];
      scores.push(sigmoid(logit));
    }

    return scores;
  } catch (err) {
    logWarn(`[Reranker] Inference failed: ${err.message}`);
    return null;
  }
}

/** ─── 공용 API ─── */

/**
 * Reranker 사용 가능 여부 (동기)
 *
 * External 모드: 쿨다운(skip 정책) 중이면 사용 불가로 간주한다.
 *   쿨다운 만료 후 다음 rerank() 호출이 external을 1건 재시도하며,
 *   성공 시 정상 복귀, 재실패 시 다시 쿨다운에 진입한다.
 * In-Process 모드: 모델 로드 실패(_failed)가 아니면 사용 가능.
 */
export function isRerankerAvailable() {
  if (_mode === "external") return _externalCooldownUntil <= Date.now();
  /** 인프로세스 리랭커는 명시 활성일 때만 쓴다. 기본값 근거는 config.js 주석 참조. */
  if (!RERANKER_ENABLED) return false;
  if (modelWorkerEnabled()) return !_failed && !(_worker?.failed);
  return !_failed;
}

/**
 * recency boost 계산
 *
 * 365일 기준 선형 감쇠 [0.1, 1.0] 범위
 * boost = 1 + 0.2 * (recency - 0.5)
 *
 * @param {string|Date} createdAt - 파편 생성 시각
 * @param {number} anchorTime      - 요청/cursor에 고정된 기준 시각
 * @returns {number}
 */
export function computeRecencyBoost(createdAt, anchorTime = Date.now()) {
  const parsed = createdAt ? new Date(createdAt).getTime() : NaN;
  const ts     = Number.isFinite(parsed) ? parsed : anchorTime;
  const ageDays = Math.max(0, (anchorTime - ts) / 86400000);
  const recency = Math.max(0.1, Math.min(1.0, 1.0 - (ageDays / 365) * 0.9));
  return 1 + 0.2 * (recency - 0.5);
}

/**
 * RRF 이후 후보를 cross-encoder로 재정렬
 *
 * @param {string} query      - 검색 쿼리
 * @param {Array}  candidates - [{id, content, created_at, ...}]
 * @param {number} topK       - 반환할 상위 결과 수
 * @param {number} anchorTime - recency boost 기준 시각
 * @returns {Array} [{...candidate, rerankerScore}] sorted by rerankerScore DESC
 */
export async function rerank(query, candidates, topK = 15, anchorTime = Date.now()) {
  if (!candidates || candidates.length === 0) return [];

  /** 쿨다운 중이면 external HTTP 호출을 생략하고 원순서 그대로 반환(fail-fast) */
  if (_mode === "external" && _externalCooldownUntil > Date.now()) {
    return candidates;
  }

  /** Hindsight 패턴: content에 날짜 프리픽스 추가 */
  const documents = candidates.map(c => {
    const timestamp = normalizeCreatedAt(c.mention_time ?? c.created_at);
    const dateStr = timestamp === null
      ? "unknown"
      : new Date(timestamp).toISOString().slice(0, 10);
    return `[Date: ${dateStr}] ${c.content || ""}`;
  });

  /** 모드별 점수 산출 */
  const scores = _mode === "external"
    ? await rerankExternal(query, documents)
    : await rerankInProcess(query, documents);

  /** 서비스 불가 시 graceful degradation: 원본 그대로 반환 */
  if (!scores) {
    if (_mode === "external") {
      _consecutiveExternalFails++;
      if (_consecutiveExternalFails >= EXTERNAL_FAIL_THRESHOLD) {
        if (RERANKER_EXTERNAL_FALLBACK === "inprocess") {
          logWarn("[Reranker] External service unavailable (3 consecutive failures), switching to in-process mode");
          _mode = "inprocess";
          _consecutiveExternalFails = 0;
          // 모델 적재 실패는 loadModel 안에서 기록하고 재정렬 없이 진행한다
          loadInProcess().catch(ignoreError("reranker.load"));
        } else {
          /** 기본: in-process 전환 없이 쿨다운 진입 — 창 동안 external 호출을 생략하여 CPU/스레드 병목 전이 차단 */
          _externalCooldownUntil = Date.now() + RERANKER_EXTERNAL_COOLDOWN_MS;
          logWarn(`[Reranker] External service unavailable (3 consecutive failures), entering cooldown for ${RERANKER_EXTERNAL_COOLDOWN_MS}ms (original scores retained)`);
        }
      }
    }
    return candidates;
  }

  /** external 성공: 실패 카운터·쿨다운 해제 */
  if (_mode === "external") {
    _consecutiveExternalFails = 0;
    _externalCooldownUntil    = 0;
  }

  /** 최종 스코어: sigmoidScore * recencyBoost */
  return applyRerankerScores(candidates, scores, anchorTime).slice(0, topK);
}

/** 고정 anchorTime으로 raw reranker score에 recency boost를 적용하고 결정 정렬한다. */
export function applyRerankerScores(candidates, scores, anchorTime = Date.now()) {
  /** 불완전하거나 비유한 응답에 NaN score를 붙이지 않는다. 일부 후보만
   *  다른 score 체계를 쓰는 것보다 전체를 기존 랭킹으로 폴백하는 편이 안전하다. */
  if (!Array.isArray(scores) || scores.length !== candidates.length ||
      scores.some(score => !Number.isFinite(score))) {
    return candidates;
  }

  const scored = candidates.map((candidate, index) => ({
    ...candidate,
    rerankerScore: scores[index] * computeRecencyBoost(candidate.mention_time ?? candidate.created_at, anchorTime)
  }));
  return scored.sort(byDescendingScore(candidate => candidate.rerankerScore));
}

/**
 * Reranker 사전 로드 (서버 시작 시 호출)
 * External 모드: 헬스체크, In-Process 모드: 모델 로드
 */
export async function preloadReranker() {
  if (_mode === "external") {
    try {
      const res = await fetch(`${RERANKER_URL}/health`, {
        signal: AbortSignal.timeout(3000)
      });
      if (!res.ok) throw new Error(`health ${res.status}`);
      let _rrmodel = "unknown";
      try { const data = await res.json(); _rrmodel = data.model || "unknown"; } catch (err) { noteIgnoredError("reranker.health_body", err); /* TEI /health returns empty body */ }
      logInfo(`[Reranker] External mode: ${RERANKER_URL} (model: ${_rrmodel})`);
    } catch (err) {
      logWarn(`[Reranker] External service health check failed: ${err.message}, falling back to in-process`);
      _mode = "inprocess";
      if (!RERANKER_ENABLED) return;
      await loadInProcess();
    }
    return;
  }

  if (!RERANKER_ENABLED) {
    logInfo("[Reranker] In-process 리랭커가 비활성이라 모델을 적재하지 않습니다 (MEMENTO_RERANKER_ENABLED=true로 활성)");
    return;
  }

  if (!TRANSFORMERS_INSTALLED) {
    logWarn(`[Reranker] 내장 리랭커는 @huggingface/transformers가 있어야 동작합니다. 재순위화를 끕니다. 쓰려면 \`${TRANSFORMERS_INSTALL_HINT}\`를 실행하거나 RERANKER_URL을 설정합니다.`);
    _failed = true;
    return;
  }

  logInfo(`[Reranker] In-process mode: loading ONNX model (${_selectedModel.id}, dtype=${_selectedModel.dtype})...`);
  await loadInProcess();
}
