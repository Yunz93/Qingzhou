import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { queryProjectFiles } from "../../apps/server/src/tasks/file-browser";
import type { ProjectFileEntry } from "@qingzhou/protocol";

it("paginates directory entries and finds files past the last page or six folder levels", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mowen-files-"));
  const folder = "guides";
  const deep = "one/two/three/four/five/six/seven";
  await mkdir(path.join(root, folder));
  await mkdir(path.join(root, deep), { recursive: true });
  await mkdir(path.join(root, "node_modules"));
  await writeFile(path.join(root, "node_modules", "ignore-me"), "");
  await writeFile(path.join(root, deep, "深层.md"), "");
  await writeFile(path.join(root, "README.md"), "");
  for (let i = 0; i < 401; i++) {
    await writeFile(path.join(root, folder, `课-${String(i).padStart(3, "0")}.md`), "");
  }
  const signal = new AbortController().signal;
  const rootPage = await queryProjectFiles(root, { mode: "directory", directory: "" }, signal);
  expect(rootPage.entries.map((entry) => entry.path)).toEqual(["guides", "one", "README.md"]);
  expect(rootPage.next).toBeNull();
  const entries: ProjectFileEntry[] = [];
  let after: string | undefined;
  let pages = 0;
  do {
    const page = await queryProjectFiles(root, { mode: "directory", directory: folder, after }, signal);
    entries.push(...page.entries);
    after = page.next ?? undefined;
    pages++;
  } while (after && pages < 10);
  expect(pages).toBe(5);
  expect(entries).toHaveLength(401);
  expect(new Set(entries.map((entry) => entry.path)).size).toBe(401);
  for (const filename of ["README.md", "guides/课-400.md", `${deep}/深层.md`]) {
    const result = await queryProjectFiles(root, { mode: "search", query: path.basename(filename) }, signal);
    expect(result.entries.map((entry) => entry.path)).toEqual([filename]);
  }
  expect((await queryProjectFiles(root, { mode: "search", query: "ignore-me" }, signal)).entries).toEqual([]);
  expect((await queryProjectFiles(root, { mode: "search", query: "" }, signal)).entries).toHaveLength(8);
  const controller = new AbortController();
  controller.abort();
  await expect(queryProjectFiles(root, { mode: "search", query: "missing" }, controller.signal)).rejects.toThrow();
});
