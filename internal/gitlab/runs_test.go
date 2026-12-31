package gitlab

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"
)

func TestListRunsIncludesMergeRequests(t *testing.T) {
	const branch = "feat/merge"
	const projectPath = "/api/v4/projects/team%2Frepo"
	fakeGitLab := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.EscapedPath() {
		case projectPath:
			_, _ = fmt.Fprint(writer, `{"id":10}`)
		case projectPath + "/pipelines":
			if request.URL.Query().Get("ref") != branch {
				t.Errorf("incorrect branch: %s", request.URL.RawQuery)
			}
			_, _ = fmt.Fprint(writer, `[
				{"id":15,"source":"push","created_at":"2026-12-31T12:00:00Z"},
				{"id":16,"created_at":"2026-12-31T11:00:00Z"}
			]`)
		case projectPath + "/merge_requests":
			if request.URL.Query().Get("source_branch") != branch {
				t.Errorf("incorrect source branch: %s", request.URL.RawQuery)
			}
			_, _ = fmt.Fprint(writer, `[{"iid":4,"source_project_id":10,"target_project_id":10},{"iid":5,"source_project_id":11,"target_project_id":10}]`)
		case "/api/v4/projects/10/merge_requests/4/pipelines":
			_, _ = fmt.Fprint(writer, `[
				{"id":16,"ref":"refs/merge-requests/4/head","created_at":"2026-12-31T11:00:00Z"},
				{"id":17,"ref":"refs/merge-requests/4/head","created_at":"2026-12-31T12:00:00Z"}
			]`)
		default:
			t.Errorf("unexpected GitLab request: %s", request.URL)
			http.NotFound(writer, request)
		}
	}))
	defer fakeGitLab.Close()
	client := Config{URL: fakeGitLab.URL, Token: "test"}
	runs, err := client.ListRuns(t.Context(), "team/repo", branch)
	if err != nil {
		t.Fatal(err)
	}
	var ids []int
	for _, run := range runs {
		ids = append(ids, run.ID)
		if run.ProjectID != 10 {
			t.Errorf("incorrect project ID: %+v", run)
		}
	}
	if !reflect.DeepEqual(ids, []int{17, 15, 16}) {
		t.Fatalf("incorrect pipeline order or duplicates: %v", ids)
	}
	if runs[0].Source != "merge_request_event" || runs[1].Source != "push" || runs[2].Source != "merge_request_event" {
		t.Fatalf("MR source not marked: %+v", runs)
	}
}

func TestListRecentRunsAcrossRefs(t *testing.T) {
	const projectPath = "/api/v4/projects/team%2Frepo"
	fakeGitLab := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.EscapedPath() {
		case projectPath:
			_, _ = fmt.Fprint(writer, `{"id":10}`)
		case projectPath + "/pipelines":
			query := request.URL.Query()
			if query.Has("ref") || query.Get("per_page") != "10" || query.Get("sort") != "desc" || query.Get("order_by") != "id" {
				t.Errorf("unexpected recent runs query: %s", query.Encode())
			}
			var runs []PipelineRun
			refs := []string{"main", "feat/queue", "refs/merge-requests/4/head"}
			for index := range 12 {
				runs = append(runs, PipelineRun{
					ID: index + 100, Ref: refs[index%len(refs)], CreatedAt: time.Unix(int64(index), 0),
				})
			}
			_ = json.NewEncoder(writer).Encode(runs)
		default:
			t.Errorf("unexpected GitLab request: %s", request.URL)
			http.NotFound(writer, request)
		}
	}))
	defer fakeGitLab.Close()
	client := Config{URL: fakeGitLab.URL, Token: "test"}
	runs, err := client.ListRecentRuns(t.Context(), "team/repo")
	if err != nil {
		t.Fatal(err)
	}
	if len(runs) != 10 {
		t.Fatalf("got %d runs, want 10", len(runs))
	}
	for index, run := range runs {
		if run.ID != 111-index || run.ProjectID != 10 {
			t.Fatalf("incorrect order or project at index %d: %+v", index, run)
		}
	}
	if runs[0].Ref != "refs/merge-requests/4/head" || runs[1].Ref != "feat/queue" || runs[2].Ref != "main" {
		t.Fatalf("expected MR and branch refs, got %s, %s, %s", runs[0].Ref, runs[1].Ref, runs[2].Ref)
	}
}
