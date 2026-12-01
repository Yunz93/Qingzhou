import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from "node:fs";
import path from "node:path";

const project = path.join(process.cwd(), ".qingzhou-test", "e2e-project");
const toolsProject = path.join(project, "tools-sidebar");
const home = path.join(process.cwd(), ".qingzhou-test", "e2e-home");

test.beforeAll(() => {
  mkdirSync(project, { recursive: true });
  mkdirSync(toolsProject, { recursive: true });
  writeFileSync(path.join(toolsProject, "README.md"), "# 项目说明\n\n本周任务是整理首页文案。\n");
  writeFileSync(path.join(toolsProject, "会议记录.md"), "# 会议记录\n\n周五核对修改。\n");
  mkdirSync(path.join(home, ".pi", "agent", "skills", "demo"), { recursive: true });
  mkdirSync(path.join(home, ".pi", "agent", "extensions"), { recursive: true });
  mkdirSync(path.join(home, ".pi", "agent", "sessions", "e2e"), { recursive: true });
  writeFileSync(path.join(project, "README.md"), "e2e");
  writeFileSync(path.join(project, "AGENTS.md"), "# e2e agents");
  writeFileSync(
    path.join(home, ".pi", "agent", "auth.json"),
    JSON.stringify({ github: { type: "oauth" } }),
  );
  writeFileSync(path.join(home, ".pi", "agent", "models.json"), JSON.stringify({ models: [{ id: "fake" }] }));
  writeFileSync(path.join(home, ".pi", "agent", "skills", "demo", "SKILL.md"), "# demo");
  writeFileSync(path.join(home, ".pi", "agent", "extensions", "demo-ext.ts"), "export default function () {}");
  writeFileSync(
    path.join(home, ".pi", "agent", "sessions", "e2e", "resume.jsonl"),
    [
      JSON.stringify({ type: "session", id: "e2e-resume", cwd: project }),
      JSON.stringify({
        type: "message",
        message: { role: "user", content: [{ type: "text", text: "resume from e2e" }] },
      }),
    ].join("\n"),
  );
  rmSync(path.join(project, "denied.txt"), { force: true });
  writeFileSync(
    path.join(home, ".pi", "agent", "settings.json"),
    `${JSON.stringify({ packages: [] }, null, 2)}\n`,
  );
  rmSync(path.join(home, ".pi", "agent", "mcp.json"), { force: true });
});

test("workbench core loop", async ({ page }) => {
  await page.goto("/");

  await page.getByRole("button", { name: "新对话" }).click();
  await chooseTypePath(page);
  await page.getByLabel("工作文件夹").fill(project);
  await page.getByLabel("标题").fill("E2E task");
  await page.getByRole("button", { name: "创建对话" }).click();
  await expect(page.getByRole("banner").getByText("E2E task")).toBeVisible();
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByRole("complementary", { name: "会话", exact: true }).getByRole("button").filter({ hasText: "E2E task" }).first()).toContainText("就绪");

  await page.getByLabel("输入消息").fill("hello from e2e please stream this slowly for steer");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible({ timeout: 15_000 });
  await page.getByLabel("输入消息").fill("steer now");
  await page.getByLabel("输入消息").press("Enter");
  await expect(page.getByText("Steered: steer now").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "停止" })).toHaveCount(0);

  await page.getByLabel("输入消息").fill("change course");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText("Echo: change course").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "复制消息" }).first()).toBeVisible();
  await expect(page.getByRole("banner").getByRole("button", { name: "克隆会话" })).toBeVisible();

  await page.getByRole("button", { name: "模式" }).click();
  await page.getByRole("button", { name: "每次确认", exact: true }).click();
  await expect(page.getByRole("button", { name: "模式", exact: true })).toHaveText(/每次确认/);
  await page.keyboard.press("Escape");

  await page.getByLabel("输入消息").fill("WRITE:denied.txt:secret");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("heading", { name: "允许修改文件吗？" })).toBeVisible();
  await page.getByLabel("输入消息").click({ force: true });
  await expect(page.getByRole("button", { name: "允许这次" })).toBeVisible();
  await page.getByRole("button", { name: "拒绝", exact: true }).click();
  expect(existsSync(path.join(project, "denied.txt"))).toBe(false);
  await expect(page.getByRole("button", { name: "停止" })).toHaveCount(0);

  await expect(page.getByText("这次对话改了项目里的文件", { exact: true })).toHaveCount(0);

  await page.getByLabel("输入消息").fill("BASH:echo hi");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("heading", { name: "允许运行这条命令吗？" })).toBeVisible();
  await page.locator(".composer-well").click({ force: true, position: { x: 24, y: 16 } });
  await expect(page.getByRole("button", { name: "拒绝", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "拒绝", exact: true }).click();

  await page.reload();
  await expect(page.getByText("Steered: steer now").first()).toBeVisible();

  await page.getByRole("button", { name: "模型和思考" }).click();
  await page.getByRole("slider", { name: "滑动选择思考强度" }).fill("4");
  await page.getByRole("button", { name: "会话操作 E2E task" }).click();
  await page.getByRole("menuitem", { name: /归档 E2E task/ }).click();
});

