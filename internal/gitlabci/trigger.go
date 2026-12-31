package gitlabci

import (
	"maps"
	"regexp"
	"slices"
	"strings"
)

var triggerVariable = regexp.MustCompile(`\$\$|\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*`)

func resolveTriggerTargets(job Job, defaults, overrides map[string]string) []DownstreamTarget {
	if job.Trigger == nil {
		return nil
	}
	if job.Trigger.Project == "" {
		return []DownstreamTarget{{Trigger: *job.Trigger}}
	}
	instances := job.MatrixInstances
	if len(instances) == 0 {
		instances = []MatrixInstance{{}}
	}
	targets := make([]DownstreamTarget, 0, len(instances))
	for _, instance := range instances {
		variables := make(map[string]string)
		maps.Copy(variables, defaults)
		maps.Copy(variables, job.Variables)
		maps.Copy(variables, instance.Variables)
		maps.Copy(variables, overrides)

		target := DownstreamTarget{Trigger: *job.Trigger, MatrixInstance: instance.Name}
		project := expandTriggerField(job.Trigger.Project, "project", variables)
		branch := expandTriggerField(job.Trigger.Branch, "branch", variables)
		target.Trigger.Project = project.value
		target.Trigger.Branch = branch.value
		target.ProjectError = project.problem
		target.BranchError = branch.problem
		missing := make(map[string]bool, len(project.missing)+len(branch.missing))
		maps.Copy(missing, project.missing)
		maps.Copy(missing, branch.missing)
		target.Missing = slices.Sorted(maps.Keys(missing))
		target.Error = strings.Join(slices.DeleteFunc([]string{target.ProjectError, target.BranchError}, func(problem string) bool { return problem == "" }), "; ")
		targets = append(targets, target)
	}
	return targets
}

type expandedTriggerField struct {
	value   string
	problem string
	missing map[string]bool
}

func expandTriggerField(expression, field string, variables map[string]string) expandedTriggerField {
	result := expandedTriggerField{missing: make(map[string]bool)}
	cyclic := make(map[string]bool)
	expanding := make(map[string]bool)
	var expand func(string) string
	expand = func(value string) string {
		return triggerVariable.ReplaceAllStringFunc(value, func(reference string) string {
			if reference == "$$" {
				return "$"
			}
			name := strings.Trim(reference[1:], "{}")
			if expanding[name] {
				cyclic[name] = true
				return reference
			}
			replacement, exists := variables[name]
			if !exists {
				result.missing[name] = true
				return reference
			}
			expanding[name] = true
			resolved := expand(replacement)
			delete(expanding, name)
			return resolved
		})
	}
	result.value = expand(expression)
	var problems []string
	if len(result.missing) > 0 {
		problems = append(problems, "Missing variables: "+strings.Join(slices.Sorted(maps.Keys(result.missing)), ", "))
	}
	if len(cyclic) > 0 {
		problems = append(problems, "Circular variable references: "+strings.Join(slices.Sorted(maps.Keys(cyclic)), ", "))
	}
	if expression != "" && result.value == "" {
		problems = append(problems, "Target "+field+" expands to an empty value")
	}
	result.problem = strings.Join(problems, "; ")
	return result
}
