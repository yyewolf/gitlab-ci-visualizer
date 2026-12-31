package gitlab

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

type RunDependency struct {
	Job  string
	From string
	Type string
}

type jobGraphPage struct {
	Nodes []struct {
		Name         string
		Dependencies struct {
			Nodes []struct {
				Name string
				Type string `json:"__typename"`
			}
			PageInfo struct{ HasNextPage bool }
		} `json:"previousStageJobsOrNeeds"`
	}
	PageInfo struct {
		HasNextPage bool
		EndCursor   string
	}
}

func (c Config) graphql(ctx context.Context, query string, variables map[string]any, dest any) error {
	body, err := json.Marshal(map[string]any{"query": query, "variables": variables})
	if err != nil {
		return err
	}
	response, err := c.runRequest(ctx, http.MethodPost, "/api/graphql", bytes.NewReader(body))
	if err != nil {
		return err
	}
	defer func() { _ = response.Body.Close() }()
	result := struct {
		Data   any
		Errors []json.RawMessage
	}{Data: dest}
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		return err
	}
	if len(result.Errors) > 0 || result.Data == nil {
		return fmt.Errorf("GitLab GraphQL could not return the requested data")
	}
	return nil
}

func (c Config) RunDependencies(ctx context.Context, run PipelineRun) ([]RunDependency, string, bool, error) {
	if run.Project == "" {
		return nil, "", false, fmt.Errorf("GitLab did not return the project path")
	}
	const query = `query($path: ID!, $id: CiPipelineID!, $after: String) {
	  project(fullPath: $path) {
	    ciConfigPathOrDefault
	    pipeline(id: $id) {
	      jobs(first: 15, after: $after, retried: false) {
	        nodes {
	          name
	          previousStageJobsOrNeeds(first: 100) {
	            nodes { __typename ... on CiJob { name } ... on CiBuildNeed { name } }
	            pageInfo { hasNextPage }
	          }
	        }
	        pageInfo { hasNextPage endCursor }
	      }
	    }
	  }
	}`
	var dependencies []RunDependency
	var configPath string
	complete := true
	var cursor any
	for range 700 {
		var result struct {
			Project *struct {
				ConfigPath string `json:"ciConfigPathOrDefault"`
				Pipeline   *struct{ Jobs jobGraphPage }
			}
		}
		if err := c.graphql(ctx, query, map[string]any{"path": run.Project, "id": fmt.Sprintf("gid://gitlab/Ci::Pipeline/%d", run.ID), "after": cursor}, &result); err != nil {
			return nil, configPath, false, err
		}
		if result.Project == nil || result.Project.Pipeline == nil {
			return nil, configPath, false, fmt.Errorf("GitLab did not return the requested run graph")
		}
		configPath = result.Project.ConfigPath
		page := result.Project.Pipeline.Jobs
		for _, job := range page.Nodes {
			complete = complete && !job.Dependencies.PageInfo.HasNextPage
			for _, item := range job.Dependencies.Nodes {
				if item.Name == "" {
					continue
				}
				kind := "stage"
				if item.Type == "CiBuildNeed" {
					kind = "needs"
				}
				dependencies = append(dependencies, RunDependency{Job: job.Name, From: item.Name, Type: kind})
			}
		}
		if !page.PageInfo.HasNextPage {
			return dependencies, configPath, complete, nil
		}
		if page.PageInfo.EndCursor == "" || page.PageInfo.EndCursor == cursor {
			break
		}
		cursor = page.PageInfo.EndCursor
	}
	return dependencies, configPath, false, nil
}

func (c Config) RunConfiguration(ctx context.Context, run PipelineRun, configPath string) (string, error) {
	if run.SHA == "" || run.Project == "" {
		return "", fmt.Errorf("GitLab did not report the run commit or project")
	}
	if configPath == "" {
		configPath = ".gitlab-ci.yml"
	}
	if strings.ContainsAny(configPath, "@:") {
		return "", fmt.Errorf("external CI configuration paths are not supported")
	}
	path := fmt.Sprintf("/api/v4/projects/%d/repository/files/%s/raw?ref=%s", run.ProjectID, url.PathEscape(configPath), url.QueryEscape(run.SHA))
	content, truncated, err := c.readRunText(ctx, path, 2<<20)
	if err != nil {
		return "", err
	}
	if truncated {
		return "", fmt.Errorf("the run configuration exceeds the 2 MiB preview limit")
	}
	var result struct {
		Config struct{ MergedYAML string } `json:"ciConfig"`
	}
	const query = `query($path: ID!, $sha: String!, $content: String!) {
	  ciConfig(projectPath: $path, sha: $sha, content: $content, dryRun: false) { mergedYaml }
	}`
	if err := c.graphql(ctx, query, map[string]any{"path": run.Project, "sha": run.SHA, "content": content}, &result); err != nil {
		return content, err
	}
	if result.Config.MergedYAML == "" {
		return content, fmt.Errorf("GitLab did not return the merged configuration")
	}
	return result.Config.MergedYAML, nil
}

func (c Config) JobTrace(ctx context.Context, projectID, jobID int) (string, bool, error) {
	path := "/api/v4/projects/" + strconv.Itoa(projectID) + "/jobs/" + strconv.Itoa(jobID) + "/trace"
	return c.readRunText(ctx, path, 8<<20)
}

func (c Config) readRunText(ctx context.Context, path string, maxBytes int64) (string, bool, error) {
	response, err := c.runRequest(ctx, http.MethodGet, path, nil)
	if err != nil {
		return "", false, err
	}
	defer func() { _ = response.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(response.Body, maxBytes+1))
	if err != nil {
		return "", false, err
	}
	truncated := int64(len(data)) > maxBytes
	if truncated {
		data = data[:maxBytes]
	}
	text := string(data)
	if c.Token != "" {
		text = strings.ReplaceAll(text, c.Token, "[redacted]")
	}
	return text, truncated, nil
}