test("shows an explicit banner when the model changes", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "新对话" }).click();
  await chooseTypePath(page);
  await page.getByLabel("工作文件夹").fill(project);
  await page.getByLabel("标题").fill("Model switch");
  await page.getByRole("button", { name: "创建对话" }).click();
  await expect(page.getByRole("banner").getByText("Model switch")).toBeVisible();
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });

  await page.getByRole("button", { name: "模型和思考" }).click();
  const slider = page.getByRole("slider", { name: "滑动选择思考强度" });
  await expect(slider).toHaveAttribute("aria-valuetext", "关闭");
  await slider.fill("1");
  await expect(slider).toHaveAttribute("aria-valuetext", "很少");
  await page.getByRole("button", { name: "Fast 模式" }).click();
  await expect(page.getByRole("button", { name: "Fast 模式" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "选择模型" }).click();
  await expect(page.getByText("推荐模型集")).toBeVisible();
  await page.getByRole("button", { name: /^(?:设为默认|默认模型) Fake Model$/ }).click();
  await expect(page.getByRole("button", { name: "默认模型 Fake Model", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "设为默认 Fake Model 2" }).click();
  await expect(page.getByRole("button", { name: "默认模型 Fake Model 2" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Fake Model 2" }).click();
  await expect(page.getByRole("status").filter({ hasText: "模型已从 Fake Model 更改为 Fake Model 2。" })).toBeVisible();
  await page.getByRole("button", { name: "模型和思考" }).click();
  await expect(page.getByRole("button", { name: "Fast 模式" })).toHaveAttribute("aria-pressed", "true");
  const nextSlider = page.getByRole("slider", { name: "滑动选择思考强度" });
  await nextSlider.fill("4");
  await expect(nextSlider).toHaveAttribute("aria-valuetext", "最大");
  const settings = JSON.parse(readFileSync(path.join(home, ".pi", "agent", "settings.json"), "utf8")) as {
    defaultProvider?: string;
    defaultModel?: string;
  };
  expect(settings.defaultProvider).toBe("fake");
  expect(settings.defaultModel).toBe("fake-model-2");
});

test("keyboard and viewports", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", metaKey: true, bubbles: true }));
  });
  await expect(page.getByRole("heading", { name: "新对话" })).toBeVisible();
  await page.keyboard.press("Escape");

  for (const size of [
    { width: 1440, height: 900 },
    { width: 1280, height: 800 },
    { width: 375, height: 812 },
  ] as const) {
    await page.setViewportSize(size);
    await expect(page.locator("body")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    expect(overflow).toBe(false);
  }
});

test("workspace navigation stays usable at the minimum desktop viewport", async ({ page }) => {
  await page.setViewportSize({ width: 533, height: 600 });
  await page.goto("/");
  const nav = page.getByRole("complementary", { name: "墨问导航" });
  await expect(nav).toBeHidden();
  await page.getByRole("button", { name: "打开导航" }).click();
  await expect(nav.getByRole("heading", { name: "最近对话" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "设置" })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(nav).toBeHidden();
});

test("reduced motion disables the status ring spin", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const duration = await page.evaluate(() => {
    const el = document.createElement("div");
    el.className = "pi-ring-spin";
    document.body.appendChild(el);
    return getComputedStyle(el).animationDuration;
  });
  expect(duration === "0s" || duration === "0.01ms").toBeTruthy();
});

test("Windows portable updates offer the release zip in settings and the toolbar", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
    Object.defineProperties(window, {
      isTauri: { value: true },
      __TAURI_INTERNALS__: {
        value: {
          transformCallback: () => 1,
          async invoke(command: string) {
            if (command === "check_signed_update") return { version: "0.2.0", body: "便携包测试", canInstall: false };
            if (command === "plugin:event|listen") return 1;
          },
        },
      },
    });
  });
  await page.route("**/api/desktop/ui", (route) => route.request().method() === "GET"
    ? route.fulfill({ json: {} })
    : route.fulfill({ status: 204 }));

  const portableZip = "https://github.com/Yunz93/Qingzhou/releases/download/v0.2.0/Qingzhou-win-x64-portable.zip";
  await page.goto("/");
  await page.getByRole("button", { name: "墨问 0.2.0 可用", exact: true }).click();
  await expect(page.getByRole("link", { name: "下载便携包", exact: true })).toHaveAttribute("href", portableZip);
  await expect(page.getByRole("button", { name: "更新并重启", exact: true })).toHaveCount(0);

  await page.goto("/settings#settings-about");
  await page.getByRole("button", { name: "更新详情", exact: true }).click();
  await expect(page.getByRole("link", { name: "下载新版便携包", exact: true })).toHaveAttribute("href", portableZip);
  await expect(page.getByRole("button", { name: "下载安装更新", exact: true })).toHaveCount(0);
});

