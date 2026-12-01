import type { IntegrationAttempt, WorkflowProjectState, WorkItemSummary } from "@qingzhou/protocol";
import { planningReady, prdFor } from "./requirement-planning";
import { requirementStatus } from "./requirement-state";

type NextAction = "start" | "scope" | "design" | "conversation" | "changes" | "checks" | "delivery" | "acceptance" | "prepare" | "integration" | "merge" | "history";
export type RequirementNextStep = { title: string; detail: string; action: NextAction | null; label?: string; confirmedPrdId?: string };

function step(title: string, detail: string, action: NextAction | null = null, label?: string): RequirementNextStep {
  return { title, detail, action, label };
}

function mainlineChange(state: WorkflowProjectState, itemId: string, items: WorkItemSummary[]) {
  const relation = state.baselineRelations?.[itemId];
  if (!relation?.behind || relation.error) return "";
  const names = relation.includedItemIds.flatMap((id) => {
    const name = items.find((item) => item.id === id)?.title ?? state.scopes.findLast((scope) => scope.itemId === id)?.title;
    return name ? [`「${name}」`] : [];
  });
  if (!names.length) return "主线已有新的提交，";
  const examples = names.slice(0, 2).join("、");
  return `${examples}${names.length > 2 ? `等 ${names.length} 项需求` : ""}已先合入，`;
}

function candidateStep(attempt: IntegrationAttempt, current: boolean, change: string, prdId?: string): RequirementNextStep {
  const details = (title: string, detail: string, label = "查看合入详情") => step(title, detail, "integration", label);
  switch (attempt.status) {
    case "queued": return details("合入准备已排队", "轮到这个需求时，墨问会将改动与目标主线组合并运行检查。");
    case "preparing": return details("正在准备合入", `${change}墨问正在将这份交付与最新主线组合。`);
    case "verifying": return details("正在检查与最新主线的兼容性", `${change}墨问正在检查组合后的代码。`, "查看检查进度");
    case "merging": return details("正在合入主线", `墨问正在将已确认的版本写入 ${attempt.targetBranch}。`);
    case "conflicts": return details("合入前有冲突，等你处理", "请查看冲突文件，在原对话处理后重新检查。", "查看冲突");
    case "failed": return details("合入准备遇到问题", attempt.error || "请查看本次合入记录，处理问题后重新检查。", "查看失败原因");
    case "stale": return details("合入依据已变化", `${change || "原合入版本已过期，"}请基于最新主线重新准备。`, "查看更新方式");
    case "cancelled": return details("本次合入已取消", "本次记录保留在交付中。", "查看合入记录");
    case "merged": return details("已合入主线", `这份交付已合入 ${attempt.targetBranch}。`, "查看本次合入");
    case "ready": {
      if (!current) return details("原合入版本需要重新核对", `${change || "合入依据已变化，"}请查看当前交付、主线和检查结果后更新合入版本。`, "查看更新方式");
      const review = attempt.review;
      const reviewed = review && review.candidate === attempt.candidate && review.tree === attempt.tree && review.prdId === prdId;
      if (reviewed && review.decision === "design_changed") return details("合入会改变已确认的设计", "请核对复审意见，取消本次合入后创建关联子需求。", "查看复审意见");
      if (reviewed) return step("与最新主线一起检查通过，等你确认合入", `行为复审已通过。请在合入详情中确认将这一版本写入 ${attempt.targetBranch}。`, "merge", "确认合入");
      return details("与最新主线一起检查通过，等你复审", "请核对组合后的行为是否符合已确认的设计，并记录依据。", "复审合入结果");
    }
  }
}

