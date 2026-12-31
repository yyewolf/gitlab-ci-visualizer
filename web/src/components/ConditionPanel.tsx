import { useState } from "react";
import PopupWindow from "./PopupWindow";
import SourceFilePicker from "./SourceFilePicker";
import type { ConditionState, ProjectSource } from "../types";

interface Props {
  state: ConditionState;
  onChange: (s: ConditionState) => void;
  onAnalyze: () => void;
  onAnalyzeWithGitlab?: () => void;
  gitlabMode?: boolean;
  loading: boolean;
  source?: ProjectSource;
  sourceBusy: boolean;
  nativeFilePicker: boolean;
  onLoadFile: (path?: string) => Promise<boolean>;
  onLoadBranch: (branch: string) => Promise<boolean>;
  suggestedBranches?: string[];
  suggestedVariables?: string[];
  variableDefaults?: Record<string, string>;
}

const DEFAULT_BRANCHES = ["main", "master", "develop", "alpha", "staging", "production"];

const PIPELINE_SOURCES = [
  { value: "push", label: "Push" },
  { value: "merge_request_event", label: "Merge Request" },
  { value: "schedule", label: "Schedule" },
  { value: "web", label: "Web (manual)" },
  { value: "pipeline", label: "Pipeline (upstream)" },
  { value: "trigger", label: "Trigger token" },
  { value: "api", label: "API" },
  { value: "parent_pipeline", label: "Parent pipeline" },
];

