package gitlab

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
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
			_, _ = fmt.Fprint(writer, `[{"id":15,"source":"push"},{"id":16}]`)
		case projectPath + "/merge_requests":
			if request.URL.Query().Get("source_branch") != branch {
				t.Errorf("incorrect source branch: %s", request.URL.RawQuery)
			}
			_, _ = fmt.Fprint(writer, `[{"iid":4,"source_project_id":10,"target_project_id":10},{"iid":5,"source_project_id":11,"target_project_id":10}]`)
		case "/api/v4/projects/10/merge_requests/4/pipelines":
			_, _ = fmt.Fprint(writer, `[{"id":17,"ref":"refs/merge-requests/4/head"},{"id":16,"ref":"refs/merge-requests/4/head"}]`)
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
	if !reflect.DeepEqual(ids, []int{17, 16, 15}) {
		t.Fatalf("incorrect pipeline order or duplicates: %v", ids)
	}
	if runs[0].Source != "merge_request_event" || runs[1].Source != "merge_request_event" {
		t.Fatalf("MR source not marked: %+v", runs)
	}
}
