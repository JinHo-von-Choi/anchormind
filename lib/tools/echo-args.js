/**
 * 받은 호출로 예시 만들기
 *
 * 작성자: 최진호
 * 작성일: 2026-12-30
 *
 * 안내의 예시는 호출자가 하려던 일을 고친 호출이다. 받은 인자 가운데 정해진 값만 그대로 다시 싣고, 자유롭게 쓴 글은
 * <<보낸 topic 그대로>> 같은 빈자리로 바꾼다. 민감 정보 검사보다 먼저 거부되는 호출이 있어서, 글을 그대로 실으면
 * 비밀값이 응답에 되돌아갈 수 있다.
 *
 *   그대로 싣는 값  허용 값이 정해진 인자, 숫자, 참·거짓, 파편 id, 검색 이벤트 번호, 이 서버의 도구 이름, workspace
 *   싣지 않는 값    서버가 붙인 내부 인자(_로 시작), idempotencyKey, 스키마에 없는 인자
 */

import { DROP, placeholder } from "./placeholder.js";
import { toolSchemas }       from "./tool-args.js";

const FRAGMENT_ID = /^frag-[\w-]{1,64}$/;
const EVENT_ID    = /^\d+$/;

/** 파편 id를 받는 인자 */
const ID_PARAMS = new Set(["id", "ids", "fromId", "toId", "startId", "linkedTo", "supersedes", "fragment_ids", "evidenceIds"]);

/** 다시 보낼 때 새 값을 써야 하는 인자 */
const NEVER_ECHOED = new Set(["idempotencyKey"]);

const enumsOf = prop => [...(prop?.enum ?? []), ...(prop?.items?.enum ?? []), ...(prop?.oneOf ?? []).flatMap(enumsOf)];

/** 그대로 다시 실어도 되는 값인가 */
function echoable(name, prop, value) {
  if (typeof value === "boolean" || Number.isFinite(value)) return true;
  const values  = [value].flat();
  const texts   = values.length > 0 && values.every(item => typeof item === "string");
  if (!texts) return false;
  if (name === "workspace")       return true;
  if (name === "search_event_id") return EVENT_ID.test(value);
  if (name === "tool_name")       return toolSchemas().has(value);
  if (ID_PARAMS.has(name))        return values.every(item => FRAGMENT_ID.test(item));
  const allowed = enumsOf(prop);
  return allowed.length > 0 && values.every(item => allowed.includes(item));
}

const sentAsIs = name => placeholder(`보낸 ${name} 그대로`);

/** "fragments[0].type" → ["fragments", 0, "type"] */
const stepsOf = path => (path.match(/[^.[\]]+/g) ?? []).map(step => (/^\d+$/.test(step) ? Number(step) : step));

/** 고칠 값을 경로대로 묶은 나무. 잎은 Map이 아닌 값이다. */
function patchTree(set) {
  const root = new Map();
  for (const [path, value] of Object.entries(set)) {
    const steps = stepsOf(path);
    let   node  = root;
    for (const step of steps.slice(0, -1)) {
      if (!(node.get(step) instanceof Map)) node.set(step, new Map());
      node = node.get(step);
    }
    node.set(steps.at(-1), value);
  }
  return root;
}

/** 배열은 고칠 항목만 싣고, 나머지는 한 줄로 알린다. restSaved면 나머지는 이미 처리됐으므로 알리지 않는다. */
function echoArray(name, prop, sent, patch, opts) {
  const list  = Array.isArray(sent) ? sent : [];
  const items = [...patch].map(([index, change]) => echoNode(name, prop?.items, list[index], change, opts)).filter(item => item !== DROP);
  const rest  = list.length > patch.size && !opts.restSaved;
  return rest ? [...items, placeholder(`나머지 ${name} 항목은 보낸 그대로`)] : items;
}

function echoObject(prop, sent, patch, opts) {
  const given = sent !== null && typeof sent === "object" ? sent : {};
  const out   = {};
  for (const name of Object.keys(prop?.properties ?? {})) {
    const value = echoNode(name, prop.properties[name], given[name], patch.get(name), opts);
    if (value !== DROP) out[name] = value;
  }
  return out;
}

function echoNode(name, prop, sent, patch, opts) {
  if (patch instanceof Map) {
    return [...patch.keys()].some(Number.isInteger) ? echoArray(name, prop, sent, patch, opts) : echoObject(prop, sent, patch, opts);
  }
  if (patch !== undefined) return patch;
  if (sent === undefined || sent === null || NEVER_ECHOED.has(name)) return DROP;
  if (echoable(name, prop, sent)) return sent;
  return Array.isArray(sent) ? [sentAsIs(name)] : sentAsIs(name);
}

/**
 * 받은 호출에서 고칠 인자만 바꾼 인자.
 *
 * @param {string} tool
 * @param {object} args 받은 인자
 * @param {Record<string, unknown>} [set] 인자 경로마다 넣을 값. DROP이면 뺀다
 * @param {{ restSaved?: boolean }} [opts] restSaved면 고칠 항목이 아닌 배열 항목은 이미 저장돼 예시에 알리지 않는다
 * @returns {object}
 */
export function echoArguments(tool, args, set = {}, opts = {}) {
  return echoObject(toolSchemas().get(tool), args, patchTree(set), opts);
}
