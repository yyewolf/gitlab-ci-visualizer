import { useEffect, useRef, useState } from "react";
import type { Pipeline, PipelineRun, ProjectSource } from "../types";

export type RunRequest = {
  <Result>(operation: "branches" | "list" | "graph", payload: object): Promise<Result>;
};

const runKey = (run: PipelineRun) => `${run.project_id}:${run.id}`;
const sourceName = (run: PipelineRun) => run.source === "merge_request_event" ? "Merge request" : run.source || "Pipeline";

function RunTime({ value }: { value?: string | null }) {
  if (!value || value.startsWith("0001-01-01") || Number.isNaN(Date.parse(value))) return "Not reported";
  return <time dateTime={value}>{new Date(value).toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short",
  })}</time>;
}

function formatDuration(value?: number | null) {
  if (value == null || !Number.isFinite(value) || value < 0) return "Not reported";
  const seconds = Math.round(value * 1000) / 1000;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainder = (seconds - hours * 3600 - minutes * 60).toLocaleString(undefined, { maximumFractionDigits: 3 });
  return `${hours ? `${hours} h ` : ""}${hours || minutes ? `${minutes} min ` : ""}${remainder} s`;
}

type RunTarget = { pipeline_id: number; project_id?: number };
type RunFilter = { branch: string } | { recent: true };
type Branches = NonNullable<ProjectSource["branches"]>;

