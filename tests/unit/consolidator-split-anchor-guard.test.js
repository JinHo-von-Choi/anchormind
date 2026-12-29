/**
 * Unit tests: 자식 합집합이 원문 수치 앵커를 잃으면 원본을 대체하지 않는다.
 *
 * 자식이 minItems를 넘겨도 명제가 통째로 누락될 수 있으므로,
 * 이 경우 insert도 tombstone도 하지 않고 원본을 그대로 둔다.
 */
import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";

let llmReturn = [];
mock.module("../../lib/gemini.js", {
  namedExports: {
    isGeminiCLIAvailable: async () => true,
    geminiCLIJson       : async () => llmReturn
  }
});

mock.module("../../lib/memory/FragmentIndex.js", {
  namedExports: { deindexRows: async () => {} }
});

mock.module("../../lib/tools/db.js", {
  exports: {
    getPrimaryPool      : () => null,
    queryWithAgentVector: async () => ({ rows: [], rowCount: 0 })
  }
});

mock.module("../../lib/config.js", {
  namedExports: {
    REPORT_DIR             : "docs/reports",
    /** 분할 자식이 거치는 의미 쓰기 관문과 서버 관문 의존성(ApiKeyStore)이 읽는 값 */
    writeGateEnabled       : () => true,
    contentOverflowPolicy  : () => "reject",
    provenanceEnabled      : () => true,
    /** 분할 후보 질의의 보존 조건(RetentionGuard): 전역 auto */
    retentionModeSetting: () => ({ mode: "auto", autoAfter: null, pending: false, effective: "auto" }),
    retentionProtectPartOfEnabled: () => false,
    reviewQueueEnabled     : () => true,
    directiveOriginGateMode: () => "warn",
    sensitiveScanMode      : () => "mask",
    anchorPermissionMode   : () => "warn",
    anchorLimitPerKey      : () => 1000,
    contextAnchorTokenBudget: () => 1000,
    anchorTokenBudgetMode  : () => "warn",
    sensitiveScanEffectiveMode: () => "mask",
    TOKEN_COUNTER_BACKEND: "js",
    eventTimeExtractEnabled   : () => true,
    /** ConsolidatorGC가 배경 쓰기 실패를 세는 lock-retry가 읽는 값 */
    envInt                 : (_name, fallback) => fallback,
    DEFAULT_DB_LOCK_RETRY_MAX: 3,
    MAX_DB_LOCK_RETRY_MAX  : 10,
    workspaceGateEnforced  : () => false,
    DEFAULT_DAILY_LIMIT    : 1000,
    DEFAULT_FRAGMENT_LIMIT : 5000,
    /** 파편 저장 경로의 상한 임박 경고(quotaQueries)가 읽는 값 */
    quotaWarnRatio         : () => 0.1,
    DEFAULT_PERMISSIONS    : ["read", "write"],
    resolveSplitChainConfig: () => null,
    ALLOW_LEGACY_UNBOUND_AGENT_SCOPE: false,
    reservedAgentIdsMode: () => "warn",
    LLM_PRIMARY            : "gemini-cli",
    LLM_FALLBACKS          : [],
    buildSearchPath        : () => "agent_memory, public"
  }
});

mock.module("../../lib/memory/embedding/embedding.js", {
  namedExports: {
    computeContentHash: (text) => `hash-${String(text).length}`,
    cosineSimilarity  : () => 0
  }
});

mock.module("../../lib/logger.js", {
  exports: {
    logInfo        : () => {},
    logWarn        : () => {},
    logError       : () => {},
    logDebug       : () => {},
    REDACT_PATTERNS: [],
    redactString   : (v) => v
  }
});

const skipReasons = [];
mock.module("../../lib/memory/consolidate/split-metrics.js", {
  namedExports: {
    recordSplitStepFailure: () => {},
    recordSplitSkip       : (reason) => { skipReasons.push(reason); },
    splitSkippedTotal     : { inc: () => {} }
  }
});

/** 주체 앵커 게이트 무력화 — 이 테스트의 관심사가 아니며 형태소 분석기 로드도 피한다. */
mock.module("../../lib/memory/consolidate/proper-nouns.js", {
  namedExports: { extractSubjectAnchors: async () => [] }
});

