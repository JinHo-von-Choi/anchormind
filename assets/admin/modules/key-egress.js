/**
 * Memento MCP Admin Console: 키마다 정하는 외부 전송
 *
 * 이 키의 기억을 외부 LLM으로 보낼지를 서버 설정과 함께 한 문장으로 보여 주고 바꾼다. 따로 정하지 않은 키는 서버
 * 설정을 따른다. workspace마다 다르게 정할 수도 있다. 저장은 PATCH /keys/:id/policy의 egress_policy다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { api }                                      from "./api.js";
import { el, put, button, can, failure, select }    from "./fragment-ui.js";
import { fmt }                                      from "./format.js";
import { showToast, showModal, closeModal }         from "./ui.js";
import { phraseOf, questionBy, savedValue }         from "./settings-model.js";
import { loadSettingLines }                         from "./settings-lines.js";

const has = (obj, name) => Object.hasOwn(obj ?? {}, name);

/** 규칙 하나를 고르는 칸의 값으로 바꾼다. */
export function modeOf(rule) {
  if (rule?.local_only === true) return "local";
  if (Array.isArray(rule?.approved_providers)) return rule.approved_providers.length === 0 ? "local" : "some";
  return has(rule, "local_only") || has(rule, "approved_providers") ? "all" : "inherit";
}

/** 고른 값을 저장할 규칙으로 바꾼다. 위의 설정을 따르면 null이다. */
export function ruleOf(mode, providers) {
  if (mode === "local") return { local_only: true };
  if (mode === "some")  return { local_only: false, approved_providers: providers };
  return mode === "all" ? { local_only: false, approved_providers: null } : null;
}

/**
 * 키의 외부 전송을 말로 바꾼다.
 *
 * @param {object|null} policy
 * @param {string|null} server 서버 설정을 문장에 넣을 말. 볼 수 없으면 null
 */
export function egressSentence(policy, server) {
  const mode  = modeOf(policy);
  const own   = Object.keys(policy?.workspaces ?? {}).length;
  const extra = own > 0 ? ` workspace ${fmt(own)}곳은 다르게 정했다.` : "";
  if (mode === "local") return `이 키의 기억은 외부 모델로 보내지 않는다.${extra}`;
  if (mode === "some")  return `이 키의 기억은 ${policy.approved_providers.join(", ")}에만 보낸다.${extra}`;
  if (mode === "all")   return `이 키의 기억은 서버가 쓰는 모든 모델로 보낸다.${extra}`;
  return `외부 전송은 서버 설정을 따른다${server ? `(${server})` : ""}.${extra}`;
}

const KEY_MODES = [["inherit", "서버 설정을 따른다"], ["local", "외부 모델로 보내지 않는다"], ["some", "고른 모델로만 보낸다"]];
const WS_MODES  = [["inherit", "이 키의 설정을 따른다"], ["local", "외부 모델로 보내지 않는다"], ["some", "고른 모델로만 보낸다"], ["all", "모든 모델로 보낸다"]];

/** 규칙 하나를 고르는 칸과 제공자 목록 */
function ruleEditor(rule, modes, providers, label) {
  const box   = el("div", "");
  const now   = modeOf(rule);
  const pick  = select(modes.some(([id]) => id === now) ? modes : [...modes, ["all", "모든 모델로 보낸다"]], now, label, "st-input");
  const list  = el("div", "st-row st-fact");
  const known = [...new Set([...providers, ...(rule?.approved_providers ?? [])])];
  const boxes = known.map((name) => {
    const input = el("input", "");
    input.type    = "checkbox";
    input.value   = name;
    input.checked = (rule?.approved_providers ?? []).includes(name);
    put(list, put(el("label", ""), input, document.createTextNode(` ${name}`)));
    return input;
  });
  const draw = () => { list.hidden = pick.value !== "some"; };
  pick.addEventListener("change", draw);
  draw();
  return { node: put(box, pick, list), read: () => ({ mode: pick.value, providers: boxes.filter((b) => b.checked).map((b) => b.value) }) };
}

