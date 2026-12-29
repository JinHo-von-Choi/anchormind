/**
 * Memento MCP Admin Console: workspace나 소유자가 다른 파편을 잇는 링크
 *
 * 작성자: 최진호
 * 작성일: 2026-12-18
 *
 * 서로 다른 workspace의 파편이 자동 링크로 이어져 있으면 한 프로젝트의 조회에 다른 프로젝트의 파편이 따라 나온다.
 * 소유자(API 키)가 다른 링크는 검색에는 나오지 않지만 그래프와 통계에 섞인다. 이런 링크를 골라 끊는다. 사람이 link 도구로 만들었거나 만든 경로를 알 수 없는 관계 링크는 따로 표시하고 전체
 * 선택에서 뺀다.
 */

import { state, beginRender, syncRoute, navigate } from "./state.js";
import { api }                                     from "./api.js";
import { fmt, fmtDate, loadingHtml }               from "./format.js";
import { put, el, button, checkInput, badge, pageHeader, table, scopeSelect, select, keyName, loadKeys, setParams, failure, errorBox } from "./fragment-ui.js";
import { openJobPreview }                          from "./job-dialog.js";
import { canRun }                                  from "./bulk-actions.js";

const PAGE_SIZE = 100;

/** 링크를 만든 방법 */
export function producerBadge(link) {
  if (link.automatic) return badge("자동");
  return badge(link.producer ? "직접 만듦" : "만든 경로 모름", "info");
}

const KINDS = {
  workspace: { title: "Workspace가 다른 링크", lead: "서로 다른 workspace의 파편을 잇는 링크입니다.", empty: "workspace가 다른 파편을 잇는 링크가 없습니다" },
  owner    : { title: "소유자가 다른 링크", lead: "서로 다른 API 키의 파편을 잇는 링크입니다. 같은 그룹에 든 키끼리의 링크는 나오지 않습니다.", empty: "소유자가 다른 파편을 잇는 링크가 없습니다" }
};

function side(preview, name, id) {
  return put(el("div", "max-w-md"), badge(name, "info"), el("div", "line-clamp-2 mt-1", preview ?? ""),
    button("파편 보기", () => navigate("memory", { frag: id }), "text-[11px] text-primary hover:underline"));
}

export async function renderCrossLinks(container, offset = 0) {
  const ctx = beginRender();
  syncRoute();
  container.textContent = "";
  const reload = () => { if (ctx.isCurrent()) renderCrossLinks(container, offset); };
  const between = state.graphLinkOwner === "other" ? "owner" : "workspace";
  const kind    = KINDS[between];
  container.appendChild(pageHeader(kind.title, `${kind.lead} 끊은 링크는 다시 자동으로 이어지지 않고, 작업과 휴지통 화면에서 되돌릴 수 있습니다.`, [
    button("그래프로", () => navigate("graph", {}), "btn text-xs")
  ]));
  const scope = { between: between === "owner" ? "owner" : "", key_id: state.graphKeyId ?? "", workspace: state.graphWorkspace ?? "" };
  const bar   = el("div", "flex flex-wrap items-center gap-2 mb-4");
  const acts  = el("div", "flex flex-wrap gap-2 ml-auto");
  const owner = select([["", "Workspace가 다른 링크"], ["other", "소유자가 다른 링크"]], state.graphLinkOwner, "찾을 링크");
  owner.addEventListener("change", () => navigate("graph", { view: "links", owner: owner.value, key_id: scope.key_id, workspace: scope.workspace }));
  put(container, put(bar, owner, scopeSelect({
    keyId: scope.key_id, workspace: { workspace_mode: "", workspace: scope.workspace }, signal: ctx.signal,
    onChange: (keyId, ws) => navigate("graph", { view: "links", owner: state.graphLinkOwner, key_id: keyId, workspace: ws.workspace })
  }), acts));
  const list = el("div", "");
  put(container, put(list, loadingHtml()));

  if (between === "owner") await loadKeys(ctx.signal);
  const res = await api(`/memory/cross-links?${setParams(new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) }), scope)}`, { signal: ctx.signal });
  if (!ctx.isCurrent()) return;
  list.textContent = "";
  if (!res.ok) { list.appendChild(errorBox(failure("링크를 불러오지 못했습니다", res))); return; }

  const { total, automatic, links } = res.data;
  const nameOf = (l, end) => (between === "owner" ? `${keyName(l[`${end}_key`])} · ${l[`${end}_workspace`] ?? "전역"}` : l[`${end}_workspace`]);
  const picks = new Set();
  const draw  = () => {
    acts.textContent = "";
    if (!canRun("unlink")) return;
    if (picks.size > 0) acts.appendChild(button(`고른 ${fmt(picks.size)}개 끊기`, () => openJobPreview({ kind: "unlink", selection: { ids: [...picks] }, onDone: reload }), "btn btn-primary text-xs"));
    else if (automatic > 0) acts.appendChild(button(`자동 링크 ${fmt(automatic)}개 모두 끊기`, () => openJobPreview({ kind: "unlink", selection: { filter: Object.fromEntries(Object.entries(scope).filter(([, v]) => v)) }, onDone: reload }), "btn text-xs"));
  };
  list.appendChild(el("p", "text-xs text-slate-400 mb-2", `모두 ${fmt(total)}개, 그중 자동으로 만든 링크 ${fmt(automatic)}개`));
  list.appendChild(table(["", "관계", "만든 방법", "한쪽", "다른 쪽", "만든 때"], links.map((l) => {
    const pick = checkInput("이 링크 선택");
    pick.addEventListener("change", () => { if (pick.checked) picks.add(l.id); else picks.delete(l.id); draw(); });
    return { id: l.id, cells: [pick, l.relation_type, producerBadge(l), side(l.from_preview, nameOf(l, "from"), l.from_id), side(l.to_preview, nameOf(l, "to"), l.to_id), fmtDate(l.created_at)] };
  }), kind.empty));
  if (total > PAGE_SIZE) {
    const prev = button("이전", () => renderCrossLinks(container, Math.max(0, offset - PAGE_SIZE)), "btn text-xs");
    const next = button("다음", () => renderCrossLinks(container, offset + PAGE_SIZE), "btn text-xs");
    prev.disabled = offset === 0;
    next.disabled = offset + PAGE_SIZE >= total;
    put(list, put(el("div", "flex justify-center gap-3 mt-4"), prev, next));
  }
  draw();
}
