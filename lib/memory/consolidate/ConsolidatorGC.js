/**
 * ConsolidatorGC — 피드백 리포트, stale 파편 수집/정리, 긴 파편 분할, 피드백 기반 보정
 *
 * 작성자: 최진호
 * 작성일: 2026-03-12
 * 수정일: 2026-10-03 (여러 행 갱신과 삭제는 대상 행을 id 순으로 먼저 잠근다)
 */

import { getPrimaryPool, queryWithAgentVector } from "../../tools/db.js";
import { MEMORY_CONFIG } from "../../../config/memory.js";
import { geminiCLIJson, isGeminiCLIAvailable } from "../../gemini.js";
import { logInfo, logWarn } from "../../logger.js";
import {
  FINAL_SPLIT_FAILURES, isAcceptableSplitChild, clampChildImportance, splitLoss,
  hasSubjectAnchor, detectModalityFamilies, findIntroducedModality
} from "./split-gate.js";
import { extractSubjectAnchors } from "./proper-nouns.js";
import { FragmentFactory } from "../write/FragmentFactory.js";
import { resolveSplitChainConfig, provenanceEnabled, REPORT_DIR } from "../../config.js";
import { effectiveTrustTier } from "../provenance.js";
import { recordSplitSkip, recordSplitStepFailure } from "./split-metrics.js";
import { searchEventGcRuns, searchEventGcRows } from "../../metrics.js";
import { SCHEMA, DEINDEX_COLUMNS } from "../schema.js";
import { deindexRows } from "../FragmentIndex.js";
import { keyScopeNullable } from "../keyScope.js";
import { WRITE_ENTRIES, WriteInputError } from "../write/WriteGate.js";
import { EgressSkippedError } from "../../llm/EgressPolicy.js";
import { createServerWriteGate } from "../write/serverWriteGate.js";
import { DELETE_LOCKED_SQL, LOCK_FOR_DELETE, fragmentRowLock } from "../write/rowLock.js";
import { notInTrashSql } from "../TrashSql.js";
import { recordWriteFailure } from "../../tools/lock-retry.js";
import { SymbolicPolicyViolationError } from "../../symbolic/errors.js";
import { reviveAssignments } from "../link/LinkVisibility.js";
import { insertLineage, LINEAGE_RELATIONS } from "../write/Lineage.js";
import { noSlotRowSql } from "../write/Slot.js";
import { closeWithLogSql, currentCycleId, logCreated } from "./ChangeLog.js";
import { queryScoped, ROW_SUBJECT } from "../../tools/row-scope.js";
import { lifecycleGuardSql, partOfGuardSql } from "./RetentionGuard.js";

/** 원문이 그대로면 다시 시도해도 실패하는 사유. 이 사유만 횟수에 따라 대기를 늘린다. */
const REPEATABLE_SPLIT_FAILURES = ["anchor_loss", "low_yield"];

/**
 * slot 파편은 나누지 않는다. slot 값은 대체 판정이 파편 하나를 현재 값으로 보는데, 나누면 자식은 slot 키워드를
 * 잃거나 여러 개가 같은 slot의 열린 값이 된다.
 */
const SPLIT_NO_SLOT = noSlotRowSql("keywords");

/**
 * 피드백 리포트의 판정 이유 분포 표. 해당 판정이 한 건도 없으면 표를 넣지 않는다.
 *
 * @param {string} title 절 제목
 * @param {string} what  세는 판정의 이름
 * @param {number} total
 * @param {Array<[string, number]>} rows
 * @returns {string[]}
 */
function reasonTable(title, what, total, rows) {
  if (total === 0) return [];
  return [
    "", `## ${title}`, "", `${what} 총 ${total}건`, "",
    "| 원인 | 건수 | 비율 |", "|------|------|------|",
    ...rows.map(([label, count]) => `| ${label} | ${count} | ${Math.round((count / total) * 100)}% |`),
    ""
  ];
}

/**
 * 피드백 리포트 도구별 통계 표의 한 줄. 기억이 필요 없던 작업의 피드백(not_needed)은
 * 검색 품질 판정이 아니므로 관련성과 충분성의 분모에서 뺀다. 판정 수가 10건 미만이면 비율 대신 데이터 부족을 경고한다.
 *
 * @param {{tool_name: string, total: number, judged_count?: number, relevant_count: number,
 *          sufficient_count: number, sampled_count: number, voluntary_count: number}} row
 * @returns {string}
 */
function toolStatLine(row) {
  const judged        = row.judged_count ?? row.total;
  const percent       = count => judged > 0 ? Math.round((count / judged) * 100) : 0;
  const relevantPct   = percent(row.relevant_count);
  const sufficientPct = percent(row.sufficient_count);
  const warning       = judged < 10
    ? ["데이터 부족"]
    : [relevantPct < 50 && "관련성 낮음", sufficientPct < 50 && "충분성 낮음"].filter(Boolean);
  return `| ${row.tool_name} | ${row.total} | ${relevantPct}% | ${sufficientPct}% ` +
    `| ${row.sampled_count} | ${row.voluntary_count} | ${warning.length > 0 ? warning.join(", ") : "-"} |`;
}

/** 한 회차에서 예전에 실패한 파편에 주는 몫. 나머지는 실패 기록이 없는 파편의 몫이다. */
const SPLIT_RETRY_SHARE = 0.2;

/**
 * 분할 후보 SELECT 쿼리를 구성한다. split 기원·메타 토픽·backoff 윈도우 내
 * 최근 실패 파편과, 나누면 이름이나 부정을 잃는 파편을 제외한다. 본문을 고치면 실패 기록이 지워져 다시 후보가 된다.
 *
 * retryBackoff가 켜져 있으면 실패 기록이 없는 파편과 예전에 실패한 파편을 정해진 몫으로 고르고, 모자란 쪽은 다른
 * 쪽으로 채운다. 같은 사유로 거듭 실패한 파편은 대기가 backoffHours의 1배, 3배, 7배로 늘어난다.
 *
 * @param {string[]} metaTopics  분할에서 제외할 topic 목록
 * @param {{provenance?: boolean, guard?: string, retryBackoff?: boolean, batchSize?: number}} [options] -
 *   provenance(MEMENTO_PROVENANCE)이면 부모의 trust_tier도 읽는다. 분할 자식은 부모 등급을 키 상한으로 물려받는다.
 *   guard는 자동 정리가 꺼진 범위를 빼는 조건이다(RetentionGuard.lifecycleGuardSql). 분할은 원본을 닫으므로 그
 *   범위는 분할하지 않는다
 * @returns {{sql: string, params: {metaTopics: string[]}}}
 *   파라미터 바인딩 순서: [$1 threshold, $2 batchSize, $3 backoffHours, ($4 metaTopics?)]
 */
