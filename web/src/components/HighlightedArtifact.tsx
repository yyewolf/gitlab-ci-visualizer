import { useMemo, type ReactNode } from "react";
import { common, createLowlight } from "lowlight";
import "./artifactHighlight.css";

const highlighter = createLowlight(common);
const languages: Record<string, string> = {
  yaml: "yaml", yml: "yaml", json: "json", jsonl: "json",
  html: "xml", htm: "xml", xml: "xml", svg: "xml",
  ini: "ini", cfg: "ini", toml: "ini", properties: "ini",
  md: "markdown", sql: "sql", diff: "diff", patch: "diff",
};

type HighlightNode = ReturnType<typeof highlighter.highlight>["children"][number];

function renderToken(node: HighlightNode, index: number): ReactNode {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return null;
  const classes = node.properties.className;
  return <span key={index} className={Array.isArray(classes) ? classes.join(" ") : undefined}>{node.children.map(renderToken)}</span>;
}

export default function HighlightedArtifact({ filename, text }: { filename: string; text: string }) {
  const language = languages[filename.toLowerCase().split(".").pop() ?? ""];
  return useMemo(() => {
    if (!language || text.length > 128000) return text;
    try {
      return <code className="artifact-highlight">{highlighter.highlight(language, text).children.map(renderToken)}</code>;
    } catch {
      return text;
    }
  }, [language, text]);
}
