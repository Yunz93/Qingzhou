import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ScopeRevision, WorkflowConfig, WorkflowProjectState, RequirementPrd } from "@qingzhou/protocol";
import { useWorkflowAction } from "../../hooks/useWorkflowAction";
import { prdFor } from "../../lib/requirement-planning";
import { socketClient } from "../../transport/socket-client";

type Props = {
  state: WorkflowProjectState;
  itemId: string;
  canStart: boolean;
  onStartSingle: () => Promise<void>;
  onRefresh: () => Promise<void>;
};

export function WorkflowCycle({ state, itemId, canStart, onStartSingle, onRefresh }: Props) {
  const cycle = state.cycles?.findLast((entry) => entry.itemId === itemId);
  const active = cycle?.status === "running" || cycle?.status === "verifying";
  const cancellation = useWorkflowAction(cycle?.id ?? itemId);
  if (active) {
    return <div className="workflow-cycle-controls">
      <button type="button" className="btn btn-secondary" disabled={cancellation.busy} onClick={() => {
        void cancellation.run(() => socketClient.send("workflow.cycle.cancel", { id: itemId }), onRefresh);
      }}>停止自动推进，保留当前轮次</button>
      {cancellation.error && <p className="text-danger" role="alert">{cancellation.error}</p>}
    </div>;
  }
  if (!canStart) return null;
  const scope = state.scopes.findLast((entry) => entry.itemId === itemId);
  const prd = prdFor(state, itemId);
  const config = state.configs[0];
  return <StartChoices key={`${itemId}:${scope?.id}:${prd?.id}:${config?.revision}`}
    itemId={itemId} scope={scope} prd={prd} config={config} onStartSingle={onStartSingle} onRefresh={onRefresh} />;
}

function StartChoices({ itemId, scope, prd, config, onStartSingle, onRefresh }: Pick<Props, "itemId" | "onStartSingle" | "onRefresh"> & {
  scope?: ScopeRevision; prd?: RequirementPrd; config?: WorkflowConfig;
}) {
  const { busy, error, setError, run } = useWorkflowAction(itemId);
  const [open, setOpen] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [maxRepairs, setMaxRepairs] = useState(2);
  const trigger = useRef<HTMLButtonElement>(null);
  const repairSelect = useRef<HTMLSelectElement>(null);
  const restoreFocus = useRef(false);
  const blockedId = useId();
  useLayoutEffect(() => {
    if (open) repairSelect.current?.focus();
    else if (restoreFocus.current) {
      trigger.current?.focus();
      restoreFocus.current = false;
    }
  }, [open]);

  const autoBlocked = config?.paused ? "项目已暂停，恢复调度后可自动实施。"
    : !config?.checks.some((check) => check.required) ? "请先在项目设置添加必需检查。" : "";
  function close() {
    setOpen(false);
    setAuthorized(false);
    setMaxRepairs(2);
    setError("");
    restoreFocus.current = true;
  }

  return <section className="workflow-cycle-controls min-w-0" aria-label="实施方式">
    {open && scope && config ? <fieldset className="min-w-0 space-y-2" aria-label="授权本次实施" disabled={busy} onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!busy) close(); }
    }}>
      <legend className="text-sm font-medium">授权本次实施</legend>
      <p className="text-xs text-mute break-words">{scope.title} · 范围 v{scope.version}{prd ? ` · PRD v${prd.version}` : ""}</p>
      <label className="flex items-center gap-2 text-sm">最多自动修复
        <select ref={repairSelect} className="field" aria-label="最多自动修复轮次" value={maxRepairs} onChange={(event) => {
          setMaxRepairs(Number(event.target.value));
          setAuthorized(false);
        }}>
          {[0, 1, 2, 3].map((value) => <option key={value} value={value}>{value} 轮</option>)}
        </select>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 shrink-0" checked={authorized} onChange={(event) => setAuthorized(event.target.checked)} />
        <span>我授权墨问按当前范围实施，将本需求全部改动记录为交付版本，并运行项目检查。{maxRepairs ? `检查失败时最多自动修复 ${maxRepairs} 轮。` : "检查失败时停下，等我处理。"}</span>
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary" disabled={!authorized || !!autoBlocked} onClick={() => {
          void run(() => socketClient.send("workflow.cycle.start", { id: itemId, maxRepairs,
            expected: { scopeId: scope.id, prdId: prd?.id ?? null, configRevision: config.revision } }), async () => {
            setAuthorized(false); setOpen(false); await onRefresh();
          });
        }}>确认并开始实施</button>
        <button type="button" className="btn btn-ghost" onClick={close}>取消</button>
      </div>
    </fieldset> : <>
      <div className="workflow-start-choices flex flex-wrap gap-2">
        <button type="button" ref={trigger} className="btn btn-primary" title="检查通过后，等你验收" aria-describedby={autoBlocked ? blockedId : undefined} disabled={busy || !scope || !!autoBlocked} onClick={() => { setError(""); setOpen(true); }}>实施并自动验证</button>
        <button type="button" className="btn btn-ghost" title="实施结束后手动检查" disabled={busy} onClick={() => { void run(onStartSingle); }}>只执行一轮</button>
      </div>
      {autoBlocked && <p id={blockedId} className="mt-1 text-xs text-mute">{autoBlocked}</p>}
    </>}
    {error && <p className="mt-2 text-sm text-danger" role="alert">{error}</p>}
  </section>;
}