export function buildSplitCandidateQuery(metaTopics, { provenance = false, guard = "", retryBackoff = true, batchSize = 10 } = {}) {
  const hasMeta    = Array.isArray(metaTopics) && metaTopics.length > 0;
  const topicGuard = hasMeta ? "          AND topic <> ALL($4::text[])\n" : "";
  const columns    =
    `SELECT id, content, content_hash, topic, type, importance, agent_id, key_id, workspace,\n` +
    `       mention_time, event_time, event_time_end, event_time_precision${provenance ? ", trust_tier" : ""}\n`;
  const wait       = retryBackoff
    ? `make_interval(hours => $3 * CASE WHEN split_failure_reason IN ('${REPEATABLE_SPLIT_FAILURES.join("', '")}')\n` +
      `                 THEN CASE WHEN split_failure_count >= 3 THEN 7 WHEN split_failure_count = 2 THEN 3 ELSE 1 END\n` +
      `                 ELSE 1 END)`
    : "make_interval(hours => $3)";
  const eligible   =
    `         FROM ${SCHEMA}.fragments\n` +
    `        WHERE length(content) > $1\n` +
    `          AND valid_to IS NULL\n` +
    `          AND is_anchor = FALSE\n` +
    `          AND (source IS NULL OR source NOT LIKE 'split:%')\n` +
    `          AND ${SPLIT_NO_SLOT}\n` +
    `          AND (split_attempt_failed_at IS NULL\n` +
    `               OR split_attempt_failed_at < NOW() - ${wait})\n` +
    `          AND (split_failure_reason IS NULL OR split_failure_reason NOT IN ('${FINAL_SPLIT_FAILURES.join("', '")}'))\n` +
    topicGuard +
    (guard ? `         ${guard.trim()}\n` : "");
  const outParams  = { metaTopics: hasMeta ? metaTopics : [] };
  if (!retryBackoff) {
    return { sql: `${columns}${eligible}        ORDER BY length(content) DESC\n        LIMIT $2`, params: outParams };
  }

  const retryQuota = Math.floor(batchSize * SPLIT_RETRY_SHARE);
  const sql        =
    `WITH untried AS MATERIALIZED (\n` +
    `  SELECT id, length(content) AS len\n` +
    eligible +
    `          AND split_attempt_failed_at IS NULL\n` +
    `        ORDER BY length(content) DESC, id LIMIT $2::int\n` +
    `), retried AS MATERIALIZED (\n` +
    `  SELECT id, length(content) AS len, split_attempt_failed_at AS failed_at\n` +
    eligible +
    `          AND split_attempt_failed_at IS NOT NULL\n` +
    `        ORDER BY split_attempt_failed_at, length(content) DESC, id LIMIT $2::int\n` +
    `), ranked AS (\n` +
    `  SELECT id, TRUE AS untried, ROW_NUMBER() OVER (ORDER BY len DESC, id) AS rn FROM untried\n` +
    `  UNION ALL\n` +
    `  SELECT id, FALSE, ROW_NUMBER() OVER (ORDER BY failed_at, len DESC, id) FROM retried\n` +
    `), picked AS (\n` +
    `  SELECT id AS pick_id, ROW_NUMBER() OVER (\n` +
    `           ORDER BY (rn <= CASE WHEN untried THEN $2::int - ${retryQuota} ELSE ${retryQuota} END) DESC, untried DESC, rn) AS pick_order\n` +
    `    FROM ranked\n` +
    `)\n` +
    columns +
    `         FROM ${SCHEMA}.fragments\n` +
    `         JOIN picked ON pick_id = id\n` +
    `        WHERE pick_order <= $2::int\n` +
    `        ORDER BY pick_order`;
  return { sql, params: outParams };
}

export class ConsolidatorGC {
  /**
   * @param {import("../write/FragmentStore.js").FragmentStore} store
   * @param {Object} [deps]
   * @param {() => import("../write/WriteGate.js").WriteGate} [deps.writeGate] - 분할 자식 쓰기의 의미 쓰기 관문 공급자
   */
  constructor(store, { writeGate = createServerWriteGate } = {}) {
    this.store      = store;
    this._writeGate = writeGate;
    /** split 자식 키워드 추출용. 정상 저장 경로(FragmentFactory)와 동일 규칙을 쓴다. */
    this.factory = new FragmentFactory();
  }

