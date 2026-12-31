package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/yyewolf/gitlab-ci-visualizer/internal/gitlab"
	"github.com/yyewolf/gitlab-ci-visualizer/internal/gitlabci"
)

func TestRunGraphRetainsRecordedDownstreamIDs(t *testing.T) {
	downstream := &gitlab.PipelineRun{ID: 27, ProjectID: 55, Ref: "deleted-branch", Status: "success"}
	graph := buildRunGraph(gitlab.PipelineRun{ID: 25, ProjectID: 40},
		[]gitlab.RunJob{{ID: 2, Name: "build", Stage: "build", Status: "failed"}, {ID: 3, Name: "build", Stage: "build", Status: "success"}},
		[]gitlab.RunJob{{ID: 4, Name: "trigger matrix: [first]", Stage: "test", Downstream: downstream},
			{ID: 5, Name: "trigger matrix: [second]", Stage: "test"}},
	)
	if len(graph.Jobs) != 3 || graph.Jobs[0].RunStatus != "success" || len(graph.Edges) != 0 {
		t.Fatalf("unexpected run graph: %+v", graph)
	}
	target := graph.Jobs[1].DownstreamTargets[0]
	if target.Run != downstream || target.Error != "" || target.Trigger.Project != "" {
		t.Fatalf("expected recorded run rather than a YAML trigger: %+v", target)
	}
	if graph.Jobs[2].DownstreamTargets[0].Error == "" {
		t.Fatal("missing downstream run should be reported")
	}
}

func TestRunGraphUsesExplicitProjectAndPreservesZeroDuration(t *testing.T) {
	fakeGitLab := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/api/v4/projects/55/pipelines/27":
			_, _ = fmt.Fprint(writer, `{"id":27,"duration":0,"started_at":null,"finished_at":null}`)
		case "/api/v4/projects/55/pipelines/27/jobs", "/api/v4/projects/55/pipelines/27/bridges":
			_, _ = fmt.Fprint(writer, `[]`)
		default:
			t.Errorf("unexpected GitLab request: %s", request.URL)
			http.NotFound(writer, request)
		}
	}))
	defer fakeGitLab.Close()
	request := httptest.NewRequest(http.MethodPost, "/api/runs/graph", strings.NewReader(`{"project_id":55,"pipeline_id":27}`))
	response := httptest.NewRecorder()
	handleRunGraph(Options{WorkDir: t.TempDir(), GitLab: gitlab.Config{URL: fakeGitLab.URL, Token: "test"}})(response, request)
	body := response.Body.String()
	if response.Code != http.StatusOK || !strings.Contains(body, `"duration":0`) ||
		strings.Contains(body, `"started_at"`) || strings.Contains(body, `"finished_at"`) {
		t.Fatalf("unexpected run graph: %d %s", response.Code, body)
	}
}

func TestAddRunDependenciesRetainsOnlyRecordedEdgesBetweenJobs(t *testing.T) {
	graph := gitlabci.Output{Jobs: []gitlabci.Job{{Name: "build"}, {Name: "test"}}}
	addRunDependencies(&graph, []gitlab.RunDependency{
		{From: "build", Job: "test", Type: "needs"},
		{From: "build", Job: "test", Type: "needs"},
		{From: "missing", Job: "test", Type: "stage"},
	}, true)
	want := gitlabci.Edge{From: "build", To: "test", Type: "needs"}
	if len(graph.Edges) != 1 || graph.Edges[0] != want {
		t.Fatalf("unexpected edges: %+v", graph.Edges)
	}
}

func TestJobTraceIsNotCachedAndRedactsConfiguredCredential(t *testing.T) {
	const fakeCredential = "test-only-auth-value"
	fakeGitLab := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/api/v4/projects/34/jobs/81/trace" || request.Method != http.MethodGet {
			t.Errorf("unexpected GitLab request: %s %s", request.Method, request.URL.Path)
		}
		_, _ = fmt.Fprint(writer, "test output\n"+fakeCredential)
	}))
	defer fakeGitLab.Close()
	reader := strings.NewReader(`{"project_id":34,"job_id":81}`)
	request := httptest.NewRequest(http.MethodPost, "/api/runs/trace", reader)
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	handleJobTrace(Options{GitLab: gitlab.Config{URL: fakeGitLab.URL, Token: fakeCredential}})(response, request)
	if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" ||
		!strings.Contains(response.Body.String(), "test output") || strings.Contains(response.Body.String(), fakeCredential) {
		t.Fatal("trace was not delivered with the required redaction and cache policy")
	}
}
