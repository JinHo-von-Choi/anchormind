/**
 * 로컬 모델 작업 스레드 실행기 (메인 스레드 쪽)
 *
 * 작성자: 최진호
 * 작성일: 2026-12-07
 *
 * 내장 NLI, 로컬 임베딩, 내장 재순위화가 모델마다 작업 스레드 하나를 띄워 적재와 추론을 맡긴다
 * (model-worker-thread.js). 메인 스레드는 입력을 보내고 결과를 받기만 하므로 추론하는 동안에도 이벤트 루프가
 * 멈추지 않는다. 스레드마다 모델을 따로 올리므로 모델당 스레드는 하나다.
 *
 * 상태
 *   idle        아직 띄우지 않았다. 첫 요청이나 ready()가 띄운다.
 *   loading     스레드가 모델을 적재하는 중이다.
 *   ready       추론을 받는다.
 *   failed      적재가 실패했다(모듈 없음, 모델을 받지 못함). 프로세스가 끝날 때까지 다시 시도하지 않는다.
 *   restarting  스레드가 비정상 종료해 잠시 쉰다. 그동안의 요청은 모델이 없을 때와 같이 결과 없이 돌아간다.
 *               대기 시간이 지나면 다음 요청이 다시 띄운다.
 *   stopped     종료 경로가 멈췄다.
 *
 * release()는 한가한 스레드를 내리고 idle로 돌린다. 다음 요청이 다시 띄운다.
 *
 * 시간 상한은 요청을 스레드에 보낸 때부터 잰다(적재 시간은 넣지 않는다). 상한을 넘으면 그 요청만 시간 초과
 * 오류로 끝내고, 스레드 안의 추론은 그대로 끝까지 돈다. 결과는 버린다.
 */

import { Worker } from "node:worker_threads";
import { MODEL_CACHE_DIR, MODEL_THREADS, XDG_CACHE_HOME } from "../../config.js";
import { registerWorker, unregisterWorker } from "../workers/registry.js";
import { logInfo, logWarn } from "../../logger.js";
import { ignoreError } from "../../ignored-errors.js";

const THREAD_URL = new URL("./model-worker-thread.js", import.meta.url);

/** 비정상 종료 뒤 다시 띄우기 전 대기. 연속 종료마다 두 배로 늘리고 상한을 둔다. */
const RESTART_BASE_MS = 1000;
const RESTART_MAX_MS  = 60_000;

/** 종료 경로가 진행 중인 추론을 기다리는 최대 시간 */
const DRAIN_TIMEOUT_MS = 5000;
/** 종료할 때 모델 적재가 끝나기를 기다리는 상한. 서버의 작업자 배수 상한(30초)보다 짧다. */
const LOAD_WAIT_MS     = 25_000;

/** 스레드를 쓸 수 없어 결과 없이 끝난 요청의 오류 code */
export const MODEL_WORKER_UNAVAILABLE = "MODEL_WORKER_UNAVAILABLE";
/** 시간 상한을 넘긴 요청의 오류 code */
export const MODEL_WORKER_TIMEOUT     = "MODEL_WORKER_TIMEOUT";

function workerError(code, message) {
  const err = new Error(message);
  err.code  = code;
  return err;
}

export class ModelWorker {
  /**
   * @param {{ name: string, kind: "pair"|"embed", modelId: string, dtype: string, threadUrl?: URL }} opts
   *   threadUrl은 시험에서 가짜 스레드 본체를 쓸 때만 준다.
   */
  constructor({ name, kind, modelId, dtype, threadUrl = THREAD_URL }) {
    this.name       = `model-worker:${name}`;
    this.kind       = kind;
    this.modelId    = modelId;
    this.dtype      = dtype;
    this._threadUrl = threadUrl;
    this.state      = "idle";
    this.meta       = null;
    this.loadError  = null;
    this._worker    = null;
    this._ready     = null;
    this._pending   = new Map();
    this._seq       = 0;
    this._crashes   = 0;
    this._restartAt = 0;
  }

  /** 적재가 실패해 더는 쓸 수 없으면 true */
  get failed() { return this.state === "failed"; }

  /**
   * 스레드를 띄우고 적재가 끝나기를 기다린다. 쓸 수 없으면 null이다.
   *
   * @returns {Promise<object|null>} 적재가 돌려준 meta(pair 모델은 id2label)
   */
  async ready() {
    if (this.state === "ready") return this.meta;
    if (this.state === "failed" || this.state === "stopped") return null;
    if (this.state === "restarting") {
      if (Date.now() < this._restartAt) return null;
      this.state = "idle";
    }
    if (this.state === "idle") this._spawn();
    return this._ready;
  }

  _spawn() {
    this.state = "loading";
    const t0   = Date.now();
    const worker = new Worker(this._threadUrl, {
      workerData: {
        kind: this.kind, modelId: this.modelId, dtype: this.dtype,
        modelCacheDir: MODEL_CACHE_DIR, xdgCacheHome: XDG_CACHE_HOME, intraOpNumThreads: MODEL_THREADS
      }
    });
    this._worker = worker;
    registerWorker(this);
    logInfo(`[ModelWorker] ${this.name} loading ${this.modelId} (dtype=${this.dtype})`);

    this._ready = new Promise((resolve) => {
      this._resolveReady = resolve;
    });

    worker.on("message", (msg) => this._onMessage(msg, t0));
    worker.on("error", (err) => this._onExit(worker, `error: ${err.message}`));
    worker.on("exit", (code) => this._onExit(worker, `exit code ${code}`));
  }

