/**
 * ReflectProcessor -- reflect() 로직 전담 모듈
 *
 * 작성자: 최진호
 * 작성일: 2026-04-05
 * 수정일: 2026-09-29 (재시도 가능한 저장 실패가 난 그룹의 Working Memory는 남김)
 * 수정일: 2026-10-20 (lessons: 상황 단서가 붙은 교훈을 procedure 파편과 cue 역질의 행으로 저장)
 * 수정일: 2026-10-22 (교훈 cue 등록을 응답 뒤로, 느린 reflect의 단계별 소요 시간 로그)
 *
 * MemoryManager.reflect() 220줄 본문을 추출.
 * summary / decisions / errors_resolved / new_procedures / open_questions를
 * 파편으로 변환·저장하고, episode 생성 및 Working Memory 정리를 수행한다.
 *
 * 변경:
 *   기존: 5개 카테고리를 카테고리별 _insertAll로 직렬 await
 *         (_insertAll은 store.insert + index.index를 행마다 Promise.allSettled)
 *   변경: 5개 카테고리를 단일 validFragments[] 배열로 합쳐
 *         batchRememberProcessor.process()에 일괄 위임.
 *         각 항목에 _category 메타를 부여해 결과를 카테고리별로 재집계하여
 *         기존 breakdown shape(summary/decisions/errors/procedures/questions) 보존.
 *
 * 그룹 루프 변경:
 *   sessionId가 있으면 SessionLinker.consolidateSessionFragments가 반환하는
 *   workspace→case_id→topic 그룹 배열을 기준으로 그룹마다 카테고리 파편과
 *   episode를 각각 생성한다. 호출자가 명시한 summary/decisions/... params는
 *   호출자 자신의 workspace와 일치하는 그룹(primary)에만 채워지며, 다른
 *   workspace의 그룹은 세션 종합 내용을 그대로 사용한다. 파편의 workspace는
 *   그룹의 workspace를 따르고, 그룹에 workspace가 없을 때만 params.workspace,
 *   키의 default_workspace 순으로 채운다.
 */

import { MEMORY_CONFIG }                       from "../../../config/memory.js";
import { pushToQueuePriority }                 from "../../redis.js";
import { embeddingJob } from "../embedding/embedding-job.js";
import { enqueueSyntheticQuery }               from "../embedding/SyntheticQueryGenerator.js";
import { logWarn, logInfo }                    from "../../logger.js";
import { MorphemeIndex }                       from "../embedding/MorphemeIndex.js";
import { linkEpisodeMilestone }                from "./EpisodeContinuityService.js";
import { getPrimaryPool, queryWithAgentVector } from "../../tools/db.js";
import { SCHEMA } from "../schema.js";
import { WriteGate, WRITE_ENTRIES, WriteInputError, rejectsOverflow } from "../write/WriteGate.js";
import { maskSensitiveText, splitSentences } from "../write/FragmentFactory.js";
import { MAX_FRAGMENT_LENGTH, MAX_EPISODE_FRAGMENT_LENGTH } from "../contentGuard.js";
import { insertLineage, knownParents, LINEAGE_RELATIONS } from "../write/Lineage.js";
import { SymbolicPolicyViolationError }      from "../../symbolic/errors.js";
import { provenanceContext }                 from "../provenance.js";
import { normalizeLessons, lessonContextSummary, LESSON_CONFIDENCE, registerLessonCues } from "../write/LessonCue.js";
import { normalizeLessonsApplied, recordLessonOutcomes } from "../signals/LessonOutcomes.js";
import { recordUseEvents, USE_KINDS }        from "../signals/UseEvents.js";
import { randomUUID }                        from "node:crypto";
import { ignoreError } from "../../ignored-errors.js";
import { attachQuotaNearLimit } from "../read/quotaQueries.js";

const morphemeIndex = new MorphemeIndex();

/** 저장 결과에 상한 임박 값(quotaNearLimit)이 있으면 ctx에 남긴다. 뒤에 저장한 쪽이 앞의 값을 덮는다. */
function noteQuotaNear(ctx, result) {
  if (result?.quota) ctx.quotaNear = result.quota;
}

const REFLECT_ITEM_MIN_LEN     = 20;
const REFLECT_ITEM_MIN_LEN_KOR = 10;
const META_PREFIXES = ["이것", "그것", "위", "이번", "해당", "재작성을 통해"];
const HAS_KOREAN    = /[가-힣ㄱ-ㅎㅏ-ㅣ]/;

/**
 * reflect 배열 항목이 단독 파편으로 저장할 가치가 있는지 판정한다.
 * 한글 포함 항목은 길이 10자 이상, 비한글(영문 등)은 20자 이상이어야 통과.
 * 대명사/메타 표현으로 시작하는 항목은 길이와 무관하게 차단.
 * @param {string} item
 * @returns {boolean}
 */
export function isSelfContainedReflectItem(item) {
  if (!item || typeof item !== "string") return false;
  const t      = item.trim();
  const minLen = HAS_KOREAN.test(t) ? REFLECT_ITEM_MIN_LEN_KOR : REFLECT_ITEM_MIN_LEN;
  if (t.length < minLen) return false;
  return !META_PREFIXES.some(p => t.startsWith(p));
}

const TASK_OUTCOMES        = ["completed", "partial", "blocked", "abandoned", "unknown"];
const TASK_EVALUATORS      = ["agent", "automatic", "human"];
const EVIDENCE_MAX_LEN     = 1000;
const UNMET_MAX_ITEMS      = 20;
const UNMET_ITEM_MAX_LEN   = 200;

