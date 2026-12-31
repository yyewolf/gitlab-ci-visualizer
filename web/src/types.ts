export interface PipelineInput {
  yaml: string;
  variables: Record<string, string>;
}

export interface ProjectSource {
  yaml: string;
  branch: string;
  file: string;
  gitlab_available: boolean;
  gitlab_project?: string;
  gitlab_project_url?: string;
  branches?: { name: string; protected: boolean; default: boolean }[];
  switched?: boolean;
  notice?: string;
}

export interface Pipeline {
  project?: string;
  project_url?: string;
  run?: PipelineRun;
  stages: string[];
  jobs: Job[];
  edges: Edge[];
  artifact_edges?: Edge[];
  suggested_branches?: string[];
  suggested_variables?: string[];
  variable_defaults?: Record<string, string>;
  warnings?: string[];
  error?: string;
}

export interface Job {
  run_artifacts?: { filename: string; file_type: string; size: number }[];
  artifact_archive?: string;
  artifacts_expire_at?: string;
  resolved_variables?: Record<string, string>;
  trace_job_id?: number;
  run_status?: string;
  web_url?: string;
  name: string;
  stage: string;
  enabled: boolean;
  when: string;
  allow_failure: boolean;
  interruptible: boolean;
  image?: string;
  needs: string[];
  has_explicit_needs: boolean;
  artifacts?: Artifacts;
  variables?: Record<string, string>;
  tags?: string[];
  environment?: string;
  resource_group?: string;
  parallel_count?: number;
  matrix_instances?: MatrixInstance[];
  rules_trace: RuleTrace[];
  retry?: number;
  release?: boolean;
  coverage?: boolean;
  pages?: boolean;
  needs_no_artifacts?: string[];
  dependencies?: string[];
  trigger?: TriggerInfo;
  downstream_targets?: DownstreamTarget[];
}

export interface JobTrace {
  text: string;
  ansi?: string;
  truncated: boolean;
}

export interface ArtifactEntry {
  name: string;
  path: string;
  type: "file" | "directory";
  size: number;
}

export interface DownstreamTarget {
  run?: PipelineRun;
  matrix_instance?: string;
  trigger: TriggerInfo;
  error?: string;
  project_error?: string;
  branch_error?: string;
  missing?: string[];
}

export interface PipelineRun {
  id: number;
  project_id: number;
  project?: string;
  project_url?: string;
  ref: string;
  status: string;
  source?: string;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  duration?: number | null;
  web_url: string;
}

export interface TriggerInfo {
  project?: string;  // non-empty = multi-project trigger
  branch?: string;
  strategy?: string;
  include?: string;  // non-empty = local parent-child trigger
}

export interface Artifacts {
  paths?: string[];
  reports?: Record<string, string[]>;
  expire_in?: string;
  when?: string;
}

export interface MatrixInstance {
  variables: Record<string, string>;
  name: string;
}

export interface Edge {
  from: string;
  to: string;
  type: "needs" | "stage";
}

export interface RuleTrace {
  rule_index: number;
  condition?: string;
  matched: boolean;
  when?: string;
}

export interface ConditionState {
  yaml: string;
  pipelineSource: string;
  branch: string;
  tag: string;
  extraVars: Array<{ key: string; value: string }>;
}
