package gitlab

import (
	"context"
	"fmt"
	"net/url"
	"strconv"
)

type Branch struct {
	Name      string `json:"name"`
	Default   bool   `json:"default"`
	Protected bool   `json:"protected"`
}

func (config Config) Branches(ctx context.Context, project string) ([]Branch, error) {
	route := "/projects/" + url.PathEscape(project) + "/repository/branches"
	var branches []Branch
	for page := 1; page <= 50; page++ {
		var items []Branch
		headers, err := config.runGET(ctx, route, url.Values{"per_page": {"100"}, "page": {strconv.Itoa(page)}}, &items)
		if err != nil {
			return nil, err
		}
		branches = append(branches, items...)
		if headers.Get("X-Next-Page") == "" && len(items) < 100 {
			return branches, nil
		}
	}
	return branches, nil
}

func (config Config) BranchConfiguration(ctx context.Context, project, file, branch string) (string, error) {
	route := fmt.Sprintf("/api/v4/projects/%s/repository/files/%s/raw?ref=%s", url.PathEscape(project), url.PathEscape(file), url.QueryEscape(branch))
	content, truncated, err := config.readRunText(ctx, route, 2<<20)
	if err != nil {
		return "", err
	}
	if truncated {
		return "", fmt.Errorf("the CI configuration exceeds the 2 MiB preview limit")
	}
	return content, nil
}
