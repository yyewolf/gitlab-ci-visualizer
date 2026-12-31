package server

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/yyewolf/gitlab-ci-visualizer/internal/gitlab"
	"github.com/yyewolf/gitlab-ci-visualizer/internal/gitlabci"
)

// Options configures a server instance.
type Options struct {
	// Addr is the listen address. Use ":0" (the default) for a random free port.
	Addr string
	// WebFS serves the built frontend (expects a "web/dist" subtree).
	WebFS fs.FS
	// SamplesFS serves sample YAML files (expects a "samples" subtree).
	SamplesFS fs.FS
	// File is the autodetected/--file .gitlab-ci.yml path, surfaced via
	// /api/initial so the frontend can self-load. May be empty.
	File string
	// GitLab is the instance + token used for include/downstream resolution.
	GitLab       gitlab.Config
	GitLabForDir func(string) gitlab.Config
	// WorkDir is the directory used for git-based project detection and for
	// resolving local trigger:include files. Defaults to the process CWD.
	WorkDir string
}

// initialResponse is what GET /api/initial returns to the frontend.
type initialResponse struct {
	YAML   string `json:"yaml"`
	Branch string `json:"branch"`
	File   string `json:"file"`
	// GitLabAvailable is true when the server can resolve includes/downstream:
	// a token is configured and the repo maps to a detectable project. The
	// frontend uses this to default to GitLab-resolved analysis.
	GitLabAvailable  bool            `json:"gitlab_available"`
	GitLabInstance   string          `json:"gitlab_instance,omitempty"`
	GitLabProject    string          `json:"gitlab_project,omitempty"`
	GitLabProjectURL string          `json:"gitlab_project_url,omitempty"`
	Branches         []gitlab.Branch `json:"branches,omitempty"`
	Switched         bool            `json:"switched,omitempty"`
	Notice           string          `json:"notice,omitempty"`
}

// Serve binds a listener and runs the HTTP server until ctx is cancelled.
// It returns the URL it is serving on via the started callback once the
// listener is bound (so callers can open a browser on the actual port).
func Serve(ctx context.Context, opts Options, started func(url string)) error {
	if opts.Addr == "" {
		opts.Addr = "127.0.0.1:0"
	}

	ln, err := net.Listen("tcp", opts.Addr)
	if err != nil {
		return fmt.Errorf("listen: %w", err)
	}

	session := &projectSession{current: projectSource{options: opts}}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/analyze", handleAnalyze)
	mux.HandleFunc("/api/initial", session.initial)
	mux.HandleFunc("/api/source", session.switchSource)
	mux.HandleFunc("/api/source/browse", session.browseSource)
	mux.HandleFunc("/api/resolve", session.bind(handleResolve))
	mux.HandleFunc("/api/downstream", session.bind(handleDownstream))
	mux.HandleFunc("/api/runs/branches", session.bind(handleRunBranches))
	mux.HandleFunc("/api/runs/list", session.bind(handleListRuns))
	mux.HandleFunc("/api/runs/graph", session.bind(handleRunGraph))
	mux.HandleFunc("/api/runs/trace", session.bind(handleJobTrace))
	mux.HandleFunc("/api/runs/artifacts", session.bind(handleArtifacts))
	mux.HandleFunc("/api/runs/artifact-preview", session.bind(handleArtifactPreview))
	mux.HandleFunc("/api/runs/artifact-download", session.bind(handleArtifactDownload))
	mux.HandleFunc("/api/watch", session.watch)

	// Sample YAML files.
	mux.HandleFunc("/samples/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		http.FileServer(http.FS(opts.SamplesFS)).ServeHTTP(w, r)
	})

	// Frontend (SPA).
	distSub, err := fs.Sub(opts.WebFS, "web/dist")
	if err != nil {
		return fmt.Errorf("web/dist embed: %w", err)
	}
	mux.Handle("/", http.FileServer(http.FS(distSub)))

	srv := &http.Server{Handler: mux}

	url := fmt.Sprintf("http://%s", ln.Addr().String())
	log.Printf("listening on %s", url)
	if started != nil {
		started(url)
	}

	go func() {
		<-ctx.Done()
		_ = srv.Close()
	}()

	if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
		return err
	}
	return nil
}

func handleAnalyze(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
	w.Header().Set("Access-Control-Allow-Methods", "POST, OPTIONS")

	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var input gitlabci.Input
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	result, err := gitlabci.Analyze(input)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(result); err != nil {
		log.Printf("encode response: %v", err)
	}
}

// handleWatch streams Server-Sent Events whenever the watched file changes.
// It polls the file's modification time (no extra dependencies) and emits a
// "change" event so the frontend can re-fetch and re-analyze. If no file is
// configured the stream stays open but idle.
func handleWatch(opts Options) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")

		flusher, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "streaming unsupported", http.StatusInternalServerError)
			return
		}

		// Initial comment so the client knows the stream is live.
		_, _ = fmt.Fprint(w, ":ok\n\n")
		flusher.Flush()

		ticker := time.NewTicker(500 * time.Millisecond)
		defer ticker.Stop()

		var last time.Time
		if opts.File != "" {
			if fi, err := os.Stat(opts.File); err == nil {
				last = fi.ModTime()
			}
		}

		for {
			select {
			case <-r.Context().Done():
				return
			case <-ticker.C:
				if opts.File == "" {
					continue
				}
				fi, err := os.Stat(opts.File)
				if err != nil {
					continue
				}
				if mt := fi.ModTime(); mt.After(last) {
					last = mt
					_, _ = fmt.Fprint(w, "event: change\ndata: {}\n\n")
					flusher.Flush()
				}
			}
		}
	}
}

// currentBranch returns the current git branch, best-effort.
func currentBranch(dir string) string {
	out, err := exec.Command("git", "-C", dir, "branch", "--show-current").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}
