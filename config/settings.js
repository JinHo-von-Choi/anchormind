/**
 * 설정 대장 조회
 *
 * config/setting-list.js의 목록과 config/switches.js의 형식을 합쳐 이름마다 한 항목으로 만든다.
 * 기동 전에 불러오므로 lib/config.js를 가져오지 않는다.
 *
 * 항목의 exposure
 *   edit      화면에서 보고 바꾼다
 *   secret    입력만 한다. 저장한 값은 끝 4자리만 보여 준다
 *   embedding 보고, 벡터를 다시 만드는 작업으로 바꾼다
 *   startup   설정 여부만 보여 준다(기동에 필요한 값)
 *   command   설정 여부만 보여 준다(명령과 경로)
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { SWITCHES, describeSwitches } from "./switches.js";
import {
  COMMAND_SETTINGS, EMBEDDING_SETTINGS, LIVE_SETTINGS, SECRET_SETTINGS, STARTUP_SETTINGS, TOPIC_SETTINGS
} from "./setting-list.js";

export const TOPICS = Object.freeze([
  { id: "access",  name: "접속과 권한",         icon: "vpn_key" },
  { id: "memory",  name: "기억 저장",           icon: "memory" },
  { id: "search",  name: "검색",                icon: "manage_search" },
  { id: "models",  name: "AI 모델과 외부 전송", icon: "hub" },
  { id: "cleanup", name: "정리와 보존",         icon: "cleaning_services" },
  { id: "limits",  name: "사용량 한도",         icon: "monitoring" },
  { id: "server",  name: "서버와 로그",         icon: "terminal" }
]);

const SWITCH_BY_NAME = new Map(SWITCHES.map((spec) => [spec.name, spec]));
const BOOL_SAY       = { true: "켜짐", false: "꺼짐" };
const ONOFF_SAY      = { on: "켜짐", off: "꺼짐" };

/** 스위치 항목에 형식, 값 목록, 기본값을 채운다. */
function withSwitchShape(entry) {
  const spec = SWITCH_BY_NAME.get(entry.name);
  if (!spec) throw new Error(`${entry.name}이 config/switches.js에 없다`);
  if (spec.kind === "boolean") {
    return { ...entry, type: "enum", values: ["true", "false"], default: String(spec.default), say: entry.say ?? BOOL_SAY, switch: true };
  }
  return { ...entry, type: "enum", values: [...spec.values], default: spec.default, say: entry.say ?? ONOFF_SAY, switch: true };
}

function buildEntries() {
  const list = [];
  for (const [topic, entries] of Object.entries(TOPIC_SETTINGS)) {
    for (const raw of entries) {
      const entry = raw.type === "switch" ? withSwitchShape(raw) : raw;
      list.push({ ...entry, topic, exposure: "edit", security: topic === "access" || Boolean(entry.security) });
    }
  }
  for (const [topic, name, label, help, type] of SECRET_SETTINGS) {
    list.push({ name, label, help, type, topic, default: "", exposure: "secret", security: true, sends: topic === "models" });
  }
  for (const [name, label, help, def] of EMBEDDING_SETTINGS) {
    list.push({ name, label, help, type: "text", topic: "models", default: def, exposure: "embedding", security: true, sends: true });
  }
  for (const [name, label] of STARTUP_SETTINGS) list.push({ name, label, topic: "server", exposure: "startup" });
  for (const [name, label] of COMMAND_SETTINGS) list.push({ name, label, topic: "server", exposure: "command" });
  return list.map((entry) => Object.freeze({ ...entry, live: LIVE_SETTINGS.has(entry.name), confirm: Boolean(entry.confirm) }));
}

export const SETTINGS = Object.freeze(buildEntries());

const BY_NAME = new Map(SETTINGS.map((entry) => [entry.name, entry]));

/** @returns {object|undefined} */
export const settingOf = (name) => BY_NAME.get(name);

/** 화면에서 값을 저장할 수 있는 이름인지. 임베딩 모델은 벡터를 다시 만드는 작업이 저장한다. */
export const isEditable = (name) => ["edit", "secret", "embedding"].includes(BY_NAME.get(name)?.exposure);

/** 재시작 없이 적용되는 이름인지 */
export const isLive = (name) => BY_NAME.get(name)?.live === true;

/** 적용한 뒤 화면에서 유지를 눌러야 하는 이름인지 */
export const needsConfirm = (name) => BY_NAME.get(name)?.confirm === true;

const isSet = (value) => value !== undefined && value.trim() !== "";

/** 숫자는 표기가 달라도 같은 값으로 본다. */
function normalized(entry, raw) {
  if ((entry.type === "int" || entry.type === "float") && Number.isFinite(Number(raw))) return String(Number(raw));
  return raw;
}

/**
 * 주어진 환경에서 설정마다 실제로 쓰이는 값.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {Map<string, { value: string, set: boolean, isDefault: boolean }>} 비밀값도 원문이 들어 있으므로 그대로 내보내지 않는다
 */
export function effectiveValues(env) {
  const switches = new Map(describeSwitches(env).map((s) => [s.name, s]));
  const out      = new Map();
  for (const entry of SETTINGS) {
    const raw = env[entry.name];
    const set = isSet(raw);
    if (entry.switch) {
      const state = switches.get(entry.name);
      out.set(entry.name, { value: state.value, set, isDefault: !state.nonDefault });
      continue;
    }
    const def   = entry.default === null || entry.default === undefined ? "" : String(entry.default);
    const value = set ? normalized(entry, raw) : def;
    out.set(entry.name, { value, set, isDefault: value === def });
  }
  return out;
}
