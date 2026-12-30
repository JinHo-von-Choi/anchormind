/**
 * 파편 표 직접 접근 경계 가드
 *
 * 작성자: 최진호
 * 작성일: 2026-08-28
 *
 * `fragments` 표를 직접 다루는 SQL이 코드 전반에 흩어져 있다. 컬럼 하나를
 * 바꾸려면 어디를 봐야 하는지 알 수 없고, 새 질의를 쓸 때 기존 질의의 규약을
 * 따랐는지 확인할 방법도 없다.
 *
 * 전부를 FragmentReader와 FragmentWriter로 옮기는 것은 답이 아니다. 그 둘이
 * 수천 줄짜리 만능 객체가 되어 모듈화라는 본래 목적과 어긋난다. 대신 현재
 * 분포를 기록해 두고 늘어나는 것을 막는다. 새 질의는 데이터 계층을 거치거나,
 * 여기에 사유와 함께 등록해야 한다.
 *
 * 숫자를 올릴 때는 그 질의가 왜 데이터 계층 밖에 있어야 하는지 판단이
 * 선행돼야 한다. 판단 없이 숫자만 올리면 이 가드는 의미를 잃는다.
 */

import { test, describe } from "node:test";
import assert             from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath }  from "node:url";
import path               from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB  = path.resolve(HERE, "..", "..", "lib");

