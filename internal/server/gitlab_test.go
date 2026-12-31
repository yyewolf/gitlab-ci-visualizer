package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/yyewolf/gitlab-ci-visualizer/internal/gitlab"
)

func TestDownstreamResolvedRef(t *testing.T) {
	for _, ref := range []string{"test-74", ""} {
		t.Run(fmt.Sprintf("ref=%q", ref), func(t *testing.T) {
			expected := ref
			if expected == "" {
				expected = "develop"
			}
			const projectPath = "/api/v4/projects/org%2Fchild"
			config := fmt.Sprintf("child:\n  script: echo hello\n  rules:\n    - if: $CI_COMMIT_BRANCH == %q\n", expected)
			fakeGitLab := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				switch request.URL.EscapedPath() {
				case projectPath:
					if ref != "" {
						t.Error("should not look up default branch when a ref is explicit")
					}
					_, _ = fmt.Fprint(writer, `{"default_branch":"develop"}`)
				case projectPath + "/repository/files/.gitlab-ci.yml/raw":
					if got := request.URL.Query().Get("ref"); got != expected {
						t.Errorf("raw file ref = %q, want %q", got, expected)
					}
					_, _ = fmt.Fprint(writer, config)
				case projectPath + "/ci/lint":
					var payload map[string]any
					if err := json.NewDecoder(request.Body).Decode(&payload); err != nil || payload["ref"] != expected {
						t.Errorf("unexpected lint request: %v (%v)", payload, err)
					}
					_ = json.NewEncoder(writer).Encode(map[string]any{"valid": true, "merged_yaml": config})
				default:
					http.NotFound(writer, request)
				}
			}))
			defer fakeGitLab.Close()

			body := fmt.Sprintf(`{"trigger":{"project":"org/child","branch":%q},"variables":{"CI_COMMIT_BRANCH":"parent"}}`, ref)
			request := httptest.NewRequest("POST", "/api/downstream", strings.NewReader(body))
			response := httptest.NewRecorder()
			handleDownstream(Options{GitLab: gitlab.Config{URL: fakeGitLab.URL, Token: "test"}})(response, request)
			if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"enabled":true`) {
				t.Fatalf("downstream analysis failed: %d %s", response.Code, response.Body.String())
			}
		})
	}
}
