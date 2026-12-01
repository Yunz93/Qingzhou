import { useState } from "react";
import type { WorkflowProjectState, WorkItemSummary } from "@qingzhou/protocol";
import { useAgentStore } from "../../stores/agent-store";
import { requirementStatus } from "../../lib/requirement-state";

export function useAttentionItems(state: WorkflowProjectState, items: WorkItemSummary[]) {
  const approvals = useAgentStore((store) => store.pendingApprovals);
  const questions = useAgentStore((store) => store.pendingInteractions);
  return items.filter((item) => item.state !== "archived").flatMap((item) => {
    const action = approvals.some((entry) => entry.taskId === item.taskId) ? { kind: "approval", reason: "执行等待操作审批", label: "处理审批", view: "conversation" as const }
      : questions.some((entry) => entry.taskId === item.taskId) ? { kind: "question", reason: "Agent 需要你的回答", label: "回答问题", view: "conversation" as const } : requirementStatus(state, item).action;
    return action ? [{ item, action }] : [];
  });
}
export function AttentionInbox({ entries, onSelect }: { entries: ReturnType<typeof useAttentionItems>; onSelect: (item: WorkItemSummary, panel: string) => void }) {
  const [filter, setFilter] = useState("");
  const labels: Record<string, string> = { design: "需求与 PRD 确认", approval: "操作审批", question: "等待回答", acceptance: "交付验收", merge: "确认合入", integration: "冲突与集成失败", rework: "需返工", failure: "中断与失败", verification: "封存与验证" };
  const kinds = [...new Set(entries.map((entry) => entry.action.kind))];
  const selected = kinds.includes(filter) ? filter : "";
  const visible = entries.filter((entry) => !selected || entry.action.kind === selected);
  return <section className="workflow-inbox" aria-label="项目待我处理">
    {kinds.length > 1 ? <select aria-label="筛选待处理事项" className="field" value={selected} onChange={(event) => setFilter(event.target.value)}><option value="">全部事项</option>{kinds.map((kind) => <option key={kind} value={kind}>{labels[kind]}</option>)}</select> : null}
    {visible.length ? <ul>{visible.map(({ item, action }) => <li key={item.id}><div><h4>{item.title}</h4><p>{action.reason}</p></div><button className="btn btn-secondary" onClick={() => onSelect(item, action.view)}>{action.label}</button></li>)}</ul>
      : <div className="workflow-empty"><h3>当前没有待处理事项</h3></div>}
  </section>;
}
