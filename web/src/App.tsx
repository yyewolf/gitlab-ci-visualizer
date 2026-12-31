import { useState, useCallback, useEffect, useRef } from "react";
import type { Viewport } from "@xyflow/react";
import type { Pipeline, Job, JobTrace, ConditionState, DownstreamTarget, PipelineInput, PipelineRun, ProjectSource } from "./types";
import ConditionPanel from "./components/ConditionPanel";
import PipelineGraph from "./components/PipelineGraph";
import ArtifactFlowView from "./components/ArtifactFlowView";
import JobDetails from "./components/JobDetails";
import RunPanel from "./components/RunPanel";
import JobLogDialog, { type LogState } from "./components/JobLogDialog";
import ArtifactBrowser, { type ArtifactJob } from "./components/ArtifactBrowser";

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
  jobName?: string;
  tab: Omit<PipelineTab, "pipeline">;
}

type RunReference = Pick<PipelineRun, "id" | "project_id" | "project">;

interface LogWindow {
  key: string;
  tabId: string;
  requestId: number;
  minimized: boolean;
  offset: number;
  log: LogState;
}

const MAIN_TAB = "main";
const EMPTY_PIPELINE: Pipeline = { stages: [], jobs: [], edges: [] };

function tabSelection(tabId: string): { tabId: string; mode: "preview" | "run" } {
  return { tabId, mode: tabId.startsWith("run:") ? "run" : "preview" };
}

function runTab(run: RunReference): Omit<PipelineTab, "pipeline"> {
  const path = run.project || `Project ${run.project_id}`;
  return {
    id: `run:${run.project_id}:${run.id}`,
    name: path.split("/").pop() || path,
    path,
    branch: `#${run.id}`,
  };
}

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

