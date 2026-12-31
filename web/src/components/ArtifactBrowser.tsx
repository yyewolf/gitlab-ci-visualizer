import { lazy, Suspense, useEffect, useState } from "react";
import type { ArtifactEntry, JobTrace } from "../types";
import PopupWindow from "./PopupWindow";

const HighlightedArtifact = lazy(() => import("./HighlightedArtifact"));

export interface ArtifactJob {
  jobName: string;
  projectId: number;
  jobId: number;
  archiveName: string;
  webUrl?: string;
}

interface Props {
  job: ArtifactJob;
  request: <Result>(operation: "artifacts" | "artifact-preview", payload: object) => Promise<Result>;
  onClose: () => void;
  onSave?: (payload: object, filename: string) => Promise<boolean>;
}

const button = "rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-700 disabled:opacity-50";
const previewable = /\.(txt|text|log|ya?ml|jsonl?|xml|html?|csv|tsv|md|toml|ini|cfg|conf|properties|svg|sql|diff|patch)$/i;

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export default function ArtifactBrowser({ job, request, onClose, onSave }: Props) {
  const [directory, setDirectory] = useState("");
  const [page, setPage] = useState(1);
  const [entries, setEntries] = useState<ArtifactEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [selected, setSelected] = useState<ArtifactEntry | null>(null);
  const [preview, setPreview] = useState<JobTrace | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");

  useEffect(() => {
    let current = true;
    setListLoading(true);
    setListError("");
    setEntries([]);
    setHasMore(false);
    request<{ entries: ArtifactEntry[]; has_more: boolean }>("artifacts", {
      project_id: job.projectId, job_id: job.jobId, path: directory, page,
    }).then((listing) => {
      if (!current) return;
      setEntries(listing.entries);
      setHasMore(listing.has_more);
    }).catch((error) => {
      if (current) setListError(error instanceof Error ? error.message : String(error));
    }).finally(() => { if (current) setListLoading(false); });
    return () => { current = false; };
  }, [directory, page, job.projectId, job.jobId, request]);

  useEffect(() => {
    let current = true;
    setPreview(null);
    setPreviewError("");
    if (!selected || !previewable.test(selected.name)) return;
    request<JobTrace>("artifact-preview", { project_id: job.projectId, job_id: job.jobId, path: selected.path })
      .then((view) => { if (current) setPreview(view); })
      .catch((error) => { if (current) setPreviewError(error instanceof Error ? error.message : String(error)); });
    return () => { current = false; };
  }, [selected, job.projectId, job.jobId, request]);

  function openDirectory(path: string) {
    setSelected(null);
    setDirectory(path.replace(/\/+$/, ""));
    setPage(1);
  }

  function download(file: ArtifactEntry | null) {
    const payload = { project_id: job.projectId, job_id: job.jobId, path: file?.path ?? "" };
    const filename = file?.name || job.archiveName;
    const title = file ? "Download file" : "Download ZIP";
    if (!onSave) {
      const query = new URLSearchParams({ project_id: String(payload.project_id), job_id: String(payload.job_id), path: payload.path });
      return <a className={button} href={`/api/runs/artifact-download?${query}`} download={filename}>{title}</a>;
    }
    return (
      <button className={button} disabled={saving} onClick={async () => {
        setSaving(true);
        setSaveMessage("");
        try {
          if (await onSave(payload, filename)) setSaveMessage("Saved");
        } catch (error) {
          setSaveMessage(error instanceof Error ? error.message : String(error));
        } finally {
          setSaving(false);
        }
      }}>{title}</button>
    );
  }

  return (
    <PopupWindow title={`Artifacts: ${job.jobName}`} width={1184} height={640} onClose={onClose} actions={<>
        {job.webUrl && <a className="text-xs text-sky-400 hover:underline" href={job.webUrl} target="_blank" rel="noreferrer">Open job in GitLab ↗</a>}
        {download(null)}
      </>}>
      <div className="grid min-h-0 flex-1 auto-rows-[minmax(0,1fr)] grid-cols-[repeat(auto-fit,minmax(min(18rem,100%),1fr))] overflow-hidden rounded border border-zinc-800">
        <div className="min-h-0 overflow-auto border border-zinc-800 p-3 text-xs">
          <nav aria-label="Artifact directory" className="mb-3 flex flex-wrap items-center gap-1 break-all text-sky-300">
            <button className="underline" onClick={() => openDirectory("")}>Root</button>
            {directory && directory.split("/").map((part, index, parts) => (
              <span key={index}> / <button className="underline" onClick={() => openDirectory(parts.slice(0, index + 1).join("/"))}>{part}</button></span>
            ))}
          </nav>
          {listLoading ? <p role="status">Loading files…</p> : listError ? <p role="alert" className="text-amber-400">{listError}. Use GitLab or download the ZIP if directory browsing is unavailable.</p>
          : entries.length === 0 ? <p className="text-zinc-400">This directory is empty.</p> : (
            <ul aria-label="Artifacts" className="space-y-1">
              {entries.map((entry) => (
                <li key={entry.path}>
                  <button
                    className={`flex w-full items-center gap-2 rounded p-1 text-left hover:bg-zinc-800 ${selected?.path === entry.path ? "bg-zinc-800 text-sky-300" : ""}`}
                    onClick={() => entry.type === "directory" ? openDirectory(entry.path) : setSelected(entry)}
                  >
                    <span aria-hidden="true" className="shrink-0 text-zinc-400">{entry.type === "directory" ? "▸" : "·"}</span>
                    <span className="mr-auto break-all font-mono">{entry.name}</span>
                    {entry.type === "file" && <span className="shrink-0 text-zinc-500">{sizeLabel(entry.size)}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {(page > 1 || hasMore) && (
            <div className="mt-3 flex items-center gap-2">
              <button className={button} disabled={listLoading || page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <span>Page {page}</span>
              <button className={button} disabled={listLoading || !hasMore} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          )}
        </div>
        <div className="min-h-0 min-w-0 overflow-auto p-3 text-xs">
          {!selected ? <p className="text-zinc-400">Select a file to preview or download it.</p> : (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <h3 className="mr-auto min-w-0 break-all font-mono">{selected.path}</h3>
                {download(selected)}
              </div>
              {!previewable.test(selected.name) ? <p className="text-zinc-400">No text preview for this file type.</p>
              : previewError ? <p role="alert" className="text-amber-400">{previewError}</p>
              : !preview ? <p role="status">Loading preview…</p>
              : (
                <>
                  <pre aria-label="Artifact text preview" className="overflow-auto rounded bg-zinc-950 p-3 font-mono text-zinc-200">
                    <Suspense fallback={preview.text}><HighlightedArtifact filename={selected.name} text={preview.text} /></Suspense>
                  </pre>
                  {preview.truncated && <p className="mt-2 text-amber-400">Showing the first 1 MiB. Download the file for the rest.</p>}
                </>
              )}
            </>
          )}
        </div>
      </div>
      {saveMessage && <p role="status" className="mt-2 break-words text-xs text-zinc-300">{saveMessage}</p>}
    </PopupWindow>
  );
}
