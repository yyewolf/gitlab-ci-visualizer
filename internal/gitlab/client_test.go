package gitlab

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestProjectWebURL(t *testing.T) {
	if got := ProjectWebURL("https://gitlab.example.test/scm/", "group/child/project"); got != "https://gitlab.example.test/scm/group/child/project" {
		t.Fatalf("unexpected project URL: %q", got)
	}
	for _, instance := range []string{"javascript://example.test", "https://username:credential@example.test", ""} {
		if got := ProjectWebURL(instance, "group/project"); got != "" {
			t.Fatal("unsafe project instance was accepted")
		}
	}
	if got := ProjectWebURL("https://gitlab.example.test", "group/../project"); got != "" {
		t.Fatal("unsafe project path was accepted")
	}
}

func TestLintRetainsMergedYAMLWhenWorkflowBlocksPush(t *testing.T) {
	const ref = "feat/merge-request-only"
	const merged = "test:\n  script: echo merged\n"
	const workflowError = "The pipeline did not run. Review the workflow:rules configuration for the pipeline."

	cases := []struct {
		name       string
		mergedYAML string
		errors     []string
		wantError  bool
	}{
		{"workflow blocks the simulated run", merged, []string{workflowError}, false},
		{"no merged YAML", "", []string{workflowError}, true},
		{"additional configuration error", merged, []string{workflowError, "test job: unknown stage"}, true},
		{"other validation error", merged, []string{"test job: unknown stage"}, true},
	}

	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			gitlab := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				var payload struct {
					Ref    string `json:"ref"`
					DryRun bool   `json:"dry_run"`
				}
				if err := json.NewDecoder(request.Body).Decode(&payload); err != nil || payload.Ref != ref || !payload.DryRun {
					t.Errorf("expected a dry run using ref %q; got %+v, error %v", ref, payload, err)
				}
				_ = json.NewEncoder(writer).Encode(LintResult{MergedYAML: test.mergedYAML, Errors: test.errors})
			}))
			defer gitlab.Close()

			client := Config{URL: gitlab.URL, Token: "test-token"}
			result, err := client.Lint(t.Context(), "include: child.yml", "group/project", ref)
			if (err != nil) != test.wantError {
				t.Fatalf("Lint error = %v; want an error: %t", err, test.wantError)
			}
			if !test.wantError && (result.MergedYAML != merged || result.Valid) {
				t.Fatalf("expected merged YAML without treating the dry run as valid; got %+v", result)
			}
		})
	}
}

func TestDetectProject(t *testing.T) {
	cases := []struct {
		name, remote, want string
	}{
		{"ssh", "git@gitlab.com:group/project.git", "group/project"},
		{"ssh no suffix", "git@gitlab.com:group/sub/project", "group/sub/project"},
		{"https", "https://gitlab.com/group/project.git", "group/project"},
		{"https no suffix", "https://gitlab.com/group/project", "group/project"},
		{"https nested", "https://gitlab.example.com/a/b/c.git", "a/b/c"},
		{"empty", "", ""},
		{"trailing newline", "git@gitlab.com:group/project.git\n", "group/project"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := DetectProject(c.remote); got != c.want {
				t.Errorf("DetectProject(%q) = %q, want %q", c.remote, got, c.want)
			}
		})
	}
}

func TestDetectInstance(t *testing.T) {
	cases := []struct {
		name, remote, want string
	}{
		{"ssh com", "git@gitlab.com:group/project.git", "https://gitlab.com"},
		{"ssh self-hosted", "git@gitlab.example.com:a/b.git", "https://gitlab.example.com"},
		{"https", "https://gitlab.com/group/project.git", "https://gitlab.com"},
		{"https self-hosted", "https://git.acme.io/a/b/c.git", "https://git.acme.io"},
		{"empty", "", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := DetectInstance(c.remote); got != c.want {
				t.Errorf("DetectInstance(%q) = %q, want %q", c.remote, got, c.want)
			}
		})
	}
}
