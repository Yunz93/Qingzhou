import { z } from "zod";

export const projectFileQuerySchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("directory"),
    directory: z.string().max(8192),
    after: z.string().max(1024).optional(),
  }),
  z.object({
    mode: z.literal("search"),
    query: z.string().max(8192),
  }),
]);

export type ProjectFileEntry = { path: string; name: string; kind: "file" | "dir" };
export type ProjectFilePage = { entries: ProjectFileEntry[]; next: string | null };
export type ProjectFileQuery = z.infer<typeof projectFileQuerySchema>;
