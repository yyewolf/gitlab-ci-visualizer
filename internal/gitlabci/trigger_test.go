package gitlabci

import (
	"slices"
	"testing"
)

func TestAnalyzeDownstreamTargets(t *testing.T) {
	const config = `
variables:
  GROUP: org
  CI_PIPELINE_IID:
    value: "61"
  PROJECT: global-project
integration:
  variables:
    PROJECT: job-project
    TARGET: ${GROUP}/${PROJECT}
  parallel:
    matrix:
      - PROJECT: [java, python]
  trigger:
    project: $TARGET
    branch: test-${CI_PIPELINE_IID}
`
	pipeline, err := Analyze(Input{YAML: config, Variables: map[string]string{"CI_PIPELINE_IID": "74"}})
	if err != nil || pipeline.Error != "" {
		t.Fatalf("Analyze failed: %v, %+v", err, pipeline)
	}
	if pipeline.VariableDefaults["CI_PIPELINE_IID"] != "61" {
		t.Fatalf("expected YAML default to remain unchanged: %v", pipeline.VariableDefaults)
	}
	targets := pipeline.Jobs[0].DownstreamTargets
	if len(targets) != 2 {
		t.Fatalf("expected two matrix targets, got %+v", targets)
	}
	for index, project := range []string{"org/java", "org/python"} {
		target := targets[index]
		if target.Trigger.Project != project || target.Trigger.Branch != "test-74" || target.Error != "" {
			t.Errorf("unexpected target: %+v", target)
		}
	}
}

func TestAnalyzeDownstreamDiagnostics(t *testing.T) {
	const config = `
variables:
  CYCLE: $CYCLE
missing:
  trigger:
    project: org/project
    branch: test-${CI_PIPELINE_IID}
circular:
  trigger:
    project: $CYCLE
explicit:
  trigger:
    project: org/project
    branch: $EMPTY
`
	pipeline, err := Analyze(Input{YAML: config, Variables: map[string]string{"EMPTY": ""}})
	if err != nil || pipeline.Error != "" {
		t.Fatalf("Analyze failed: %v, %+v", err, pipeline)
	}
	expected := map[string]string{"missing": "Missing variables: CI_PIPELINE_IID", "circular": "Circular variable references: CYCLE", "explicit": "Target branch expands to an empty value"}
	for _, job := range pipeline.Jobs {
		if len(job.DownstreamTargets) != 1 || job.DownstreamTargets[0].Error != expected[job.Name] {
			t.Errorf("unexpected diagnostics for %s: %+v", job.Name, job.DownstreamTargets)
		}
	}
	if !slices.Contains(pipeline.SuggestedVariables, "CI_PIPELINE_IID") {
		t.Errorf("runtime input missing from suggestions: %v", pipeline.SuggestedVariables)
	}
}
