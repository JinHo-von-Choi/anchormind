/**
 * 키 격리 표현 단일화 가드
 *
 * 작성자: 최진호
 * 작성일: 2026-08-28
 *
 * 격리 절을 동적으로 조립하는 지점은 전부 keyScope 모듈을 거쳐야 한다. 새 질의를
 * 쓸 때 어느 표현이 맞는지 다시 판단하는 상황을 막는 것이 목적이다.
 *
 * 고정 위치 파라미터로 격리 조건을 박아 넣은 질의는 예외로 둔다. 조건이 무조건
 * 붙고 파라미터 번호가 질의마다 정해져 있어 판단의 여지가 없기 때문이다. 아래
 * 허용 목록에 파일별 개수로 적어 두었고, 개수가 늘면 시험이 실패한다.
 *
 * 격리가 아닌 질의도 예외다. 할당량 회계, 그룹 멤버십 조회, 멱등키 범위 판정은
 * 대상이 다른 별개 연산이므로 격리 생성기를 쓰면 오히려 의미가 틀어진다.
 */

import { test, describe } from "node:test";
import assert             from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath }  from "node:url";
import path               from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB  = path.resolve(HERE, "..", "..", "lib");

/**
 * 격리 조건을 직접 쓴 지점이 남아 있어도 되는 파일과 그 개수.
 *
 * 값을 올리려면 그 지점이 왜 생성기를 쓸 수 없는지 판단이 선행돼야 한다.
 * 판단 없이 숫자만 올리면 이 가드는 의미를 잃는다.
 */
const ALLOWED = {
  /** 고정 위치 파라미터로 격리를 박은 질의와 격리가 아닌 회계·멤버십 질의 */
  "admin/ApiKeyStore.js": 4, // 키 삭제 전 그 키의 파편, 휴지통, 재공고화 이력 수를 세는 회계 질의 3곳, 그룹 멤버 행 삭제
  "admin/jobs/job-finalize.js": 11, // 관리자가 고른 두 키 사이에서 별칭, 보존 정책, 요약, 사례를 옮기고 되돌리는 질의. 요청 키의 기억 격리 조건이 아니다
  "admin/jobs/job-plan.js": 3, // 보존 정책 행과 파편의 같은 키 비교, 같은 사례의 같은 키 비교, 재통합 이력 수. 관리자 작업의 미리보기다
  "admin/jobs/job-rows.js": 1, // 그룹 상한을 확인하려고 키가 속한 그룹을 읽는 멤버십 질의
  "admin/workspace-overview.js": 1, // 관리 화면이 고른 키의 재통합 이력 수
  "keys/workspace-alias.js": 1, // 별칭 표의 그 키에 원래 이름의 유효 파편이 남았는지 본다. 마스터 키는 NULL이라 같은 값 비교를 쓴다
  "tools/workspace-missing.js": 1, // 경로의 마지막 폴더와 같은 이름의 workspace가 그 키에 있는지 본다. 마스터 키는 NULL이라 같은 값 비교를 쓴다
  "admin/RetentionPolicyStore.js": 11, // 보존 정책 표(key_retention_policies)를 그 키 한 개로 읽고 고치고 workspace 병합 때 옮기는 관리 질의, 범위 설정 화면과 미리보기가 그 키의 파편 수를 세는 집계. 기억 격리 조건이 아니다
  "memory/consolidate/RetentionGuard.js": 2, // 보존 정책 표에서 파편 행(또는 요청 키)과 같은 키의 manual 행을 찾는다. 요청 키를 바인딩하는 기억 격리 조건이 아니다
  "admin/WorkspaceAliasStore.js": 4, // 별칭 표를 그 키로 읽고 고치는 질의 3곳, 별칭 후보를 한 키로 세는 질의
  "keys/policy.js": 1, // workspace 별칭 표를 그 키로 읽는 정책 조회. 기억 격리 조건이 아니다
  "admin/ApiKeyLifecycleStore.js": 2,
  "admin/ToolCallUsage.js": 1, // 키별 사용량 회계(api_key_usage)를 그 키 한 개로 읽는다. 기억 격리 조건이 아니다 // 회전과 폐기가 api_key_secrets 행을 그 키로 고르는 갱신 2곳(기억 격리 조건이 아님)
  "admin/admin-keys.js": 1,
  "admin/group-access.js": 6, // 최근에 이 키의 기억을 읽은 키를 세는 집계, 그룹 멤버 행을 요청 키(m1.key_id)와 대상 멤버(key_id)로 고르는 멤버십 질의, 키별 공유 읽기 감사(그 키 소유 파편을 읽은 다른 키). 파편 격리 조건이 아니다
  "memory/CaseEventStore.js": 2,
  "memory/consolidate/MemoryConsolidator.js": 3,
  "memory/consolidate/DigestBuilder.js": 1, // 묶음 요약 생성이 GROUP BY로 고른 묶음의 키 값을 고정 위치($1)로 다시 고른다. 접근 격리가 아니라 같은 묶음 재조회다 // linked_to 교체는 잠금 문장과 갱신 문장이 같은 키 조건을 고정 위치로 쓴다
  "memory/link/ContradictionDetector.js": 2,
  "memory/read/FragmentReader.js": 1,
  "memory/read/GraphNeighborSearch.js": 1,
  "memory/read/quotaQueries.js": 2, // 할당량 회계: 키 자신의 파편 수, 키가 속한 그룹 멤버십 행
  "memory/signals/SearchParamAdaptor.js": 1,
  "memory/write/FragmentWriter.js": 4,
  "memory/consolidate/SessionLessons.js": 2, // 사례의 키와 사건, 이미 제안한 교훈의 키를 같은 키로 비교한다(ce.key_id, f.key_id). 정리 주기가 사례 단위로 도는 내부 질의라 요청 키 바인딩이 아니다
  "memory/consolidate/LessonProbe.js": 2, // 교훈 자기 점검이 벡터 이웃 가운데 교훈과 같은 키의 파편만 남긴다(c.key_id IS NOT DISTINCT FROM f.key_id). 요청 키 바인딩이 아니라 두 행의 같은 키 비교다
  "tools/recurring-mistakes.js": 1, // 키별 하루 합계(usage_daily_counts)에서 그 키 한 개의 거부 횟수를 읽는다. 기억 격리 조건이 아니다
  "memory/write/Slot.js": 1, // 같은 slot의 이전 값을 새 파편 행과 자기 조인으로 고른다(o.key_id IS NOT DISTINCT FROM n.key_id). 요청 키를 바인딩하는 격리 조건이 아니라 두 행의 같은 키 비교다
  "symbolic/ClaimStore.js": 4,
};

