/**
 * Memento MCP Admin Console: 검색용 벡터를 만드는 모델 바꾸기
 *
 * 모델을 바꾸면 저장된 기억의 벡터를 모두 다시 만들어야 하므로, 값만 저장하지 않고 작업으로 진행한다. 새 모델에
 * 연결해 다시 만들 개수와 걸릴 시간을 먼저 보여 주고, 벡터가 모두 준비된 뒤에 재시작해서 바꾼다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { api }                              from "./api.js";
import { onViewCleanup }                    from "./state.js";
import { el, put, button, select }          from "./fragment-ui.js";
import { fmt }                              from "./format.js";
import { showToast, showModal, closeModal } from "./ui.js";
import { model }                            from "./settings-model.js";
import { errorText, withProof }             from "./settings-auth.js";
import { sealGuide }                        from "./settings-llm.js";
import { waitForRestart }                   from "./settings-restart.js";

const POLL_MS = 3_000;

const nameOf = ({ provider, model: name, dimensions }) => `${provider} ${name}, ${fmt(dimensions)}차원`;

function durationText(seconds) {
  if (seconds < 60) return "1분 안";
  if (seconds < 3_600) return `약 ${fmt(Math.ceil(seconds / 60))}분`;
  return `약 ${fmt(Number((seconds / 3_600).toFixed(1)))}시간`;
}

const call = (path, body = {}) => withProof((proof) => api(path, { method: "POST", body: { ...body, proof } }));

/* 새 모델 고르기 */

function input(label, { type = "text", placeholder = "", hint = "" } = {}) {
  const node = el("input", "st-input");
  node.type = type;
  node.placeholder  = placeholder;
  node.autocomplete = "off";
  const wrap = put(el("label", "st-field"), el("span", "", label), node, hint ? el("small", "", hint) : null);
  return { node, wrap };
}

function targetForm({ onStarted, onCancel }) {
  const { providers, provider } = model.data.embedding;
  const form     = el("form", "st-form");
  const pick     = select(providers.map((p) => [p, p]), provider, "제공자", "st-input");
  const name     = input("모델", { placeholder: "비우면 제공자의 기본 모델" });
  const dims     = input("차원 수", { type: "number", placeholder: "비우면 모델이 정한 값" });
  const address  = input("주소", { type: "url", placeholder: "비우면 제공자의 기본 주소" });
  const key      = input("API 키", { type: "password", hint: "제공자나 주소를 바꾸면 새 주소에서 쓸 키를 넣는다. 그대로면 비워 둔다." });
  const out      = el("div", "");
  out.setAttribute("role", "status");
  const values = () => ({
    EMBEDDING_PROVIDER: pick.value, EMBEDDING_MODEL: name.node.value.trim(), EMBEDDING_DIMENSIONS: dims.node.value.trim(),
    EMBEDDING_BASE_URL: address.node.value.trim(), EMBEDDING_API_KEY: key.node.value.trim()
  });
  const check = button("연결하고 계산하기", null, "st-btn");
  check.type = "submit";
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    check.disabled  = true;
    out.textContent = "새 모델에 연결하는 중. 모델을 처음 쓰면 내려받느라 시간이 걸린다.";
    const res = await call("/settings/embedding/preview", { values: values() });
    check.disabled  = false;
    out.textContent = "";
    if (!res.ok) { put(out, el("p", "st-problem", errorText(res))); return; }
    put(out, previewBox(res.data, async () => {
      const started = await call("/settings/embedding", { values: values() });
      if (!started.ok) { showToast(errorText(started), "error"); return; }
      onStarted(started.data);
    }));
  });
  return put(form, put(el("label", "st-field"), el("span", "", "제공자"), pick), name.wrap, dims.wrap, address.wrap,
    model.data.canSeal ? key.wrap : sealGuide("API 키를"), put(el("div", "st-row"), check, button("취소", onCancel, "st-link")), out);
}

function previewBox(preview, onStart) {
  const box = el("div", "st-pre");
  put(box, el("h4", "", nameOf(preview)));
  if (preview.same) return put(box, el("p", "", "지금 쓰는 모델과 같다."));
  put(box, el("p", "", `벡터 ${fmt(preview.total)}개를 다시 만든다. ${durationText(preview.seconds)} 걸린다.`),
    preview.paid ? el("p", "st-no", "사용량만큼 요금을 받는 제공자다. 저장된 기억의 본문 전체가 전송된다.") : null,
    preview.address ? el("p", "", `저장된 기억의 본문을 보내는 곳: ${preview.address}`) : null,
    el("p", "", "만드는 동안 검색은 지금 벡터를 쓴다. 모두 끝나면 적용할 시점을 고른다."),
    button("벡터 다시 만들기", onStart, "st-btn main"));
  return box;
}