export default function RunPanel({ visible, initialBranch, projectBranches, request, onGraph, activeRun }: {
  visible: boolean;
  initialBranch: string;
  projectBranches?: Branches;
  request: RunRequest;
  onGraph: (graph: Pipeline) => void;
  activeRun?: PipelineRun;
}) {
  const [branchOverride, setBranch] = useState<string | null>(null);
  const branch = branchOverride ?? initialBranch;
  const [manualBranch, setManualBranch] = useState(false);
  const [fetchedBranches, setFetchedBranches] = useState<Branches>();
  const [branchError, setBranchError] = useState(false);
  const branches = projectBranches ?? fetchedBranches;
  const branchOption = !manualBranch && branches?.some((item) => item.name === branch) ? branch : "";
  const [runList, setRunList] = useState<{ filter: RunFilter; runs: PipelineRun[] }>();
  const runs = runList?.runs ?? [];
  const listLabel = runList && ("recent" in runList.filter ? "Latest runs across the project" : `Runs for ${runList.filter.branch}`);
  const [idInput, setIDInput] = useState("");
  const pipelineID = Number(idInput.trim().replace(/^#/, ""));
  const validID = /^#?\d+$/.test(idInput.trim()) && Number.isSafeInteger(pipelineID) && pipelineID > 0;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const selected = activeRun && runs.some((item) => runKey(item) === runKey(activeRun)) ? runKey(activeRun) : "";

  useEffect(() => {
    if (!visible || branches) return;
    let cancelled = false;
    setBranchError(false);
    void request<Branches>("branches", {}).then(
      (result) => { if (!cancelled) setFetchedBranches(result); },
      () => { if (!cancelled) setBranchError(true); },
    );
    return () => { cancelled = true; };
  }, [visible, branches, request]);

  async function load(selection: RunTarget | { filter: RunFilter; keepSelection?: boolean }) {
    const id = ++generation.current;
    setLoading(true);
    setError("");
    try {
      let target: RunTarget;
      if ("filter" in selection) {
        const results = await request<PipelineRun[]>("list", selection.filter);
        if (id !== generation.current) return;
        setRunList({ runs: results, filter: selection.filter });
        const run = (selection.keepSelection ? results.find((item) => runKey(item) === selected) : undefined) ?? results[0];
        if (!run) return;
        target = { project_id: run.project_id, pipeline_id: run.id };
      } else {
        target = selection;
      }
      const graph = await request<Pipeline>("graph", target);
      if (id === generation.current) onGraph(graph);
    } catch (error) {
      if (id === generation.current) setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (id === generation.current) setLoading(false);
    }
  }

  useEffect(() => () => { generation.current++; }, []);

  const field = "block w-full rounded border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-sm text-zinc-100";
  return (
    <div className="space-y-4 overflow-y-auto p-4 text-xs">
      <div>
        <h1 className="text-sm font-semibold">Pipeline runs</h1>
        <p className="mt-1 text-zinc-400">View actual jobs and downstream runs by branch or across the project.</p>
      </div>
      {activeRun && (
        <section aria-label="Run details" className="space-y-2 rounded border border-zinc-800 bg-zinc-900 p-2">
          <h2 className="font-semibold">{activeRun.web_url
            ? <a href={activeRun.web_url} target="_blank" rel="noreferrer" className="text-sky-400 hover:underline">Pipeline #{activeRun.id} ↗</a>
            : `Pipeline #${activeRun.id}`}</h2>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 text-zinc-400 [&>dd]:text-zinc-200">
            <dt>Status</dt><dd>{activeRun.status}</dd>
            <dt>Ref</dt><dd className="break-all">{activeRun.ref || "Not reported"}</dd>
            <dt>Created</dt><dd><RunTime value={activeRun.created_at} /></dd>
            <dt>Started</dt><dd><RunTime value={activeRun.started_at} /></dd>
            <dt>Finished</dt><dd><RunTime value={activeRun.finished_at} /></dd>
            <dt>Duration</dt><dd>{formatDuration(activeRun.duration)}</dd>
          </dl>
        </section>
      )}
      <form onSubmit={(event) => { event.preventDefault(); if (!loading && branch.trim()) void load({ filter: { branch: branch.trim() } }); }} className="space-y-2">
        {branches && branches.length > 0 && (
          <div>
            <label htmlFor="run-branch" className="mb-1 block text-zinc-300">Run branch</label>
            <select id="run-branch" className={field} value={branchOption} disabled={loading} onChange={(event) => {
              const branch = event.target.value;
              setManualBranch(branch === "");
              setBranch(branch);
            }}>
              {branches.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
              <option value="">Enter branch name…</option>
            </select>
          </div>
        )}
        {!branchOption && (
          <label className="block">
            <span className="mb-1 block text-zinc-300">Branch name</span>
            <input className={field} value={branch} disabled={loading} onChange={(event) => setBranch(event.target.value)} placeholder="Branch name" />
          </label>
        )}
        {branchError && <p className="text-zinc-400">Could not load GitLab branches. You can enter a branch name.</p>}
        <button disabled={loading || !branch.trim()} className="w-full rounded bg-blue-600 py-1.5 font-medium hover:bg-blue-500 disabled:opacity-50">
          Find runs
        </button>
        <button type="button" disabled={loading} onClick={() => void load({ filter: { recent: true } })}
          className="w-full rounded border border-zinc-700 py-1.5 font-medium hover:bg-zinc-800 disabled:opacity-50">
          Find last runs
        </button>
        <p className="text-zinc-400">Show the 10 latest runs across the project, regardless of branch.</p>
      </form>
      {runList && runs.length > 0 && (
        <div className="space-y-2">
          <div>
            <label htmlFor="branch-pipeline-run" className="mb-1 block text-zinc-300">Pipeline run</label>
            <p className="mb-1 break-words text-zinc-400">{listLabel}</p>
            <select id="branch-pipeline-run" className={field} value={selected} disabled={loading} onChange={(event) => {
              const run = runs.find((item) => runKey(item) === event.target.value);
              if (run) void load({ project_id: run.project_id, pipeline_id: run.id });
            }}>
              {!selected && <option value="" disabled>{activeRun ? `#${activeRun.id} · Not in this list` : "Choose a run"}</option>}
              {runs.map((run) => (
                <option key={runKey(run)} value={runKey(run)}>#{run.id}{run.ref && "recent" in runList.filter ? ` · ${run.ref}` : ""} · {sourceName(run)} · {run.status}</option>
              ))}
            </select>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void load({ filter: runList.filter, keepSelection: true })}
            className="rounded border border-zinc-700 px-2 py-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
          >Refresh</button>
        </div>
      )}
      <form onSubmit={(event) => { event.preventDefault(); if (!loading && validID) void load({ pipeline_id: pipelineID }); }} className="space-y-2 border-t border-zinc-800 pt-3">
        <label className="block">
          <span className="mb-1 block text-zinc-300">Pipeline ID</span>
          <input className={field} inputMode="numeric" value={idInput} disabled={loading} onChange={(event) => setIDInput(event.target.value)} placeholder="e.g. 123456" />
        </label>
        <p className="text-zinc-400">Open a run in the loaded checkout’s GitLab project without searching by branch.</p>
        <button disabled={loading || !validID} className="w-full rounded border border-zinc-700 py-1.5 font-medium hover:bg-zinc-800 disabled:opacity-50">
          Open by ID
        </button>
      </form>
      {loading && <p role="status" className="text-zinc-400">Loading pipeline runs…</p>}
      {runList && !loading && !error && runs.length === 0 && <p className="text-zinc-400">
        {"recent" in runList.filter ? "No runs found in this project." : `No runs found for ${runList.filter.branch}.`}
      </p>}
      {error && <p role="alert" className="break-words text-red-400">{error}</p>}
    </div>
  );
}