/**
 * reflect의 task_effectiveness를 task_feedback 컬럼 형태로 정규화한다.
 *
 * outcome이 허용 목록 밖이면 추정하지 않고 null로 떨어뜨린다(자기보고 편향 차단).
 * evaluator는 outcome이 있을 때에만 기본값 "agent"를 부여하여, 판정이 없는 행에
 * 평가 주체만 남는 상태를 만들지 않는다.
 *
 * @param {Object} [effectiveness] reflect params.task_effectiveness
 * @returns {{ outcome: string|null, evaluator: string|null, evidence: string|null,
 *             unmetRequirements: string[], overallSuccess: boolean }}
 */
export function normalizeTaskEffectiveness(effectiveness) {
  const src = effectiveness && typeof effectiveness === "object" ? effectiveness : {};

  const outcome = TASK_OUTCOMES.includes(src.outcome) ? src.outcome : null;

  let evaluator = null;
  if (outcome !== null) {
    evaluator = TASK_EVALUATORS.includes(src.evaluator) ? src.evaluator : "agent";
  }

  let evidence = null;
  if (typeof src.evidence === "string") {
    const trimmed = src.evidence.trim();
    if (trimmed.length > 0) evidence = trimmed.substring(0, EVIDENCE_MAX_LEN);
  }

  const unmetRequirements = Array.isArray(src.unmet_requirements)
    ? src.unmet_requirements
        .filter(item => typeof item === "string" && item.trim().length > 0)
        .slice(0, UNMET_MAX_ITEMS)
        .map(item => item.trim().substring(0, UNMET_ITEM_MAX_LEN))
    : [];

  let overallSuccess;
  if (typeof src.overall_success === "boolean") {
    overallSuccess = src.overall_success;
  } else if (outcome !== null) {
    overallSuccess = outcome === "completed";
  } else {
    overallSuccess = false;
  }

  return { outcome, evaluator, evidence, unmetRequirements, overallSuccess };
}

/**
 * reflect 입력 범주별 파편 사상표.
 *
 * summary는 문자열 분리 경로가 따로 있어 표에 넣지 않는다.
 */
/** 호출자가 직접 넘기는 목록 필드. 하나라도 비어 있지 않으면 호출자 그룹을 만든다. */
const MANUAL_LIST_FIELDS = ["decisions", "errors_resolved", "new_procedures", "open_questions", "lessons"];

/** 자동 회고가 학습 항목에 붙이는 접두어와 그 항목의 source. context의 Learning 구획이 이 source를 읽는다. */
export const LEARNING_PREFIX = /^LEARNING:\s*/;
export const LEARNING_SOURCE = "learning_extraction";

/**
 * 자동 회고 항목이 학습 항목이면 접두어를 떼고 source를 learning_extraction으로 둔다. 다른 진입점(클라이언트 reflect)은
 * 접두어를 본문으로 두고 세션 source를 쓴다.
 *
 * @param {string} text - 다듬은 항목 본문
 * @param {{writeEntry: string, sessionSrc: string}} ctx
 * @returns {{content: string, source: string}}
 */
export function learningItem(text, ctx) {
  if (ctx.writeEntry === WRITE_ENTRIES.AUTO_REFLECT && LEARNING_PREFIX.test(text)) {
    return { content: text.replace(LEARNING_PREFIX, ""), source: LEARNING_SOURCE };
  }
  return { content: text, source: ctx.sessionSrc };
}

export const REFLECT_CATEGORIES = [
  { field: "decisions",       bucket: "decisions",  type: "decision",  importance: 0.7 },
  { field: "errors_resolved", bucket: "errors",     type: "error",     importance: 0.5, prefix: "[해결됨]", resolutionStatus: "resolved" },
  { field: "errors_open",     bucket: "errors",     type: "error",     importance: 0.7, resolutionStatus: "open" },
  { field: "new_procedures",  bucket: "procedures", type: "procedure", importance: 0.7 },
  { field: "open_questions",  bucket: "questions",  type: "fact",      importance: 0.4, prefix: "[미해결]", resolutionStatus: "open" }
];

/**
 * 그룹 파편에서 서사 요약을 만든다. 유형 표기를 앞에 붙여 나열한다.
 *
 * @param {Array<{type: string, content: string}>} fragments
 * @returns {string|null}
 */
function summarizeFragments(fragments) {
  if (!fragments || fragments.length === 0) return null;
  const TYPE_PREFIX = { decision: "[결정]", error: "[에러]", procedure: "[절차]", fact: "" };
  const parts = fragments.slice(0, 8).map(f => {
    const prefix = TYPE_PREFIX[f.type] ?? `[${f.type}]`;
    return prefix ? `${prefix} ${f.content}` : f.content;
  });
  return parts.length > 0 ? parts.join(". ") : null;
}

/**
 * 호출자가 보낸 본문이 저장 상한 안인지 본다. 넘으면 ctx.rejected에 적는다. 길이는 민감 정보를 가린 뒤에 잰다.
 *
 * @param {{ supplied: object|null, rejected: object[] }} ctx supplied가 null이면 언제나 받는다(상한까지 잘라 저장한다)
 * @param {{ field: string, index?: number, limit: number }} place
 * @param {unknown} text
 * @returns {boolean}
 */
function fitsLimit(ctx, { field, index, limit }, text) {
  if (ctx.supplied === null || typeof text !== "string") return true;
  const actual = maskSensitiveText(text.trim()).length;
  if (actual <= limit) return true;
  ctx.rejected.push({
    field, ...(index === undefined ? {} : { index }),
    error   : `content length ${actual} exceeds the stored limit ${limit}`,
    problems: [{ param: field, rule: "content_too_long", limit, actual }]
  });
  return false;
}

/** 저장 상한을 넘는 항목을 빼고 돌려준다. 호출자가 보낸 목록만 본다. */
function withinLimit(ctx, field, items, { limit = MAX_FRAGMENT_LENGTH, textOf = item => item } = {}) {
  if (ctx.supplied?.[field] !== items) return items;
  return items.filter((item, index) => fitsLimit(ctx, { field, index, limit }, textOf(item)));
}

