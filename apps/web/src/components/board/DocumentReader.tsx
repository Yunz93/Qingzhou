import { AssistantMarkdown } from "../timeline/AssistantMarkdown";

export function DocumentReader({ children, pageTitle }: { children: string; pageTitle?: string }) {
  const firstLine = pageTitle ? /^ {0,3}# (.+)\r?\n/.exec(children) : null;
  const body = firstLine && firstLine[1]?.trim() === pageTitle ? children.slice(firstLine[0].length) : children;
  return <article className="workflow-document-reader"><AssistantMarkdown text={body.trim() ? body : children} /></article>;
}
