import { expect, test } from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";

test("file discovery pages folders and keeps mention searches idle until the query changes", async ({ page }) => {
  const fixtures = path.resolve(".qingzhou-test/e2e-project");
  await mkdir(fixtures, { recursive: true });
  const project = await mkdtemp(path.join(fixtures, "paged-files-"));
  const chapters = path.join(project, "chapters");
  await mkdir(chapters);
  await writeFile(path.join(project, "README.md"), "根目录说明");
  for (let i = 0; i < 400; i++) {
    await writeFile(path.join(chapters, `section-${String(i).padStart(3, "0")}.md`), `章节内容 ${i}`);
  }

  const searches: string[] = [];
  const directoryPages: string[] = [];
  let legacyRequests = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!/^\/api\/tasks\/[^/]+\/files$/.test(url.pathname)) return;
    if (url.searchParams.get("mode") === "search") searches.push(url.searchParams.get("query")!);
    if (url.searchParams.get("mode") === "directory") directoryPages.push(url.searchParams.get("directory")!);
  });
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (JSON.parse(String(payload)).type === "files.tree") legacyRequests++;
    });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await page.getByRole("button", { name: "新对话", exact: true }).first().click();
  await page.getByRole("button", { name: "输入路径", exact: true }).click();
  await page.getByLabel("工作文件夹").fill(project);
  await page.getByLabel("标题", { exact: true }).fill("项目文件分页");
  await page.getByRole("button", { name: "创建对话", exact: true }).click();
  await expect(page.getByRole("banner")).toContainText(path.basename(project));
  const composer = page.getByLabel("输入消息", { exact: true });
  await expect(composer).toBeEnabled();
  const menu = page.getByRole("listbox", { name: "文件" });
  await composer.fill("@README");
  await expect(menu.getByRole("option", { name: "README.md", exact: true })).toBeVisible();
  await page.waitForTimeout(650);
  await composer.press("Escape");
  await expect(menu).toBeHidden();
  await page.waitForTimeout(650);
  await composer.blur();
  await page.waitForTimeout(650);
  expect(searches).toEqual(["README"]);

  await composer.fill("@section-399");
  await menu.getByRole("option", { name: /section-399.md/ }).click();
  await expect(composer).toHaveValue("@chapters/section-399.md ");
  expect(searches).toEqual(["README", "section-399"]);
  expect(directoryPages).toEqual([]);

  await page.getByRole("button", { name: "工作区工具", exact: true }).click();
  const tree = page.getByRole("tree");
  await tree.getByText("README.md", { exact: true }).click();
  await expect(page.getByText("根目录说明", { exact: true })).toBeVisible();
  expect(directoryPages).toEqual([""]);
  await tree.getByText("chapters", { exact: true }).click();
  await expect(tree.getByText("section-099.md", { exact: true })).toBeVisible();
  await expect(tree.getByText("section-100.md", { exact: true })).toHaveCount(0);
  for (const last of [199, 299, 399]) {
    await tree.getByRole("button", { name: "加载更多" }).click();
    await expect(tree.getByText(`section-${last}.md`, { exact: true })).toBeVisible();
  }
  await expect(tree.getByRole("button", { name: "加载更多" })).toHaveCount(0);
  await tree.getByText("section-399.md", { exact: true }).click();
  await expect(page.getByText("章节内容 399", { exact: true })).toBeVisible();
  expect(directoryPages).toEqual(["", "chapters", "chapters", "chapters", "chapters"]);
  expect(legacyRequests).toBe(0);
  await rm(chapters, { recursive: true });
});
