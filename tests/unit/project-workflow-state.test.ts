import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentStore } from "../../apps/web/src/stores/agent-store.ts";
import { socketClient } from "../../apps/web/src/transport/socket-client.ts";
import { readProjectWorkflow } from "../../apps/web/src/lib/project-workflow-state.ts";

beforeEach(() => useAgentStore.setState({ serverInstanceId: randomUUID() }));
afterEach(() => vi.restoreAllMocks());

it("shares pending reads and unchanged snapshots, then rereads after an intervening mutation", async () => {
  const projectId = randomUUID();
  const pending = Promise.withResolvers<unknown>();
  const first = { version: "a".repeat(64), head: "original" };
  const changed = { version: "b".repeat(64), head: "next" };
  const send = vi.spyOn(socketClient, "send").mockReturnValueOnce(pending.promise).mockResolvedValueOnce(changed);
  const board = readProjectWorkflow(projectId); const inbox = readProjectWorkflow(projectId);
  useAgentStore.setState({ workItems: [] });
  const update = readProjectWorkflow(projectId);
  const explicit = readProjectWorkflow(projectId, 0, true);
  expect(send).toHaveBeenCalledTimes(1);
  pending.resolve(first);
  const responses = await Promise.all([board, inbox, update, explicit]);
  expect(responses.slice(0, 2)).toEqual([first, first]);
  expect(responses.slice(2)).toEqual([changed, changed]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith("workflow.state", { projectId, ifNoneMatch: first.version });
  send.mockResolvedValueOnce({ unchanged: true, version: changed.version });
  expect(await readProjectWorkflow(projectId)).toBe(changed);
  expect(await readProjectWorkflow(projectId, 4000)).toBe(changed);
  expect(send).toHaveBeenCalledTimes(3);
});

it("discards deleted projects and prevents late reads from replacing a restarted server's state", async () => {
  const projectId = randomUUID();
  const pending = Promise.withResolvers<unknown>();
  const send = vi.spyOn(socketClient, "send").mockReturnValueOnce(pending.promise);
  const old = readProjectWorkflow(projectId);
  useAgentStore.setState({ serverInstanceId: randomUUID() });
  const latest = { version: "d".repeat(64), head: "new instance" };
  send.mockResolvedValueOnce(latest);
  expect(await readProjectWorkflow(projectId)).toBe(latest);
  pending.resolve({ version: "a".repeat(64), head: "old instance" });
  await expect(old).rejects.toThrow("连接已变化");
  expect(await readProjectWorkflow(projectId, 4000)).toBe(latest);
  useAgentStore.setState({ workProjects: [] });
  send.mockResolvedValueOnce(latest);
  await readProjectWorkflow(projectId, 4000);
  expect(send).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenLastCalledWith("workflow.state", { projectId, ifNoneMatch: null });
});