  /**
   * 피드백 리포트 생성
   *
   * tool_feedback + task_feedback 데이터를 집계하여
   * 도구별 관련성/충분성 비율, 주요 개선 제안을 산출한다.
   * 최소 피드백 10건 이상인 도구만 통계 표시.
   *
   * @returns {Promise<boolean>} 리포트 생성 여부
   */
  async generateFeedbackReport() {
    const pool = getPrimaryPool();
    if (!pool) return false;

    try {
      const { redisClient } = await import("../../redis.js");
      const LAST_REPORT_KEY = "frag:feedback_report_at";

      let lastReportAt = null;
      try {
        if (redisClient && redisClient.status === "ready") {
          lastReportAt = await redisClient.get(LAST_REPORT_KEY);
        }
      } catch (err) { logWarn(`[ConsolidatorGC] Redis lastReportAt read failed: ${err.message}`); }

      const params     = [];
      let dateFilter   = "";
      if (lastReportAt) {
        params.push(lastReportAt);
        dateFilter     = `AND created_at > $1`;
      }

      const toolStats  = await this._collectToolFeedbackStats(pool, dateFilter, params);

      const totalFeedbacks = toolStats.rows.reduce((sum, r) => sum + r.total, 0);
      if (totalFeedbacks === 0) return false;

      const suggestions = await this._collectFeedbackSuggestions(pool, dateFilter, params);

      const taskStats = await this._collectTaskStats(pool, dateFilter, params);

      const now        = new Date().toISOString().split("T")[0];
      const reportFrom = lastReportAt ? lastReportAt.split("T")[0] : "전체";
      const lines      = [];

      lines.push("# 도구 유용성 피드백 리포트");
      lines.push("");
      lines.push(`생성일: ${now}`);
      lines.push(`기간: ${reportFrom} ~ ${now}`);
      lines.push(`전체 피드백 수: ${totalFeedbacks}건`);
      lines.push("");

      lines.push("## 도구별 통계");
      lines.push("");
      lines.push("| 도구 | 피드백 수 | 관련성 | 충분성 | 샘플링 | 자발적 | 경고 |");
      lines.push("|------|-----------|--------|--------|--------|--------|------|");

      for (const row of toolStats.rows) lines.push(toolStatLine(row));

      const sumBy = field => toolStats.rows.reduce((sum, r) => sum + (Number(r[field]) || 0), 0);
      lines.push(...reasonTable("무관 판정 원인 분포", "무관 판정", sumBy("irrelevant_count"), [
        ["저장된 적 없음 (not_stored)",       sumBy("reason_not_stored")],
        ["저장됐으나 미검색 (search_miss)",   sumBy("reason_search_miss")],
        ["타 스코프 유입 (scope_leak)",       sumBy("reason_scope_leak")],
        ["주제 불일치 (topic_mismatch)",      sumBy("reason_topic_mismatch")],
        ["기억 불필요 (not_needed)",          sumBy("reason_not_needed")],
        ["그 외 (other)",                     sumBy("reason_other")],
        ["미보고",                            sumBy("reason_unreported")]
      ]));
      lines.push(...reasonTable("불충분 판정 원인 분포", "관련은 있었지만 충분하지 않은 판정", sumBy("insufficient_count"), [
        ["필요한 내용 없음 (missing_detail)", sumBy("short_missing_detail")],
        ["지금과 다름 (outdated)",            sumBy("short_outdated")],
        ["본문 잘림 (truncated)",             sumBy("short_truncated")],
        ["일부만 나옴 (too_few)",             sumBy("short_too_few")],
        ["그 외 (other)",                     sumBy("short_other")],
        ["미보고",                            sumBy("short_unreported")]
      ]));

      if (suggestions.rows.length > 0) {
        lines.push("");
        lines.push("## 주요 개선 제안");
        lines.push("");

        const grouped = {};
        for (const s of suggestions.rows) {
          if (!grouped[s.tool_name]) grouped[s.tool_name] = [];
          grouped[s.tool_name].push(s.suggestion);
        }

        for (const [tool, sugs] of Object.entries(grouped)) {
          lines.push(`### ${tool}`);
          for (const sug of sugs.slice(0, 5)) {
            lines.push(`- ${sug}`);
          }
          lines.push("");
        }
      }

      const ts = taskStats.rows[0];
      if (ts && ts.total_sessions > 0) {
        const successRate  = Math.round((ts.success_count / ts.total_sessions) * 100);
        const unreported   = Number(ts.outcome_unreported) || 0;
        const reported     = ts.total_sessions - unreported;

        lines.push("## 작업 레벨 통계");
        lines.push("");
        lines.push(`| 지표 | 값 |`);
        lines.push(`|------|-----|`);
        lines.push(`| 평가된 세션 수 | ${ts.total_sessions} |`);
        lines.push(`| 성공 비율 | ${successRate}% |`);
        lines.push(`| outcome 보고 세션 수 | ${reported} |`);
        lines.push(`| 사용자 확인(human) 세션 수 | ${Number(ts.evaluator_human) || 0} |`);
        lines.push(`| 미충족 요구사항이 있는 세션 수 | ${Number(ts.unmet_sessions) || 0} |`);
        lines.push("");

        lines.push("### outcome 분포");
        lines.push("");
        lines.push(`| outcome | 건수 |`);
        lines.push(`|---------|------|`);
        lines.push(`| completed | ${Number(ts.outcome_completed) || 0} |`);
        lines.push(`| partial | ${Number(ts.outcome_partial) || 0} |`);
        lines.push(`| blocked | ${Number(ts.outcome_blocked) || 0} |`);
        lines.push(`| abandoned | ${Number(ts.outcome_abandoned) || 0} |`);
        lines.push(`| unknown | ${Number(ts.outcome_unknown) || 0} |`);
        lines.push(`| 미보고 | ${unreported} |`);
        lines.push("");

        if (unreported > 0) {
          const unreportedPct = Math.round((unreported / ts.total_sessions) * 100);
          lines.push(`경고: ${unreported}건(${unreportedPct}%)이 outcome을 보고하지 않았다. ` +
                     `성공률은 보고된 세션만 반영하지 못하므로 과대 해석에 주의한다.`);
          lines.push("");
        }

        if (successRate === 100 && unreported > reported) {
          lines.push("주의: 성공 비율이 100%인데 미보고 세션이 보고 세션보다 많다. " +
                     "자기보고 편향 가능성이 있으므로 evaluator=automatic 또는 human 판정으로 교차 검증할 것.");
          lines.push("");
        }
      }

      const fs   = await import("fs");
      const path = await import("path");

      const reportsDir  = path.default.resolve(REPORT_DIR);
      const reportPath  = path.default.join(reportsDir, "tool-feedback-report.md");

      await fs.promises.mkdir(reportsDir, { recursive: true });
      await fs.promises.writeFile(reportPath, lines.join("\n"), "utf-8");

      logInfo(`[ConsolidatorGC] Feedback report generated: ${reportPath}`);

      try {
        if (redisClient && redisClient.status === "ready") {
          await redisClient.set(LAST_REPORT_KEY, new Date().toISOString());
        }
      } catch (err) { logWarn(`[ConsolidatorGC] Redis lastReportAt write failed: ${err.message}`); }

      return true;
    } catch (err) {
      logWarn(`[ConsolidatorGC] Feedback report generation failed: ${err.message}`);
      return false;
    }
  }

  /** 도구별 피드백 통계(관련성/충분성/트리거유형/무관 판정 원인) 수집 */
  async _collectToolFeedbackStats(pool, dateFilter, params) {
    return pool.query(
      `SELECT
         tool_name,
         count(*)::int                                       AS total,
         count(*) FILTER (WHERE irrelevance_reason IS DISTINCT FROM 'not_needed')::int AS judged_count,
         count(*) FILTER (WHERE relevant  = true)::int       AS relevant_count,
         count(*) FILTER (WHERE sufficient = true AND irrelevance_reason IS DISTINCT FROM 'not_needed')::int AS sufficient_count,
         count(*) FILTER (WHERE trigger_type = 'sampled')::int  AS sampled_count,
         count(*) FILTER (WHERE trigger_type = 'voluntary')::int AS voluntary_count,
         count(*) FILTER (WHERE relevant = false)::int          AS irrelevant_count,
         count(*) FILTER (WHERE irrelevance_reason = 'not_stored')::int     AS reason_not_stored,
         count(*) FILTER (WHERE irrelevance_reason = 'search_miss')::int    AS reason_search_miss,
         count(*) FILTER (WHERE irrelevance_reason = 'scope_leak')::int     AS reason_scope_leak,
         count(*) FILTER (WHERE irrelevance_reason = 'topic_mismatch')::int AS reason_topic_mismatch,
         count(*) FILTER (WHERE irrelevance_reason = 'not_needed')::int     AS reason_not_needed,
         count(*) FILTER (WHERE irrelevance_reason = 'other')::int          AS reason_other,
         count(*) FILTER (WHERE relevant = false AND irrelevance_reason IS NULL)::int AS reason_unreported,
         count(*) FILTER (WHERE relevant = true AND sufficient = false)::int     AS insufficient_count,
         count(*) FILTER (WHERE insufficiency_reason = 'missing_detail')::int    AS short_missing_detail,
         count(*) FILTER (WHERE insufficiency_reason = 'outdated')::int          AS short_outdated,
         count(*) FILTER (WHERE insufficiency_reason = 'truncated')::int         AS short_truncated,
         count(*) FILTER (WHERE insufficiency_reason = 'too_few')::int           AS short_too_few,
         count(*) FILTER (WHERE insufficiency_reason = 'other')::int             AS short_other,
         count(*) FILTER (WHERE relevant = true AND sufficient = false AND insufficiency_reason IS NULL)::int AS short_unreported
       FROM ${SCHEMA}.tool_feedback
       WHERE 1=1 ${dateFilter}
       GROUP BY tool_name
       ORDER BY total DESC`,
      params
    );
  }