/**
 * 그룹의 서사 요약. 호출자가 준 요약이 상한을 넘으면 돌려주고 이 그룹에는 episode를 만들지 않는다. 자동 요약을 대신 넣으면
 * 고친 요약이 다시 왔을 때 episode가 둘이 된다.
 */
function narrativeOf(group, fragments, ctx) {
  const given = group.narrativeSummary;
  if (!given) return summarizeFragments(fragments);
  return fitsLimit(ctx, { field: "narrative_summary", limit: MAX_EPISODE_FRAGMENT_LENGTH }, given) ? given : null;
}

/**
 * 범주 접두어([해결됨] 등)를 본문 앞에 붙여 생성 입력을 만든다.
 *
 * @param {{content: string, source: string}} item
 * @param {{prefix?: string}} spec
 * @param {Object} rest - 그 밖의 생성 입력
 * @returns {Object}
 */
function withCategoryPrefix(item, spec, rest) {
  return { ...rest, source: item.source, content: spec.prefix ? `${spec.prefix} ${item.content}` : item.content };
}

/**
 * reflect 항목 파편을 쓰기 입력으로 바꾼다. 일괄 저장과 개별 저장이 같은 입력으로 관문을 거친다.
 *
 * @param {Object} f - FragmentFactory.create 결과에 소유권과 workspace를 찍은 파편
 * @returns {Object}
 */
function toWriteParams(f) {
  return {
    ...f,
    content         : f.content,
    type            : f.type,
    topic           : f.topic,
    keywords        : f.keywords,
    importance      : f.importance,
    source          : f.source,
    resolutionStatus: f.resolution_status,
    assertionStatus : f.assertion_status,
    contextSummary  : f.context_summary ?? undefined,
    sessionId       : f.session_id,
    agentId         : f.agent_id,
    workspace       : f.workspace,
    key_id          : f.key_id,
    caseId          : f.case_id
  };
}

export class ReflectProcessor {
  /**
   * @param {Object} deps
   *   - store                 {FragmentStore}
   *   - index                 {FragmentIndex}
   *   - factory               {FragmentFactory}
   *   - sessionLinker         {SessionLinker}
   *   - remember              {Function} MemoryManager.remember 바인딩
   *   - batchRememberProcessor {BatchRememberProcessor}
   *   - writeGate             {() => WriteGate} 의미 쓰기 관문 공급자. 생략하면 기본 관문
   *   - registerCues          {Function} 교훈 cue 등록. 생략하면 registerLessonCues
   */
  constructor({ store, index, factory, sessionLinker, remember, batchRememberProcessor, writeGate = () => new WriteGate(),
                registerCues = registerLessonCues }) {
    this.store                  = store;
    this.index                  = index;
    this.factory                = factory;
    this.sessionLinker          = sessionLinker;
    this.remember               = remember;
    this.batchRememberProcessor = batchRememberProcessor ?? null;
    this._writeGate             = writeGate;
    this._registerLessonCues    = registerCues;

    /**
     * 형태소 등록 drain용 Promise Set.
     * drainMorpheme()으로 테스트/graceful shutdown 시 전체 완료 대기 가능.
     */
    this._morphemePromises = new Set();
    /** 교훈 cue 등록과 episode milestone 연결 drain용 Promise Set */
    this._cuePromises = new Set();
  }

  /**
   * reflect 메인 로직 실행
   *
   * @param {Object} params - reflect 파라미터 전체
   * @param {Object} [opts]
   * @param {string} [opts.writeEntry] - 파생 파편 쓰기의 관문 진입점 이름(기본 reflect)
   * @returns {Object} { fragments, count, breakdown, groups }
   */
  async process(params, { writeEntry = WRITE_ENTRIES.REFLECT } = {}) {
    const ctx = {
      sessionSrc       : `session:${params.sessionId || "unknown"}`,
      agentId          : params.agentId || "default",
      keyId            : params._keyId ?? null,
      explicitWorkspace: params.workspace ?? null,
      defaultWorkspace : params._defaultWorkspace ?? null,
      sessionId        : params.sessionId,
      writeEntry,
      /** 상한을 넘는 항목을 돌려줄 때 호출자가 보낸 값. 세션 기록에서 모은 항목은 호출자가 고칠 수 없어 상한까지 자른다. */
      supplied         : rejectsOverflow(writeEntry, params.overflow) ? params : null,
      /** 저장하지 않은 항목. { field, index?, error, problems } */
      rejected         : [],
      /** 저장 경로가 돌려준 상한 임박 값(quotaNearLimit). 뒤에 저장한 쪽이 앞의 값을 덮는다. */
      quotaNear        : null
    };

    const timer = new StageTimer();
    try {
      /** 세션 파편을 workspace→case_id→topic 경계로 묶는다. */
      const sessionGroups = params.sessionId
        ? await timer.run("sessionGroups", () =>
            this.sessionLinker.consolidateSessionFragments(params.sessionId, ctx.agentId, ctx.keyId))
        : null;

      const groups    = this._resolveGroups(params, ctx.explicitWorkspace, ctx.defaultWorkspace, sessionGroups);
      const breakdown = { summary: 0, decisions: 0, errors: 0, procedures: 0, questions: 0, lessons: 0 };

      const allFragmentItems = this._collectFragmentItems(groups, ctx, breakdown);
      const { fragments, groupFragments, retryGroups } = await timer.run("persist", () =>
        this._persistFragmentItems(allFragmentItems, groups.length, params, ctx));

      await timer.run("taskFeedback", () => this._recordTaskFeedback(params, breakdown));
      await timer.run("lessonLineage", () => this._recordLessonLineage(fragments, ctx));
      await timer.run("lessonOutcomes", () => this._recordLessonOutcomes(params, ctx, breakdown));
      this._registerCues(fragments, ctx);

      /** 같은 reflect 호출 안에서도 그룹(workspace, case, topic)이 다르면 서로 짝짓지 않는다. */
      const groupOf = new Map();
      groupFragments.forEach((entries, groupIndex) => entries.forEach(entry => groupOf.set(entry.id, groupIndex)));
      const autoLinkResult  = await timer.run("autoLink", () =>
        this.sessionLinker.autoLinkSessionFragments(fragments, ctx.agentId, ctx.keyId, { groupOf }));
      const linkSuggestions = autoLinkResult?.linkSuggestions ?? [];

      await timer.run("queueEmbeddings", () => this._queueEmbeddings(fragments));
      this._registerMorphemes(fragments, ctx.keyId);

      const groupResults = await timer.run("episodes", () =>
        this._buildEpisodes(groups, groupFragments, params, ctx, breakdown));
      await timer.run("evict", () => this._evictConsumedWorkingMemory(params, sessionGroups, retryGroups));

      return attachQuotaNearLimit({
        fragments, count: fragments.length, breakdown, groups: groupResults,
        ...(ctx.rejected.length > 0 ? { rejected_items: ctx.rejected } : {}),
        _link_suggestions        : linkSuggestions,
        _link_suggestions_omitted: autoLinkResult?.linkSuggestionsOmitted ?? 0
      }, ctx.quotaNear);
    } finally {
      timer.logIfSlow(params.sessionId);
    }
  }

