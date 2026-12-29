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