  /** 개선 제안 텍스트가 있는 최근 피드백 50건 수집 */
  async _collectFeedbackSuggestions(pool, dateFilter, params) {
    return pool.query(
      `SELECT tool_name, suggestion
       FROM ${SCHEMA}.tool_feedback
       WHERE suggestion IS NOT NULL AND suggestion != ''
       ${dateFilter}
       ORDER BY created_at DESC
       LIMIT 50`,
      params
    );
  }

  /** 작업 레벨(task_feedback) 성공률 및 outcome 분포 통계 수집 */
  async _collectTaskStats(pool, dateFilter, params) {
    return pool.query(
      `SELECT
         count(*)::int                                           AS total_sessions,
         count(*) FILTER (WHERE overall_success = true)::int     AS success_count,
         count(*) FILTER (WHERE outcome = 'completed')::int      AS outcome_completed,
         count(*) FILTER (WHERE outcome = 'partial')::int        AS outcome_partial,
         count(*) FILTER (WHERE outcome = 'blocked')::int        AS outcome_blocked,
         count(*) FILTER (WHERE outcome = 'abandoned')::int      AS outcome_abandoned,
         count(*) FILTER (WHERE outcome = 'unknown')::int        AS outcome_unknown,
         count(*) FILTER (WHERE outcome IS NULL)::int            AS outcome_unreported,
         count(*) FILTER (WHERE evaluator = 'human')::int        AS evaluator_human,
         count(*) FILTER (WHERE unmet_requirements IS NOT NULL
                            AND array_length(unmet_requirements, 1) > 0)::int AS unmet_sessions
       FROM ${SCHEMA}.task_feedback
       WHERE 1=1 ${dateFilter}`,
      params
    );
  }

  /**
   * 검증 주기 초과 파편 목록 반환
   *
   * @returns {Promise<Array>} stale fragment 요약 목록
   */
  async collectStaleFragments() {
    const pool = getPrimaryPool();
    if (!pool) return [];

    const result = await queryScoped(pool,
      `SELECT id, content, type, verified_at,
              EXTRACT(DAY FROM NOW() - verified_at)::int AS days_since_verification
       FROM ${SCHEMA}.fragments
       WHERE (type = 'procedure' AND verified_at < NOW() - INTERVAL '30 days')
          OR (type = 'fact'      AND verified_at < NOW() - INTERVAL '60 days')
          OR (type = 'decision'  AND verified_at < NOW() - INTERVAL '90 days')
          OR (type NOT IN ('procedure', 'fact', 'decision') AND verified_at < NOW() - INTERVAL '60 days')
       ORDER BY days_since_verification DESC
       LIMIT 20`, undefined, ROW_SUBJECT.SYSTEM
    );

    return result.rows.map(r => ({
      id                    : r.id,
      content               : r.content.substring(0, 80) + (r.content.length > 80 ? "..." : ""),
      type                  : r.type,
      verified_at           : r.verified_at,
      days_since_verification: r.days_since_verification
    }));
  }

  /**
   * session_reflect 토픽의 오래되고 낮은 importance 파편을 정리한다.
   *
   * @returns {Promise<number>} 삭제된 행 수
   */
  async purgeStaleReflections() {
    const policy   = MEMORY_CONFIG.reflectionPolicy || {};
    const maxDays  = Number(policy.maxAgeDays) || 30;
    const maxImp   = Number(policy.maxImportance) || 0.3;
    const keepN    = Number(policy.keepPerType) || 5;
    const maxDel   = Number(policy.maxDeletePerCycle) || 30;

    const guard   = await lifecycleGuardSql("f");
    const lockSql = `WITH ranked AS (
         SELECT id,
                ROW_NUMBER() OVER (PARTITION BY type ORDER BY importance DESC, created_at DESC) AS rn
         FROM ${SCHEMA}.fragments
         WHERE topic = 'session_reflect'
       )
       SELECT id FROM ${SCHEMA}.fragments
       WHERE id IN (
         SELECT r.id FROM ranked r
         JOIN ${SCHEMA}.fragments f ON f.id = r.id
         WHERE r.rn > $1
           AND f.importance < $2
           AND f.created_at < NOW() - make_interval(days => $3)
           AND f.is_anchor = FALSE
           AND f.ttl_tier != 'permanent'
           AND ${notInTrashSql("f")}${guard}
         LIMIT $4
       )
       ORDER BY id
       ${LOCK_FOR_DELETE}`;
    const result = await queryWithAgentVector("system",
      `${DELETE_LOCKED_SQL} RETURNING ${DEINDEX_COLUMNS}`,
      [],
      { lock: { operation: "gc_delete", sql: lockSql, params: [keepN, maxImp, maxDays, maxDel] } }
    );

    /** 다른 파편의 linked_to, 사례 요약·묶음 요약 사본, 모순 해소 기록, 색인을 forget과 같은 규칙으로 정리한다.
     *  쓰기 계층은 쓸 때 가져온다(FragmentGC와 같은 이유). */
    const { cleanupDeletedRows } = await import("../write/DeleteCleanup.js");
    await cleanupDeletedRows(result.rows, "system");
    if (result.rowCount > 0) {
      logInfo(`[ConsolidatorGC] Purged ${result.rowCount} stale session_reflect fragments`);
    }
    return result.rowCount;
  }

  /**
   * 긴 파편을 Gemini CLI로 원자 파편들로 분할
   *
   * @returns {Promise<number>} 분할 처리된 원본 파편 수
   */
  async splitLongFragments({ pool: injectedPool } = {}) {
    if (!await isGeminiCLIAvailable()) return 0;

    const pool = injectedPool ?? getPrimaryPool();
    if (!pool)  return 0;

    const cfg        = MEMORY_CONFIG.fragmentSplit || {};
    const candidates = await this._querySplitCandidates(pool, cfg);

    if (candidates.rows.length === 0) return 0;

    const { randomUUID } = await import("crypto");
    let splitCount = 0;

    for (const frag of candidates.rows) {
      const committed = await this._processFragmentSplit(frag, pool, cfg, randomUUID);
      if (committed) splitCount++;
    }

    return splitCount;
  }

