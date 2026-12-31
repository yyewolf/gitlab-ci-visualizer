import { useMemo, type ReactNode } from "react";

const colors = [
  "#a1a1aa", "#fca5a5", "#86efac", "#fde68a",
  "#93c5fd", "#f0abfc", "#67e8f9", "#f4f4f5",
];

function renderANSI(ansi: string, plain: string): ReactNode {
  let color: string | undefined;
  let bold = false;
  let offset = 0;
  const parts: ReactNode[] = [];
  const append = (until: number) => {
    if (until <= offset) return;
    const text = ansi.slice(offset, until);
    parts.push(color || bold
      ? <span key={offset} style={{ color, fontWeight: bold ? "bold" : undefined }}>{text}</span>
      : text);
  };
  for (const match of ansi.matchAll(/\x1b\[([0-9;]*)m/g)) {
    if (parts.length >= 4000) return plain;
    append(match.index!);
    offset = match.index! + match[0].length;
    const codes = match[1].split(";").map(Number);
    for (let index = 0; index < codes.length; index++) {
      const code = codes[index];
      if (code === 0) {
        color = undefined;
        bold = false;
      } else if (code === 1) bold = true;
      else if (code === 22) bold = false;
      else if (code === 39) color = undefined;
      else if (code >= 30 && code <= 37) color = colors[code - 30];
      else if (code >= 90 && code <= 97) color = colors[code - 90];
      else if (code === 38 || code === 48 || code === 58) {
        index += codes[index + 1] === 2 ? 4 : codes[index + 1] === 5 ? 2 : 0;
      }
    }
  }
  append(ansi.length);
  return parts;
}

export default function HighlightedLog({ text, ansi }: { text: string; ansi?: string }) {
  return useMemo(() => {
    if (text.length > 160000) return text;
    if (ansi && ansi.length <= 160000) return renderANSI(ansi, text);

    const lines = text.split(/(?<=\n)/);
    if (lines.length > 4000) return text;
    return lines.map((line, index) => {
      const color = /^\s*\$ /.test(line) ? "text-sky-300"
        : /\b(?:error|fatal|failed)\b/i.test(line) ? "text-red-300"
        : /\bwarn(?:ing)?\b/i.test(line) ? "text-amber-300" : "";
      return color ? <span key={index} className={color}>{line}</span> : line;
    });
  }, [ansi, text]);
}