test("pi mvp settings, skills, resume, and runtime controls", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("link", { name: "关于与更新", exact: true }).click();
  await page.getByRole("button", { name: "更新详情", exact: true }).click();
  await expect(page.getByText("启动后自动检查更新")).toBeVisible();
  await expect(page.getByRole("button", { name: /立即检查|正在检查/ })).toBeVisible();
  await page.getByRole("link", { name: "账号与认证", exact: true }).click();
  await expect(page.getByRole("heading", { name: "账号与认证" })).toBeVisible();
  await expect(page.getByRole("button", { name: "订阅登录", pressed: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "环境变量", exact: true })).toBeVisible();
  await expect(page.getByLabel("服务商")).toHaveValue("github");
  await expect(page.getByText("已登录").first()).toBeVisible();
  await page.getByRole("link", { name: "模型与引擎", exact: true }).click();
  await expect(page.getByRole("button", { name: "检查更新", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "检查更新", exact: true })).toBeEnabled({ timeout: 20_000 });
  await page.getByRole("link", { name: "账号与认证", exact: true }).click();
  await page.getByRole("button", { name: "环境变量", exact: true }).click();
  await expect(page.getByText("修改系统环境或 .env 后需重启应用；刷新只检测当前进程。")).toBeVisible();
  await expect(page.getByRole("button", { name: "刷新状态" })).toBeVisible();
  await page.getByRole("button", { name: "API Key", exact: true }).click();
  await page.getByLabel("服务商").selectOption("anthropic");
  await page.getByLabel("Anthropic (Claude) API Key").fill("sk-ant-e2e-updated-key-123456");
  await page.getByRole("button", { name: "保存密钥" }).click();
  await expect(page.getByText("已保存 Anthropic (Claude) 的密钥。")).toBeVisible();
  await expect(page.getByText("已保存密钥").first()).toBeVisible();
  await page.getByRole("link", { name: "模型与引擎", exact: true }).click();
  await expect(page.getByText("models.json", { exact: true })).toBeVisible();
  await expect(page.getByText("已配置 · 1 个自定义模型", { exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "设置分组" }).getByRole("link", { name: "项目", exact: true }).click();
  await expect(page.getByText("信任默认工作区")).toBeVisible();
  await expect(page.getByText("默认工作文件夹", { exact: true })).toBeVisible();
  await expect(page.getByText("应用数据目录")).toBeVisible();
  await expect(page.getByText("新对话默认使用此目录，可在会话中切换。")).toBeVisible();
  await page.getByRole("link", { name: "账号与认证", exact: true }).click();
  await page.getByRole("button", { name: "打开设置向导" }).click();
  await page.getByText("无法打开登录页？", { exact: true }).click();
  await expect(page.getByText("/login")).toBeVisible();
  await expect(page.getByRole("button", { name: "使用现有连接" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goto("/");
  await page.getByRole("button", { name: "新对话" }).click();
  await page.getByText("继续已有会话", { exact: true }).click();
  await expect(page.getByText("resume from e2e")).toBeVisible();
  await chooseTypePath(page);
  await page.getByLabel("工作文件夹").fill(project);
  await page.getByLabel("标题").fill("MVP task");
  await page.getByRole("button", { name: "创建对话" }).click();
  await expect(page.getByRole("banner").getByText("MVP task")).toBeVisible();

  await page.getByRole("button", { name: "工作区工具" }).click();
  await page.getByRole("button", { name: "资源" }).click();
  await page.getByRole("button", { name: "约定" }).click();
  await expect(page.getByRole("complementary", { name: "详情" }).getByRole("button", { name: "AGENTS.md" }).first()).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "技能" }).click();
  await expect(page.getByRole("complementary", { name: "详情" }).getByText("demo")).toBeVisible();
  await expect(page.getByRole("complementary", { name: "详情" }).getByRole("button", { name: "检查更新" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "详情" }).getByText("没有可更新的系统技能。")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("complementary", { name: "详情" }).getByText("用户 · 本地技能")).toBeVisible();
  await page.getByRole("button", { name: "插件" }).click();
  await expect(page.getByRole("complementary", { name: "详情" }).getByText("demo-ext")).toBeVisible();
  await page.getByRole("button", { name: "技能" }).click();
  await expect(page.getByRole("complementary", { name: "详情" }).getByText("没有可更新的系统技能。")).toBeVisible();
  await page.getByRole("complementary", { name: "详情" }).getByRole("button", { name: "文件", exact: true }).click();
  await page.getByRole("button", { name: "资源" }).click();
  await expect(page.getByRole("complementary", { name: "详情" }).getByText("没有可更新的系统技能。")).toBeVisible();
  await page.getByRole("button", { name: "插件" }).click();
  await expect(page.getByRole("complementary", { name: "详情" }).getByText("demo-ext")).toBeVisible();
  await expect(page.getByRole("button", { name: "插件中心" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "详情" }).getByText("推荐安装")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /安装推荐/ })).toHaveCount(0);
  const readPiPackages = () => {
    try {
      const parsed = JSON.parse(readFileSync(path.join(home, ".pi", "agent", "settings.json"), "utf8")) as {
        packages?: string[];
      };
      return parsed.packages ?? [];
    } catch {
      return [] as string[];
    }
  };
  await page.getByRole("button", { name: "插件中心" }).click();
  await expect(page.getByRole("dialog", { name: "插件中心" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "插件中心" }).getByText("pi-web-access")).toBeVisible();
  await page.getByRole("button", { name: "安装 pi-web-access" }).click();
  await expect.poll(readPiPackages).toContain("npm:pi-web-access");
  await expect(page.getByRole("dialog", { name: "插件中心" }).getByText("已安装", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "正在安装…" })).toHaveCount(0);
  await page.getByRole("button", { name: "完成" }).click();
  await expect(page.getByRole("dialog", { name: "插件中心" })).toHaveCount(0);
  await page.getByRole("complementary", { name: "详情" }).getByRole("button", { name: "关闭", exact: true }).click();

  await page.getByRole("button", { name: "上下文用量" }).click();
  await expect(page.getByRole("dialog", { name: "上下文用量" }).getByText(/20 \/ .+ tokens/)).toBeVisible();
  await expect(page.getByText("接近上限时自动压缩")).toBeVisible();
  await expect(page.getByText("出错时自动重试")).toBeVisible();
  await expect(page.getByLabel("压缩时额外交代")).toBeVisible();
});