  /**
   * 분할 후보 파편 조회
   *
   * @param {import("pg").Pool}  pool
   * @param {Object}             cfg  - MEMORY_CONFIG.fragmentSplit
   * @returns {Promise<import("pg").QueryResult>}
   */
  async _querySplitCandidates(pool, cfg) {
    const threshold    = cfg.lengthThreshold    ?? 300;
    const batchSize    = cfg.batchSize          ?? 10;
    const metaTopics   = cfg.excludeMetaTopics  ?? [];
    const backoffHours = cfg.failureBackoffHours ?? 24;

    const guard = await lifecycleGuardSql(`${SCHEMA}.fragments`);
    const { sql, params } = buildSplitCandidateQuery(metaTopics, {
      provenance: provenanceEnabled(), guard, retryBackoff: cfg.retryBackoff !== false, batchSize
    });
    const queryArgs = params.metaTopics.length > 0
      ? [threshold, batchSize, backoffHours, params.metaTopics]
      : [threshold, batchSize, backoffHours];

    return queryScoped(pool, sql, queryArgs, ROW_SUBJECT.SYSTEM);
  }

  /**
   * 단일 파편의 분할 처리 (LLM 호출 → gate → commit).
   *
   * two-phase gate-then-commit 의미를 보존한다:
   *   Phase 1: 게이트 통과 항목만 accepted 배열에 수집 (DB 접촉 없음).
   *   Phase 2: minItems 이상일 때만 INSERT 커밋. 부족 시 rolled back 후 backoff 기록.
   *
   * @param {Object}   frag       - 분할 대상 파편 row
   * @param {Object}   pool       - pg Pool
   * @param {Object}   cfg        - MEMORY_CONFIG.fragmentSplit
   * @param {Function} randomUUID - crypto.randomUUID 함수
   * @returns {Promise<boolean>} 분할 커밋 성공 여부
   */
  async _processFragmentSplit(frag, pool, cfg, randomUUID) {
    const minItems     = cfg.minItems  ?? 2;
    const maxItems     = cfg.maxItems  ?? 8;
    const timeoutMs    = cfg.timeoutMs ?? 40_000;
    const splitProviders = resolveSplitChainConfig();

    try {
      /** System prompt — 외부 LLM이 JSON 배열만 출력하도록 엄격히 지시 */
      const systemPrompt =
        "You are a JSON array generator for text splitting. " +
        "Your ONLY output MUST be a valid JSON array of strings. " +
        "Do NOT include markdown fences, explanations, reasoning, preambles, or ANY other text. " +
        "Output must be directly parseable by JSON.parse(). " +
        "Format: [\"sentence1\",\"sentence2\",\"sentence3\"]";

      /** User prompt — 한국어 규칙 + few-shot 예시 */
      const userPrompt =
        `다음 텍스트를 ${minItems}~${maxItems}개의 원자적 사실로 분리하라.\n` +
        `각 항목은 1~2문장의 독립적으로 이해 가능한 단일 사실이어야 한다.\n` +
        `원문 정보를 손실 없이 유지한다.\n\n` +
        `예시:\n` +
        `입력: "Redis는 포트 6379로 동작하고 메모리 기반 key-value 저장소이며 TTL 만료 정책을 지원한다"\n` +
        `출력: ["Redis는 포트 6379로 동작한다","Redis는 메모리 기반 key-value 저장소다","Redis는 TTL 만료 정책을 지원한다"]\n\n` +
        `이제 다음을 분리하라:\n` +
        `입력: "${frag.content.replace(/"/g, '\\"')}"\n` +
        `출력:`;

      const items = await geminiCLIJson(userPrompt, {
        timeoutMs,
        systemPrompt,
        egress: { stage: "split", keyId: frag.key_id ?? null, workspace: frag.workspace ?? null },
        ...(splitProviders ? { providers: splitProviders } : {})
      });

      /** 기록하지 않으면 다음 주기에 같은 파편을 다시 LLM에 보낸다. */
      if (!Array.isArray(items)) {
        await this._recordSplitOutcome(pool, frag, "llm_error",
          `split skipped for ${frag.id}: LLM response is not an array`);
        return false;
      }
      if (items.length < minItems) {
        await this._recordSplitOutcome(pool, frag, "low_yield",
          `split skipped for ${frag.id}: LLM returned ${items.length} item(s) (< ${minItems})`);
        return false;
      }

      const agentId = frag.agent_id || "default";
      const keyId   = frag.key_id   ?? null;

      /** 부모의 주체·양상 프로파일. 게이트가 꺼져 있으면 판정을 건너뛰도록 중립값을 쓴다. */
      const subjectAnchors = cfg.requireSubjectAnchor === false
        ? []
        : await extractSubjectAnchors(frag.content, { maxAnchors: cfg.subjectAnchorMax ?? 12 });
      const parentModality = cfg.rejectIntroducedModality === false
        ? null
        : detectModalityFamilies(frag.content);

      /** Phase 1: 품질 판정과 의미 쓰기 관문을 DB 접촉 없이 거친다. */
      const accepted = await this._gateSplitWrites(
        this._gateSplitChildren(items, frag, maxItems, { subjectAnchors, parentModality }),
        frag, agentId, keyId, randomUUID
      );

      /** Partial-yield guard: fewer than minItems clean children ⇒ abort this
       *  fragment entirely. No child insert, no tombstone — original stays as-is
       *  for a future cycle (backoff prevents an infinite retry loop). */
      if (accepted.length < minItems) {
        await this._recordSplitOutcome(pool, frag, "low_yield",
          `split skipped for ${frag.id}: only ${accepted.length} clean child(ren) (< ${minItems})`);
        return false;
      }

      /** 나눈 기억이 원문의 이름, 수치, 부정을 잃었으면 원문을 대체하지 않는다. 자식은 아직 저장 전이라 되돌릴 것이 없다. */
      const loss = splitLoss(frag.content, accepted.map(a => a.text));
      if (loss) {
        await this._recordSplitOutcome(pool, frag, loss.reason, `split skipped for ${frag.id}: ${loss.reason} (${loss.detail})`);
        return false;
      }

      /** Phase 2 — commit accepted children. */
      return await this._commitSplit(pool, frag, accepted, minItems, agentId, keyId);

    } catch (err) {
      const reason = err instanceof EgressSkippedError ? "egress_skipped"
                   : /no LLM provider available/.test(err.message) ? "provider_error" : "llm_error";
      await this._recordSplitOutcome(pool, frag, reason,
        `splitLongFragments failed for ${frag.id} (${reason}): ${err.message}`);
      return false;
    }
  }

