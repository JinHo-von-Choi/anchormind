/**
 * Unit tests: splitLongFragments aborts (no child, no tombstone) when the gate
 * yields fewer than minItems clean children — closing the orphan+duplicate hole.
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
    getPrimaryPool       : () => null,
    queryWithAgentVector : async () => ({ rows: [], rowCount: 0 })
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
    /** ConsolidatorGC가 키워드 추출을 위해 write 계층을 로드하므로 필요 */
    buildSearchPath        : () => "agent_memory, public"
  }
});

mock.module("../../lib/memory/embedding/embedding.js", {
  namedExports: { computeContentHash: (text) => `hash-${String(text).length}` }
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

mock.module("../../lib/memory/consolidate/split-metrics.js", {
  namedExports: {
    recordSplitStepFailure: () => {},
    recordSplitSkip       : () => {},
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
        lengthThreshold  : 300,
        batchSize        : 10,
        minItems         : 2,
        maxItems         : 8,
        timeoutMs        : 30_000,
        excludeMetaTopics: [],
        failureBackoffHours: 24
      }
    }
  }
});

const { ConsolidatorGC } = await import("../../lib/memory/consolidate/ConsolidatorGC.js");

function makeStubs() {
  const inserted = [];
  const deleted  = [];
  let   tombstoned = false;
  const store = {
    insertDetailed: async (f) => { inserted.push(f); return { id: f.id, created: true }; },
    delete    : async (id) => { deleted.push(id); return true; },
    createLink: async () => {}
  };
  const pool = {
    query: async (sql) => {
      if (/SELECT id, content/.test(sql)) {
        return { rows: [{ id: "parent-1", content: "z".repeat(400), topic: "infra", type: "fact", importance: 0.9, agent_id: "default", key_id: null }], rowCount: 1 };
      }
      if (/UPDATE .*fragments/.test(sql) && /valid_to/.test(sql)) { tombstoned = true; }
      return { rowCount: 1, rows: [] };
    }
  };
  return { store, pool, inserted, deleted, tombstone: () => tombstoned };
}

describe("splitLongFragments partial-yield safety", () => {
  it("all children rejected ⇒ no insert, original NOT tombstoned", async () => {
    llmReturn = ["짧다", "이 값은 그대로다", "그것은 메타다"]; // all fail gate
    const { store, pool, inserted, tombstone } = makeStubs();
    const count = await new ConsolidatorGC(store).splitLongFragments({ pool });
    assert.equal(inserted.length, 0);
    assert.equal(tombstone(), false, "original must keep valid_to NULL");
    assert.equal(count, 0);
  });

  it("only 1 child passes (< minItems=2) ⇒ no insert, original NOT tombstoned", async () => {
    llmReturn = [
      "Redis는 포트 6379로 동작하는 메모리 기반 저장소다", // pass
      "짧다",                                               // fail
      "이 값은 환경 변수로 주입되어 컨테이너에 전달된다"      // fail (pronoun)
    ];
    const { store, pool, inserted, tombstone } = makeStubs();
    await new ConsolidatorGC(store).splitLongFragments({ pool });
    assert.equal(inserted.length, 0, "Phase-1 gate aborts before any insert");
    assert.equal(tombstone(), false, "original survives intact");
  });
});
