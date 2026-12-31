# GitLab CI Visualizer

You paste a `.gitlab-ci.yml`, tell it what to simulate (branch, pipeline source, custom variables), and it draws the graph and tells you which jobs actually run.

There's a `glvis` CLI that opens it in your browser, and a VSCode extension that opens beside your file.

![GitLab CI Visualizer](.assets/screenshot.png)

---

## What it does

- Draws the pipeline as a graph with stage lanes and dependency edges
- Evaluates `rules:`, `only:`, and `except:` against whatever conditions you set
- Click a job to see the rule trace: every rule, whether it matched, what caused the job to run or be skipped
- Resolves `extends:` and expands `parallel:matrix` into individual instances shown as cards
- Shows artifact flow as a separate view: which jobs produce artifacts and how they pass through the pipeline
- Surfaces job badges for `allow_failure`, `when`, `interruptible`, `retry`, `release`, `coverage`, `pages`, `trigger`, and more
- Reads branches and CI variables from your config and offers them as suggestions
- In VSCode and the `glvis` CLI: loads the file, picks up your current git branch, and runs the analysis automatically
- With a GitLab token (`glvis login` or VSCode auth): resolves `include:` directives via the CI lint API and shows triggered downstream pipelines inline

---

## VSCode extension

Open a `.yaml` or `.yml` in VSCode, then click the preview button in the editor title bar (or run **Preview GitLab CI** from the command palette). The panel opens beside your file with the content already loaded and your current branch filled in. Analysis runs on its own, but there's a button if you need to re-run.

### GitLab integration

Run **GitLab CI: Configure Authentication** from the command palette to store a Personal Access Token. The token is kept in the same OS-keychain store the `glvis` CLI uses (keyed by instance), so logging in via the extension or `glvis login` is interchangeable — and you can store tokens for several GitLab instances at once. The extension resolves each repo against the instance its `origin` remote points at. With a token configured:

- **Analyze with GitLab** - resolves all `include:` files via the CI lint API and shows the full merged pipeline
  - For a merge-request-only pipeline, select **Merge Request** as the pipeline source to preview its job rules.
- **Triggered downstream pipelines** - jobs with `trigger:` automatically resolve their downstream pipeline:
  - `trigger: {include: child.yml}` reads the file from your workspace (no token needed)
  - `trigger: {project: group/project}` fetches and lints the downstream project via the GitLab API
  - Select a trigger job to see a card for each expanded project and branch.
    **View downstream pipeline →** opens the target in a tab alongside the main pipeline.
    Switching or reopening tabs reuses the loaded graph until you analyze again.
    For multi-project triggers, `project` and `branch` expand `$VAR` and `${VAR}` using
    YAML variables, matrix values, and explicit analysis overrides. Supply values not
    available in YAML (such as `CI_PIPELINE_IID`) in Variables, then analyze again.
    The target branch must already exist; this previews configuration, not a historical run.
    Use **Branch override** in a trigger card to preview a different branch without changing the CI YAML.
    Clearing the override restores the configured branch.

The Conditions sidebar can be widened by dragging its divider (or focusing it
and pressing the arrow keys). In Variables, defaults are shown separately from
overrides; only explicit overrides are passed to the analyzer. Use the file icon
to preview multiline values from the configuration. GitLab project and group
variable contents are not fetched.

Use **Load file…** to switch to another checkout. In the browser, browse local
folders, select a `.yml` or `.yaml` file, and click **Open project**. You can
also enter an absolute path or one starting with `~/`. VS Code opens its
native file picker.
The branch dropdown lists the new project's GitLab branches. The initial
selection prefers its protected default, then another protected branch, then
its default branch. Selecting a listed branch loads the YAML at that ref
without changing your checkout. Without GitLab access, glvis uses the local
file and checkout branch.

### Pipeline Run

Choose **Pipeline Run** under **Analysis mode**. Pick a branch from the GitLab
branch dropdown (or enter its name) and select **Find runs**. This combines
branch and merge request pipelines. **Find last runs** shows the latest 10
runs across the current GitLab project, regardless of the branch selection.
Both searches list runs newest first and open the latest result.
Alternatively, enter a
**Pipeline ID** (the number in the GitLab pipeline URL) and select **Open by ID**
to load a run in the current checkout's GitLab project, even if it isn't in
the list. The sidebar shows the active run's status, ref, creation time,
start and finish times (in local time), and GitLab-reported duration.
Use **Refresh** to repeat the last search and update the selected run.

Runs stay in separate tabs alongside Configuration Preview. The graph shows
recorded job statuses and links to actual downstream runs, even when their
branches have been deleted. Recorded stage and `needs:` links come from
GitLab GraphQL when available.