test("visual workbench at required viewports", async ({ page, browser }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "新对话" }).click();
  await chooseTypePath(page);
  await page.getByLabel("工作文件夹").fill(project);
  await page.getByLabel("标题").fill("Visual task");
  await page.getByRole("button", { name: "创建对话" }).click();
  await expect(page.getByRole("banner").getByText("Visual task")).toBeVisible();

  for (const size of [
    { name: "1440", width: 1440, height: 900 },
    { name: "1280", width: 1280, height: 800 },
    { name: "533", width: 533, height: 600 },
    { name: "375", width: 375, height: 812 },
  ] as const) {
    await page.setViewportSize({ width: size.width, height: size.height });
    for (const theme of ["light", "dark"] as const) {
      const switchTheme = page.getByRole("button", { name: theme === "light" ? "切换到浅色" : "切换到深色", exact: true });
      if (await switchTheme.count()) await switchTheme.click();
      await expect(page.getByLabel("输入消息", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
      const overlaps = await headerOverlapLabels(page);
      await page.screenshot({ animations: "disabled", path: `.qingzhou-test/ui-audit/viewport-${size.name}-${theme}.png`, fullPage: true });
      expect(overlaps, `${size.name} ${theme}`).toEqual([]);
      const tools = [page.locator('label[aria-label="添加图片"]'), page.getByRole("button", { name: "发送", exact: true })];
      for (const tool of tools) {
        expect(await tool.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      );
      expect(overflow).toBe(false);
    }
  }
  const touchContext = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  try {
    const touchPage = await touchContext.newPage();
    await touchPage.goto(page.url());
    await expect(touchPage.getByLabel("输入消息", { exact: true })).toBeVisible();
    await touchPage.screenshot({ animations: "disabled", path: ".qingzhou-test/ui-audit/viewport-375-touch.png", fullPage: true });
    expect(await headerOverlapLabels(touchPage), "375 touch").toEqual([]);
  } finally { await touchContext.close(); }
});

async function headerOverlapLabels(page: import("@playwright/test").Page) {
  return page.getByRole("banner").evaluate((header) => {
    const boxes = [...header.querySelectorAll("button, a")]
      .map((node) => ({ label: node.getAttribute("aria-label") || node.textContent?.trim(), rect: node.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width && rect.height);
    return boxes.flatMap((a, index) => boxes.slice(index + 1).filter((b) =>
      Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left) > 1 && Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top) > 1)
      .map((b) => [a.label, b.label]));
  });
}

async function chooseTypePath(page: import("@playwright/test").Page): Promise<void> {
  await page.getByRole("button", { name: "输入路径" }).click();
}

async function createTask(page: import("@playwright/test").Page, title: string, cwd = project): Promise<void> {
  await page.goto("/");
  await expect(page.getByRole("complementary", { name: "会话" })).toBeVisible();
  const leftoverDialog = page.locator(".dialog-scrim");
  if ((await leftoverDialog.count()) > 0) {
    const dismiss = page.getByRole("button", { name: /^(取消|拒绝)$/ }).first();
    if ((await dismiss.count()) > 0) {
      await dismiss.click();
    } else {
      await page.keyboard.press("Escape");
    }
    await expect(leftoverDialog).toHaveCount(0);
  }
  const list = page.getByRole("complementary", { name: "会话" }).locator("li");
  try {
    await expect.poll(async () => list.count(), { timeout: 2_000 }).toBeGreaterThan(0);
  } catch {
    // A fresh server has no leftover sessions to archive.
  }
  while ((await list.count()) > 0) {
    const count = await list.count();
    const id = await list.first().getAttribute("data-task-id");
    const item = page.getByRole("complementary", { name: "会话", exact: true }).locator(`li[data-task-id="${id}"]`);
    const label = await item.getByRole("button", { name: /^会话操作 / }).getAttribute("aria-label");
    await item.hover();
    await item.getByRole("button", { name: /^会话操作 / }).click();
    const action = item.getByRole("menuitem", { name: /^(归档|隐藏) / });
    const archive = (await action.getAttribute("aria-label"))?.startsWith("归档 ");
    await action.click();
    await expect(list).toHaveCount(count - 1);
    if (archive) await expect(page.getByRole("status").filter({ hasText: `已归档「${label!.replace(/^会话操作 /, "")}」` })).toBeVisible();
  }
  await page.getByRole("button", { name: "新对话" }).click();
  await chooseTypePath(page);
  await page.getByLabel("工作文件夹").fill(cwd);
  await page.getByLabel("标题").fill(title);
  await page.getByRole("button", { name: "创建对话" }).click();
  await expect(page.getByRole("dialog", { name: "新对话", exact: true })).toHaveCount(0);
  await expect(page.getByRole("banner").getByText(title, { exact: true })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "会话", exact: true }).getByRole("button").filter({ hasText: title }).first()).toContainText("就绪");
  await expect(page.getByRole("banner").getByText(title)).toBeVisible();
}

