/**
 * CLI: benchmark - 회상 품질 오프라인 정량 평가
 *
 * 작성자: 최진호
 * 작성일: 2026-08-28
 *
 * 골드셋 (저장문, 질의) 쌍을 격리 스코프에 적재하고 질의를 실행해
 * Recall@k / MRR / 지연을 산출한다. 실행이 끝나면 적재분을 회수한다.
 */

import { readFile, writeFile } from "node:fs/promises";
import { MemoryManager }       from "../memory/MemoryManager.js";
import { shutdownPool }        from "../tools/db.js";
import { RecallBenchmark, validateGoldset, compareToBaseline, embeddingMismatch } from "../memory/signals/RecallBenchmark.js";
import { ActionBenchmark, validateActionGoldset } from "../memory/signals/ActionBenchmark.js";
import { parseJsonl }                             from "../memory/signals/RecallEvalSet.js";
import { resolveFormat, renderTable, renderJson } from "./_format.js";
import { EMBEDDING_PROVIDER, EMBEDDING_MODEL, EMBEDDING_DIMENSIONS, DB_HOST, DB_PORT, DB_NAME } from "../config.js";
import { ignoreError } from "../ignored-errors.js";

const DEFAULT_GOLDSET = "tests/fixtures/recall-goldset.jsonl";
/** 저장 시각을 흩는 기본 일수. 모두 방금 저장한 상태로 재면 최근성이 정답을 언제나 올려 주어 순위 결함이 드러나지 않는다. */
const DEFAULT_AGE_SPREAD_DAYS = 365;
const ACTION_GOLDSET  = "tests/fixtures/action-goldset.jsonl";

export const usage = [
  "Usage: memento-mcp benchmark [options]",
  "",
  "Measure recall quality against a goldset of (stored text, paraphrased query) pairs.",
  "",
  "Options:",
  `  --goldset <path>       Goldset JSONL path (default: ${DEFAULT_GOLDSET})`,
  "  --baseline <path>      Compare against a saved baseline JSON and report regressions",
  "  --save-baseline <path> Write the resulting metrics to a baseline JSON file",
  "  --limit <n>            Evaluate only the first n goldset entries",
  "  --repeat <n>           Evaluate n times on one seeding and report the median (default: 1)",
  "  --synthetic            Generate synthetic reverse queries for the seeded fragments before evaluating",
  "  --page-size <n>        Max fragments per recall call (default: 10)",
  "  --token-budget <n>     Token budget per recall call (default: 4000; the recall tool itself defaults to 1000)",
  "  --no-seed              Skip seeding (evaluate against an already seeded scope)",
  "  --no-cleanup           Keep seeded fragments after the run (for debugging)",
  "  --agent-id <id>        Isolation agent id (default: benchmark-harness)",
  "  --key-scope <mode>     isolated (default) measures against the seeded set only;",
  "                         corpus competes against production fragments and is not reproducible",
  "  --workspace <name>     Isolation workspace (default: __benchmark__)",
  "  --age-spread <days>    Spread seeded mention times over the past <days> days so recency does not favor the goldset",
  `                         (default: ${DEFAULT_AGE_SPREAD_DAYS}; 0 stores everything as of now)`,
  "                         (entries with mention_days_ago keep their own time)",
  "  --isolation-probe      Also store every goldset text under a second harness key with the same workspace name",
  "                         and count results from that key (must be 0; a nonzero count fails --baseline)",
  "  --mode action          Action benchmark: after a tool argument is updated several times, fill it from",
  "                         the top recall result and count latest (correct), older (stale) or missing values,",
  "                         with returned tokens and latency, for slot and plain recall",
  `                         (default goldset: ${ACTION_GOLDSET}). No reader model is called`,
  "  --format table|json    Output format (default: table if TTY, json otherwise)",
  "  --json                 Shorthand for --format json",
  "",
  "Examples:",
  "  memento-mcp benchmark",
  "  memento-mcp benchmark --limit 20 --json",
  "  memento-mcp benchmark --goldset tests/fixtures/recall-goldset-heldout.jsonl",
  "  memento-mcp benchmark --save-baseline scripts/baseline-recall.json",
  "  memento-mcp benchmark --baseline scripts/baseline-recall.json",
  "  memento-mcp benchmark --goldset tests/fixtures/recall-goldset-temporal.jsonl --isolation-probe",
].join("\n");

