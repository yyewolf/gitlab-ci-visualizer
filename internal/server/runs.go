package server

import (
	"context"
	"encoding/json"
	"mime"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/yyewolf/gitlab-ci-visualizer/internal/gitlab"
	"github.com/yyewolf/gitlab-ci-visualizer/internal/gitlabci"
)

func handleListRuns(opts Options) http.HandlerFunc {
	return func(writer http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			http.Error(writer, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var input struct {
			Branch string `json:"branch"`
			Recent bool   `json:"recent"`
		}
		if err := json.NewDecoder(request.Body).Decode(&input); err != nil {
			http.Error(writer, "invalid pipeline search", http.StatusBadRequest)
			return
		}
		branch := strings.TrimSpace(input.Branch)
		if (branch != "") == input.Recent {
			http.Error(writer, "choose a branch or recent project runs", http.StatusBadRequest)
			return
		}
		project := gitlab.DetectProjectFromDir(workDir(opts))
		if project == "" {
			http.Error(writer, "could not identify a GitLab project from the origin remote", http.StatusBadRequest)
			return
		}
		var runs []gitlab.PipelineRun
		var err error
		if input.Recent {
			runs, err = opts.GitLab.ListRecentRuns(request.Context(), project)
		} else {
			runs, err = opts.GitLab.ListRuns(request.Context(), project, branch)
		}
		if err != nil {
			writeAPIError(writer, err)
			return
		}
		writeJSON(writer, runs)
	}
}

func handleRunBranches(opts Options) http.HandlerFunc {
	return func(writer http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			http.Error(writer, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		project := gitlab.DetectProjectFromDir(workDir(opts))
		if project == "" {
			http.Error(writer, "could not identify a GitLab project from the origin remote", http.StatusBadRequest)
			return
		}
		ctx, cancel := context.WithTimeout(request.Context(), 30*time.Second)
		defer cancel()
		branches, err := opts.GitLab.Branches(ctx, project)
		if err != nil {
			writeAPIError(writer, err)
			return
		}
		if branches == nil {
			branches = []gitlab.Branch{}
		}
		writeJSON(writer, branches)
	}
}

func handleRunGraph(opts Options) http.HandlerFunc {
	return func(writer http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			http.Error(writer, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var input struct {
			ProjectID  int `json:"project_id"`
			PipelineID int `json:"pipeline_id"`
		}
		if err := json.NewDecoder(request.Body).Decode(&input); err != nil || input.ProjectID < 0 || input.PipelineID <= 0 {
			http.Error(writer, "a valid pipeline ID is required (project ID is optional)", http.StatusBadRequest)
			return
		}
		ctx := request.Context()
		projectID := input.ProjectID
		if projectID == 0 {
			project := gitlab.DetectProjectFromDir(workDir(opts))
			if project == "" {
				http.Error(writer, "could not identify a GitLab project from the origin remote", http.StatusBadRequest)
				return
			}
			var err error
			projectID, err = opts.GitLab.ProjectID(ctx, project)
			if err != nil {
				writeAPIError(writer, err)
				return
			}
		}
		run, jobs, bridges, err := opts.GitLab.LoadRun(ctx, projectID, input.PipelineID)
		if err != nil {
			writeAPIError(writer, err)
			return
		}
		graph := buildRunGraph(run, jobs, bridges)
		ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
		defer cancel()
		dependencies, configPath, complete, dependencyErr := opts.GitLab.RunDependencies(ctx, run)
		if dependencyErr == nil {
			addRunDependencies(&graph, dependencies, complete)
		}
		config, configErr := opts.GitLab.RunConfiguration(ctx, run, configPath)
		metadata := map[string]string{
			"CI_PIPELINE_ID": strconv.Itoa(run.ID), "CI_PROJECT_ID": strconv.Itoa(run.ProjectID),
			"CI_PROJECT_PATH": run.Project, "CI_PIPELINE_SOURCE": run.Source,
			"CI_COMMIT_SHA": run.SHA,
		}
		if run.IID > 0 {
			metadata["CI_PIPELINE_IID"] = strconv.Itoa(run.IID)
		}
		if run.Tag {
			metadata["CI_COMMIT_TAG"] = run.Ref
		} else if run.Source != "merge_request_event" && !strings.HasPrefix(run.Ref, "refs/") {
			metadata["CI_COMMIT_BRANCH"] = run.Ref
		}
		for key, value := range metadata {
			if value == "" {
				delete(metadata, key)
			}
		}
		gitlabci.PopulateRunVariables(&graph, config, metadata)
		if configErr != nil {
			graph.Warnings = append(graph.Warnings, "Only available configuration variables are shown; GitLab did not return the full configuration for the run commit.")
		}
		writeJSON(writer, graph)
	}
}

func addRunDependencies(graph *gitlabci.Output, dependencies []gitlab.RunDependency, complete bool) {
	graph.Warnings = nil
	if !complete {
		graph.Warnings = append(graph.Warnings, "Some dependency links could not be loaded from GitLab.")
	}
	names := make(map[string]bool, len(graph.Jobs))
	for _, job := range graph.Jobs {
		names[job.Name] = true
	}
	seen := make(map[gitlabci.Edge]bool)
	for _, dependency := range dependencies {
		edge := gitlabci.Edge{From: dependency.From, To: dependency.Job, Type: dependency.Type}
		if names[edge.From] && names[edge.To] && edge.From != edge.To && !seen[edge] {
			seen[edge] = true
			graph.Edges = append(graph.Edges, edge)
		}
	}
}

func handleJobTrace(opts Options) http.HandlerFunc {
	return func(writer http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			http.Error(writer, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		mediaType, _, _ := mime.ParseMediaType(request.Header.Get("Content-Type"))
		if mediaType != "application/json" {
			http.Error(writer, "JSON required", http.StatusUnsupportedMediaType)
			return
		}
		var input struct {
			ProjectID int `json:"project_id"`
			JobID     int `json:"job_id"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(writer, request.Body, 4096)).Decode(&input); err != nil || input.ProjectID <= 0 || input.JobID <= 0 {
			http.Error(writer, "valid project and job IDs are required", http.StatusBadRequest)
			return
		}
		text, truncated, err := opts.GitLab.JobTrace(request.Context(), input.ProjectID, input.JobID)
		if err != nil {
			writeAPIError(writer, err)
			return
		}
		writer.Header().Set("Cache-Control", "no-store")
		plain, colored := gitlabci.FormatTrace(text, opts.GitLab.Token)
		result := map[string]any{"text": plain, "truncated": truncated}
		if colored != "" {
			result["ansi"] = colored
		}
		writeJSON(writer, result)
	}
}

func buildRunGraph(run gitlab.PipelineRun, jobs, bridges []gitlab.RunJob) gitlabci.Output {
	graph := gitlabci.Output{
		Run: &run, Stages: []string{}, Jobs: []gitlabci.Job{}, Edges: []gitlabci.Edge{},
		Warnings: []string{"Recorded dependency links are unavailable. Jobs are grouped by stage."},
	}
	ordered := append(append([]gitlab.RunJob{}, jobs...), bridges...)
	sort.SliceStable(ordered, func(left, right int) bool { return ordered[left].ID < ordered[right].ID })
	bridgeIDs := make(map[int]bool, len(bridges))
	for _, bridge := range bridges {
		bridgeIDs[bridge.ID] = true
	}
	stages := make(map[string]bool)
	latest := make(map[string]int, len(ordered))
	for _, item := range ordered {
		latest[item.Name] = item.ID
	}
	for _, item := range ordered {
		if !stages[item.Stage] {
			graph.Stages = append(graph.Stages, item.Stage)
			stages[item.Stage] = true
		}
		if latest[item.Name] != item.ID {
			continue
		}
		job := gitlabci.Job{Name: item.Name, Stage: item.Stage, Enabled: true, RunStatus: item.Status, WebURL: item.WebURL, ResolvedVariables: map[string]string{"CI_JOB_ID": strconv.Itoa(item.ID)}}
		if bridgeIDs[item.ID] {
			job.Trigger = &gitlabci.TriggerInfo{}
			target := gitlabci.DownstreamTarget{Run: item.Downstream}
			if item.Downstream == nil {
				target.Error = "No downstream run recorded"
			} else if item.Downstream.ProjectID == 0 {
				target.Error = "GitLab did not return the downstream project ID"
			}
			job.DownstreamTargets = []gitlabci.DownstreamTarget{target}
		} else {
			job.TraceJobID = item.ID
			job.RunArtifacts = item.Artifacts
			job.ArtifactsExpireAt = item.ArtifactsExpireAt
			if item.Archive != nil {
				job.ArtifactArchive = item.Archive.Name
			}
		}
		graph.Jobs = append(graph.Jobs, job)
	}
	return graph
}