  /**
   * 그룹별로 다섯 범주의 파편 항목을 만든다.
   *
   * 범주마다 유형과 중요도, 내용 표기, 해결 상태가 다를 뿐 절차는 같다. 차이를
   * 표로 두고 절차는 한 번만 쓴다.
   *
   * @param {Array}  groups
   * @param {Object} ctx
   * @param {Object} breakdown  범주별 건수가 이 객체에 누적된다
   * @returns {Array<{f: Object, _category: string, _groupIndex: number}>}
   */
  _collectFragmentItems(groups, ctx, breakdown) {
    const items = [];
    for (let gi = 0; gi < groups.length; gi++) {
      const g         = groups[gi];
      const topic     = g.topic || "session_reflect";
      const workspace = g.workspace ?? ctx.explicitWorkspace ?? ctx.defaultWorkspace ?? null;
      const stamp     = { topic, workspace, gi, ctx };

      items.push(...this._buildSummaryItems(g, stamp, breakdown));
      for (const spec of REFLECT_CATEGORIES) {
        items.push(...this._buildCategoryItems(g, spec, stamp, breakdown));
      }
      items.push(...this._buildLessonItems(g, stamp, breakdown));
    }
    return items;
  }

  /**
   * summary는 문자열 하나로 올 수 있어 문장 분리를 거친다. 다른 범주와 절차가
   * 달라 따로 둔다.
   *
   * @returns {Array<Object>}
   */
  _buildSummaryItems(g, stamp, breakdown) {
    if (!g.summary) return [];
    const { topic, ctx } = stamp;
    const contents = Array.isArray(g.summary)
      ? withinLimit(ctx, "summary", g.summary).filter(s => s && s.trim().length > 0)
      : this._summarySentences(g.summary, topic, ctx);

    breakdown.summary += contents.length;
    return contents.map(item => this._stampItem(
      this.factory.create({
        ...learningItem(item.trim ? item.trim() : item, ctx),
        topic,
        type     : "fact",
        agentId  : ctx.agentId,
        sessionId: ctx.sessionId,
        caseId   : g.caseId ?? undefined
      }), "summary", stamp));
  }

  /** 문자열로 온 summary를 문장 단위로 나눈다. 한 문장이 상한을 넘으면 그 문장만 저장하지 않는다. */
  _summarySentences(summary, topic, ctx) {
    const fitting = ctx.supplied?.summary === summary
      ? splitSentences(summary).filter(s => fitsLimit(ctx, { field: "summary", limit: MAX_FRAGMENT_LENGTH }, s)).join("\n\n")
      : summary;
    if (!fitting) return [];
    return this.factory.splitAndCreate(fitting, { topic, type: "fact", source: ctx.sessionSrc, agentId: ctx.agentId })
      .map(f => f.content);
  }

  /**
   * 표에 기술된 한 범주의 항목을 만든다.
   *
   * @returns {Array<Object>}
   */
  _buildCategoryItems(g, spec, stamp, breakdown) {
    const raw = g[spec.field];
    if (!raw || raw.length === 0) return [];

    const fitting = withinLimit(stamp.ctx, spec.field, raw, { limit: MAX_FRAGMENT_LENGTH - (spec.prefix ? spec.prefix.length + 1 : 0) });
    const valid   = fitting.filter(isSelfContainedReflectItem);
    const skipped = fitting.length - valid.length;
    if (skipped > 0) logInfo(`[Reflect] ${skipped} non-self-contained item(s) skipped in ${spec.field}`);

    const { topic, ctx } = stamp;
    breakdown[spec.bucket] += valid.length;

    return valid.map(text => this._stampItem(
      this.factory.create(withCategoryPrefix(learningItem(text.trim(), ctx), spec, {
        topic,
        type            : spec.type,
        importance      : spec.importance,
        agentId         : ctx.agentId,
        sessionId       : ctx.sessionId,
        caseId          : g.caseId ?? undefined,
        ...(spec.resolutionStatus ? { resolutionStatus: spec.resolutionStatus } : {})
      })), spec.bucket, stamp));
  }