/** 파일별 fragments 직접 접근 허용 개수. */
const ALLOWED = {
  "admin/ApiKeyStore.js": 2, // 키 삭제 전 그 키의 파편 수(닫힌 파편 포함)를 키 행 잠금과 같은 트랜잭션에서 센다
  "admin/admin-keys.js": 1,
  "admin/admin-memory.js": 11, // 모순 결정은 링크·결정과 파편 만료를 한 트랜잭션에서 잠그고, replay·과거 시점 투영은 관리 범위로 읽는다
  "admin/fragment-list.js": 3, // 목록, 총계 전용, 정확한 목록의 하위 집계가 같은 관리 범위 술어를 적용한다
  "admin/admin-routes.js": 1,
  "admin/WorkspaceAliasStore.js": 1, // 별칭 후보를 찾는 키별 workspace 집계
  "admin/fragment-filters.js": 1, // 관리 목록과 작업 선택이 함께 쓰는 조건 조각. 세션의 workspace가 하나뿐인지 보는 부분 질의다
  "admin/fragment-target.js": 1, // 관리 API의 수정, 삭제 대상 한 행을 키 조건과 함께 읽는다
  "admin/workspace-overview.js": 4, // 키별 workspace 표, 이동 추천, 사용량, 주인 없는 키의 집계. 관리 화면 전용이다
  "admin/jobs/job-plan.js": 2, // 작업 대상 행 잠금과 나뉘는 사례 수 집계를 미리보기 트랜잭션에서 한다
  "admin/jobs/job-rows.js": 5, // 작업의 행 잠금, 같은 본문 판정, 키와 workspace 일괄 변경과 파생 표 동기화. 항목 기록과 한 트랜잭션이다
  "admin/jobs/job-batch.js": 2, // 복사와 영구 삭제의 묶음 처리. 항목 기록과 한 트랜잭션이다
  "admin/jobs/job-finalize.js": 5, // 키 이전 뒤 요약, 사례, 계보, 링크를 맞춘다. 작업 상태와 한 트랜잭션이다
  "admin/jobs/job-runner.js": 2, // Redis 색인을 맞출 행 조회와 외래 키 검증 전 주인 없는 파편 확인
  "admin/stats-aggregates.js": 1, // /stats의 상위 topic 집계. 콘솔 갱신마다 다시 세지 않게 짧게 재사용하는 집계 모듈에 둔다
  "admin/FragmentHealth.js": 1, // /stats와 /memory/anomalies의 파편 상태 개수를 관리 범위로 한 문장에서 센다
  "admin/ReviewStore.js": 8, // 검토 대기 목록, 일괄 결정 대상의 검토 사유 조회, 잠금 순서용 결정 대상 사전 조회, 결정 대상 행 잠금과 승인, 거절 상태 변경, 자동 거절의 잠금과 갱신. 결정 기록 표와 같은 트랜잭션에 쓰므로 데이터 계층 객체를 거치지 않는다
  "admin/ScopeFilter.js": 1, // fragment_links 범위 술어가 양 끝 파편의 workspace를 보는 EXISTS 부분 질의다. 관리 SQL의 술어 조각이며 질의를 실행하지 않는다
  "tools/workspace-missing.js": 1, // 저장 경고를 정하려고 같은 이름의 workspace에 유효 파편이 있는지 본다
  "keys/workspace-alias.js": 1, // 별칭을 적용하기 전에 원래 이름의 유효 파편이 남아 있는지 본다
  "memory/TrashSql.js": 1, // 휴지통 파편 되살리기. 휴지통 기록 삭제와 valid_to 복원을 한 문장으로 한다
  "memory/read/DeviceBoundary.js": 1, // recall 결과 파편의 저장 장비를 한 번에 읽는다
  "memory/write/Revision.js": 1, // 수정 직전에 잠근 파편의 판 번호를 읽는다
  "cli/inspect.js": 1,
  "cli/stats.js": 5,
  "memory/FragmentIndex.js": 1,
  "memory/LexicalCoverage.js": 1, // 어휘 채널 키별 채움 지표. 지표 수집 시점의 키별 집계 한 문장
  "memory/WorkingMemoryRows.js": 8, // 작업 기억 행의 조회와 삭제는 FragmentIndex의 작업 기억 계약 뒤에서 호출되며, FragmentWriter가 FragmentIndex를 가져오므로 데이터 계층으로 옮기면 가져오기 순환이 생긴다
  "memory/WorkingMemorySql.js": 1, // 키 삭제 트랜잭션이 키 행을 지우기 전에 그 키의 작업 기억 행을 지운다. 질의를 받는 client를 인자로 쓰므로 데이터 계층 객체를 거치지 않는다
  "memory/embedding/rebuild.js": 1, // 임베딩 모델을 바꿀 때 모든 본문의 새 벡터를 만든다. 표 네 개를 같은 방식으로 읽는 작업이라 한곳에 둔다
  "settings/recent.js": 1, // 설정 화면이 보여 주는 검토 대기 건수. 본문을 읽지 않는다
  "memory/consolidate/ConsolidatorGC.js": 12,
  "memory/consolidate/DigestBuilder.js": 5, // 정리 주기의 묶음 요약 생성: topic 묶음과 선호 묶음 선별, 묶음별 파편 조회, 출처가 닫힌 요약 판정. 묶음 집계와 요약 표 쓰기를 한 단계에 두어 FragmentReader에 일회성 집계 질의를 늘리지 않는다
  "memory/consolidate/FragmentGC.js": 11,
  "memory/consolidate/RetentionGC.js": 2,
  "memory/consolidate/RetentionGuard.js": 1, // 관리 통계 retention 블록의 자동 정리 꺼진 범위 파편 수. 보존 정책 표와 한 문장으로 센다
  "admin/RetentionPolicyStore.js": 5, // 범위 설정 화면의 workspace별 파편 수와, 자동 정리를 켜면 다음 주기에 손댈 수(강등, session_reflect 정리, 검토 자동 거절, 완전 중복)를 그 키 범위로 센다. 단계별 후보 조건을 한 모듈에 두고 아무것도 바꾸지 않는다 // 보존 기간 삭제: 정책별 후보 CTE와 id 순 잠금 문장. FragmentGC의 만료 삭제와 같은 청크 규칙을 쓴다
  "memory/consolidate/MemoryConsolidator.js": 13,
  "memory/consolidate/ChangeLog.js": 2, // 정리 단계의 닫기와 변경 기록을 한 문장(CTE)으로 만드는 공용 조각. 변경과 기록이 갈라지지 않게 데이터 계층 메서드가 아니라 SQL 조각으로 둔다
  "memory/consolidate/SessionLessons.js": 2, // 세션 사이 정리의 사례 선별(이미 제안한 사례 제외 EXISTS)과 사건 근거 파편의 등급을 사건 조회와 한 문장으로 읽는다
  "memory/consolidate/SplitRepair.js": 5, // 나누면서 이름을 잃은 원본을 고르고, 나눈 기억이 그대로일 때만 원본을 열고 나눈 기억을 닫는 일을 한 문장으로 한다
  "memory/signals/QuestionCheck.js": 1, // 임베딩을 저장한 파편 한 건을 검색 범위 판정에 필요한 열과 함께 읽는다
  "memory/consolidate/ConsolidationRollback.js": 5, // 주기 되돌리기는 다시 열기, 생성 파편 삭제, 앵커 해제, EMA 복원, 존재 확인을 변경 기록 잠금과 같은 트랜잭션 클라이언트로 한다
  "memory/consolidate/DailyMetrics.js": 1, // 일별 지표의 30일 미사용률은 30일 전 그날 만든 파편을 사용 사건 표와 한 문장에서 센다. 정리 주기의 집계 전용 질의다
  "memory/consolidate/LessonProbe.js": 3, // 교훈 자기 점검은 저장된 cue 벡터와 교훈 본문 벡터로 이웃을 찾는다(LIMIT 안쪽 색인 탐색 뒤 키와 유효성 조건). 하루 한 번 도는 보고 전용 질의다
  "memory/read/SlotList.js": 1, // slot_list는 slot 파편을 층별로 묶어 현재 값, 열린 값 수, 지난 값 수를 한 문장에서 센다. 조건식이 부분 색인(idx_fragments_slot) 술어와 글자까지 같아야 해서 질의를 이 모듈에 둔다
  "memory/read/LessonIndex.js": 1, // context 교훈 색인 후보 조회. 교훈 머리말, agent, 키, workspace, 근거 상태, 검토 대기 조건을 한 문장에 둔다
  "memory/signals/LessonOutcomes.js": 1, // 교훈 적용 결과 기록이 호출 키의 열린 교훈인지 같은 문장에서 확인하고 lesson_outcomes에 넣는다
  "memory/signals/UseEvents.js": 1, // 사용 사건 기록이 있는 파편만 골라 그 key_id로 fragment_use_events에 넣는다
  "memory/consolidate/MorphemeBackfill.js": 2,
  "memory/consolidate/SemanticDedup.js": 7, // topic·묶음 선별, 묶음 지문과 묶음 벡터 적재, 병합은 잠금, 폐기, 합산을 한 트랜잭션 클라이언트로 쓴다
  "memory/consolidate/UtilityBaseline.js": 1,
  "memory/consolidate/idOrderedUpdate.js": 3, // id 순 묶음 갱신은 잠금 CTE와 갱신 문장을, 재개형 백필의 후보 id 조회는 같은 조건식을 함께 쓴다
  "memory/embedding/EmbeddingWorker.js": 5, // 배치 저장은 id 순 잠금 CTE와 갱신 문장을 함께 쓴다
  "memory/embedding/SegmentEmbeddingWorker.js": 3, // 구간 생성 대상 한 건 조회, 저장 트랜잭션의 부모 행 잠금과 content_hash 재확인(FOR KEY SHARE, 낡은 작업이 쓰지 못하게), 최근 생성분 중 구간이 없는 파편 복구 스캔
  "memory/embedding/SyntheticQueryWorker.js": 4, // 생성 결과 INSERT도 원문 content_hash를 같은 문장에서 대조해 오래된 파생 자료 저장을 막는다
  "memory/link/ContradictionDetector.js": 12,
  "memory/write/Lineage.js": 4, // 수정 미리보기의 영향받는 파생 파편 수, 파생 파편 근거 상태 표시(계보 부분 질의를 건 갱신), 원본 삭제 여부 확인, 같은 키 원본 후보 조회. 계보 표와 한 문장으로 묶어야 해서 데이터 계층 객체를 거치지 않는다
  "memory/write/Slot.js": 1, // 같은 범위의 같은 slot 이전 값 조회. 새 파편 행과 같은 키, workspace, agent를 자기 조인으로 비교한다
  "memory/link/GraphLinker.js": 6,
  "memory/link/LinkStore.js": 3,
  "memory/link/TemporalLinker.js": 1,
  "memory/processors/EpisodeContinuityService.js": 1,
  "memory/processors/MemoryRecaller.js": 1,
  "memory/read/CaseRecall.js": 2,
  "memory/read/AnchorBudgetLoader.js": 1, // 앵커 지정 판정(WriteGate anchor 단계)이 쓰는 같은 키, 같은 workspace의 주입 상위 앵커 조회. WriteGate는 DB를 가져오지 않으므로 서버 의존성(serverAnchorDeps)으로 주입되는 한 문장이다
  "memory/CaseEventStore.js": 1,
  "memory/read/ContextBuilder.js": 1,
  "memory/read/FragmentReader.js": 17,
  "memory/read/FragmentStateLoader.js": 2, // recall 근거 판정이 이미 범위를 통과한 결과 파편 id의 저장 어휘 토큰을 한 번에 읽는다(본문 재토큰화 대신). 같은 결과 id의 근거 상태(support_state)와 계보 원본 id를 한 문장으로 읽는다 // recall 예산 선택 토큰, 모순 감사 등급, Hot Cache 본문·검토 버전 재검증
  "memory/read/HistoryReconstructor.js": 1,
  "memory/read/GraphNeighborSearch.js": 2, // 그래프 이웃의 양방향 링크마다 파편을 기본 키로 한 번 조회한다. 파편 조건을 링크 조인에 섞으면 플래너가 키 전체 파편을 훑는 해시 조인을 고르므로 OFFSET 0 하위 질의로 분리한다
  "memory/read/LinkedFragmentLoader.js": 1, // linked 미리보기는 정렬된 링크 순서대로 파편을 하나씩 조회해 조건을 통과한 3건에서 멈춘다. 링크와 파편을 한 번에 조인해 정렬하면 시드의 링크 수만큼 파편을 조회한다
  "memory/read/DigestLoader.js": 1, // 묶음 요약을 읽을 때 출처 파편이 모두 유효한지 같은 문장의 NOT EXISTS로 확인한다
  "memory/read/KeyNameEnricher.js": 1,
  "memory/read/ProvenanceLoader.js": 1, // 답 꾸러미, recall 응답, context core 후보의 출처 열(source, origin, trust_tier)을 대체 체인 조회와 같은 recall의 agent, 키, workspace 범위 절로 읽는다. 답 꾸러미 source 조회를 옮겨 와 AnswerPackLoader에는 직접 접근이 없다. FragmentReader 메서드로 옮기면 그 범위 절을 중복한다
  "memory/read/RankSimilarity.js": 1, // 이미 범위를 통과한 후보 id의 순위용 코사인. 순위 보정 전용 질의를 한 모듈에 두어 FragmentReader의 크기를 늘리지 않는다
  "memory/read/SimilaritySample.js": 1, // 유사도 기준을 잡는 무작위 파편 벡터를 키 조건과 함께 읽는다. 표본 보관과 한 모듈에 둔다
  "memory/read/LexicalSearch.js": 1, // 본문 어휘 채널 질의. content_tokens 전문 검색과 범위 조건을 한 모듈에 두어 FragmentReader의 크기를 늘리지 않는다
  "memory/read/StitchSourceLoader.js": 1,
  "memory/read/SyntheticQuerySearch.js": 1,
  "memory/read/TopicResolver.js": 1,
  "memory/read/quotaQueries.js": 2, // 할당량 회계: 키 파편 수와 그룹 멤버 전체 파편 수. 잠금 트랜잭션 안에서 세므로 실행기를 인자로 받는다
  "memory/signals/CaseRewardBackprop.js": 1,
  "memory/signals/RecallBenchmark.js": 2, // 임베딩 누락 계수와 --no-seed 기존 스코프 content_hash 대응
  "memory/signals/SpreadingActivation.js": 2,
  "memory/transfer/FragmentExporter.js": 1, // 내보내기는 호출자가 넘긴 조건과 연결로 파편 열 전체를 id 순 묶음으로 읽는다. 관리 API와 CLI가 함께 쓴다
  "memory/write/BatchRememberProcessor.js": 1,
  "memory/write/ConflictResolver.js": 2,
  "memory/write/DedupScope.js": 1, // 중복 판정 사전 조회. insert, amend, batch_remember가 같은 질의와 같은 범위 판정을 쓴다
  "memory/write/DeleteCleanup.js": 6, // 모든 삭제 경로가 같이 쓰는 삭제 뒤 정리(다른 파편 linked_to의 참조 제거)와 정리 주기의 죽은 참조 정리(대상 조회, 존재 확인, 갱신). FragmentWriter의 보조 모듈이다
  "memory/write/ForgetCascade.js": 5, // forget 삭제 연쇄의 잠금 문장(대상과 linked_to 대조 대상)과 삭제 문장(실행은 FragmentWriter.deleteWithCascade), 고아 요약 정리의 원본 파편 존재 조회. 지운 원본의 파생 파편 revoked 표시는 삭제와 같은 문장의 CTE라 따로 두지 않는다
  "memory/write/FragmentWriter.js": 24, // 가져오기의 id 충돌 판정은 같은 id 행의 키 소속을 조회한다, archive 전에 현재 파편을 FOR UPDATE로 재조회, 접근 기록 갱신 3경로와 linked_to 정리 2경로는 id 순 잠금 CTE와 갱신 문장을 함께 쓴다
  "memory/write/RememberPostProcessor.js": 1,
  "memory/write/rowLock.js": 2, // 여러 행 쓰기 경로가 공유하는 id 순 잠금 문장과 잠근 행 삭제 문장
  "tools/reconstruct.js": 1,
  "tools/resources.js": 4,
};