/**
 * JSONL 파일을 읽어 골드셋 배열로 파싱한다.
 *
 * @param {string} path
 * @returns {Promise<Object[]>}
 */
async function loadGoldset(path) {
  return parseJsonl(await readFile(path, "utf-8"), `골드셋 ${path}`);
}

/**
 * 비율 값을 백분율 문자열로 만든다.
 *
 * @param {number|null} value
 * @returns {string}
 */
function pct(value) {
  return typeof value === "number" ? `${(value * 100).toFixed(1)}%` : "--";
}

/**
 * 기준선과 현재 실행의 임베딩 모델이 다르면 경고를 stderr로 낸다.
 *
 * @param {Object} baselineRaw 읽어 들인 기준선 JSON
 * @param {{model: string, dimensions: number}} embeddingInfo
 */
function warnEmbeddingMismatch(baselineRaw, embeddingInfo) {
  const mismatch = embeddingMismatch(baselineRaw.embedding, embeddingInfo);
  if (mismatch) console.error(`[benchmark] ${mismatch}`);
}

/**
 * 기준선과 현재 실행의 저장 시각 조건이 다르면 경고를 stderr로 낸다. 조건이 다르면 최근성의 몫이 달라 수치를 비교할 수 없다.
 *
 * @param {Object} baselineRaw 읽어 들인 기준선 JSON
 * @param {number} current 현재 실행의 --age-spread 일수
 */
function warnAgeSpreadMismatch(baselineRaw, current) {
  const before = baselineRaw.age_spread_days ?? 0;
  if (before !== current) console.error(`[benchmark] 기준선은 --age-spread ${before}로 잰 값이고 이번 실행은 ${current}이다. 같은 조건으로 다시 잰다.`);
}

/**
 * 실행이 붙을 데이터베이스를 알리는 한 줄. 연결 풀과 같은 설정에서 읽고
 * 사용자와 비밀번호는 담지 않는다.
 *
 * @returns {string}
 */
export function dbTargetLine() {
  return `[benchmark] 대상 DB: host=${DB_HOST || "(미지정)"} port=${DB_PORT} database=${DB_NAME || "(미지정)"}`;
}

/**
 * 기준선 저장을 거부해야 하면 사유를 돌려준다. 임베딩된 파편이 없는 실행은
 * 임베딩 모델 표기와 수치가 맞지 않으므로 저장하지 않는다. 적재를 건너뛴(--no-seed)
 * 실행은 파편을 임베딩하지 않으므로 그 사실을 사유에 밝힌다.
 *
 * @param {Object} report
 * @param {{seed?: boolean}} [run] seed=false 는 --no-seed 로 실행했다는 뜻
 * @returns {string|null}
 */
export function baselineRefusal(report, { seed = true } = {}) {
  if (report?.embedding?.embedded > 0) return null;
  if (!seed) {
    return "--no-seed 실행은 파편을 적재하지도 임베딩하지도 않으므로 --save-baseline으로 저장할 수 없다. " +
           "--no-seed 없이 EMBEDDING_ENABLED=true와 임베딩 모델을 지정해 다시 실행한다.";
  }
  return "임베딩된 파편이 0건인 실행은 --save-baseline으로 저장하지 않는다. " +
         "EMBEDDING_ENABLED=true와 임베딩 모델을 지정해 다시 실행한다.";
}