  /**
   * 교훈 항목을 만든다. cue, lesson, evidence가 모두 있고 lesson이 자기완결 기준을 넘는 것만 저장한다.
   * NO_ENTRY와 거부 건수는 breakdown에 따로 센다.
   *
   * @returns {Array<Object>}
   */
  _buildLessonItems(g, stamp, breakdown) {
    if (!g.lessons || g.lessons.length === 0) return [];
    const { lessons, noEntry, rejected } = normalizeLessons(withinLimit(stamp.ctx, "lessons", g.lessons, { textOf: item => item?.lesson }));
    const valid = lessons.filter(l => isSelfContainedReflectItem(l.lesson));
    const skipped = rejected + (lessons.length - valid.length);
    if (noEntry > 0) breakdown.lessons_no_entry = (breakdown.lessons_no_entry ?? 0) + noEntry;
    if (skipped > 0) {
      breakdown.lessons_rejected = (breakdown.lessons_rejected ?? 0) + skipped;
      logInfo(`[Reflect] ${skipped} lesson(s) without cue, lesson or evidence skipped`);
    }

    const { topic, ctx } = stamp;
    breakdown.lessons += valid.length;
    return valid.map(l => {
      const level = LESSON_CONFIDENCE[l.confidence];
      const item  = this._stampItem(
        this.factory.create({
          content        : l.lesson,
          topic,
          type           : "procedure",
          importance     : level.importance,
          assertionStatus: level.assertionStatus,
          contextSummary : lessonContextSummary(l),
          source         : ctx.sessionSrc,
          agentId        : ctx.agentId,
          sessionId      : ctx.sessionId,
          caseId         : g.caseId ?? undefined
        }), "lessons", stamp);
      item._cue = l.cue;
      if (l.evidenceIds?.length > 0) item._evidenceIds = l.evidenceIds;
      return item;
    });
  }

  /**
   * 교훈 파편의 근거 파편 id를 계보(relation=lesson)로 남기고 응답에서 표지를 뗀다. 근거는 같은 키(마스터는 키 없음
   * 포함 전체)의 파편만 인정한다. 실패하면 교훈은 그대로 두고 경고를 남긴다.
   */
  async _recordLessonLineage(fragments, ctx) {
    const pending = fragments.filter(f => Array.isArray(f._evidenceIds) && f._evidenceIds.length > 0);
    const asked   = new Map(pending.map(f => [f.id, f._evidenceIds]));
    for (const f of fragments) delete f._evidenceIds;
    if (pending.length === 0) return;
    try {
      const query   = (sql, p) => queryWithAgentVector("system", sql, p);
      const known   = await knownParents(query, [...asked.values()].flat(), ctx.keyId);
      const lineage = [];
      for (const [childId, parents] of asked) {
        for (const parentId of parents) {
          if (known.has(parentId)) lineage.push({ childId, parentId, relation: LINEAGE_RELATIONS.LESSON, parentContentHash: known.get(parentId) });
        }
      }
      await insertLineage(query, lineage);
      /** 계보로 남은 근거 파편은 에이전트가 id로 지목한 것이므로 사용 사건으로 센다. */
      for (const [childId, parents] of asked) {
        recordUseEvents(USE_KINDS.EVIDENCE_CITED, parents.filter(id => known.has(id)), {
          sourceRef: `evidence:${childId}`, sessionId: ctx.sessionId ?? null
        });
      }
    } catch (err) {
      logWarn(`[ReflectProcessor] lesson lineage failed: ${err.message}`);
    }
  }

  /**
   * lessons_applied(이번 세션에 적용한 교훈과 결과)를 기록한다. 호출 키의 열린 교훈 파편만 받고 나머지는 무시한 수를
   * breakdown에 적는다. helped와 failed는 그 교훈의 사용 사건으로도 센다. 세션 id가 없으면 이 호출 하나를 세션으로
   * 본다. 실패해도 reflect는 성공으로 둔다.
   */
  async _recordLessonOutcomes(params, ctx, breakdown) {
    const { entries, rejected } = normalizeLessonsApplied(params.lessons_applied);
    if (entries.length === 0) {
      if (rejected > 0) breakdown.lessons_applied_ignored = rejected;
      return;
    }
    const sessionId = ctx.sessionId || `reflect:${randomUUID()}`;
    try {
      const { recorded, ignored } = await recordLessonOutcomes(entries, { sessionId, keyId: ctx.keyId });
      breakdown.lessons_applied = recorded.length;
      if (ignored + rejected > 0) breakdown.lessons_applied_ignored = ignored + rejected;
      const applied = recorded.filter(r => r.outcome !== "not_applicable").map(r => r.id);
      recordUseEvents(USE_KINDS.LESSON_APPLIED, applied, { sourceRef: `lesson:${sessionId}`, sessionId });
    } catch (err) {
      logWarn(`[ReflectProcessor] lesson outcome record failed: ${err.message}`);
      breakdown.lessons_applied = 0;
    }
  }

  /**
   * 응답에서 cue 표지를 떼고, 저장된 교훈 파편의 cue 등록은 응답을 기다리게 하지 않고 뒤에서 한다.
   * 등록 실패는 지금처럼 경고로만 남는다. 종료 배수는 drainBackground()가 기다린다.
   */
  _registerCues(fragments, ctx) {
    const entries = fragments
      .filter(f => f._cue)
      .map(f => ({ fragmentId: f.id, cue: f._cue, agentId: ctx.agentId }));
    for (const f of fragments) delete f._cue;
    if (entries.length === 0) return;
    const cueP = Promise.resolve()
      .then(() => this._registerLessonCues(entries))
      .catch(err => { logWarn(`[ReflectProcessor] lesson cue registration failed: ${err.message}`); });
    this._cuePromises.add(cueP);
    cueP.finally(() => this._cuePromises.delete(cueP));
  }

