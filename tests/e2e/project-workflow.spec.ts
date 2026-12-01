import { requirementFiles } from "../../packages/protocol/src/project-standard";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { workflowGit as git } from "../../apps/server/src/tasks/workflow-git";

test("project workflow seals, verifies, accepts and merges independent requirements out of order", async ({ page }, testInfo) => {
  const repository = await setupWorkflowProject(page);
  const metrics = page.getByRole("region", { name: "项目编排" }).locator(".workflow-project-metrics");
  await expect(metrics.getByRole("button")).toHaveCount(0);
  await expect(metrics.getByText("排队等待", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "项目更多操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "运行详情", exact: true }).click();
  const runtime = page.locator("summary").filter({ hasText: /^运行详情$/ });
  await expect(metrics.getByRole("button")).toHaveCount(3);
  await expect(page.getByText("并发上限 2", { exact: false })).toBeVisible();
  await runtime.focus(); await page.keyboard.press("Enter");
  await expect(page.getByText("并发上限 2", { exact: false })).toBeHidden();
  await createRequirement(page, "需求 A", "WRITE:a.txt:result A");
  await createRequirement(page, "需求 B", "WRITE:b.txt:result B");
  await page.locator("#main-content").evaluate((element) => { element.scrollTop = 0; });
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("project-list.png"), fullPage: true });
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(metrics.getByRole("button")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("project-overview-mobile.png"), fullPage: true });
  await page.setViewportSize(desktop);
  const listOptions = page.getByRole("button", { name: "列表选项", exact: true });
  await listOptions.click();
  await page.getByRole("button", { name: "看板视图" }).click();
  await listOptions.click();
  const lane = page.getByRole("region", { name: "待推进", exact: true });
  const emptyLane = page.getByRole("region", { name: "已合入", exact: true });
  await expect(lane).toContainText("需求 A");
  await expect(emptyLane).toHaveAttribute("data-empty", "true");
  expect((await emptyLane.boundingBox())!.height).toBeLessThan((await lane.boundingBox())!.height);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("project-board.png"), fullPage: true });
  await page.setViewportSize({ width: 533, height: 600 });
  await expect(lane.getByRole("button").filter({ has: page.getByText("需求 A", { exact: true }) })).toBeVisible();
  await expect(lane.getByRole("button", { name: "进入工作区" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("project-board-533.png"), fullPage: true });
  await page.getByRole("button", { name: "切换到深色", exact: true }).click();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("project-board-533-dark.png"), fullPage: true });
  await page.getByRole("button", { name: "切换到浅色", exact: true }).click();
  await page.setViewportSize(desktop);
  await listOptions.click();
  await page.getByRole("button", { name: "列表视图" }).click();
  await page.getByRole("checkbox", { name: "选择 需求 A" }).check();
  await page.getByRole("checkbox", { name: "选择 需求 B" }).check();
  await page.getByRole("button", { name: "开始所选（2）" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "需求 A" }).getByText("待验证", { exact: true })).toBeVisible({ timeout: 20000 });
  await expect(page.getByRole("listitem").filter({ hasText: "需求 B" }).getByText("待验证", { exact: true })).toBeVisible({ timeout: 20000 });
  await expect(page.getByRole("region", { name: "项目编排" })).toHaveCount(1);
  // A is ready first, but remains unmerged while B lands first.
  await sealAndAccept(page, "需求 A");
  await page.getByRole("button", { name: "对话", exact: true }).click();
  await expect(page.getByRole("region", { name: "需求连续对话" })).toBeVisible();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("requirement-workroom.png"), fullPage: true });
  await page.getByRole("region", { name: "需求 A" }).getByRole("button", { name: "返回项目", exact: true }).click();
  await sealAndAccept(page, "需求 B"); await prepareAndMerge(page, "准备合入主线", true);
  await page.getByRole("region", { name: "需求 B" }).getByRole("button", { name: "返回项目", exact: true }).click();
  await page.getByRole("button").filter({ has: page.getByText("需求 A", { exact: true }) }).click();
  const aProgress = requirementProgress(page.getByRole("region", { name: "需求 A", exact: true }));
  await expect(aProgress).toContainText("需求 B");
  await prepareAndMerge(page, "检查与最新主线的兼容性");
  await expect(aProgress.getByRole("button", { name: "查看本次合入", exact: true })).toBeVisible();
  expect(await readFile(path.join(repository, "a.txt"), "utf8")).toContain("result A");
  expect(await readFile(path.join(repository, "b.txt"), "utf8")).toContain("result B");
  expect(await git(repository, ["status", "--porcelain"])).toBe("");
  await page.getByRole("region", { name: "需求 A" }).getByRole("button", { name: "返回项目", exact: true }).click();
  await expect(page.getByText(/当前范围检查有效 2 · 当前范围已合入 2/)).toBeHidden();
  await page.getByRole("button", { name: "项目更多操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "运行详情", exact: true }).click();
  await expect(page.getByText(/当前范围检查有效 2 · 当前范围已合入 2/)).toBeVisible();
  await openProjectReference(page, "项目历史");
  await expect(page.locator(".workflow-history-group")).toHaveCount(0);
  await expect(page.getByText("项目详细过程", { exact: false })).toHaveCount(0);
  const checkReplay = page.getByRole("region", { name: "只读历史回放" });
  await page.getByRole("button").filter({ hasText: "已合入 integration" }).first().click();
  await expect(page.getByRole("region", { name: "只读历史回放" })).toBeVisible();
  await checkReplay.getByRole("button", { name: "文件变化", exact: true }).click();
  await expect(checkReplay.getByRole("button", { name: "a.txt", exact: true })).toBeVisible();
  await expect(checkReplay.getByRole("button", { name: "b.txt", exact: true })).toHaveCount(0);
  await page.getByText("更多操作", { exact: true }).click();
  await expect(page.getByRole("button", { name: "创建撤销需求，保留后续主线" })).toBeVisible();
  await page.getByRole("button", { name: "当时对话", exact: true }).click();
  await expect(page.getByText("完整对话与工具记录", { exact: false })).toBeVisible();
  await expect(page.getByRole("region", { name: "只读历史回放" }).getByText("完整执行指令", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "只读历史回放" }).locator("section > details > pre").first()).toBeHidden();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("workflow-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "编排设置" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("workflow-mobile.png"), fullPage: true });
  const history = page.getByRole("region", { name: "项目历史", exact: true });
  await history.getByRole("button", { name: "全部事件", exact: true }).click();
  await expect(history.getByRole("button", { name: "全部事件", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(history.locator(".workflow-timeline > li").filter({ hasText: "已合入 integration" })).toHaveCount(2);

});

test("authorized implementation verifies automatically and stops for human acceptance", async ({ page }, testInfo) => {
  const starts: Array<{ id: string; maxRepairs: number }> = [];
  await page.routeWebSocket("**/ws", (route) => {
    const server = route.connectToServer();
    let lastEvent = {};
    server.onMessage((message) => {
      const frame = JSON.parse(String(message));
      lastEvent = frame.__batch ? frame.events.at(-1) : frame;
      route.send(message);
    });
    route.onMessage((message) => {
      const command = JSON.parse(String(message));
      if (command.type === "workflow.cycle.start") {
        starts.push(command.payload);
        if (starts.length === 1) {
          route.send(JSON.stringify({ ...lastEvent, eventId: `retry-${command.id}`, type: "request.failed", payload: { requestId: command.id, error: "本次启动失败，请重试" } }));
          return;
        }
      }
      server.send(message);
    });
  });
  const repository = await setupWorkflowProject(page);
  await createRequirement(page, "自动闭环需求", "WRITE:auto-result.txt:完成");
  await page.getByRole("button").filter({ has: page.getByText("自动闭环需求", { exact: true }) }).click();
  const room = page.getByRole("region", { name: "自动闭环需求", exact: true });
  const progress = requirementProgress(room);
  const automatic = progress.getByRole("button", { name: "实施并自动验证", exact: true });
  const document = room.locator(".review-document-body .workflow-document-reader").first();
  await expect(document.getByRole("heading", { name: "自动闭环需求", exact: true })).toHaveCount(0);
  await expect(document.getByRole("heading", { name: "目标与边界", exact: true })).toBeVisible();
  await expect(document.getByRole("heading", { name: "交互与实现方案", exact: true })).toHaveCount(0);
  await expect(progress.getByRole("button", { name: "只执行一轮", exact: true })).toBeVisible();
  const desktop = page.viewportSize()!;
  await page.screenshot({ path: testInfo.outputPath("implementation-choices-desktop.png"), animations: "disabled" });
  await page.setViewportSize({ width: 375, height: 700 });
  await expect(automatic).toBeInViewport();
  await expect(progress.getByRole("button", { name: "只执行一轮", exact: true })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("implementation-choices-375.png"), animations: "disabled" });
  await automatic.click();
  const confirmation = room.getByRole("group", { name: "授权本次实施", exact: true });
  const submit = confirmation.getByRole("button", { name: "确认并开始实施", exact: true });
  await expect(submit).toBeDisabled();
  await confirmation.getByRole("checkbox").check();
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(confirmation).toBeHidden();
  expect(starts).toHaveLength(0);
  await automatic.click();
  await expect(confirmation.getByRole("checkbox")).not.toBeChecked();
  await expect(confirmation).toContainText(/范围 v\d+ · PRD v\d+/);
  await confirmation.getByRole("checkbox").check();
  await confirmation.getByLabel("最多自动修复轮次").selectOption("1");
  await expect(submit).toBeDisabled();
  await confirmation.getByRole("checkbox").check();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("authorized-start-375.png"), animations: "disabled" });
  await submit.click();
  await expect(room.getByRole("alert")).toContainText("本次启动失败");
  await submit.click();
  await expect.poll(() => starts.map((request) => request.maxRepairs)).toEqual([1, 1]);
  await page.setViewportSize(desktop);
  await progress.getByRole("button", { name: "按验收标准核对", exact: true }).click({ timeout: 20000 });
  await expect(room.getByRole("tab", { name: "验收", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(room.getByRole("button", { name: "验收并固化 PRD" })).toBeDisabled();
  await room.getByRole("tab", { name: "交付", exact: true }).click();
  await room.getByText("交付说明与产物", { exact: true }).click();
  const review = room.getByRole("region", { name: "交付审阅摘要", exact: true });
  await expect(review.getByRole("heading", { name: "未完成与需人工检查" })).toHaveCount(0);
  await expect(review.getByRole("heading", { name: "封存产物" })).toHaveCount(0);
  await expect(requirementProgress(room).getByRole("button", { name: "准备合入主线", exact: true })).toHaveCount(0);
  await expect(room.getByText(/PRD v1 已固化/)).toHaveCount(0);
  expect(await git(repository, ["diff", "--name-only"])).toBe("");
  expect(await git(repository, ["ls-files", "--others", "--exclude-standard"])).toContain("docs/requirements/");
  await expect(readFile(path.join(repository, "auto-result.txt"))).rejects.toThrow();
  await page.screenshot({ path: testInfo.outputPath("automatic-cycle-awaiting-acceptance.png"), fullPage: true });
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await page.getByRole("link", { name: "对话", exact: true }).click();
  const group = page.getByRole("complementary", { name: "会话", exact: true }).getByRole("button", { name: "迭代与集成验证 · 自动闭环需求 1", exact: true });
  await expect(group).toBeVisible();
  await expect(group).toHaveAttribute("title", /自动闭环需求\n.*worktrees\//);
  await page.screenshot({ path: testInfo.outputPath("readable-workspace-group.png"), fullPage: true });
});

test("structured discussion proposals become reviewable drafts without confirming the PRD", async ({ page }, testInfo) => {
  await setupWorkflowProject(page); await createRequirement(page, "结构化设计需求", "讨论目标与方案");
  await page.getByRole("button").filter({ has: page.getByText("结构化设计需求", { exact: true }) }).click();
  const room = page.getByRole("region", { name: "结构化设计需求", exact: true });
  await room.getByRole("button", { name: "对话", exact: true }).click();
  await room.getByRole("textbox", { name: "输入消息" }).fill("STRUCTURED_DESIGN 请提供结构化设计建议");
  await room.getByRole("button", { name: "讨论这个需求" }).click();
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  await expect(room.getByText("需求讨论 · 只读", { exact: true })).toBeVisible();
  await expect(room.getByText("查看完整讨论上下文", { exact: true })).toBeVisible();
  await expect(room.getByText("Agent 结构化设计提案", { exact: true })).toBeVisible({ timeout: 15000 });
  if (!(await room.locator("summary").filter({ hasText: /^(?:Agent 结构化设计提案|历史 Agent 设计提案)$/ }).first().evaluate((el) => (el.parentElement as HTMLDetailsElement).open))) await room.locator("summary").filter({ hasText: /^(?:Agent 结构化设计提案|历史 Agent 设计提案)$/ }).first().click();
  await expect(room.getByRole("region", { name: "需求设计与 PRD", exact: true }).getByText("是否保留原入口？", { exact: true })).toBeVisible();
  await room.getByRole("button", { name: "采用结构化提案为草稿" }).click();
  await expect(room.getByLabel("PRD 正文", { exact: true })).toContainText("结构化方案");
  await room.getByRole("button", { name: "保存 PRD 新版本", exact: true }).click();
  await expect(room.getByRole("button", { name: "确认 PRD v2", exact: true })).toBeVisible();
  await expect(room.getByRole("button", { name: "只执行一轮", exact: true })).toHaveCount(0);
  await room.locator("summary").filter({ hasText: /^历史 Agent 设计提案$/ }).click();
  await expect(room.getByRole("button", { name: "采用结构化提案为草稿" })).toBeHidden();
  const history = room.locator("summary").filter({ hasText: /^历史 Agent 设计提案$/ });
  await history.focus(); await page.keyboard.press("Enter");
  if (!(await room.locator("summary").filter({ hasText: /^(?:Agent 结构化设计提案|历史 Agent 设计提案)$/ }).first().evaluate((el) => (el.parentElement as HTMLDetailsElement).open))) await room.locator("summary").filter({ hasText: /^(?:Agent 结构化设计提案|历史 Agent 设计提案)$/ }).first().click();
  await expect(room.getByRole("region", { name: "需求设计与 PRD", exact: true }).getByText("是否保留原入口？", { exact: true })).toBeVisible();
  await expect(room.getByRole("button", { name: "采用结构化提案为草稿" })).toBeDisabled();
  await room.getByRole("button", { name: "阅读", exact: true }).click();
  await expect(room.getByLabel("PRD 正文", { exact: true })).toBeHidden();
  await expect(room.locator(".review-document-body > .workflow-document-reader").getByRole("heading", { name: "结构化方案", exact: true })).toBeVisible();
  if (!(await room.getByLabel("PRD 正文", { exact: true }).isVisible())) await room.getByRole("button", { name: "编辑 PRD", exact: true }).click();
  await expect(room.getByLabel("PRD 正文", { exact: true })).toContainText("结构化方案");
  await room.locator(".workflow-inspector-scroll").evaluate((element) => { element.scrollTop = 0; });
  await page.screenshot({ path: testInfo.outputPath("structured-design-proposal.png"), fullPage: true });
});

async function openProjectReference(page: Page, name: "项目历史" | "模块文档") {
  await page.getByRole("button", { name: "项目更多操作", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
  await expect(page.getByRole("tab", { name, exact: true })).toBeFocused();
}

async function openWorkflowSetup(page: Page, name: string, options?: { scripts: Record<string, string>; dirty?: boolean }) {
  const parent = path.join(process.cwd(), ".qingzhou-test", "e2e-project");
  await mkdir(parent, { recursive: true });
  const repository = await mkdtemp(path.join(parent, "workflow-"));
  await git(repository, ["init", "-b", "integration"]);
  await writeFile(path.join(repository, "README.md"), "workflow\n");
  if (options?.scripts) await writeFile(path.join(repository, "package.json"), JSON.stringify({ scripts: options.scripts }));
  await git(repository, ["add", "."]); await git(repository, ["commit", "-m", "initial"]);
  if (options?.dirty) await writeFile(path.join(repository, "local-notes.txt"), "uncommitted test file");
  await page.goto("/board");
  await page.getByRole("button", { name: /^(新建|添加)项目$/ }).click();
  await page.getByRole("button", { name: "输入路径" }).click();
  await page.getByLabel("项目文件夹").fill(repository);
  await page.getByLabel("项目名称").fill(name);
  await page.getByRole("dialog", { name: "启动项目" }).getByRole("button", { name: "启动项目" }).click();
  await page.getByRole("button", { name: "配置工作模式" }).click();
  await expect(page.getByLabel("集成分支")).toHaveValue("integration");
  return repository;
}

async function setupWorkflowProject(page: Page, name = "迭代与集成验证") {
  const repository = await openWorkflowSetup(page, name);
  await page.getByText("高级设置", { exact: true }).click();
  await page.getByLabel("并发上限").fill("2");
  await page.getByRole("button", { name: "添加检查" }).click();
  await expect(page.getByLabel("命令", { exact: true })).toBeFocused();
  await page.getByLabel("名称", { exact: true }).fill("文件回归");
  await page.getByLabel("命令", { exact: true }).fill(`node -e "if(!require('fs').existsSync('README.md'))process.exit(1)"`);
  await page.getByRole("button", { name: "保存编排设置" }).click();
  await expect(page.getByRole("button", { name: "编排设置", exact: true })).toBeVisible();
  return repository;
}

test("project settings keep detected checks compact and reveal invalid fields before saving", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 996, height: 690 });
  await page.addInitScript(() => localStorage.setItem("qingzhou.theme", "dark"));
  await openWorkflowSetup(page, "简明配置", { scripts: { lint: "exit 1", typecheck: "exit 1", test: "exit 1", build: "exit 1" }, dirty: true });
  const dialog = page.getByRole("dialog", { name: "配置工作模式", exact: true });
  const save = dialog.getByRole("button", { name: "保存编排设置", exact: true });
  await expect(save).toBeInViewport();
  await expect(dialog.getByText("原目录有 1 个改动", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("并发上限")).toBeHidden();
  await expect(dialog.getByRole("button", { name: "文档位置", exact: true })).toBeHidden();
  await dialog.screenshot({ path: testInfo.outputPath("workflow-settings-initial.png"), animations: "disabled" });
  const useDetected = dialog.getByRole("button", { name: "添加检测到的 4 项检查", exact: true });
  await useDetected.click();
  await expect(useDetected).toBeHidden();
  await expect(dialog.getByLabel("命令", { exact: true }).first()).toBeHidden();
  for (const width of [996, 375]) {
    await page.setViewportSize({ width, height: 690 });
    await expect(save).toBeInViewport();
    await expect.poll(() => dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
    await dialog.screenshot({ path: testInfo.outputPath(`workflow-settings-checks-${width}.png`), animations: "disabled" });
  }
  await page.setViewportSize({ width: 375, height: 440 });
  await expect(save).toBeInViewport();
  await page.setViewportSize({ width: 375, height: 690 });
  const lint = dialog.locator("details.workflow-check-entry").filter({ hasText: "代码检查" });
  await lint.locator("summary").first().click();
  await expect(lint.getByLabel("命令", { exact: true })).toHaveValue("npm run lint");
  await expect(lint.getByLabel("独占资源")).toBeHidden();
  await lint.getByText("检查选项", { exact: true }).click();
  await lint.getByLabel("独占资源").fill("shared-preview");
  await lint.getByLabel("超时（秒）").fill("90");
  const command = lint.getByLabel("命令", { exact: true });
  await command.fill("");
  await lint.locator("summary").first().click();
  await save.click();
  await expect(command).toBeFocused();
  await command.fill("npm run lint");
  await save.click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "编排设置", exact: true }).click();
  const savedSettings = page.getByRole("dialog", { name: "项目编排设置", exact: true });
  await expect(savedSettings.locator("details.workflow-check-entry")).toHaveCount(4);
  const savedLint = savedSettings.locator("details.workflow-check-entry").filter({ hasText: "代码检查" });
  await savedLint.locator("summary").first().click();
  await savedLint.getByText("检查选项", { exact: true }).click();
  await expect(savedLint.getByLabel("独占资源")).toHaveValue("shared-preview");
  await expect(savedLint.getByLabel("超时（秒）")).toHaveValue("90");
});

test("document directory validation names the invalid field and preserves inputs before sending", async ({ page }) => {
  await setupWorkflowProject(page);
  const configurationRequests: string[] = [];
  await page.routeWebSocket("**/ws", (route) => {
    const server = route.connectToServer();
    route.onMessage((message) => {
      if (JSON.parse(String(message)).type === "workflow.documents.configure") configurationRequests.push(String(message));
      server.send(message);
    });
  });
  await page.reload();
  await page.getByRole("button", { name: "编排设置", exact: true }).click();
  await page.getByText("高级设置", { exact: true }).click();
  const documents = page.getByRole("button", { name: "文档位置", exact: true });
  await documents.click();
  const prds = page.getByLabel("PRD 目录", { exact: true });
  const modules = page.getByLabel("模块目录", { exact: true });
  await prds.fill("");
  await page.getByRole("button", { name: "保存文档位置", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("PRD 目录：目录不能为空");
  await expect(prds).toHaveValue("");
  await expect(modules).toHaveValue("docs/modules");
  await prds.fill("docs");
  await page.getByRole("button", { name: "保存文档位置", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("文档目录：PRD 与模块目录不能相同或相互嵌套");
  expect(configurationRequests).toHaveLength(0);
  await prds.fill("design/requirements");
  await page.getByRole("button", { name: "保存文档位置", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("文档位置已保存；已有文件路径不变。");
  expect(configurationRequests).toHaveLength(1);
  await page.getByRole("button", { name: "返回编排", exact: true }).click();
  await expect(documents).toBeFocused();
});

async function createRequirement(page: Page, title: string, description: string) {
  await page.getByRole("button", { name: "新建需求", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建需求" });
  await dialog.getByLabel("标题", { exact: true }).fill(title);
  await dialog.getByLabel("目标说明").fill(description);
  await dialog.getByLabel("验收标准").fill("结果文件正确");
  await dialog.getByRole("button", { name: "保存到计划" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button").filter({ has: page.getByText(title, { exact: true }) }).click();
  const room = page.getByRole("region", { name: title, exact: true });
  await confirmRequirementDesign(page);
  await openScope(room);
  await closeScope(room);
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await expect(room).toBeHidden();
}

test("project loading and unconfirmed plans keep unavailable actions out of the board", async ({ page }) => {
  await setupWorkflowProject(page, "看板操作层级");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.routeWebSocket("**/ws", (route) => {
    const server = route.connectToServer();
    route.onMessage(async (message) => {
      if (JSON.parse(String(message)).type === "workflow.state") await gate;
      server.send(message);
    });
  });
  try {
    await page.reload();
    await expect(page.getByText("正在读取项目…", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "新建任务", exact: true })).toHaveCount(0);
  } finally { release(); }
  for (const title of ["整理客户反馈", "核对发布清单"]) {
    await page.getByRole("button", { name: "新建需求", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "新建需求" });
    await dialog.getByLabel("标题", { exact: true }).fill(title);
    await dialog.getByRole("button", { name: "保存到计划" }).click();
    await expect(dialog).toBeHidden();
  }
  const board = page.getByRole("region", { name: "需求列表" });
  await expect(board.getByText("整理客户反馈", { exact: true })).toBeVisible();
  await expect(board.getByText("核对发布清单", { exact: true })).toBeVisible();
  await expect(board.getByRole("checkbox")).toHaveCount(0);
});
function requirementProgress(room: Locator) {
  return room.getByRole("region", { name: "需求进度", exact: true });
}

async function requirementMenuAction(room: Locator, name: string) {
  await room.getByRole("button", { name: "需求更多操作", exact: true }).click();
  await room.getByRole("menuitem", { name, exact: true }).click();
}

async function openReviewTab(room: Locator, name: string) {
  if (name === "模块设计" || name === "历史") {
    await requirementMenuAction(room, name);
  } else {
    await room.getByRole("tab", { name, exact: true }).click();
  }
}

async function confirmRequirementDesign(page: Page) {
  const room = page.locator("[data-requirement-workspace]");
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  await room.getByRole("button", { name: "确认这个需求范围", exact: true }).click();
  if (!(await room.getByLabel("PRD 正文", { exact: true }).isVisible())) await room.getByRole("button", { name: "编辑 PRD", exact: true }).click();
  await room.getByLabel("本次设计变更说明").fill("确认交互与实现方案");
  await room.getByRole("button", { name: "保存 PRD 新版本", exact: true }).click();
  await room.getByRole("button", { name: /^确认 PRD v/ }).click();
  await expect(requirementProgress(room).getByRole("button", { name: "只执行一轮", exact: true })).toBeVisible();
}
async function sealAndAccept(page: Page, title: string) {
  await page.getByRole("button").filter({ has: page.getByText(title, { exact: true }) }).click();
  const dialog = page.getByRole("region", { name: title });
  await requirementProgress(dialog).getByRole("button", { name: "查看改动并运行检查", exact: true }).click();
  await expect(dialog.getByRole("tab", { name: /^交付/ })).toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByRole("button", { name: "保存本次交付并运行检查", exact: true })).toBeDisabled();
  await dialog.getByRole("checkbox", { name: "确认全部改动属于本需求" }).check();
  if (title === "需求 A") {
    await expect(dialog.getByLabel("保存到交付的产物路径")).toBeHidden();
    await dialog.getByText("补充交付信息", { exact: true }).click();
    await dialog.getByLabel("未完成与需人工检查", { exact: true }).fill("需人工确认结果文件");
    await dialog.getByLabel("保存到交付的产物路径").fill("a.txt");
    await dialog.getByText("补充交付信息", { exact: true }).click();
  }
  await dialog.getByRole("button", { name: "保存本次交付并运行检查" }).click();
  await dialog.getByText("交付说明与产物", { exact: true }).click();
  await expect(dialog.getByRole("region", { name: "交付审阅摘要", exact: true })).toContainText("1 项检查通过");
  if (title === "需求 A") {
    const review = dialog.getByRole("region", { name: "交付审阅摘要", exact: true });
    await expect(review.getByText("需人工确认结果文件", { exact: true })).toBeVisible();
    await review.getByRole("button", { name: "预览 a.txt", exact: true }).click();
    await expect(review.locator("pre")).toContainText("result A");
    await dialog.getByRole("tab", { name: "验收", exact: true }).click();
    await dialog.getByRole("button", { name: "需要调整", exact: true }).click();
    await dialog.getByLabel("验收反馈").fill("人工审阅记录：确认边界行为后再验收");
    await dialog.getByRole("button", { name: "记录返工意见" }).click();
    await expect(dialog.getByRole("tabpanel", { name: "验收", exact: true }).locator("details[open] > p").filter({ hasText: "人工审阅记录：确认边界行为后再验收" })).toBeVisible();
  }
  await dialog.getByRole("tab", { name: "验收", exact: true }).click();
  await dialog.getByRole("checkbox", { name: "结果文件正确" }).check();
  await dialog.getByRole("checkbox", { name: "我已审阅这个交付的代码、检查证据与需人工确认的结果" }).check();
  await dialog.getByRole("button", { name: "验收并固化 PRD" }).click();
  await expect(requirementProgress(dialog).getByRole("button", { name: "准备合入主线", exact: true })).toBeVisible();
  const accepted = dialog.getByRole("tabpanel", { name: "验收", exact: true });
  await expect(accepted.getByRole("combobox", { name: "交付版本", exact: true })).toHaveCount(0);
  await expect(accepted.getByText(/^交付 1 · [a-f0-9]{8}$/)).toBeVisible();
  await expect(accepted.getByRole("heading", { name: "本次用例变更" })).toHaveCount(0);
  await expect(dialog.locator(".workflow-review-footer")).toBeHidden();
  const record = accepted.locator("summary").filter({ hasText: /^已验收 ·/ });
  await record.focus();
  await record.press("Enter");
  await expect(accepted.getByText("结果文件正确", { exact: true })).toBeVisible();
  await record.press("Enter");
}
async function prepareAndMerge(page: Page, prepareAction: string, reviseReview = false) {
  const dialog = page.locator("[data-requirement-workspace]");
  await requirementProgress(dialog).getByRole("button", { name: prepareAction, exact: true }).click();
  await dialog.getByLabel("候选复审依据").fill("逐项核对组合差异、固化设计和检查结果，需求行为保持一致");
  await dialog.getByRole("button", { name: "记录候选复审" }).click();
  await expect(dialog.getByText("当前候选复审通过", { exact: false })).toBeVisible();
  await expect(dialog.getByLabel("候选复审依据")).toBeHidden();
  await requirementProgress(dialog).getByRole("button", { name: "确认合入", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "确认合入 integration", exact: true })).toBeDisabled();
  await dialog.getByText("修改复审", { exact: true }).click();
  await expect(dialog.getByLabel("候选复审依据")).toBeVisible();
  await dialog.getByText("修改复审", { exact: true }).click();
  await expect(dialog.getByText(/当前候选复审通过/)).toBeVisible();
  const confirmation = dialog.getByRole("checkbox", { name: "我已审阅组合后的候选与验证结果，确认将此版本合入主线" });
  await expect(confirmation).toBeVisible(); await confirmation.check();
  if (reviseReview) {
    await dialog.getByText("修改复审", { exact: true }).click();
    await dialog.getByLabel("候选复审结论").selectOption("design_changed");
    await dialog.getByLabel("候选复审依据").fill("发现组合行为涉及设计变化，需关联子需求");
    await expect(dialog.getByRole("button", { name: "确认合入 integration", exact: true })).toBeDisabled();
    await expect(confirmation).not.toBeChecked();
    await dialog.getByRole("button", { name: "更新候选复审", exact: true }).click();
    await expect(dialog.getByRole("status").filter({ hasText: "设计发生变化" })).toBeVisible();
    await dialog.getByText("修改复审", { exact: true }).click();
    await dialog.getByLabel("候选复审结论").selectOption("compatible");
    await dialog.getByLabel("候选复审依据").fill("再次核对，组合行为符合已确认设计");
    await dialog.getByRole("button", { name: "更新候选复审", exact: true }).click();
    await expect(dialog.getByText("当前候选复审通过", { exact: false })).toBeVisible();
    await confirmation.check();
  }
  await dialog.getByRole("button", { name: "确认合入 integration" }).click();
  await expect(dialog.getByText("集成 · 已合入", { exact: false })).toBeVisible();
}


test("requirement workspace preserves drafts, supports keyboard navigation and keeps selection scoped to visible work", async ({ page }, testInfo) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await setupWorkflowProject(page);
  await createRequirement(page, "交互需求 A", `WRITE:interaction.txt:done\n\n${Array.from({ length: 18 }, (_, index) => `交互要求 ${index + 1}：保留草稿、阅读位置和原需求身份。`).join("\n")}`);
  await createRequirement(page, "交互需求 B", "第二个独立需求");
  await page.getByRole("button", { name: "列表选项", exact: true }).click();
  await page.getByRole("checkbox", { name: "选择当前可执行需求" }).check();
  await expect(page.getByRole("button", { name: "开始所选（2）" })).toBeVisible();
  await page.getByRole("searchbox", { name: "搜索需求" }).fill("不存在");
  await expect(page.getByRole("button", { name: /开始所选/ })).toHaveCount(0);
  await expect(page.getByText("没有匹配的需求")).toBeVisible();
  await page.getByRole("button", { name: "清除筛选", exact: true }).click();
  await page.getByRole("button", { name: "交互需求 A 的更多操作" }).click();
  await expect(page.getByRole("menuitem", { name: "只执行一轮" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "交互需求 A 的更多操作" })).toBeFocused();
  await page.getByRole("button").filter({ has: page.getByText("交互需求 A", { exact: true }) }).click();
  let room = page.getByRole("region", { name: "交互需求 A", exact: true });
  await openScope(room);
  await room.getByLabel("目标说明").fill("未保存的范围草稿");
  await closeScope(room);
  await room.getByRole("tab", { name: "验收", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(room.getByRole("tab", { name: "设计", exact: true })).toBeFocused();
  await requirementMenuAction(room, "历史");
  await expect(room.getByRole("tab", { name: "历史", exact: true })).toBeFocused();
  await expect(room.getByRole("tab", { name: "历史", exact: true })).toHaveAttribute("aria-selected", "true");
  await openScope(room);
  await expect(room.getByLabel("目标说明")).toHaveValue("未保存的范围草稿");
  await closeScope(room);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(room.locator("#requirement-workroom-title")).toBeInViewport();
  await expect(room.getByRole("button", { name: "下一个需求" })).toHaveCount(0);
  await requirementMenuAction(room, "下一个需求");
  await openScope(page.getByRole("region", { name: "交互需求 B", exact: true }));
  await expect(page.getByRole("region", { name: "交互需求 B", exact: true }).getByLabel("目标说明")).toHaveValue("第二个独立需求");
  await closeScope(page.getByRole("region", { name: "交互需求 B", exact: true }));
  await requirementMenuAction(page.getByRole("region", { name: "交互需求 B", exact: true }), "上一个需求");
  room = page.getByRole("region", { name: "交互需求 A", exact: true });
  await openScope(room);
  await expect(room.getByLabel("目标说明")).toHaveValue("未保存的范围草稿");
  await room.getByRole("button", { name: "放弃修改" }).click();
  await closeScope(room);
  await page.setViewportSize({ width: 1280, height: 520 });
  await room.getByRole("button", { name: "只执行一轮", exact: true }).click();
  await expect(room.getByRole("textbox", { name: "输入消息" })).toBeEnabled();
  await expect(requirementProgress(room).getByRole("button", { name: "查看改动并运行检查", exact: true })).toBeVisible();
  const conversationScroller = room.getByRole("log").locator("..");
  await expect.poll(() => conversationScroller.evaluate((el) => el.scrollHeight > el.clientHeight + 100)).toBe(true);
  await expect.poll(() => conversationScroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(12);
  await conversationScroller.evaluate((el) => { el.dispatchEvent(new WheelEvent("wheel", { deltaY: -160, bubbles: true })); el.scrollTop = 0; });
  await expect(room.getByRole("button", { name: "回到最新" })).toBeVisible();
  await room.getByRole("button", { name: "回到最新" }).click();
  await expect.poll(() => conversationScroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(12);
  await room.getByRole("textbox", { name: "输入消息" }).fill("保留在需求 A 的对话草稿");
  await room.getByRole("tab", { name: "交付", exact: false }).click();
  await expect(room.getByRole("textbox", { name: "输入消息" })).toHaveValue("保留在需求 A 的对话草稿");
  await page.reload();
  room = page.getByRole("region", { name: "交互需求 A", exact: true });
  await expect(room.getByRole("textbox", { name: "输入消息" })).toHaveValue("保留在需求 A 的对话草稿");
  // The fixture persists user turns; an empty bootstrap snapshot must not mask them.
  await expect(room.getByRole("log")).toContainText("WRITE:interaction.txt:done");
  await expect(room.getByRole("button", { name: "模型和思考" })).toContainText("Fake Model");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(room.getByRole("region", { name: "需求连续对话" })).toBeVisible();
  await room.getByRole("button", { name: "审阅", exact: true }).click();
  await room.getByRole("tab", { name: /^交付/ }).click();
  await expect(room.getByRole("button", { name: "查看本轮改动" })).toBeVisible();
  await expect(room.getByRole("tab", { name: /^交付/ })).toHaveAttribute("aria-selected", "true");
  await expect(room.getByLabel("目标说明")).toBeHidden();
  await expect(room.getByRole("region", { name: "需求连续对话" })).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("workroom-mobile-delivery.png"), fullPage: true });
  await room.getByRole("button", { name: "对话", exact: true }).click();
  await expect(room.getByRole("textbox", { name: "输入消息" })).toHaveValue("保留在需求 A 的对话草稿");
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("workroom-mobile-conversation.png"), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("workroom-dark.png"), fullPage: true });
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(browserErrors).toEqual([]);
});

const imageFixture = { name: "review.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=", "base64") };

test("preparation discussion, focus layouts and shared drafts keep the requirement identity and attachments", async ({ page }, testInfo) => {
  let pendingDetails: Promise<void> | undefined;
  await page.routeWebSocket("**/ws", (route) => {
    const server = route.connectToServer();
    route.onMessage(async (message) => {
      if (pendingDetails && JSON.parse(String(message)).type === "workItem.details") await pendingDetails;
      server.send(message);
    });
  });
  await setupWorkflowProject(page);
  await createRequirement(page, "连续对话需求", "WRITE:shared-draft.txt:done");
  await page.getByRole("button").filter({ has: page.getByText("连续对话需求", { exact: true }) }).click();
  const room = page.getByRole("region", { name: "连续对话需求", exact: true });
  const heading = room.locator("#requirement-workroom-title");
  await expect(heading).toBeVisible();
  await expect(heading).not.toBeFocused();
  await room.getByRole("button", { name: "对话", exact: true }).click();
  await room.getByRole("textbox", { name: "输入消息" }).fill("先讨论边界，不实施");
  await room.getByRole("button", { name: "讨论这个需求" }).click();
  await expect(room.getByLabel("本轮目的")).toHaveValue("discussion");
  await expect(room.getByRole("textbox", { name: "输入消息" })).toHaveValue("");
  await expect(room.getByLabel("本轮目的")).toBeEnabled();
  await room.getByLabel("本轮目的").selectOption("execute");
  await room.getByRole("textbox", { name: "输入消息" }).fill("WRITE:shared-draft.txt:done");
  await room.getByRole("button", { name: "发送", exact: true }).click();
  await expect(requirementProgress(room).getByRole("button", { name: "查看改动并运行检查", exact: true })).toBeVisible();
  let worktreeSearches = 0;
  let searchedTaskId = "";
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.searchParams.get("query") !== "shared-draft") return;
    worktreeSearches++;
    searchedTaskId = url.pathname.split("/")[3] ?? "";
  });
  const composer = room.getByRole("textbox", { name: "输入消息" });
  await composer.fill("@shared-draft");
  const selection = await room.getByRole("option", { name: "shared-draft.txt", exact: true }).getByRole("button").evaluate(async (button) => {
    const input = document.activeElement as HTMLTextAreaElement;
    button.click();
    await Promise.resolve();
    const positionAfterPick = input.selectionStart;
    // Start replacing the draft before the next paint, as a fast edit can do.
    input.select();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    return { positionAfterPick, start: input.selectionStart, end: input.selectionEnd };
  });
  const reference = "@shared-draft.txt ";
  await expect(composer).toHaveValue(reference);
  expect(selection).toEqual({ positionAfterPick: reference.length, start: 0, end: reference.length });
  expect(worktreeSearches).toBe(1);
  await composer.fill("同一个需求的跨布局草稿");
  await room.locator('input[type="file"]').setInputFiles(imageFixture);
  await expect(room.getByRole("button", { name: "移除 review.png", exact: true })).toBeVisible();
  await room.getByRole("button", { name: "需求更多操作", exact: true }).click();
  await room.getByRole("menuitem", { name: "专注对话", exact: true }).click();
  await expect(page).toHaveURL(/\/board\?/);
  await expect(room.getByRole("tab", { name: /^交付/ })).toBeHidden();
  await room.getByRole("button", { name: "需求更多操作", exact: true }).click();
  await room.getByRole("menuitem", { name: "恢复双栏", exact: true }).click();
  const separator = room.getByRole("separator", { name: "调整对话与审阅宽度" });
  const originalWidth = Number(await separator.getAttribute("aria-valuenow"));
  await separator.focus(); await page.keyboard.press("ArrowLeft");
  await expect(separator).toHaveAttribute("aria-valuenow", String(originalWidth - 3));
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await page.getByRole("link", { name: "对话", exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "会话", exact: true });
  const requirementRow = sidebar.locator(`li[data-task-id="${searchedTaskId}"]`);
  const requirementConversation = requirementRow.getByRole("button", { name: /^连续对话需求 需求对话 / });
  await requirementConversation.click();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toHaveValue("同一个需求的跨布局草稿");
  await expect(page.getByRole("button", { name: "移除 review.png", exact: true })).toBeVisible();
  const desktopSize = page.viewportSize()!;
  await page.setViewportSize({ width: 533, height: 600 });
  const returnLink = page.getByRole("link", { name: "返回需求", exact: true });
  await expect(returnLink).toBeInViewport();
  await returnLink.press("Enter");
  await expect(heading).toBeFocused();
  await expect(heading).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Tab");
  await expect(room.locator(":focus")).toHaveCount(1);
  await page.setViewportSize(desktopSize);
  await expect(room.getByRole("textbox", { name: "输入消息" })).toHaveValue("同一个需求的跨布局草稿");
  await expect(room.getByRole("button", { name: "移除 review.png", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage).some((key) => key.startsWith("qingzhou:shared-images:") && sessionStorage.getItem(key)?.includes("data:image/png;base64,")))).toBe(true);
  await page.reload();
  await expect(room.getByRole("button", { name: "移除 review.png", exact: true })).toBeVisible();
  await expect(heading).not.toBeFocused();
  await expect(room.getByRole("textbox", { name: "输入消息" })).toHaveValue("同一个需求的跨布局草稿");
  await page.screenshot({ path: testInfo.outputPath("shared-requirement-draft.png"), fullPage: true, animations: "disabled" });
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await page.getByRole("link", { name: "对话", exact: true }).click();
  await requirementConversation.click();
  await expect(returnLink).toBeVisible();
  let release!: () => void;
  pendingDetails = new Promise<void>((resolve) => { release = resolve; });
  const projectName = page.getByRole("dialog", { name: "启动项目" }).getByLabel("项目名称", { exact: true });
  try {
    await returnLink.click();
    await page.getByRole("button", { name: "添加项目", exact: true }).click();
    await projectName.fill("保留输入");
    await expect(heading).toHaveCount(0);
  } finally {
    pendingDetails = undefined;
    release();
  }
  await expect(heading).toBeAttached();
  await expect(projectName).toBeFocused();
  await page.keyboard.insertText("位置");
  await expect(projectName).toHaveValue("保留输入位置");
  await projectName.press("Escape");
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await page.getByRole("link", { name: "对话", exact: true }).click();
  await requirementRow.getByRole("button", { name: "会话操作 连续对话需求", exact: true }).click();
  await page.getByRole("menuitem", { name: "隐藏 连续对话需求", exact: true }).click();
  await expect(requirementRow.getByRole("button", { name: "会话操作 连续对话需求", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "显示隐藏的需求对话", exact: true }).click();
  await expect(requirementRow.getByRole("button", { name: "会话操作 连续对话需求", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "项目", exact: true }).click();
  await expect(page.getByRole("region", { name: "项目编排" }).getByRole("listitem").filter({ hasText: "连续对话需求" })).toContainText("待验证");
});

test("a free conversation becomes a traceable draft requirement without starting implementation", async ({ page }, testInfo) => {
  const repository = await setupWorkflowProject(page);
  await page.getByRole("link", { name: "对话", exact: true }).click();
  await page.getByRole("button", { name: "新对话", exact: true }).click();
  const newChat = page.getByRole("dialog", { name: "新对话", exact: true });
  await newChat.getByRole("button", { name: "输入路径" }).click();
  await newChat.getByLabel("工作文件夹").fill(repository);
  await newChat.getByLabel("标题", { exact: true }).fill("登录产品讨论");
  await newChat.getByRole("button", { name: "创建对话" }).click();
  await expect(newChat).toBeHidden();
  await expect(page.getByRole("banner").filter({ hasText: "登录产品讨论" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toBeEnabled();
  await page.getByRole("textbox", { name: "输入消息" }).fill("先讨论登录需求与验收标准");
  await page.locator('input[type="file"]').setInputFiles(imageFixture);
  await expect(page.getByRole("button", { name: "移除 review.png", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.getByRole("log")).toContainText("Echo:");
  await page.getByRole("button", { name: "整理为需求", exact: true }).click();
  const conversion = page.getByRole("dialog", { name: "整理为需求", exact: true });
  await conversion.getByLabel("需求标题").fill("登录需求草稿");
  await conversion.getByLabel("目标说明").fill("实现清晰的登录流程");
  await conversion.getByLabel("验收标准", { exact: true }).fill("登录成功有反馈\n失败原因可理解");
  await conversion.getByRole("checkbox", { name: /我已确认目标项目与需求范围/ }).check();
  await conversion.getByRole("button", { name: "保存并完善需求" }).click();
  const room = page.getByRole("region", { name: "登录需求草稿", exact: true });
  await room.getByRole("button", { name: "对话", exact: true }).click();
  await expect(room.getByRole("button", { name: "讨论这个需求" })).toBeVisible();
  await expect(room.getByRole("button", { name: "只执行一轮", exact: true })).toHaveCount(0);
  await openScope(room);
  await expect(room.getByText("创建时保存的来源图片 · 1", { exact: true })).toBeVisible();
  await room.getByRole("button", { name: "将来源图片加入本轮草稿" }).click();
  await expect(room.getByRole("button", { name: "移除 图片 1", exact: true })).toBeVisible();
  await room.getByRole("link", { name: "查看原始对话", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("banner").filter({ hasText: "登录产品讨论" })).toBeVisible();
  await page.getByRole("link", { name: "项目", exact: true }).click();
  await expect(room).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("conversation-to-requirement.png"), fullPage: true, animations: "disabled" });
});

test("pending integration decisions and revised scope use the same state in inbox, board and room", async ({ page }, testInfo) => {
  await setupWorkflowProject(page); await createRequirement(page, "版本状态需求", "WRITE:version-state.txt:done");
  await page.getByRole("button", { name: "版本状态需求 的更多操作" }).click();
  await page.getByRole("menuitem", { name: "只执行一轮", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "版本状态需求" }).getByText("待验证", { exact: true })).toBeVisible();
  await sealAndAccept(page, "版本状态需求");
  let room = page.getByRole("region", { name: "版本状态需求", exact: true });
  await requirementProgress(room).getByRole("button", { name: "准备合入主线", exact: true }).click();
  await expect(room.getByRole("checkbox", { name: /我已审阅组合后的候选/ })).toBeVisible();
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await page.getByRole("tab", { name: /^待我处理/ }).click();
  const inbox = page.getByRole("region", { name: "项目待我处理" });
  await expect(inbox).toContainText("版本状态需求");
  await inbox.getByRole("button", { name: "审阅候选", exact: true }).click();
  room = page.getByRole("region", { name: "版本状态需求", exact: true });
  await room.getByLabel("候选复审依据").fill("核对当前范围与组合变化，行为符合固化设计");
  await room.getByRole("button", { name: "记录候选复审" }).click();
  await expect(room.getByText(/当前候选复审通过/)).toBeVisible();
  await room.getByRole("checkbox", { name: /我已审阅组合后的候选/ }).check();
  await room.getByRole("button", { name: "确认合入 integration" }).click();
  await expect(requirementProgress(room).getByRole("button", { name: "查看本次合入", exact: true })).toBeVisible();
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  await expect(room.getByRole("heading", { name: "PRD v1 已固化", exact: true })).toBeVisible();
  await room.getByRole("button", { name: "基于此 PRD 创建子需求", exact: true }).click();
  const child = page.getByRole("dialog", { name: "创建关联子需求", exact: true });
  await child.getByLabel("子需求标题").fill("版本状态需求第二阶段");
  await child.getByLabel("子需求目标").fill("新增第二阶段目标");
  await child.getByRole("button", { name: "创建子需求并开始讨论" }).click();
  room = page.getByRole("region", { name: "版本状态需求第二阶段", exact: true });
  await openScope(room);
  await expect(room.getByText(/子需求来源：版本状态需求/)).toBeVisible();
  await closeScope(room);
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await openProjectReference(page, "项目历史");
  await page.getByRole("button", { name: "比较版本", exact: true }).click();
  await page.getByRole("dialog", { name: "比较主线版本", exact: true }).getByRole("button", { name: "比较版本", exact: true }).click();
  await expect(page.getByText(/^两个主线版本的实际差异 · \d+ 个文件$/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("mainline-version-review.png"), fullPage: true, animations: "disabled" });
});

test("a question from a parallel requirement waits in the inbox instead of interrupting the current room", async ({ page }) => {
  await setupWorkflowProject(page);
  await createRequirement(page, "当前需求 A", "独立讨论目标");
  await createRequirement(page, "并行需求 B", "INPUT:选择处理方向");
  await page.getByRole("button", { name: "并行需求 B 的更多操作" }).click();
  await page.getByRole("menuitem", { name: "只执行一轮", exact: true }).click();
  await page.getByRole("button").filter({ has: page.getByText("当前需求 A", { exact: true }) }).click();
  const room = page.getByRole("region", { name: "当前需求 A", exact: true });
  await expect(room).toBeVisible();
  await expect(page.getByTestId("interaction-dialog")).toHaveCount(0);
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await page.getByRole("tab", { name: /^待我处理/ }).click();
  const inbox = page.getByRole("region", { name: "项目待我处理" });
  await expect(inbox).toContainText("并行需求 B");
  await inbox.getByRole("button", { name: "回答问题", exact: true }).click();
  const question = page.getByTestId("interaction-dialog");
  await expect(question).toContainText("迭代与集成验证 / 并行需求 B");
  await question.getByRole("textbox").fill("保留现有行为并补充提示");
  await question.getByRole("button", { name: "确定", exact: true }).click();
  await expect(question).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "需求设置" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "需求连续对话" })).toBeVisible();
});

test("archived dependencies remain visible and can be removed after stopping the waiting ticket", async ({ page }) => {
  await setupWorkflowProject(page);
  await createRequirement(page, "依赖需求 A", "WRITE:dependency-a.txt:done");
  await createRequirement(page, "前置需求 B", "前置目标");
  await page.getByRole("button").filter({ has: page.getByText("依赖需求 A", { exact: true }) }).click();
  const room = page.getByRole("region", { name: "依赖需求 A", exact: true });
  await openScope(room);
  await room.getByRole("checkbox", { name: "前置需求 B", exact: true }).check();
  await closeScope(room);
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await page.getByRole("button", { name: "前置需求 B 的更多操作" }).click();
  await page.getByRole("menuitem", { name: "归档需求", exact: true }).click();
  await page.getByRole("button", { name: "依赖需求 A 的更多操作" }).click();
  await page.getByRole("menuitem", { name: "只执行一轮", exact: true }).click();
  await page.getByRole("button").filter({ has: page.getByText("依赖需求 A", { exact: true }) }).click();
  await openScope(room);
  await expect(room.getByRole("checkbox", { name: /前置需求 B · 已归档/ })).toBeChecked();
  await room.getByRole("button", { name: "停止排队以调整依赖", exact: true }).click();
  const dependency = room.getByRole("checkbox", { name: /前置需求 B · 已归档/ });
  await expect(dependency).toBeEnabled(); await dependency.uncheck();
  await closeScope(room);
  await room.getByRole("button", { name: "只执行一轮", exact: true }).click();
  await expect(requirementProgress(room).getByRole("button", { name: "查看改动并运行检查", exact: true })).toBeVisible();
});

test("an incomplete requirement stays discussable and cannot bypass scope confirmation through single or batch start", async ({ page }) => {
  await setupWorkflowProject(page);
  await page.getByRole("button", { name: "新建需求", exact: true }).click();
  const create = page.getByRole("dialog", { name: "新建需求", exact: true });
  await create.getByLabel("标题", { exact: true }).fill("待完善的需求");
  await expect(create.getByRole("button", { name: "创建并开始", exact: true })).toHaveCount(0);
  await create.getByRole("button", { name: "保存到计划", exact: true }).click();
  await expect(create).toBeHidden();
  await expect(page.getByRole("listitem").filter({ hasText: "待完善的需求" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "选择 待完善的需求", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "新建需求", exact: true }).click();
  await create.getByLabel("标题", { exact: true }).fill("另一个待讨论需求");
  await create.getByRole("button", { name: "保存到计划", exact: true }).click();
  await expect(page.getByRole("button").filter({ has: page.getByText("另一个待讨论需求", { exact: true }) })).toBeVisible();
  await page.getByRole("button", { name: "列表选项", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "选择 待完善的需求", exact: true })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "选择当前可执行需求", exact: true })).toHaveCount(0);
  await page.getByRole("button").filter({ has: page.getByText("待完善的需求", { exact: true }) }).click();
  const room = page.getByRole("region", { name: "待完善的需求", exact: true });
  await room.getByRole("button", { name: "对话", exact: true }).click();
  await expect(room.getByRole("button", { name: "讨论这个需求", exact: true })).toBeVisible();
  await expect(room.getByRole("button", { name: "只执行一轮", exact: true })).toHaveCount(0);
  await expect(room.getByRole("button", { name: "确认这个需求范围" })).toBeDisabled();
  await openScope(room);
  await room.getByLabel("目标说明").fill("WRITE:prepared-scope.txt:done");
  await room.getByLabel("验收标准").fill("文件内容为 done");
  await room.getByRole("button", { name: "保存修改", exact: true }).click();
  await expect(room.getByRole("button", { name: "保存修改", exact: true })).toHaveCount(0);
  await closeScope(room);
  await confirmRequirementDesign(page);
  await room.getByRole("button", { name: "只执行一轮", exact: true }).click();
  await expect(requirementProgress(room).getByRole("button", { name: "查看改动并运行检查", exact: true })).toBeVisible();
});

test("requirement PRDs iterate with implementation, freeze at acceptance, and remain linked to living module documents and child requirements", async ({ page }, testInfo) => {
  await setupWorkflowProject(page);
  await openProjectReference(page, "模块文档");
  await expect(page.getByText("暂无模块文档", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "建立模块文档", exact: true }).click();
  const moduleDialog = page.getByRole("dialog", { name: "建立模块文档", exact: true });
  await moduleDialog.getByLabel("模块名称").fill("需求编排");
  await moduleDialog.getByLabel("当前设计基线").fill("原始设计：按顺序实施需求");
  await moduleDialog.getByRole("button", { name: "保存模块基线" }).click();
  await expect(page.getByRole("heading", { name: "需求编排 · 初始设计基线 v1", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "模块列表", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "为此模块创建子需求", exact: true }).click();
  let child = page.getByRole("dialog", { name: "创建关联子需求", exact: true });
  await child.getByLabel("子需求标题").fill("编排设计迭代");
  await child.getByLabel("子需求目标").fill("WRITE:design-iteration.txt:implemented");
  await child.getByLabel("子需求验收标准").fill("交付文件正确");
  await child.getByRole("button", { name: "创建子需求并开始讨论" }).click();
  let room = page.getByRole("region", { name: "编排设计迭代", exact: true });
  await expect(room.getByRole("button", { name: "只执行一轮", exact: true })).toHaveCount(0);
  await room.getByRole("button", { name: "确认这个需求范围" }).click();
  if (!(await room.getByLabel("PRD 正文", { exact: true }).isVisible())) await room.getByRole("button", { name: "编辑 PRD", exact: true }).click();
  await room.getByText("模块、文件与草稿来源", { exact: true }).click();
  await room.getByLabel("PRD 正文", { exact: true }).fill("# 编排设计\n支持串行和并行的实施与独立验收。");
  await expect(room.getByRole("checkbox", { name: /需求编排 · 代码基线 v1/ })).toBeChecked();
  await room.getByLabel("需求编排完成后的完整设计").fill("模块设计：支持串行与并行实施");
  await room.getByLabel("本次设计变更说明").fill("明确并行编排方案");
  await room.getByRole("button", { name: "保存 PRD 新版本", exact: true }).click();
  await room.getByRole("button", { name: "确认 PRD v1", exact: true }).click();
  await room.getByRole("button", { name: "只执行一轮", exact: true }).click();
  await expect(requirementProgress(room).getByRole("button", { name: "查看改动并运行检查", exact: true })).toBeVisible();
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  const discussDraft = room.getByRole("button", { name: "将草稿带入对话讨论" });
  if (!await discussDraft.isVisible()) await room.getByText("模块、文件与草稿来源", { exact: true }).click();
  await discussDraft.click();
  await expect(room.getByLabel("本轮目的")).toHaveValue("discussion");
  if (!(await room.getByLabel("PRD 正文", { exact: true }).isVisible())) await room.getByRole("button", { name: "编辑 PRD", exact: true }).click();
  await room.getByLabel("PRD 正文", { exact: true }).fill("# 编排设计修订\n支持串行、并行，增加中断恢复入口。");
  await room.getByLabel("需求编排完成后的完整设计").fill("模块设计：串行与并行实施，支持中断恢复");
  await room.getByLabel("本次设计变更说明").fill("实施后调整恢复交互并同步 PRD");
  await room.getByRole("button", { name: "保存 PRD 新版本", exact: true }).click();
  await room.getByRole("button", { name: "确认 PRD v2", exact: true }).click();
  await room.getByRole("button", { name: "只执行一轮", exact: true }).click();
  const approval = page.getByRole("dialog", { name: "允许修改文件吗？", exact: true });
  await approval.getByRole("button", { name: /^允许这次/ }).click();
  await expect(requirementProgress(room).getByRole("button", { name: "查看改动并运行检查", exact: true })).toBeVisible();
  await room.getByRole("tab", { name: /^交付/ }).click();
  await room.getByRole("button", { name: "查看本轮改动" }).click();
  await room.getByRole("checkbox", { name: "确认全部改动属于本需求" }).check();
  await room.getByRole("button", { name: "保存本次交付并运行检查" }).click();
  await room.getByRole("tab", { name: "验收", exact: true }).click();
  await expect(room.getByRole("region", { name: "测试与验收证据" })).toContainText(/1\s*\/\s*1\s*项检查通过/);
  await room.getByRole("checkbox", { name: "交付文件正确", exact: true }).check();
  await room.getByRole("checkbox", { name: "我已审阅这个交付的代码、检查证据与需人工确认的结果，并确认 PRD 与模块设计已同步", exact: true }).check();
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  if (!(await room.getByLabel("PRD 正文", { exact: true }).isVisible())) await room.getByRole("button", { name: "编辑 PRD", exact: true }).click();
  await room.getByLabel("PRD 正文", { exact: true }).fill("尚未保存的设计调整");
  await room.getByRole("tab", { name: "验收", exact: true }).click();
  await expect(room.getByRole("button", { name: "验收并固化 PRD", exact: true })).toBeDisabled();
  await expect(room.getByRole("alert")).toContainText("有未保存的 PRD 草稿");
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  await room.getByRole("button", { name: "放弃未保存的 PRD 修改", exact: true }).click();
  await room.getByRole("tab", { name: "验收", exact: true }).click();
  await room.getByRole("button", { name: "验收并固化 PRD", exact: true }).click();
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  await expect(room.getByRole("heading", { name: "PRD v2 已固化", exact: true })).toBeVisible();
  await openReviewTab(room, "模块设计");
  const frozenModules = room.getByRole("tabpanel", { name: "模块设计", exact: true });
  await expect(frozenModules).toContainText("已固化 · PRD v2");
  await expect(frozenModules.locator(".split-diff-before")).toContainText("原始设计：按顺序实施需求");
  await expect(frozenModules.locator(".split-diff-after")).toContainText("模块设计：串行与并行实施，支持中断恢复");
  await expect(frozenModules.getByRole("textbox")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("frozen-module-changes.png"), fullPage: true, animations: "disabled" });
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  await expect(room.getByLabel("PRD 正文", { exact: true })).toHaveCount(0);
  await expect(room.getByRole("button", { name: "编辑 PRD", exact: true })).toHaveCount(0);
  await openReviewTab(room, "历史");
  await expect(room.getByRole("region", { name: "需求历史", exact: true })).toContainText("PRD");
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath("frozen-prd-history.png"), fullPage: true, animations: "disabled" });
  await page.setViewportSize({ width: 375, height: 812 });
  await room.getByRole("button", { name: "审阅", exact: true }).click();
  await expect(room.getByRole("heading", { name: "PRD v2 已固化", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)).toBe(false);
  const requirementName = room.locator("#requirement-workroom-title");
  expect(await requirementName.evaluate((heading) => heading.scrollWidth <= heading.clientWidth && heading.scrollHeight <= heading.clientHeight + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("frozen-prd-mobile.png"), fullPage: true, animations: "disabled" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await expect(page.getByRole("heading", { name: "需求编排 · 初始设计基线 v1", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "模块设计文档" })).toContainText("已验收，尚未合入");
  await expect(page.getByRole("region", { name: "模块设计文档" }).locator(".workflow-design-section").first()).toContainText("原始设计：按顺序实施需求");
  await page.screenshot({ path: testInfo.outputPath("living-module-design.png"), fullPage: true, animations: "disabled" });
  await page.getByRole("button", { name: "为此模块创建子需求", exact: true }).click();
  child = page.getByRole("dialog", { name: "创建关联子需求", exact: true });
  await child.getByLabel("子需求标题").fill("下一轮模块优化");
  await child.getByRole("button", { name: "创建子需求并开始讨论" }).click();
  room = page.getByRole("region", { name: "下一轮模块优化", exact: true });
  if (!(await room.getByLabel("PRD 正文", { exact: true }).isVisible())) await room.getByRole("button", { name: "编辑 PRD", exact: true }).click();
  await room.getByText("模块、文件与草稿来源", { exact: true }).click();
  await expect(room.getByLabel("需求编排完成后的完整设计")).toHaveValue("原始设计：按顺序实施需求");
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await page.getByText(/编排设计迭代 · PRD v2 · 已验收，尚未合入/).click();
  await page.getByRole("button", { name: "进入需求设计", exact: true }).click();
  await expect(page.getByRole("heading", { name: "PRD v2 已固化", exact: true })).toBeVisible();
});

test("project standards preview missing files, preserve existing rules and read Markdown design edits back into a PRD", async ({ page }, testInfo) => {
  const repository = await setupWorkflowProject(page);
  const custom = "# 项目既有规范\n保留本项目的协作规则。\n";
  await writeFile(path.join(repository, "AGENTS.md"), custom);
  await git(repository, ["add", "AGENTS.md"]); await git(repository, ["commit", "-m", "test: existing instructions"]);
  const head = await git(repository, ["rev-parse", "HEAD"]);
  await page.getByRole("button", { name: "编排设置", exact: true }).click();
  await page.getByText("高级设置", { exact: true }).click();
  await page.getByLabel("并发上限").fill("3");
  await page.getByRole("button", { name: "项目文件与规范", exact: true }).click();
  const standard = page.getByRole("dialog", { name: "项目文件与 Agent 规范", exact: true });
  await expect(standard.getByText("已有 · 保留", { exact: true }).first()).toBeVisible();
  await standard.getByText("docs/project/overview.md", { exact: true }).click();
  await expect(standard.getByText(/待项目维护者填写当前产品目标/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("project-standard-preview.png"), fullPage: true, animations: "disabled" });
  await standard.getByRole("button", { name: "补齐缺失标准文件", exact: true }).click();
  await expect(standard.getByRole("button", { name: "标准文件已齐备", exact: true })).toBeDisabled();
  expect(await readFile(path.join(repository, "AGENTS.md"), "utf8")).toBe(custom);
  expect(await git(repository, ["rev-parse", "HEAD"])).toBe(head);
  await standard.getByRole("button", { name: "关闭", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "项目编排设置", exact: true });
  await expect(settings.getByLabel("并发上限")).toHaveValue("3");
  await expect(settings.getByRole("button", { name: "项目文件与规范", exact: true })).toBeFocused();
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("button", { name: "编排设置", exact: true })).toBeFocused();
  await createRequirement(page, "标准需求 Markdown 同步", "WRITE:standard-output.txt:done");
  await page.getByRole("button", { name: "标准需求 Markdown 同步 的更多操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "只执行一轮", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "标准需求 Markdown 同步" }).getByText("待验证", { exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button").filter({ has: page.getByText("标准需求 Markdown 同步", { exact: true }) }).click();
  const room = page.getByRole("region", { name: "标准需求 Markdown 同步", exact: true });
  const itemId = new URL(page.url()).searchParams.get("item")!;
  const cwd = path.join(String(testInfo.config.metadata.e2eData), "worktrees", itemId);
  expect(await readFile(path.join(cwd, "AGENTS.md"), "utf8")).toBe(custom);
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  await openScope(room);
  const files = requirementFiles(itemId, (await room.locator(".workflow-document-path code").textContent())!);
  await closeScope(room);
  const updated = "# Markdown 修订方案\n实施后调整恢复入口，保留关联版本。";
  await writeFile(path.join(cwd, files.prd), updated);
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  await expect(room.getByRole("button", { name: "从工作区同步 PRD", exact: true })).toBeHidden();
  await room.getByText("模块、文件与草稿来源", { exact: true }).click();
  await room.getByText("工作区文档", { exact: true }).click();
  await room.getByRole("button", { name: "从工作区同步 PRD", exact: true }).click();
  await expect(room.locator(".review-document-body > .workflow-document-reader").getByRole("heading", { name: "Markdown 修订方案", exact: true })).toBeVisible();
  if (!(await room.getByLabel("PRD 正文", { exact: true }).isVisible())) await room.getByRole("button", { name: "编辑 PRD", exact: true }).click();
  await expect(room.getByLabel("PRD 正文", { exact: true })).toHaveValue(updated);
  await expect(room.getByRole("button", { name: "确认 PRD v2", exact: true })).toBeVisible();
  await expect(room.getByRole("button", { name: "只执行一轮", exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("markdown-prd-synchronization.png"), fullPage: true, animations: "disabled" });
});

async function openScope(room: Locator) {
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  await room.getByRole("button", { name: "需求更多操作", exact: true }).click();
  await room.getByRole("menuitem", { name: "需求设置", exact: true }).click();
  await expect(room.getByRole("dialog", { name: "需求设置", exact: true })).toBeVisible();
}
async function closeScope(room: Locator) {
  await room.getByRole("button", { name: "关闭需求设置", exact: true }).click();
}


test("four requirement tabs preserve PRD drafts and show real test changes and counts in split view", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupWorkflowProject(page);
  await page.getByRole("button", { name: "编排设置", exact: true }).click();
  await page.locator(".workflow-check-entry > summary").filter({ hasText: "文件回归" }).click();
  await page.getByLabel("命令", { exact: true }).fill("node --test --test-reporter=tap sample.test.cjs");
  await page.getByRole("button", { name: "保存编排设置" }).click();
  await createRequirement(page, "四页签审阅", "WRITE:sample.test.cjs:require('node:test')('新增用例', () => { require('node:assert/strict').equal(1 + 1, 2); });");
  await page.getByRole("button").filter({ has: page.getByText("四页签审阅", { exact: true }) }).click();
  const room = page.getByRole("region", { name: "四页签审阅", exact: true });
  await expect(room.getByRole("tablist", { name: "需求工作区视图" }).getByRole("tab")).toHaveText(["设计", "交付", "验收"]);
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  await expect(room.locator(".workflow-workroom-progress,.workflow-next-step")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("v3-design-light.png"), fullPage: true, animations: "disabled" });
  if (!(await room.getByLabel("PRD 正文", { exact: true }).isVisible())) await room.getByRole("button", { name: "编辑 PRD", exact: true }).click();
  const original = await room.getByLabel("PRD 正文", { exact: true }).inputValue();
  await room.getByLabel("PRD 正文", { exact: true }).fill("临时设计草稿");
  await expect(requirementProgress(room).getByRole("button", { name: "实施并自动验证", exact: true })).toHaveCount(0);
  await expect(requirementProgress(room).getByRole("button", { name: "只执行一轮", exact: true })).toHaveCount(0);
  await openReviewTab(room, "历史");
  await expect(room.getByText("项目详细过程", { exact: false })).toHaveCount(0);
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  await expect(room.getByLabel("PRD 正文", { exact: true })).toHaveValue("临时设计草稿");
  await room.getByRole("button", { name: "放弃未保存的 PRD 修改", exact: true }).click();
  await expect(room.getByLabel("PRD 正文", { exact: true })).toHaveValue(original);
  await room.getByRole("button", { name: "只执行一轮", exact: true }).click();
  await expect(requirementProgress(room).getByRole("button", { name: "查看改动并运行检查", exact: true })).toBeVisible();
  // Verify a failed check exposes its own logs, then fix the fixture in the same worktree.
  const itemId = new URL(page.url()).searchParams.get("item")!;
  const testFile = path.join(String(testInfo.config.metadata.e2eData), "worktrees", itemId, "sample.test.cjs");
  await writeFile(testFile, "require('node:test')('新增用例', () => { throw Error('需要修正的样例'); });\n");
  await requirementProgress(room).getByRole("button", { name: "查看改动并运行检查", exact: true }).click();
  await room.getByRole("checkbox", { name: "确认全部改动属于本需求" }).check();
  await room.getByRole("button", { name: "保存本次交付并运行检查", exact: true }).click();
  await requirementProgress(room).getByRole("button", { name: "查看检查结果", exact: true }).click();
  await expect(room.getByRole("tab", { name: "验收", exact: true })).toHaveAttribute("aria-selected", "true");
  const logs = room.locator("details.review-check-logs");
  await expect(logs).toHaveAttribute("open", "");
  await expect(logs).toContainText("需要修正的样例");
  await writeFile(testFile, "require('node:test')('新增用例', () => { require('node:assert/strict').equal(1 + 1, 2); });\n");
  await room.getByRole("tab", { name: "交付", exact: true }).click();
  await room.getByRole("button", { name: "查看本轮改动" }).click();
  await room.getByRole("checkbox", { name: "确认全部改动属于本需求" }).check();
  await room.getByRole("button", { name: "保存本次交付并运行检查" }).click();
  const deliveryDiff = room.getByRole("region", { name: "文件差异审阅" }).last();
  await deliveryDiff.getByRole("button").filter({ hasText: "sample.test.cjs" }).click();
  await expect(deliveryDiff.locator(".split-diff-after").filter({ hasText: "新增用例" })).toHaveCount(1);
  await expect(deliveryDiff.locator(".split-diff-before")).toHaveCount(0);
  await expect(deliveryDiff.locator(".split-diff-blank")).not.toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("v3-delivery-light.png"), fullPage: true, animations: "disabled" });
  await room.getByRole("tab", { name: "验收", exact: true }).click();
  const evidence = room.getByRole("region", { name: "测试与验收证据" });
  await expect(evidence).toContainText(/1\s*\/\s*1\s*项检查通过/);
  await expect(evidence).toContainText("1 / 1用例通过");
  await expect(evidence).toContainText("0 项失败 · 0 项跳过");
  await expect(evidence).toContainText("1 项 · 1 个文件");
  await expect(evidence.locator("td[data-result=passed]")).toHaveCount(0);
  await expect(evidence.getByRole("cell", { name: "未关联结果", exact: true })).toHaveCount(1);
  await expect(evidence.getByRole("button", { name: "新增用例 ↗", exact: true })).toBeVisible();
  await expect(evidence.locator(".split-diff")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("acceptance-split-desktop.png"), fullPage: true, animations: "disabled" });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  for (const name of ["设计", "模块设计", "交付", "验收", "历史"]) {
    await openReviewTab(room, name);
    if (name === "设计") await room.getByRole("button", { name: "阅读", exact: true }).click();
    const activePanel = room.getByRole("tabpanel", { name, exact: true });
    await expect(activePanel).toBeVisible();
    const footer = room.locator(".workflow-review-footer");
    if (name !== "验收") await expect(footer).toBeHidden();
    else {
      await expect(footer).toBeVisible();
      const roomBox = (await room.boundingBox())!;
      const footerBox = (await footer.boundingBox())!;
      expect(footerBox.y + footerBox.height).toBeLessThanOrEqual(roomBox.y + roomBox.height + 1);
    }
    const key = ({ 设计: "design", 模块设计: "modules", 交付: "delivery", 验收: "acceptance", 历史: "history" })[name as "设计"];
    await page.screenshot({ path: testInfo.outputPath(`v3-${key}-dark.png`), fullPage: true, animations: "disabled" });
  }
  await room.getByRole("tab", { name: "验收", exact: true }).click();
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  for (const width of [533, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(room.locator('[role="separator"][aria-label="调整对话与审阅宽度"]')).toHaveCount(0);
    if (!(await room.getByRole("tab", { name: "设计", exact: true }).isVisible())) {
      await room.getByRole("button", { name: "审阅", exact: true }).click();
    }
    for (const name of ["设计", "模块设计", "交付", "验收", "历史"]) {
      await openReviewTab(room, name);
      await expect(room.getByRole("tabpanel", { name, exact: true })).toBeVisible();
      const footerBox = await room.locator(".workflow-review-footer").boundingBox();
      if (footerBox) expect(footerBox.y + footerBox.height).toBeLessThanOrEqual(844);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await room.getByRole("tab", { name: "验收", exact: true }).click();
    await expect(evidence.getByRole("table")).toBeVisible();
    const firstTabBox = await room.getByRole("tab", { name: "设计", exact: true }).boundingBox();
    const toolbarTitleBox = await room.getByRole("combobox", { name: "交付版本", exact: true }).boundingBox();
    expect(Math.abs(firstTabBox!.x - toolbarTitleBox!.x)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`acceptance-split-${width}.png`), fullPage: true, animations: "disabled" });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  const previousVersion = await room.getByRole("combobox", { name: "交付版本", exact: true }).inputValue();
  await writeFile(path.join(String(testInfo.config.metadata.e2eData), "worktrees", itemId, "sample.test.cjs"), "const test = require('node:test');\ntest('新增用例', () => {});\ntest('第二条用例', () => {});\n");
  await room.getByRole("tab", { name: "交付", exact: true }).click();
  await room.getByRole("button", { name: "查看本轮改动", exact: true }).click();
  await room.getByRole("checkbox", { name: "确认全部改动属于本需求" }).check();
  await room.getByRole("button", { name: "保存本次交付并运行检查", exact: true }).click();
  await room.getByRole("tab", { name: "验收", exact: true }).click();
  await expect(evidence).toContainText("2 / 2用例通过");
  const currentVersion = await room.getByRole("combobox", { name: "交付版本", exact: true }).inputValue();
  await room.getByRole("combobox", { name: "交付版本", exact: true }).selectOption(previousVersion);
  await expect(evidence).toContainText("1 / 1用例通过");
  await expect(room.getByRole("button", { name: "验收并固化 PRD", exact: true })).toHaveCount(0);
  await requirementProgress(room).getByRole("button", { name: "按验收标准核对", exact: true }).click();
  await expect(room.getByRole("combobox", { name: "交付版本", exact: true })).toHaveValue(currentVersion);
  await expect(evidence).toContainText("2 / 2用例通过");
  await evidence.getByRole("button", { name: "第二条用例 ↗", exact: true }).click();
  await expect(room.getByRole("tab", { name: "交付", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(room.getByRole("button", { name: "sample.test.cjs", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("reopening design follows the newest PRD while preserving an edited older cache", async ({ page }) => {
  await setupWorkflowProject(page);
  await createRequirement(page, "设计版本跟随", "讨论设计版本更新");
  await page.getByRole("button").filter({ has: page.getByText("设计版本跟随", { exact: true }) }).click();
  const room = page.getByRole("region", { name: "设计版本跟随", exact: true });
  const itemId = new URL(page.url()).searchParams.get("item")!;
  const key = `qingzhou:prd-draft:${itemId}`;
  const cached = await page.evaluate((key) => sessionStorage.getItem(key)!, key);
  if (!(await room.getByLabel("PRD 正文", { exact: true }).isVisible())) await room.getByRole("button", { name: "编辑 PRD", exact: true }).click();
  await room.getByLabel("PRD 正文", { exact: true }).fill("# 最新设计版本");
  await room.getByLabel("本次设计变更说明").fill("修订设计");
  await room.getByRole("button", { name: "保存 PRD 新版本", exact: true }).click();
  await expect(room.getByRole("button", { name: "确认 PRD v2", exact: true })).toBeVisible();
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await page.evaluate(({ key, raw }) => sessionStorage.setItem(key, raw), { key, raw: cached });
  await page.getByRole("button").filter({ has: page.getByText("设计版本跟随", { exact: true }) }).click();
  await expect(room.getByRole("heading", { name: "最新设计版本", exact: true })).toBeVisible();
  await expect(room.getByText(/PRD 已有新版本/)).toHaveCount(0);
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  await page.evaluate(({ key, raw }) => sessionStorage.setItem(key, JSON.stringify({ ...JSON.parse(raw), content: "未保存的旧版设计修改" })), { key, raw: cached });
  await page.getByRole("button").filter({ has: page.getByText("设计版本跟随", { exact: true }) }).click();
  await expect(room.getByRole("alert")).toContainText("PRD 已有新版本");
  if (!(await room.getByLabel("PRD 正文", { exact: true }).isVisible())) await room.getByRole("button", { name: "编辑 PRD", exact: true }).click();
  await expect(room.getByLabel("PRD 正文", { exact: true })).toHaveValue("未保存的旧版设计修改");
});


test("corrupt PRD drafts preserve their original bytes until recovery is explicitly requested", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key.includes(":recovery:") && document.documentElement.dataset.failDraftBackup) throw new DOMException("quota", "QuotaExceededError");
      return write.call(this,key,value);
    };
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await setupWorkflowProject(page);
  await createRequirement(page, "草稿恢复需求", "保留本地设计与原始恢复内容");
  const open = () => page.getByRole("button").filter({ has: page.getByText("草稿恢复需求", { exact: true }) }).click();
  await open();
  const room = page.getByRole("region", { name: "草稿恢复需求", exact: true });
  const key = `qingzhou:prd-draft:${new URL(page.url()).searchParams.get("item")}`;
  const original = await page.evaluate((key) => sessionStorage.getItem(key)!, key);
  await room.getByRole("button", { name: "返回项目", exact: true }).click();
  for (const raw of ["", "null", "[]", JSON.stringify({ ...JSON.parse(original), moduleChanges: [null] })]) {
    await page.evaluate(({key,raw}) => sessionStorage.setItem(key,raw),{key,raw});
    await open();
    const warning = room.getByRole("alert").filter({hasText:"本地 PRD 草稿无法读取"});
    await expect(warning).toBeVisible();
    expect(await page.evaluate((key) => sessionStorage.getItem(key),key)).toBe(raw);
    await expect(room.getByRole("button",{name:"保存 PRD 新版本",exact:true})).toHaveCount(0);
    const downloaded = page.waitForEvent("download");
    await warning.getByRole("link",{name:"下载原始草稿",exact:true}).click();
    const download = await downloaded;
    expect(await readFile((await download.path())!,"utf8")).toBe(raw);
    await page.evaluate(() => { document.documentElement.dataset.failDraftBackup = "true"; });
    await warning.getByRole("button",{name:"保留副本并重建草稿",exact:true}).click();
    await expect(warning).toContainText("原始草稿保持不变");
    expect(await page.evaluate((key) => sessionStorage.getItem(key),key)).toBe(raw);
    await page.evaluate(() => { delete document.documentElement.dataset.failDraftBackup; });
    await page.screenshot({path:testInfo.outputPath(`draft-recovery-${raw.length}.png`),animations:"disabled"});
    if (raw === "") {
      await page.setViewportSize({width:390,height:844});
      if (!(await room.getByRole("tab", { name: "设计", exact: true }).isVisible())) {
        await room.getByRole("button", { name: "审阅", exact: true }).click();
      }
      await expect(warning.getByRole("button",{name:"保留副本并重建草稿",exact:true})).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await page.screenshot({path:testInfo.outputPath("draft-recovery-mobile.png"),animations:"disabled"});
      await page.setViewportSize({width:1280,height:720});
    }
    await warning.getByRole("button",{name:"保留副本并重建草稿",exact:true}).click();
    await expect(warning).toHaveCount(0);
    expect(await page.evaluate(({key,raw}) => Object.keys(sessionStorage).some(k=>k.startsWith(`${key}:recovery:`)&&sessionStorage.getItem(k)===raw),{key,raw})).toBe(true);
    await expect(room.getByRole("heading",{name:"草稿恢复需求",exact:true}).first()).toBeVisible();
    await room.getByRole("button", { name: "返回项目", exact: true }).click();
  }
  expect(errors).toEqual([]);
});

test("PRD saves reject duplicate submissions and preserve edits through delayed and failed requests", async ({ page }) => {
  let mode: "pass" | "hold" | "fail" = "pass";
  let release: (() => void) | undefined;
  let requests = 0;
  await page.routeWebSocket("**/ws", route => {
    const server = route.connectToServer();
    let latest: Record<string, unknown> = {};
    server.onMessage(message => { const frame = JSON.parse(String(message)); latest = frame.__batch ? frame.events.at(-1) : frame; route.send(message); });
    route.onMessage(message => {
      const command = JSON.parse(String(message));
      if (command.type !== "workflow.prd.save" || mode === "pass") { server.send(message); return; }
      requests++;
      if (mode === "hold") release = () => server.send(message);
      else route.send(JSON.stringify({ ...latest, eventId: `failed-${command.id}`, type: "request.failed", payload: { requestId: command.id, error: "模拟保存失败，请重试" } }));
    });
  });
  await setupWorkflowProject(page);
  await createRequirement(page,"保存中的设计","验证真实编辑与保存时序");
  await page.getByRole("button").filter({has:page.getByText("保存中的设计",{exact:true})}).click();
  const room = page.getByRole("region",{name:"保存中的设计",exact:true});
  await room.getByRole("button",{name:"编辑 PRD",exact:true}).click();
  const body = room.getByLabel("PRD 正文",{exact:true});
  await body.fill("# 提交的快照");
  await room.getByLabel("本次设计变更说明").fill("本次提交");
  mode = "hold";
  await room.getByRole("button",{name:"保存 PRD 新版本",exact:true}).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); button.click(); });
  await expect.poll(()=>requests).toBe(1);
  await body.fill("# 保存期间的新输入");
  await room.getByLabel("本次设计变更说明").fill("后续设计调整");
  release!();
  await expect(room.getByRole("button",{name:"保存 PRD 新版本",exact:true})).toBeEnabled();
  await expect(body).toHaveValue("# 保存期间的新输入");
  await expect(room.getByLabel("本次设计变更说明")).toHaveValue("后续设计调整");
  mode = "fail";
  await room.getByRole("button",{name:"保存 PRD 新版本",exact:true}).click();
  await expect(room.getByRole("alert")).toContainText("模拟保存失败");
  await expect(body).toHaveValue("# 保存期间的新输入");
  mode = "pass";
  await room.getByRole("button",{name:"保存 PRD 新版本",exact:true}).click();
  await expect(room.getByRole("button",{name:"确认 PRD v3",exact:true})).toBeEnabled();
  await expect(room.getByRole("alert")).toHaveCount(0);
});

test("late project responses and failures cannot replace the newly selected project", async ({page}) => {
  let projectA = "";
  let lastProject = "";
  let hold = false;
  const pending: Array<{succeed:()=>void; fail:()=>void}> = [];
  await page.routeWebSocket("**/ws",route => {
    const server = route.connectToServer();
    let latest: Record<string,unknown> = {};
    server.onMessage(message => {const frame=JSON.parse(String(message));latest=frame.__batch?frame.events.at(-1):frame;route.send(message);});
    route.onMessage(message => {
      const command=JSON.parse(String(message));
      if(command.type==="workflow.state") lastProject=command.payload.projectId;
      if(hold && command.type==="workflow.state" && command.payload.projectId===projectA) {
        pending.push({succeed:()=>server.send(message),fail:()=>route.send(JSON.stringify({...latest,eventId:`failed-${command.id}`,type:"request.failed",payload:{requestId:command.id,error:"旧项目迟到的错误"}}))});
      } else server.send(message);
    });
  });
  await setupWorkflowProject(page,"异步项目 A");
  await createRequirement(page,"项目 A 的需求","A 的独立目标");
  projectA=lastProject;
  await setupWorkflowProject(page,"异步项目 B");
  await createRequirement(page,"项目 B 的需求","B 的独立目标");
  expect(lastProject).not.toBe(projectA);
  const select = async (name:string) => {
    await page.getByRole("complementary", { name: "墨问导航" }).getByRole("button", { name, exact: true }).click();
  };
  for(const result of ["fail","succeed"] as const) {
    hold=true;
    await select("异步项目 A");
    await expect.poll(()=>pending.length).toBeGreaterThan(0);
    await select("异步项目 B");
    const item=page.getByRole("button").filter({has:page.getByText("项目 B 的需求",{exact:true})});
    await expect(item).toBeVisible();
    hold=false;
    for(const request of pending.splice(0)) request[result]();
    await item.click();
    const room=page.getByRole("region",{name:"项目 B 的需求",exact:true});
    await expect(room).toBeVisible();
    await room.getByRole("button",{name:"返回项目",exact:true}).click();
    await expect(page.getByRole("banner").getByText("异步项目 B", { exact: true })).toBeVisible();
    await expect(page.getByText("旧项目迟到的错误",{exact:true})).toHaveCount(0);
    await expect(page.getByRole("button").filter({has:page.getByText("项目 A 的需求",{exact:true})})).toHaveCount(0);
  }
});

test("module design tab compares exact requirement baselines and follows local drafts across modules", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupWorkflowProject(page);
  await openProjectReference(page, "模块文档");
  const modules = [
    { name: "会话交互", before: "原设计：对话草稿仅在当前会话保留。", after: "本次设计：需求内共享草稿，切换页签后继续编辑。" },
    { name: "需求编排", before: "原设计：需求按顺序实施。", after: "本次设计：独立需求可并行实施并分别验收。" },
  ];
  for (const module of modules) {
    await page.getByRole("button", { name: "建立模块文档", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "建立模块文档", exact: true });
    await dialog.getByLabel("模块名称").fill(module.name);
    await dialog.getByLabel("当前设计基线").fill(module.before);
    await dialog.getByRole("button", { name: "保存模块基线", exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  await page.getByRole("tablist", { name: "项目视图", exact: true }).getByRole("tab", { name: /^需求/ }).click();
  await createRequirement(page, "模块产品设计对照", "调整草稿共享与需求并行交互");
  await page.getByRole("button").filter({ has: page.getByText("模块产品设计对照", { exact: true }) }).click();
  const room = page.getByRole("region", { name: "模块产品设计对照", exact: true });
  await room.getByRole("tab", { name: "设计", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(room.getByRole("tab", { name: "交付", exact: true })).toBeFocused();
  await room.getByRole("button", { name: "需求更多操作", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(room.getByRole("menuitem", { name: "模块设计", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(room.getByRole("tab", { name: "模块设计", exact: true })).toBeFocused();
  const panel = room.getByRole("tabpanel", { name: "模块设计", exact: true });
  await expect(panel.getByRole("heading", { name: "当前需求尚未关联模块设计", exact: true })).toBeVisible();
  await room.getByRole("button", { name: "回到设计调整", exact: true }).click();
  if (!(await room.getByLabel("PRD 正文", { exact: true }).isVisible())) await room.getByRole("button", { name: "编辑 PRD", exact: true }).click();
  await room.getByText("模块、文件与草稿来源", { exact: true }).click();
  await room.getByText("关联模块（0）", { exact: true }).click();
  for (const module of modules) {
    await room.getByRole("checkbox", { name: `${module.name} · 代码基线 v1`, exact: true }).check();
    await room.getByLabel(`${module.name}完成后的完整设计`, { exact: true }).fill(module.after);
  }
  await openReviewTab(room, "模块设计");
  await expect(panel.getByRole("combobox", { name: "关联模块", exact: true }).getByRole("option")).toHaveText(modules.map((module) => module.name));
  await expect(panel).toContainText("未保存草稿");
  for (const module of modules) {
    await panel.getByRole("combobox", { name: "关联模块", exact: true }).selectOption({ label: module.name });
    await expect(panel.locator(".split-diff-before")).toContainText(module.before);
    await expect(panel.locator(".split-diff-after")).toContainText(module.after);
  }
  await page.screenshot({ path: testInfo.outputPath("module-changes-draft.png"), fullPage: true, animations: "disabled" });
  await room.getByRole("tab", { name: "设计", exact: true }).click();
  await room.getByRole("button", { name: "放弃未保存的 PRD 修改", exact: true }).click();
  await openReviewTab(room, "模块设计");
  await expect(panel.getByRole("heading", { name: "当前需求尚未关联模块设计", exact: true })).toBeVisible();
  await room.getByRole("button", { name: "回到设计调整", exact: true }).click();
  await room.getByText("关联模块（0）", { exact: true }).click();
  for (const module of modules) {
    await room.getByRole("checkbox", { name: `${module.name} · 代码基线 v1`, exact: true }).check();
    await room.getByLabel(`${module.name}完成后的完整设计`, { exact: true }).fill(module.after);
  }
  await room.getByLabel("本次设计变更说明").fill("同步两个模块的产品交互设计");
  await room.getByRole("button", { name: "保存 PRD 新版本", exact: true }).click();
  await room.getByRole("button", { name: "确认 PRD v2", exact: true }).click();
  const item = new URL(page.url()).searchParams.get("item")!;
  await page.goto(`/board?item=${item}&panel=modules`);
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("PRD v2 · 已确认");
  await expect(panel.locator(".split-diff-heading")).toContainText("模块基线 v1");
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.screenshot({ path: testInfo.outputPath("module-changes-dark.png"), fullPage: true, animations: "disabled" });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.screenshot({ path: testInfo.outputPath("module-changes-light.png"), fullPage: true, animations: "disabled" });
  for (const width of [533, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(panel).toBeVisible();
    const selector = panel.getByRole("combobox", { name: "关联模块", exact: true });
    const selectorBox = (await selector.boundingBox())!;
    expect(selectorBox.x + selectorBox.width).toBeLessThanOrEqual(width);
    await selector.selectOption({ label: "需求编排" });
    await expect(panel.locator(".split-diff-after")).toContainText(modules[1]!.after);
    const diffBox = (await panel.locator(".split-diff").boundingBox())!;
    expect(diffBox.x + diffBox.width).toBeLessThanOrEqual(width);
    await expect(room.locator(".workflow-review-footer")).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`module-changes-${width}.png`), fullPage: true, animations: "disabled" });
  }
});

test("compact project controls preserve filters, empty state actions and queue recovery", async ({ page }) => {
  await setupWorkflowProject(page);
  await expect(page.getByRole("button", { name: "新建需求", exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "新建第一个需求", exact: true })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "选择当前可执行需求", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tablist", { name: "项目视图" }).getByRole("tab")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "列表选项", exact: true })).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "搜索需求" })).toHaveCount(0);
  await page.getByRole("button", { name: "新建需求", exact: true }).click();
  const create = page.getByRole("dialog", { name: "新建需求", exact: true });
  await create.getByLabel("标题", { exact: true }).fill("整理筛选项");
  await create.getByRole("button", { name: "保存到计划", exact: true }).click();
  await expect(page.getByRole("button").filter({ has: page.getByText("整理筛选项", { exact: true }) })).toBeVisible();
  const options = page.getByRole("button", { name: "列表选项", exact: true });
  const filter = page.getByRole("combobox", { name: "需求状态筛选", exact: true });
  await expect(filter).toHaveCount(0);
  await options.click();
  await expect(filter.getByRole("option")).toHaveCount(6);
  await filter.selectOption("archived");
  await page.reload();
  await expect(options).toHaveText("归档");
  await options.click();
  await expect(filter).toHaveValue("archived");
  await expect(page.getByText("没有匹配的需求", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "清除筛选", exact: true }).click();
  await expect(filter).toHaveValue("active");
  await page.getByRole("button", { name: "项目更多操作", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "运行详情", exact: true })).toBeFocused();
  await expect(page.getByRole("menuitem", { name: "验证当前主线", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "暂停后续执行", exact: true }).click();
  await expect(page.getByRole("button", { name: "恢复队列", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "恢复队列", exact: true }).click();
  await expect(page.getByRole("button", { name: "恢复队列", exact: true })).toHaveCount(0);
});
