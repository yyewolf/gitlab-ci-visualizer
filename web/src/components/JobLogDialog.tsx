import { useEffect, useLayoutEffect, useRef, useState } from "react";
import HighlightedLog from "./HighlightedLog";
import PopupWindow from "./PopupWindow";

export interface LogState {
  title: string;
  filename: string;
  text?: string;
  ansi?: string;
  truncated?: boolean;
  error?: string;
  url?: string;
}

export default function JobLogDialog({ log, open, layer, offset, onActivate, onMinimize, onClose, onSave }: {
  log: LogState;
  open: boolean;
  layer: number;
  offset: number;
  onActivate: () => void;
  onMinimize: () => void;
  onClose: () => void;
  onSave?: (filename: string, text: string) => Promise<boolean>;
}) {
  const text = useRef<HTMLPreElement>(null);
  const scroll = useRef({ top: 0, left: 0 });
  const [message, setMessage] = useState("");

  useEffect(() => {
    setMessage("");
  }, [open]);

  useLayoutEffect(() => {
    if (open && text.current) text.current.scrollTo(scroll.current);
  }, [open, log.text]);

  async function copy() {
    if (!log?.text) return;
    try {
      await navigator.clipboard.writeText(log.text);
      setMessage("Copied");
    } catch {
      const selection = window.getSelection();
      if (text.current && selection) {
        const range = document.createRange();
        range.selectNodeContents(text.current);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      setMessage("Log selected. Use your browser’s Copy command.");
    }
  }

  async function save() {
    if (log?.text === undefined) return;
    try {
      if (onSave) {
        if (await onSave(log.filename, log.text)) setMessage("Saved");
      } else {
        const url = URL.createObjectURL(new Blob([log.text], { type: "text/plain" }));
        const download = document.createElement("a");
        download.href = url;
        download.download = log.filename;
        download.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  const button = "rounded bg-zinc-800 px-3 py-1.5 text-xs hover:bg-zinc-700 disabled:opacity-50";
  return (
    <PopupWindow
      open={open}
      modal={false}
      title={`Job log: ${log.title}`}
      width={1056}
      height={640}
      layer={layer}
      initialOffset={offset}
      onActivate={onActivate}
      onEscape={onMinimize}
      onClose={onClose}
      actions={<>
        <button className={button} disabled={!log?.text} onClick={() => void copy()}>Copy log</button>
        <button className={button} disabled={log?.text === undefined} onClick={() => void save()}>Save log</button>
        <button className={button} onClick={onMinimize}>Minimize</button>
      </>}
    >
      {log?.error ? <p role="alert" className="text-sm text-red-400">{log.error}</p> : log?.text === undefined ? (
        <p role="status" className="text-sm text-zinc-400">Loading job log…</p>
      ) : (
        <pre
          ref={text}
          tabIndex={0}
          aria-label="Job log text"
          onScroll={(event) => {
            if (open) scroll.current = { top: event.currentTarget.scrollTop, left: event.currentTarget.scrollLeft };
          }}
          className="min-h-0 flex-1 overflow-auto rounded bg-zinc-950 p-3 font-mono text-xs"
        >
          <HighlightedLog text={log.text} ansi={log.ansi} />
        </pre>
      )}
      {log?.truncated && <p className="text-xs text-amber-400">Showing the first 8 MiB. Open the job in GitLab for the full log.</p>}
      <div className="mt-2 flex gap-4 text-xs">
        {log?.url && <a href={log.url} target="_blank" rel="noreferrer" className="text-sky-400 hover:underline">Open job in GitLab ↗</a>}
        <span role="status" className="text-zinc-400">{message}</span>
      </div>
    </PopupWindow>
  );
}