  _onMessage(msg, t0) {
    if (msg?.type === "ready") {
      this.state = "ready";
      this.meta  = msg.meta ?? {};
      logInfo(`[ModelWorker] ${this.name} ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      this._settleRef();
      this._resolveReady(this.meta);
      return;
    }
    if (msg?.type === "loadError") {
      this.state     = "failed";
      this.loadError = msg.message;
      logWarn(`[ModelWorker] ${this.name} model load failed: ${msg.message}`);
      this._resolveReady(null);
      this._terminate();
      return;
    }
    const job = this._pending.get(msg?.id);
    if (!job) return;
    this._pending.delete(msg.id);
    clearTimeout(job.timer);
    this._settleRef();
    if (msg.ok) {
      this._crashes = 0;
      job.resolve(msg.result);
    } else {
      job.reject(new Error(msg.message));
    }
  }

  /** 스레드가 끝났다. 멈추는 중이거나 적재 실패로 끝낸 경우가 아니면 비정상 종료로 보고 잠시 쉰 뒤 다시 띄운다. */
  _onExit(worker, reason) {
    if (worker !== this._worker) return;
    this._worker = null;
    unregisterWorker(this);
    const pending = [...this._pending.values()];
    this._pending.clear();
    for (const job of pending) {
      clearTimeout(job.timer);
      job.reject(workerError(MODEL_WORKER_UNAVAILABLE, `${this.name} stopped (${reason})`));
    }
    if (this.state === "failed" || this.state === "stopped") {
      this._resolveReady(null);
      return;
    }

    const wasLoading = this.state === "loading";
    this._crashes   += 1;
    const wait       = Math.min(RESTART_MAX_MS, RESTART_BASE_MS * 2 ** (this._crashes - 1));
    this.state       = "restarting";
    this._restartAt  = Date.now() + wait;
    logWarn(`[ModelWorker] ${this.name} ${reason}; restarting after ${wait}ms`);
    if (wasLoading) this._resolveReady(null);
  }

  /**
   * 입력 하나를 추론한다.
   * 쓸 수 없으면 code가 MODEL_WORKER_UNAVAILABLE, 상한을 넘으면 MODEL_WORKER_TIMEOUT인 오류를 던진다.
   *
   * @param {object} input
   * @param {number} timeoutMs
   * @returns {Promise<any>}
   */
  async run(input, timeoutMs) {
    const meta = await this.ready();
    if (!meta || !this._worker) {
      throw workerError(MODEL_WORKER_UNAVAILABLE, `${this.name} is ${this.state}`);
    }
    const id     = ++this._seq;
    const worker = this._worker;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this._pending.delete(id)) return;
        this._settleRef();
        reject(workerError(MODEL_WORKER_TIMEOUT, `${this.name} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this._pending.set(id, { resolve, reject, timer });
      this._settleRef();
      worker.postMessage({ id, input });
    });
  }

  /**
   * 기다리는 일이 있을 때만 스레드가 프로세스를 붙잡게 한다. 한가할 때 붙잡으면 시험과 CLI가 끝나지 않는다.
   */
  _settleRef() {
    if (!this._worker) return;
    if (this.state === "loading" || this._pending.size > 0) this._worker.ref();
    else this._worker.unref();
  }

  _terminate() {
    const w = this._worker;
    if (w) w.terminate().catch(ignoreError("model_worker.terminate"));
  }

  /**
   * 한가한 스레드를 내리고 처음 상태(idle)로 돌린다. 모델이 차지하던 메모리를 돌려주며, 다음 요청이 다시 띄운다.
   * 적재 중이거나 처리 중인 요청이 있으면 내리지 않는다.
   *
   * @returns {Promise<boolean>} 내렸으면 true
   */
  async release() {
    const worker = this._worker;
    if (!worker || this.state !== "ready" || this._pending.size > 0) return false;
    /** _worker를 먼저 비워 종료 이벤트가 비정상 종료로 처리되지 않게 한다 */
    this._worker = null;
    unregisterWorker(this);
    this.state   = "idle";
    this.meta    = null;
    this._ready  = null;
    await worker.terminate().catch(ignoreError("model_worker.terminate"));
    logInfo(`[ModelWorker] ${this.name} released`);
    return true;
  }

  /**
   * 종료 경로가 부른다. 모델 적재와 진행 중인 추론을 상한까지 기다린 뒤 스레드를 끝낸다. 적재 중인 스레드를 끝내면
   * 네이티브 모듈이 예외를 던져 프로세스 전체가 죽으므로, 상한이 지나도 적재 중이면 스레드를 그대로 둔다.
   *
   * @returns {Promise<void>}
   */
  async stop() {
    const worker   = this._worker;
    const loading  = this.state === "loading";
    this.state     = "stopped";
    if (!worker) return;
    if (loading) {
      let timer;
      const loaded = this._ready.then(() => true);
      const late   = new Promise((resolve) => { timer = setTimeout(resolve, LOAD_WAIT_MS, false); });
      if (!await Promise.race([loaded, late])) return;
      clearTimeout(timer);
      this.state = "stopped";
    }
    const deadline = Date.now() + DRAIN_TIMEOUT_MS;
    while (this._pending.size > 0 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 20));
    }
    await worker.terminate().catch(ignoreError("model_worker.terminate"));
  }
}
