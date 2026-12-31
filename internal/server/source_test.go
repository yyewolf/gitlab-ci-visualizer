package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/yyewolf/gitlab-ci-visualizer/internal/gitlab"
	"github.com/yyewolf/gitlab-ci-visualizer/internal/gitlabci"
)

func TestSourceSwitchUsesSelectedProjectAndRef(t *testing.T) {
	project := "/api/v4/projects/group%2Fnew-project"
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.EscapedPath() {
		case project:
			_, _ = fmt.Fprint(w, `{"id":20}`)
		case "/api/v4/projects/20/pipelines/77":
			_, _ = fmt.Fprint(w, `{
				"id":77,"ref":"refs/merge-requests/3/head","status":"success",
				"created_at":"2026-12-31T09:58:00Z","started_at":"2026-12-31T10:00:00Z",
				"finished_at":"2026-12-31T10:01:05Z","duration":65
			}`)
		case "/api/v4/projects/20/pipelines/77/jobs", "/api/v4/projects/20/pipelines/77/bridges":
			_, _ = fmt.Fprint(w, `[]`)
		case project + "/repository/branches":
			_, _ = fmt.Fprint(w, `[{"name":"develop","default":true},{"name":"release","protected":true}]`)
		case project + "/pipelines":
			if r.URL.Query().Has("ref") {
				t.Errorf("unexpected ref filter for recent runs: %s", r.URL.RawQuery)
			}
			_, _ = fmt.Fprint(w, `[{"id":77,"ref":"refs/merge-requests/3/head"},{"id":76,"ref":"develop"}]`)
		case project + "/repository/files/ci%2Fconfig.yml/raw":
			_, _ = fmt.Fprint(w, "ref: "+r.URL.Query().Get("ref"))
		case project + "/ci/lint":
			var input struct{ Ref string }
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil || input.Ref != "develop" {
				t.Errorf("unexpected lint ref: %s (%v)", input.Ref, err)
			}
			_, _ = fmt.Fprint(w, `{"valid":true,"merged_yaml":"ref: develop"}`)
		default:
			t.Errorf("unexpected GitLab request: %s", r.URL.EscapedPath())
			http.NotFound(w, r)
		}
	}))
	defer api.Close()
	dir := t.TempDir()
	for _, args := range [][]string{{"init", "-q"}, {"remote", "add", "origin", api.URL + "/group/new-project.git"}} {
		command := exec.Command("git", args...)
		command.Dir = dir
		if output, err := command.CombinedOutput(); err != nil {
			t.Fatalf("git setup failed: %v (%s)", err, output)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "ci"), 0o700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "ci", "config.yml")
	if err := os.WriteFile(file, []byte("ref: local"), 0o600); err != nil {
		t.Fatal(err)
	}
	session := &projectSession{current: projectSource{options: Options{
		WorkDir: t.TempDir(),
		GitLabForDir: func(dir string) gitlab.Config {
			return gitlab.Config{URL: gitlab.DetectInstanceFromDir(dir), Token: "test"}
		},
	}}}
	call := func(handler http.HandlerFunc, payload map[string]any) *httptest.ResponseRecorder {
		t.Helper()
		body, _ := json.Marshal(payload)
		request := httptest.NewRequest("POST", "http://127.0.0.1/api/source", bytes.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		recorder := httptest.NewRecorder()
		handler(recorder, request)
		if recorder.Code != http.StatusOK {
			t.Fatalf("status: %d (%s)", recorder.Code, recorder.Body.String())
		}
		return recorder
	}
	var opened initialResponse
	if err := json.NewDecoder(call(session.switchSource, map[string]any{"file": file}).Body).Decode(&opened); err != nil {
		t.Fatal(err)
	}
	if opened.GitLabProject != "group/new-project" || opened.Branch != "release" || opened.YAML != "ref: release" {
		t.Fatalf("unexpected initial project source: %+v", opened)
	}
	var branches []gitlab.Branch
	if err := json.NewDecoder(call(session.bind(handleRunBranches), map[string]any{}).Body).Decode(&branches); err != nil {
		t.Fatal(err)
	}
	if len(branches) != 2 || branches[0].Name != "develop" || branches[1].Name != "release" {
		t.Fatalf("unexpected branches after switching projects: %+v", branches)
	}
	var recent []gitlab.PipelineRun
	if err := json.NewDecoder(call(session.bind(handleListRuns), map[string]any{"recent": true}).Body).Decode(&recent); err != nil {
		t.Fatal(err)
	}
	if len(recent) != 2 || recent[0].ID != 77 || recent[0].ProjectID != 20 {
		t.Fatalf("unexpected recent runs after switching projects: %+v", recent)
	}
	var branch initialResponse
	if err := json.NewDecoder(call(session.switchSource, map[string]any{"branch": "develop"}).Body).Decode(&branch); err != nil {
		t.Fatal(err)
	}
	if branch.Branch != "develop" || branch.YAML != "ref: develop" {
		t.Fatalf("unexpected branch source: %+v", branch)
	}
	call(session.bind(handleResolve), map[string]any{"yaml": branch.YAML, "variables": map[string]string{"CI_COMMIT_BRANCH": branch.Branch}})

	var graph gitlabci.Output
	if err := json.NewDecoder(call(session.bind(handleRunGraph), map[string]any{"pipeline_id": 77}).Body).Decode(&graph); err != nil {
		t.Fatal(err)
	}
	run := graph.Run
	if run == nil || run.ProjectID != 20 || run.ID != 77 || run.Ref != "refs/merge-requests/3/head" ||
		run.StartedAt == nil || run.FinishedAt == nil || run.Duration == nil || *run.Duration != 65 ||
		run.StartedAt.Sub(run.CreatedAt).Seconds() != 120 || run.FinishedAt.Sub(*run.StartedAt).Seconds() != 65 {
		t.Fatalf("incorrect run or timing after switching projects: %+v", run)
	}
}

func TestSourceRejectsCrossOriginSwitches(t *testing.T) {
	session := &projectSession{}
	request := httptest.NewRequest("POST", "http://127.0.0.1/api/source", nil)
	request.Header.Set("Origin", "https://another.example")
	recorder := httptest.NewRecorder()
	session.switchSource(recorder, request)
	if recorder.Code != http.StatusForbidden {
		t.Fatalf("expected forbidden, got %d", recorder.Code)
	}
}
