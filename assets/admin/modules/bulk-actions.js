/**
 * Memento MCP Admin Console: 고른 파편에 하는 작업을 시작하는 창
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 대상을 더 물어야 하는 작업(이동할 workspace, 옮길 키)만 창을 하나 거치고, 그다음은 작업 미리보기(job-dialog.js)로
 * 이어진다. selection은 작업 API의 값 그대로다: { ids } 또는 { filter, exclude }.
 */

import { state } from "./state.js";
import { showModal } from "./ui.js";
import { openJobPreview } from "./job-dialog.js";
import {
  el, put, checkbox, field, select, workspacePicker, loadWorkspaces, loadKeys, keyName, can, MASTER_KEY, INPUT_CLASS
} from "./fragment-ui.js";

/** 문구와 함께 창을 열고, 확인 단추를 눌렀을 때 read의 값으로 이어 간다. read가 문구(string)를 돌려주면 보여 주고 멈춘다. */
function ask(title, body, label, read, next) {
  const error = el("div", "text-xs text-error");
  body.appendChild(error);
  showModal(title, body, [{
    label, cls: "btn-primary",
    handler: () => {
      const value = read();
      if (typeof value === "string") { error.textContent = value; return; }
      next(value);
    }
  }], { cancelLabel: "닫기" });
}

/**
 * workspace 이동.
 *
 * @param {{ selection: object, keyId?: string, to?: string|null, onDone?: Function }} opts to를 주면 묻지 않는다
 */
export async function openMove({ selection, keyId, to, onDone }) {
  const start = (target) => openJobPreview({ kind: "move", params: { to: target }, selection, onDone });
  if (to !== undefined) return start(to);
  const picker = workspacePicker(await loadWorkspaces(keyId));
  const body   = el("div", "space-y-3");
  put(body, el("p", "text-xs text-slate-400", "옮길 workspace를 고르세요. 목록에 없는 이름을 적으면 새 workspace로 옮깁니다."), picker.wrap);
  ask("Workspace 옮기기", body, "미리보기", () => {
    const value = picker.read();
    return value === undefined ? "옮길 workspace를 입력하세요" : { value };
  }, ({ value }) => start(value));
}

/** 휴지통(hold이면 보류함)으로. confirmName을 주면 그 이름을 적어야 실행한다. */
export const openTrash = ({ selection, hold = false, params = {}, title, confirmName, beforeRun, onDone }) =>
  openJobPreview({
    kind: "trash", params: { ...params, hold }, selection, confirmName, beforeRun, onDone,
    title: title ?? (hold ? "보류함으로 옮기기" : "휴지통으로 옮기기")
  });

export const openPurge = ({ selection, params, title, onDone, beforeRun, extra }) =>
  openJobPreview({ kind: "purge", params, selection, title, onDone, beforeRun, extra });

/** 휴지통과 보류함에서 꺼내기. workspace를 정해 꺼낼 수 있다. */
export async function openRestore({ selection, keyId, onDone }) {
  const picker = workspacePicker(await loadWorkspaces(keyId));
  picker.wrap.hidden = true;
  const change = checkbox("다른 workspace로 꺼내기", false, (on) => { picker.wrap.hidden = !on; });
  const body   = el("div", "space-y-3");
  put(body, el("p", "text-xs text-slate-400", "꺼낸 파편은 다시 조회됩니다. 정하지 않으면 원래 workspace로 돌아갑니다."), change.wrap, picker.wrap);
  ask("복원", body, "미리보기", () => {
    if (!change.input.checked) return { params: {} };
    const value = picker.read();
    return value === undefined ? "옮길 workspace를 입력하세요" : { params: { workspace: value } };
  }, ({ params }) => openJobPreview({ kind: "restore", params, selection, onDone }));
}

/**
 * 다른 키로 옮기거나 복사한다.
 *
 * @param {{ selection?: object, fromKey?: string, onDone?: Function }} opts selection이 없으면 fromKey의 범위를 묻는다
 */
export async function openTransfer({ selection, fromKey, onDone }) {
  await loadKeys();
  const workspaces = await loadWorkspaces(fromKey);
  const body       = el("div", "space-y-4");

  let scope = null;
  if (!selection) {
    scope = select([["", "이 키의 기억 전체"], ["global", "전역 파편만"], ...workspaces.filter((w) => w.name).map((w) => [`w:${w.name}`, `${w.name} (${w.live})`])], "", "옮길 범위", INPUT_CLASS + " w-full");
    body.appendChild(field("옮길 범위", scope));
  }
  const target  = select([["", "키를 고르세요"], ...keyTargets(fromKey)], "", "대상 키", INPUT_CLASS + " w-full");
  const how     = select([["move", "옮기기 (원래 키에서는 사라집니다)"], ["copy", "복사하기 (원래 키에도 남습니다)"]], "move", "방법", INPUT_CLASS + " w-full");
  const picker  = workspacePicker(workspaces);
  picker.wrap.hidden = true;
  const change  = checkbox("대상 키에서 쓸 workspace를 하나로 정하기", false, (on) => { picker.wrap.hidden = !on; });
  put(body, field("대상 키", target), field("방법", how), change.wrap, picker.wrap);

  ask(fromKey ? `${keyName(fromKey)}의 기억을 다른 키로` : "다른 키로", body, "미리보기", () => {
    if (!target.value) return "대상 키를 고르세요";
    const params = { toKey: target.value, copy: how.value === "copy" };
    if (change.input.checked) {
      const value = picker.read();
      if (value === undefined) return "workspace를 입력하세요";
      params.workspace = value;
    }
    return { params };
  }, ({ params }) => openJobPreview({
    kind: "transfer", params, selection: selection ?? { filter: scopeFilter(fromKey, scope.value) }, onDone,
    title: params.copy ? "다른 키로 복사" : "다른 키로 옮기기"
  }));
}

/** 지금 키를 뺀 대상 키 목록 */
function keyTargets(fromKey) {
  return (state.keys ?? []).filter((k) => k.id !== fromKey).map((k) => [k.id, k.status === "active" ? k.name : `${k.name} (비활성)`]);
}

/**
 * 키 범위 선택 상자의 값을 작업의 조건으로 바꾼다. 닫힌 파편도 함께 고른다.
 *
 * @param {string} keyId
 * @param {string} value "", "global", "w:이름"
 */
export function scopeFilter(keyId, value) {
  const filter = { key_id: keyId || MASTER_KEY };
  if (value === "global") return { ...filter, workspace_mode: "global" };
  if (value.startsWith("w:")) return { ...filter, workspace_mode: "named", workspace: value.slice(2) };
  return filter;
}

/** 작업 종류별로 이 사용자가 시작할 수 있는지 */
export function canRun(kind) {
  const caps = { move: "mem.write", merge: "mem.merge", trash: "mem.delete.soft", restore: "mem.delete.soft", purge: "mem.delete.hard", transfer: "key.manage", unlink: "mem.write" };
  return can("mem.bulk") && can("job.apply") && can(caps[kind]);
}
