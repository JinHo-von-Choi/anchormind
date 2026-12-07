/**
 * ModelWorker 시험용 가짜 스레드 본체. modelId로 동작을 고른다.
 *   load-error  적재 실패를 알린다
 *   slow        입력의 ms만큼 기다렸다가 답한다
 *   crash       입력이 { crash: true }면 프로세스를 끝낸다
 * 그 밖에는 입력을 그대로 돌려준다.
 */
import { parentPort, workerData } from "node:worker_threads";

const { modelId } = workerData;
parentPort.on("message", async ({ id, input }) => {
  if (input?.crash) process.exit(3);
  if (input?.ms) await new Promise(r => setTimeout(r, input.ms));
  parentPort.postMessage({ id, ok: true, result: input });
});
if (modelId === "load-error") parentPort.postMessage({ type: "loadError", message: "model not found", code: null });
else parentPort.postMessage({ type: "ready", meta: { id2label: { 0: "a" } } });
