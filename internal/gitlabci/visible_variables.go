package gitlabci

import (
	"maps"
	"regexp"
	"slices"
	"strings"
)

var sensitiveName = regexp.MustCompile(`(?i)TOKEN|JWT|OIDC|PASS(WOR)?D|PASSPHRASE|SECRET|CREDENTIAL|PRIVATE_KEY|SSH_KEY|ACCESS_KEY|API_KEY|AUTH`)
var credentialLiteral = regexp.MustCompile(`(?i)\b(?:glpat-|gldt-|glrt-|gh[pousr]_|github_pat_)[a-z0-9_-]{10,}|(?s:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|\z))`)
var traceANSI = regexp.MustCompile("\x1b\\[[0-?]*[ -/]*[@-~]")
var traceSGR = regexp.MustCompile(`^\x1b\[[0-9;]*m$`)
var traceOSC = regexp.MustCompile(`\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)`)
var traceSection = regexp.MustCompile(`(?:section_start|section_end):[0-9]+:[^\r\n ]+\r?`)

func FormatTrace(text, token string) (plain, colored string) {
	text = credentialLiteral.ReplaceAllString(text, "[redacted]")
	text = traceOSC.ReplaceAllString(text, "")
	text = traceANSI.ReplaceAllStringFunc(text, func(control string) string {
		if traceSGR.MatchString(control) {
			return control
		}
		return ""
	})
	colored = traceSection.ReplaceAllString(text, "")
	unformatted := traceANSI.ReplaceAllString(colored, "")
	plain = credentialLiteral.ReplaceAllString(unformatted, "[redacted]")
	if token != "" {
		plain = strings.ReplaceAll(plain, token, "[redacted]")
	}
	if plain != unformatted || plain == colored || len(colored) > 160000 {
		colored = ""
	}
	return plain, colored
}

func visibleVariables(layers ...map[string]string) map[string]string {
	values := make(map[string]string)
	for _, layer := range layers {
		maps.Copy(values, layer)
	}
	output := make(map[string]string)
	for key := range values {
		hidden := false
		seen := make(map[string]bool)
		remaining := 32768
		var expand func(string, string) string
		expand = func(name, reference string) string {
			if sensitiveName.MatchString(name) || credentialLiteral.MatchString(values[name]) {
				hidden = true
				return reference
			}
			value, exists := values[name]
			if !exists || seen[name] {
				return reference
			}
			remaining -= len(value) + 1
			if remaining <= 0 || len(value) > 16384 {
				return reference
			}
			seen[name] = true
			defer delete(seen, name)
			return triggerVariable.ReplaceAllStringFunc(value, func(match string) string {
				if match == "$$" {
					return "$"
				}
				return expand(strings.Trim(match[1:], "{}"), match)
			})
		}
		value := expand(key, "${"+key+"}")
		if !hidden && !credentialLiteral.MatchString(value) && len(value) <= 16384 {
			output[key] = value
		}
	}
	return output
}

func runMatrixVars(name string, instances []MatrixInstance) map[string]string {
	_, suffix, found := strings.Cut(name, ": [")
	if !found || !strings.HasSuffix(suffix, "]") {
		return nil
	}
	values := strings.Split(strings.TrimSuffix(suffix, "]"), ", ")
	slices.Sort(values)
	var result map[string]string
	for _, instance := range instances {
		if slices.Equal(values, slices.Sorted(maps.Values(instance.Variables))) {
			if result != nil {
				return nil
			}
			result = instance.Variables
		}
	}
	return result
}

func PopulateRunVariables(graph *Output, yaml string, metadata map[string]string) {
	config, err := parseYAML(yaml)
	if err != nil {
		return
	}
	for index := range graph.Jobs {
		job := &graph.Jobs[index]
		name, _, _ := strings.Cut(job.Name, ": [")
		definition := config.jobs[name]
		_, instances := extractParallel(definition["parallel"])
		runtime := map[string]string{"CI_JOB_NAME": job.Name, "CI_JOB_STAGE": job.Stage, "CI_JOB_STATUS": job.RunStatus}
		maps.Copy(runtime, job.ResolvedVariables)
		job.ResolvedVariables = visibleVariables(config.variables, extractVarMap(definition["variables"]), runMatrixVars(job.Name, instances), metadata, runtime)
	}
}
