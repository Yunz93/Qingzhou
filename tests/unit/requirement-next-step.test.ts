import { describe, expect, it } from "vitest";
import { type IntegrationAttempt, type WorkflowCycle, type WorkflowProjectState, type WorkItemSummary } from "@qingzhou/protocol";
import { requirementNextStep } from "../../apps/web/src/lib/requirement-next-step";

const stamp = "2026-11-27T00:00:00.000Z";

function fixture() {
  const item: WorkItemSummary = {
    schemaVersion: 1, id: "a", title: "搜索", description: "搜索文件", acceptanceCriteria: "返回命中项",
    projectId: "project", state: "open", cwd: "/repo", rank: 1, createdAt: stamp, updatedAt: stamp, completedAt: null,
    archivedAt: null, latestRun: null, latestRunId: null, taskId: null, runCount: 1, feedbackCount: 0,
  };
  const scope = { id: "scope", itemId: item.id, version: 1, title: item.title, description: item.description, acceptanceCriteria: item.acceptanceCriteria, createdAt: stamp };
  const config = { projectId: item.projectId, repository: "/repo", commonDir: "/repo/.git", targetBranch: "main", revision: 1, concurrency: 2, paused: false, updatedAt: stamp,
    checks: [{ id: "test", name: "检查", command: "test", required: true, timeoutMs: 2000, resource: "" }] };
  const prd = { id: "prd", itemId: item.id, scopeId: scope.id, previousId: null, version: 3, reason: "", content: "搜索文件", moduleChanges: [], deliveryId: null, createdAt: stamp, confirmedAt: stamp, frozenAt: null };
  const state: WorkflowProjectState = { schemaVersion: 1, configs: [config], scopes: [scope], tickets: [], deliveries: [], verifications: [], acceptances: [], integrations: [], dependencies: {},
    workspaces: [], workspaceStates: {}, plans: [{ itemId: item.id, currentPrdId: prd.id, confirmedScopeId: scope.id }], prds: [prd], events: [], head: "base", mainVerification: null };
  const other = { ...item, id: "b", title: "导出" };
  const next = () => requirementNextStep(state, item, [item, other]);
  function run() {
    const ticket: WorkflowProjectState["tickets"][number] = { id: "ticket", itemId: item.id, scopeId: scope.id, prdId: prd.id, projectId: item.projectId, createdAt: stamp,
      phase: "implementation", kind: "initial", requestId: "start", status: "finished", instruction: "", error: null, integrationId: null, runId: null };
    state.tickets.push(ticket);
    return ticket;
  }
  function deliver() {
    const ticket = run();
    const delivery = { id: "delivery", itemId: item.id, scopeId: scope.id, prdId: prd.id, ticketId: ticket.id, runId: null, baseline: "base", commit: "feature", tree: "code", files: [], patch: "", summary: "", verificationId: "checks", createdAt: stamp };
    state.deliveries.push(delivery);
    state.workspaceStates[item.id] = { head: delivery.commit, dirty: false, error: null };
    const check: WorkflowProjectState["verifications"][number] = { id: delivery.verificationId, phase: "delivery", commit: delivery.commit, tree: delivery.tree, subjectId: delivery.id, projectId: item.projectId, itemId: item.id,
      status: "passed", configRevision: 1, environment: "local", error: null, startedAt: stamp, finishedAt: stamp,
      checks: [{ ...config.checks[0]!, cwd: "/repo", startedAt: stamp, finishedAt: stamp, exitCode: 0, status: "passed", output: "", truncated: false }] };
    state.verifications.push(check);
    return check;
  }
  function accept() {
    const check = deliver();
    state.acceptances.push({ id: "acceptance", itemId: item.id, scopeId: scope.id, deliveryId: check.subjectId, note: "已核对", decision: "accepted", createdAt: stamp });
    state.prds![0]!.frozenAt = stamp;
    state.prds![0]!.deliveryId = check.subjectId;
    return check;
  }
  function integrate() {
    const check = accept();
    const attempt: IntegrationAttempt = { id: "integration", itemId: item.id, projectId: item.projectId, deliveryId: check.subjectId, requestId: "prepare", repositoryKey: "/repo/.git", targetBranch: "main", status: "ready",
      baseline: state.head, candidate: "candidate", tree: "combined-code", workspace: "/candidate", conflicts: [], patch: "", verificationId: "combined-check", error: null, mergedCommit: null, createdAt: stamp, updatedAt: stamp };
    state.integrations.push(attempt);
    state.verifications.push({ ...check, phase: "integration", id: attempt.verificationId!, subjectId: attempt.id, commit: attempt.candidate!, tree: attempt.tree! });
    return attempt;
  }
  return { item, other, state, next, run, deliver, accept, integrate };
}