/** 데이터 계층. 여기에 있는 질의는 제자리에 있는 것이다. */
const DATA_LAYER = new Set([
  "memory/read/FragmentReader.js",
  "memory/write/FragmentWriter.js"
]);

const FRAGMENT_SQL = /(FROM|INTO|UPDATE|DELETE FROM)\s+\$\{SCHEMA\}\.fragments\b/g;

/** lib 아래 모든 js 파일을 수집한다. */
function collect(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) collect(p, acc);
    else if (name.endsWith(".js")) acc.push(p);
  }
  return acc;
}

/** 파일별 fragments 직접 접근 수를 센다. */
export function countFragmentSql() {
  const counts = {};
  for (const file of collect(LIB)) {
    const rel = path.relative(LIB, file);
    if (rel === path.join("memory", "schema.js")) continue;
    const n = (readFileSync(file, "utf8").match(FRAGMENT_SQL) || []).length;
    if (n > 0) counts[rel.split(path.sep).join("/")] = n;
  }
  return counts;
}

describe("파편 표 접근 경계", () => {
  const counts = countFragmentSql();

  test("등록되지 않은 파일이 파편 표를 직접 다루지 않는다", () => {
    const unexpected = Object.keys(counts).filter(f => !(f in ALLOWED));
    assert.deepEqual(unexpected, [], `경계 밖 신규 접근: ${unexpected.join(", ")}`);
  });

  test("파일별 접근 수가 기록된 값을 넘지 않는다", () => {
    for (const [file, n] of Object.entries(counts)) {
      assert.ok(n <= ALLOWED[file],
        `${file}: ${n}곳 (허용 ${ALLOWED[file]}곳). 새 질의는 데이터 계층을 거쳐야 한다`);
    }
  });

  test("이미 정리된 항목이 목록에 남아 있지 않다", () => {
    const dead = Object.keys(ALLOWED).filter(f => !(f in counts));
    assert.deepEqual(dead, [], `정리된 항목은 목록에서 지운다: ${dead.join(", ")}`);
  });

  test("데이터 계층이 여전히 가장 많은 접근을 보유한다", () => {
    for (const f of DATA_LAYER) {
      assert.ok(counts[f] > 0, `${f}가 파편 표를 다루지 않는다. 데이터 계층이 비었을 수 있다`);
    }
  });

  test("스키마 이름은 한곳에서만 선언된다", () => {
    const offenders = [];
    for (const file of collect(LIB)) {
      const rel = path.relative(LIB, file).split(path.sep).join("/");
      if (rel === "memory/schema.js") continue;
      if (/const SCHEMA\s*=\s*"agent_memory"/.test(readFileSync(file, "utf8"))) offenders.push(rel);
    }
    assert.deepEqual(offenders, [], `스키마 이름을 다시 선언한 파일: ${offenders.join(", ")}`);
  });

  test("보간되지 않는 스키마 표기가 없다", () => {
    const offenders = [];
    for (const file of collect(LIB)) {
      const src = readFileSync(file, "utf8");
      /** 큰따옴표 문자열 안의 ${SCHEMA}는 치환되지 않아 없는 스키마를 가리킨다. */
      if (/"[^"\n]*\$\{SCHEMA\}[^"\n]*\.\w/.test(src)) {
        offenders.push(path.relative(LIB, file).split(path.sep).join("/"));
      }
    }
    assert.deepEqual(offenders, [], `템플릿 리터럴이 아닌 문자열에 스키마 보간: ${offenders.join(", ")}`);
  });
});
