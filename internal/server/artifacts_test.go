package server

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/yyewolf/gitlab-ci-visualizer/internal/gitlab"
)

func TestArtifactBrowseAndDownload(t *testing.T) {
	const artifactAPI = "/api/v4/projects/12/jobs/34/artifacts"
	const html = "<script>window.notExecuted = true</script>"
	archive := []byte{0x50, 0x4b, 0x03, 0x04, 0x00, 0xfe}
	remote := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.EscapedPath() {
		case artifactAPI + "/tree":
			if request.URL.Query().Get("path") != "results" || request.URL.Query().Get("page") != "2" {
				t.Errorf("unexpected listing query: %v", request.URL.Query())
			}
			writer.Header().Set("X-Next-Page", "3")
			_, _ = fmt.Fprint(writer, `[{"name":"report a.html","path":"results/report a.html","type":"file","size":40}]`)
		case artifactAPI + "/results/report%20a.html":
			writer.Header().Set("Content-Type", "text/html")
			_, _ = fmt.Fprint(writer, html)
		case artifactAPI + "/results/data.zip", artifactAPI:
			_, _ = writer.Write(archive)
		default:
			t.Errorf("unexpected artifact request: %s", request.URL.EscapedPath())
			http.NotFound(writer, request)
		}
	}))
	defer remote.Close()
	opts := Options{GitLab: gitlab.Config{URL: remote.URL, Token: "fixture-token"}}
	sendJSON := func(handler http.HandlerFunc, body string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		handler(response, request)
		return response
	}

	listing := sendJSON(handleArtifacts(opts), `{"project_id":12,"job_id":34,"path":"results","page":2}`)
	if listing.Code != http.StatusOK || !strings.Contains(listing.Body.String(), `"has_more":true`) {
		t.Fatalf("did not receive a paginated listing: %d %s", listing.Code, listing.Body)
	}
	preview := sendJSON(handleArtifactPreview(opts), `{"project_id":12,"job_id":34,"path":"results/report a.html"}`)
	if preview.Code != http.StatusOK || preview.Header().Get("Content-Type") != "application/json" ||
		!strings.Contains(preview.Body.String(), `\u003cscript\u003e`) {
		t.Fatalf("HTML was not returned as text in JSON: %d", preview.Code)
	}
	for _, query := range []string{"&path=results%2Fdata.zip", ""} {
		request := httptest.NewRequest(http.MethodGet, "/?project_id=12&job_id=34"+query, nil)
		response := httptest.NewRecorder()
		handleArtifactDownload(opts)(response, request)
		if response.Code != http.StatusOK || !bytes.Equal(response.Body.Bytes(), archive) ||
			response.Header().Get("X-Content-Type-Options") != "nosniff" ||
			!strings.HasPrefix(response.Header().Get("Content-Disposition"), "attachment") {
			t.Fatalf("invalid archive download: %d", response.Code)
		}
	}
	unsupported := sendJSON(handleArtifactPreview(opts), `{"project_id":12,"job_id":34,"path":"results/data.zip"}`)
	if unsupported.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("binary preview was not rejected: %d", unsupported.Code)
	}
	invalid := sendJSON(handleArtifactPreview(opts), `{"project_id":12,"job_id":34,"path":"results/../other.html"}`)
	if invalid.Code != http.StatusBadRequest {
		t.Fatalf("invalid archive path was not rejected: %d", invalid.Code)
	}
}