describe("the next decision in the requirement workroom", () => {
  it("asks for scope and PRD in order, then offers implementation on the confirmed version", () => {
    const f = fixture();
    f.state.plans![0]!.confirmedScopeId = null;
    f.state.prds![0]!.confirmedAt = null;
    expect(f.next()).toMatchObject({ action: "design", label: "查看需求范围" });
    f.state.plans![0]!.confirmedScopeId = "scope";
    expect(f.next()).toMatchObject({ action: "design", label: "审阅 PRD" });
    f.state.prds![0]!.confirmedAt = stamp;
    expect(f.next()).toMatchObject({ action: "start", title: "PRD v3 已确认", detail: "" });
    f.state.configs[0]!.paused = true;
    expect(f.next().action).toBeNull();
  });

  it("handles incomplete unversioned legacy requirements and closed or archived items", () => {
    const f = fixture();
    delete f.state.plans;
    delete f.state.prds;
    f.item.description = "";
    expect(f.next().action).toBe("scope");
    f.item.description = "搜索文件";
    expect(f.next().action).toBe("start");
    f.item.state = "completed";
    expect(f.next().action).toBe("history");
    f.item.state = "archived";
    expect(f.next().title).toContain("归档");
    f.item.state = "open";
    f.state.workspaces.push({ itemId: f.item.id, branch: "work/a", path: "/work/a", baseline: "base", createdAt: stamp, originalPath: "/repo", removedAt: stamp });
    expect(f.next()).toMatchObject({ title: "需求工作区已清理", action: "history" });
  });

  it("shows the actual queue reason and directs a human decision to the conversation", () => {
    const f = fixture();
    const ticket = f.run();
    ticket.status = "queued";
    f.state.queue = { running: 1, verifying: 0, reserved: 0, used: 1, limit: 1, reasons: { a: "等待前置合入：导出" }, resourceWaits: {} };
    expect(f.next()).toMatchObject({ action: null, detail: "等待前置合入：导出" });
    ticket.status = "running";
    expect(f.next()).toMatchObject({ action: "conversation", label: "查看对话" });
    f.item.latestRun = { id: "run", objectiveId: f.item.id, taskId: "task", kind: "initial", instruction: "搜索文件", status: "waiting_approval", resultSummary: null, resultMessageId: null,
      errorMessage: null, createdAt: stamp, startedAt: stamp, finishedAt: null };
    expect(f.next().label).toBe("处理审批");
    f.item.latestRun.status = "waiting_input";
    expect(f.next().label).toBe("回答问题");
    ticket.status = "interrupted";
    expect(f.next()).toMatchObject({ title: "本轮实施已停止", action: "start" });
  });

  it("asks to inspect the actual files after a manual round but never duplicates an active cycle", () => {
    const f = fixture();
    f.run();
    expect(f.next()).toMatchObject({ action: "changes", label: "查看改动并运行检查" });
    const cycle: WorkflowCycle = { id: "cycle", itemId: f.item.id, scopeId: "scope", prdId: "prd", requestId: "start-cycle", configRevision: 1, createdAt: stamp, maxRepairs: 2, repairs: 0, status: "running", error: null, deliveryId: null };
    f.state.cycles = [cycle];
    expect(f.next().action).toBe("delivery");
    cycle.status = "verifying";
    expect(f.next().action).toBe("delivery");
    cycle.status = "cancelled";
    expect(f.next().action).toBe("changes");
    cycle.status = "paused";
    cycle.error = "项目检查配置已变化";
    f.state.tickets[0]!.requestId = "cycle:cycle:0";
    expect(f.next()).toMatchObject({ detail: "项目检查配置已变化", action: "changes" });
    cycle.prdId = "older-prd";
    cycle.status = "verifying";
    expect(f.next().action).toBe("changes");
  });

  it("keeps checks, acceptance and feedback distinct", () => {
    const f = fixture();
    const check = f.deliver();
    for (const status of ["queued", "running", "failed", "unverified", "interrupted"] as const) {
      check.status = status;
      expect(f.next().action).toBe("checks");
    }
    check.status = "passed";
    expect(f.next()).toMatchObject({ action: "acceptance", label: "按验收标准核对" });
    f.state.acceptances.push({ id: "reject", itemId: "a", scopeId: "scope", deliveryId: check.subjectId, decision: "rejected", note: "还缺少分页", createdAt: stamp });
    expect(f.next()).toMatchObject({ action: "acceptance", detail: "还缺少分页" });
  });

  it("explains the next compatibility check with actual merged titles or an unnamed change to main", () => {
    const f = fixture();
    f.accept();
    expect(f.next()).toMatchObject({ action: "prepare", label: "准备合入主线" });
    f.state.baselineRelations = { a: { behind: true, includedItemIds: [f.other.id] } };
    expect(f.next().detail).toContain("「导出」已先合入");
    expect(f.next().label).toBe("检查与最新主线的兼容性");
    f.state.baselineRelations.a!.includedItemIds = [];
    expect(f.next().detail).toContain("主线已有新的提交");
    f.state.workspaceStates.a!.dirty = true;
    expect(f.next().action).toBe("delivery");
  });

  it("shows progress and problems even when the source PRD has already frozen", () => {
    const f = fixture();
    const attempt = f.integrate();
    for (const [status, title] of [["queued", "合入准备已排队"], ["preparing", "正在准备合入"], ["verifying", "正在检查与最新主线的兼容性"], ["merging", "正在合入主线"], ["conflicts", "合入前有冲突，等你处理"], ["failed", "合入准备遇到问题"]] as const) {
      attempt.status = status;
      expect(f.next()).toMatchObject({ title, action: "integration" });
    }
    attempt.status = "stale";
    expect(f.next()).toMatchObject({ title: "合入依据已变化", action: "prepare" });
    f.state.workspaceStates.a!.dirty = true;
    expect(f.next().action).toBe("integration");
    f.state.workspaceStates.a!.dirty = false;
    attempt.status = "cancelled";
    expect(f.next().action).toBe("prepare");
  });

  it("requires a current compatibility check and review of this exact candidate, tree and PRD", () => {
    const f = fixture();
    const attempt = f.integrate();
    expect(f.next().label).toBe("复审合入结果");
    attempt.review = { candidate: attempt.candidate!, tree: attempt.tree!, prdId: "other", decision: "compatible", note: "核对", createdAt: stamp };
    expect(f.next().label).toBe("复审合入结果");
    attempt.review.prdId = "prd";
    attempt.review.tree = "old-combination";
    expect(f.next().label).toBe("复审合入结果");
    attempt.review.tree = attempt.tree!;
    attempt.review.candidate = "old-candidate";
    expect(f.next().label).toBe("复审合入结果");
    attempt.review.candidate = attempt.candidate!;
    expect(f.next().action).toBe("merge");
    const proof = f.state.verifications.at(-1)!;
    proof.subjectId = "another-attempt";
    expect(f.next().action).toBe("integration");
    proof.subjectId = attempt.id;
    attempt.review.decision = "design_changed";
    expect(f.next().label).toBe("查看复审意见");
    f.state.head = "new-main";
    expect(f.next().label).toBe("查看更新方式");
    attempt.status = "merged";
    f.state.configs[0]!.revision++;
    expect(f.next()).toMatchObject({ title: "已合入主线", action: "integration", label: "查看本次合入" });
  });

  it("keeps a previous round, scope or PRD from taking over the current decision", () => {
    const f = fixture();
    const attempt = f.integrate();
    attempt.status = "merged";
    f.state.prds![0]!.frozenAt = null;
    f.state.tickets.push({ ...f.state.tickets[0]!, id: "new-round" });
    expect(f.next().action).toBe("changes");
    f.state.scopes.push({ ...f.state.scopes[0]!, id: "new-scope", version: 2 });
    expect(f.next().action).toBe("design");
    f.state.scopes.pop();
    f.state.prds!.push({ ...f.state.prds![0]!, id: "prd-4", version: 4 });
    f.state.plans![0]!.currentPrdId = "prd-4";
    expect(f.next()).toMatchObject({ action: "start", title: "PRD v4 已确认", confirmedPrdId: f.state.prds!.at(-1)!.id });
  });

  it("requires a new PRD when a previously unversioned requirement adopts planning", () => {
    const f = fixture();
    f.integrate().status = "merged";
    f.state.plans![0]!.currentPrdId = null;
    f.state.prds = [];
    delete f.state.tickets[0]!.prdId;
    delete f.state.deliveries[0]!.prdId;
    expect(f.next()).toMatchObject({ action: "design", label: "审阅 PRD" });
  });
});
