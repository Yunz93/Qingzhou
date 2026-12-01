import { ChevronRight, Folder } from "lucide-react";
import { useEffect, useState } from "react";
import type { ProjectFileEntry } from "@qingzhou/protocol";
import { fileKindBadge, type GitFileMark } from "../../lib/inspector-files";
import { readProjectFiles } from "../../lib/project-files";

type Props = {
  taskId: string;
  directory?: string;
  expanded: ReadonlySet<string>;
  selectedPath?: string | null;
  gitMarks?: ReadonlyMap<string, GitFileMark>;
  onToggleDir: (path: string) => void;
  onOpenFile: (path: string) => void;
  depth?: number;
};

const toneClass: Record<GitFileMark["tone"], string> = {
  accent: "text-accent",
  warn: "text-warn",
  danger: "text-danger",
};

export function FileTree({
  taskId,
  directory = "",
  expanded,
  selectedPath,
  gitMarks,
  onToggleDir,
  onOpenFile,
  depth = 0,
}: Props) {
  const [nodes, setNodes] = useState<ProjectFileEntry[]>([]);
  const [after, setAfter] = useState<string>();
  const [next, setNext] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    const controller = new AbortController();
    setStatus("loading");
    readProjectFiles(taskId, { mode: "directory", directory, after }, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        setNodes((current) => after ? [...current, ...page.entries] : page.entries);
        setNext(page.next);
        setStatus("ready");
      })
      .catch(() => { if (!controller.signal.aborted) setStatus("error"); });
    return () => controller.abort();
  }, [taskId, directory, after, attempt]);

  return (
    <ul className={depth === 0 ? "py-1 text-[12px]" : undefined} role={depth === 0 ? "tree" : "group"}>
      {nodes.map((node) => {
        const open = node.kind === "dir" && expanded.has(node.path);
        const selected = node.kind === "file" && selectedPath === node.path;
        const mark = node.kind === "file" ? gitMarks?.get(node.path) : undefined;
        const badge = node.kind === "file" ? fileKindBadge(node.name) : null;
        return (
          <li key={node.path} role="treeitem" aria-expanded={node.kind === "dir" ? open : undefined}>
            <button
              type="button"
              className={`pressable flex h-7 w-full items-center gap-1.5 rounded-md pr-1.5 text-left ${
                selected ? "bg-fill-strong text-ink" : "hover-fill text-ink"
              }`}
              style={{ paddingLeft: 8 + depth * 12 }}
              onClick={() => (node.kind === "dir" ? onToggleDir(node.path) : onOpenFile(node.path))}
            >
              {node.kind === "dir" ? (
                <Folder size={14} className="shrink-0 text-mute" />
              ) : (
                <span
                  className={`inline-flex h-4 w-5 shrink-0 items-center justify-center rounded-[3px] font-mono text-[8px] leading-none ${badge?.className ?? ""}`}
                >
                  {badge?.label}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
              {mark ? (
                <span className={`w-3 shrink-0 text-center font-mono text-[11px] ${toneClass[mark.tone]}`}>
                  {mark.letter}
                </span>
              ) : null}
              {node.kind === "dir" ? (
                <ChevronRight
                  size={12}
                  className={`shrink-0 text-mute transition-transform ${open ? "rotate-90" : ""}`}
                  aria-hidden
                />
              ) : null}
            </button>
            {node.kind === "dir" && open ? (
              <FileTree
                taskId={taskId}
                directory={node.path}
                expanded={expanded}
                selectedPath={selectedPath}
                gitMarks={gitMarks}
                onToggleDir={onToggleDir}
                onOpenFile={onOpenFile}
                depth={depth + 1}
              />
            ) : null}
          </li>
        );
      })}
      {status === "loading" ? <li className="p-2 text-mute" role="status">正在读取…</li> : null}
      {status === "error" ? (
        <li><button className="pressable p-2 text-accent" onClick={() => setAttempt((value) => value + 1)}>读取失败，重试</button></li>
      ) : null}
      {status === "ready" && !nodes.length ? <li className="p-2 text-mute">空文件夹</li> : null}
      {status === "ready" && next ? (
        <li><button className="pressable p-2 text-accent" onClick={() => setAfter(next)}>加载更多</button></li>
      ) : null}
    </ul>
  );
}
