package gitlab

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type RunArtifact struct {
	Name string `json:"filename"`
	Type string `json:"file_type"`
	Size int64  `json:"size"`
}

type ArtifactEntry struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Type string `json:"type"`
	Size int64  `json:"size"`
}

func (c Config) ListArtifacts(ctx context.Context, projectID, jobID int, directory string, page int) ([]ArtifactEntry, bool, error) {
	endpoint := fmt.Sprintf("/projects/%d/jobs/%d/artifacts/tree", projectID, jobID)
	query := url.Values{"per_page": {"100"}, "page": {strconv.Itoa(page)}}
	if directory != "" {
		query.Set("path", directory)
	}
	entries := []ArtifactEntry{}
	headers, err := c.runGET(ctx, endpoint, query, &entries)
	if err != nil {
		return nil, false, err
	}
	more := headers.Get("X-Next-Page") != "" || (len(headers.Values("X-Next-Page")) == 0 && len(entries) == 100)
	return entries, more, nil
}

func (c Config) OpenArtifact(ctx context.Context, projectID, jobID int, artifactPath string) (*http.Response, error) {
	endpoint := fmt.Sprintf("/api/v4/projects/%d/jobs/%d/artifacts", projectID, jobID)
	if artifactPath != "" {
		segments := strings.Split(artifactPath, "/")
		for index, segment := range segments {
			segments[index] = url.PathEscape(segment)
		}
		endpoint += "/" + strings.Join(segments, "/")
	}
	return c.runRequestWithTimeout(ctx, http.MethodGet, endpoint, nil, 15*time.Minute)
}
