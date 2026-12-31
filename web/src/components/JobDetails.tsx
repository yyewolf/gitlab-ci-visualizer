import type { DownstreamTarget, Job, MatrixInstance } from "../types";

interface Props {
  job: Job | null;
  onClose: () => void;
  downstreamLoading: boolean;
  downstreamError: string | null;
  onViewDownstream: (target: DownstreamTarget) => void;
  branchOverrides?: Record<number, string>;
  onBranchOverride: (index: number, branch: string) => void;
  onBrowseArtifacts?: (job: Job) => void;
}

const instanceCard = "rounded-md border border-zinc-700/60 bg-zinc-800/60 px-2.5 py-2 hover:border-zinc-600 transition-colors";

export default function JobDetails({ job, onClose, downstreamLoading, downstreamError, onViewDownstream, branchOverrides, onBranchOverride, onBrowseArtifacts }: Props) {
  if (!job) return null;

  return (
    <aside className="w-80 flex-shrink-0 bg-zinc-900 border-l border-zinc-800 flex flex-col overflow-hidden">
      {/* header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800">
        <div>
          <p className="text-xs text-zinc-500 font-mono">{job.stage}</p>
          <h2 className="text-sm font-semibold text-zinc-100 break-all">{job.name}</h2>
        </div>
        <button
          onClick={onClose}
          className="text-zinc-500 hover:text-zinc-300 transition-colors text-lg leading-none ml-2"
        >
          ×
        </button>
      </div>

      <div className="overflow-y-auto flex-1 p-4 space-y-4 text-xs">
        {/* status */}
        <Section title="Status">
          {job.run_status ? (
            <>
              <Row label="Job status">{job.run_status}</Row>
              {job.web_url && <a href={job.web_url} target="_blank" rel="noreferrer" className="text-sky-400 hover:underline">Open job in GitLab ↗</a>}
            </>
          ) : (
            <>
              <Row label="Enabled">{job.enabled ? "✓ yes" : "✗ no"}</Row>
              <Row label="When">{job.when}</Row>
            </>
          )}
          {job.allow_failure && <Row label="Allow failure">yes</Row>}
          {job.interruptible && <Row label="Interruptible">yes</Row>}
          {job.image && <Row label="Image">{job.image}</Row>}
          {job.environment && <Row label="Environment">{job.environment}</Row>}
          {job.resource_group && <Row label="Resource group">{job.resource_group}</Row>}
          {job.tags && job.tags.length > 0 && (
            <Row label="Tags">{job.tags.join(", ")}</Row>
          )}
        </Section>

        {/* needs */}
        {job.has_explicit_needs && (
          <Section title="Needs">
            {(job.needs ?? []).length === 0 ? (
              <p className="text-zinc-500 italic">no prerequisites (starts immediately)</p>
            ) : (
              (job.needs ?? []).map((n) => (
                <p key={n} className="font-mono text-sky-400">{n}</p>
              ))
            )}
          </Section>
        )}

        {(job.artifact_archive || !!job.run_artifacts?.length) && (
          <Section title="Artifacts">
            {job.artifacts_expire_at && <Row label="Expires">{new Date(job.artifacts_expire_at).toLocaleString()}</Row>}
            {job.artifact_archive && <p className="break-all font-mono text-zinc-300">{job.artifact_archive}</p>}
            {job.artifact_archive && onBrowseArtifacts ? (
              <button
                onClick={() => onBrowseArtifacts(job)}
                className="mt-2 rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-xs text-sky-300 hover:bg-zinc-700"
              >Browse artifacts</button>
            ) : job.web_url && (
              <a href={job.web_url} target="_blank" rel="noreferrer" className="mt-2 block text-sky-400 hover:underline">View artifacts and reports in GitLab ↗</a>
            )}
          </Section>
        )}
        {job.artifacts && (
          <Section title="Artifacts">
            {job.artifacts.paths?.map((p) => (
              <p key={p} className="font-mono text-zinc-300">{p}</p>
            ))}
            {job.artifacts.expire_in && (
              <Row label="Expires in">{job.artifacts.expire_in}</Row>
            )}
            {job.artifacts.when && (
              <Row label="Upload when">{job.artifacts.when}</Row>
            )}
            {job.artifacts.reports &&
              Object.entries(job.artifacts.reports).map(([type, paths]) => (
                <div key={type} className="mt-1">
                  <p className="text-zinc-500">report: {type}</p>
                  {paths && paths.map((p) => (
                    <p key={p} className="font-mono text-zinc-300 ml-2">{p}</p>
                  ))}
                </div>
              ))}
          </Section>
        )}

        {/* parallel/matrix */}
        {job.parallel_count != null && job.parallel_count > 0 && (
          job.matrix_instances?.length
            ? <MatrixSection job={job} instances={job.matrix_instances} />
            : <ParallelSection job={job} />
        )}

        {/* variables */}
        {/* trigger */}
        {job.trigger && (
          <Section title="Trigger">
            {job.run_status ? (
              <Row label="Type">recorded trigger</Row>
            ) : job.trigger.include ? (
              <Row label="Type">parent-child</Row>
            ) : (
              <Row label="Type">multi-project</Row>
            )}
            {job.trigger.strategy && <Row label="Strategy">{job.trigger.strategy}</Row>}
            <div className="mt-2 space-y-1.5">
              {job.downstream_targets?.map((target, index, targets) => {
                const canOverride = !job.run_status && !target.trigger.include && !!job.trigger?.project;
                const override = canOverride ? branchOverrides?.[index]?.trim() : undefined;
                const branch = override || target.trigger.branch;
                const error = !canOverride || !override ? target.error
                  : target.project_error || (!target.branch_error ? target.error : undefined);
                const resolved = override ? { ...target, trigger: { ...target.trigger, branch }, error } : target;
                return (
                <div key={index} className={instanceCard}>
                  <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 text-[10px] leading-snug">
                    {job.run_status ? target.run && (
                      <>
                        <dt className="text-zinc-400">Project</dt>
                        <dd className="break-all font-mono text-violet-300">{target.run.project || `Project ${target.run.project_id}`}</dd>
                        <dt className="text-zinc-400">Run</dt>
                        <dd className="break-all font-mono text-violet-300">#{target.run.id} · {target.run.status}</dd>
                      </>
                    ) : target.trigger.include ? (
                      <>
                        <dt className="text-zinc-400">File</dt>
                        <dd className="break-all font-mono text-violet-300">{target.trigger.include}</dd>
                      </>
                    ) : (
                      <>
                        <dt className="text-zinc-400">Project</dt>
                        <dd className="break-all font-mono text-violet-300">{target.trigger.project || "Unresolved"}</dd>
                        <dt className="text-zinc-400">Branch</dt>
                        <dd className="break-all font-mono text-violet-300">{target.trigger.branch || (job.trigger?.branch ? "Unresolved" : "Default branch")}</dd>
                      </>
                    )}
                  </dl>
                  {canOverride && (
                    <label className="mt-2 block text-[10px] text-zinc-400">
                      Branch override
                      <input
                        type="text"
                        aria-label={`Branch override for ${target.trigger.project || "unresolved project"}${targets.length > 1 ? ` (target ${index + 1})` : ""}`}
                        value={branchOverrides?.[index] ?? ""}
                        onChange={(event) => onBranchOverride(index, event.target.value)}
                        placeholder="Use configured branch"
                        className="mt-1 block w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-zinc-200"
                      />
                    </label>
                  )}
                  {error ? (
                    <p className="mt-2 break-words text-[10px] text-amber-400">{error}</p>
                  ) : (
                    <button
                      onClick={() => onViewDownstream(resolved)}
                      disabled={downstreamLoading}
                      aria-label={target.run ? `View downstream run #${target.run.id}` : `View downstream pipeline: ${target.trigger.project || target.trigger.include}${branch ? ` @ ${branch}` : ""}`}
                      className="mt-2 text-left text-[10px] text-sky-400 hover:text-sky-300 hover:underline disabled:opacity-50"
                    >
                      {downstreamLoading ? "Loading…" : target.run ? "View downstream run →" : "View downstream pipeline →"}
                    </button>
                  )}
                  {target.run?.web_url && <a href={target.run.web_url} target="_blank" rel="noreferrer" className="mt-1 block text-[10px] text-zinc-300 hover:underline">Open run in GitLab ↗</a>}
                </div>
                );
              })}
            </div>
            {downstreamError && <p role="alert" className="mt-2 break-words text-red-400">{downstreamError}</p>}
          </Section>
        )}

        {/* rules trace */}
        {(job.rules_trace?.length ?? 0) > 0 && (
          <Section title="Rules evaluation">
            {(job.rules_trace ?? []).map((r) => (
              <div
                key={r.rule_index}
                className={`p-2 rounded mb-1 ${r.matched ? "bg-emerald-950 border border-emerald-800" : "bg-zinc-800"}`}
              >
                <div className="flex items-center gap-1.5 mb-0.5">
                  <span className={r.matched ? "text-emerald-400" : "text-zinc-500"}>
                    {r.matched ? "✓" : "✗"} rule {r.rule_index + 1}
                  </span>
                  {r.when && (
                    <span className="text-zinc-500">→ {r.when}</span>
                  )}
                </div>
                {r.condition && (
                  <code className="text-[10px] text-zinc-400 break-all">{r.condition}</code>
                )}
              </div>
            ))}
          </Section>
        )}
      </div>
    </aside>
  );
}