/* 진행 상태 */

const PHASE = { fill: "벡터를 만드는 중", index: "색인을 만드는 중" };

function progressText({ progress = {} }) {
  const total = progress.total ?? 0;
  const done  = progress.done ?? 0;
  const rate  = total > 0 ? ` (${Math.floor((done / total) * 100)}%)` : "";
  return `${PHASE[progress.phase] ?? PHASE.fill}: ${fmt(done)} / ${fmt(total)}개${rate}`;
}

function confirmDrop(id, act) {
  showModal("이전 벡터 지우기", put(el("div", ""), el("p", "", "저장 공간을 비운다. 지운 뒤에 이전 모델로 돌아가려면 벡터를 모두 다시 만들어야 한다.")),
    [{ label: "지우기", cls: "btn-danger", handler: () => { closeModal(); act(id, "drop-previous"); } }], { cancelLabel: "취소" });
}

function jobBox(job, act, apply) {
  const box = el("div", "st-pre");
  const bar = el("div", "st-row");
  if (job.status === "running") {
    put(bar, button("멈추기", () => act(job.id, "pause"), "st-btn"), button("취소하고 지우기", () => act(job.id, "cancel"), "st-link"));
    return put(box, el("h4", "", `새 모델: ${nameOf(job)}`), el("p", "", progressText(job)), bar);
  }
  if (job.status === "paused") {
    put(bar, button("이어서 만들기", () => act(job.id, "resume"), "st-btn"), button("취소하고 지우기", () => act(job.id, "cancel"), "st-link"));
    return put(box, el("h4", "", `새 모델: ${nameOf(job)}`), el("p", "", `멈춤. ${progressText(job)}`),
      job.error ? el("p", "st-problem", `멈춘 이유: ${job.error}`) : null, bar);
  }
  if (job.status === "ready") {
    put(bar, button("서버를 재시작하고 새 모델 쓰기", () => apply(job.id), "st-btn main"), button("취소하고 지우기", () => act(job.id, "cancel"), "st-link"));
    return put(box, el("h4", "", `새 모델: ${nameOf(job)}`), el("p", "st-ok", `새 벡터 ${fmt(job.progress?.done ?? 0)}개를 모두 만들었다.`), bar);
  }
  if (!job.hasPrevious) return null;
  put(bar, button("이전 벡터 지우기", () => confirmDrop(job.id, act), "st-btn"));
  return put(box, el("p", "", "바꾸기 전 모델의 벡터가 남아 있다. 바꾼 기록에서 되돌리면 바로 이전 모델로 검색한다."), bar);
}

/** 질문 "검색용 벡터를 만드는 모델" */
export function embeddingControl(q, { locked }) {
  const box   = el("div", "");
  let   open  = false;
  let   timer = null;
  const act = async (id, action) => {
    const res = await call(`/settings/embedding/${id}/${action}`);
    if (!res.ok && !res.cancelled) showToast(errorText(res), "error");
    await refresh();
  };
  const apply = async (id) => {
    const res = await call(`/settings/embedding/${id}/apply`);
    if (!res.ok) { if (!res.cancelled) showToast(errorText(res), "error"); return; }
    if (res.data.restarting) await waitForRestart({ target: res.data.id });
    else showToast("저장했다. 서버를 다시 시작하면 새 모델을 쓴다", "success");
  };
  async function refresh() {
    const res = await api("/settings/embedding");
    if (!res.ok) return;
    model.data.rebuild = res.data.rebuild;
    draw();
  }
  function draw() {
    const job     = model.data.rebuild;
    const running = job && job.status !== "swapped";
    box.textContent = "";
    put(box, el("p", "st-now", nameOf(model.data.embedding)), job ? jobBox(job, act, apply) : null);
    if (!running && !locked) {
      put(box, open
        ? targetForm({ onStarted: (started) => { open = false; model.data.rebuild = started; draw(); }, onCancel: () => { open = false; draw(); } })
        : button("모델 바꾸기", () => { open = true; draw(); }, "st-btn"));
    }
    clearTimeout(timer);
    if (job?.status === "running") timer = setTimeout(() => { if (box.isConnected) void refresh(); }, POLL_MS);
  }
  onViewCleanup(() => clearTimeout(timer));
  draw();
  return { node: box, update: () => {} };
}