  /**
   * 분할 후보 각각에 품질 게이트(적합성 판정 + 주체·양상 검사 + importance clamp)를 적용한다.
   *
   * @param {Array}    items
   * @param {Object}   frag
   * @param {number}   maxItems
   * @param {{subjectAnchors?: string[], parentModality?: string[]|null}} [profile]
   *   부모 원문에서 산출한 주어 앵커와 양상 패밀리. parentModality가 null이면 양상 검사를 건너뛴다.
   */
  _gateSplitChildren(items, frag, maxItems, { subjectAnchors = [], parentModality = null } = {}) {
    const accepted = [];
    for (const item of items.slice(0, maxItems)) {
      const text = typeof item === "string" ? item.trim() : String(item).trim();
      if (!isAcceptableSplitChild(text, frag.type)) continue;

      /** 주체 유실 — 부모가 말하던 대상이 자식에서 사라지면 사실이 떠돌게 된다. */
      if (!hasSubjectAnchor(text, subjectAnchors)) {
        recordSplitSkip("subject_loss");
        continue;
      }

      /** 양상 표류 — 단정문이 예정·추측·의무로 재작성된 자식은 원문에 없던 주장이다. */
      if (parentModality !== null && findIntroducedModality(text, parentModality).length > 0) {
        recordSplitSkip("modality_drift");
        continue;
      }

      const childImportance = clampChildImportance(frag.importance, frag.type);
      if (childImportance === null) continue;

      accepted.push({ text, childImportance });
    }
    return accepted;
  }

  /**
   * 품질 판정을 통과한 분할 자식을 의미 쓰기 관문(정규화, 마스킹, 길이 상한, 정책, workspace 허가)에
   * 통과시켜 기록할 파편을 만든다. 부모의 키와 workspace로 판정하고, 관문이 받아들이지 않은 자식은
   * 건너뛴다. 키워드는 마스킹을 거친 본문에서 추출한다.
   *
   * @param {Array<{text: string, childImportance: number}>} children
   * @returns {Promise<Array<{text: string, childImportance: number, draft: Object}>>}
   */
  async _gateSplitWrites(children, frag, agentId, keyId, randomUUID) {
    const gate     = this._writeGate();
    const accepted = [];
    for (const child of children) {
      try {
        const { draft } = await gate.check({
          entry : WRITE_ENTRIES.CONSOLIDATE_SPLIT,
          op    : "create",
          fields: { content: child.text, topic: frag.topic, type: frag.type },
          /** 자식 등급은 부모 등급을 넘지 않는다(NULL 부모는 2). */
          ctx   : { keyId, agentId, provenance: { trustCap: effectiveTrustTier(frag.trust_tier) } },
          build : (input) => ({
            id        : randomUUID(),
            content   : input.content,
            topic     : frag.topic,
            type      : frag.type,
            importance: child.childImportance,
            keywords  : this.factory.extractKeywords(input.content),
            source    : `split:${frag.id}`,
            linked_to : [],
            ttl_tier  : "warm",
            is_anchor : false,
            agent_id  : agentId,
            key_id    : keyId,
            workspace : frag.workspace ?? null,
            /** 자식은 부모의 세계 시각을 물려받는다(같은 발화에서 나온 조각이다). */
            mention_time        : frag.mention_time ?? null,
            event_time          : frag.event_time ?? null,
            event_time_end      : frag.event_time_end ?? null,
            event_time_precision: frag.event_time_precision ?? null
          })
        });
        accepted.push({ ...child, text: draft.content, draft });
      } catch (err) {
        if (!(err instanceof WriteInputError || err instanceof SymbolicPolicyViolationError)) throw err;
        recordSplitSkip("write_gate");
      }
    }
    return accepted;
  }

  /**
   * 게이트를 통과한 후보를 INSERT하고, 링크 생성 및 부모 tombstone까지 커밋한다.
   * 삽입 결과가 minItems 미만이면 삽입분을 롤백하고 실패를 기록한다.
   */
  async _commitSplit(pool, frag, accepted, minItems, agentId, keyId) {
    /**
     * 같은 본문의 파편이 이미 있으면 insertDetailed는 새 행을 만들지 않고 기존 행 id를 created=false로 돌려준다.
     * 그 행은 이 분할의 자식이 아니므로 자식 목록에 넣지 않는다. 넣으면 롤백이 기존 파편을 지우고, 성공하면
     * 기존 파편이 이 원본의 계보와 part_of 링크를 얻는다.
     */
    const newIds = [];
    const texts  = [];
    for (const { draft, text } of accepted) {
      const inserted = await this.store.insertDetailed(draft);
      if (!inserted?.created) continue;
      newIds.push(inserted.id);
      texts.push(text);
    }

    /** Insert-level failure (DB rejected some rows) can still drop us below
     *  minItems. Roll back the partial inserts and leave the original intact. */
    if (newIds.length < minItems) {
      await this._rollbackSplitChildren(frag, newIds, agentId, keyId);
      await this._recordSplitOutcome(pool, frag, "insert_shortfall",
        `split rolled back for ${frag.id}: ${newIds.length} inserted (< ${minItems})`);
      return false;
    }

    /** 저장되지 않은 조각에만 있던 이름은 나눈 기억에서 사라진다. 실제로 저장된 조각으로 다시 확인한다. */
    const loss = newIds.length < accepted.length ? splitLoss(frag.content, texts) : null;
    if (loss) {
      await this._rollbackSplitChildren(frag, newIds, agentId, keyId);
      await this._recordSplitOutcome(pool, frag, loss.reason, `split rolled back for ${frag.id}: ${loss.reason} (${loss.detail})`);
      return false;
    }

    /**
     * 계보는 원본 철회를 자식에 전파하는 유일한 근거이고, 변경 기록은 주기를 되돌리는 근거다. 둘 중 하나라도 기록하지
     * 못하면 분할을 되돌린다(lib/memory/write/Lineage.js, ChangeLog.js).
     */
    try {
      const query = (sql, params) => pool.query(sql, params);
      await insertLineage(query, newIds.map(childId => ({
        childId, parentId: frag.id, relation: LINEAGE_RELATIONS.SPLIT, parentContentHash: frag.content_hash ?? null
      })));
      await logCreated(query, newIds, "split_long_fragments", frag.id);
    } catch (err) {
      await this._rollbackSplitChildren(frag, newIds, agentId, keyId);
      await this._recordSplitOutcome(pool, frag, "lineage_failed",
        `split rolled back for ${frag.id}: lineage insert failed: ${err.message}`);
      return false;
    }

    for (let i = 1; i < newIds.length; i++) {
      await this.store.createLink(newIds[i - 1], newIds[i], "related", agentId)
        .catch(err => this._recordSplitStepFailure("link_related", frag.id, newIds[i], err));
    }

    for (const childId of newIds) {
      await this.store.createLink(childId, frag.id, "part_of", agentId)
        .catch(err => this._recordSplitStepFailure("link_part_of", frag.id, childId, err));
    }

    /**
     * 후보를 고른 뒤 원본이 slot을 얻었거나 이미 닫혔으면 닫지 않는다. 그때는 자식을 지워 원본을 그대로 둔다.
     */
    const closed = await queryScoped(pool,
      closeWithLogSql({
        setExtra: ", importance = GREATEST(0.2, importance * 0.3), ttl_tier = 'cold'",
        returning: DEINDEX_COLUMNS,
        guard    : `AND ${noSlotRowSql("f.keywords")}`
      }),
      [[frag.id], currentCycleId(), "split_long_fragments", [null]],
      ROW_SUBJECT.SYSTEM
    );
    if (closed.rowCount === 0) {
      await this._rollbackSplitChildren(frag, newIds, agentId, keyId);
      await this._recordSplitOutcome(pool, frag, "source_changed",
        `split rolled back for ${frag.id}: source is closed or became a slot value`);
      return false;
    }
    deindexRows(closed.rows);

    logInfo(`[ConsolidatorGC] Split fragment ${frag.id} → ${newIds.length} atomic fragments`);
    return true;
  }

