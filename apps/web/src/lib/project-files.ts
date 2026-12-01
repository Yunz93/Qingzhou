import type { ProjectFilePage, ProjectFileQuery } from "@qingzhou/protocol";

export async function readProjectFiles(taskId: string, query: ProjectFileQuery, signal: AbortSignal): Promise<ProjectFilePage> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, value);
  }
  const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/files?${params}`, { signal });
  if (!response.ok) throw new Error("读取文件列表失败");
  return response.json();
}