/** 격리 조건을 직접 쓴 것으로 보이는 줄인지 판정한다. */
function isRawScopeLine(line) {
  if (!/key_id/.test(line)) return false;
  if (/keyScope(Clause|Scalar|Group|Nullable|Condition)/.test(line)) return false;
  if (!/key_id\s*(=\s*ANY\(|IS NOT DISTINCT FROM|=\s*\$)/.test(line)) return false;
  if (/DO UPDATE|ON CONFLICT/.test(line)) return false;
  if (/^\s*(\*|\/\*|\/\/)/.test(line)) return false;
  if (/logWarn|logInfo|logError/.test(line)) return false;
  return true;
}

/** lib 아래 모든 js 파일을 수집한다. */
function collect(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) collect(p, acc);
    else if (name.endsWith(".js") && p !== path.join(LIB, "memory", "keyScope.js")) acc.push(p);
  }
  return acc;
}

/** 파일별 잔여 지점 수를 센다. */
export function countRawScopeSites() {
  const counts = {};
  for (const file of collect(LIB)) {
    const rel = path.relative(LIB, file);
    const n   = readFileSync(file, "utf8").split("\n").filter(isRawScopeLine).length;
    if (n > 0) counts[rel] = n;
  }
  return counts;
}

describe("키 격리 표현 단일화", () => {
  const counts = countRawScopeSites();

  test("허용 목록에 없는 파일에는 직접 작성한 격리 조건이 없다", () => {
    const unexpected = Object.keys(counts).filter(f => !(f in ALLOWED));
    assert.deepEqual(unexpected, [], `생성기를 쓰지 않은 파일: ${unexpected.join(", ")}`);
  });

  test("허용 파일의 잔여 지점이 기록된 수를 넘지 않는다", () => {
    for (const [file, n] of Object.entries(counts)) {
      assert.ok(n <= ALLOWED[file], `${file}: ${n}곳 (허용 ${ALLOWED[file]}곳). 새 지점은 생성기를 써야 한다`);
    }
  });

  test("허용 목록에 죽은 항목이 없다", () => {
    const dead = Object.keys(ALLOWED).filter(f => !(f in counts));
    assert.deepEqual(dead, [], `이미 정리된 항목은 목록에서 지운다: ${dead.join(", ")}`);
  });

  test("판정기가 생성기 호출을 잔여 지점으로 세지 않는다", () => {
    assert.equal(isRawScopeLine('const c = keyScopeScalar(params, "key_id", keyId);'), false);
    assert.equal(isRawScopeLine("      query += ` AND key_id = $${params.length}`;"), true);
  });
});