  /** 소유권과 워크스페이스를 파편에 찍고 배치 항목으로 감싼다. */
  _stampItem(f, category, { workspace, gi, ctx }) {
    f.agent_id  = ctx.agentId;
    f.key_id    = ctx.keyId;
    f.workspace = workspace;
    return { f, _category: category, _groupIndex: gi };
  }

  /**
   * 만든 항목을 저장한다.
   *
   * batchRememberProcessor가 주입돼 있으면 일괄 위임하고, 없으면 개별 삽입으로
   * 폴백한다. 어느 경로든 성공한 파편만 그룹별로 되돌려 준다.
   *
   * 재시도하면 저장될 수 있는 실패(할당량 초과, 개별 삽입 오류)가 난 그룹의
   * 인덱스는 retryGroups로 돌려준다. 이 그룹의 Working Memory 항목은 다음
   * reflect에서 다시 저장을 시도하도록 남겨 둔다. 내용 검증 거부처럼 재시도해도
   * 통과하지 않는 실패는 여기에 넣지 않는다.
   *
   * @returns {Promise<{fragments: Array, groupFragments: Array<Array>, retryGroups: Set<number>}>}
   */
  async _persistFragmentItems(items, groupCount, params, ctx) {
    const fragments      = [];
    const groupFragments = Array.from({ length: groupCount }, () => []);
    const retryGroups    = new Set();
    if (items.length === 0) return { fragments, groupFragments, retryGroups };

    const collect = (entry, groupIndex) => {
      fragments.push(entry);
      groupFragments[groupIndex].push(entry);
    };
    const markRetry = (groupIndex) => retryGroups.add(groupIndex);

    if (this.batchRememberProcessor) {
      await this._persistViaBatch(items, params, ctx, collect, markRetry);
    } else {
      await this._persistIndividually(items, params, ctx, collect, markRetry);
    }
    return { fragments, groupFragments, retryGroups };
  }

  /** 일괄 저장 경로. 항목별 관문은 BatchRememberProcessor의 Phase A가 수행한다. */
  async _persistViaBatch(items, params, ctx, collect, markRetry) {
    const batchResult = await this.batchRememberProcessor.process({
      fragments        : items.map(({ f }) => toWriteParams(f)),
      agentId          : ctx.agentId,
      sessionId        : params.sessionId,
      _keyId           : ctx.keyId,
      workspace        : ctx.explicitWorkspace ?? ctx.defaultWorkspace ?? null,
      _defaultWorkspace: ctx.defaultWorkspace,
      _provenance      : provenanceContext(params),
      /** 호출자가 보낸 항목은 이미 길이를 쟀다. 남은 것은 세션 기록에서 모은 항목이다. */
      overflow         : "truncate"
    }, null, { writeEntry: ctx.writeEntry });
    noteQuotaNear(ctx, batchResult);

    for (let i = 0; i < batchResult.results.length; i++) {
      const r = batchResult.results[i];
      if (r.success && r.id) {
        const { f, _groupIndex, _cue, _evidenceIds } = items[i];
        collect({
          id: r.id, content: f.content, type: f.type, keywords: f.keywords,
          ...(_cue ? { _cue } : {}), ...(_evidenceIds ? { _evidenceIds } : {})
        }, _groupIndex);
      } else if (!r.success) {
        logWarn(`[ReflectProcessor] batchRemember insert failed: ${r.error}`);
        if (r.error === "fragment_limit_exceeded") markRetry(items[i]._groupIndex);
      }
    }
  }

  /**
   * 개별 저장 폴백 경로. batchRememberProcessor 미주입 환경에서 쓰이며 항목마다 관문을 거친다.
   * 관문이 받아들이지 않은 항목은 재시도해도 통과하지 않으므로 그 그룹을 재시도 대상으로 남기지 않는다.
   */
  async _persistIndividually(items, params, ctx, collect, markRetry) {
    const gate    = this._writeGate();
    const settled = await Promise.allSettled(
      items.map(async ({ f, _groupIndex, _cue, _evidenceIds }) => {
        const { draft } = await gate.check({
          entry : ctx.writeEntry,
          op    : "create",
          fields: { ...toWriteParams(f), contextSummary: f.context_summary },
          ctx   : { keyId: ctx.keyId, agentId: ctx.agentId, provenance: provenanceContext(params), overflow: "truncate" },
          build : (input) => ({
            ...f,
            content        : input.content,
            topic          : input.topic,
            keywords       : input.keywords,
            context_summary: input.contextSummary ?? null,
            goal           : input.goal ?? null,
            outcome        : input.outcome ?? null
          })
        });
        const id = await this.store.insert(draft);
        await this.index.index({ ...draft, id }, params.sessionId, draft.key_id ?? null);
        return {
          id, content: draft.content, type: draft.type, keywords: draft.keywords,
          ...(_cue ? { _cue } : {}), ...(_evidenceIds ? { _evidenceIds } : {}), _groupIndex
        };
      })
    );
    for (let i = 0; i < settled.length; i++) {
      const r = settled[i];
      if (r.status === "fulfilled") {
        const { _groupIndex, ...entry } = r.value;
        collect(entry, _groupIndex);
      } else {
        logWarn(`[ReflectProcessor] insert failed: ${r.reason?.message}`);
        const permanent = r.reason instanceof WriteInputError || r.reason instanceof SymbolicPolicyViolationError;
        if (!permanent) markRetry(items[i]._groupIndex);
      }
    }
  }