mock.module("../../config/memory.js", {
  exports: {
    MEMORY_CONFIG: {
      fragmentSplit: {
        lengthThreshold    : 300,
        batchSize          : 10,
        minItems           : 2,
        maxItems           : 8,
        timeoutMs          : 30_000,
        excludeMetaTopics  : [],
        failureBackoffHours: 24
      }
    }
  }
});

const { ConsolidatorGC } = await import("../../lib/memory/consolidate/ConsolidatorGC.js");

/** 수치 앵커 2026 / 07 / 15 / 75 / 85 / 14 를 담은 원문 */
const PARENT_CONTENT =
  "A사는 2026-07-15 서면을 제출하여 대리인 지위를 취득했고 담당 부서는 접수 사실을 통지했다. " +
  "내부 검토 결과 인용 가능성은 75~85%로 평가되었으며 평가 근거가 함께 정리되었다. " +
  "증거 목록은 총 14건으로 확정되었고 추가 제출 계획은 없다고 기록되었다. " +
  "후속 절차와 담당자는 별도 문서에 정리되어 공유되었다.";

function makeStubs() {
  const inserted = [];
  let tombstoned = false;
  let backoffMarked = false;

  const store = {
    insertDetailed: async (f) => { inserted.push(f); return { id: f.id, created: true }; },
    delete    : async () => true,
    createLink: async () => {}
  };
  const pool = {
    query: async (sql) => {
      if (/SELECT id, content/.test(sql)) {
        return {
          rows: [{
            id: "parent-1", content: PARENT_CONTENT, topic: "legal",
            type: "fact", importance: 0.9, agent_id: "default", key_id: null
          }],
          rowCount: 1
        };
      }
      if (/split_attempt_failed_at = NOW\(\)/.test(sql)) backoffMarked = true;
      if (/UPDATE .*fragments/.test(sql) && /valid_to/.test(sql)) tombstoned = true;
      return { rowCount: 1, rows: [] };
    }
  };
  return { store, pool, inserted, tombstone: () => tombstoned, backoff: () => backoffMarked };
}

describe("split 앵커 커버리지 가드", () => {
  it("자식이 원문 앵커를 잃으면 insert도 tombstone도 하지 않는다", async () => {
    skipReasons.length = 0;
    /** "14건"에 해당하는 명제가 빠졌다. 나머지 앵커는 보존된다. */
    llmReturn = [
      "A사는 2026-07-15 서면을 제출하여 대리인 지위를 취득했다",
      "내부 검토 결과 인용 가능성은 75~85%로 평가되었다"
    ];
    const { store, pool, inserted, tombstone } = makeStubs();
    const count = await new ConsolidatorGC(store).splitLongFragments({ pool });

    assert.equal(inserted.length, 0, "앵커 유실 시 자식을 저장하지 않는다");
    assert.equal(tombstone(), false, "원본은 valid_to NULL을 유지한다");
    assert.equal(count, 0);
    assert.ok(skipReasons.includes("anchor_loss"), `기록된 reason: ${skipReasons.join(",")}`);
  });

  it("앵커 유실 시 재시도 backoff를 기록한다", async () => {
    skipReasons.length = 0;
    llmReturn = [
      "A사는 2026-07-15 서면을 제출하여 대리인 지위를 취득했다",
      "내부 검토 결과 인용 가능성은 75~85%로 평가되었다"
    ];
    const { store, pool, backoff } = makeStubs();
    await new ConsolidatorGC(store).splitLongFragments({ pool });

    assert.equal(backoff(), true, "다음 사이클 즉시 재시도를 막아야 한다");
  });

  it("모든 앵커가 보존되면 정상 분할한다", async () => {
    skipReasons.length = 0;
    llmReturn = [
      "A사는 2026-07-15 서면을 제출하여 대리인 지위를 취득했다",
      "내부 검토 결과 인용 가능성은 75~85%로 평가되었다",
      "증거 목록은 총 14건으로 확정되었다"
    ];
    const { store, pool, inserted, tombstone } = makeStubs();
    const count = await new ConsolidatorGC(store).splitLongFragments({ pool });

    assert.equal(inserted.length, 3);
    assert.equal(tombstone(), true, "앵커가 보존되면 원본을 대체한다");
    assert.equal(count, 1);
    assert.equal(skipReasons.length, 0);
  });
});
