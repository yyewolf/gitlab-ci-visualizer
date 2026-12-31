package server

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/yyewolf/gitlab-ci-visualizer/internal/gitlab"
)

type projectSource struct {
	options  Options
	branches []gitlab.Branch
	branch   string
	remote   *string
	notice   string
	switched bool
}

type projectSession struct {
	mu      sync.RWMutex
	version int
	current projectSource
}

func (session *projectSession) snapshot() (projectSource, int) {
	session.mu.RLock()
	defer session.mu.RUnlock()
	return session.current, session.version
}

func (session *projectSession) bind(handler func(Options) http.HandlerFunc) http.HandlerFunc {
	return func(writer http.ResponseWriter, request *http.Request) {
		source, _ := session.snapshot()
		handler(source.options)(writer, request)
	}
}

func (session *projectSession) watch(writer http.ResponseWriter, request *http.Request) {
	source, _ := session.snapshot()
	if source.remote != nil {
		source.options.File = ""
	}
	handleWatch(source.options)(writer, request)
}

func (session *projectSession) initial(writer http.ResponseWriter, request *http.Request) {
	source, _ := session.snapshot()
	if source.switched && !allowedSourceRequest(request) {
		http.Error(writer, "open the project in the local glvis window", http.StatusForbidden)
		return
	}
	result, err := source.initial()
	if err != nil {
		http.Error(writer, err.Error(), http.StatusInternalServerError)
		return
	}
	writer.Header().Set("Cache-Control", "no-store")
	writeJSON(writer, result)
}

func (source projectSource) initial() (initialResponse, error) {
	options := source.options
	project := gitlab.DetectProjectFromDir(workDir(options))
	result := initialResponse{
		File: options.File, Branch: source.branch, Branches: source.branches,
		GitLabAvailable: options.GitLab.Configured() && project != "",
		GitLabProject:   project, GitLabProjectURL: gitlab.ProjectWebURL(options.GitLab.URL, project),
		Notice: source.notice, Switched: source.switched,
	}
	if result.Branch == "" {
		result.Branch = currentBranch(workDir(options))
	}
	if result.GitLabAvailable {
		result.GitLabInstance = options.GitLab.URL
	}
	if source.remote != nil {
		result.YAML = *source.remote
	} else if options.File != "" {
		content, err := readSourceFile(options.File)
		if err != nil {
			return initialResponse{}, err
		}
		result.YAML = content
	}
	return result, nil
}

func allowedSourceRequest(request *http.Request) bool {
	host := request.Host
	if value, _, err := net.SplitHostPort(host); err == nil {
		host = value
	}
	origin := request.Header.Get("Origin")
	return (strings.EqualFold(host, "localhost") || net.ParseIP(strings.Trim(host, "[]")).IsLoopback()) &&
		(origin == "" || origin == "http://"+request.Host || origin == "https://"+request.Host)
}