/**
 * 기준선 파일을 쓴다.
 *
 * @param {Object} report
 * @param {{path: string, goldsetPath: string, embeddingInfo: Object, seed: boolean}} target
 * @returns {Promise<void>}
 */
async function saveBaseline(report, { path, goldsetPath, embeddingInfo, seed }) {
  const refusal = baselineRefusal(report, { seed });
  if (refusal) throw new Error(refusal);
  await writeFile(path, JSON.stringify({
    generated_at: report.generated_at,
    goldset     : goldsetPath,
    goldset_size: report.goldset_size,
    embedding   : embeddingInfo,
    age_spread_days: report.age_spread_days,
    metrics     : report.metrics,
  }, null, 2) + "\n", "utf-8");
}

/**
 * 지표 묶음을 사람이 읽는 형태로 출력한다.
 *
 * @param {Object} report
 */
function printReport(report) {
  const m = report.metrics;

  console.log(`Goldset: ${report.goldset_size} entries, seeded ${report.seeded}, embedded ${report.embedding.embedded} (pending ${report.embedding.pending})`);
  if (report.synthetic) {
    console.log(`Synthetic: ${report.synthetic.generated} queries for ${report.synthetic.processed} fragments`);
  }
  if (report.settle) {
    console.log(`Settle:  ${report.settle.links} links after ${report.settle.waitedMs}ms${report.settle.stable ? "" : " (not stable, timed out)"}`);
  }
  console.log("");
  console.log(`Recall@1  ${pct(m.offline_recall_at_1)}`);
  console.log(`Recall@5  ${pct(m.offline_recall_at_5)}`);
  console.log(`Recall@10 ${pct(m.offline_recall_at_10)}`);
  console.log(`MRR       ${typeof m.offline_mrr === "number" ? m.offline_mrr.toFixed(4) : "--"}`);
  const stages = m.miss_stages ?? {};
  console.log(`Misses    ${m.misses} (not a candidate ${stages.candidate ?? 0}, ranked too low ${stages.ranking ?? 0}, cut by token budget ${stages.budget ?? 0})`);
  if (m.multi_evidence) console.log(`All evidence in top 10  ${pct(m.multi_evidence.all_recall_at_10)} of ${m.multi_evidence.cases} questions with several answers (average share found ${pct(m.multi_evidence.found_share)})`);
  if (m.answered_as_partial) console.log(`Answer in top 5 reported as partial  ${m.answered_as_partial.partial} of ${m.answered_as_partial.cases}`);
  if (m.unanswerable) console.log(`Unanswerable reported as supported  ${m.unanswerable.supported} of ${m.unanswerable.cases}`);
  console.log(`Latency   p50 ${m.latency_ms.p50 ?? "--"}ms, p95 ${m.latency_ms.p95 ?? "--"}ms, max ${m.latency_ms.max ?? "--"}ms`);
  if (m.spread) {
    console.log(`Spread    recall@5 ${pct(m.spread.recall_at_5_min)} ~ ${pct(m.spread.recall_at_5_max)} over ${m.spread.runs} runs (median reported)`);
  }
  if (m.isolation) {
    console.log(`Isolation ${m.isolation.violations} violations over ${m.isolation.probes} probe fragments under another key`);
  }
  console.log("");

  const rows = Object.entries(m.by_query_class).map(([cls, v]) => ({
    query_class: cls,
    cases      : v.cases,
    "recall@1" : pct(v.offline_recall_at_1),
    "recall@5" : pct(v.offline_recall_at_5),
    "recall@10": pct(v.offline_recall_at_10),
    mrr        : typeof v.offline_mrr === "number" ? v.offline_mrr.toFixed(4) : "--",
  }));

  console.log(renderTable(rows, ["query_class", "cases", "recall@1", "recall@5", "recall@10", "mrr"]));

  const misses = report.rows.filter(r => r.rank === null && r.answerable !== false);
  if (misses.length > 0) {
    console.log("");
    console.log(`Missed (${misses.length}):`);
    for (const miss of misses.slice(0, 20)) {
      console.log(`  ${miss.id} [${miss.queryClass}] ${miss.query}`);
    }
    if (misses.length > 20) console.log(`  ... ${misses.length - 20} more`);
  }
}

