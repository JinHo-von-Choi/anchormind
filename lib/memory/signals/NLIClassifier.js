/**
 * NLIClassifier - Natural Language Inference 기반 모순 탐지 (듀얼 모드)
 *
 * 작성자: 최진호
 * 작성일: 2026-02-28
 *
 * 두 파편의 관계를 entailment / contradiction / neutral로 분류한다.
 *
 * 모드 1 (External): NLI_SERVICE_URL 환경변수가 설정되면 외부 NLI HTTP 서비스를 호출.
 *   - 별도 Docker 컨테이너 등 사전 배포된 NLI 서비스 활용
 *   - 모델 로딩/메모리 오버헤드 없음
 *
 * 모드 2 (In-Process): NLI_SERVICE_URL 미설정 시 ONNX 모델을 서버 프로세스 안에서 실행.
 *   - @huggingface/transformers + onnxruntime-node (CPU)
 *   - MEMENTO_MODEL_WORKER=on(기본)이면 적재와 추론을 작업 스레드에서 한다(ModelWorker.js). 추론은
 *     NLI_TIMEOUT_MS를 넘으면 건너뛴다. 스레드가 비정상 종료하면 잠시 판정을 건너뛰고 다시 띄운다.
 *   - off면 메인 스레드에서 돌린다. 추론하는 동안 이벤트 루프가 멈춘다.
 *   - 모델: Xenova/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7
 *   - ~280MB ONNX (최초 실행 시 자동 다운로드, 이후 캐싱)
 *   - 단일 추론 ~50-200ms (warm)
 *
 * 3단계 하이브리드 파이프라인에서의 위치:
 *   1. pgvector 코사인 유사도 > 0.85 → 후보 필터
 *   2. NLI 분류 (이 모듈) → 명확한 모순 즉시 해결
 *   3. Gemini CLI 에스컬레이션 → 수치/도메인 모순 처리
 */

import { NLI_SERVICE_URL, NLI_TIMEOUT_MS, TRANSFORMERS_INSTALLED, modelWorkerEnabled } from "../../config.js";
import { loadTransformers, TRANSFORMERS_INSTALL_HINT } from "../embedding/transformers-runtime.js";
import { ModelWorker } from "../embedding/ModelWorker.js";
import { logDebug, logInfo, logWarn } from "../../logger.js";

/** ─── 공유 상태 ─── */
let _mode    = NLI_SERVICE_URL ? "external" : "inprocess";
let _failed  = false;

/** ─── In-Process 전용 상태 ─── */
let _tokenizer = null;
let _model     = null;
let _id2label  = null;
let _loading   = null;

const MODEL_ID = "Xenova/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7";
const DEFAULT_LABELS = { 0: "entailment", 1: "neutral", 2: "contradiction" };

/** 작업 스레드 실행기. 처음 쓸 때 만든다. */
let _worker = null;
function nliWorker() {
  if (!_worker) _worker = new ModelWorker({ name: "nli", kind: "pair", modelId: MODEL_ID, dtype: "q8" });
  return _worker;
}

/**
 * 외부 서비스가 실패해 내장 모델로 넘어간 동안 도는 감시. 외부 서비스가 돌아오면 외부 모드로 되돌리고 내장 모델을
 * 내린다. 외부가 계속 안 되더라도 내장 추론이 RELEASE_IDLE_MS 동안 없으면 내장 모델을 내린다.
 */
const RECOVERY_CHECK_MS = 60_000;
const RELEASE_IDLE_MS   = 10 * 60_000;
let _recoveryTimer   = null;
let _lastInProcessAt = 0;

/** 외부 서비스 실패로 내장 모드에 들어갔다. 감시를 시작한다. */
function enterFallback() {
  _mode = "inprocess";
  if (!NLI_SERVICE_URL || _recoveryTimer) return;
  _recoveryTimer = setInterval(() => {
    watchFallback().catch(err => logDebug(`[NLIClassifier] fallback check failed: ${err.message}`));
  }, RECOVERY_CHECK_MS);
  _recoveryTimer.unref?.();
}

async function watchFallback() {
  if (_mode === "external") {
    stopWatch();
    return;
  }
  await refreshNLIAvailability();
  if (_mode === "external") return;
  if (Date.now() - _lastInProcessAt >= RELEASE_IDLE_MS) await releaseInProcess();
}

function stopWatch() {
  if (_recoveryTimer) clearInterval(_recoveryTimer);
  _recoveryTimer = null;
}

/** 내장 모델이 차지한 메모리를 돌려준다. 다시 필요하면 다음 추론이 적재한다. */
async function releaseInProcess() {
  if (_worker && await _worker.release()) return;
  if (_model) {
    const model = _model;
    _model = null;
    _tokenizer = null;
    await model.dispose?.();
    logInfo("[NLIClassifier] In-process model released");
  }
}

/** ─── External 모드: HTTP 호출 ─── */

