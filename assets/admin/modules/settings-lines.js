/**
 * Memento MCP Admin Console: 다른 화면에 붙는 설정 한 줄
 *
 * 기능을 보고 있는 자리에서 지금 설정을 읽고 그 질문으로 바로 갈 수 있게 한다. 설정을 볼 권한이 없으면 아무것도
 * 보이지 않는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { api }                                  from "./api.js";
import { state, navigate }                      from "./state.js";
import { el, put, button, can }                 from "./fragment-ui.js";
import { fmt }                                  from "./format.js";
import { model, phraseOf, questionBy, savedValue, setData } from "./settings-model.js";

const FRESH_MS = 30_000;

let loading = null;

/**
 * 질문과 지금 값을 읽는다. 여러 줄이 함께 불러도 요청은 한 번이다.
 *
 * @returns {Promise<object|null>} 볼 수 없으면 null
 */
export function loadSettingLines() {
  if (!can("settings.read")) return Promise.resolve(null);
  if (model.data && Date.now() - model.loadedAt < FRESH_MS) return Promise.resolve(model.data);
  loading ??= api("/settings?brief=1").then((res) => {
    loading = null;
    /** 기다리는 사이 설정 화면을 열었으면 그 화면이 받은 전체 응답을 그대로 둔다 */
    if (!res.ok || !res.data?.values) return null;
    if (state.currentView !== "settings") setData(res.data);
    return model.data;
  });
  return loading;
}

const openQuestion = (q) => navigate("settings", { topic: q.topic, at: `st-q-${q.id}` });

/** 자료를 받은 뒤에 채워지는 한 줄 */
function lazyLine(fill) {
  const line = el("p", "st-line");
  line.hidden = true;
  void loadSettingLines().then((data) => {
    if (!data) return;
    fill(line, data);
    line.hidden = false;
  });
  return line;
}

/**
 * 질문 하나의 지금 값을 문장으로 보여 준다.
 *
 * @param {string} id 질문 id
 * @param {string} template 예: "휴지통에 넣은 기억은 {v} 완전히 지운다."
 */
export function settingLine(id, template) {
  return lazyLine((line) => {
    const q = questionBy(id);
    put(line, document.createTextNode(template.replace("{v}", phraseOf(q, savedValue))), button("바꾸기", () => openQuestion(q), "st-link"));
  });
}

/** 기본값과 다른 설정의 수와 모든 설정으로 가는 단추 */
export function changedSettingsLine() {
  return lazyLine((line, data) => {
    const count = data.changed ?? data.settings.filter((s) => s.help !== undefined && (s.exposure === "secret" ? s.set : !s.isDefault)).length;
    put(line, document.createTextNode(`기본값과 다른 설정 ${fmt(count)}개`), button("모든 설정에서 보기", () => navigate("settings", { view: "all", filter: "changed" }), "st-link"));
  });
}
