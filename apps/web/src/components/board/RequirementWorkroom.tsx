import { useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, MessageSquare } from "lucide-react";
import type { WorkItemDetails, WorkItemSummary, WorkflowProjectState } from "@qingzhou/protocol";
import { requirementNextStep, type RequirementNextStep } from "../../lib/requirement-next-step";
import { WorkflowCycle } from "./WorkflowCycle";
import { useWorkflowAction } from "../../hooks/useWorkflowAction";
import { Link, useSearchParams } from "react-router-dom";
import { useViewPreference } from "../../hooks/useViewPreference";
import { useConversationDraft } from "../../lib/conversation-draft";
import { socketClient } from "../../transport/socket-client";
import { useAgentStore } from "../../stores/agent-store";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { WorkConversationDrawer } from "./WorkConversationDrawer";
import { WorkObjectivePanel } from "./WorkObjectivePanel";
import { RequirementWorkflow, type WorkflowNavigation } from "./RequirementWorkflow";
import { requirementStatus } from "../../lib/requirement-state";
import { RequirementDesign } from "./RequirementDesign";
import { prdFor } from "../../lib/requirement-planning";
import { WorkflowMenu, WorkflowTabs } from "./WorkflowTabs";
import { DocumentPath } from "./DocumentPath";

type View = "delivery" | "acceptance" | "history" | "design" | "modules";
const reviewTabs: { id: View; label: string }[] = [
  { id: "design", label: "设计" }, { id: "delivery", label: "交付" }, { id: "acceptance", label: "验收" },
];
const referenceTabs: { id: View; label: string }[] = [
  { id: "modules", label: "模块设计" }, { id: "history", label: "历史" },
];
type Props = {
  error?: string; state: WorkflowProjectState; details: WorkItemDetails; items: WorkItemSummary[];
  projectName: string; onClose: () => void; onSelect: (item: WorkItemSummary) => void;
  onRefresh: () => Promise<void>; onStart: (id: string) => void | Promise<void>; onStop: (id: string) => void | Promise<void>;
  onReopen: (id: string) => void | Promise<void>; onOpenFull: (item: WorkItemSummary) => void;
  onSave: (input: { title: string; description: string; acceptanceCriteria: string }) => Promise<void>;
};

