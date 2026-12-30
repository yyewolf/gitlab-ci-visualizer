import { useState, useCallback, useEffect, useRef } from "react";
import type { Pipeline, Job, ConditionState, DownstreamTarget, PipelineInput } from "./types";
import ConditionPanel from "./components/ConditionPanel";
import PipelineGraph from "./components/PipelineGraph";
import ArtifactFlowView from "./components/ArtifactFlowView";
import JobDetails from "./components/JobDetails";

interface PipelineTab {
  id: string;
  name: string;
  path: string;
  branch?: string;
  pipeline: Pipeline;
}

interface DownstreamRequest {
  requestId: number;
  fromTab: string;
  jobName: string;
  tab: Omit<PipelineTab, "pipeline">;
}

const MAIN_TAB = "main";
const EMPTY_PIPELINE: Pipeline = { stages: [], jobs: [], edges: [] };

// Ensure every array field on a Job is really an array so components can call .map/.length safely.
function normalizeJob(job: Job): Job {
  return {
    ...job,
    needs: job.needs ?? [],
    needs_no_artifacts: job.needs_no_artifacts ?? [],
    rules_trace: job.rules_trace ?? [],
    tags: job.tags ?? [],
    dependencies: job.dependencies ?? [],
    matrix_instances: job.matrix_instances ?? [],
    artifacts: job.artifacts
      ? {
          ...job.artifacts,
          paths: job.artifacts.paths ?? [],
          reports: job.artifacts.reports ?? {},
        }
      : undefined,
  };
}

function normalizePipeline(p: Pipeline): Pipeline {
  return {
    ...p,
    stages: p.stages ?? [],
    jobs: (p.jobs ?? []).map(normalizeJob),
    edges: p.edges ?? [],
    artifact_edges: p.artifact_edges ?? [],
    suggested_branches: p.suggested_branches ?? [],
    suggested_variables: p.suggested_variables ?? [],
    warnings: p.warnings ?? [],
  };
}

// Acquire the VSCode API once at module level - only available inside a webview.
const vscodeApi = (() => {
  try {
    return (window as Window & typeof globalThis & { acquireVsCodeApi?: () => { postMessage: (msg: unknown) => void } }).acquireVsCodeApi?.();
  } catch {
    return undefined;
  }
})();

const DEFAULT_STATE: ConditionState = {
  yaml: "",
  pipelineSource: "push",
  branch: "main",
  tag: "",
  extraVars: [],
};