/** The next decision always belongs to the current scope, PRD and implementation round. */
export function requirementNextStep(state: WorkflowProjectState, item: WorkItemSummary, items: WorkItemSummary[], status = requirementStatus(state, item)): RequirementNextStep {
  const { scope, ticket, implementationTicket, delivery, verification, attempt } = status;
  if (item.state === "archived") return step("需求已归档", "可以查看执行记录和历次交付。", "history", "查看历史");
  if (status.merged && attempt) return candidateStep(attempt, false, "");
  if (state.workspaces.some((entry) => entry.itemId === item.id && entry.removedAt)) return step("需求工作区已清理", "可以查看执行记录和历次交付。", "history", "查看历史");
  const plan = state.plans?.find((entry) => entry.itemId === item.id);
  const prd = prdFor(state, item.id);
  const cycle = state.cycles?.findLast((entry) => entry.itemId === item.id && entry.scopeId === scope?.id && entry.prdId === prd?.id);
  const currentRound = !!scope && implementationTicket?.scopeId === scope.id && (!plan || (!!prd && implementationTicket.prdId === prd.id));
  const currentDelivery = currentRound && delivery?.ticketId === implementationTicket?.id && delivery?.scopeId === scope?.id && delivery?.prdId === prd?.id;
  if (ticket?.status === "queued") return step("已排队，等待开始", state.queue?.reasons[item.id] || "轮到这个需求时，墨问会自动开始。");
  if (ticket?.status === "running") {
    if (status.implementation === "等待批准") return step("操作正在等你批准", "请查看本轮请求，再决定是否允许继续。", "conversation", "处理审批");
    if (status.implementation === "等待回答") return step("墨问正在等你回答", "请在需求对话中回复，继续这一轮。", "conversation", "回答问题");
    return step(status.implementation, cycle?.status === "running" ? "墨问会在实施结束后自动检查改动。" : "可以在原对话中查看本轮进展。", "conversation", "查看对话");
  }
  if (cycle?.status === "verifying" || cycle?.status === "running") {
    if (cycle.status === "verifying" && currentDelivery && delivery && cycle.deliveryId === delivery.id && verification) {
      return step("正在运行项目检查", "墨问会在本轮检查完成后更新进度。", "checks", "查看检查进度");
    }
    return step("正在准备或运行项目检查", "墨问会按本次授权检查改动，完成后更新进度。", "delivery", "查看交付进度");
  }
  if (currentDelivery && attempt && attempt.status !== "cancelled") {
    const change = mainlineChange(state, item.id, items);
    if (attempt.status === "stale" && status.acceptance === "已验收") return step("合入依据已变化", `${change || "原合入版本已过期，"}请将这份交付与最新主线重新组合并检查。`, "prepare", "检查与最新主线的兼容性");
    const evidence = state.verifications.find((entry) => entry.id === attempt.verificationId);
    const current = status.candidateCurrent && status.acceptance === "已验收" && !!attempt.candidate && !!attempt.workspace &&
      evidence?.phase === "integration" && evidence.subjectId === attempt.id && evidence.commit === attempt.candidate;
    return candidateStep(attempt, current, change, delivery?.prdId);
  }
  if (currentDelivery && status.valid) {
    if (status.acceptance === "已验收") {
      const change = mainlineChange(state, item.id, items);
      return step("交付已验收，改动还在需求工作区", change ? `${change}需要检查这份交付和最新主线一起运行是否正常。` : "准备合入后，墨问会检查这份交付与最新主线的兼容性。", "prepare", change ? "检查与最新主线的兼容性" : "准备合入主线");
    }
    if (status.acceptance === "需返工") return step("验收需要调整", status.action?.reason || "请查看反馈，决定下一轮需要调整的内容。", "acceptance", "查看验收反馈");
    return step("项目检查已通过，等你确认实际效果", "请按当前需求的验收标准逐条核对。", "acceptance", "按验收标准核对");
  }
  if (prd?.frozenAt) return step("需求已验收，当前交付依据需要核对", "请查看交付及检查记录，确认工作区和检查配置。", "delivery", "查看交付");
  if (item.state === "completed") return step("需求已关闭", "可以查看本需求的执行与交付记录。", "history", "查看历史");
  if (!item.description.trim() || !item.acceptanceCriteria.trim()) return step("实施前还需要完善需求", "请填写目标说明与验收标准。", "scope", "编辑需求范围");
  if (!planningReady(state, item.id)) {
    const scopeReady = !!scope && plan?.confirmedScopeId === scope.id;
    return step(scopeReady ? "等你确认实施设计" : "等你确认需求范围", status.action?.reason || "请先核对目标、验收标准和实施设计。", "design", scopeReady ? "审阅 PRD" : "查看需求范围");
  }
  if (currentDelivery && verification) {
    if (verification.status === "running" || verification.status === "queued") {
      const resource = state.queue?.resourceWaits[verification.id];
      return step(verification.status === "queued" ? "项目检查已排队" : "正在运行项目检查", resource ? `正在等待检查资源「${resource}」。` : "墨问会在本轮检查完成后更新进度。", "checks", "查看检查进度");
    }
    if (verification.status === "failed" || verification.status === "interrupted" || verification.status === "unverified") {
      const title = verification.status === "failed" ? "项目检查未通过" : verification.status === "interrupted" ? "项目检查已中断" : "交付尚无有效的必需检查";
      return step(title, verification.error || cycle?.error || "请查看检查记录，处理后重新检查。", "checks", "查看检查结果");
    }
  }
  if (currentRound && implementationTicket?.status === "finished") {
    if (cycle?.error && implementationTicket.requestId.startsWith(`cycle:${cycle.id}:`) && (cycle.status === "paused" || cycle.status === "interrupted")) {
      return step("自动推进已暂停，等你核对改动", cycle.error, "changes", "查看改动并运行检查");
    }
    return step("本轮修改已完成，等你核对改动", "核对文件后会保存这一版改动并运行检查，检查结果可用于后续调整。", "changes", "查看改动并运行检查");
  }
  if (!state.configs.length) return step("项目尚未配置工作流", "请先在项目的编排设置中选择目标分支和检查命令。");
  if (state.configs[0]?.paused) return step("项目已暂停后续执行", "恢复项目队列后，可以开始本轮实施。");
  if (currentRound && implementationTicket) return step("本轮实施已停止", implementationTicket.error || cycle?.error || "请核对先前的进展，再决定如何启动下一轮。", "start");
  return prd ? { ...step(`PRD v${prd.version} 已确认`, "", "start"), confirmedPrdId: prd.id } : step("可以开始实施", "", "start");
}
