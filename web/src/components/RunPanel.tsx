import { useCallback, useEffect, useRef, useState } from "react";
import type { Pipeline, PipelineRun } from "../types";

export type RunRequest = {
  <Result>(operation: "list" | "graph", payload: object): Promise<Result>;
};

const runKey = (run: PipelineRun) => `${run.project_id}:${run.id}`;
const sourceName = (run: PipelineRun) => run.source === "merge_request_event" ? "Merge request" : run.source || "Pipeline";

export default function RunPanel({ initialBranch, request, onGraph }: {
  initialBranch: string;
  request: RunRequest;
  onGraph: (graph: Pipeline) => void;
}) {
  const [branchOverride, setBranch] = useState<string | null>(null);
  const branch = branchOverride ?? initialBranch;
  const [runs, setRuns] = useState<PipelineRun[]>([]);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [searched, setSearched] = useState(false);
  const generation = useRef(0);

  const load = useCallback(async (ref: string, currentRun: string, list: boolean) => {
    const id = ++generation.current;
    setLoading(true);
    setError("");
    try {
      const results = list ? await request<PipelineRun[]>("list", { branch: ref.trim() }) : runs;
      if (id !== generation.current) return;
      const run = results.find((item) => runKey(item) === currentRun) ?? results[0];
      setRuns(results);
      setSearched(true);
      setSelected(run ? runKey(run) : "");
      const graph = run ? await request<Pipeline>("graph", { project_id: run.project_id, pipeline_id: run.id }) : { jobs: [], stages: [], edges: [] };
      if (id === generation.current) onGraph(graph);
    } catch (error) {
      if (id === generation.current) setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (id === generation.current) setLoading(false);
    }
  }, [onGraph, request, runs]);

  useEffect(() => () => { generation.current++; }, []);

  const field = "block w-full rounded border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-sm text-zinc-100";
  return (
    <div className="space-y-4 overflow-y-auto p-4 text-xs">
      <div>
        <h1 className="text-sm font-semibold">Pipeline runs</h1>
        <p className="mt-1 text-zinc-400">View actual jobs and downstream runs for a branch, including merge request pipelines.</p>
      </div>
      <form onSubmit={(event) => { event.preventDefault(); void load(branch, "", true); }} className="space-y-2">
        <label className="block">
          <span className="mb-1 block text-zinc-300">Run branch</span>
          <input className={field} value={branch} onChange={(event) => setBranch(event.target.value)} placeholder="Branch name" />
        </label>
        <button disabled={loading || !branch.trim()} className="w-full rounded bg-blue-600 py-1.5 font-medium hover:bg-blue-500 disabled:opacity-50">
          {loading ? "Loading…" : "Find runs"}
        </button>
      </form>
      {runs.length > 0 && (
        <div className="space-y-2">
          <label className="block">
            <span className="mb-1 block text-zinc-300">Pipeline run</span>
            <select className={field} value={selected} disabled={loading} onChange={(event) => void load(branch, event.target.value, false)}>
              {runs.map((run) => (
                <option key={runKey(run)} value={runKey(run)}>#{run.id} · {sourceName(run)} · {run.status}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={loading}
            onClick={() => void load(branch, selected, true)}
            className="rounded border border-zinc-700 px-2 py-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
          >Refresh</button>
        </div>
      )}
      {searched && !loading && !error && runs.length === 0 && <p className="text-zinc-400">No runs found for this branch.</p>}
      {error && <p role="alert" className="break-words text-red-400">{error}</p>}
    </div>
  );
}
