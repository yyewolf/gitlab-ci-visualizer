package gitlab

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

type PipelineRun struct {
	ID         int       `json:"id"`
	ProjectID  int       `json:"project_id"`
	Ref        string    `json:"ref"`
	Status     string    `json:"status"`
	Source     string    `json:"source,omitempty"`
	CreatedAt  time.Time `json:"created_at"`
	WebURL     string    `json:"web_url"`
	Project    string    `json:"project,omitempty"`
	ProjectURL string    `json:"project_url,omitempty"`
	SHA        string    `json:"sha,omitempty"`
	IID        int       `json:"iid,omitempty"`
	Tag        bool      `json:"tag,omitempty"`
}

type RunJob struct {
	ID         int           `json:"id"`
	Name       string        `json:"name"`
	Stage      string        `json:"stage"`
	Status     string        `json:"status"`
	WebURL     string        `json:"web_url"`
	Downstream *PipelineRun  `json:"downstream_pipeline"`
	Artifacts  []RunArtifact `json:"artifacts"`
	Archive    *struct {
		Name string `json:"filename"`
		Size int64  `json:"size"`
	} `json:"artifacts_file"`
	ArtifactsExpireAt string `json:"artifacts_expire_at"`
}

func (c Config) runGET(ctx context.Context, path string, query url.Values, dest any) (http.Header, error) {
	endpoint := "/api/v4" + path
	if len(query) > 0 {
		endpoint += "?" + query.Encode()
	}
	response, err := c.runRequest(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = response.Body.Close() }()
	return response.Header, json.NewDecoder(response.Body).Decode(dest)
}

func (c Config) runRequest(ctx context.Context, method, path string, body io.Reader) (*http.Response, error) {
	return c.runRequestWithTimeout(ctx, method, path, body, 30*time.Second)
}

func (c Config) runRequestWithTimeout(ctx context.Context, method, path string, body io.Reader, timeout time.Duration) (*http.Response, error) {
	if !c.Configured() {
		return nil, &APIError{Status: http.StatusUnauthorized, Message: "no GitLab token configured; run `glvis login`"}
	}
	request, err := http.NewRequestWithContext(ctx, method, c.URL+path, body)
	if err != nil {
		return nil, err
	}
	request.Header.Set("PRIVATE-TOKEN", c.Token)
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	client := c.httpClient()
	client.Timeout = timeout
	client.CheckRedirect = func(next *http.Request, previous []*http.Request) error {
		if next.URL.Host != previous[0].URL.Host || next.URL.Scheme != previous[0].URL.Scheme {
			return http.ErrUseLastResponse
		}
		if len(previous) >= 10 {
			return http.ErrUseLastResponse
		}
		return nil
	}
	response, err := client.Do(request)
	if err != nil {
		return nil, &APIError{Message: "could not reach GitLab: " + err.Error()}
	}
	if response.StatusCode != http.StatusOK {
		_ = response.Body.Close()
		return nil, &APIError{Status: response.StatusCode, Message: fmt.Sprintf("could not read GitLab data (HTTP %d)", response.StatusCode)}
	}
	return response, nil
}

func (c Config) safeRunURL(raw string) string {
	base, baseErr := url.Parse(c.URL)
	link, linkErr := url.Parse(raw)
	if baseErr != nil || linkErr != nil || link.Host != base.Host || link.Scheme != base.Scheme || link.User != nil {
		return ""
	}
	return raw
}

func (c Config) normalizeRun(run *PipelineRun, projectID int) {
	run.WebURL = c.safeRunURL(run.WebURL)
	run.ProjectURL = ""
	if run.ProjectID == 0 {
		run.ProjectID = projectID
	}
	if link, err := url.Parse(run.WebURL); err == nil {
		path, _, found := strings.Cut(strings.TrimPrefix(link.Path, "/"), "/-/pipelines/")
		if found {
			run.Project = path
			link.Path, link.RawPath, link.RawQuery, link.Fragment = "/"+path, "", "", ""
			link.ForceQuery = false
			if link.Scheme == "https" || link.Scheme == "http" {
				run.ProjectURL = link.String()
			}
		}
	}
}