/**
 * 외부 NLI 서비스로 분류 요청
 * @param {string} premise
 * @param {string} hypothesis
 * @returns {Promise<{label: string, scores: object} | null>}
 */
async function classifyExternal(premise, hypothesis) {
  try {
    const controller = new AbortController();
    const timer      = setTimeout(() => controller.abort(), NLI_TIMEOUT_MS);

    const res = await fetch(`${NLI_SERVICE_URL}/classify`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ premise, hypothesis }),
      signal:  controller.signal
    });

    clearTimeout(timer);

    if (!res.ok) {
      logWarn(`[NLIClassifier] External service returned ${res.status}`);
      return null;
    }

    return await res.json();
  } catch (err) {
    if (err.name === "AbortError") {
      logWarn(`[NLIClassifier] External service timeout (${NLI_TIMEOUT_MS}ms)`);
    } else {
      logWarn(`[NLIClassifier] External service error: ${err.message}`);
    }
    return null;
  }
}

/** ─── In-Process 모드: ONNX 직접 추론 ─── */

/**
 * 모델 + 토크나이저 싱글턴 로드
 * 최초 호출 시 ~30초 (다운로드 + ONNX 초기화), 이후 즉시 반환
 */
async function loadModel() {
  if (_model && _tokenizer) return { tokenizer: _tokenizer, model: _model };
  if (_failed) return null;
  if (_loading) return _loading;

  _loading = (async () => {
    try {
      const { AutoTokenizer, AutoModelForSequenceClassification } = await loadTransformers();

      logInfo(`[NLIClassifier] Loading model: ${MODEL_ID} ...`);
      const t0 = Date.now();

      _tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID);
      _model     = await AutoModelForSequenceClassification.from_pretrained(
        MODEL_ID,
        { dtype: "q8" }
      );

      _id2label = _model.config.id2label || DEFAULT_LABELS;

      const sec = ((Date.now() - t0) / 1000).toFixed(1);
      logInfo(`[NLIClassifier] Model ready in ${sec}s (labels: ${JSON.stringify(_id2label)})`);

      return { tokenizer: _tokenizer, model: _model };
    } catch (err) {
      logWarn(`[NLIClassifier] Model load failed: ${err.message}`);
      _failed = true;
      return null;
    } finally {
      _loading = null;
    }
  })();

  return _loading;
}

/**
 * softmax 유틸리티
 * @param {number[]} logits
 * @returns {number[]}
 */
function softmax(logits) {
  const maxVal = Math.max(...logits);
  const exps   = logits.map(x => Math.exp(x - maxVal));
  const sum    = exps.reduce((a, b) => a + b, 0);
  return exps.map(e => e / sum);
}

/**
 * logits를 라벨별 확률과 최고 라벨로 바꾼다.
 * @param {number[]} logits
 * @param {Object} id2label
 * @returns {{label: string, scores: object}}
 */
function toResult(logits, id2label) {
  const probs  = softmax(logits);
  const scores = {};
  let topLabel = "";
  let topScore = -1;
  for (const [idx, label] of Object.entries(id2label)) {
    const p       = probs[parseInt(idx)];
    scores[label] = p;
    if (p > topScore) {
      topScore = p;
      topLabel = label;
    }
  }
  return { label: topLabel, scores };
}

/**
 * 작업 스레드 추론. 쓸 수 없거나 NLI_TIMEOUT_MS를 넘으면 null(판정 건너뜀)이다.
 * @param {string} premise
 * @param {string} hypothesis
 * @returns {Promise<{label: string, scores: object} | null>}
 */
async function classifyInWorker(premise, hypothesis) {
  _lastInProcessAt = Date.now();
  const worker = nliWorker();
  try {
    const [logits] = await worker.run({ text: premise, pairs: [hypothesis] }, NLI_TIMEOUT_MS);
    return toResult(logits, worker.meta?.id2label || DEFAULT_LABELS);
  } catch (err) {
    logDebug(`[NLIClassifier] Worker inference skipped: ${err.message}`);
    return null;
  }
}

/**
 * In-process ONNX 추론
 * @param {string} premise
 * @param {string} hypothesis
 * @returns {Promise<{label: string, scores: object} | null>}
 */
async function classifyInProcess(premise, hypothesis) {
  if (modelWorkerEnabled()) return classifyInWorker(premise, hypothesis);
  _lastInProcessAt = Date.now();
  const loaded = await loadModel();
  if (!loaded) return null;

  try {
    const { tokenizer, model } = loaded;

    const inputs = tokenizer(premise, {
      text_pair:  hypothesis,
      padding:    true,
      truncation: true
    });

    const output = await model(inputs);
    return toResult(Array.from(output.logits.data), _id2label);
  } catch (err) {
    logWarn(`[NLIClassifier] Inference failed: ${err.message}`);
    return null;
  }
}

/** ─── 공용 API ─── */

/**
 * NLI 모델 사용 가능 여부 (동기)
 */
