/**
 * MemoryEvaluator - 비동기 지식 품질 평가 및 Rationale 생성
 *
 * 작성자: 최진호
 * 작성일: 2026-02-27
 */

import { popFromQueue, getQueueLength, pushToQueue } from "../../redis.js";
import { MemoryManager } from "../MemoryManager.js";
import { geminiCLIJson, isGeminiCLIAvailable } from "../../gemini.js";
import { logInfo, logWarn, logDebug } from "../../logger.js";
import { PollingWorker } from "../workers/PollingWorker.js";
import { EgressSkippedError } from "../../llm/EgressPolicy.js";
import { EVALUATOR_MAX_QUEUE } from "../../config.js";

const MAX_QUEUE_SIZE = EVALUATOR_MAX_QUEUE;

/** 대기열 상한을 넘긴 평가 작업을 모아 두는 목록. 대기열이 비면 여기서 꺼내 평가한다. */
const DEFERRED_QUEUE = "memory_evaluation_deferred";

/** 지연 목록 상한 */
const MAX_DEFERRED = 10000;

export class MemoryEvaluator extends PollingWorker {
  constructor() {
    super({ name: "MemoryEvaluator", intervalMs: 5000, idleOnlyDelay: true });
  }

  /**
   * 한 회차: 큐 상한을 넘긴 항목을 지연 목록으로 옮기고 한 건을 평가한다. 큐가 비면 지연 목록에서 꺼낸다.
   *
   * @returns {Promise<number>} 평가한 건수
   */
  async _processBatch() {
    await this._deferOverflow();

    const job = (await popFromQueue("memory_evaluation")) ?? (await popFromQueue(DEFERRED_QUEUE));
    if (!job) return 0;
    await this.evaluate(job);
    return 1;
  }

  /**
   * 큐가 상한을 넘으면 오래된 초과분을 지연 목록으로 옮긴다. 평가 결과(quality_verified)는 쓰지 않는다.
   * 예전에는 버리면서 false로 표시했는데, false는 importance 0.8 이상 승격을 영구히 막고 다시 평가되지도 않았다.
   * 지연 목록도 상한(MAX_DEFERRED)에 닿으면 남는 항목은 평가 없이 NULL로 둔다.
   *
   * @returns {Promise<void>}
   */
  async _deferOverflow() {
    const queueLen = await getQueueLength("memory_evaluation");
    if (queueLen <= MAX_QUEUE_SIZE) return;

    let room    = Math.max(0, MAX_DEFERRED - await getQueueLength(DEFERRED_QUEUE));
    let moved   = 0;
    let dropped = 0;
    for (let i = 0; i < queueLen - MAX_QUEUE_SIZE; i++) {
      const job = await popFromQueue("memory_evaluation");
      if (!job) break;
      if (room > 0) {
        await pushToQueue(DEFERRED_QUEUE, job);
        room--;
        moved++;
      } else {
        dropped++;
      }
    }
    logWarn(`[MemoryEvaluator] 대기열 ${queueLen}건 > ${MAX_QUEUE_SIZE}: 지연 목록으로 ${moved}건, 평가 없이 남김 ${dropped}건`);
  }

  /**
   * 평가 대상 파편의 키와 workspace(외부 전송 정책 문맥). 큐 항목에는 없으므로 파편 행에서 읽는다.
   *
   * @param {Object} mgr
   * @param {string} fragmentId
   * @param {string} agentId
   * @returns {Promise<{ key_id: string|null, workspace: string|null }|null>} 유효한 파편이 없으면 null
   */
  async _loadEgressTarget(mgr, fragmentId, agentId) {
    return mgr.store.getById(fragmentId, agentId || "default");
  }

  /**
   * 파편 품질 평가 및 Rationale 생성
   *
   * @param {Object} job - { fragmentId, agentId, type, content }
   */
  async evaluate(job) {
    const { fragmentId, agentId, type, content } = job;
    const mgr = MemoryManager.getInstance();

    /** System prompt — 외부 LLM이 JSON 객체만 출력 + 정확한 스키마 명시 */
    const systemPrompt =
      "You are a JSON object generator for knowledge fragment quality evaluation. " +
      "Your ONLY output MUST be a valid JSON object matching this exact schema: " +
      "{\"score\": <float 0-1>, \"rationale\": <single Korean sentence>, \"action\": \"keep\"|\"downgrade\"|\"discard\"}. " +
      "Do NOT include markdown fences, explanations, reasoning outside the rationale field, preambles, or ANY other text. " +
      "Output must be directly parseable by JSON.parse().";

    /** User prompt — 한국어 평가 기준 + few-shot 예시 2개 */
    const userPrompt = `다음 지식 파편의 미래 활용 가치를 평가하라.
유형: ${type}
내용: "${content}"

평가 기준:
1. score: 0~1 사이. 미래에 에이전트가 이 정보를 얼마나 필요로 할지
2. rationale: 왜 이 정보를 저장해야 하는지 1문장 이유
3. action:
   - "keep": 가치 있음, 그대로 유지 (score >= 0.6)
   - "downgrade": 가치 낮음, importance 하향 (0.3 <= score < 0.6)
   - "discard": 불필요, 거의 삭제 (score < 0.3)

예시:
유형: decision
내용: "v2.8.0부터 LLM fallback chain은 LLM_FALLBACKS JSON 배열로 설정한다"
응답: {"score": 0.85, "rationale": "향후 LLM 관련 작업 시 설정 규칙 참조가 필요함", "action": "keep"}

유형: fact
내용: "테스트"
응답: {"score": 0.1, "rationale": "맥락 없는 단발 문자열로 재활용 가치 없음", "action": "discard"}

응답:`;

    try {
      if (!(await isGeminiCLIAvailable())) {
        logDebug(`[MemoryEvaluator] Gemini CLI unavailable, skipping evaluation for ${fragmentId}`);
        return;
      }

      const target = await this._loadEgressTarget(mgr, fragmentId, agentId);
      if (!target) {
        logDebug(`[MemoryEvaluator] Fragment ${fragmentId} not found, skipping evaluation`);
        return;
      }

      const result = await geminiCLIJson(userPrompt, {
        timeoutMs   : 40_000,
        systemPrompt,
        egress      : { stage: "evaluate", keyId: target.key_id ?? null, workspace: target.workspace ?? null }
      });

      const updates = {
        importance: result.score
      };

      if (result.action === "keep") {
        updates.quality_verified = true;
      } else if (result.action === "downgrade") {
        updates.importance      = Math.min(result.score, 0.3);
        updates.quality_verified = false;
      } else if (result.action === "discard") {
        updates.importance      = 0.1;
        updates.quality_verified = false;
      }

      /** Rationale은 keywords 오염을 피하기 위해 전용 컬럼(quality_rationale)에 저장한다. */
      updates.quality_rationale = result.rationale;

      await mgr.store.update(fragmentId, updates, agentId);
      logInfo(`[MemoryEvaluator] Evaluated ${fragmentId}: score=${result.score}, action=${result.action}`);

    } catch (err) {
      if (err instanceof EgressSkippedError) {
        logDebug(`[MemoryEvaluator] Evaluation of ${fragmentId} skipped by egress policy: ${err.reason}`);
        return;
      }
      logWarn(`[MemoryEvaluator] Failed to evaluate ${fragmentId}: ${err.message}`);
    }
  }
}

/** 싱글톤 */
let evaluatorInstance = null;

export function getMemoryEvaluator() {
  if (!evaluatorInstance) {
    evaluatorInstance = new MemoryEvaluator();
  }
  return evaluatorInstance;
}
