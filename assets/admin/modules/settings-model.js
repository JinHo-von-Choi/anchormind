/**
 * Memento MCP Admin Console: 설정 화면의 값과 저장하지 않은 변경
 *
 * 서버가 준 설정과 질문을 들고 있으면서, 고른 선택지를 저장할 값으로 바꾸고 지금 값을 문장에 들어갈 말로 바꾼다.
 * 화면 요소는 만들지 않는다. 저장하지 않은 변경은 다른 메뉴에 다녀와도 남는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

const nf = new Intl.NumberFormat("ko-KR");

export const model = {
  /** GET /settings 응답 */
  data    : null,
  /** 응답을 받은 때 */
  loadedAt: 0,
  /** 이름 -> 저장할 값. null은 저장한 값을 지운다는 뜻이다 */
  draft   : new Map(),
  /** 고치는 중인 LLM 목록. 손대지 않았으면 null */
  llmRows : null,
  /** 서버가 알려 준 문제 [{ name, message }] */
  problems: []
};

let byName  = new Map();
let ownerOf = new Map();

/** 새 응답을 넣는다. 그사이 서버 값과 같아진 변경은 지운다. 다른 화면이 쓰는 짧은 응답(brief)은 변경을 건드리지 않는다. */
export function setData(data) {
  model.data     = data;
  model.loadedAt = Date.now();
  byName  = new Map(data.settings.map((s) => [s.name, s]));
  ownerOf = new Map(data.questions.flatMap((q) => q.vars.map((name) => [name, q])));
  if (data.brief) return;
  for (const [name, value] of model.draft) {
    const setting = byName.get(name);
    if (!setting || (value !== null && value === setting.value)) model.draft.delete(name);
  }
}

export function clearDraft() {
  model.draft.clear();
  model.llmRows  = null;
  model.problems = [];
}

export const settingBy  = (name) => byName.get(name);
export const questionBy = (id) => model.data.questions.find((q) => q.id === id);

/** 이 환경 변수를 정하는 질문 */
export const questionOf = (name) => ownerOf.get(name);

/* 값 읽기 */

export const savedValue = (name) => byName.get(name)?.value ?? "";

export function draftValue(name) {
  if (!model.draft.has(name)) return savedValue(name);
  const value = model.draft.get(name);
  return value === null ? byName.get(name)?.returnsTo ?? "" : value;
}

/** 값을 바꾼다. 지금 저장된 값과 같으면 변경에서 뺀다. */
export function setDraft(name, value) {
  if (value !== null && value === savedValue(name) && byName.get(name)?.exposure !== "secret") model.draft.delete(name);
  else model.draft.set(name, value);
  model.problems = model.problems.filter((p) => p.name !== name && p.name !== null);
}

export const isPending = (q) => q.vars.some((name) => model.draft.has(name));

/* 선택지 */

const meets = (want, have) => (want === "*" ? have !== "" : (want ?? "") === have);

/** 지금 값에 맞는 선택지의 순번. 없으면 -1 */
export const matchOption = (q, read = draftValue) =>
  (q.options ?? []).findIndex((o) => Object.entries(o.when ?? o.set).every(([name, want]) => meets(want, read(name))));

/** 드문 값은 저장된 값일 때만 선택지로 보인다. */
export function visibleOptions(q) {
  const now = matchOption(q, savedValue);
  return (q.options ?? []).map((option, index) => ({ option, index })).filter(({ option, index }) => !option.rare || index === now);
}

/** 다른 설정이 이 질문의 선택지를 모두 덮는지(외부 서비스를 쓰는 경우). 그러면 고를 수 없다. */
export function lockedOption(q) {
  const now = q.options?.[matchOption(q, savedValue)];
  return Object.values(now?.when ?? {}).includes("*") ? now : null;
}

export function pickOption(q, option) {
  for (const name of q.vars) model.draft.delete(name);
  for (const [name, value] of Object.entries(option.set)) setDraft(name, value ?? "");
}

/** 직접 넣은 숫자. 화면의 단위를 저장 단위로 바꾼다. */
export function setCustom(q, text) {
  const n = Number(text);
  if (String(text).trim() === "" || !Number.isFinite(n)) return false;
  setDraft(q.custom.name, String(Math.round(n * q.custom.scale)));
  return true;
}

export const customNumber = (q, read = draftValue) => {
  const raw = read(q.custom.name);
  return raw === "" ? "" : String(Number((Number(raw) / q.custom.scale).toFixed(2)));
};

/** 기준 시간을 바꿔 둔 서버에서 "1분에"나 "하루"가 틀린 말이 되지 않게 한다. */
export function periodNote(q, read = draftValue) {
  if (!q.period) return null;
  const raw = read(q.period.name);
  if (raw === "" || raw === q.period.normal) return null;
  return `${nf.format(Number(raw) / q.period.scale)}초`;
}

/* 말로 바꾸기 */

const listOf = (raw) => raw.split(",").map((s) => s.trim()).filter(Boolean);
export { listOf };