test("stacked user bubbles stay separated and keep their actions outside the bubble", async ({ page, browser }, testInfo) => {
  await createTask(page, "Bubble task");
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });
  for (const text of ["alpha bubble", "beta bubble"]) {
    await expect(page.getByRole("button", { name: "停止" })).toHaveCount(0);
    await expect(page.getByLabel("输入消息")).toBeEnabled();
    await page.getByLabel("输入消息").fill(text);
    await page.getByRole("button", { name: "发送" }).click();
    await expect(page.getByText(`Echo: ${text}`).first()).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "停止" })).toHaveCount(0);
  const boxes = await page.locator("#main-content article").evaluateAll((els) =>
    els.map((el) => {
      const rect = el.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    }),
  );
  expect(boxes.length).toBeGreaterThanOrEqual(2);
  for (let i = 1; i < boxes.length; i += 1) {
    expect(boxes[i]?.top ?? 0).toBeGreaterThanOrEqual((boxes[i - 1]?.bottom ?? 0) - 0.5);
  }

  const message = page.locator(".conversation-user").first();
  const actions = message.locator(".conversation-message-actions");
  const copy = message.getByRole("button", { name: "复制消息" });
  await page.locator(".conversation-assistant").first().hover();
  await expect(actions).toHaveCSS("opacity", "0");
  await message.locator(".conversation-user-bubble").hover();
  await expect(actions).toHaveCSS("opacity", "1");
  await page.locator(".conversation-assistant").first().hover();
  await copy.focus();
  await expect(copy).toBeFocused();
  await expect(actions).toHaveCSS("opacity", "1");
  for (const width of [1280, 533, 375]) {
    await page.setViewportSize({ width, height: 820 });
    const bubble = await message.locator(".conversation-user-bubble").boundingBox();
    const button = await copy.boundingBox();
    expect(bubble?.height).toBeLessThanOrEqual(44);
    expect(button?.height).toBeGreaterThanOrEqual(40);
    expect(button?.width).toBeGreaterThanOrEqual(40);
    expect(button?.y).toBeGreaterThanOrEqual((bubble?.y ?? 0) + (bubble?.height ?? 0) - 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(await headerOverlapLabels(page)).toEqual([]);
    await page.screenshot({ animations: "disabled", path: testInfo.outputPath(`conversation-${width}.png`) });
  }
  const touch = await browser.newContext({ viewport: { width: 375, height: 820 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  try {
    const touchPage = await touch.newPage();
    await touchPage.goto(page.url());
    const touchActions = touchPage.locator(".conversation-user .conversation-message-actions").first();
    await expect(touchActions).toHaveCSS("opacity", "1");
    const size = await touchActions.getByRole("button", { name: "复制消息" }).boundingBox();
    expect(size?.height).toBeGreaterThanOrEqual(40);
  } finally {
    await touch.close();
  }
});

test("HTTP 401 shows a red error instead of failing silently", async ({ page }) => {
  await createTask(page, "Auth 401 task");
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });
  await page.getByLabel("输入消息").fill("FAIL401");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /登录已失效|HTTP 401/ }).first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText("还没有连接 AI")).toHaveCount(0);
});

test("manual reconnect starts Pi again after the agent exits", async ({ page }) => {
  await createTask(page, "Manual Pi recovery");
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });
  await page.getByLabel("输入消息").fill("CRASH");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("button", { name: "重新连接", exact: true })).toBeVisible();
  await page.getByLabel("输入消息").fill("draft kept during recovery");
  await page.getByRole("button", { name: "重新连接", exact: true }).click();
  await expect(page.getByRole("button", { name: "重新连接", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByLabel("输入消息")).toHaveValue("draft kept during recovery");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText("Echo: draft kept during recovery").first()).toBeVisible();
});

test("manual reconnect restores a broken socket without losing the draft", async ({ page }) => {
  let disconnect: (() => void) | undefined;
  await page.routeWebSocket("**/ws", (socket) => {
    socket.connectToServer();
    disconnect = () => socket.close();
  });
  await createTask(page, "Manual socket recovery");
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });
  await page.getByLabel("输入消息").fill("draft kept after disconnect");
  await page.route("**/api/session", (route) => route.fulfill({ status: 503, body: "unavailable" }));
  expect(disconnect).toBeDefined();
  disconnect!();
  await expect(page.getByRole("button", { name: "重新连接", exact: true })).toBeVisible();
  await page.unroute("**/api/session");
  await page.getByRole("button", { name: "重新连接", exact: true }).click();
  await expect(page.getByRole("button", { name: "重新连接", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByLabel("输入消息")).toHaveValue("draft kept after disconnect");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText("Echo: draft kept after disconnect").first()).toBeVisible();
});

test("reload during a run keeps the agent going", async ({ page }) => {
  await createTask(page, "Reload task");
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });
  await page
    .getByLabel("输入消息")
    .fill(`please stream this slowly ${"word ".repeat(80)}`);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("please stream this slowly").first()).toBeVisible();
});