  /** 분할을 되돌릴 때 이미 넣은 자식을 지운다. 지우지 못한 자식은 단계 실패로 남긴다. */
  async _rollbackSplitChildren(frag, childIds, agentId, keyId) {
    for (const childId of childIds) {
      await this.store.delete(childId, agentId, keyId)
        .catch(err => this._recordSplitStepFailure("rollback_delete", frag.id, childId, err));
    }
  }

  /**
   * 분할 커밋 단계의 실패를 지표와 경고 로그로 남긴다. 부모와 자식 id를 함께 적어
   * 남은 자식이나 빠진 링크를 나중에 찾을 수 있게 한다.
   */
  _recordSplitStepFailure(step, parentId, childId, err) {
    recordSplitStepFailure(step);
    logWarn(`[ConsolidatorGC] split ${step} failed: parent=${parentId} child=${childId}: ${err?.message ?? err}`);
  }

  /** 분할 실패 시각, 사유, 같은 사유로 이어진 횟수를 기록하고 메트릭 카운트와 경고 로그를 남긴다. */
  async _recordSplitOutcome(pool, frag, reason, message) {
    await queryScoped(pool,
      `UPDATE ${SCHEMA}.fragments
          SET split_attempt_failed_at = NOW(),
              split_failure_count = CASE WHEN split_failure_reason = $2 THEN LEAST(split_failure_count + 1, 100) ELSE 1 END,
              split_failure_reason = $2
        WHERE id = $1`,
      [frag.id, reason], ROW_SUBJECT.SYSTEM
    ).catch(err => this._recordSplitStepFailure("outcome_record", frag.id, null, err));
    recordSplitSkip(reason);
    logWarn(`[ConsolidatorGC] ${message}`);
  }

  /**
   * 접근 0건 + 90일 경과 파편의 importance를 0.5배로 내린다(하한 0.05).
   *
   * 피드백은 importance를 바꾸지 않는다. tool_feedback은 지목한 파편의 EMA를 즉시 바꾸고 판정을
   * tool_feedback_fragments에 남긴다(MemoryRecaller.toolFeedback). Redis가 준비되지 않으면 이 단계를 건너뛴다.
   *
   * @returns {Promise<number>} 업데이트된 파편 수
   */
  async calibrateByFeedback() {
    const pool = getPrimaryPool();
    if (!pool) return 0;

    let redisClient;
    try {
      const redis = await import("../../redis.js");
      redisClient = redis.redisClient;
    // Redis 모듈을 불러올 수 없으면 이 단계를 건너뛴다
    } catch { return 0; }

    if (!redisClient || redisClient.status !== "ready") return 0;

    let updated = 0;

    /** 피드백 0건 + access_count 0 + 90일 경과 파편 하향 */
    try {
      const staleResult = await queryWithAgentVector("system", `
        UPDATE ${SCHEMA}.fragments
        SET importance = GREATEST(0.05, importance * 0.5)
        WHERE id = ANY($1::text[])
        RETURNING id
      `, [], { lock: fragmentRowLock("stale_importance", `is_anchor = false
          AND valid_to IS NULL
          AND access_count = 0
          AND created_at < NOW() - INTERVAL '90 days'
          AND importance <> 0.05::real`) });
      updated += (staleResult.rows?.length || 0);
    } catch (err) {
      recordWriteFailure("stale_importance", "[ConsolidatorGC] stale importance update failed", err);
    }

    return updated;
  }

  /**
   * 오래된 저-importance 파편을 topic 기반 KNN 그룹으로 압축
   *
   * 대상: accessed_at < COMPRESS_AGE_DAYS, importance < 0.5,
   *       is_anchor IS NOT TRUE, valid_to IS NULL, embedding IS NOT NULL
   *
   * 그룹은 topic, key_id, workspace 가 모두 같은 파편끼리만 만든다.
   * 그룹 내 importance 최고 파편을 유지하고 나머지에 valid_to 설정.
   * 제거 대상에서 유지 파편으로 superseded_by 링크 생성, access_count 합산.
   *
   * @returns {Promise<number>} 압축된 파편 수
   */
  async compressOldFragments() {
    const pool = getPrimaryPool();
    if (!pool) return 0;

    const cfg      = MEMORY_CONFIG.compress || {};
    const ageDays  = cfg.ageDays  || 30;
    const minGroup = cfg.minGroup || 3;

    const candidates = await this._queryCompressCandidates(ageDays);
    if (candidates.rows.length === 0) return 0;

    const groups         = await this._buildCompressionGroups(candidates.rows, ageDays, minGroup);
    const compressedCount = await this._commitCompressionGroups(groups);

    if (compressedCount > 0) {
      logInfo(`[ConsolidatorGC] Compressed ${compressedCount} old fragments`);
    }

    return compressedCount;
  }

  /**
   * 압축 대상 파편 조회
   *
   * @param {number} ageDays - accessed_at 기준 최소 경과 일수
   * @returns {Promise<import("pg").QueryResult>}
   */
  async _queryCompressCandidates(ageDays) {
    /** 압축은 묶음의 나머지 파편을 닫으므로 자동 정리가 꺼진 범위와 보호 중인 part_of 묶음은 후보에서 뺀다. */
    const guard = (await lifecycleGuardSql(`${SCHEMA}.fragments`)) + partOfGuardSql(`${SCHEMA}.fragments`);
    return queryWithAgentVector("system",
      `SELECT id, topic, importance, access_count, embedding, key_id, workspace
       FROM ${SCHEMA}.fragments
       WHERE accessed_at < NOW() - make_interval(days => $1)
         AND importance < 0.5
         AND is_anchor IS NOT TRUE
         AND valid_to IS NULL
         AND embedding IS NOT NULL${guard}
       ORDER BY topic, importance DESC`,
      [ageDays]
    );
  }