export default function ConditionPanel({ state, onChange, onAnalyze, onAnalyzeWithGitlab, gitlabMode, loading, source, sourceBusy, nativeFilePicker, onLoadFile, onLoadBranch, suggestedBranches, suggestedVariables = [], variableDefaults = {} }: Props) {
  const [preview, setPreview] = useState<{ name: string; value: string } | null>(null);
  const [filePopup, setFilePopup] = useState(false);
  const [sourceError, setSourceError] = useState("");
  const [manualBranch, setManualBranch] = useState(false);

  function set(patch: Partial<ConditionState>) {
    onChange({ ...state, ...patch });
  }

  function addVar(key = "", value = "") {
    set({ extraVars: [...state.extraVars, { key, value }] });
  }

  function updateVar(i: number, field: "key" | "value", val: string) {
    const next = state.extraVars.map((v, idx) => (idx === i ? { ...v, [field]: val } : v));
    set({ extraVars: next });
  }

  function removeVar(i: number) {
    set({ extraVars: state.extraVars.filter((_, idx) => idx !== i) });
  }

  async function loadSample(name: string) {
    const res = await fetch(`/samples/${name}`);
    if (res.ok) {
      set({ yaml: await res.text() });
    }
  }

  async function loadFile(path?: string) {
    setSourceError("");
    try {
      if (await onLoadFile(path)) {
        setFilePopup(false);
        setManualBranch(false);
      }
    } catch (err) {
      setSourceError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <aside className="w-full h-full bg-zinc-900 border-r border-zinc-800 flex flex-col overflow-hidden">
      <div className="px-4 py-3 border-b border-zinc-800">
        <h1 className="text-sm font-semibold text-zinc-100">GitLab CI Visualizer</h1>
      </div>

      <div className="overflow-auto flex-1 p-4 space-y-5 text-xs">
        {/* YAML source */}
        <div>
          <Label>YAML source</Label>
          <div className="flex flex-wrap gap-1.5 mb-1.5">
            <button onClick={() => loadSample("ctf-gitlab-ci.yaml")} className={btn}>
              CTF sample
            </button>
            <button onClick={() => loadSample("artifact-flow.yaml")} className={btn}>
              Artifact flow
            </button>
            <button onClick={() => loadSample("matrix.yaml")} className={btn}>
              Matrix
            </button>
            <button onClick={() => loadSample("triggers.yaml")} className={btn}>
              Triggers
            </button>
            <button disabled={sourceBusy} onClick={() => {
              setSourceError("");
              if (nativeFilePicker) void loadFile();
              else setFilePopup(true);
            }} className={btn}>
              Load file…
            </button>
          </div>
          <textarea
            className="w-full h-24 bg-zinc-800 text-zinc-300 border border-zinc-700 rounded px-2 py-1.5 text-[10px] font-mono resize-none overflow-auto focus:outline-none focus:border-zinc-500"
            wrap="off"
            placeholder="Paste GitLab CI YAML here…"
            value={state.yaml}
            onChange={(e) => set({ yaml: e.target.value })}
          />
          {state.yaml && (
            <p className="text-zinc-600 text-[10px] mt-0.5">
              {state.yaml.split("\n").length} lines
            </p>
          )}
          {source?.file && <p className="mt-1 break-all text-zinc-500">{source.file}</p>}
          {source?.notice && <p className="mt-1 text-amber-400">{source.notice}</p>}
          {!filePopup && sourceError && <p role="alert" className="mt-1 text-red-400">{sourceError}</p>}
        </div>

        {/* Pipeline source */}
        <div>
          <Label>Pipeline source</Label>
          <select
            className={select}
            value={state.pipelineSource}
            onChange={(e) => set({ pipelineSource: e.target.value })}
          >
            <option value="">(not set)</option>
            {PIPELINE_SOURCES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>

        {/* Branch / tag */}
        <div>
          <Label>Branch</Label>
          {(() => {
            const known = source?.branches ?? [];
            const branches = known.length ? [...new Set([...known.map((branch) => branch.name), state.branch].filter(Boolean))]
              : [...new Set([...DEFAULT_BRANCHES, ...(suggestedBranches ?? [])])];
            const isManual = !known.length && (manualBranch || (state.branch !== "" && !branches.includes(state.branch)));
            const selectVal = isManual ? "__manual__" : state.branch;
            return (
              <>
                <select
                  className={select}
                  aria-label="Branch"
                  disabled={sourceBusy}
                  value={selectVal}
                  onChange={async (event) => {
                    const branch = event.target.value;
                    setSourceError("");
                    setManualBranch(branch === "__manual__");
                    if (known.some((item) => item.name === branch)) {
                      try {
                        await onLoadBranch(branch);
                      } catch (err) {
                        setSourceError(err instanceof Error ? err.message : String(err));
                      }
                    } else {
                      set({ branch: branch === "__manual__" ? "" : branch });
                    }
                  }}
                >
                  {!known.length && <option value="">(not set)</option>}
                  {branches.map((b) => (
                    <option key={b} value={b}>{b}{known.find((branch) => branch.name === b)?.protected ? " · protected" : ""}</option>
                  ))}
                  {!known.length && <option value="__manual__">Manual…</option>}
                </select>
                {(isManual || selectVal === "__manual__") && (
                  <input
                    className={`${input} mt-1`}
                    placeholder="custom-branch"
                    value={state.branch}
                    onChange={(e) => set({ branch: e.target.value })}
                    autoFocus
                  />
                )}
              </>
            );
          })()}
        </div>
        <div>
          <Label>Tag</Label>
          <input
            className={input}
            placeholder="v1.0.0"
            value={state.tag}
            onChange={(e) => set({ tag: e.target.value })}
          />
        </div>

        {/* Extra variables */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <Label>Variables</Label>
            <button onClick={() => addVar()} aria-label="Add variable override" className="text-zinc-500 hover:text-zinc-300 transition-colors text-base leading-none">
              +
            </button>
          </div>
          <p className="mb-2 text-zinc-400">Only overrides are sent to the analyzer. An empty override is intentional.</p>
          <div className="space-y-1 pb-1">
            {state.extraVars.map((v, i) => (
              <div key={i} className="flex gap-1 items-center">
                <input
                  className={`${input} flex-1 min-w-0`}
                  aria-label="Override variable name"
                  placeholder="KEY"
                  value={v.key}
                  onChange={(e) => updateVar(i, "key", e.target.value)}
                />
                {/[\r\n]/.test(v.value) ? (
                  <textarea
                    className={`${input} flex-1 min-w-0`}
                    aria-label={`Override value for ${v.key || "new variable"}`}
                    rows={2}
                    value={v.value}
                    onChange={(e) => updateVar(i, "value", e.target.value)}
                  />
                ) : <input
                  className={`${input} flex-1 min-w-0`}
                  aria-label={`Override value for ${v.key || "new variable"}`}
                  placeholder="value"
                  value={v.value}
                  onChange={(e) => updateVar(i, "value", e.target.value)}
                />}
                <button
                  onClick={() => removeVar(i)}
                  aria-label={`Remove override for ${v.key || "new variable"}`}
                  className="text-zinc-600 hover:text-zinc-400 flex-shrink-0"
                >
                  ×
                </button>
              </div>
            ))}
            {Array.from(new Set([...Object.keys(variableDefaults), ...suggestedVariables]))
              .sort()
              .filter((key) => !state.extraVars.some((variable) => variable.key === key))
              .map((key) => {
                const hasDefault = Object.prototype.hasOwnProperty.call(variableDefaults, key);
                const value = hasDefault ? variableDefaults[key] : undefined;
                return (
                  <div key={key} className="min-w-max flex items-center gap-2 border-b border-zinc-800 py-1">
                    <code className="text-zinc-200">{key}</code>
                    {value !== undefined && /[\r\n]/.test(value) ? (
                      <button
                        type="button"
                        aria-label={`Preview file content for ${key}`}
                        title="Preview multiline content"
                        onClick={() => setPreview({ name: key, value })}
                        className="rounded p-1 text-sky-400 hover:bg-zinc-800 hover:text-sky-300"
                      >
                        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                          <path d="M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6" strokeLinejoin="round" strokeLinecap="round" />
                        </svg>
                      </button>
                    ) : (
                      <span className="whitespace-nowrap text-zinc-400">{value === "" ? '""' : value ?? "Not available"}</span>
                    )}
                    <button
                      onClick={() => addVar(key, value ?? "")}
                      aria-label={`Override ${key}`}
                      className="ml-auto px-1 text-sky-400 hover:text-sky-300"
                    >Override</button>
                  </div>
                );
              })}
          </div>
        </div>
      </div>

      {/* Analyze button */}
      <div className="p-4 border-t border-zinc-800 space-y-2">
        <button
          onClick={gitlabMode ? onAnalyzeWithGitlab : onAnalyze}
          disabled={!state.yaml || loading || sourceBusy}
          className="w-full bg-blue-600 hover:bg-blue-500 disabled:bg-zinc-700 disabled:text-zinc-500 text-white text-xs font-medium py-2 rounded transition-colors"
        >
          {loading ? "Analyzing…" : gitlabMode ? "Analyze with GitLab" : "Analyze pipeline"}
        </button>
        {gitlabMode && (
          <p className="text-[10px] text-zinc-500 text-center">
            Using GitLab-resolved YAML (includes resolved remotely)
          </p>
        )}
      </div>

      <PopupWindow open={preview !== null} title={preview?.name ?? ""} width={672} height={400} onClose={() => setPreview(null)}>
        <pre className="min-h-0 flex-1 overflow-auto rounded bg-zinc-950 p-3 text-xs text-zinc-200">{preview?.value}</pre>
      </PopupWindow>
      {filePopup && <SourceFilePicker busy={sourceBusy} error={sourceError} onOpen={loadFile} onClose={() => setFilePopup(false)} />}
    </aside>
  );
}

const btn =
  "px-2 py-1 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded text-[10px] transition-colors";
const input =
  "w-full bg-zinc-800 text-zinc-300 border border-zinc-700 rounded px-2 py-1 text-[10px] font-mono focus:outline-none focus:border-zinc-500";
const select =
  "w-full bg-zinc-800 text-zinc-300 border border-zinc-700 rounded px-2 py-1 text-[10px] focus:outline-none focus:border-zinc-500";

function Label({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-1">
      {children}
    </p>
  );
}