test("copy reply, rename, find, and clone a conversation", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await createTask(page, "Copy rename search");
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });

  await page.getByLabel("输入消息").fill("unique copy phrase 92af");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText("Echo: unique copy phrase 92af").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "停止" })).toHaveCount(0);

  const reply = page.locator(".conversation-assistant").filter({ hasText: "Echo: unique copy phrase 92af" });
  await reply.getByText("Echo: unique copy phrase 92af", { exact: true }).hover();
  const copyReply = reply.getByRole("button", { name: "复制回复" });
  await copyReply.click();
  await expect(copyReply).toHaveText("已复制");
  await expect.poll(async () => page.evaluate(() => navigator.clipboard.readText())).toContain(
    "Echo: unique copy phrase 92af",
  );

  await page.getByRole("banner").getByText("Copy rename search").dblclick();
  await page.getByLabel("会话标题").fill("Renamed search task");
  await page.getByLabel("会话标题").press("Enter");
  await expect(page.getByRole("banner").getByText("Renamed search task")).toBeVisible();
  await expect(page.getByRole("complementary", { name: "会话" }).getByText("Renamed search task")).toBeVisible();

  await page.keyboard.press("ControlOrMeta+f");
  const search = page.getByTestId("conversation-search-input");
  await expect(search).toBeVisible();
  await search.fill("unique copy phrase");
  await expect(page.getByText("1 / 2")).toBeVisible();
  await expect(page.locator(".conversation-search-hit")).toHaveCount(1);
  await page.getByRole("button", { name: "下一个匹配" }).click();
  await expect(page.getByText("2 / 2")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);

  await page.getByRole("button", { name: "工作区工具" }).click();
  await page.getByRole("button", { name: "资源" }).click();
  await page.getByRole("button", { name: "技能" }).click();
  await expect(page.getByRole("complementary", { name: "详情" }).getByRole("button", { name: "检查更新" })).toBeVisible();
  await page.getByRole("banner").getByRole("button", { name: "克隆会话" }).click();
  await expect(page.getByRole("banner").getByText("Renamed search task（副本）", { exact: true })).toBeVisible();
});

test("scrolling up during stream is not yanked back down", async ({ page }) => {
  await createTask(page, "Scroll task");
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });
  await page.setViewportSize({ width: 1280, height: 420 });
  await page
    .getByLabel("输入消息")
    .fill(`please stream this slowly\n${"padding line to force a tall transcript\n".repeat(18)}${"word ".repeat(40)}`);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible({ timeout: 15_000 });
  const main = page.locator("#main-content");
  await expect.poll(async () => main.evaluate((el) => el.scrollHeight > el.clientHeight + 40)).toBe(true);
  await main.evaluate((el) => {
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -140, bubbles: true }));
    el.scrollTop = 0;
  });
  await page.waitForTimeout(700);
  const remaining = await main.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  expect(remaining).toBeGreaterThan(80);
});

test("queue follow-up while running and retry after abort", async ({ page }) => {
  await createTask(page, "Follow abort task");
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });
  await page
    .getByLabel("输入消息")
    .fill(`please stream this slowly ${"word ".repeat(40)}`);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible({ timeout: 15_000 });
  await page.getByLabel("输入消息").fill("streaming draft");
  await expect(page.getByLabel("输入消息")).toBeFocused();
  await page.waitForTimeout(300);
  await expect(page.getByLabel("输入消息")).toHaveValue("streaming draft");
  await expect(page.getByLabel("输入消息")).toBeFocused();
  await page.getByLabel("输入消息").fill("");
  await expect(page.getByRole("banner")).not.toContainText("回车补充");
  await expect(page.getByLabel("输入消息")).toHaveAttribute(
    "placeholder",
      "回车补充，Shift+Enter 排队",
  );
  await expect(page.getByLabel("输入消息")).not.toHaveAttribute(
    "placeholder",
    /正在处理/,
  );
  await page.getByRole("button", { name: "排队" }).click();
  await expect(page.getByRole("button", { name: "排队" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("输入消息")).toHaveAttribute("placeholder", "回车排队，Shift+Enter 补充");
  await page.getByLabel("输入消息").fill("queued next");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByTitle("queued next")).toBeVisible();
  await page.getByRole("button", { name: "编辑队列消息 1" }).click();
  await page.getByRole("textbox", { name: "修改队列消息", exact: true }).fill("queued corrected");
  await page.getByRole("button", { name: "保存队列消息" }).click();
  await expect(page.getByText("Follow-up: queued corrected").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "停止" })).toHaveCount(0);

  await page
    .getByLabel("输入消息")
    .fill(`please stream this slowly retry-me ${"word ".repeat(40)}`);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "停止" }).click();
  await expect(page.getByRole("status").filter({ has: page.getByRole("button", { name: "重试上一条" }) })).toContainText("已停止回复。", { timeout: 15_000 });
  await page.getByRole("button", { name: "重试上一条" }).click();
  await expect(page.getByText(/Echo: please stream this slowly retry-me/).first()).toBeVisible({
    timeout: 20_000,
  });
});