function MatrixSection({ job, instances }: { job: Job; instances: MatrixInstance[] }) {
  return (
    <div>
      <div className="flex items-baseline gap-2 mb-2">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Matrix</p>
        <span className="text-[10px] text-zinc-600">{instances.length} instances</span>
      </div>
      <div className="space-y-1.5">
        {instances.map((inst) => {
          const varEntries = Object.entries(inst.variables);
          return (
            <div
              key={inst.name}
              className={instanceCard}
            >
              {/* instance name row */}
              <div className="flex items-center gap-1.5 mb-1.5">
                <span className={`flex-shrink-0 w-1.5 h-1.5 rounded-full ${job.enabled ? "bg-emerald-500" : "bg-zinc-600"}`} />
                <span className="font-mono text-[10px] text-zinc-200 break-all leading-snug">
                  {job.name} <span className="text-zinc-500">{inst.name}</span>
                </span>
              </div>
              {/* variable chips */}
              <div className="flex flex-wrap gap-1 pl-3">
                {varEntries.map(([k, v]) => (
                  <span
                    key={k}
                    className="inline-flex items-center gap-1 bg-zinc-700 rounded px-1.5 py-0.5 text-[9px] leading-none"
                  >
                    <span className="text-zinc-400">{k}:</span>
                    <span className="text-violet-300 font-mono">{v}</span>
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ParallelSection({ job }: { job: Job }) {
  return (
    <div>
      <div className="flex items-baseline gap-2 mb-2">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Parallel</p>
        <span className="text-[10px] text-zinc-600">{job.parallel_count} instances</span>
      </div>
      <div className="space-y-1">
        {Array.from({ length: job.parallel_count ?? 0 }, (_, i) => (
          <div
            key={i}
            className="flex items-center gap-2 rounded-md border border-zinc-700/60 bg-zinc-800/60 px-2.5 py-1.5 hover:border-zinc-600 transition-colors"
          >
            <span className={`flex-shrink-0 w-1.5 h-1.5 rounded-full ${job.enabled ? "bg-emerald-500" : "bg-zinc-600"}`} />
            <span className="font-mono text-[10px] text-zinc-200">{job.name}</span>
            <span className="ml-auto text-[9px] text-zinc-500">{i + 1}/{job.parallel_count}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-1.5">
        {title}
      </p>
      {children}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2 leading-relaxed">
      <span className="text-zinc-500 flex-shrink-0 w-24">{label}</span>
      <span className="text-zinc-300">{children}</span>
    </div>
  );
}
