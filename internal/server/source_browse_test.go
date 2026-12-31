package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestBrowseSourceListsFoldersAndYAML(t *testing.T) {
	root := t.TempDir()
	directory := filepath.Join(root, "checkout", "ci")
	folder := filepath.Join(directory, "templates")
	if err := os.MkdirAll(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{".gitlab-ci.yml", "child.YAML", "notes.txt"} {
		if err := os.WriteFile(filepath.Join(directory, name), []byte("fixture contents"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	session := &projectSession{current: projectSource{options: Options{
		WorkDir: filepath.Dir(directory), File: filepath.Join(directory, ".gitlab-ci.yml"),
	}}}
	browse := func(path string) sourceListing {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"directory": path})
		request := httptest.NewRequest(http.MethodPost, "http://127.0.0.1/api/source/browse", strings.NewReader(string(body)))
		request.RemoteAddr = "127.0.0.1:1234"
		request.Header.Set("Origin", "http://127.0.0.1")
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		session.browseSource(response, request)
		if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" || strings.Contains(response.Body.String(), "fixture contents") {
			t.Fatalf("unexpected response: %d %s", response.Code, response.Body.String())
		}
		var listing sourceListing
		if err := json.NewDecoder(response.Body).Decode(&listing); err != nil {
			t.Fatal(err)
		}
		return listing
	}
	listing := browse("")
	want := []sourceEntry{
		{Name: "templates", Path: folder, IsDirectory: true},
		{Name: ".gitlab-ci.yml", Path: filepath.Join(directory, ".gitlab-ci.yml")},
		{Name: "child.YAML", Path: filepath.Join(directory, "child.YAML")},
	}
	if listing.Directory != directory || listing.Parent != filepath.Dir(directory) || !reflect.DeepEqual(listing.Entries, want) {
		t.Fatalf("unexpected listing: %+v", listing)
	}
	child := browse(folder)
	if child.Directory != folder || child.Parent != directory || child.Entries == nil || len(child.Entries) != 0 {
		t.Fatalf("unexpected child listing: %+v", child)
	}
	if source, version := session.snapshot(); version != 0 || source.options.File != want[1].Path {
		t.Fatal("browsing should not change the active source")
	}
}

func TestBrowseSourceRequiresLocalSameOriginJSON(t *testing.T) {
	for _, test := range []struct {
		name, method, host, peer, origin, contentType string
		status                                        int
	}{
		{"remote peer", "POST", "localhost", "192.0.2.10:1234", "", "application/json", http.StatusForbidden},
		{"external host", "POST", "example.test", "127.0.0.1:1234", "", "application/json", http.StatusForbidden},
		{"external origin", "POST", "localhost", "127.0.0.1:1234", "https://example.test", "application/json", http.StatusForbidden},
		{"non-JSON", "POST", "localhost", "127.0.0.1:1234", "", "text/plain", http.StatusUnsupportedMediaType},
		{"GET", "GET", "localhost", "127.0.0.1:1234", "", "", http.StatusMethodNotAllowed},
	} {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest(test.method, "http://"+test.host+"/api/source/browse", strings.NewReader("{}"))
			request.RemoteAddr = test.peer
			request.Header.Set("Origin", test.origin)
			request.Header.Set("Content-Type", test.contentType)
			response := httptest.NewRecorder()
			session := &projectSession{}
			session.browseSource(response, request)
			if response.Code != test.status {
				t.Fatalf("status %d, want %d", response.Code, test.status)
			}
		})
	}
}