export default function App() {
  const [conditions, setConditions] = useState<ConditionState>(DEFAULT_STATE);
  const [pipeline, setPipeline] = useState<Pipeline>(EMPTY_PIPELINE);
  const [selectedJobs, setSelectedJobs] = useState<Record<string, Job | null>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"pipeline" | "artifacts">("pipeline");
  const [showStageEdges, setShowStageEdges] = useState(true);
  const [showDisabled, setShowDisabled] = useState(false);
  // Tracks whether the last triggered analysis used GitLab resolution.
  // Live-regen on file save will re-use this mode automatically.
  const [gitlabMode, setGitlabMode] = useState(false);
  const [downstreamTabs, setDownstreamTabs] = useState<PipelineTab[]>([]);
  const [activeTabId, setActiveTabId] = useState(MAIN_TAB);
  const pipelineTablist = useRef<HTMLDivElement>(null);
  const selectedJob = selectedJobs[activeTabId] ?? null;
  const activeTab = downstreamTabs.find((tab) => tab.id === activeTabId);
  const [downstreamLoading, setDownstreamLoading] = useState(false);
  const [downstreamError, setDownstreamError] = useState<{ tabId: string; jobName: string; message: string } | null>(null);
  const requestCounter = useRef(0);
  const downstreamRequest = useRef<DownstreamRequest | null>(null);
  const analysisVariables = useRef<Record<string, string>>({});

  const resetTabs = useCallback(() => {
    downstreamRequest.current = null;
    setDownstreamLoading(false);
    setDownstreamError(null);
    setDownstreamTabs([]);
    setActiveTabId(MAIN_TAB);
    setSelectedJobs({});
  }, []);

  const finishDownstream = useCallback((result: { requestId: number; pipeline?: Pipeline; error?: string }) => {
    const request = downstreamRequest.current;
    if (!request || result.requestId !== request.requestId) return;
    downstreamRequest.current = null;
    setDownstreamLoading(false);
    if (!result.pipeline || result.error) {
      setDownstreamError({ tabId: request.fromTab, jobName: request.jobName, message: result.error || "Could not load downstream pipeline" });
      return;
    }
    const tab = { ...request.tab, pipeline: normalizePipeline(result.pipeline) };
    setDownstreamTabs((tabs) => [...tabs, tab]);
    setActiveTabId((current) => current === request.fromTab ? tab.id : current);
  }, []);

  // VSCode extension integration: listen for messages from the extension host.
  // Also used by the extension to deliver analysis results.
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const msg = event.data;
      if (msg?.type === "pipeline") {
        setPipeline(normalizePipeline(msg.data));
        setError(null);
        setLoading(false);
      } else if (msg?.type === "downstream-pipeline") {
        finishDownstream(msg);
      } else if (msg?.type === "error") {
        setError(msg.data);
        setPipeline(EMPTY_PIPELINE);
        setLoading(false);
      } else if (msg?.type === "yaml") {
        setConditions((c) => ({ ...c, yaml: msg.data, ...(msg.branch ? { branch: msg.branch } : {}) }));
        if (msg.useGitlab !== undefined) {
          setGitlabMode(!!msg.useGitlab);
        }
        setPendingAnalyze(true);
      }
    };
    window.addEventListener("message", handler);
    // Tell the extension host we're ready to receive the file.
    vscodeApi?.postMessage({ type: "ready" });
    return () => window.removeEventListener("message", handler);
  }, [finishDownstream]);

  // Standalone (glvis CLI) mode: fetch the autodetected/--file .gitlab-ci.yml
  // and current branch from the server, then queue an auto-analyze.
  const loadInitial = useCallback(async () => {
    try {
      const res = await fetch("/api/initial");
      if (!res.ok) return;
      const data = (await res.json()) as {
        yaml?: string;
        branch?: string;
        gitlab_available?: boolean;
      };
      if (!data.yaml) return;
      setConditions((c) => ({
        ...c,
        yaml: data.yaml as string,
        ...(data.branch ? { branch: data.branch } : {}),
      }));
      // When the repo is hosted on a GitLab instance we have a token for,
      // default to GitLab-resolved analysis so include: directives resolve.
      if (data.gitlab_available) setGitlabMode(true);
      setPendingAnalyze(true);
    } catch {
      // No initial file available - user can paste manually.
    }
  }, []);

  useEffect(() => {
    if (vscodeApi) return;
    loadInitial();
  }, [loadInitial]);

  // Standalone mode: subscribe to server-sent file-change events so editing
  // the .gitlab-ci.yml on disk reloads and re-analyzes it automatically.
  useEffect(() => {
    if (vscodeApi) return;
    const source = new EventSource("/api/watch");
    source.addEventListener("change", () => {
      loadInitial();
    });
    return () => source.close();
  }, [loadInitial]);

  const buildVars = useCallback((c: ConditionState): Record<string, string> => {
    const vars: Record<string, string> = {};
    if (c.pipelineSource) vars["CI_PIPELINE_SOURCE"] = c.pipelineSource;
    if (c.branch) vars["CI_COMMIT_BRANCH"] = c.branch;
    if (c.tag) vars["CI_COMMIT_TAG"] = c.tag;
    for (const { key, value } of c.extraVars) {
      if (key) vars[key] = value;
    }
    return vars;
  }, []);

  const onViewDownstream = useCallback(async (target: DownstreamTarget) => {
    if (!selectedJob || loading) return;
    const { project, branch, include } = target.trigger;
    const path = project || include || selectedJob.name;
    const tab = {
      id: JSON.stringify([project ?? "", branch ?? "", include ?? ""]),
      name: project?.split("/").pop() || path,
      path,
      branch: project ? branch || "Default branch" : undefined,
    };
    if (downstreamTabs.some(({ id }) => id === tab.id)) {
      setActiveTabId(tab.id);
      return;
    }
    if (downstreamRequest.current) return;
    const requestId = ++requestCounter.current;
    downstreamRequest.current = { requestId, fromTab: activeTabId, jobName: selectedJob.name, tab };
    const payload = { trigger: target.trigger, variables: analysisVariables.current };
    setDownstreamLoading(true);
    setDownstreamError(null);
    if (vscodeApi) {
      vscodeApi.postMessage({ type: "view-downstream", requestId, payload });
      return;
    }
    try {
      const response = await fetch("/api/downstream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        finishDownstream({ requestId, error: (await response.text()).trim() });
        return;
      }
      const data: Pipeline = await response.json();
      finishDownstream({ requestId, pipeline: data, error: data.error });
    } catch (error) {
      finishDownstream({ requestId, error: String(error) });
    }
  }, [activeTabId, downstreamTabs, finishDownstream, loading, selectedJob]);

  const selectJob = useCallback((job: Job | null) => {
    setSelectedJobs((selections) => ({ ...selections, [activeTabId]: job }));
  }, [activeTabId]);

  const analyze = useCallback(async () => {
    if (!conditions.yaml) return;
    setLoading(true);
    setError(null);
    resetTabs();

    const payload: PipelineInput = {
      yaml: conditions.yaml,
      variables: buildVars(conditions),
    };
    analysisVariables.current = payload.variables;

    // In VSCode webview mode, delegate to the extension host via postMessage.
    // The response arrives through the message listener above (setLoading handled there).
    if (vscodeApi) {
      vscodeApi.postMessage({ type: "analyze", payload });
      return;
    }

    // Standalone web mode: call the local Go HTTP server.
    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data: Pipeline = await res.json();
      if (data.error) {
        setError(data.error);
        setPipeline(EMPTY_PIPELINE);
      } else {
        setPipeline(normalizePipeline(data));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [conditions, buildVars, resetTabs]);

  // Sends the YAML to the extension host for GitLab-resolved analysis.
  // Only meaningful inside a VS Code webview; standalone mode falls back to local.
  const analyzeWithGitlab = useCallback(async () => {
    if (!conditions.yaml) return;
    setLoading(true);
    setError(null);
    resetTabs();

    const payload: PipelineInput = {
      yaml: conditions.yaml,
      variables: buildVars(conditions),
    };
    analysisVariables.current = payload.variables;

    if (vscodeApi) {
      vscodeApi.postMessage({ type: "analyze-with-gitlab", payload });
      return;
    }

    // Standalone (glvis CLI) mode: the Go server resolves include: via the
    // GitLab CI lint API, then we analyze the merged YAML and resolve any
    // downstream trigger pipelines.
    try {
      const resolveRes = await fetch("/api/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!resolveRes.ok) {
        setError(await resolveRes.text());
        setPipeline(EMPTY_PIPELINE);
        return;
      }
      const { resolved_yaml } = (await resolveRes.json()) as { resolved_yaml: string };

      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ yaml: resolved_yaml, variables: payload.variables }),
      });
      const data: Pipeline = await res.json();
      if (data.error) {
        setError(data.error);
        setPipeline(EMPTY_PIPELINE);
        return;
      }
      setPipeline(normalizePipeline(data));
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [conditions, buildVars, resetTabs]);

  const [pendingAnalyze, setPendingAnalyze] = useState(false);

  useEffect(() => {
    if (pendingAnalyze && conditions.yaml) {
      setPendingAnalyze(false);
      if (gitlabMode) {
        analyzeWithGitlab();
      } else {
        analyze();
      }
    }
  }, [pendingAnalyze, conditions.yaml, analyze, analyzeWithGitlab, gitlabMode]);

  const [sidebarOpen, setSidebarOpen] = useState(!vscodeApi);
  const [sidebarWidth, setSidebarWidth] = useState(256);
  const dragOrigin = useRef<{ x: number; width: number } | null>(null);
  const resizeSidebar = (width: number) => setSidebarWidth(Math.max(224, Math.min(800, window.innerWidth * 0.65, width)));

  const activePipeline = activeTab?.pipeline ?? pipeline;
  const tabs = [{ id: MAIN_TAB, name: "Main pipeline", path: "Main pipeline", branch: undefined }, ...downstreamTabs];
  const activeTabIndex = tabs.findIndex((tab) => tab.id === activeTabId);

  useEffect(() => {
    pipelineTablist.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId]);

  const enabledCount = activePipeline.jobs.filter((j) => j.enabled).length;
  const totalCount = activePipeline.jobs.length;

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Collapsible sidebar */}
      <div className="flex-shrink-0 overflow-hidden" style={{ width: sidebarOpen ? `min(${sidebarWidth}px, 65vw)` : 0 }}>
        <div className="w-full h-full">
          <ConditionPanel
            state={conditions}
            onChange={setConditions}
            onAnalyze={analyze}
            onAnalyzeWithGitlab={analyzeWithGitlab}
            gitlabMode={gitlabMode}
            loading={loading}
            suggestedBranches={pipeline.suggested_branches}
            suggestedVariables={pipeline.suggested_variables}
            variableDefaults={pipeline.variable_defaults}
          />
        </div>
      </div>
      {sidebarOpen && (
        <div
          role="separator"
          aria-label="Resize conditions sidebar"
          aria-orientation="vertical"
          aria-valuemin={224}
          aria-valuemax={800}
          aria-valuenow={sidebarWidth}
          tabIndex={0}
          className="w-1.5 shrink-0 cursor-col-resize touch-none bg-zinc-800 hover:bg-sky-600 focus-visible:bg-sky-600"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            dragOrigin.current = { x: event.clientX, width: Math.min(sidebarWidth, window.innerWidth * 0.65) };
          }}
          onPointerMove={(event) => {
            if (dragOrigin.current) resizeSidebar(dragOrigin.current.width + event.clientX - dragOrigin.current.x);
          }}
          onLostPointerCapture={() => { dragOrigin.current = null; }}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            resizeSidebar(sidebarWidth + (event.key === "ArrowRight" ? 24 : -24));
          }}
        />
      )}

      {/* Toggle strip */}
      <button
        onClick={() => setSidebarOpen((v) => !v)}
        className={`flex-shrink-0 ${sidebarOpen ? "w-3" : "w-8"} bg-zinc-900 border-x border-zinc-800 hover:bg-zinc-800 flex items-center justify-center cursor-pointer transition-[width,colors] duration-200 group`}
        title={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
      >
        <span className="text-zinc-600 group-hover:text-zinc-300 text-[11px] select-none transition-colors">
          {sidebarOpen ? "‹" : "›"}
        </span>
      </button>

      <div className="flex flex-col flex-1 overflow-hidden">
        <div
          ref={pipelineTablist}
          role="tablist"
          aria-label="Pipelines"
          className="flex shrink-0 items-stretch gap-1 overflow-x-auto border-b border-zinc-800 bg-zinc-900 px-2 pt-1"
          onKeyDown={(event) => {
            const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            if (direction === 0 && event.key !== "Home" && event.key !== "End") return;
            event.preventDefault();
            const index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (activeTabIndex + direction + tabs.length) % tabs.length;
            setActiveTabId(tabs[index].id);
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus();
          }}
        >
          {tabs.map((tab, index) => (
            <button
              key={tab.id}
              id={`pipeline-tab-${index}`}
              role="tab"
              aria-selected={tab.id === activeTabId}
              aria-controls="active-pipeline"
              tabIndex={tab.id === activeTabId ? 0 : -1}
              title={tab.branch ? `${tab.path} @ ${tab.branch}` : tab.path}
              onClick={() => setActiveTabId(tab.id)}
              className={`flex shrink-0 flex-col justify-center whitespace-nowrap rounded-t border-b-2 px-3 py-1 text-left text-xs ${tab.id === activeTabId ? "border-sky-400 bg-zinc-800 text-zinc-100" : "border-transparent text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"}`}
            >
              <span>{tabs.some((other) => other.name === tab.name && other.path !== tab.path) ? tab.path : tab.name}</span>
              {tab.branch && <span className="font-mono text-[10px] text-zinc-400">{tab.branch}</span>}
            </button>
          ))}
        </div>
        {/* toolbar */}
        <div className="flex items-center gap-4 px-4 py-2 text-xs border-b border-zinc-800 bg-zinc-900">
          {/* view mode tabs */}
          {totalCount > 0 && (
            <div className="flex items-center gap-0.5 rounded bg-zinc-800 p-0.5">
              <button
                className={`px-2.5 py-1 rounded text-xs transition-colors ${viewMode === "pipeline" ? "bg-zinc-700 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"}`}
                onClick={() => setViewMode("pipeline")}
              >
                Pipeline
              </button>
              <button
                className={`px-2.5 py-1 rounded text-xs transition-colors ${viewMode === "artifacts" ? "bg-amber-900 text-amber-200" : "text-zinc-500 hover:text-zinc-300"}`}
                onClick={() => setViewMode("artifacts")}
              >
                Artifact flow
              </button>
            </div>
          )}

          {totalCount > 0 && (
            <>
              <span className="text-zinc-400">
                <span className="font-medium text-emerald-400">{enabledCount}</span>
                <span className="text-zinc-600"> / {totalCount} jobs enabled</span>
              </span>
              <span className="text-zinc-700">·</span>
              <span className="text-zinc-400">{activePipeline.stages.length} stages</span>
              {viewMode === "pipeline" && (
                <>
                  <span className="text-zinc-700">·</span>
                  <span className="text-zinc-400">
                    {activePipeline.edges.filter((e) => e.type === "needs").length} explicit deps
                  </span>
                </>
              )}
              {viewMode === "artifacts" && (
                <>
                  <span className="text-zinc-700">·</span>
                  <span className="text-zinc-400">
                    {(activePipeline.artifact_edges ?? []).length} artifact flows
                  </span>
                </>
              )}
            </>
          )}
          <div className="flex items-center gap-3 ml-auto">
            <label className="flex items-center gap-1.5 text-zinc-500 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showDisabled}
                onChange={(e) => setShowDisabled(e.target.checked)}
                className="accent-blue-500"
              />
              Show disabled
            </label>
            {viewMode === "pipeline" && (
              <label className="flex items-center gap-1.5 text-zinc-500 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showStageEdges}
                  onChange={(e) => setShowStageEdges(e.target.checked)}
                  className="accent-blue-500"
                />
                Show stage edges
              </label>
            )}
          </div>
        </div>

        {/* warnings */}
        {activePipeline.warnings && activePipeline.warnings.length > 0 && (
          <div className="px-4 py-2 bg-amber-950/60 border-b border-amber-800/60 flex flex-col gap-0.5">
            {activePipeline.warnings.map((w, i) => (
              <p key={i} className="text-xs text-amber-400">⚠ {w}</p>
            ))}
          </div>
        )}

        {/* main area */}
        <div id="active-pipeline" role="tabpanel" aria-labelledby={`pipeline-tab-${activeTabIndex}`} className="relative flex flex-1 overflow-hidden">
          {/* loading indicator — top-right, overlays the graph */}
          {loading && (
            <div className="absolute top-3 right-3 z-20 flex items-center gap-2 rounded-md border border-zinc-700 bg-zinc-900/80 px-2.5 py-1.5 shadow-lg backdrop-blur-sm pointer-events-none">
              <Spinner />
              <span className="text-xs text-zinc-300">Analyzing…</span>
            </div>
          )}

          {error && !activeTab ? (
            <div className="flex items-center justify-center flex-1">
              <div className="max-w-lg p-6 border border-red-800 rounded-lg bg-red-950">
                <p className="mb-2 text-sm font-medium text-red-400">Parse error</p>
                <pre className="text-xs text-red-300 whitespace-pre-wrap">{error}</pre>
              </div>
            </div>
          ) : activePipeline.jobs.length === 0 ? (
            <EmptyState />
          ) : enabledCount === 0 && !showDisabled ? (
            <NoJobsState onShowDisabled={() => setShowDisabled(true)} />
          ) : viewMode === "artifacts" ? (
            <ArtifactFlowView
              key={activeTabId}
              pipeline={activePipeline}
              selectedJob={selectedJob}
              onSelectJob={selectJob}
              showDisabled={showDisabled}
            />
          ) : (
            <PipelineGraph
              key={activeTabId}
              pipeline={activePipeline}
              selectedJob={selectedJob}
              onSelectJob={selectJob}
              showStageEdges={showStageEdges}
              showDisabled={showDisabled}
            />
          )}

          <JobDetails
            job={selectedJob}
            onClose={() => selectJob(null)}
            downstreamLoading={downstreamLoading || loading}
            downstreamError={downstreamError?.tabId === activeTabId && downstreamError.jobName === selectedJob?.name ? downstreamError.message : null}
            onViewDownstream={onViewDownstream}
          />
        </div>
      </div>
    </div>
  );
}

