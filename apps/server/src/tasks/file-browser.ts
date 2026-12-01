import type { Dirent } from "node:fs";
import { opendir, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { FilePreviewPayload, ProjectFileEntry, ProjectFilePage, ProjectFileQuery } from "@qingzhou/protocol";
import { PathPolicyError, resolveAllowedPath } from "../security/path-policy.js";

export type FileEntry = ProjectFileEntry;

export const LEGACY_FILE_TREE_LIMIT = 400;
const DIRECTORY_PAGE_SIZE = 100;
const MENTION_LIMIT = 8;
const MAX_PREVIEW_BYTES = 200_000;
const MAX_MEDIA_PREVIEW_BYTES = 2_500_000;

const IGNORED_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  ".svn",
  ".hg",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".parcel-cache",
  "__pycache__",
  "venv",
  ".venv",
  "target",
  ".mypi-test",
  "vendor",
  "bower_components",
  ".DS_Store",
]);

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
};

const AUDIO_MIME: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
};

const VIDEO_MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
  ".ogv": "video/ogg",
};

function visibleEntry(name: string): boolean {
  return !name.startsWith(".") && !IGNORED_DIR_NAMES.has(name);
}

function fileEntry(directory: string, child: Dirent): FileEntry {
  return {
    name: child.name,
    path: directory ? directory + "/" + child.name : child.name,
    kind: child.isDirectory() ? "dir" : "file",
  };
}

async function* projectEntries(root: string, signal?: AbortSignal): AsyncGenerator<FileEntry> {
  const pending = [""];
  for (let i = 0; i < pending.length; i++) {
    signal?.throwIfAborted();
    const directory = pending[i]!;
    try {
      const children = await opendir(path.join(root, directory));
      for await (const child of children) {
        signal?.throwIfAborted();
        if (!visibleEntry(child.name)) continue;
        const entry = fileEntry(directory, child);
        if (entry.kind === "dir") pending.push(entry.path);
        yield entry;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (directory && ["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(code)) continue;
      throw error;
    }
  }
}

export async function listProjectFiles(root: string, limit = LEGACY_FILE_TREE_LIMIT): Promise<FileEntry[]> {
  const entries: FileEntry[] = [];
  for await (const entry of projectEntries(root)) {
    entries.push(entry);
    if (entries.length >= limit) break;
  }
  return entries;
}

function entryKey(entry: FileEntry): string {
  return (entry.kind === "dir" ? "0:" : "1:") + entry.name;
}

async function directoryEntries(absolute: string, directory: string): Promise<FileEntry[]> {
  const children = await readdir(absolute, { withFileTypes: true });
  return children
    .filter((child) => visibleEntry(child.name))
    .map((child) => fileEntry(directory, child))
    .sort((a, b) => {
      const left = entryKey(a);
      const right = entryKey(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });
}

/** List just the expanded folder, or search from the root without filling the UI with every file. */
export async function queryProjectFiles(root: string, request: ProjectFileQuery, signal: AbortSignal): Promise<ProjectFilePage> {
  if (request.mode === "directory") {
    const directory = request.directory;
    if ((path.sep === "\\" && directory.includes("\\")) ||
        (directory && directory.split("/").some((part) => !part || part.startsWith(".") || IGNORED_DIR_NAMES.has(part)))) {
      throw new PathPolicyError("无效的文件夹路径", 400);
    }
    const absolute = await resolveAllowedPath(directory || ".", root, [root]);
    const entries = await directoryEntries(absolute, directory);
    const after = request.after ?? "";
    const start = entries.findIndex((entry) => entryKey(entry) > after);
    if (start < 0) return { entries: [], next: null };
    const page = entries.slice(start, start + DIRECTORY_PAGE_SIZE);
    return { entries: page, next: start + page.length < entries.length ? entryKey(page[page.length - 1]!) : null };
  }

  const needle = request.query.replaceAll("\\", "/").toLowerCase();
  const matches: FileEntry[] = [];
  for await (const entry of projectEntries(root, signal)) {
    if (entry.kind === "file" && entry.path.toLowerCase().includes(needle)) {
      matches.push(entry);
      if (matches.length === MENTION_LIMIT) break;
    }
  }
  return { entries: matches, next: null };
}

export function mediaKindForPath(filePath: string): "image" | "audio" | "video" | null {
  const ext = path.extname(filePath).toLowerCase();
  if (IMAGE_MIME[ext]) return "image";
  if (AUDIO_MIME[ext]) return "audio";
  if (VIDEO_MIME[ext]) return "video";
  return null;
}

export function mimeTypeForPath(filePath: string): string | undefined {
  const ext = path.extname(filePath).toLowerCase();
  return IMAGE_MIME[ext] ?? AUDIO_MIME[ext] ?? VIDEO_MIME[ext];
}

function toDataUrl(mimeType: string, buffer: Buffer, ext: string): string {
  if (ext === ".svg") {
    const text = buffer.toString("utf8");
    return `data:${mimeType};charset=utf-8,${encodeURIComponent(text)}`;
  }
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}

export async function previewProjectFile(
  relativePath: string,
  cwd: string,
  allowedRoots: string[],
): Promise<FilePreviewPayload> {
  const resolved = await resolveAllowedPath(relativePath, cwd, allowedRoots);
  const buffer = await readFile(resolved);
  const ext = path.extname(relativePath).toLowerCase();
  const mediaKind = mediaKindForPath(relativePath);
  const mimeType = mimeTypeForPath(relativePath);

  if (mediaKind && mimeType) {
    if (buffer.byteLength > MAX_MEDIA_PREVIEW_BYTES) {
      return {
        path: relativePath,
        kind: "binary",
        content: `文件过大（${Math.ceil(buffer.byteLength / 1024)} KB），无法在应用内预览。`,
        truncated: true,
        language: ext.slice(1) || undefined,
        mimeType,
      };
    }
    return {
      path: relativePath,
      kind: mediaKind,
      content: "",
      truncated: false,
      language: ext.slice(1) || undefined,
      mimeType,
      dataUrl: toDataUrl(mimeType, buffer, ext),
    };
  }

  // Heuristic: high NUL ratio ⇒ binary, not text.
  const sample = buffer.subarray(0, Math.min(buffer.byteLength, 8_192));
  let nul = 0;
  for (const byte of sample) if (byte === 0) nul += 1;
  if (sample.byteLength > 0 && nul / sample.byteLength > 0.02) {
    return {
      path: relativePath,
      kind: "binary",
      content: "这个文件是二进制内容，暂不支持预览。",
      truncated: false,
      language: ext.slice(1) || undefined,
    };
  }

  return {
    path: relativePath,
    kind: "text",
    content: buffer.subarray(0, MAX_PREVIEW_BYTES).toString("utf8"),
    truncated: buffer.byteLength > MAX_PREVIEW_BYTES,
    language: ext.slice(1) || undefined,
  };
}
