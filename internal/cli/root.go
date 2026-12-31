package cli

import (
	"context"
	"io/fs"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"strings"

	"github.com/spf13/cobra"

	"github.com/yyewolf/gitlab-ci-visualizer/internal/auth"
	"github.com/yyewolf/gitlab-ci-visualizer/internal/gitlab"
	"github.com/yyewolf/gitlab-ci-visualizer/internal/server"
)

// Assets bundles the embedded filesystems injected from package main.
type Assets struct {
	WebFS     fs.FS
	SamplesFS fs.FS
}

// Execute is the CLI entrypoint. assets carries the embedded frontend/samples.
func Execute(assets Assets) error {
	var (
		file      string
		addr      string
		noBrowser bool
	)

	root := &cobra.Command{
		Use:   "glvis",
		Short: "Visualize and simulate GitLab CI pipelines",
		Long: "glvis starts a local server, analyzes the .gitlab-ci.yml in the " +
			"current directory (or --file), and opens it in your browser.",
		RunE: func(cmd *cobra.Command, args []string) error {
			resolved := resolveFile(file)
			workDir := workDirFor(resolved)

			ctx, stop := signal.NotifyContext(context.Background(),
				os.Interrupt, syscall.SIGTERM)
			defer stop()

			opts := server.Options{
				Addr:         addr,
				WebFS:        assets.WebFS,
				SamplesFS:    assets.SamplesFS,
				File:         resolved,
				WorkDir:      workDir,
				GitLab:       gitlabConfig(workDir),
				GitLabForDir: gitlabConfigForDir,
			}

			return server.Serve(ctx, opts, func(url string) {
				if !noBrowser && os.Getenv("GLVIS_NO_BROWSER") == "" {
					_ = openBrowser(url)
				}
			})
		},
	}

	root.Flags().StringVar(&file, "file", "", "path to a .gitlab-ci.yml (default: autodetect in CWD)")
	root.Flags().StringVar(&addr, "addr", "127.0.0.1:0", "listen address (\":0\" picks a random free port)")
	root.Flags().BoolVar(&noBrowser, "no-browser", false, "do not open the browser on start")

	root.AddCommand(loginCmd())
	root.AddCommand(authCmd())

	return root.Execute()
}

// gitlabConfig resolves the GitLab instance + token for the repo in dir, so
// that analyzing a CI in a repo hosted on an instance you're logged into
// resolves includes automatically.
//
// Precedence:
//  1. GLVIS_GITLAB_TOKEN (+ GLVIS_GITLAB_URL) env vars — how the VSCode
//     extension hands a per-launch token to the spawned server.
//  2. The instance derived from the repo's `origin` remote, with credentials
//     loaded from `glvis login` for that instance.
//  3. gitlab.com, unauthenticated.
func gitlabConfig(dir string) gitlab.Config {
	if token := os.Getenv("GLVIS_GITLAB_TOKEN"); token != "" {
		url := strings.TrimRight(os.Getenv("GLVIS_GITLAB_URL"), "/")
		if url == "" {
			url = "https://gitlab.com"
		}
		return gitlab.Config{URL: url, Token: token}
	}

	// Instance precedence: explicit GLVIS_GITLAB_URL override, else the repo's
	// origin remote, else gitlab.com. Credentials are loaded from the shared
	// store (`glvis login`) for whichever instance we land on — this is what
	// lets multiple GitLab instances coexist.
	instance := strings.TrimRight(os.Getenv("GLVIS_GITLAB_URL"), "/")
	if instance == "" {
		instance = gitlab.DetectInstanceFromDir(dir)
	}
	if instance == "" {
		instance = "https://gitlab.com"
	}
	if creds, err := auth.Load(instance); err == nil {
		return gitlab.Config{URL: creds.Instance, Token: creds.Token}
	}
	return gitlab.Config{URL: instance}
}

func gitlabConfigForDir(dir string) gitlab.Config {
	instance := gitlab.DetectInstanceFromDir(dir)
	if instance == "" {
		return gitlab.Config{}
	}
	if configured := gitlabConfig(dir); strings.EqualFold(configured.URL, instance) {
		return configured
	}
	if creds, err := auth.Load(instance); err == nil {
		return gitlab.Config{URL: instance, Token: creds.Token}
	}
	return gitlab.Config{URL: instance}
}

// workDirFor returns the directory used for git-based instance/project
// detection: the resolved file's directory if set, otherwise the CWD.
func workDirFor(file string) string {
	if file != "" {
		return filepath.Dir(file)
	}
	if wd, err := os.Getwd(); err == nil {
		return wd
	}
	return "."
}

// resolveFile returns the explicit --file if given, otherwise the CWD
// .gitlab-ci.yml if it exists, otherwise "".
func resolveFile(file string) string {
	if file != "" {
		return file
	}
	candidate := ".gitlab-ci.yml"
	if _, err := os.Stat(candidate); err == nil {
		abs, err := filepath.Abs(candidate)
		if err == nil {
			return abs
		}
		return candidate
	}
	return ""
}