function comparisonExitCode(comparison) {
  if (comparison?.comparable === false) return 1;
  return comparison?.regressed ? 2 : 0;
}

function printComparison(comparison) {
  console.log("");
  if (comparison.comparable === false) {
    console.log(`Comparison unavailable: ${comparison.reasons.join("; ")}`);
  } else if (comparison.regressed) {
    console.log(`Regression detected (${comparison.reasons.length}):`);
    for (const reason of comparison.reasons) console.log(`  - ${reason}`);
  } else {
    console.log("No regression against baseline.");
  }
}

/** 숫자 인자. 없거나 숫자가 아니면 fallback */
function parseIntArg(value, fallback = 0) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

/** 인자를 RecallBenchmark 설정으로 옮긴다. 주지 않은 값은 undefined로 두어 RecallBenchmark의 기본값을 쓴다. */
function runnerOptions(args) {
  return {
    agentId       : args["agent-id"]     || undefined,
    workspace     : args.workspace       || undefined,
    pageSize      : args["page-size"]    ? parseInt(args["page-size"], 10) : undefined,
    tokenBudget   : args["token-budget"] ? parseInt(args["token-budget"], 10) : undefined,
    keyId         : args["key-scope"] === "corpus" ? null : undefined,
    ageSpreadDays : parseIntArg(args["age-spread"], DEFAULT_AGE_SPREAD_DAYS),
    isolationProbe: args["isolation-probe"] === true,
  };
}

export default async function benchmark(args) {
  return args.mode === "action" ? actionBenchmark(args) : recallBenchmark(args);
}

/**
 * 회상 품질 평가(기본 방식).
 *
 * @param {Object} args
 */
async function recallBenchmark(args) {
  const goldsetPath = args.goldset || DEFAULT_GOLDSET;

  let goldset;
  try {
    goldset = await loadGoldset(goldsetPath);
  } catch (err) {
    console.error(`[benchmark] ${err.message}`);
    process.exit(1);
  }

  const errors = validateGoldset(goldset);
  if (errors.length > 0) {
    console.error(`[benchmark] 골드셋 검증 실패 (${errors.length}건):`);
    for (const e of errors.slice(0, 10)) console.error(`  - ${e}`);
    process.exit(1);
  }

  if (args.limit) {
    const n = parseInt(args.limit, 10);
    if (Number.isFinite(n) && n > 0) goldset = goldset.slice(0, n);
  }

  const manager = MemoryManager.create();
  const runner  = new RecallBenchmark(manager, runnerOptions(args));

  const isJson = resolveFormat(args) === "json";
  let   report;
  let   exitCode = 0;

  try {
    console.error(dbTargetLine());
    report = await runner.run(goldset, {
      seed      : args.seed    !== false,
      cleanup   : args.cleanup !== false,
      repeat    : args.repeat ? parseInt(args.repeat, 10) : 1,
      synthetic : args.synthetic === true,
      onProgress: ({ stage, total, round, of }) => {
        if (isJson) return;
        const suffix = round ? ` ${round}/${of}` : (total !== undefined ? ` (${total})` : "");
        console.error(`[benchmark] ${stage}${suffix}`);
      },
    });

    const embeddingInfo = {
      provider  : EMBEDDING_PROVIDER,
      model     : EMBEDDING_MODEL,
      dimensions: EMBEDDING_DIMENSIONS
    };

    if (args["save-baseline"]) {
      await saveBaseline(report, { path: args["save-baseline"], goldsetPath, embeddingInfo, seed: args.seed !== false });
      if (!isJson) console.error(`[benchmark] baseline 저장: ${args["save-baseline"]}`);
    }

    let comparison = null;
    if (args.baseline) {
      const baselineRaw = JSON.parse(await readFile(args.baseline, "utf-8"));
      warnEmbeddingMismatch(baselineRaw, embeddingInfo);
      warnAgeSpreadMismatch(baselineRaw, report.age_spread_days);
      comparison = compareToBaseline(baselineRaw.metrics ?? baselineRaw, report.metrics);
      exitCode = comparisonExitCode(comparison);
    }

    if (isJson) {
      console.log(renderJson({ ...report, comparison }));
    } else {
      printReport(report);
      if (comparison) printComparison(comparison);
    }
  } catch (err) {
    console.error(`[benchmark] ${err.message}`);
    exitCode = 1;
  } finally {
    // 종료·정리 단계의 실패라 결과에 영향이 없다
    shutdownPool().catch(ignoreError("cli.pool_shutdown"));
    setTimeout(() => process.exit(exitCode), 500);
  }
}

