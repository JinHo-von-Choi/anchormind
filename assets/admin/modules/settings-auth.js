/**
 * Memento MCP Admin Console: 중요한 설정을 바꾸기 전 다시 인증
 *
 * 서버가 403 step_up_required로 답하면 TOTP, 비밀번호, 마스터 키 가운데 서버가 정한 것을 받아 같은 요청을 다시 보낸다.
 * 입력한 값은 요청 한 번에만 쓰고 저장하지 않는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { el, put }                 from "./fragment-ui.js";
import { showModal, closeModal }   from "./ui.js";
import { secondFactorFields }      from "./auth.js";

const ASK = {
  master_key: { label: "마스터 키", type: "password", autocomplete: "off", read: (v) => ({ masterKey: v }) },
  totp      : { label: "TOTP 코드 6자리 또는 복구 코드", type: "text", autocomplete: "one-time-code", read: secondFactorFields },
  password  : { label: "비밀번호", type: "password", autocomplete: "current-password", read: (v) => ({ password: v }) }
};

/**
 * 다시 인증하는 입력 칸. method가 none이면 null이다.
 *
 * @param {string} method
 * @returns {{ node: HTMLElement, input: HTMLInputElement, read: () => object|undefined }|null}
 */
export function proofField(method) {
  const ask = ASK[method];
  if (!ask) return null;
  const wrap  = el("label", "st-field");
  const input = el("input", "st-input");
  input.type         = ask.type;
  input.autocomplete = ask.autocomplete;
  put(wrap, el("span", "", ask.label), input, el("small", "", "보안에 영향을 주는 동작이라 다시 확인한다. 한 번 확인하면 5분 동안 다시 묻지 않는다."));
  return { node: wrap, input, read: () => (input.value.trim() === "" ? undefined : ask.read(input.value.trim())) };
}

/** 다시 인증 창을 띄운다. 취소하면 null */
function askProof(method, message) {
  return new Promise((resolve) => {
    const field = proofField(method);
    const form  = el("form", "");
    let   done  = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      watch.disconnect();
      resolve(value);
    };
    const submit = () => {
      const proof = field.read();
      if (!proof) { field.input.focus(); return; }
      finish(proof);
      closeModal();
    };
    form.addEventListener("submit", (e) => { e.preventDefault(); submit(); });
    const note = el("p", "st-problem", message ?? "");
    note.setAttribute("role", "alert");
    put(form, message ? note : null, field.node);
    /** Esc나 취소로 창이 닫힌 것도 취소로 본다 */
    const watch = new MutationObserver(() => { if (!form.isConnected) finish(null); });
    showModal("다시 확인", form, [{ label: "확인", cls: "btn-primary", handler: submit }], { cancelLabel: "취소" });
    watch.observe(document.getElementById("modal-root"), { childList: true });
    field.input.focus();
  });
}

const wantsProof = (res) => res.status === 403 && ["step_up_required", "step_up_failed"].includes(res.data?.error);

/**
 * 요청을 보내고, 서버가 다시 인증을 요구하면 받아서 다시 보낸다.
 *
 * @param {(proof: object|undefined) => Promise<object>} send
 * @returns {Promise<object>} 마지막 응답. 사람이 취소하면 cancelled가 true다
 */
export async function withProof(send) {
  let res = await send(undefined);
  while (wantsProof(res)) {
    const proof = await askProof(res.data.method, res.data.error === "step_up_failed" ? res.data.message : null);
    if (!proof) return { ok: false, status: 0, cancelled: true };
    res = await send(proof);
  }
  return res;
}

/** 실패한 응답을 화면에 보일 말로 */
export function errorText(res) {
  if (res.cancelled) return "취소했다";
  if (res.data?.message) return res.data.message;
  if (res.status === 403) return "이 동작을 할 권한이 없다";
  if (res.status === 0) return `서버에 연결하지 못했다(${res.error ?? "응답 없음"})`;
  return res.data?.error ?? `HTTP ${res.status}`;
}