  /** 세션 단위 도구 효과성 평가를 저장한다. 실패해도 reflect는 성공으로 둔다. */
  async _recordTaskFeedback(params, breakdown) {
    if (!params.task_effectiveness) return;
    try {
      await this._saveTaskFeedback(params.sessionId || "unknown", params.task_effectiveness);
      breakdown.task_feedback = true;
    } catch (err) {
      logWarn(`[ReflectProcessor] task_feedback save failed: ${err.message}`);
      breakdown.task_feedback = false;
    }
  }

  /** reflect 파편을 우선순위 임베딩 큐에 넣는다. */
  async _queueEmbeddings(fragments) {
    const queueName = MEMORY_CONFIG.embeddingWorker.queueKey;
    for (const f of fragments) {
      if (!f.id) continue;
      /** 두 적재 함수 모두 실패하면 스스로 로그를 남기고 false를 돌려준다. 못 넣은 파편은 각 백필이 메운다. */
      await pushToQueuePriority(queueName, embeddingJob(f.id));
      await enqueueSyntheticQuery(f);
    }
  }

  /** 형태소 사전 등록. 종료 시 배수할 수 있도록 진행 중 프라미스를 들고 있는다. */
  _registerMorphemes(fragments, keyId = null) {
    for (const f of fragments) {
      // 분석 실패 시 빈 형태소로 등록 단계를 진행하고 등록 실패는 아래 catch가 기록한다
      const morphemeP = morphemeIndex.tokenize(f.content, { keyId, workspace: f.workspace ?? null })
        .catch(ignoreError("reflect.morpheme", () => []))
        .then(morphemes => morphemeIndex.getOrRegisterEmbeddings(morphemes, { vectors: false }))
        .catch(err => { logWarn(`[ReflectProcessor] morpheme registration failed: ${err.message}`); });

      this._morphemePromises.add(morphemeP);
      morphemeP.finally(() => this._morphemePromises.delete(morphemeP));
    }
  }

  /**
   * 그룹마다 서사 요약을 episode 파편으로 남기고 milestone 이벤트를 건다.
   *
   * 호출자가 narrative_summary를 준 그룹은 그것을 쓰고, 나머지는 자기 파편에서
   * 만들어 쓴다.
   *
   * @returns {Promise<Array>}
   */
  async _buildEpisodes(groups, groupFragments, params, ctx, breakdown) {
    const groupResults = [];

    for (let gi = 0; gi < groups.length; gi++) {
      const g         = groups[gi];
      const gFrags    = groupFragments[gi];
      const workspace = g.workspace ?? ctx.explicitWorkspace ?? ctx.defaultWorkspace ?? null;
      const narrative = narrativeOf(g, gFrags, ctx);

      let episodeId = null;
      if (narrative) {
        const sessionId = params.sessionId || "unknown";
        const episode   = await this.remember({
          content              : narrative,
          type                 : "episode",
          topic                : "session_reflect",
          source               : `session:${sessionId}`,
          sessionId,
          importance           : 0.6,
          contextSummary       : this._buildEpisodeContext(params, gFrags),
          agentId              : ctx.agentId,
          _keyId               : ctx.keyId,
          workspace,
          caseId               : g.caseId ?? undefined,
          overflow             : "truncate",
          skipConflictDetection: true
        });
        episodeId = episode?.id ?? null;
        noteQuotaNear(ctx, episode);
        if (episodeId) breakdown.episode = (breakdown.episode || 0) + 1;
      }

      const fragmentIds = gFrags.map(f => f.id);
      if (episodeId) fragmentIds.push(episodeId);
      groupResults.push({ workspace, topic: g.topic ?? null, caseId: g.caseId ?? null, fragmentIds });

      const anchorId = episodeId ?? gFrags[0]?.id ?? null;
      if (anchorId) {
        const milestoneP = linkEpisodeMilestone(anchorId, ctx.agentId, ctx.keyId, params.sessionId)
          .catch(err => logWarn(`[ReflectProcessor] milestone 연결 실패 ${anchorId}: ${err.message}`));
        this._cuePromises.add(milestoneP);
        milestoneP.finally(() => this._cuePromises.delete(milestoneP));
      }
    }
    return groupResults;
  }

  /**
   * 이번 reflect가 실제로 종합한 Working Memory 항목만 걷어낸다.
   *
   * 실행 중 새로 들어온 항목과 쓰이지 않은 항목은 남긴다. 재시도 가능한 저장
   * 실패가 난 그룹의 항목도 남긴다. _resolveGroups는 sessionGroups를 같은 순서로
   * 앞에 두므로 그룹 인덱스가 그대로 대응한다.
   *
   * @param {Object}        params
   * @param {Array|null}    sessionGroups
   * @param {Set<number>}   retryGroups
   */
  async _evictConsumedWorkingMemory(params, sessionGroups, retryGroups = new Set()) {
    if (!params.sessionId || !sessionGroups) return;
    const consumed = [...new Set(sessionGroups
      .filter((_, i) => !retryGroups.has(i))
      .flatMap(g => g.wmItemIds ?? []))];
    if (consumed.length > 0) {
      await this.index.evictWorkingMemoryItems(params.sessionId, consumed, params._keyId ?? null);
    }
  }

