import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { WorkflowProjectState, WorkItemSummary } from "@qingzhou/protocol";
import { LayoutGrid, List, ListFilter, Plus, Search } from "lucide-react";
import { requirementStatus } from "../../lib/requirement-state";
import { planningReady } from "../../lib/requirement-planning";
import { useViewPreference } from "../../hooks/useViewPreference";
import { useWorkflowAction } from "../../hooks/useWorkflowAction";
import { socketClient } from "../../transport/socket-client";
import { WorkflowMenu } from "./WorkflowTabs";

const REQUIREMENT_LANES = [
  { id: "planned", label: "待推进" },
  { id: "running", label: "实施中" },
  { id: "delivery", label: "交付与集成" },
  { id: "merged", label: "已合入" },
] as const;

const filters = [
  { id: "active", label: "全部" }, { id: "attention", label: "需要关注" },
  { id: "implemented", label: "已实现" }, { id: "accepted", label: "已验收" },
  { id: "merged", label: "已合入" }, { id: "archived", label: "归档" },
];

export function WorkflowDashboard({ state, items, onSelect, onCreate, onStart, onStop, onConversation, onArchive, onRefresh }: {
  state: WorkflowProjectState; items: WorkItemSummary[]; onSelect: (item: WorkItemSummary, panel?: string) => void;
  onCreate: () => void; onStart: (id: string) => void; onStop: (id: string) => void;
  onConversation: (item: WorkItemSummary) => void; onArchive: (id: string) => void; onRefresh: () => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const projectId = items[0]?.projectId ?? state.configs[0]?.projectId ?? "";
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useViewPreference(`qingzhou:query:${projectId}`, "");
  const [savedFilter, saveFilter] = useViewPreference(`qingzhou:filter:${projectId}`, "active");
  const filter = params.get("status") ?? savedFilter;
  const setFilter = (next: string) => { saveFilter(next); setParams((previous) => { previous.set("status", next); return previous; }, { replace: true }); };
  const [layout, setLayout] = useViewPreference(`qingzhou:layout:${projectId}`, "list");
  const { busy, error, run } = useWorkflowAction(projectId);
  const sorted = useMemo(() => items.slice().sort((a, b) => a.rank - b.rank), [items]);
  const statuses = useMemo(() => new Map(items.map((item) => [item.id, requirementStatus(state, item)])), [state, items]);
  const statusFor = (item: WorkItemSummary) => statuses.get(item.id)!;
  const matches = (item: WorkItemSummary, value: string) => {
    const status = statusFor(item);
    if (value === "archived") return item.state === "archived";
    if (item.state === "archived") return false;
    if (value === "attention") return !!status.action;
    if (value === "implemented") return status.valid;
    if (value === "accepted") return status.acceptance === "已验收";
    if (value === "merged") return status.merged;
    return true;
  };
  const filtered = sorted.filter((item) => matches(item, filter) && `${item.title} ${item.description}`.toLowerCase().includes(query.toLowerCase()));
  const eligible = (item: WorkItemSummary) => item.state === "open" && planningReady(state, item.id) && !!item.description.trim() && !!item.acceptanceCriteria.trim() && !["running", "queued"].includes(statusFor(item).ticket?.status ?? "");
  const selectable = filtered.filter(eligible);
  const showSelection = optionsOpen && items.length > 1 && selectable.length > 0;
  const selectedIds = selectable.filter((item) => selected.includes(item.id)).map((item) => item.id);
  const send = (type: "workflow.enqueue" | "workItem.reorder" | "workItem.reopen", payload: object) => run(
    () => socketClient.send(type, payload), async () => { setSelected([]); await onRefresh(); });
  const visibleOrder = sorted.filter((item) => item.state !== "archived");
  const renderItem = (item: WorkItemSummary) => {
    const status = statusFor(item);
    const waiting = (state.dependencies[item.id] ?? []).filter((id) => !state.integrations.some((attempt) => attempt.itemId === id && attempt.status === "merged"));
    const running = status.ticket?.status === "running" || status.ticket?.status === "queued";
    const previous = visibleOrder[visibleOrder.findIndex((entry) => entry.id === item.id) - 1];
    const stage = item.state === "archived" ? "已归档" : status.merged ? "已合入" : status.attempt && (status.valid || status.action?.kind === "integration") ? status.integration
      : status.acceptance === "需返工" ? "需返工" : status.acceptance === "已验收" ? "待合入" : status.valid ? "待验收" : status.implementation;
    const note = status.ticket?.error || (waiting.length ? `等待前置合入：${waiting.map((id) => items.find((entry) => entry.id === id)?.title ?? id).join("、")}` : state.queue?.reasons[item.id])
      || (status.action?.kind === "design" || status.action?.kind === "failure" || status.acceptance === "需返工" ? status.action?.reason : undefined);
    const descriptionMatches = query && !item.title.toLowerCase().includes(query.toLowerCase());
    return <li key={item.id} className="workflow-requirement">
      {showSelection && eligible(item) ? <input type="checkbox" aria-label={`选择 ${item.title}`} disabled={busy} checked={selectedIds.includes(item.id)} onChange={(event) => setSelected(event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id))} /> : null}
      <button className="workflow-item-main" onClick={() => onSelect(item)}>
        <span className="workflow-item-title">{item.title}</span>
        <span className="workflow-item-state" data-active={running} data-done={status.merged}>{stage}</span>
        {note && note !== stage ? <span className={`workflow-item-note ${status.ticket?.error ? "text-danger" : "text-mute"}`}>{note}</span> : null}
        {descriptionMatches ? <span className="workflow-item-description">{item.description}</span> : null}
      </button>
      <div className="workflow-item-actions">
        {item.state === "archived" ? <button className="btn btn-secondary" disabled={busy} onClick={() => void send("workItem.reopen", { id: item.id })}>恢复需求</button>
          : <WorkflowMenu label={`${item.title} 的更多操作`} actions={[
              { label: running ? "停止本轮" : item.state === "completed" ? "重新打开" : "只执行一轮", disabled: busy || (!running && item.state === "open" && !planningReady(state, item.id)), run: () => running ? onStop(item.id) : item.state === "completed" ? void send("workItem.reopen", { id: item.id }) : onStart(item.id) },
              ...(item.taskId && !state.workspaces.some((entry) => entry.itemId === item.id && entry.removedAt) ? [{ label: "专注对话", run: () => onConversation(item) }] : []),
              ...(["delivery", "merged"].includes(status.lane) ? [{ label: "查看交付", run: () => onSelect(item, "delivery") }] : []),
              { label: "上移优先级", disabled: busy || !previous, run: () => void send("workItem.reorder", { id: item.id, beforeId: previous?.id }) },
              { label: "归档需求", run: () => onArchive(item.id) },
            ]} />}
      </div>
    </li>;
  };
  const createButton = <button className="btn btn-primary" onClick={onCreate}><Plus size={14} />新建需求</button>;
  const emptyProject = items.length === 0 && !query && filter === "active";
  return <section aria-label="需求列表" className="workflow-dashboard">
    {emptyProject ? <div className="workflow-empty"><h3>暂无需求</h3>{createButton}</div> : <div className="workflow-list-toolbar">
      <div className="workflow-search"><Search size={15} /><input type="search" className="field" aria-label="搜索需求" placeholder="搜索需求" value={query} onChange={(event) => { setQuery(event.target.value); setSelected([]); }} /></div>
      <button type="button" className="btn btn-ghost" aria-label="列表选项" title="列表选项" aria-expanded={optionsOpen} onClick={() => { setOptionsOpen(!optionsOpen); setSelected([]); }}><ListFilter size={16} />{filter !== "active" ? filters.find((entry) => entry.id === filter)?.label : null}</button>
      {createButton}</div>}
    {!emptyProject && optionsOpen ? <div className="workflow-list-options" role="group" aria-label="列表选项">
      <label className="workflow-status-filter"><span className="sr-only">需求状态</span><select className="field" aria-label="需求状态筛选" value={filter} onChange={(event) => { setFilter(event.target.value); setSelected([]); }}>
      {filters.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
    </select></label>
      <div className="workflow-layout-switch" role="group" aria-label="需求展示方式"><button aria-label="列表视图" aria-pressed={layout === "list"} onClick={() => setLayout("list")}><List size={16} /></button><button aria-label="看板视图" aria-pressed={layout === "board"} onClick={() => setLayout("board")}><LayoutGrid size={16} /></button></div>
    </div> : null}

    {error ? <p role="alert" className="my-2 text-sm text-danger">{error}</p> : null}
    {showSelection ? <div className="workflow-selection-bar"><label><input type="checkbox" aria-label="选择当前可执行需求" disabled={busy} checked={selectedIds.length === selectable.length} onChange={(event) => setSelected(event.target.checked ? selectable.map((item) => item.id) : [])} />{selectedIds.length ? `已选择 ${selectedIds.length} 个需求` : "选择可执行需求"}</label>
      {selectedIds.length ? <div className="flex gap-2"><button className="btn btn-ghost" onClick={() => setSelected([])}>取消选择</button><button className="btn btn-primary" disabled={busy} onClick={() => void send("workflow.enqueue", { ids: selectedIds })}>{busy ? "正在加入队列…" : `开始所选（${selectedIds.length}）`}</button></div> : null}</div> : null}
    {filtered.length > 0 && (layout === "list" ? (
      <ul className="workflow-requirements-list">{filtered.map(renderItem)}</ul>
    ) : (
      <div className="workflow-kanban">
        {REQUIREMENT_LANES.map((lane) => {
          const entries = filtered.filter((item) => statusFor(item).lane === lane.id);
          return <section key={lane.id} aria-label={lane.label} data-empty={entries.length === 0}>
            <h3>{lane.label}<span>{entries.length}</span></h3>
            {entries.length ? <ul>{entries.map(renderItem)}</ul> : <p className="sr-only">暂无需求</p>}
          </section>;
        })}
      </div>
    ))}
    {!filtered.length && !emptyProject ? <div className="workflow-empty"><h3>{query || filter !== "active" ? "没有匹配的需求" : "暂无进行中的需求"}</h3>{query || filter !== "active" ? <button className="btn btn-secondary" onClick={() => { setQuery(""); setFilter("active"); }}>清除筛选</button> : null}</div> : null}
  </section>;
}
