import type { WorkflowProjectState, WorkflowStateRead } from "@qingzhou/protocol";
import { useAgentStore } from "../stores/agent-store";
import { socketClient } from "../transport/socket-client";

type Snapshot = { value: WorkflowProjectState; version: string | null; revision: number; readAt: number };
type Read = { revision: number; result: Promise<WorkflowProjectState> };
type Entry = { snapshot?: Snapshot; pending?: Read };
const projects = new Map<string, Entry>();
let revision = 0;
useAgentStore.subscribe((state, previous) => {
  if (state.workItems !== previous.workItems) revision++;
  if (state.serverInstanceId !== previous.serverInstanceId) projects.clear();
  else if (state.workProjects !== previous.workProjects) {
    const present = new Set(state.workProjects.map((project) => project.id));
    for (const id of projects.keys()) if (!present.has(id)) projects.delete(id);
  }
});

/** The project board and the cross-project inbox read the same live Git state. */
export async function readProjectWorkflow(projectId: string, recentMs = 0, afterPending = false): Promise<WorkflowProjectState> {
  const atStart = revision;
  let entry = projects.get(projectId);
  if (!entry) {
    entry = {};
    projects.set(projectId, entry);
  }
  if (entry.pending) {
    if (!afterPending && entry.pending.revision === atStart) return entry.pending.result;
    await entry.pending.result.catch(() => {});
    if (projects.get(projectId) !== entry) throw new Error("项目连接已变化，请重新加载");
    return readProjectWorkflow(projectId, recentMs);
  }
  const previous = entry.snapshot;
  if (previous && previous.revision === atStart && performance.now() - previous.readAt < recentMs) return previous.value;
  const result = socketClient.send<WorkflowStateRead>("workflow.state", { projectId, ifNoneMatch: previous?.version ?? null })
    .then((response) => {
      if (projects.get(projectId) !== entry) throw new Error("项目连接已变化，请重新加载");
      let value: WorkflowProjectState;
      if ("unchanged" in response) {
        if (!previous || previous.version !== response.version) throw new Error("项目状态版本已失效，请重新加载");
        value = previous.value;
      } else {
        value = response;
      }
      entry.snapshot = { value, version: response.version ?? null, revision: atStart, readAt: performance.now() };
      return value;
    }).finally(() => { delete entry.pending; });
  entry.pending = { revision: atStart, result };
  return result;
}
