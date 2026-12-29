/**
 * 새 모델 프로세스와 주고받기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ignoreError } from "../../ignored-errors.js";

const CHILD       = fileURLToPath(new URL("./rebuild-child.js", import.meta.url));
const NO_ENV_FILE = "/nonexistent/.env";

/** 벡터 묶음 하나를 기다리는 시간. 모델을 처음 내려받는 시간까지 넉넉히 준다. */
const BATCH_LIMIT_MS = 10 * 60_000;

const definedOnly = (env) => Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined));

export class RebuildEncoder {
  /** @param {Record<string, string|undefined>} env 새 임베딩 설정을 얹은 환경 */
  constructor(env) {
    this.waiting = new Map();
    this.nextId  = 1;
    this.stderr  = "";
    this.child   = fork(CHILD, [], {
      env     : { ...definedOnly(env), DOTENV_CONFIG_PATH: NO_ENV_FILE, REDIS_ENABLED: "false", CACHE_ENABLED: "false" },
      execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"]
    });
    this.child.stderr.on("data", (chunk) => { this.stderr = `${this.stderr}${chunk}`.slice(-2_000); });
    this.ready = new Promise((resolve, reject) => {
      this.child.on("message", (message) => {
        if (message.ready) resolve(message.ready);
        else this.#settle(message);
      });
      this.child.once("exit", (code) => {
        const error = new Error(this.#exitReason(code));
        reject(error);
        for (const { fail } of this.waiting.values()) fail(error);
        this.waiting.clear();
      });
      this.child.once("error", reject);
    });
    /** 기다리는 쪽이 아직 없을 때 실패해도 처리되지 않은 오류로 끝나지 않게 한다. */
    this.ready.catch(ignoreError("embedding_rebuild.encoder_ready"));
  }

  #exitReason(code) {
    const line = this.stderr.split("\n").find((text) => /^\w*Error: /.test(text.trim()));
    return line ? line.trim().replace(/^\w*Error: /, "") : `임베딩 프로세스가 끝났다(종료 코드 ${code})`;
  }

  #settle({ id, vectors, error, status }) {
    const slot = this.waiting.get(id);
    if (!slot) return;
    this.waiting.delete(id);
    clearTimeout(slot.timer);
    if (error) slot.fail(Object.assign(new Error(error), { status }));
    else slot.done(vectors);
  }

  /** @param {string[]} texts @returns {Promise<number[][]>} */
  async encode(texts, limitMs = BATCH_LIMIT_MS) {
    await this.ready;
    return new Promise((done, fail) => {
      const id    = this.nextId++;
      const timer = setTimeout(() => this.#settle({ id, error: "timeout" }), limitMs);
      timer.unref();
      this.waiting.set(id, { done, fail, timer });
      this.child.send({ id, texts }, (err) => { if (err) this.#settle({ id, error: err.message }); });
    });
  }

  close() {
    this.child.kill("SIGKILL");
  }
}