let sequence = 0;
async function requestRun<Result>(operation: "branches" | "list" | "graph" | "trace" | "save-trace" | "artifacts" | "artifact-preview" | "save-artifact" | "source", payload: object): Promise<Result> {
  if (!vscodeApi) {
    const response = await fetch(operation === "source" ? "/api/source" : `/api/runs/${operation}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error((await response.text()).trim());
    return response.json();
  }
  return new Promise<Result>((resolve, reject) => {
    const requestId = ++sequence;
    const timeout = window.setTimeout(() => {
      window.removeEventListener("message", receive);
      reject(new Error("Timed out waiting for the GitLab operation"));
    }, operation === "save-artifact" ? 16 * 60000 : 60000);
    function receive(event: MessageEvent) {
      const message = event.data;
      if (message?.type !== "run-response" || message.requestId !== requestId) return;
      window.clearTimeout(timeout);
      window.removeEventListener("message", receive);
      if (message.error) reject(new Error(message.error));
      else resolve(message.data);
    }
    window.addEventListener("message", receive);
    vscodeApi.postMessage({ type: "run-request", requestId, operation, payload });
  });
}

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
  const [originProject, setOriginProject] = useState<{ name: string; url: string } | null>(null);
  const [source, setSource] = useState<ProjectSource>();
  const [sourceBusy, setSourceBusy] = useState(false);
  const [sourceRevision, setSourceRevision] = useState(0);
  const [projectRevision, setProjectRevision] = useState(0);
  const sourcePending = useRef(false);
  const analysisEpoch = useRef(0);
  const [{ tabId: activeTabId, mode: analysisMode }, setSelection] = useState(() => tabSelection(MAIN_TAB));
  const [jobLogs, setJobLogs] = useState<LogWindow[]>([]);
  const [artifactJob, setArtifactJob] = useState<ArtifactJob | null>(null);
  const logSequence = useRef(0);
  const openLogKeys = useRef(new Set<string>());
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
  const [runParents, setRunParents] = useState<Record<string, RunReference>>({});
  const [tabOrder, setTabOrder] = useState<string[]>([]);
  const draggingTab = useRef<string | null>(null);
  const viewports = useRef(new Map<string, Partial<Record<"pipeline" | "artifacts", Viewport>>>());
  const [branchOverrides, setBranchOverrides] = useState<Record<string, Record<number, string>>>({});
  const pipelineTablist = useRef<HTMLDivElement>(null);
  const selectedJob = selectedJobs[activeTabId] ?? null;
  const activeTab = downstreamTabs.find((tab) => tab.id === activeTabId);
  const [downstreamLoading, setDownstreamLoading] = useState(false);
  const [downstreamError, setDownstreamError] = useState<{ tabId: string; jobName?: string; message: string } | null>(null);
  const requestCounter = useRef(0);
  const downstreamRequest = useRef<DownstreamRequest | null>(null);
  const analysisVariables = useRef<Record<string, string>>({});

  const activateTab = useCallback((id: string) => setSelection(tabSelection(id)), []);

  const resetPreviewTabs = useCallback(() => {
    if (downstreamRequest.current && !downstreamRequest.current.tab.id.startsWith("run:")) {
      downstreamRequest.current = null;
      setDownstreamLoading(false);
    }
    setDownstreamError((error) => error?.tabId.startsWith("run:") ? error : null);
    setDownstreamTabs((tabs) => tabs.filter((tab) => tab.id.startsWith("run:")));
    setTabOrder((ids) => ids.filter((id) => id === MAIN_TAB || id.startsWith("run:")));
    activateTab(MAIN_TAB);
    setSelectedJobs((jobs) => Object.fromEntries(Object.entries(jobs).filter(([id]) => id.startsWith("run:"))));
    setBranchOverrides({});
    for (const id of viewports.current.keys()) {
      if (id !== MAIN_TAB && !id.startsWith("run:")) viewports.current.delete(id);
    }
  }, [activateTab]);

  const updateSource = useCallback((data: ProjectSource) => {
    setSource(data);
    setOriginProject(data.gitlab_project && data.gitlab_project_url ? { name: data.gitlab_project, url: data.gitlab_project_url } : null);
    setGitlabMode(data.gitlab_available);
  }, []);

  const loadSource = useCallback(async (input: { file?: string; branch?: string }) => {
    if (sourcePending.current) return false;
    sourcePending.current = true;
    setSourceBusy(true);
    try {
      const data = await requestRun<ProjectSource | null>("source", input);
      if (!data) return false;
      analysisEpoch.current++;
      setPipeline(EMPTY_PIPELINE);
      setLoading(false);
      setError(null);
      resetPreviewTabs();
      if (input.branch === undefined) {
        downstreamRequest.current = null;
        setDownstreamLoading(false);
        setDownstreamError(null);
        setDownstreamTabs([]);
        setRunParents({});
        setTabOrder([]);
        setSelectedJobs({});
        setJobLogs([]);
        openLogKeys.current.clear();
        viewports.current.clear();
        setProjectRevision((revision) => revision + 1);
      }
      setConditions((current) => ({
        ...(input.branch === undefined ? DEFAULT_STATE : current),
        yaml: data.yaml, branch: data.branch,
      }));
      updateSource(data);
      setSourceRevision((revision) => revision + 1);
      setPendingAnalyze(true);
      return true;
    } finally {
      sourcePending.current = false;
      setSourceBusy(false);
    }
  }, [resetPreviewTabs, updateSource]);

  const showRun = useCallback((graph: Pipeline) => {
    if (!graph.run) return;
    const tab = { ...runTab(graph.run), pipeline: normalizePipeline(graph) };
    setDownstreamTabs((tabs) => tabs.some(({ id }) => id === tab.id)
      ? tabs.map((item) => item.id === tab.id ? tab : item)
      : [...tabs, tab]);
    setSelectedJobs((jobs) => ({ ...jobs, [tab.id]: tab.pipeline.jobs.find((job) => job.name === jobs[tab.id]?.name) ?? null }));
    setSelection((current) => current.mode === "run" ? tabSelection(tab.id) : current);
  }, []);

  const finishDownstream = useCallback((result: { requestId: number; pipeline?: Pipeline; error?: string }) => {
    const request = downstreamRequest.current;
    if (!request || result.requestId !== request.requestId) return;
    downstreamRequest.current = null;
    setDownstreamLoading(false);
    if (!result.pipeline || result.error) {
      setDownstreamError({ tabId: request.fromTab, jobName: request.jobName, message: result.error || "Could not load the pipeline" });
      return;
    }
    const tab = { ...request.tab, pipeline: normalizePipeline(result.pipeline) };
    setDownstreamTabs((tabs) => tabs.some(({ id }) => id === tab.id) ? tabs : [...tabs, tab]);
    setSelection((current) => current.tabId === request.fromTab && current.mode === tabSelection(request.fromTab).mode
      ? tabSelection(tab.id) : current);
  }, []);

  const loadRelatedRun = useCallback(async (run: RunReference, requestId: number) => {
    try {
      const graph = await requestRun<Pipeline>("graph", { project_id: run.project_id, pipeline_id: run.id });
      finishDownstream({ requestId, pipeline: graph, error: graph.error });
    } catch (error) {
      finishDownstream({ requestId, error: error instanceof Error ? error.message : String(error) });
    }
  }, [finishDownstream]);

  const openParentRun = useCallback((childId: string, parent: RunReference) => {
    const tab = runTab(parent);
    if (downstreamTabs.some(({ id }) => id === tab.id)) {
      activateTab(tab.id);
      return;
    }
    if (downstreamRequest.current) return;
    const requestId = ++requestCounter.current;
    downstreamRequest.current = { requestId, fromTab: childId, tab };
    activateTab(childId);
    setDownstreamLoading(true);
    setDownstreamError(null);
    void loadRelatedRun(parent, requestId);
  }, [activateTab, downstreamTabs, loadRelatedRun]);

  // VSCode extension integration: listen for messages from the extension host.
  // Also used by the extension to deliver analysis results.
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const msg = event.data;
      if (msg?.type === "pipeline") {
        if (msg.requestId !== analysisEpoch.current) return;
        setPipeline(normalizePipeline(msg.data));
        setError(null);
        setLoading(false);
      } else if (msg?.type === "downstream-pipeline") {
        finishDownstream(msg);
      } else if (msg?.type === "error") {
        if (msg.requestId !== analysisEpoch.current) return;
        setError(msg.data);
        setPipeline(EMPTY_PIPELINE);
        setLoading(false);
      } else if (msg?.type === "project-context") {
        if (msg.gitlab_project && msg.gitlab_project_url) {
          setOriginProject({ name: msg.gitlab_project, url: msg.gitlab_project_url });
        }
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
    const epoch = analysisEpoch.current;
    try {
      const res = await fetch("/api/initial");
      if (!res.ok) return;
      const data = (await res.json()) as ProjectSource;
      if (sourcePending.current || epoch !== analysisEpoch.current) return;
      updateSource(data);
      if (!data.yaml) return;
      setConditions((c) => ({
        ...c,
        yaml: data.yaml as string,
        ...(data.branch ? { branch: data.branch } : {}),
      }));
      // When the repo is hosted on a GitLab instance we have a token for,
      // default to GitLab-resolved analysis so include: directives resolve.
      setPendingAnalyze(true);
    } catch {
      // No initial file available - user can paste manually.
    }
  }, [updateSource]);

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
  }, [loadInitial, sourceRevision]);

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
    if (!selectedJob || (!activeTab?.pipeline.run && loading)) return;
    const { project, branch, include } = target.trigger;
    const run = target.run;
    const path = project || include || selectedJob.name;
    const tab = run ? runTab(run) : {
      id: JSON.stringify([project ?? "", branch ?? "", include ?? ""]),
      name: project?.split("/").pop() || path,
      path,
      branch: project ? branch || "Default branch" : undefined,
    };
    const parent = activeTab?.pipeline.run;
    if (run && parent && tab.id !== activeTabId) {
      const { id, project_id, project } = parent;
      setRunParents((parents) => ({ ...parents, [tab.id]: { id, project_id, project } }));
    }
    if (downstreamTabs.some(({ id }) => id === tab.id)) {
      activateTab(tab.id);
      return;
    }
    if (downstreamRequest.current) return;
    const requestId = ++requestCounter.current;
    downstreamRequest.current = { requestId, fromTab: activeTabId, jobName: selectedJob.name, tab };
    const payload = { trigger: target.trigger, variables: analysisVariables.current };
    setDownstreamLoading(true);
    setDownstreamError(null);
    if (run) {
      await loadRelatedRun(run, requestId);
      return;
    }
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
  }, [activeTab, activeTabId, activateTab, downstreamTabs, finishDownstream, loadRelatedRun, loading, selectedJob]);

  const selectJob = useCallback((job: Job | null) => {
    if (job) setSidebarOpen(true);
    setSelectedJobs((selections) => ({ ...selections, [activeTabId]: job }));
  }, [activeTabId]);

  const analyze = useCallback(async () => {
    if (!conditions.yaml || sourcePending.current) return;
    const requestId = ++analysisEpoch.current;
    setLoading(true);
    setError(null);
    resetPreviewTabs();

    const payload: PipelineInput = {
      yaml: conditions.yaml,
      variables: buildVars(conditions),
    };
    analysisVariables.current = payload.variables;

    // In VSCode webview mode, delegate to the extension host via postMessage.
    // The response arrives through the message listener above (setLoading handled there).
    if (vscodeApi) {
      vscodeApi.postMessage({ type: "analyze", payload, requestId });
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
      if (requestId !== analysisEpoch.current) return;
      if (data.error) {
        setError(data.error);
        setPipeline(EMPTY_PIPELINE);
      } else {
        setPipeline(normalizePipeline(data));
      }
    } catch (e) {
      if (requestId === analysisEpoch.current) setError(String(e));
    } finally {
      if (requestId === analysisEpoch.current) setLoading(false);
    }
  }, [conditions, buildVars, resetPreviewTabs]);

  // Sends the YAML to the extension host for GitLab-resolved analysis.
  // Only meaningful inside a VS Code webview; standalone mode falls back to local.
  const analyzeWithGitlab = useCallback(async () => {
    if (!conditions.yaml || sourcePending.current) return;
    const requestId = ++analysisEpoch.current;
    setLoading(true);
    setError(null);
    resetPreviewTabs();

    const payload: PipelineInput = {
      yaml: conditions.yaml,
      variables: buildVars(conditions),
    };
    analysisVariables.current = payload.variables;

    if (vscodeApi) {
      vscodeApi.postMessage({ type: "analyze-with-gitlab", payload, requestId });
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
      if (requestId !== analysisEpoch.current) return;
      if (!resolveRes.ok) {
        setError(await resolveRes.text());
        setPipeline(EMPTY_PIPELINE);
        return;
      }
      const { resolved_yaml } = (await resolveRes.json()) as { resolved_yaml: string };
      if (requestId !== analysisEpoch.current) return;

      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ yaml: resolved_yaml, variables: payload.variables }),
      });
      const data: Pipeline = await res.json();
      if (requestId !== analysisEpoch.current) return;
      if (data.error) {
        setError(data.error);
        setPipeline(EMPTY_PIPELINE);
        return;
      }
      setPipeline(normalizePipeline(data));
    } catch (e) {
      if (requestId === analysisEpoch.current) setError(String(e));
    } finally {
      if (requestId === analysisEpoch.current) setLoading(false);
    }
  }, [conditions, buildVars, resetPreviewTabs]);

  const [pendingAnalyze, setPendingAnalyze] = useState(false);

  useEffect(() => {
    if (pendingAnalyze && conditions.yaml && !sourceBusy) {
      setPendingAnalyze(false);
      if (analysisMode === "run") return;
      if (gitlabMode) {
        analyzeWithGitlab();
      } else {
        analyze();
      }
    }
  }, [pendingAnalyze, conditions.yaml, analyze, analyzeWithGitlab, gitlabMode, analysisMode, sourceBusy]);

  const [sidebarOpen, setSidebarOpen] = useState(!vscodeApi);
  const [sidebarWidth, setSidebarWidth] = useState(256);
  const dragOrigin = useRef<{ x: number; width: number } | null>(null);
  const resizeSidebar = (width: number) => setSidebarWidth(Math.max(224, Math.min(800, window.innerWidth * 0.65, width)));

  const activePipeline = activeTab?.pipeline ?? pipeline;
  const runtime = !!activePipeline.run;
  const projectContext = activePipeline.run
    ? (activePipeline.run.project_url ? { name: activePipeline.run.project || `Project ${activePipeline.run.project_id}`, url: activePipeline.run.project_url } : null)
    : (activePipeline.project && activePipeline.project_url
      ? { name: activePipeline.project, url: activePipeline.project_url } : originProject);
  const graphMode = runtime ? "pipeline" : viewMode;
  const initialViewport = viewports.current.get(activeTabId)?.[graphMode];
  const rememberViewport = useCallback((viewport: Viewport) => {
    viewports.current.set(activeTabId, { ...viewports.current.get(activeTabId), [graphMode]: viewport });
  }, [activeTabId, graphMode]);
  const rootTab = "Configuration Preview";
  const tabsById = new Map([{ id: MAIN_TAB, name: rootTab, path: rootTab, branch: undefined }, ...downstreamTabs].map((tab) => [tab.id, tab]));
  const tabs = Array.from(new Set([...tabOrder, ...tabsById.keys()])).flatMap((id) => {
    const tab = tabsById.get(id);
    return tab ? [tab] : [];
  });
  const activeTabIndex = tabs.findIndex((tab) => tab.id === activeTabId);
  const overrideScope = JSON.stringify([activeTabId, selectedJob?.name]);

  function moveTab(sourceId: string, targetId: string) {
    const ids = tabs.map(({ id }) => id);
    const from = ids.indexOf(sourceId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(from, 1);
    ids.splice(to, 0, sourceId);
    setTabOrder(ids);
  }

  function closeTab(id: string) {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (id === MAIN_TAB || index < 0) return;
    const next = id === activeTabId ? (tabs[index + 1] ?? tabs[index - 1]).id : activeTabId;
    if (downstreamRequest.current?.fromTab === id) {
      downstreamRequest.current = null;
      setDownstreamLoading(false);
    }
    if (draggingTab.current === id) draggingTab.current = null;
    viewports.current.delete(id);
    for (const key of openLogKeys.current) {
      if (key.startsWith(`${id}/job:`)) openLogKeys.current.delete(key);
    }
    setDownstreamTabs((current) => current.filter((tab) => tab.id !== id));
    setTabOrder((current) => current.filter((tabId) => tabId !== id));
    setJobLogs((current) => current.filter((entry) => entry.tabId !== id));
    setSelectedJobs((current) => Object.fromEntries(Object.entries(current).filter(([tabId]) => tabId !== id)));
    setBranchOverrides((current) => Object.fromEntries(Object.entries(current).filter(([scope]) => JSON.parse(scope)[0] !== id)));
    setDownstreamError((current) => current?.tabId === id ? null : current);
    if (id === activeTabId) activateTab(next);
    requestAnimationFrame(() => {
      Array.from(pipelineTablist.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])
        .find((button) => button.dataset.tabId === next)?.focus();
    });
  }

  useEffect(() => {
    pipelineTablist.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId]);

  const enabledCount = activePipeline.jobs.filter((j) => j.enabled).length;
  const totalCount = activePipeline.jobs.length;

  const restoreLog = useCallback((key: string) => {
    setJobLogs((logs) => {
      const entry = logs.find((log) => log.key === key);
      if (!entry || (!entry.minimized && logs[logs.length - 1] === entry)) return logs;
      return [...logs.filter((log) => log.key !== key), { ...entry, minimized: false }];
    });
  }, []);

  const minimizeLog = useCallback((key: string) => {
    setJobLogs((logs) => logs.map((log) => log.key === key && !log.minimized ? { ...log, minimized: true } : log));
  }, []);

  const minimizeTabLogs = useCallback(() => {
    setJobLogs((logs) => logs.some((log) => log.tabId === activeTabId && !log.minimized)
      ? logs.map((log) => log.tabId === activeTabId && !log.minimized ? { ...log, minimized: true } : log)
      : logs);
  }, [activeTabId]);

  const closeLog = useCallback((key: string) => {
    openLogKeys.current.delete(key);
    setJobLogs((logs) => logs.filter((log) => log.key !== key));
  }, []);

  const openJobLog = useCallback(async (job: Job) => {
    const run = activePipeline.run;
    if (!job.trace_job_id || !run) return;
    const key = `${activeTabId}/job:${job.trace_job_id}`;
    if (openLogKeys.current.has(key)) {
      restoreLog(key);
      return;
    }
    const requestId = ++logSequence.current;
    openLogKeys.current.add(key);
    const info = { title: job.name, filename: `gitlab-job-${job.trace_job_id}.log`, url: job.web_url };
    setJobLogs((logs) => [...logs, {
      key, requestId, tabId: activeTabId, minimized: false, log: info,
      offset: (logs.filter((log) => log.tabId === activeTabId).length % 6) * 22,
    }]);
    function updateLog(log: LogState) {
      setJobLogs((logs) => logs.map((entry) => entry.key === key && entry.requestId === requestId ? { ...entry, log } : entry));
    }
    try {
      const trace = await requestRun<JobTrace>("trace", { project_id: run.project_id, job_id: job.trace_job_id });
      updateLog({ ...info, ...trace });
    } catch (error) {
      updateLog({ ...info, error: error instanceof Error ? error.message : String(error) });
    }
  }, [activePipeline.run, activeTabId, restoreLog]);

  const minimizedLogs = jobLogs.filter((log) => log.tabId === activeTabId && log.minimized);

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Collapsible sidebar */}
      <div className="flex-shrink-0 overflow-hidden" style={{ width: sidebarOpen ? `min(${sidebarWidth}px, 65vw)` : 0 }}>
        <div className="flex h-full w-full flex-col">
          {projectContext && (
            <div className="shrink-0 border-b border-zinc-800 p-2 text-xs">
              <p className="mb-0.5 text-zinc-400">GitLab project</p>
              <a
                href={projectContext.url}
                target="_blank"
                rel="noreferrer"
                className="block break-all font-mono text-sky-400 hover:underline"
              >{projectContext.name} ↗</a>
            </div>
          )}
          <label className="shrink-0 border-b border-zinc-800 p-2 text-xs">
            <span className="mb-1 block text-zinc-400">Analysis mode</span>
            <select
              value={analysisMode}
              className="w-full rounded border border-zinc-700 bg-zinc-800 px-2 py-1"
              onChange={(event) => {
                const mode = event.target.value === "run" ? "run" : "preview";
                setSelection((current) => ({ ...current, mode }));
              }}
            >
              <option value="preview">Configuration Preview</option>
              <option value="run">Pipeline Run</option>
            </select>
          </label>
          <div className={analysisMode === "run" ? "min-h-0 overflow-auto" : "hidden"}>
            <RunPanel key={projectRevision} visible={analysisMode === "run"} initialBranch={conditions.branch} projectBranches={source?.branches} request={requestRun} onGraph={showRun} activeRun={activePipeline.run} />
          </div>
          {analysisMode === "preview" && <div className="min-h-0 flex-1"><ConditionPanel
            state={conditions}
            onChange={setConditions}
            onAnalyze={analyze}
            onAnalyzeWithGitlab={analyzeWithGitlab}
            gitlabMode={gitlabMode}
            loading={loading}
            source={source}
            sourceBusy={sourceBusy}
            nativeFilePicker={!!vscodeApi}
            onLoadFile={(file) => loadSource({ file })}
            onLoadBranch={(branch) => loadSource({ branch })}
            suggestedBranches={pipeline.suggested_branches}
            suggestedVariables={pipeline.suggested_variables}
            variableDefaults={pipeline.variable_defaults}
          /></div>}
          {selectedJob && (
            <section aria-label="Selected job variables" className="max-h-[38%] shrink-0 overflow-auto border-t border-zinc-700 bg-zinc-900 p-3 text-xs">
              <h2 className="mb-1 font-semibold">Job variables</h2>
              <p className="mb-2 break-all text-zinc-400">{selectedJob.name}</p>
              {Object.keys(selectedJob.resolved_variables ?? {}).length ? (
                <dl className="space-y-1">
                  {Object.entries(selectedJob.resolved_variables ?? {}).sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => (
                    <div key={key} className="border-b border-zinc-800 pb-1">
                      <dt className="break-all font-mono text-sky-300">{key}</dt>
                      <dd className="whitespace-pre-wrap break-all font-mono text-zinc-200">{value === "" ? '""' : value}</dd>
                    </div>
                  ))}
                </dl>
              ) : <p className="text-zinc-400">No displayable variables.</p>}
              <p className="mt-2 text-zinc-500">Configuration and available run metadata. Secret variables and tokens are not shown.</p>
            </section>
          )}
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
            if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "tab") return;
            if (event.key === "Delete" && activeTabId !== MAIN_TAB) {
              event.preventDefault();
              closeTab(activeTabId);
              return;
            }
            const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            if (direction === 0 && event.key !== "Home" && event.key !== "End") return;
            event.preventDefault();
            if (event.altKey && direction !== 0) {
              const neighbor = tabs[activeTabIndex + direction];
              if (neighbor) moveTab(activeTabId, neighbor.id);
              return;
            }
            const index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (activeTabIndex + direction + tabs.length) % tabs.length;
            activateTab(tabs[index].id);
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus();
          }}
        >
          {tabs.map((tab, index) => {
            const active = tab.id === activeTabId;
            const closable = tab.id !== MAIN_TAB;
            const label = tabs.some((other) => other.name === tab.name && other.path !== tab.path) ? tab.path : tab.name;
            const parent = runParents[tab.id];
            const parentOpen = parent && tabsById.has(runTab(parent).id);
            const loadingParent = downstreamLoading && downstreamRequest.current?.fromTab === tab.id && !downstreamRequest.current.jobName;
            return (
              <div
                key={tab.id}
                role="presentation"
                className={`flex shrink-0 items-center rounded-t border-b-2 ${active ? "border-sky-400 bg-zinc-800 text-zinc-100" : "border-transparent text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"}`}
                onDragOver={(event) => {
                  if (!draggingTab.current) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                }}
                onDrop={(event) => {
                  if (!draggingTab.current) return;
                  event.preventDefault();
                  moveTab(draggingTab.current, tab.id);
                  draggingTab.current = null;
                }}
              >
                <button
                  id={`pipeline-tab-${index}`}
                  data-tab-id={tab.id}
                  role="tab"
                  aria-selected={active}
                  aria-controls="active-pipeline"
                  aria-keyshortcuts={`Alt+ArrowLeft Alt+ArrowRight${closable ? " Delete" : ""}`}
                  tabIndex={active ? 0 : -1}
                  title={`${tab.branch ? `${tab.path} @ ${tab.branch}` : tab.path} — drag to reorder`}
                  draggable={tabs.length > 1}
                  onDragStart={(event) => {
                    draggingTab.current = tab.id;
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", tab.name);
                  }}
                  onDragEnd={() => { draggingTab.current = null; }}
                  onClick={() => activateTab(tab.id)}
                  className={`flex h-full flex-col justify-center whitespace-nowrap py-1 pl-3 text-left text-xs ${closable ? "pr-1" : "pr-3"}`}
                >
                  <span>{label}</span>
                  {tab.branch && <span className="font-mono text-[10px] text-zinc-400">{tab.branch}</span>}
                </button>
                {parent && (
                  <button
                    type="button"
                    aria-label={`Open parent pipeline #${parent.id}`}
                    title={parentOpen ? `Switch to parent pipeline #${parent.id}` : `Reopen parent pipeline #${parent.id}`}
                    tabIndex={active ? 0 : -1}
                    disabled={downstreamLoading && !parentOpen}
                    onClick={() => openParentRun(tab.id, parent)}
                    className="mx-1 whitespace-nowrap rounded bg-zinc-950/60 px-1.5 py-0.5 font-mono text-[10px] text-sky-300 hover:bg-zinc-700 disabled:opacity-50"
                  >{loadingParent ? "Loading…" : `↑ #${parent.id}`}</button>
                )}
                {closable && (
                  <button
                    type="button"
                    aria-label={`Close ${label}${tab.branch ? ` ${tab.branch}` : ""} tab`}
                    title="Close tab"
                    tabIndex={active ? 0 : -1}
                    onClick={() => closeTab(tab.id)}
                    className="mr-1 flex size-5 items-center justify-center rounded text-sm leading-none text-zinc-400 hover:bg-zinc-700 hover:text-zinc-100"
                  >×</button>
                )}
              </div>
            );
          })}
        </div>
        {downstreamError?.tabId === activeTabId && !downstreamError.jobName && (
          <p role="alert" className="break-words border-b border-red-900 bg-red-950 px-4 py-2 text-xs text-red-300">
            Could not reopen parent pipeline: {downstreamError.message}
          </p>
        )}
        {/* toolbar */}
        <div className="flex items-center gap-4 px-4 py-2 text-xs border-b border-zinc-800 bg-zinc-900">
          {/* view mode tabs */}
          {totalCount > 0 && !runtime && (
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

          {runtime && activePipeline.run && (
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <span>#{activePipeline.run.id} · {activePipeline.run.status}</span>
              <span className="truncate text-zinc-400">{activePipeline.run.ref}</span>
              {activePipeline.run.web_url && <a href={activePipeline.run.web_url} target="_blank" rel="noreferrer" className="text-sky-400 hover:underline">Open run in GitLab ↗</a>}
              <span className="text-zinc-400">{totalCount} jobs</span>
            </span>
          )}
          {totalCount > 0 && !runtime && (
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
          {!runtime && <div className="flex items-center gap-3 ml-auto">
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
          </div>}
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
          {loading && !runtime && (
            <div className="absolute top-3 right-3 z-20 flex items-center gap-2 rounded-md border border-zinc-700 bg-zinc-900/80 px-2.5 py-1.5 shadow-lg backdrop-blur-sm pointer-events-none">
              <Spinner />
              <span className="text-xs text-zinc-300">Analyzing…</span>
            </div>
          )}

          {!runtime && error && !activeTab ? (
            <div className="flex items-center justify-center flex-1">
              <div className="max-w-lg p-6 border border-red-800 rounded-lg bg-red-950">
                <p className="mb-2 text-sm font-medium text-red-400">Analysis failed</p>
                <pre className="text-xs text-red-300 whitespace-pre-wrap">{error}</pre>
              </div>
            </div>
          ) : activePipeline.jobs.length === 0 ? (
            runtime ? <div className="m-auto text-sm text-zinc-400">No jobs recorded</div> : <EmptyState />
          ) : enabledCount === 0 && !showDisabled ? (
            <NoJobsState onShowDisabled={() => setShowDisabled(true)} />
          ) : !runtime && viewMode === "artifacts" ? (
            <ArtifactFlowView
              key={activeTabId}
              pipeline={activePipeline}
              selectedJob={selectedJob}
              onSelectJob={selectJob}
              showDisabled={showDisabled}
              initialViewport={initialViewport}
              onViewportMove={rememberViewport}
            />
          ) : (
            <PipelineGraph
              key={activeTabId}
              pipeline={activePipeline}
              selectedJob={selectedJob}
              onSelectJob={selectJob}
              onViewLog={runtime ? openJobLog : undefined}
              onBackgroundClick={minimizeTabLogs}
              showStageEdges={runtime || showStageEdges}
              showDisabled={showDisabled}
              initialViewport={initialViewport}
              onViewportMove={rememberViewport}
            />
          )}

          <JobDetails
            job={selectedJob}
            onClose={() => selectJob(null)}
            downstreamLoading={downstreamLoading || (!runtime && loading)}
            downstreamError={downstreamError?.tabId === activeTabId && downstreamError.jobName === selectedJob?.name ? downstreamError.message : null}
            onViewDownstream={onViewDownstream}
            branchOverrides={branchOverrides[overrideScope]}
            onBranchOverride={(index, branch) => setBranchOverrides((overrides) => ({
              ...overrides,
              [overrideScope]: { ...overrides[overrideScope], [index]: branch },
            }))}
            onBrowseArtifacts={activePipeline.run ? (job) => {
              if (!activePipeline.run || !job.trace_job_id || !job.artifact_archive) return;
              setArtifactJob({
                jobName: job.name, jobId: job.trace_job_id, projectId: activePipeline.run.project_id,
                archiveName: job.artifact_archive, webUrl: job.web_url,
              });
            } : undefined}
          />
          {minimizedLogs.length > 0 && (
            <div className="pointer-events-none absolute bottom-3 left-14 right-3 z-30 flex">
              <div aria-label="Minimized job logs" role="group" className="pointer-events-auto flex max-w-full gap-1 overflow-x-auto rounded border border-zinc-700 bg-zinc-900 p-1 shadow-lg">
                {minimizedLogs.map(({ key, log }) => (
                  <button
                    key={key}
                    type="button"
                    title={`Restore log: ${log.title}`}
                    aria-label={`Restore log for ${log.title}`}
                    className="flex max-w-48 shrink-0 items-center gap-1.5 rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
                    onClick={() => restoreLog(key)}
                  >
                    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 shrink-0 text-sky-300" fill="none" stroke="currentColor"><path d="M2 3h12v10H2z M4 6l2 2-2 2m4 0h3" /></svg>
                    <span className="truncate">{log.title}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      {jobLogs.map((entry, index) => (
        <JobLogDialog
          key={entry.key}
          log={entry.log}
          open={entry.tabId === activeTabId && !entry.minimized}
          layer={100 + index}
          offset={entry.offset}
          onActivate={() => restoreLog(entry.key)}
          onMinimize={() => minimizeLog(entry.key)}
          onClose={() => closeLog(entry.key)}
          onSave={vscodeApi ? (filename, text) => requestRun<boolean>("save-trace", { filename, text }) : undefined}
        />
      ))}
      {artifactJob && <ArtifactBrowser
        job={artifactJob}
        request={requestRun}
        onClose={() => setArtifactJob(null)}
        onSave={vscodeApi ? (payload, filename) => requestRun<boolean>("save-artifact", { ...payload, filename }) : undefined}
      />}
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