test("select dialog, undo a write, and logout then restore", async ({ page }) => {
  await createTask(page, "Select undo task");
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });

  await page.getByLabel("输入消息").fill("SELECT:alpha|beta");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByTestId("interaction-dialog")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("interaction-dialog").getByRole("button", { name: "alpha" }).click();
  await expect(page.getByText("Selected: alpha").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "停止" })).toHaveCount(0);

  await page.getByLabel("输入消息").fill("INPUT:your name");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByTestId("interaction-dialog")).toBeVisible({ timeout: 15_000 });
  await page.getByPlaceholder("your name").fill("Ada");
  await page.getByRole("button", { name: "确定" }).click();
  await expect(page.getByText("Input: Ada").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "停止" })).toHaveCount(0);

  await page.getByLabel("输入消息").fill("NOTIFY:heads-up");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText("Notified: heads-up").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("interaction-dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "停止" })).toHaveCount(0);

  await page.getByLabel("输入消息").fill("WRITE:README.md:changed-by-e2e");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByRole("button", { name: "撤回这次" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "撤回这次" }).click();
  await expect.poll(() => readFileSync(path.join(project, "README.md"), "utf8")).toBe("e2e");

  const authPath = path.join(home, ".pi", "agent", "auth.json");
  const oauthAuth = JSON.stringify({ github: { type: "oauth" } });
  writeFileSync(authPath, oauthAuth);
  try {
    await page.goto("/settings");
    await page.getByRole("button", { name: "订阅登录", pressed: true }).click();
    await page.getByLabel("服务商").selectOption("github");
    await expect(page.getByRole("button", { name: "退出" }).first()).toBeVisible();
    await page.getByRole("button", { name: "退出" }).first().click();
    await expect(page.getByText("已退出登录。")).toBeVisible();
    await expect(page.getByText("未登录").first()).toBeVisible();
  } finally {
    writeFileSync(authPath, oauthAuth);
  }
  await page.getByRole("button", { name: "刷新状态" }).click();
  await expect(page.getByText("已刷新登录状态。")).toBeVisible();
  await expect(page.getByText("已登录").first()).toBeVisible();
});

async function expectPreviewAboveInput(page: import("@playwright/test").Page): Promise<void> {
  const preview = page.getByLabel(/^已添加 \d+ 张图$/);
  const input = page.getByLabel("输入消息");
  const well = page.locator(".composer-well");
  await expect(preview).toBeVisible();
  const previewBox = await preview.boundingBox();
  const inputBox = await input.boundingBox();
  const wellBox = await well.boundingBox();
  expect(previewBox).toBeTruthy();
  expect(inputBox).toBeTruthy();
  expect(wellBox).toBeTruthy();
  expect(previewBox!.y).toBeGreaterThanOrEqual(wellBox!.y);
  expect(previewBox!.y + previewBox!.height).toBeLessThanOrEqual(inputBox!.y + 2);
  expect(inputBox!.y + inputBox!.height).toBeLessThanOrEqual(wellBox!.y + wellBox!.height);
}

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

test("attached images show a thumbnail that can be removed", async ({ page }) => {
  await createTask(page, "Image preview task");
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });
  await page.getByLabel("添加图片").setInputFiles({
    name: "shot.png",
    mimeType: "image/png",
    buffer: TINY_PNG,
  });
  await expect(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  await expect(page.getByRole("img", { name: "shot.png" })).toHaveCount(1);
  await page.getByRole("button", { name: "查看图片：shot.png" }).press("Enter");
  await expect(page.getByRole("dialog", { name: "shot.png" })).toBeVisible();
  await page.getByRole("button", { name: "关闭图片" }).click();
  await expect(page.getByRole("dialog", { name: "shot.png" })).toHaveCount(0);
  await page.getByLabel("输入消息").fill("see this screenshot");
  await expectPreviewAboveInput(page);
  await page.getByRole("button", { name: "移除 shot.png" }).click();
  await expect(page.getByRole("img", { name: "shot.png" })).toHaveCount(0);
});

test("pasting one image attaches a single preview", async ({ page }) => {
  await createTask(page, "Paste image task");
  await expect(page.getByLabel("输入消息")).toBeEnabled({ timeout: 15_000 });
  await page.getByLabel("输入消息").focus();
  await page.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (char) => char.charCodeAt(0));
    const fromFiles = new File([bytes], "pasted.png", { type: "image/png", lastModified: 1 });
    const fromItems = new File([bytes], "pasted.png", { type: "image/png", lastModified: 1 });
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        files: [fromFiles],
        items: [{ kind: "file", getAsFile: () => fromItems }],
      },
    });
    document.activeElement?.dispatchEvent(event);
  }, TINY_PNG.toString("base64"));
  await expect(page.getByRole("img", { name: "pasted.png" })).toHaveCount(1);
  await page.getByRole("button", { name: "查看图片：pasted.png" }).click();
  await expect(page.getByRole("dialog", { name: "pasted.png" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "pasted.png" })).toHaveCount(0);
  await page.getByLabel("输入消息").fill("pasted above this line");
  await expectPreviewAboveInput(page);
});

test("navigation can be docked and workspace tools stay pinned to the right", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createTask(page, "整理项目文案", toolsProject);
  const sessions = page.getByRole("complementary", { name: "会话", exact: true });
  await sessions.getByRole("button", { name: "取消固定会话列表" }).click();
  const openNav = page.getByRole("button", { name: "打开导航" });
  await expect(sessions).toHaveCount(0);
  await openNav.click();
  await sessions.getByRole("button", { name: "固定会话列表", exact: true }).click();
  await expect(sessions).toBeVisible();

  const composer = page.locator(".composer-well");
  const inputBottom = await composer.evaluate((element) => element.getBoundingClientRect().bottom);
  const toggle = page.getByRole("button", { name: "工作区工具", exact: true });
  await toggle.click();
  const tools = page.getByRole("complementary", { name: "详情", exact: true });
  await tools.getByRole("button", { name: "固定详情", exact: true }).click();
  await tools.getByRole("tree").getByText("README.md", { exact: true }).click();
  await expect(tools.getByText("本周任务是整理首页文案。", { exact: true })).toBeVisible();
  expect(await composer.evaluate((element) => element.getBoundingClientRect().bottom)).toBeCloseTo(inputBottom, 0);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("workspace-tools-1280.png") });
  await tools.getByRole("button", { name: "终端", exact: true }).click();
  await expect(tools.getByLabel("终端")).toBeVisible();
  await page.reload();
  await expect(tools.getByRole("button", { name: "取消固定详情", exact: true })).toBeVisible();
  const timeline = await page.getByRole("main").boundingBox();
  const panel = await tools.boundingBox();
  expect(timeline).toBeTruthy();
  expect(panel).toBeTruthy();
  expect(panel!.x).toBeGreaterThanOrEqual(timeline!.x + timeline!.width - 1);
  expect(panel!.y).toBeLessThanOrEqual(timeline!.y);
  expect(panel!.y + panel!.height).toBeGreaterThanOrEqual(timeline!.y + timeline!.height);
  await toggle.click();
  await expect(tools).toBeHidden();
  await page.reload();
  await expect(toggle).toBeVisible();
  await expect(tools).toBeHidden();
});