Each tab remembers its zoom and pan. Drag tabs to reorder them, or focus a
tab and press **Alt + Left/Right**. Select a tab to switch the left panel
to its analysis mode. Use **×** or **Delete** to close a run or downstream
tab and discard its open logs; the main Configuration Preview stays available.
Downstream run tabs show an **↑ #ID** link to their parent. It switches to the
parent if its tab is open, or reloads that same run if the tab was closed.

Select a job to see its available configuration variables and run metadata in
the sidebar; glvis does not fetch project or group secrets or the runner's
complete environment. Use the node's **Logs** button to view, copy, or save the
first 8 MiB of the job trace. For longer traces, open the job in GitLab.
The log preview retains standard terminal colors when available and highlights
common log levels in plain traces. Copy and save always use plain text.
Open several logs on the same tab to compare them. Click the graph background
to minimize the open logs, or use **Minimize** on an individual window.
Restore minimized logs from the bottom-left of the graph. Each pipeline tab
keeps its open and minimized logs without fetching them again.

When a run job has an artifact archive, select **Browse artifacts** in the
right panel. Browse folders, preview supported UTF-8 text files (including
YAML, JSON, and HTML source) up to 1 MiB, and download any file or the full
ZIP. Artifact listing requires GitLab 18.8 or later and the archive must
still be available.
Supported source formats are syntax-highlighted as text; embedded HTML and
scripts are never executed. Drag a popup by its title or resize it from its
bottom-right corner. The left panel links to the GitLab project for the
active pipeline tab.

### Installing from a .vsix file

Grab the `.vsix` for your platform from the [releases page](https://github.com/yyewolf/gitlab-ci-visualizer/releases), then:

```
code --install-extension gitlab-ci-visualizer-<platform>-0.1.0.vsix
```

---

## `glvis` CLI

```bash
# In a repo with a .gitlab-ci.yml — starts a local server on a random port,
# analyzes the file, and opens your browser.
glvis

# Point at a specific file
glvis --file path/to/.gitlab-ci.yml

# Don't open a browser (e.g. on a server)
glvis --no-browser
```

### GitLab authentication

```bash
glvis login
```

Prompts for your GitLab instance URL and a Personal Access Token (needs the
`api` scope), validates it, and stores it in your OS keychain — falling back to
`~/.config/glvis/credentials.json` (with a warning) when no keychain is
available.

Once logged in, running `glvis` in a repo whose `origin` remote points at that
instance **resolves `include:` directives and downstream `trigger:` pipelines
automatically** — no extra flag needed.

You can also pass a token per-invocation with the `GLVIS_GITLAB_TOKEN` (and
`GLVIS_GITLAB_URL`) environment variables, which take precedence over stored
credentials.

### Building the CLI from source

You need Go 1.21+ and Node 18+.

```bash
# Build the frontend (embedded into the binary)
cd web && npm install && npm run build && cd ..

# Build the CLI
go build -o glvis .
```

---

## Building from source

Requires Go 1.21+ and Node 18+.

```bash
cd vscode
npm install

# Web frontend + Go binaries for all platforms + TypeScript
npm run build

# Single .vsix with everything bundled
npm run package

# One .vsix per platform (smaller)
npm run package-all
```

`package-all` outputs:

| File | Platform |
|---|---|
| `gitlab-ci-visualizer-linux-x64-*.vsix` | Linux x86-64 |
| `gitlab-ci-visualizer-linux-arm64-*.vsix` | Linux ARM64 |
| `gitlab-ci-visualizer-darwin-x64-*.vsix` | macOS Intel |
| `gitlab-ci-visualizer-darwin-arm64-*.vsix` | macOS Apple Silicon |
| `gitlab-ci-visualizer-win32-x64-*.vsix` | Windows x86-64 |

---

## What the analyzer handles

- `rules:` - `if` expressions with `==`, `!=`, `=~`, `!~`, `&&`, `||`, null checks
- `only:` / `except:` - refs, branches, tags, merge requests, schedules, regex patterns
- `extends:` - single and multi-parent inheritance, child wins on conflicts
- `parallel:matrix` - full cartesian product, instances shown as cards on click
- `needs:` - explicit dependencies shown as direct edges; `needs[].artifacts: false` tracked
- `dependencies:` - explicit artifact source override
- `when:` - `on_success`, `on_failure`, `always`, `manual`, `never`
- `.pre` / `.post` stages - GitLab drops them when no middle-stage job runs
- `trigger:` - parsed and shown as a badge; downstream pipeline resolved with a GitLab token

`changes:` and `exists:` are both assumed true (no filesystem context).

---

## Stack

- Go: parses the YAML, evaluates rules, resolves GitLab includes/downstream, serves the API (cobra CLI)
- React + TypeScript + Tailwind + [React Flow](https://reactflow.dev/)
- VSCode extension that launches the Go server and talks to it over HTTP (binary bundled per platform)

## License

MIT
