import { useEffect, useState } from "react";
import PopupWindow from "./PopupWindow";

interface SourceListing {
  directory: string;
  parent?: string;
  entries: { name: string; path: string; is_directory: boolean }[];
}

const navButton = "rounded border border-zinc-700 px-2 py-1 hover:bg-zinc-800 disabled:opacity-50";

export default function SourceFilePicker({ busy, error, onOpen, onClose }: {
  busy: boolean;
  error: string;
  onOpen: (path: string) => Promise<void>;
  onClose: () => void;
}) {
  const [location, setLocation] = useState<{ directory?: string }>({});
  const [listing, setListing] = useState<SourceListing>();
  const [browsing, setBrowsing] = useState(true);
  const [browseError, setBrowseError] = useState("");
  const [filePath, setFilePath] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function browse() {
      setBrowsing(true);
      setBrowseError("");
      try {
        const response = await fetch("/api/source/browse", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(location),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error((await response.text()).trim());
        const result: SourceListing = await response.json();
        if (!controller.signal.aborted) setListing(result);
      } catch (error) {
        if (!controller.signal.aborted) setBrowseError(error instanceof Error ? error.message : String(error));
      } finally {
        if (!controller.signal.aborted) setBrowsing(false);
      }
    }
    void browse();
    return () => controller.abort();
  }, [location]);

  const navigationDisabled = busy || browsing;
  return (
    <PopupWindow title="Load CI file" width={620} height={460} onClose={onClose}>
      <form
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto text-xs"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && filePath.trim()) void onOpen(filePath.trim());
        }}
      >
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button type="button" className={navButton} disabled={navigationDisabled || !listing?.parent}
            onClick={() => setLocation({ directory: listing?.parent })}>↑ Up</button>
          <button type="button" className={navButton} disabled={navigationDisabled}
            onClick={() => setLocation({ directory: "~/" })}>Home</button>
          <p className="min-w-0 flex-1 truncate font-mono text-zinc-400" title={listing?.directory}>{listing?.directory}</p>
        </div>
        <ul aria-label="Folders and YAML files" aria-busy={browsing} className="min-h-20 flex-1 overflow-auto rounded border border-zinc-700 bg-zinc-950 p-1">
          {listing?.entries.map((entry) => (
            <li key={entry.path}>
              <button
                type="button"
                disabled={navigationDisabled}
                aria-pressed={entry.is_directory ? undefined : filePath === entry.path}
                className="block w-full break-all rounded px-2 py-1.5 text-left hover:bg-zinc-800 aria-pressed:bg-sky-950 aria-pressed:text-sky-200"
                onClick={() => entry.is_directory ? setLocation({ directory: entry.path }) : setFilePath(entry.path)}
              >
                {entry.name}{entry.is_directory ? "/" : ""}
              </button>
            </li>
          ))}
          {browsing && <li role="status" className="px-2 py-1.5 text-zinc-400">Loading folder…</li>}
          {!browsing && listing?.entries.length === 0 && <li className="px-2 py-1.5 text-zinc-400">No folders or YAML files here.</li>}
        </ul>
        {browseError && <p role="alert" className="shrink-0 break-words text-red-400">{browseError}</p>}
        <label className="block shrink-0">
          <span className="mb-1 block text-zinc-300">Local YAML path</span>
          <input
            className="w-full rounded border border-zinc-700 bg-zinc-800 px-2 py-1.5 font-mono text-zinc-200"
            value={filePath}
            onChange={(event) => setFilePath(event.target.value)}
            placeholder="~/dev/project/.gitlab-ci.yml"
            disabled={busy}
            required
          />
        </label>
        <p className="shrink-0 text-zinc-400">Select a YAML file, or enter an absolute path or a path starting with ~/.</p>
        <button type="submit" className="shrink-0 self-start rounded bg-blue-600 px-3 py-1.5 font-medium disabled:opacity-50"
          disabled={busy || !filePath.trim()}>{busy ? "Loading…" : "Open project"}</button>
        {error && <p role="alert" className="shrink-0 break-words text-red-400">{error}</p>}
      </form>
    </PopupWindow>
  );
}
