package gitlabci

import (
	"reflect"
	"strings"
	"testing"
)

func TestVisibleVariablesExpandSafeReferences(t *testing.T) {
	actual := visibleVariables(map[string]string{
		"HOST": "example.test", "URL": "$SCHEME://${HOST}", "SCHEME": "http",
		"JOB_TOKEN": "fake-demo-only", "ALIAS": "$JOB_TOKEN", "TRANSITIVE": "$ALIAS",
		"UNKNOWN": "$NOT_IN_CONFIGURATION", "CYCLE": "$CYCLE",
	}, map[string]string{"SCHEME": "https"})
	want := map[string]string{"HOST": "example.test", "URL": "https://example.test", "SCHEME": "https",
		"UNKNOWN": "$NOT_IN_CONFIGURATION", "CYCLE": "$CYCLE"}
	if !reflect.DeepEqual(actual, want) {
		t.Fatalf("visible variables = %v, want %v", actual, want)
	}
}

func TestPopulateRunVariablesUsesMatchedMatrixValues(t *testing.T) {
	graph := Output{Jobs: []Job{{Name: "build: [staging, java]", Stage: "build", RunStatus: "success"}}}
	const config = `variables:
  PREFIX: "app"
build:
  parallel:
    matrix:
      - ENV: [staging, production]
        RUNTIME: java
  variables:
    TARGET: "$PREFIX-$ENV-$RUNTIME"
    SECRET_TOKEN: "fake-demo-only"
`
	PopulateRunVariables(&graph, config, map[string]string{"CI_PIPELINE_ID": "91"})
	values := graph.Jobs[0].ResolvedVariables
	if values["TARGET"] != "app-staging-java" || values["CI_PIPELINE_ID"] != "91" || values["SECRET_TOKEN"] != "" {
		t.Fatalf("unexpected variables: %v", values)
	}
}

func TestReadableTrace(t *testing.T) {
	input := "\x1b[0Ksection_start:100:job\r\x1b[0KHello\n-----BEGIN PRIVATE KEY-----\nkey payload\n-----END PRIVATE KEY-----"
	got, _ := FormatTrace(input, "")
	if strings.Contains(got, "key payload") || strings.Contains(got, "section_start") || strings.ContainsRune(got, '\x1b') || !strings.Contains(got, "Hello") {
		t.Fatal("trace did not preserve readable output and hide the test credential")
	}
}

func TestFormatTracePreservesSafeColorsAndRedactsAcrossControls(t *testing.T) {
	plain, colored := FormatTrace("\x1b[31mFAIL\x1b[0m", "")
	if plain != "FAIL" || colored != "\x1b[31mFAIL\x1b[0m" {
		t.Fatal("expected separate colored and plain representations")
	}
	plain, colored = FormatTrace("prefix-\x1b[31msecret", "prefix-secret")
	if plain != "[redacted]" || colored != "" {
		t.Fatal("style controls must not bypass credential redaction")
	}
}
