/**
 * ModelWorker: 작업 스레드의 적재 실패, 시간 상한, 비정상 종료 뒤 재시작
 *
 * 작성자: 최진호
 * 작성일: 2026-12-07
 *
 * 적재 실패는 다시 시도하지 않고, 비정상 종료는 잠시 쉰 뒤 다시 띄운다. 둘을 섞으면 모델 파일이 없는 설치가
 * 스레드를 끝없이 다시 띄우거나, 한 번 죽은 스레드 때문에 모순 판정이 프로세스가 끝날 때까지 꺼진다.
 */
import { test } from "node:test";
import assert   from "node:assert/strict";
import { ModelWorker, MODEL_WORKER_TIMEOUT, MODEL_WORKER_UNAVAILABLE } from "../../lib/memory/embedding/ModelWorker.js";

const threadUrl = new URL("../fixtures/model-worker/fake-thread.js", import.meta.url);
const make = (modelId) => new ModelWorker({ name: modelId, kind: "pair", modelId, dtype: "q8", threadUrl });

test("적재 실패는 failed로 남고 요청은 쓸 수 없음 오류로 끝난다", async () => {
  const w = make("load-error");
  assert.equal(await w.ready(), null);
  assert.equal(w.failed, true);
  await assert.rejects(w.run({ x: 1 }, 1000), (err) => err.code === MODEL_WORKER_UNAVAILABLE);
  await w.stop();
});

test("시간 상한을 넘긴 요청만 끝나고 스레드는 다음 요청을 받는다", async () => {
  const w = make("slow");
  await assert.rejects(w.run({ ms: 300 }, 50), (err) => err.code === MODEL_WORKER_TIMEOUT);
  assert.deepEqual(await w.run({ v: 2 }, 2000), { v: 2 });
  await w.stop();
});

test("비정상 종료 뒤 대기 중에는 쓸 수 없음으로 끝나고, 대기가 지나면 다시 띄운다", async () => {
  const w = make("crash");
  await assert.rejects(w.run({ crash: true }, 2000), (err) => err.code === MODEL_WORKER_UNAVAILABLE);
  assert.equal(w.state, "restarting");
  assert.equal(w.failed, false);
  await assert.rejects(w.run({ v: 1 }, 2000), (err) => err.code === MODEL_WORKER_UNAVAILABLE);
  w._restartAt = 0;
  assert.deepEqual(await w.run({ v: 3 }, 2000), { v: 3 });
  await w.stop();
});

test("release는 한가한 스레드를 내리고, 다음 요청이 다시 띄운다", async () => {
  const w = make("echo");
  assert.deepEqual(await w.run({ v: 1 }, 2000), { v: 1 });
  assert.equal(await w.release(), true);
  assert.equal(w.state, "idle");
  assert.deepEqual(await w.run({ v: 2 }, 2000), { v: 2 });
  assert.equal(w.state, "ready");
  await w.stop();
});

test("적재 중에 stop을 부르면 적재가 끝난 뒤에 스레드를 끝낸다", async () => {
  const w     = make("echo");
  const ready = w.ready();
  await w.stop();
  assert.notEqual(await ready, null);
  assert.equal(w.state, "stopped");
});