func (c Config) ListRuns(ctx context.Context, project, branch string) ([]PipelineRun, error) {
	projectPath := "/projects/" + url.PathEscape(project)
	var info struct {
		ID int `json:"id"`
	}
	if _, err := c.runGET(ctx, projectPath, nil, &info); err != nil {
		return nil, err
	}
	var runs []PipelineRun
	if _, err := c.runGET(ctx, projectPath+"/pipelines", url.Values{
		"ref": {branch}, "order_by": {"id"}, "sort": {"desc"}, "per_page": {"25"},
	}, &runs); err != nil {
		return nil, err
	}
	var mergeRequests []struct {
		IID             int `json:"iid"`
		SourceProjectID int `json:"source_project_id"`
		TargetProjectID int `json:"target_project_id"`
	}
	if _, err := c.runGET(ctx, projectPath+"/merge_requests", url.Values{
		"scope": {"all"}, "source_branch": {branch}, "order_by": {"created_at"}, "sort": {"desc"}, "per_page": {"25"},
	}, &mergeRequests); err != nil {
		return nil, err
	}
	for _, mergeRequest := range mergeRequests {
		if mergeRequest.SourceProjectID != info.ID {
			continue
		}
		var mergeRuns []PipelineRun
		mrPath := fmt.Sprintf("/projects/%d/merge_requests/%d/pipelines", mergeRequest.TargetProjectID, mergeRequest.IID)
		if _, err := c.runGET(ctx, mrPath, url.Values{"per_page": {"25"}}, &mergeRuns); err != nil {
			return nil, err
		}
		for _, run := range mergeRuns {
			if run.Source == "" {
				run.Source = "merge_request_event"
			}
			c.normalizeRun(&run, info.ID)
			runs = append(runs, run)
		}
	}
	byID := make(map[int]PipelineRun, len(runs))
	for _, run := range runs {
		c.normalizeRun(&run, info.ID)
		byID[run.ID] = run
	}
	runs = make([]PipelineRun, 0, len(byID))
	for _, run := range byID {
		runs = append(runs, run)
	}
	sort.Slice(runs, func(left, right int) bool {
		if runs[left].CreatedAt.Equal(runs[right].CreatedAt) {
			return runs[left].ID > runs[right].ID
		}
		return runs[left].CreatedAt.After(runs[right].CreatedAt)
	})
	return runs[:min(len(runs), 25)], nil
}

func (c Config) LoadRun(ctx context.Context, projectID, pipelineID int) (PipelineRun, []RunJob, []RunJob, error) {
	path := fmt.Sprintf("/projects/%d/pipelines/%d", projectID, pipelineID)
	var run PipelineRun
	if _, err := c.runGET(ctx, path, nil, &run); err != nil {
		return PipelineRun{}, nil, nil, err
	}
	c.normalizeRun(&run, projectID)
	jobs, err := c.listRunJobs(ctx, path+"/jobs")
	if err != nil {
		return PipelineRun{}, nil, nil, err
	}
	bridges, err := c.listRunJobs(ctx, path+"/bridges")
	if err != nil {
		return PipelineRun{}, nil, nil, err
	}
	return run, jobs, bridges, nil
}

func (c Config) listRunJobs(ctx context.Context, path string) ([]RunJob, error) {
	var jobs []RunJob
	page := 1
	for {
		var batch []RunJob
		headers, err := c.runGET(ctx, path, url.Values{"per_page": {"100"}, "page": {strconv.Itoa(page)}}, &batch)
		if err != nil {
			return nil, err
		}
		for _, job := range batch {
			job.WebURL = c.safeRunURL(job.WebURL)
			if job.Downstream != nil {
				c.normalizeRun(job.Downstream, 0)
			}
			jobs = append(jobs, job)
		}
		next := headers.Get("X-Next-Page")
		if next == "" && len(batch) < 100 {
			return jobs, nil
		}
		if next != "" && next != strconv.Itoa(page+1) {
			return nil, &APIError{Message: "unexpected GitLab job pagination"}
		}
		if page >= 100 {
			return nil, &APIError{Message: "the pipeline exceeds the 10,000 job preview limit"}
		}
		page++
	}
}