function choicePhrase(q, read) {
  const index = matchOption(q, read);
  if (index >= 0) return q.options[index].phrase;
  if (q.custom) return q.custom.phrase.replace("{n}", nf.format(Number(customNumber(q, read))));
  return read(q.vars[0]) || "정하지 않음";
}

function originsPhrase(q, read) {
  const list = listOf(read(q.vars[0]));
  if (list.length === 0) {
    const open = q.phrase.open && Object.entries(q.phrase.open.when).every(([name, want]) => read(name) === want);
    return open ? q.phrase.open.text : q.phrase.none;
  }
  return q.phrase.some.replace("{n}", nf.format(list.length)).replace("{list}", list.map((s) => s.replace(/^https?:\/\//, "")).join(", "));
}

function llmPhrase(rows) {
  const names = [...new Set(rows.map((r) => r.provider))];
  if (names.length === 0) return "하지 않고";
  if (names.length === 1) return `${withJosa(names[0], "이")} 맡고`;
  return `${withJosa(names[0], "이")} 맡고 응답하지 않으면 ${withJosa(names.slice(1).join(", "), "이")} 이어받고`;
}

/** 질문의 답을 문장에 넣을 말로 바꾼다. */
export function phraseOf(q, read = draftValue) {
  let text;
  if (q.kind === "origins") text = originsPhrase(q, read);
  else if (q.kind === "llm") text = llmPhrase(read === savedValue ? savedLlmRows() : llmRows());
  else if (q.kind === "embedding") text = model.data.embedding.model;
  else text = choicePhrase(q, read);
  const period = periodNote(q, read);
  return period ? `${text}(${period} 기준)` : text;
}

/** 영문과 숫자로 끝나는 이름을 소리 내어 읽었을 때의 받침. ""는 받침 없음 */
const DIGIT_CODA = { 0: "ㅇ", 1: "ㄹ", 3: "ㅁ", 6: "ㄱ", 7: "ㄹ", 8: "ㄹ" };
const latinCoda  = (ch) => ({ l: "ㄹ", r: "ㄹ" }[ch] ?? ("bcgkmnpqt".includes(ch) ? "ㄱ" : ""));

function codaOf(word) {
  const ch = word.toLowerCase().replace(/[^0-9a-z가-힣]+$/, "").at(-1) ?? "";
  if (/[가-힣]/.test(ch)) {
    const jong = (ch.charCodeAt(0) - 0xAC00) % 28;
    return jong === 8 ? "ㄹ" : jong > 0 ? "ㄱ" : "";
  }
  return /\d/.test(ch) ? DIGIT_CODA[ch] ?? "" : latinCoda(ch);
}

const JOSA = { 이: "가", 은: "는", 을: "를", 으로: "로" };

/** 앞말의 받침에 맞는 조사를 붙인다. josa는 받침이 있을 때의 꼴이다. */
export function withJosa(word, josa) {
  const coda = codaOf(word);
  const bare = coda === "" || (josa === "으로" && coda === "ㄹ");
  return word + (bare ? JOSA[josa] : josa);
}

/**
 * 주제의 요약 문장을 조각으로 나눈다.
 *
 * @param {string} say
 * @returns {Array<{ text: string, q?: object, pending?: boolean }>}
 */
export function sentenceParts(say) {
  const parts = [];
  let   last  = 0;
  for (const m of say.matchAll(/\{(\w+)(?:\|([^}]+))?\}/g)) {
    if (m.index > last) parts.push({ text: say.slice(last, m.index) });
    const q    = questionBy(m[1]);
    const text = phraseOf(q);
    parts.push({ text, q, pending: isPending(q) });
    if (m[2]) parts.push({ text: withJosa(text, m[2]).slice(text.length) });
    last = m.index + m[0].length;
  }
  if (last < say.length) parts.push({ text: say.slice(last) });
  return parts;
}

const MS_UNITS = [[86_400_000, "일"], [3_600_000, "시간"], [60_000, "분"], [1_000, "초"]];

function numberText(value, unit) {
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  if (unit !== "ms") return `${nf.format(n)}${unit}`;
  const [size, name] = MS_UNITS.find(([ms]) => n >= ms && n % ms === 0) ?? [1, "ms"];
  return `${nf.format(n / size)}${name}`;
}

/** 표와 확인 창에 보일 값 */
export function valueText(setting, value) {
  if (setting.exposure === "secret") return secretText(setting);
  if (value === "" || value === undefined || value === null) return setting.fallback || "비어 있음";
  if (setting.say?.[value]) return setting.say[value];
  if (setting.type === "int" || setting.type === "float") return numberText(value, setting.unit);
  return value;
}

export function secretText(setting) {
  if (setting.items) return setting.items.length === 0 ? "비어 있음" : setting.items.map(llmName).join(", ");
  if (!setting.set) return "비어 있음";
  return setting.tail ? `저장됨(끝 네 자리 ${setting.tail})` : "저장됨";
}

/** 바꾸는 중인 값을 표와 확인 창에 보일 말로 */
export function draftText(setting) {
  const value = model.draft.get(setting.name);
  if (value === null) return setting.exposure === "secret" ? "저장한 값을 지운다" : `${valueText(setting, setting.returnsTo)}(저장한 값을 지운다)`;
  if (setting.exposure !== "secret") return valueText(setting, value);
  if (Array.isArray(value)) return value.length === 0 ? "비어 있음" : value.map(llmName).join(", ");
  return value === "" ? "비어 있음" : "새 값(저장하면 끝 네 자리만 보인다)";
}

export const SOURCE_TEXT = { stored: "관리자 화면", env: "환경 변수(.env)", default: "기본값" };

/* LLM 목록 */

export const llmName = (row) => (row.model ? `${row.provider} ${row.model}` : row.provider);

/** 확인 창에 보일 목록. 요약 문장은 제공자만 말하므로 모델이나 주소, 키가 바뀐 것까지 알 수 있게 적는다. */
export function llmListText(rows) {
  if (rows.length === 0) return "쓰지 않는다";
  const names = rows.map((r) => llmName(r) + [r.baseUrl && ` ${r.baseUrl}`, r.apiKey && " 새 키"].filter(Boolean).join(","));
  return names.length === 1 ? names[0] : `${names.join(" → ")} 순서로 부른다`;
}

const sameProvider = (a, b) => a.toLowerCase() === b.toLowerCase();

/** 먼저 부르는 제공자와 예비 목록을 차례로 부르는 한 목록으로 합친다. 제공자의 세부 설정은 예비 목록에 들어 있다. */
export function savedLlmRows() {
  const primary = savedValue("LLM_PRIMARY");
  const items   = settingBy("LLM_FALLBACKS")?.items ?? [];
  if (primary === "" || primary === "none") return items.map((r) => ({ ...r }));
  const at   = items.findIndex((r) => sameProvider(r.provider, primary));
  const head = at >= 0 ? items[at] : { from: null, provider: primary, model: "", baseUrl: "", timeoutMs: null, hasKey: false };
  return [head, ...items.filter((_, i) => i !== at)].map((r) => ({ ...r }));
}

export const llmRows = () => model.llmRows ?? savedLlmRows();

export const providerInfo = (name) => model.data.providers.find((p) => p.name === name) ?? { name, cli: false, selfHosted: false };

const hasDetail = (row) => Boolean(row.model || row.baseUrl || row.timeoutMs || row.hasKey || row.apiKey);

const forSave = ({ from, provider, model: name, baseUrl, timeoutMs, apiKey }) =>
  ({ from: Number.isInteger(from) ? from : null, provider, model: name, baseUrl, timeoutMs, ...(apiKey ? { apiKey } : {}) });

const rowKey = (rows) => JSON.stringify(rows.map(forSave));

/** 예비 목록에 저장할 줄. 첫 줄은 세부 설정이 있거나 같은 제공자가 뒤에 또 있을 때만 넣는다. */
function fallbackRows(rows) {
  const [head, ...rest] = rows;
  if (!head) return [];
  return hasDetail(head) || rest.some((r) => sameProvider(r.provider, head.provider)) ? rows : rest;
}

/** 고친 목록을 저장할 값으로 바꾼다. */
export function setLlmRows(rows) {
  model.llmRows = rows;
  setDraft("LLM_PRIMARY", rows[0]?.provider ?? "none");
  const items = settingBy("LLM_FALLBACKS").items ?? [];
  const next  = fallbackRows(rows);
  if (rowKey(next) === rowKey(items)) model.draft.delete("LLM_FALLBACKS");
  else setDraft("LLM_FALLBACKS", next.map(forSave));
  if (!model.draft.has("LLM_PRIMARY") && !model.draft.has("LLM_FALLBACKS")) model.llmRows = null;
}

/* 권한과 저장할 변경 */

/** 이 설정들을 바꿀 수 없는 이유. 바꿀 수 있으면 null */
export function lockReason(names) {
  const { can, disabled } = model.data;
  if (disabled) return "저장한 설정을 쓰지 않도록 실행한 서버라 바꿀 수 없다.";
  if (!can.write) return "소유자(owner)나 관리자(admin) 계정만 바꿀 수 있다.";
  if (!can.security && names.some((name) => settingBy(name)?.security)) return "소유자(owner) 계정이나 마스터 키로만 바꿀 수 있다.";
  return null;
}

/** 서버로 보낼 변경 */
export const changesForServer = () => [...model.draft].map(([name, value]) => ({ name, value }));

/** 화면에 보일 변경 묶음. 한 질문이 정하는 값은 하나로 센다. */
export function changedGroups() {
  const groups = new Map();
  for (const name of model.draft.keys()) {
    const q  = questionOf(name);
    const id = q ? `q:${q.id}` : name;
    if (!groups.has(id)) groups.set(id, { q: q ?? null, names: [] });
    groups.get(id).names.push(name);
  }
  return [...groups.values()];
}

export const needsRestart = (names) => names.some((name) => !settingBy(name)?.live);

/** 서버에 저장했지만 재시작하지 않아 아직 적용되지 않은 설정 */
export const waitingSettings = () => model.data.settings.filter((s) => s.pending);