export function isNLIAvailable() {
  if (_mode === "external") return true;
  if (modelWorkerEnabled()) return !_failed && !(_worker?.failed);
  return !_failed;
}

/**
 * 두 텍스트의 NLI 관계를 분류
 *
 * @param {string} premise    - 기존 파편 내용
 * @param {string} hypothesis - 신규 파편 내용
 * @returns {Promise<{label: string, scores: {entailment: number, neutral: number, contradiction: number}} | null>}
 */
export async function classifyNLI(premise, hypothesis) {
  if (_mode === "external") {
    const external = await classifyExternal(premise, hypothesis);
    if (external) return external;
    /** 외부 서비스 실패로 모순 탐지를 건너뛰지 않는다. 복구되면 감시(1분 주기)가 외부 모드로 되돌린다. */
    enterFallback();
  }
  return classifyInProcess(premise, hypothesis);
}

/**
 * 두 파편이 모순인지 판정
 *
 * 판정 기준:
 *   - contradiction score >= 0.8 → 확정 모순, 에스컬레이션 불필요
 *   - contradiction score >= 0.5 → 의심 모순, LLM 에스컬레이션 필요
 *   - entailment score >= 0.6    → 비모순 확정
 *   - 그 외                      → 에스컬레이션 필요
 *
 * @param {string} contentA - 파편 A 내용
 * @param {string} contentB - 파편 B 내용
 * @returns {Promise<{contradicts: boolean, confidence: number, needsEscalation: boolean, scores: object} | null>}
 */
export async function detectContradiction(contentA, contentB) {
  const result = await classifyNLI(contentA, contentB);
  if (!result) return null;

  const { scores } = result;
  const cScore     = scores.contradiction || 0;
  const eScore     = scores.entailment    || 0;

  if (cScore >= 0.8) {
    return { contradicts: true,  confidence: cScore, needsEscalation: false, scores };
  }

  if (eScore >= 0.6) {
    return { contradicts: false, confidence: eScore, needsEscalation: false, scores };
  }

  if (cScore >= 0.5) {
    return { contradicts: true,  confidence: cScore, needsEscalation: true,  scores };
  }

  return {
    contradicts:     false,
    confidence:      scores.neutral || 0,
    needsEscalation: cScore >= 0.2,
    scores
  };
}

/**
 * 외부 NLI 서비스의 health 응답을 돌려준다. 연결 실패나 오류 응답이면 던진다.
 *
 * @returns {Promise<Object>}
 */
async function checkExternalHealth() {
  const res = await fetch(`${NLI_SERVICE_URL}/health`, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`health ${res.status}`);
  return res.json();
}

/**
 * 내장 모델로 전환된 뒤 외부 서비스가 복구됐으면 외부 모드로 되돌리고 내장 모델을 내린다.
 * 내장 모드 감시(1분 주기)와 모순 탐지 주기가 부른다.
 *
 * @returns {Promise<boolean>} NLI를 쓸 수 있으면 true
 */
export async function refreshNLIAvailability() {
  if (NLI_SERVICE_URL && _mode !== "external") {
    try {
      await checkExternalHealth();
      _mode = "external";
      stopWatch();
      logInfo(`[NLIClassifier] External service recovered: ${NLI_SERVICE_URL}`);
    } catch (err) {
      logDebug(`[NLIClassifier] External service still unavailable: ${err.message}`);
    }
    if (_mode === "external") await releaseInProcess();
  }
  return isNLIAvailable();
}

/**
 * NLI 사전 로드 (서버 시작 시 호출)
 * External 모드: 헬스체크, In-Process 모드: 모델 로드
 */
export async function preloadNLI() {
  if (_mode === "external") {
    try {
      const data = await checkExternalHealth();
      logInfo(`[NLIClassifier] External mode: ${NLI_SERVICE_URL} (model: ${data.model || "unknown"})`);
    } catch (err) {
      logWarn(`[NLIClassifier] External service health check failed: ${err.message}, falling back to in-process`);
      enterFallback();
      _lastInProcessAt = Date.now();
      await loadInProcess();
    }
    return;
  }

  if (!TRANSFORMERS_INSTALLED) {
    logWarn(`[NLIClassifier] 내장 NLI 모델은 @huggingface/transformers가 있어야 동작합니다. 모순 탐지의 NLI 단계를 끕니다. 쓰려면 \`${TRANSFORMERS_INSTALL_HINT}\`를 실행하거나 NLI_SERVICE_URL을 설정합니다.`);
    _failed = true;
    return;
  }

  logInfo("[NLIClassifier] In-process mode: loading ONNX model...");
  await loadInProcess();
}

/** 내장 모델을 미리 적재한다. 작업 스레드를 쓰면 스레드가 적재한다. */
async function loadInProcess() {
  if (modelWorkerEnabled()) {
    await nliWorker().ready();
    return;
  }
  await loadModel();
}