  /**
   * 후보 파편 rows를 topic별로 그룹핑하고 KNN으로 압축 그룹을 형성한다.
   *
   * @param {Array}  rows     - _queryCompressCandidates 반환 rows
   * @param {number} ageDays  - KNN 이웃 조회 시 age 조건
   * @param {number} minGroup - 그룹 최소 크기
   * @returns {Promise<Array<Array>>} 압축 그룹 배열 (각 그룹은 파편 row 배열)
   */
  async _buildCompressionGroups(rows, ageDays, minGroup) {
    /** topic별 그룹핑 */
    const topicMap = new Map();
    for (const row of rows) {
      if (!row.topic) continue;
      const groupKey = JSON.stringify([row.topic, row.key_id ?? null, row.workspace ?? null]);
      if (!topicMap.has(groupKey)) topicMap.set(groupKey, []);
      topicMap.get(groupKey).push(row);
    }

    const allGroups  = [];

    for (const [, frags] of topicMap) {
      if (frags.length < minGroup) continue;
      const topic = frags[0].topic;

      /** KNN 그룹 형성: 각 파편에서 cos >= 0.80인 이웃 찾기 (배치 병렬화). 이웃도 압축으로 닫히므로 보호 중인
       *  part_of 묶음의 조각은 이웃에서 뺀다. 범위(key_id, workspace)는 기준 파편과 같아 보존 모드 조건은 이미 같다. */
      const assigned   = new Set();
      const groupGuard = partOfGuardSql(`${SCHEMA}.fragments`);
      const BATCH_SIZE = 20;

      for (let i = 0; i < frags.length; i += BATCH_SIZE) {
        const batch           = frags.slice(i, i + BATCH_SIZE);
        const unassignedBatch = batch.filter(f => !assigned.has(f.id));
        if (unassignedBatch.length === 0) continue;

        const neighborResults = await Promise.all(
          unassignedBatch.map(frag => {
            /** 이웃도 기준 파편과 같은 key_id·workspace 안에서만 찾는다 */
            const knnParams    = [frag.embedding, topic, frag.id, ageDays, frag.workspace ?? null];
            const knnKeyClause = keyScopeNullable(knnParams, "key_id", frag.key_id ?? null);
            return queryWithAgentVector("system",
              `SELECT id, importance, access_count,
                      1 - (embedding <=> $1) AS cosine_similarity
               FROM ${SCHEMA}.fragments
               WHERE topic = $2
                 AND id != $3
                 AND embedding IS NOT NULL
                 AND valid_to IS NULL
                 AND accessed_at < NOW() - make_interval(days => $4)
                 AND importance < 0.5
                 AND is_anchor IS NOT TRUE
                 AND workspace IS NOT DISTINCT FROM $5
                 ${knnKeyClause}${groupGuard}
               ORDER BY embedding <=> $1
               LIMIT 10`,
              knnParams
            ).catch(() => ({ rows: [] }));
          })
        );

        for (let j = 0; j < unassignedBatch.length; j++) {
          const frag      = unassignedBatch[j];
          const knnResult = neighborResults[j];
          if (assigned.has(frag.id)) continue;

          const group = [frag];
          assigned.add(frag.id);

          for (const neighbor of knnResult.rows) {
            if (assigned.has(neighbor.id)) continue;
            const cos = parseFloat(neighbor.cosine_similarity);
            if (cos < 0.80) break;
            if (group.length >= 10) break;
            group.push(neighbor);
            assigned.add(neighbor.id);
          }

          if (group.length >= minGroup) {
            allGroups.push(group);
          }
        }
      }
    }

    return allGroups;
  }

  /**
   * 압축 그룹을 DB에 커밋한다.
   *
   * 각 그룹의 importance 최고 파편을 유지(keeper)하고 나머지에 valid_to 설정 후
   * superseded_by 링크 생성 및 access_count 합산.
   *
   * @param {Array<Array>} groups - _buildCompressionGroups 반환값
   * @returns {Promise<number>} 압축된(soft-deleted) 파편 수
   */
  async _commitCompressionGroups(groups) {
    let compressedCount = 0;

    for (const group of groups) {
      group.sort((a, b) => parseFloat(b.importance) - parseFloat(a.importance));
      const keeper      = group[0];
      const others      = group.slice(1);
      let totalAccess   = parseInt(keeper.access_count) || 0;

      for (const old of others) {
        /** soft delete. 다른 경로가 먼저 닫은 파편은 합산과 집계에서 뺀다. */
        const closed = await queryWithAgentVector("system",
          closeWithLogSql({ returning: DEINDEX_COLUMNS }),
          [[old.id], currentCycleId(), "compress_old_fragments", [keeper.id]], "write"
        );
        if (closed.rowCount === 0) continue;
        await deindexRows(closed.rows);
        totalAccess += parseInt(old.access_count) || 0;

        /** 폐기 출처 링크 (제거 대상 -> 승계자) */
        await queryWithAgentVector("system",
          `INSERT INTO ${SCHEMA}.fragment_links (from_id, to_id, relation_type, weight, producer)
           VALUES ($1, $2, 'superseded_by', 1, 'consolidation')
           ON CONFLICT (from_id, to_id) DO UPDATE SET relation_type = 'superseded_by'${reviveAssignments()}`,
          [old.id, keeper.id], "write"
        ).catch(err => logWarn(`[ConsolidatorGC] compress link failed ${old.id}->${keeper.id}: ${err.message}`));

        compressedCount++;
      }

      /** access_count 합산 */
      await queryWithAgentVector("system",
        `UPDATE ${SCHEMA}.fragments SET access_count = $1 WHERE id = $2`,
        [totalAccess, keeper.id], "write"
      );
    }

    return compressedCount;
  }

  /**
   * search_events 30일 초과 레코드 정리
   * @returns {Promise<number>} 삭제된 행 수
   */
  async _gcSearchEvents() {
    const pool = getPrimaryPool();
    if (!pool) return 0;

    try {
      const result = await pool.query(
        `DELETE FROM ${SCHEMA}.search_events
         WHERE created_at < NOW() - INTERVAL '30 days'`
      );
      const removed = result.rowCount || 0;
      searchEventGcRuns.inc({ outcome: "success" });
      searchEventGcRows.inc(removed);
      return removed;
    } catch (err) {
      searchEventGcRuns.inc({ outcome: "failure" });
      logWarn(`[ConsolidatorGC] search_events GC failed: ${err.message}`);
      return 0;
    }
  }
}
