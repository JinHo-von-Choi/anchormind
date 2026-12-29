/**
 * Unit tests: splitLongFragments gates children + clamps importance + uses split chain.
 */
import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";

const llmCalls = [];
mock.module("../../lib/gemini.js", {
  namedExports: {
    isGeminiCLIAvailable: async () => true,
    geminiCLIJson       : async (_p, opts) => {
      llmCalls.push(opts);
      return [
        "Redis는 포트 6379로 동작하는 메모리 기반 저장소다",   // accept
        "Redis는 TTL 만료 정책으로 오래된 키를 자동 삭제한다", // accept (2번째 clean child)
        "짧다",                                                  // reject (<20)
        "이 값은 환경 변수로 주입되어 컨테이너에 전달된다",        // reject (pronoun)
        "TTL 만료 정책을 候補 지원하여 오래된 키를 제거한다"        // reject (CJK)
      ];
    }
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
    resolveSplitChainConfig: () => [{ provider: "xai" }],
    ALLOW_LEGACY_UNBOUND_AGENT_SCOPE: false,
    reservedAgentIdsMode: () => "warn",
    LLM_PRIMARY            : "gemini-cli",
    LLM_FALLBACKS          : [],
    /** ConsolidatorGC가 키워드 추출을 위해 write 계층을 로드하므로 필요 */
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
  const links    = [];
  const store = {
    insertDetailed: async (f) => { inserted.push(f); return { id: f.id, created: true }; },
    createLink: async (a, b, rel) => { links.push([a, b, rel]); }
  };
  const pool = {
    query: async (sql) => {
      if (/SELECT id, content/.test(sql)) {
        return { rows: [{
          id: "parent-1",
          content: "x".repeat(400),
          topic: "infra", type: "fact", importance: 0.9,
          agent_id: "default", key_id: null
        }], rowCount: 1 };
      }
      return { rowCount: 1, rows: [] };
    }
  };
  return { store, pool, inserted, links };
}

describe("splitLongFragments quality gate", () => {
  it("inserts only accepted children with clamped importance", async () => {
    llmCalls.length = 0;
    const { store, pool, inserted } = makeStubs();
    const c = new ConsolidatorGC(store);
    await c.splitLongFragments({ pool });

    assert.equal(inserted.length, 2, "only the two clean children survive the gate");
    assert.equal(inserted[0].content, "Redis는 포트 6379로 동작하는 메모리 기반 저장소다");
    assert.equal(inserted[0].importance, 0.63); // 0.9*0.7
  });

  it("passes the split chain through options.providers", async () => {
    llmCalls.length = 0;
    const { store, pool } = makeStubs();
    const c = new ConsolidatorGC(store);
    await c.splitLongFragments({ pool });
    assert.deepEqual(llmCalls[0].providers, [{ provider: "xai" }]);
  });

  it("tombstones the original with an importance floor of 0.2 (not 0.3x)", async () => {
    const { store } = makeStubs();
    let tombstoneSql = null;
    const pool = {
      query: async (sql, _params) => {
        if (/SELECT id, content/.test(sql)) {
          return { rows: [{ id: "parent-1", content: "y".repeat(400), topic: "infra", type: "fact", importance: 0.9, agent_id: "default", key_id: null }], rowCount: 1 };
        }
        if (/UPDATE .*fragments/.test(sql)) { tombstoneSql = sql; }
        return { rowCount: 1, rows: [] };
      }
    };
    const c = new ConsolidatorGC(store);
    await c.splitLongFragments({ pool });
    assert.match(tombstoneSql, /GREATEST\(0\.2,/);
    assert.match(tombstoneSql, /ttl_tier\s*=\s*'cold'/);
  });

  it("원본을 닫지 못하면(그사이 닫혔거나 slot을 얻음) 자식을 지우고 분할을 세지 않는다", async () => {
    const { store, inserted } = makeStubs();
    const deleted = [];
    store.delete  = async (id) => { deleted.push(id); return true; };
    const pool = {
      query: async (sql) => {
        if (/SELECT id, content/.test(sql)) {
          return { rows: [{ id: "parent-1", content: "x".repeat(400), topic: "infra", type: "fact", importance: 0.9, agent_id: "default", key_id: null }], rowCount: 1 };
        }
        if (/WITH target AS/.test(sql)) return { rowCount: 0, rows: [] };
        return { rowCount: 1, rows: [] };
      }
    };
    const count = await new ConsolidatorGC(store).splitLongFragments({ pool });
    assert.equal(count, 0);
    assert.deepEqual(deleted, inserted.map(f => f.id));
  });
});
