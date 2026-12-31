package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type artifactRequest struct {
	ProjectID int    `json:"project_id"`
	JobID     int    `json:"job_id"`
	Path      string `json:"path"`
	Page      int    `json:"page"`
}

func (input artifactRequest) valid() bool {
	if input.ProjectID <= 0 || input.JobID <= 0 || len(input.Path) > 4096 || strings.Contains(input.Path, `\`) || strings.ContainsFunc(input.Path, unicode.IsControl) {
		return false
	}
	return input.Path == "" || (path.Clean(input.Path) == input.Path && input.Path != "." && input.Path != ".." &&
		!strings.HasPrefix(input.Path, "../") && !strings.HasPrefix(input.Path, "/"))
}

func readArtifactRequest(writer http.ResponseWriter, request *http.Request) (artifactRequest, bool) {
	var input artifactRequest
	if request.Method != http.MethodPost {
		http.Error(writer, "method not allowed", http.StatusMethodNotAllowed)
		return input, false
	}
	contentType, _, _ := mime.ParseMediaType(request.Header.Get("Content-Type"))
	if contentType != "application/json" {
		http.Error(writer, "JSON required", http.StatusUnsupportedMediaType)
		return input, false
	}
	if err := json.NewDecoder(http.MaxBytesReader(writer, request.Body, 8192)).Decode(&input); err != nil || !input.valid() {
		http.Error(writer, "valid project, job and relative artifact path required", http.StatusBadRequest)
		return input, false
	}
	writer.Header().Set("Cache-Control", "no-store")
	return input, true
}

func handleArtifacts(opts Options) http.HandlerFunc {
	return func(writer http.ResponseWriter, request *http.Request) {
		input, ok := readArtifactRequest(writer, request)
		if !ok {
			return
		}
		if input.Page < 0 || input.Page > 1000 {
			http.Error(writer, "invalid page", http.StatusBadRequest)
			return
		}
		entries, more, err := opts.GitLab.ListArtifacts(request.Context(), input.ProjectID, input.JobID, input.Path, max(1, input.Page))
		if err != nil {
			writeAPIError(writer, err)
			return
		}
		writeJSON(writer, map[string]any{"entries": entries, "has_more": more})
	}
}

func isTextArtifact(filename string) bool {
	switch strings.ToLower(path.Ext(filename)) {
	case ".txt", ".text", ".log", ".yaml", ".yml", ".json", ".jsonl", ".xml", ".html", ".htm", ".csv", ".tsv", ".md", ".toml", ".ini", ".cfg", ".conf", ".properties", ".svg", ".sql", ".diff", ".patch":
		return true
	default:
		return false
	}
}

func handleArtifactPreview(opts Options) http.HandlerFunc {
	return func(writer http.ResponseWriter, request *http.Request) {
		input, ok := readArtifactRequest(writer, request)
		if !ok {
			return
		}
		if !isTextArtifact(input.Path) {
			http.Error(writer, "no text preview for this file type; use Download", http.StatusUnsupportedMediaType)
			return
		}
		ctx, cancel := context.WithTimeout(request.Context(), 30*time.Second)
		defer cancel()
		response, err := opts.GitLab.OpenArtifact(ctx, input.ProjectID, input.JobID, input.Path)
		if err != nil {
			writeAPIError(writer, err)
			return
		}
		defer func() { _ = response.Body.Close() }()
		const previewLimit = 1 << 20
		content, err := io.ReadAll(io.LimitReader(response.Body, previewLimit+1))
		if err != nil {
			writeAPIError(writer, err)
			return
		}
		truncated := len(content) > previewLimit
		if truncated {
			content = content[:previewLimit]
			for trim := 0; trim < utf8.UTFMax-1 && !utf8.Valid(content); trim++ {
				content = content[:len(content)-1]
			}
		}
		if bytes.IndexByte(content, 0) >= 0 || !utf8.Valid(content) {
			http.Error(writer, "file is not UTF-8 text; use Download", http.StatusUnsupportedMediaType)
			return
		}
		writeJSON(writer, map[string]any{"text": string(content), "truncated": truncated})
	}
}

func handleArtifactDownload(opts Options) http.HandlerFunc {
	return func(writer http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			http.Error(writer, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if site := request.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
			http.Error(writer, "open the download from glvis", http.StatusForbidden)
			return
		}
		query := request.URL.Query()
		projectID, _ := strconv.Atoi(query.Get("project_id"))
		jobID, _ := strconv.Atoi(query.Get("job_id"))
		input := artifactRequest{ProjectID: projectID, JobID: jobID, Path: query.Get("path")}
		if !input.valid() {
			http.Error(writer, "valid project, job and relative artifact path required", http.StatusBadRequest)
			return
		}
		response, err := opts.GitLab.OpenArtifact(request.Context(), input.ProjectID, input.JobID, input.Path)
		if err != nil {
			writeAPIError(writer, err)
			return
		}
		defer func() { _ = response.Body.Close() }()

		filename := path.Base(input.Path)
		if input.Path == "" {
			filename = fmt.Sprintf("gitlab-job-%d-artifacts.zip", input.JobID)
			if _, params, err := mime.ParseMediaType(response.Header.Get("Content-Disposition")); err == nil {
				if name := params["filename"]; name != "" && !strings.ContainsAny(name, `/\`) && !strings.ContainsFunc(name, unicode.IsControl) && name != "." && name != ".." {
					filename = name
				}
			}
		}
		writer.Header().Set("Cache-Control", "no-store")
		writer.Header().Set("Content-Type", "application/octet-stream")
		writer.Header().Set("X-Content-Type-Options", "nosniff")
		writer.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename}))
		if response.ContentLength >= 0 {
			writer.Header().Set("Content-Length", strconv.FormatInt(response.ContentLength, 10))
		}
		_, _ = io.Copy(writer, response.Body)
	}
}
