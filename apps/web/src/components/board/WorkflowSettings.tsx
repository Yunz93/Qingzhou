import { useEffect, useRef, useState } from "react";
import type { WorkflowProjectState, WorkflowCheck } from "@qingzhou/protocol";
import { socketClient } from "../../transport/socket-client";
import { DocumentSettings } from "./DocumentSettings";
import { workflowError as message } from "../../lib/workflow-presentation";
import { useWorkflowAction } from "../../hooks/useWorkflowAction";

export function WorkflowSettings({ projectId, state, onSaved, onOpenStandard }: {
  projectId: string; state: WorkflowProjectState; onSaved: () => Promise<void>; onOpenStandard: () => void;
}) {
  const config = state.configs[0];
  const [info, setInfo] = useState<{ isGit: boolean; repository?: string; branch?: string; branches?: string[]; dirty?: string[]; suggestedChecks?: WorkflowCheck[] }>();
  const [showDocuments, setShowDocuments] = useState(false);
  const documentsButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const [branch, setBranch] = useState(config?.targetBranch ?? "");
  const [concurrency, setConcurrency] = useState(config?.concurrency ?? 1);
  const [checks, setChecks] = useState<WorkflowCheck[]>(config?.checks ?? []);
  const [newCheckId, setNewCheckId] = useState("");
  const newCommand = useRef<HTMLInputElement>(null);
  const { busy, error, setError, run } = useWorkflowAction(projectId);

  useEffect(() => {
    let current = true;
    void socketClient.send<typeof info>("workflow.inspect", { projectId }).then((value) => {
      if (!current) return;
      setInfo(value);
      setBranch((previous) => previous || value?.branch || "");
    }).catch((reason) => { if (current) setError(message(reason)); });
    return () => { current = false; };
  }, [projectId, setError]);
  useEffect(() => {
    if (newCheckId) newCommand.current?.focus();
  }, [newCheckId]);

  const suggestions = (info?.suggestedChecks ?? []).filter(
    (suggestion) => !checks.some((check) => check.id === suggestion.id || check.command === suggestion.command),
  );
  const update = (id: string, patch: Partial<WorkflowCheck>) => {
    setChecks((current) => current.map((check) => check.id === id ? { ...check, ...patch } : check));
  };

  function addCheck() {
    const id = crypto.randomUUID();
    setNewCheckId(id);
    setChecks((current) => [...current, { id, name: "回归检查", command: "", required: true, timeoutMs: 600000, resource: "" }]);
  }

  function openDocuments(open: boolean) {
    setShowDocuments(open);
    requestAnimationFrame(() => (open ? backButton : documentsButton).current?.focus());
  }

  return <div className="workflow-settings-layout">
    <form hidden={showDocuments} className="workflow-settings" onInvalidCapture={(event) => {
      if (!(event.target instanceof HTMLElement)) return;
      // Reveal collapsed inputs before the browser focuses an invalid field.
      for (let panel = event.target.closest("details"); panel; panel = panel.parentElement?.closest("details") ?? null) {
        panel.open = true;
      }
    }} onSubmit={(event) => {
      event.preventDefault();
      void run(() => socketClient.send("workflow.configure", { projectId, targetBranch: branch, concurrency, checks }), onSaved);
    }}>
      <label className="workflow-settings-branch">
        集成分支
        <select aria-label="集成分支" className="field w-full" value={branch} onChange={(event) => setBranch(event.target.value)} required>
          <option value="">选择本地分支</option>
          {info?.branches?.map((name) => <option key={name}>{name}</option>)}
        </select>
      </label>
      {!info && !error ? <p role="status" className="mt-2 text-sm text-mute">正在检查仓库…</p> : null}
      {info && !info.isGit ? <p className="mt-2 text-sm text-danger">请先在项目目录建立 Git 仓库。</p> : null}
      {info?.dirty?.length ? <details className="mt-2 text-sm">
        <summary>原目录有 {info.dirty.length} 个改动</summary>
        <p className="mt-2">新工作区以已提交代码和确认设计为依据。合入时会单独核对这些文件。</p>
        <pre className="workflow-code">{info.dirty.join("\n")}</pre>
      </details> : null}

      <section className="workflow-settings-checks" aria-labelledby="workflow-settings-checks-title">
        <div className="workflow-settings-checks-head">
          <h3 id="workflow-settings-checks-title">项目检查</h3>
          <button type="button" className="btn btn-ghost" onClick={addCheck}>添加检查</button>
        </div>
        {suggestions.length ? <button type="button" className="btn btn-secondary" onClick={() => {
          setChecks((current) => [...current, ...suggestions]);
        }}>添加检测到的 {suggestions.length} 项检查</button> : null}
        {checks.map((check) => <details className="workflow-check-entry" key={check.id} open={newCheckId === check.id || undefined}>
          <summary><span>{check.name || "未命名检查"}</span>{check.command && <code>{check.command}</code>}</summary>
          <fieldset className="workflow-check-config">
            <legend className="sr-only">{check.name || "未命名检查"}</legend>
            <label>名称<input className="field w-full" value={check.name} onChange={(event) => update(check.id, { name: event.target.value })} required maxLength={120} /></label>
            <label>命令<input ref={newCheckId === check.id ? newCommand : undefined} className="field w-full font-mono" value={check.command} onChange={(event) => update(check.id, { command: event.target.value })} required maxLength={4000} placeholder="例如 pnpm test" /></label>
            <details className="workflow-check-options">
              <summary>检查选项</summary>
              <div>
                <label>独占资源<input className="field w-full" value={check.resource} onChange={(event) => update(check.id, { resource: event.target.value })} placeholder="例如 e2e-database" /></label>
                <label>超时（秒）<input className="field w-full" type="number" min={1} max={3600} value={check.timeoutMs / 1000} onChange={(event) => update(check.id, { timeoutMs: Number(event.target.value) * 1000 })} /></label>
              </div>
              <div className="workflow-check-options-actions">
                <label><input type="checkbox" checked={check.required} onChange={(event) => update(check.id, { required: event.target.checked })} />必需检查</label>
                <button type="button" className="btn btn-ghost" onClick={() => setChecks((current) => current.filter((entry) => entry.id !== check.id))}>移除</button>
              </div>
            </details>
          </fieldset>
        </details>)}
        {!checks.some((check) => check.required) ? <p className="text-sm text-mute">验收和合入需要至少一项必需检查。</p> : null}
      </section>

      <details className="workflow-settings-advanced">
        <summary>高级设置</summary>
        {info?.repository ? <p className="break-all text-mute">{info.repository}</p> : null}
        <label className="flex items-center gap-3">并发上限<input aria-label="并发上限" type="number" min={1} max={16} className="field w-20" value={concurrency} onChange={(event) => setConcurrency(Number(event.target.value))} required /></label>
        <details className="text-mute"><summary>检查环境与共享资源</summary>
          <p className="mt-2">封存与集成时运行检查。需要安装依赖时可写入检查命令。共用端口或数据库的检查填写相同的独占资源名，凭据通过环境变量提供。</p>
        </details>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-secondary" ref={documentsButton} onClick={() => openDocuments(true)}>文档位置</button>
          {config ? <button type="button" className="btn btn-ghost" disabled={busy} onClick={onOpenStandard}>项目文件与规范</button> : null}
        </div>
      </details>

      <div className="workflow-settings-footer">
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <button type="submit" className="btn btn-primary" disabled={busy || !info?.isGit}>{busy ? "正在保存…" : "保存编排设置"}</button>
      </div>
    </form>
    <section hidden={!showDocuments} className="workflow-settings-documents">
      <button type="button" className="btn btn-ghost" ref={backButton} onClick={() => openDocuments(false)}>返回编排</button>
      <DocumentSettings projectId={projectId} state={state} />
    </section>
  </div>;
}