  /**
   * 그룹 배열을 구성한다.
   *
   * sessionGroups(세션 종합 결과)가 있으면 이를 기준으로 하되, 호출자가 넘긴
   * params(summary/decisions/...)는 호출자 자신의 workspace와 일치하는 그룹
   * (primary)에서만 채움 용도로 우선 적용된다 — 이미 값이 있는 필드는 덮어쓰지
   * 않는다. 일치하는 그룹이 없고 params 자체에 내용이 있으면 별도 그룹으로 추가한다.
   * sessionGroups가 없으면 params 단독으로 단일 그룹을 구성한다(레거시 경로).
   *
   * @private
   */
  _resolveGroups(params, explicitWorkspace, defaultWorkspace, sessionGroups) {
    const manualHasContent = Boolean(params.summary || params.narrative_summary) ||
      MANUAL_LIST_FIELDS.some(field => params[field]?.length > 0);

    const manualGroup = () => ({
      workspace       : explicitWorkspace ?? null,
      topic           : "session_reflect",
      caseId          : params.caseId ?? null,
      summary         : params.summary ?? null,
      decisions       : params.decisions ?? [],
      errors_resolved : params.errors_resolved ?? [],
      errors_open     : [],
      new_procedures  : params.new_procedures ?? [],
      open_questions  : params.open_questions ?? [],
      lessons         : params.lessons ?? [],
      narrativeSummary: params.narrative_summary ?? null,
    });

    if (!sessionGroups || sessionGroups.length === 0) {
      return [manualGroup()];
    }

    const primaryIdx = sessionGroups.findIndex(g => (g.workspace ?? null) === (explicitWorkspace ?? null));

    const resolved = sessionGroups.map((g, i) => {
      const isPrimary = i === primaryIdx;
      return {
        workspace       : g.workspace ?? null,
        topic           : g.topic ?? null,
        caseId          : g.caseId ?? (isPrimary ? (params.caseId ?? null) : null),
        summary         : isPrimary && params.summary ? params.summary : g.summary,
        decisions       : isPrimary && params.decisions?.length ? params.decisions : g.decisions,
        errors_resolved : isPrimary && params.errors_resolved?.length ? params.errors_resolved : g.errors_resolved,
        errors_open     : g.errors_open ?? [],
        new_procedures  : isPrimary && params.new_procedures?.length ? params.new_procedures : g.new_procedures,
        open_questions  : isPrimary && params.open_questions?.length ? params.open_questions : g.open_questions,
        narrativeSummary: isPrimary ? (params.narrative_summary ?? null) : null,
      };
    });

    /** 교훈은 호출자만 넘기므로 호출자 workspace와 같은 그룹에만 싣는다. */
    if (primaryIdx !== -1) resolved[primaryIdx].lessons = params.lessons ?? [];

    if (primaryIdx === -1 && manualHasContent) {
      resolved.push(manualGroup());
    }

    return resolved;
  }

  /**
   * reflect에서 저장된 파편을 요약하여 episode의 contextSummary를 생성한다.
   * @private
   */
  _buildEpisodeContext(params, fragments) {
    const counts = {};
    for (const f of fragments) {
      counts[f.type] = (counts[f.type] || 0) + 1;
    }
    const parts = Object.entries(counts).map(([t, c]) => `${t} ${c}건`);

    const topics = [...new Set(fragments
      .flatMap(f => f.keywords || [])
      .filter(Boolean)
    )].slice(0, 5);

    let ctx = `세션 파편 ${fragments.length}건 저장 (${parts.join(', ')}).`;
    if (topics.length > 0) {
      ctx += ` 주요 키워드: ${topics.join(', ')}.`;
    }
    return ctx;
  }

  /**
   * task_feedback 저장 (reflect에서 호출)
   * @private
   */
  async _saveTaskFeedback(sessionId, effectiveness) {
    const pool = getPrimaryPool();
    if (!pool) return;

    const normalized = normalizeTaskEffectiveness(effectiveness);

    await pool.query(
      `INSERT INTO ${SCHEMA}.task_feedback
             (session_id, overall_success, tool_highlights, tool_pain_points,
              outcome, evaluator, evidence, unmet_requirements)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        sessionId,
        normalized.overallSuccess,
        effectiveness.tool_highlights || [],
        effectiveness.tool_pain_points || [],
        normalized.outcome,
        normalized.evaluator,
        normalized.evidence,
        normalized.unmetRequirements
      ]
    );
  }

  /**
   * 진행 중인 모든 형태소 등록 Promise가 완료될 때까지 대기.
   * 테스트 및 graceful shutdown 전용 — 프로덕션 호출 경로에서는 호출하지 않는다.
   *
   * @returns {Promise<void>}
   */
  async drainMorpheme() {
    if (this._morphemePromises.size === 0) return;
    await Promise.allSettled([...this._morphemePromises]);
  }

  /**
   * 응답 뒤에서 도는 형태소 등록, 교훈 cue 등록, episode milestone 연결이 모두 끝날 때까지 대기한다.
   * graceful shutdown과 테스트 전용.
   *
   * @returns {Promise<void>}
   */
  async drainBackground() {
    await Promise.allSettled([...this._morphemePromises, ...this._cuePromises]);
  }
}

/**
 * reflect 단계별 소요 시간 기록기.
 *
 * 총시간이 reflectionPolicy.slowLogMs 이상이거나 단계가 예외로 끝나면 단계별 ms를 한 줄로 남긴다.
 */
class StageTimer {
  constructor() {
    this.start  = performance.now();
    this.stages = [];
    this.failed = null;
  }

  /**
   * @template T
   * @param {string} name
   * @param {() => Promise<T>|T} fn
   * @returns {Promise<T>}
   */
  async run(name, fn) {
    const t0 = performance.now();
    try {
      return await fn();
    } catch (err) {
      this.failed = name;
      throw err;
    } finally {
      this.stages.push(`${name}=${Math.round(performance.now() - t0)}`);
    }
  }

  /** @param {string|undefined} sessionId */
  logIfSlow(sessionId) {
    const threshold = MEMORY_CONFIG.reflectionPolicy?.slowLogMs ?? 5000;
    const total     = Math.round(performance.now() - this.start);
    if (!this.failed && (threshold <= 0 || total < threshold)) return;
    const head = this.failed ? `failed at ${this.failed}` : "slow";
    logInfo(`[Reflect] ${head} total=${total}ms ${this.stages.join(" ")} session=${String(sessionId || "unknown").slice(0, 8)}`);
  }
}