export function RequirementWorkroom({ error, state, details, items, projectName, onClose, onSelect, onRefresh, onStart, onStop, onReopen, onOpenFull, onSave }: Props) {
  const item: WorkItemSummary = items.find((entry) => entry.id === details.item.id) ?? {
    ...details.item, latestRun: details.runs[0] ?? null, runCount: details.runs.length, feedbackCount: details.feedback.length,
  };
  const status = requirementStatus(state, item);
  const prd = prdFor(state, item.id);
  const navigation = useRef<WorkflowNavigation>(null);
  const [draftBlocked, setDraftBlocked] = useState(false);
  const next = requirementNextStep(state, item, items, status);
  const step: RequirementNextStep = next.action === "start" && draftBlocked && prd
    ? { title: "设计草稿待处理", detail: "查看本地草稿，保存并确认修改，或恢复已确认的版本后开始实施。", action: "design" as const, label: "查看设计草稿" }
    : next;
  const [searchParams, setSearchParams] = useSearchParams();
  const [savedView, setView] = useViewPreference<View>(`qingzhou:workroom-view:${item.id}`, ["delivery", "merged"].includes(status.lane) ? "delivery" : "design");
  const requested = searchParams.get("panel");
  const candidateView = requested === "conversation" ? savedView : requested ?? savedView;
  const view: View = candidateView === "scope" || !["design", "modules", "delivery", "acceptance", "history"].includes(candidateView) ? "design" : candidateView as View;
  const [focus, setFocus] = useViewPreference<"split" | "conversation" | "inspector">(`qingzhou:workroom-focus:${item.id}`, "inspector");
  const [width, setWidth] = useViewPreference("qingzhou:workroom-width:v3", 61);
  const inspectorRef = useRef<HTMLDivElement>(null);
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const scrollPositions = useRef<Partial<Record<View, number>>>((() => {
    try { return JSON.parse(sessionStorage.getItem(`qingzhou:inspector-scroll:${item.id}`) || "{}"); } catch { return {}; }
  })());
  const selectView = (next: View) => {
    if (searchParams.has("panel")) setSearchParams((previous) => { previous.delete("panel"); return previous; }, { replace: true });
    if (inspectorRef.current) scrollPositions.current[view] = inspectorRef.current.scrollTop;
    setView(next);
  };
  useLayoutEffect(() => { if (inspectorRef.current) inspectorRef.current.scrollTop = scrollPositions.current[view] ?? 0; }, [view]);
  const [pane, setPane] = useViewPreference<"conversation" | "inspector">(`qingzhou:workroom-pane:${item.id}`, "inspector");
  useLayoutEffect(() => {
    if (requested === "conversation") {
      setPane("conversation"); setFocus("split");
    } else if (["design", "modules", "scope", "delivery", "acceptance", "history"].includes(requested ?? "")) {
      if (requested === "scope") setSettingsOpen(true);
      if (requested === "acceptance") navigation.current?.openCurrent("acceptance");
      setPane("inspector"); setFocus((current) => current === "conversation" ? "split" : current);
    }
  }, [requested, setPane, setFocus]);
  const [discussionRequest, setDiscussionRequest] = useState(0);
  const { busy: actionBusy, error: actionError, run: act } = useWorkflowAction(item.id);
  const wide = useMediaQuery("(min-width: 1120px)");
  const showReview = focus === "inspector" || (focus === "split" && (wide || pane === "inspector"));
  const showConversation = focus === "conversation" || (focus === "split" && (wide || pane === "conversation"));
  const split = showReview && showConversation;
  function openConversation() {
    setFocus("split");
    setPane("conversation");
  }
  function openReview() {
    setFocus("inspector");
    setPane("inspector");
  }
  const sorted = items.filter((entry) => entry.state !== "archived" || entry.id === item.id).slice().sort((a, b) => a.rank - b.rank);
  const index = sorted.findIndex((entry) => entry.id === item.id);
  const workspace = state.workspaces.find((entry) => entry.itemId === item.id);
  const sourcePrd = state.prds?.find((entry) => entry.id === item.source?.prdId);
  const running = status.ticket?.status === "running" || status.ticket?.status === "queued";
  const visibleTabs = [...reviewTabs, ...referenceTabs.filter((tab) => tab.id === view)];
  const atStep = showReview && (step.action === "design" || step.action === "history") && view === step.action;
  function openPage(page: View) {
    if (!showReview) openReview();
    selectView(page);
    requestAnimationFrame(() => document.getElementById(`requirement-tab-${page}`)?.focus());
  }
  function followStep() {
    const action = step.action;
    if (!action || action === "start") return;
    if (action === "conversation") { openConversation(); return; }
    if (action === "design" || action === "history") {
      openPage(action);
      return;
    }
    openReview();
    if (action === "scope") { selectView("design"); setSettingsOpen(true); return; }
    if (action === "prepare") {
      const delivery = status.delivery;
      if (!delivery) return;
      selectView("delivery");
      navigation.current?.openCurrent("delivery");
      void act(() => socketClient.send("workflow.integrate", { deliveryId: delivery.id }), onRefresh);
      return;
    }
    selectView(action === "acceptance" || action === "checks" ? "acceptance" : "delivery");
    navigation.current?.openCurrent(action);
  }
  return (
    <section aria-labelledby="requirement-workroom-title" data-requirement-workspace className="workflow-workroom min-h-0 flex-1">
      <header className="requirement-summary flex min-h-14 shrink-0 items-center gap-2 px-3 sm:px-5">
        <button className="icon-btn" aria-label="返回项目" title={`返回 ${projectName}`} onClick={onClose}><ArrowLeft size={15} /></button>
        <h1 id="requirement-workroom-title" tabIndex={-1} className="min-w-0 flex-1 truncate text-xl font-semibold" title={item.title}>{item.title}</h1>
        <button type="button" className="btn btn-ghost" aria-pressed={showConversation} onClick={showConversation ? openReview : openConversation}>
          <MessageSquare size={14} />{showConversation && !showReview ? "审阅" : "对话"}
        </button>
        <WorkflowMenu label="需求更多操作" actions={[
          ...referenceTabs.filter((tab) => tab.id !== view || !showReview).map((tab) => ({ label: tab.label, run: () => openPage(tab.id) })),
          ...(running ? [{ label: "停止本轮", disabled: actionBusy, run: () => { void act(async () => { await onStop(item.id); }); } }] : []),
          ...(item.state === "completed" && !workspace?.removedAt ? [{ label: "重新打开", disabled: actionBusy, run: () => { void act(async () => { await onReopen(item.id); }); } }] : []),
          { label: "需求设置", run: () => setSettingsOpen(true) },
          ...(sorted.length > 1 ? [
            { label: "上一个需求", disabled: index <= 0, run: () => onSelect(sorted[index - 1]!) },
            { label: "下一个需求", disabled: index < 0 || index >= sorted.length - 1, run: () => onSelect(sorted[index + 1]!) },
          ] : []),
          { label: focus === "conversation" ? "恢复双栏" : "专注对话", run: () => { setFocus(focus === "conversation" ? "split" : "conversation"); setPane("conversation"); } },
          { label: focus === "inspector" ? "恢复双栏" : "专注审阅", run: () => { setFocus(focus === "inspector" ? "split" : "inspector"); setPane("inspector"); } },
        ]} />
      </header>
      <section className="requirement-progress" aria-label="需求进度">
        <div className="requirement-progress-copy">
          <h2><span role="status" aria-label={step.title}>{step.title}</span></h2>
          {step.detail && <p>{step.detail}</p>}
        </div>
        <WorkflowCycle state={state} itemId={item.id} canStart={step.action === "start"}
          onStartSingle={async () => { await onStart(item.id); openConversation(); }} onRefresh={onRefresh} />
        {step.label && !atStep && step.action !== "start" ? <button className="btn btn-primary" disabled={actionBusy} onClick={followStep}>{step.label}</button> : null}
      </section>
      {error || actionError ? <p className="workflow-workroom-error" role="alert">{error || actionError}</p> : null}
      <div className="flex min-h-0 flex-1">
        <div className="workflow-review-pane flex min-h-0 min-w-0 flex-col" style={{ flex: split ? `0 0 ${width}%` : "1 1 0" }} hidden={!showReview} id="workroom-panel-inspector">
          <WorkflowTabs id="requirement" label="需求工作区视图" value={view} onChange={selectView} tabs={visibleTabs} />
          <div ref={inspectorRef} className="workflow-inspector-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain" onScroll={(event) => { scrollPositions.current[view] = event.currentTarget.scrollTop; try { sessionStorage.setItem(`qingzhou:inspector-scroll:${item.id}`, JSON.stringify(scrollPositions.current)); } catch { /* Optional reading position. */ } }}>
            <div hidden={view !== "design" && view !== "modules"} className="mx-auto max-w-[720px]"><RequirementDesign view={view === "modules" ? "modules" : "design"} onDesign={() => selectView("design")} actionsTarget={view === "design" || view === "modules" ? actionsTarget : null} onDraftBlocked={setDraftBlocked} versionInProgress={!!prd && step.confirmedPrdId === prd.id} state={state} item={item} onRefresh={onRefresh} onScope={() => setSettingsOpen(true)} onConversation={() => { openConversation(); setDiscussionRequest((value) => value + 1); if (item.taskId) act(async () => { await socketClient.send("task.policy.set", { mode: "ask", approvalPolicy: "read_only" }, item.taskId!); }); }} /></div>
            <RequirementWorkflow navigationRef={navigation} actionsTarget={view !== "design" ? actionsTarget : null} onViewChange={selectView} settingsOpen={settingsOpen} onCloseSettings={() => setSettingsOpen(false)} state={state} item={item} items={items} onRefresh={onRefresh} view={view}
              scopeContent={<><DocumentPath projectId={item.projectId} path={prd?.document?.path} /><RequirementSource item={item} />{sourcePrd ? <p className="text-sm mt-3">子需求来源：{state.scopes.find((entry) => entry.id === sourcePrd.scopeId)?.title} · 已固化 PRD v{sourcePrd.version}</p> : null}{prd?.frozenAt ? <p className="workflow-design-note">需求已固化，范围编辑已关闭；请在“设计”创建关联子需求。</p> : <WorkObjectivePanel embedded details={details} onClose={onClose} onSave={onSave} onFeedback={async () => undefined} onAccept={() => undefined} onReopen={() => onReopen(item.id)} onDelete={async () => undefined} onOpenConversation={openConversation} />}</>} />
          </div>
          <div ref={setActionsTarget} className="workflow-review-footer" aria-label="当前页操作" />
        </div>
        {split ? <div className="w-1 shrink-0 cursor-col-resize border-l border-divider hover:bg-accent focus-visible:bg-accent" role="separator" tabIndex={0} aria-label="调整对话与审阅宽度" aria-orientation="vertical" aria-valuemin={40} aria-valuemax={70} aria-valuenow={width} onDoubleClick={() => setWidth(61)} onKeyDown={(event) => { if (["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) { event.preventDefault(); setWidth(event.key === "Home" ? 61 : Math.min(70, Math.max(40, width + (event.key === "ArrowLeft" ? -3 : 3)))); } }} onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)} onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) { const box = event.currentTarget.parentElement!.getBoundingClientRect(); setWidth(Math.min(70, Math.max(40, (event.clientX - box.left) / box.width * 100))); } }} onPointerUp={(event) => event.currentTarget.releasePointerCapture(event.pointerId)} /> : null}
        <aside className="flex min-h-0 min-w-0 flex-1 flex-col" id="workroom-panel-conversation" hidden={!showConversation}>
          {workspace?.removedAt ? <div className="workflow-empty"><h3>工作区已清理</h3><p>执行内容与工具记录仍可在“历史”中查看。</p><button className="btn btn-secondary" onClick={() => { selectView("history"); openReview(); }}>查看历史</button></div> : <WorkConversationDrawer key={item.id} embedded discussionRequest={discussionRequest} item={item} onClose={onClose} onOpenFull={() => onOpenFull(item)} />}
        </aside>
      </div>
    </section>
  );
}

function RequirementSource({ item }: { item: WorkItemSummary }) {
  const source = item.source;
  const editor = useConversationDraft(item.taskId, item.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!source) return null;
  return <section className="workflow-source text-sm mb-4"><h3 className="font-medium">{source.integrationId ? "撤销来源" : "讨论来源"}</h3>
    {source.excerpt ? <details className="mt-2"><summary>查看创建时保存的讨论依据</summary><pre className="workflow-code">{source.excerpt}</pre></details> : null}
    {source.taskId ? <Link className="btn btn-secondary mt-2" to="/" onClick={() => useAgentStore.getState().setActiveTask(source.taskId!)}>查看原始对话</Link> : null}
    {source.integrationId ? <p className="text-mute mt-2">通过新需求撤销集成 {source.integrationId}，原主线历史保留。</p> : null}
    {source.images?.length ? <div className="mt-2"><p>创建时保存的来源图片 · {source.images.length}</p><div className="workflow-source-images">{source.images.map((image, index) => image.dataUrl?.startsWith("data:image/") ? <img key={index} src={image.dataUrl} alt={image.name || `来源图片 ${index + 1}`} /> : null)}</div><button className="btn btn-secondary mt-2" disabled={busy} onClick={() => {
      setBusy(true); setError(""); void (async () => {
        for (const image of source.images ?? []) {
          if (!image.dataUrl?.startsWith("data:image/")) continue;
          const blob = await fetch(image.dataUrl).then((response) => response.blob());
          const body = new FormData(); body.append("file", blob, image.name || "来源图片.png");
          const response = await fetch("/uploads", { method: "POST", credentials: "same-origin", body });
          if (!response.ok) throw new Error("来源图片上传失败，请重试");
          const uploaded = await response.json() as { id: string };
          editor.setImages((current) => [...current, { id: uploaded.id, name: image.name || "来源图片", previewUrl: image.dataUrl! }]);
        }
      })().catch((reason) => setError(reason instanceof Error ? reason.message : "添加来源图片失败")).finally(() => setBusy(false));
    }}>{busy ? "正在添加…" : "将来源图片加入本轮草稿"}</button></div> : null}
    {error ? <p className="text-danger" role="alert">{error}</p> : null}
    {!source.integrationId ? <p className="text-mute mt-2">来源讨论不代表交付或验证；原目录未提交改动不会自动复制。</p> : null}
  </section>;
}
