/**
 * 저장한 설정의 우선순위 시험
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * 화면에서 저장한 값이 환경 변수보다 먼저 쓰이고, 저장한 값을 지우면 환경 변수 값으로, 환경 변수도 없으면
 * 기본값으로 돌아가는지 본다. 재시작이 필요한 항목은 실행 중에 바뀌지 않아야 한다.
 */

import { afterEach, describe, it } from "node:test";
import assert                      from "node:assert/strict";

import { applyValues, resetOverlay } from "../../lib/settings/overlay.js";
import { envForRestart }              from "../../lib/settings/boot-env.js";
import { auditDetail }               from "../../lib/settings/service.js";
import { sanitizeAuditDetail }       from "../../lib/logging/audit-event.js";
import { isLive }                    from "../../config/settings.js";
import { describeSwitches }          from "../../config/switches.js";

const NAME    = "MEMENTO_CONTENT_OVERFLOW";
const RESTART = "MEMENTO_TRUSTED_PROXIES";

const inEffect = () => describeSwitches(process.env).find((s) => s.name === NAME).value;

afterEach(() => {
  resetOverlay();
  delete process.env[NAME];
  delete process.env[RESTART];
});

describe("설정의 우선순위", () => {
  it("저장한 값, 환경 변수, 기본값 순으로 쓴다", () => {
    process.env[NAME] = "truncate";
    applyValues(new Map([[NAME, "reject"]]), isLive);
    assert.equal(inEffect(), "reject", "저장한 값이 환경 변수보다 먼저다");
    applyValues(new Map(), isLive);
    assert.equal(inEffect(), "truncate", "저장한 값을 지우면 환경 변수를 쓴다");
  });

  it("환경 변수가 없는 항목은 저장한 값을 지우면 기본값으로 돌아간다", () => {
    applyValues(new Map([[NAME, "truncate"]]), isLive);
    assert.equal(inEffect(), "truncate");
    applyValues(new Map(), isLive);
    assert.equal(inEffect(), "reject");
  });

  it("재시작이 필요한 항목은 실행 중에 바꾸지 않는다", () => {
    process.env[RESTART] = "127.0.0.1";
    assert.deepEqual(applyValues(new Map([[RESTART, "10.0.0.1"]]), isLive), []);
    assert.equal(process.env[RESTART], "127.0.0.1");
  });
});

describe("화면에서 재시작할 때 넘기는 환경 변수", () => {
  it(".env에서 받은 값은 지금의 .env 값으로 바꾸고, 다른 곳에서 받은 값은 그대로 둔다", () => {
    const boot = { POSTGRES_USER: "owner", RATE_LIMIT_PER_KEY: "100", PORT: "8080", PATH: "/bin" };
    const file = { POSTGRES_USER: "owner", RATE_LIMIT_PER_KEY: "100", PORT: "3000" };

    assert.deepEqual(envForRestart(boot, file, { POSTGRES_USER: "app", PORT: "4000" }), { POSTGRES_USER: "app", PORT: "8080", PATH: "/bin" });
    assert.deepEqual(envForRestart(boot, file, null), boot);
  });
});

describe("설정 변경의 감사 기록", () => {
  it("감사 기록이 받는 형태로 이전 값과 새 값을 남기고, 비밀값은 남기지 않는다", () => {
    const changes = auditDetail([
      { name: "RATE_LIMIT_PER_KEY", before: null, after: { value: "200" } },
      { name: "OPENAI_API_KEY", before: null, after: { value: "sk-plain", sealed: false } }
    ]);
    assert.deepEqual(sanitizeAuditDetail({ changes }).changes, [
      "RATE_LIMIT_PER_KEY: (기본값) -> 200",
      "OPENAI_API_KEY: (기본값) -> (비밀값)"
    ]);
  });
});
