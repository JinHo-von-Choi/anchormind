/**
 * 로컬 모델 작업 스레드 본체
 *
 * 작성자: 최진호
 * 작성일: 2026-12-07
 *
 * onnxruntime-node는 추론을 호출한 스레드에서 동기로 돌린다. 메인 스레드에서 돌리면 그동안 이벤트 루프가
 * 멈춰 recall과 SSE 하트비트도 기다린다. 그래서 모델 적재와 추론을 이 스레드에서만 하고, 메인 스레드와는
 * 숫자 배열과 라벨만 주고받는다(ModelWorker.js).
 *
 * workerData
 *   kind          "pair"(문장 쌍 분류: NLI, 재순위화) | "embed"(feature-extraction)
 *   modelId       모델 id
 *   dtype         양자화 형식
 *   modelCacheDir MEMENTO_MODEL_CACHE_DIR
 *   xdgCacheHome  XDG_CACHE_HOME
 *   intraOpNumThreads  onnxruntime 추론 스레드 수(MEMENTO_MODEL_THREADS)
 *
 * 메시지
 *   스레드 → 메인: { type: "ready", meta } | { type: "loadError", message, code }
 *   메인 → 스레드: { id, input }
 *   스레드 → 메인: { id, ok: true, result } | { id, ok: false, message }
 *
 * 설정 모듈(lib/config.js)을 가져오지 않는다. 캐시 경로 규칙은 model-cache-dir.js만 쓴다.
 */

import { parentPort, workerData } from "node:worker_threads";
import { pickModelCacheDir } from "./model-cache-dir.js";

const { kind, modelId, dtype, modelCacheDir, xdgCacheHome, intraOpNumThreads } = workerData;

/** transformers.js는 session_options를 onnxruntime 세션 생성에 그대로 넘긴다 */
const sessionOptions = intraOpNumThreads > 0 ? { session_options: { intraOpNumThreads } } : {};

/** 입력 하나를 받아 결과를 돌려주는 함수. 적재가 끝나면 정해진다. */
let runner = null;

/**
 * pair 모델: 기준 문장 하나와 짝 문장 목록을 받아 짝마다 logits 배열을 돌려준다.
 *
 * @param {object} tokenizer
 * @param {object} model
 */
function pairRunner(tokenizer, model) {
  return async ({ text, pairs }) => {
    const out = [];
    for (const pair of pairs) {
      const inputs = tokenizer(text, { text_pair: pair, padding: true, truncation: true });
      const output = await model(inputs);
      out.push(Array.from(output.logits.data));
    }
    return out;
  };
}

/**
 * embed 모델: 문자열이면 벡터 하나, 배열이면 벡터 배열을 돌려준다.
 *
 * @param {Function} pipe
 */
function embedRunner(pipe) {
  return async ({ texts }) => {
    const output = await pipe(texts, { pooling: "mean", normalize: true });
    if (!Array.isArray(texts)) return Array.from(output.data);
    if (typeof output.tolist === "function") return output.tolist();
    const flat = Array.from(output.data);
    const dims = flat.length / texts.length;
    return texts.map((_, i) => flat.slice(i * dims, (i + 1) * dims));
  };
}

async function load() {
  let tf;
  try {
    tf = await import("@huggingface/transformers");
  } catch (err) {
    const missing = err?.code === "ERR_MODULE_NOT_FOUND";
    const e = new Error(missing ? "@huggingface/transformers is not installed" : err.message);
    e.code  = missing ? "MODEL_RUNTIME_MISSING" : err?.code;
    throw e;
  }
  if (tf.env) tf.env.cacheDir = pickModelCacheDir(tf.env.cacheDir, { modelCacheDir, xdgCacheHome });

  if (kind === "embed") {
    runner = embedRunner(await tf.pipeline("feature-extraction", modelId, { dtype, ...sessionOptions }));
    return {};
  }
  const tokenizer = await tf.AutoTokenizer.from_pretrained(modelId);
  const model     = await tf.AutoModelForSequenceClassification.from_pretrained(modelId, { dtype, ...sessionOptions });
  runner = pairRunner(tokenizer, model);
  return { id2label: model.config?.id2label ?? null };
}

/** 추론을 한 번에 하나씩 돌린다. 앞 작업이 실패해도 뒤 작업은 돈다. */
let queue = Promise.resolve();

parentPort.on("message", ({ id, input }) => {
  queue = queue.then(async () => {
    try {
      parentPort.postMessage({ id, ok: true, result: await runner(input) });
    } catch (err) {
      parentPort.postMessage({ id, ok: false, message: err?.message ?? String(err) });
    }
  });
});

try {
  const meta = await load();
  parentPort.postMessage({ type: "ready", meta });
} catch (err) {
  parentPort.postMessage({ type: "loadError", message: err?.message ?? String(err), code: err?.code ?? null });
}
