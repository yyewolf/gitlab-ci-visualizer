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
		missing := make(map[string]bool)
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
					missing[name] = true
					return reference
				}
				expanding[name] = true
				resolved := expand(replacement)
				delete(expanding, name)
				return resolved
			})
		}
		target.Trigger.Project = expand(job.Trigger.Project)
		target.Trigger.Branch = expand(job.Trigger.Branch)
		target.Missing = slices.Sorted(maps.Keys(missing))
		var problems []string
		if len(missing) > 0 {
			problems = append(problems, "Missing variables: "+strings.Join(target.Missing, ", "))
		}
		if len(cyclic) > 0 {
			problems = append(problems, "Circular variable references: "+strings.Join(slices.Sorted(maps.Keys(cyclic)), ", "))
		}
		if target.Trigger.Project == "" {
			problems = append(problems, "Target project expands to an empty value")
		}
		if job.Trigger.Branch != "" && target.Trigger.Branch == "" {
			problems = append(problems, "Target branch expands to an empty value")
		}
		target.Error = strings.Join(problems, "; ")
		targets = append(targets, target)
	}
	return targets
}