test("workspace tools open in a right-hand drawer at the minimum desktop width", async ({ page }, testInfo) => {
  await createTask(page, "核对项目说明", toolsProject);
  await page.setViewportSize({ width: 533, height: 600 });
  const input = page.getByLabel("输入消息", { exact: true });
  const draft = "打开文件前保留这段草稿";
  await input.fill(draft);
  const toggle = page.getByRole("button", { name: "工作区工具", exact: true });
  const drawer = page.getByRole("dialog").filter({ has: page.getByRole("complementary", { name: "详情", exact: true }) });
  await toggle.click();
  await expect(drawer).toHaveAttribute("aria-modal", "true");
  const bounds = await drawer.boundingBox();
  expect(bounds).toBeTruthy();
  expect(bounds!.x).toBeGreaterThan(0);
  expect(bounds!.x + bounds!.width).toBeCloseTo(533, 0);
  expect(bounds!.height).toBeGreaterThan(500);
  await drawer.getByRole("tree").getByText("README.md", { exact: true }).click();
  await expect(drawer.getByText("本周任务是整理首页文案。", { exact: true })).toBeVisible();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("workspace-tools-533.png") });
  await drawer.getByRole("button", { name: "文件", exact: true }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => drawer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect(input).toHaveValue(draft);
  await toggle.press("Enter");
  await drawer.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect(toggle).toBeFocused();
});

test("projects are available from the workspace navigation", async ({ page }) => {
  await page.goto("/board");
  const nav = page.getByRole("complementary", { name: "墨问导航" });
  await expect(page).toHaveTitle("墨问");
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/mowen.svg");
  const logo = nav.getByRole("link", { name: "墨问", exact: true }).locator("img");
  await expect(logo).toBeVisible();
  await expect.poll(() => logo.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(nav.getByRole("link", { name: "项目", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("button", { name: /^(新建|添加)项目$/ })).toBeVisible();
});

test("work titlebar theme and settings stay clickable", async ({ page }) => {
  await page.goto("/board");
  const theme = page.getByRole("button", { name: /切换到(浅色|深色)/ });
  await expect(theme).toBeEnabled();
  const beforeDark = await page.locator("html").evaluate((el) => el.classList.contains("dark"));
  await theme.click();
  await expect
    .poll(async () => page.locator("html").evaluate((el) => el.classList.contains("dark")))
    .toBe(!beforeDark);
  await page.getByRole("link", { name: "设置" }).click();
  await expect(page.getByRole("heading", { name: "设置" })).toBeVisible();
});

test("work mode creates an objective and starts an agent run", async ({ page }) => {
  await page.goto("/board");
  await expect(page.getByRole("link", { name: "项目", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^(新建|添加)项目$/ }).click();
  await page.getByRole("button", { name: "输入路径" }).click();
  await page.getByLabel("项目文件夹").fill(project);
  await page.getByLabel("项目名称").fill("E2E project");
  await page.getByRole("dialog", { name: "启动项目" }).getByRole("button", { name: "启动项目" }).click();
  await expect(page.getByRole("complementary", { name: "墨问导航" }).getByRole("button", { name: "添加项目", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "新建任务" }).click();
  await page.getByLabel("标题").fill("Board e2e job");
  await page.getByLabel("目标说明").fill("echo from work mode");
  await page.getByLabel("验收标准").fill("the run finishes and reports a result");
  await page.getByRole("button", { name: "创建并开始" }).click();
  const working = page.getByRole("region", { name: "进行中" });
  await expect(working.getByText("Board e2e job", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole("button", { name: "查看执行" })).toBeVisible();
  await page.getByRole("link", { name: "对话" }).click();
  const sessions = page.getByRole("complementary", { name: "会话" });
  await expect(sessions.getByText("Board e2e job", { exact: true })).toBeVisible();
  await sessions.getByRole("button", { name: "新对话" }).click();
  await page.getByRole("button", { name: "输入路径" }).click();
  await page.getByLabel("工作文件夹").fill(project);
  await page.getByLabel("标题").fill("Chat after work");
  await page.getByRole("button", { name: "创建对话" }).click();
  await expect(page.getByRole("dialog", { name: "新对话", exact: true })).toBeHidden({ timeout: 20_000 });
  await expect(page.getByRole("banner").getByText("Chat after work")).toBeVisible();
  await expect(sessions.getByText("Board e2e job", { exact: true })).toBeVisible();
  await expect(sessions.locator("li").filter({ hasText: "Board e2e job" }).getByText("需求对话", { exact: true })).toBeVisible();
});