function Spinner() {
  return (
    <svg
      className="animate-spin text-blue-400"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" className="opacity-25" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function NoJobsState({ onShowDisabled }: { onShowDisabled: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center flex-1 gap-3">
      <svg width="48" height="48" viewBox="0 0 48 48" fill="none">
        <circle cx="24" cy="24" r="18" stroke="#52525b" strokeWidth="1.5" />
        <line x1="24" y1="14" x2="24" y2="26" stroke="#52525b" strokeWidth="2" strokeLinecap="round" />
        <circle cx="24" cy="32" r="1.5" fill="#52525b" />
      </svg>
      <p className="text-sm text-zinc-400">No jobs will run under these conditions</p>
      <p className="max-w-xs text-xs text-center text-zinc-600">
        All jobs are disabled by their rules. Try adjusting the branch, tag, or pipeline source, or{" "}
        <button onClick={onShowDisabled} className="underline transition-colors text-zinc-400 hover:text-zinc-200">
          show disabled jobs
        </button>
        {" "}to inspect why.
      </p>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="flex flex-col items-center justify-center flex-1 gap-3 text-zinc-600">
      <svg width="48" height="48" viewBox="0 0 48 48" fill="none">
        <rect x="4" y="12" width="12" height="10" rx="2" stroke="#52525b" strokeWidth="1.5" />
        <rect x="20" y="8" width="12" height="10" rx="2" stroke="#52525b" strokeWidth="1.5" />
        <rect x="20" y="24" width="12" height="10" rx="2" stroke="#52525b" strokeWidth="1.5" />
        <rect x="36" y="16" width="12" height="10" rx="2" stroke="#52525b" strokeWidth="1.5" />
        <line x1="16" y1="17" x2="20" y2="13" stroke="#3f3f46" strokeWidth="1.5" />
        <line x1="16" y1="17" x2="20" y2="29" stroke="#3f3f46" strokeWidth="1.5" />
        <line x1="32" y1="13" x2="36" y2="21" stroke="#3f3f46" strokeWidth="1.5" />
        <line x1="32" y1="29" x2="36" y2="21" stroke="#3f3f46" strokeWidth="1.5" />
      </svg>
      <p className="text-sm">Paste a GitLab CI YAML and click Analyze</p>
    </div>
  );
}