/**
 * 행동 골드셋을 읽고 검사한다. 실패하면 종료 코드 1로 끝낸다.
 *
 * @param {string} goldsetPath
 * @param {number|null} limit
 * @returns {Promise<Object[]>}
 */
async function loadActionGoldset(goldsetPath, limit) {
  let goldset;
  try {
    goldset = await loadGoldset(goldsetPath);
  } catch (err) {
    console.error(`[benchmark] ${err.message}`);
    process.exit(1);
  }
  const errors = validateActionGoldset(goldset);
  if (errors.length > 0) {
    console.error(`[benchmark] 행동 골드셋 검증 실패 (${errors.length}건):`);
    for (const e of errors.slice(0, 10)) console.error(`  - ${e}`);
    process.exit(1);
  }
  return limit ? goldset.slice(0, limit) : goldset;
}

/**
 * 행동 기반 평가 결과 표.
 *
 * @param {{arms: Object}} report
 */
function printActionReport(report) {
  const fixed = (v) => (v === null ? "--" : v.toFixed(0));
  const rows  = Object.entries(report.arms).map(([arm, m]) => ({
    arm, n: m.n, correct: m.correct, stale: m.stale, miss: m.miss,
    accuracy: pct(m.accuracy), stale_rate: pct(m.staleRate),
    tokens_mean: fixed(m.tokensMean), p50_ms: fixed(m.latencyP50Ms), p95_ms: fixed(m.latencyP95Ms)
  }));
  console.log(renderTable(rows, ["arm", "n", "correct", "stale", "miss", "accuracy", "stale_rate", "tokens_mean", "p50_ms", "p95_ms"]));
}

/**
 * 행동 기반 평가(--mode action). 방식별 정답, 이전 값, 미발견 건수와 반환 토큰, 지연을 낸다.
 *
 * @param {Object} args
 */
async function actionBenchmark(args) {
  const goldsetPath = args.goldset || ACTION_GOLDSET;
  const goldset     = await loadActionGoldset(goldsetPath, parseIntArg(args.limit));

  const manager = MemoryManager.create();
  const runner  = new ActionBenchmark(manager, {
    agentId  : args["agent-id"] || undefined,
    workspace: args.workspace   || undefined,
    pageSize : parseIntArg(args["page-size"])
  });
  let exitCode = 0;
  try {
    console.error(dbTargetLine());
    const report = await runner.run(goldset);
    if (resolveFormat(args) === "json") console.log(renderJson({ goldset: goldsetPath, entries: goldset.length, ...report }));
    else printActionReport(report);
  } catch (err) {
    console.error(`[benchmark] ${err.message}`);
    exitCode = 1;
  } finally {
    shutdownPool().catch(err => console.error(`[benchmark] pool shutdown failed: ${err.message}`));
    setTimeout(() => process.exit(exitCode), 500);
  }
}
