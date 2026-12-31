package gitlabci

import "github.com/yyewolf/gitlab-ci-visualizer/internal/gitlab"

// Input is the request body for POST /api/analyze.
type Input struct {
	YAML      string            `json:"yaml"`
	Variables map[string]string `json:"variables"`
}

// Output is the JSON returned from POST /api/analyze.
type Output struct {
	Project            string              `json:"project,omitempty"`
	ProjectURL         string              `json:"project_url,omitempty"`
	Run                *gitlab.PipelineRun `json:"run,omitempty"`
	Stages             []string            `json:"stages"`
	Jobs               []Job               `json:"jobs"`
	Edges              []Edge              `json:"edges"`
	ArtifactEdges      []Edge              `json:"artifact_edges,omitempty"`
	SuggestedBranches  []string            `json:"suggested_branches,omitempty"`
	SuggestedVariables []string            `json:"suggested_variables,omitempty"`
	VariableDefaults   map[string]string   `json:"variable_defaults,omitempty"`
	Warnings           []string            `json:"warnings,omitempty"`
	Error              string              `json:"error,omitempty"`
}

// Job is a resolved, analysed CI job.
type Job struct {
	RunArtifacts      []gitlab.RunArtifact `json:"run_artifacts,omitempty"`
	ArtifactArchive   string               `json:"artifact_archive,omitempty"`
	ArtifactsExpireAt string               `json:"artifacts_expire_at,omitempty"`
	ResolvedVariables map[string]string    `json:"resolved_variables,omitempty"`
	TraceJobID        int                  `json:"trace_job_id,omitempty"`
	RunStatus         string               `json:"run_status,omitempty"`
	WebURL            string               `json:"web_url,omitempty"`
	Name              string               `json:"name"`
	Stage             string               `json:"stage"`
	Enabled           bool                 `json:"enabled"`
	When              string               `json:"when"`
	AllowFailure      bool                 `json:"allow_failure"`
	Interruptible     bool                 `json:"interruptible"`
	Image             string               `json:"image,omitempty"`
	Needs             []string             `json:"needs"`
	HasExplicitNeeds  bool                 `json:"has_explicit_needs"`
	Artifacts         *Artifacts           `json:"artifacts,omitempty"`
	Variables         map[string]string    `json:"variables,omitempty"`
	Tags              []string             `json:"tags,omitempty"`
	Environment       string               `json:"environment,omitempty"`
	ResourceGroup     string               `json:"resource_group,omitempty"`
	ParallelCount     int                  `json:"parallel_count,omitempty"`
	MatrixInstances   []MatrixInstance     `json:"matrix_instances,omitempty"`
	RulesTrace        []RuleTrace          `json:"rules_trace"`
	Retry             int                  `json:"retry,omitempty"`
	Release           bool                 `json:"release,omitempty"`
	Coverage          bool                 `json:"coverage,omitempty"`
	Pages             bool                 `json:"pages,omitempty"`
	NeedsNoArtifacts  []string             `json:"needs_no_artifacts,omitempty"`
	Dependencies      *[]string            `json:"dependencies,omitempty"`
	Trigger           *TriggerInfo         `json:"trigger,omitempty"`
	DownstreamTargets []DownstreamTarget   `json:"downstream_targets,omitempty"`
}

// TriggerInfo describes a trigger: keyword pointing to a downstream pipeline.
// Exactly one of Project (multi-project) or Include (parent-child / local) is set.
type TriggerInfo struct {
	Project  string `json:"project,omitempty"`  // multi-project: "group/project"
	Branch   string `json:"branch,omitempty"`   // target branch for multi-project
	Strategy string `json:"strategy,omitempty"` // "depend" etc.
	Include  string `json:"include,omitempty"`  // local file path for parent-child
}

type DownstreamTarget struct {
	Run            *gitlab.PipelineRun `json:"run,omitempty"`
	MatrixInstance string              `json:"matrix_instance,omitempty"`
	Trigger        TriggerInfo         `json:"trigger"`
	Error          string              `json:"error,omitempty"`
	ProjectError   string              `json:"project_error,omitempty"`
	BranchError    string              `json:"branch_error,omitempty"`
	Missing        []string            `json:"missing,omitempty"`
}

// Artifacts holds the artifact configuration of a job.
type Artifacts struct {
	Paths    []string            `json:"paths,omitempty"`
	Reports  map[string][]string `json:"reports,omitempty"`
	ExpireIn string              `json:"expire_in,omitempty"`
	When     string              `json:"when,omitempty"`
}

// MatrixInstance is one expanded instance of a parallel:matrix job.
type MatrixInstance struct {
	Variables map[string]string `json:"variables"`
	Name      string            `json:"name"`
}

// Edge is a dependency between two jobs.
type Edge struct {
	From string `json:"from"`
	To   string `json:"to"`
	Type string `json:"type"` // "needs" or "stage"
}

// RuleTrace records why a rule did or did not match.
type RuleTrace struct {
	RuleIndex int    `json:"rule_index"`
	Condition string `json:"condition,omitempty"`
	Matched   bool   `json:"matched"`
	When      string `json:"when,omitempty"`
}