function workspaceEditor(policy, providers) {
  const box  = el("div", "st-list");
  const rows = [];
  const add  = (name, rule, focus = false) => {
    const input = el("input", "st-input");
    input.type        = "text";
    input.value       = name;
    input.placeholder = "예: finance";
    input.setAttribute("aria-label", "workspace 이름");
    const editor = ruleEditor(rule, WS_MODES, providers, "이 workspace의 외부 전송");
    const entry  = { input, editor };
    const row    = put(el("div", "st-row"), input, editor.node);
    put(row, button("빼기", () => { rows.splice(rows.indexOf(entry), 1); row.remove(); }, "st-link"));
    rows.push(entry);
    more.before(row);
    if (focus) input.focus();
  };
  const more = button("workspace 추가", () => add("", { local_only: true }, true), "st-btn");
  put(box, more);
  for (const [name, rule] of Object.entries(policy?.workspaces ?? {})) add(name, rule);
  return { node: box, rows };
}

/** 고른 내용을 정책으로 바꾼다. 빠진 것이 있으면 { problem }이다. */
function readPolicy(main, workspaces) {
  const own = main.read();
  if (own.mode === "some" && own.providers.length === 0) return { problem: "보낼 모델을 하나 이상 고른다" };
  const out = {};
  for (const { input, editor } of workspaces.rows) {
    const name = input.value.trim();
    const rule = editor.read();
    if (name === "") return { problem: "workspace 이름을 적거나 그 줄을 뺀다" };
    if (rule.mode === "some" && rule.providers.length === 0) return { problem: `${name}: 보낼 모델을 하나 이상 고른다` };
    out[name] = ruleOf(rule.mode, rule.providers) ?? {};
  }
  const policy = { ...ruleOf(own.mode, own.providers), ...(Object.keys(out).length > 0 ? { workspaces: out } : {}) };
  return { policy: Object.keys(policy).length > 0 ? policy : null };
}

async function save(key, policy, onSaved) {
  const res = await api(`/keys/${encodeURIComponent(key.id)}/policy`, { method: "PATCH", body: { egress_policy: policy } });
  if (!res.ok) { showToast(failure("외부 전송 설정을 저장하지 못했다", res), "error"); return false; }
  key.egress_policy = res.data.egress_policy ?? null;
  showToast(egressSentence(key.egress_policy, null), "success");
  onSaved();
  return true;
}

async function openEditor(key, onSaved) {
  const data       = await loadSettingLines();
  const providers  = (data?.providers ?? []).map((p) => p.name);
  const main       = ruleEditor(key.egress_policy, KEY_MODES, providers, "이 키의 외부 전송");
  const workspaces = workspaceEditor(key.egress_policy, providers);
  const problem    = el("p", "st-problem");
  problem.setAttribute("role", "alert");
  const body = put(el("div", "st-review"),
    el("p", "", "요약과 모순 판정처럼 LLM을 부르는 작업에 적용된다. 이 서버와 같은 장비에서 도는 모델은 외부로 보지 않는다."),
    main.node, el("p", "st-field", "workspace마다 다르게 정하기"), workspaces.node, problem);
  showModal(`${key.name}의 외부 전송`, body, [{
    label: "저장", cls: "btn-primary", handler: async () => {
      const next = readPolicy(main, workspaces);
      problem.textContent = next.problem ?? "";
      if (!next.problem && await save(key, next.policy, onSaved)) closeModal();
    }
  }], { cancelLabel: "취소" });
}

/**
 * 키 상세의 "외부 전송" 카드.
 *
 * @param {object} key
 */
export function renderKeyEgressCard(key) {
  const card = el("div", "space-y-2");
  card.id = "key-egress-card";
  const line = el("p", "st-line");
  const note = el("p", "st-line text-slate-400");
  const acts = el("div", "st-row st-line");
  let   server = null;
  const draw = () => {
    line.textContent = egressSentence(key.egress_policy, server?.phrase ?? null);
    note.textContent = server?.off && key.egress_policy ? "서버가 전송 제한을 쓰지 않아 지금은 이 키에 정한 것도 적용되지 않는다." : "";
    acts.textContent = "";
    if (!can("egress.policy")) return;
    put(acts, button("바꾸기", () => openEditor(key, draw), "st-link"));
    if (key.egress_policy && Object.keys(key.egress_policy).length > 0) put(acts, button("서버 설정 따르기", () => save(key, null, draw), "st-link"));
  };
  draw();
  void loadSettingLines().then((data) => {
    if (!data) return;
    server = { phrase: phraseOf(questionBy("egress"), savedValue), off: savedValue("MEMENTO_EGRESS_POLICY") === "off" };
    draw();
  });
  return put(card, el("div", "text-[11px] font-bold text-slate-400 mb-2", "외부 전송"), line, note, acts);
}