func (session *projectSession) switchSource(writer http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodPost {
		http.Error(writer, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !allowedSourceRequest(request) {
		http.Error(writer, "switch workspaces from the local glvis window", http.StatusForbidden)
		return
	}
	contentType, _, _ := mime.ParseMediaType(request.Header.Get("Content-Type"))
	if contentType != "application/json" {
		http.Error(writer, "JSON required", http.StatusUnsupportedMediaType)
		return
	}
	var input struct {
		File   string `json:"file"`
		Branch string `json:"branch"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(writer, request.Body, 8192)).Decode(&input); err != nil || (input.File == "") == (input.Branch == "") {
		http.Error(writer, "provide a local YAML path or a branch", http.StatusBadRequest)
		return
	}
	source, version := session.snapshot()
	ctx, cancel := context.WithTimeout(request.Context(), 30*time.Second)
	defer cancel()
	var err error
	if input.File != "" {
		source, err = source.openFile(ctx, input.File)
	} else {
		err = source.readBranch(ctx, input.Branch)
	}
	if err != nil {
		http.Error(writer, err.Error(), http.StatusBadRequest)
		return
	}
	result, err := source.initial()
	if err != nil {
		http.Error(writer, err.Error(), http.StatusBadRequest)
		return
	}
	session.mu.Lock()
	if session.version != version {
		session.mu.Unlock()
		http.Error(writer, "project context changed; try again", http.StatusConflict)
		return
	}
	session.current = source
	session.version++
	session.mu.Unlock()
	writer.Header().Set("Cache-Control", "no-store")
	writeJSON(writer, result)
}

func absoluteSourcePath(name string) (string, error) {
	if strings.HasPrefix(name, "~/") || strings.HasPrefix(name, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		name = filepath.Join(home, name[2:])
	}
	if !filepath.IsAbs(name) {
		return "", fmt.Errorf("enter an absolute path or a path starting with ~/")
	}
	return name, nil
}

func isYAMLPath(name string) bool {
	extension := strings.ToLower(filepath.Ext(name))
	return extension == ".yaml" || extension == ".yml"
}

func (source projectSource) openFile(ctx context.Context, name string) (projectSource, error) {
	name, err := absoluteSourcePath(name)
	if err != nil {
		return projectSource{}, err
	}
	name, err = filepath.EvalSymlinks(name)
	if err != nil {
		return projectSource{}, err
	}
	if !isYAMLPath(name) {
		return projectSource{}, fmt.Errorf("choose a .yml or .yaml file")
	}
	if _, err := readSourceFile(name); err != nil {
		return projectSource{}, err
	}
	options := source.options
	options.File, options.WorkDir = name, filepath.Dir(name)
	if root, err := exec.CommandContext(ctx, "git", "-C", options.WorkDir, "rev-parse", "--show-toplevel").Output(); err == nil {
		options.WorkDir = strings.TrimSpace(string(root))
	}
	if options.GitLabForDir != nil {
		options.GitLab = options.GitLabForDir(options.WorkDir)
	} else if instance := gitlab.DetectInstanceFromDir(options.WorkDir); instance != options.GitLab.URL {
		options.GitLab = gitlab.Config{URL: instance}
	}
	next := projectSource{options: options, switched: true}
	project := gitlab.DetectProjectFromDir(options.WorkDir)
	if project == "" || !options.GitLab.Configured() {
		if project != "" {
			next.notice = "No GitLab credentials for this project. Using the checkout's YAML and branch."
		}
		return next, nil
	}
	branches, err := options.GitLab.Branches(ctx, project)
	if err != nil {
		next.notice = "Couldn't load GitLab branches. Using the checkout's YAML and branch."
		return next, nil
	}
	next.branches = branches
	if branch := preferredBranch(branches); branch != "" {
		if err := next.readBranch(ctx, branch); err != nil {
			next.notice = "The selected YAML isn't available on " + branch + ". Using the checkout's file; choose another branch to try again."
		}
	}
	return next, nil
}

func (source *projectSource) readBranch(ctx context.Context, branch string) error {
	if !source.switched || !slices.ContainsFunc(source.branches, func(item gitlab.Branch) bool { return item.Name == branch }) {
		return fmt.Errorf("choose a branch listed for the loaded project")
	}
	options := source.options
	file, err := filepath.Rel(options.WorkDir, options.File)
	if err != nil {
		return err
	}
	project := gitlab.DetectProjectFromDir(options.WorkDir)
	content, err := options.GitLab.BranchConfiguration(ctx, project, filepath.ToSlash(file), branch)
	if err != nil {
		return fmt.Errorf("couldn't load the CI file from %s: %w", branch, err)
	}
	source.branch, source.remote, source.notice = branch, &content, ""
	return nil
}

func preferredBranch(branches []gitlab.Branch) string {
	var protected, defaultBranch string
	for _, branch := range branches {
		if branch.Default && branch.Protected {
			return branch.Name
		}
		if branch.Default {
			defaultBranch = branch.Name
		}
		if branch.Protected && (protected == "" || branch.Name < protected) {
			protected = branch.Name
		}
	}
	if protected != "" {
		return protected
	}
	return defaultBranch
}

func readSourceFile(name string) (string, error) {
	info, err := os.Stat(name)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() || info.Size() > 2<<20 {
		return "", fmt.Errorf("choose a regular YAML file no larger than 2 MiB")
	}
	file, err := os.Open(name)
	if err != nil {
		return "", err
	}
	defer func() { _ = file.Close() }()
	body, err := io.ReadAll(io.LimitReader(file, (2<<20)+1))
	if len(body) > 2<<20 {
		return "", fmt.Errorf("the YAML file exceeds the 2 MiB preview limit")
	}
	return string(body), err
}
