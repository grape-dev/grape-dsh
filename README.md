Grape DevOps pipeline tools for **DeepSeek Harness (dsh)** — trigger, monitor and take over
[Grape](https://gitcode.com/grape-dev/grape) multi-agent DevOps pipelines from your local agent.

**English** | [中文](docs/README.zh.md)

---

## What it is

[Grape](https://gitcode.com/grape-dev/grape) is a multi-agent DevOps platform whose pipeline nodes
(VOD → Issue → Coding → QA → SRE) cover the whole lifecycle from requirement intake to deployment.

This plugin exposes Grape inside dsh in two ways:

| Surface | What you get |
|---|---|
| **39 model-facing tools** (`grape_*`) | pipeline trigger/status, issue lifecycle, events, loops, repos, skills, knowledge, dashboard, project templates |
| **Sidebar panel + focus pins** | live pipeline card per issue, node chain, takeover controls, worker onboarding |

Both surfaces talk to Grape through the **grape CLI subprocess** (or the Grape HTTP API for
panel/takeover routes) — no secrets are stored by the plugin itself.

---

## Let an agent install it

Paste the whole block below into your coding agent (dsh, Claude Code, Codex, opencode). It checks
the toolchain, installs the plugin, verifies the result, and reports back which capabilities the
agent got.

```text
Install the grape-dsh plugin for DeepSeek Harness (dsh) on this machine. Work non-interactively and stop at the first failed gate.

1. Preflight — report the exact versions:
   node --version          # require >= 18
   python3 --version       # require >= 3.10 (Windows: py -3 --version)
   grape --version         # require >= 0.3.5
   dsh --version           # require >= 0.2.0
   If a tool is missing, install it with the platform recipe in AGENT-DEPLOYMENT-GUIDE.md, then re-run this step.
2. Pick the target profile — the one the user actually boots, never a guess:
   read DSH_PROFILE (or ask). The desktop app always boots `desktop`; a plugin installed into
   `grape` is invisible there, because `dsh grape` is a separate browser UI.
3. Install — a published version comes from npm (0.5.0+ ships lib/):
   dsh plugin --profile <profile> add @grape-dev/grape-dsh@0.5.4
   For an unreleased ref or a local change, build the tarball from source and install the bundle:
   git clone --depth 1 https://gitcode.com/grape-dev/grape-dsh.git
   bash grape-dsh/skills/grape-dsh-install/scripts/install.sh <profile>
   (Windows: pwsh -File grape-dsh\skills\grape-dsh-install\scripts\install.ps1 -Profile <profile>;
   if PowerShell 7 is not installed use powershell.exe -ExecutionPolicy Bypass -File grape-dsh\skills\grape-dsh-install\scripts\install.ps1 -Profile <profile>)
   The script clones a stable build checkout, compiles lib/, packs the tarball and installs it (the shell equivalent of plugin_manager install_bundle <absolute tgz>). It prints the stable tgz path; "skipped: already-present" means that version is already installed.
4. Verify — restart that profile first (a newly installed package loads only on boot), then all three must pass:
   dsh plugin --profile <profile> list        # contains @grape-dev/grape-dsh
   dsh --profile <profile> --dump-config      # contains exactly one id: grape-tools
   GRAPE_CLI_MODE=USER grape auth profile     # returns a user profile (needs GRAPE_BASE_URL + GRAPE_API_TOKEN)
5. Report — profile name, node/python/grape/dsh versions, whether grape-tools is mounted, and which grape_* tools the dsh session exposes. Never print any token value.
If a gate fails, stop and report the exact command, its exit code and the first 20 lines of output.
```

Shortest manual commands:

```bash
# published version (0.5.0+ ships lib/)
dsh plugin --profile <profile> add @grape-dev/grape-dsh@0.5.4

# unreleased ref or local change: build the tarball, then install the bundle
git clone --depth 1 https://gitcode.com/grape-dev/grape-dsh.git
bash grape-dsh/skills/grape-dsh-install/scripts/install.sh <profile>
```

Windows: `pwsh -File grape-dsh\skills\grape-dsh-install\scripts\install.ps1 -Profile <profile>`
(or `powershell.exe -ExecutionPolicy Bypass -File …` when PowerShell 7 is not installed).
The script prints the stable absolute tarball path; pass that path to `plugin_manager
install_bundle` when running inside dsh.

A profile that does not exist yet needs an app bundle — `dsh plugin --profile <name> list` alone
creates a base-only profile with no UI. Create it from a shipped template first:
`dsh --profile <name> --from-default-profile web --dump-config`.

The same procedure is packaged as an install skill:
**[skills/grape-dsh-install/SKILL.md](skills/grape-dsh-install/SKILL.md)**. It is repo-local and not
published to a skills registry yet — load it from a checkout (as a file reference or by path,
depending on your agent).

Full pass/fail gates and troubleshooting: **[AGENT-DEPLOYMENT-GUIDE.md](AGENT-DEPLOYMENT-GUIDE.md)** ·
user walkthrough: [USER-DEPLOYMENT-GUIDE.md](USER-DEPLOYMENT-GUIDE.md) ·
[中文](USER-DEPLOYMENT-GUIDE.zh.md)

---

## Highlights (0.5.x line)

> Published versions: **0.5.0** (first public npm release) → **0.5.1** (environment isolation + worker
> launch fixes) → **0.5.2** (declares `deviceName` in the runtime config schema) → **0.5.3**
> (new/renamed machines register under `config.deviceName`) → **0.5.4** (issue-card actions, takeover
> session de-duplication and panel interaction polish). The `0.5.5`–`0.5.8` labels below refer to
> **dev-ch internal milestones**; they were never published and their content is included in the
> npm `0.5.4` release.

- **Agent-ready install (0.5.2)** — a copy-paste prompt and a repo-local install skill take an agent
  from "fresh checkout" to a verified profile: preflight, install, `dsh plugin` / `grape auth profile`
  checks, then a capability report.
- **Package identity is the module id (0.5.0)** — the package is `@grape-dev/grape-dsh`; installs
  under the old `@grape-dev/dsh-grape` name cannot coexist. Migration notes:
  [docs/MIGRATION-rename-to-grape-dsh.md](docs/MIGRATION-rename-to-grape-dsh.md).
- **Takeover hardening (0.5.1)** — DIAG disk diagnostics removed, the working directory is restored
  after a host restart, and takeover tokens are revoked on release.
- **Task takeover** — hand a running pipeline node to a human + local agent: Grape cancels the
  cloud task, renders the full context (skill package, project graph, history, original prompt),
  the plugin opens a local dsh session with that prompt, progress flows back to the platform, and
  `finish` returns a structured conclusion and dispatches the next node.
- **Server-rendered takeover scripts** — the Grape server renders the workspace scripts for the
  host OS (`.sh` on Linux/macOS, `.ps1` with UTF-8 BOM on Windows); the plugin only writes them and
  substitutes the local working directory. On Windows the plugin also writes a same-name `.cmd`
  wrapper that prefers `pwsh` and falls back to Windows PowerShell 5.1 (`powershell.exe`).
- **Worker onboarding from the panel** — register this machine as a Grape worker, credential
  (`rta_`) issuance included; the install command is chosen per platform
  (`install.sh` on Linux/macOS, `install.ps1` on Windows).
- **Cross-platform** — Linux, macOS and Windows. Path handling, home directory, session lookup and
  archive extraction all avoid POSIX-only assumptions.
- **Feedback entry in the panel** — a "反馈" button on the panel header (all three modes) opens a
  structured feedback dialog (type / title / description / steps / expected). The host route
  (`POST /grape-worker-api/feedback`) submits to Grape's feedback center (`POST /api/feedback`) with
  a fixed `repo_key` (`gitcode:grape-dev/grape-dsh`); the platform bot files the issue later (the
  reconcile worker runs about every 5 minutes). **No GitCode token or repo issue permission is
  required** — a usable Grape account is enough. The dialog prefixes the title with `[反馈] `,
  appends an environment section (plugin version, host client version with a profile-package
  fallback — labelled `AI Shell 版本` under AI Shell and `DSH 版本` under DSH —, OS, Beijing
  time and the channel; no base URL or timezone), sends `client_channel` (`dsh` or `aishell`,
  auto-detected from `DSH_HOME` / the install path / the profile's AI Shell plugin set, with
  `Config.clientChannel` as an explicit override), `plugin_version` (the plugin package version), and `client_os`
  (`windows` / `macos` / `linux`), and shows a read-only preview
  (`GET /grape-worker-api/feedback/env`). Submission returns a feedback id immediately and the
  dialog only shows a submitted reminder (no issue history in the dialog).
- **Structured results** — a finished takeover writes the same
  `conclusion / actions / artifacts / next_step / issue_summary` object that worker tasks produce,
  so the Grape event page renders it identically.

---

## Requirements

| Dependency | Version | Used for |
|---|---|---|
| dsh | >= 0.2.0 | host runtime |
| Node.js | >= 18 | dsh and plugin runtime |
| Python | >= 3.10 | grape CLI |
| grape CLI | >= 0.3.5 | tool transport (`grape … --json-out`) |
| Grape server | with takeover API | takeover, worker onboarding, panel routes |

You also need a Grape **user-level API key** (`grape_…`, created in Grape Web → Settings) and the
Grape base URL (e.g. `http://localhost:8000` or `https://www.grapedev.cn`).

---

## Install

Two ways in. Prefer the first unless you need to drive every command yourself.

### A. Let an agent install it (recommended, skill-driven)

The repository ships an install skill: **[skills/grape-dsh-install/SKILL.md](skills/grape-dsh-install/SKILL.md)**.
Point your agent (dsh / Claude Code / Codex / opencode) at that file and ask:

```text
Install @grape-dev/grape-dsh into dsh profile <profile> by following
skills/grape-dsh-install/SKILL.md. Run preflight → install → verify in order;
stop at the first failed gate and report the exact command, exit code and first 20 lines of output.
```

The deterministic half is one script:

```bash
git clone --depth 1 https://gitcode.com/grape-dev/grape-dsh.git
bash grape-dsh/skills/grape-dsh-install/scripts/install.sh <profile>
# Windows: pwsh -File grape-dsh\skills\grape-dsh-install\scripts\install.ps1 -Profile <profile>
#          (no PowerShell 7: powershell.exe -ExecutionPolicy Bypass -File ...)
```

It builds `lib/` from source, packs a tarball, installs the bundle and prints the stable tgz path
(`skipped: already-present` means that version is already installed). A copy-paste prompt with
preflight/verify/report built in lives in **Let an agent install it** above; the pass/fail gates and
measured failure repairs are in **[AGENT-DEPLOYMENT-GUIDE.md](AGENT-DEPLOYMENT-GUIDE.md)**.

### B. Manual

```bash
# 1) published version (0.5.0+ ships lib/) — shortest path
dsh plugin --profile <profile> add @grape-dev/grape-dsh@0.5.4

# 2) unreleased ref or local change: build a tarball from source and install it
git clone --depth 1 https://gitcode.com/grape-dev/grape-dsh.git
cd grape-dsh && bash skills/grape-dsh-install/scripts/install.sh <profile>

# 3) or install a tarball you already built (offline / intranet)
npm pack
dsh plugin --profile <profile> add file:/abs/path/grape-dev-grape-dsh-<version>.tgz
#    inside a dsh session the same step is: plugin_manager install_bundle "<abs tgz>"

# 4) from git (works, but pnpm's prepare-script gate can bite — prefer the tarball)
dsh plugin --profile <profile> add git+https://gitcode.com/grape-dev/grape-dsh.git

# 5) local development (link)
cd /path/to/grape-dsh && pnpm link --global
cd ${DSH_HOME:-$HOME/.dsh}/profiles/<profile> && pnpm link @grape-dev/grape-dsh
```

Pin the version (`@0.5.2`) when the profile must stay reproducible; `npm view
@grape-dev/grape-dsh version` reports what is published.
After installing, configure `grape-tools` (see **Configuration**) and verify:

```bash
dsh plugin --profile <profile> list        # contains @grape-dev/grape-dsh
dsh --profile <profile> --dump-config      # contains id: grape-tools
```

Full walkthrough (prerequisites → verification → worker onboarding → troubleshooting):
**[USER-DEPLOYMENT-GUIDE.md](USER-DEPLOYMENT-GUIDE.md)** ·
[中文](USER-DEPLOYMENT-GUIDE.zh.md)

### Publishing (maintainers)

`npm publish` runs `prepare` → `tsc`, so the devDependencies must be installed in the same tree:

```bash
npm ci && npm run build
npm pack --dry-run --json     # sanity-check the file list (lib/, skills/, docs/, LICENSE)
npm publish
```

> 稳定版通道（`0.6.0`，Issue #74）：`0.6.0-next.2` 预发线已转正为稳定号 `0.6.0`，走 `npm publish --tag latest` 落 `latest` 通道（发版后 `next` 指针推进到 `0.6.0`；原「下轮预发从 `0.7.0-next.0` 起」计划已作废，0.6.1 预发线由 Issue #83 的 `0.6.1-next.1` 推进至 Issue #85 的 `0.6.1-next.2`）。
> 0.7.0 已发布（Issue #86）：`0.6.1-next.x` 预发线随 `0.7.0` 同车吸收（预发线收敛为稳定号 `0.7.0`），已由 sre 发布链以 `npm publish --tag latest` 发包并三证回读一致，`latest` 已推进至 `0.7.0`。
> 0.7.1-next.0 待发布（Issue #89）：承载 #88 `renderDashboard` 嵌套对象字段渲染修复（PR #99 已合入 `dev-zrr`），走 `next` 预发通道；coding 仅登记 bump 与台账待发布，`npm publish --tag next` 由 sre 发布链承接；`latest` 保持 `0.7.0` 不动。
> 台账口径（Issue #74 校准）：`docs/RELEASE-RECORD.md` 的 `0.6.0` 行按待发布登记；tgz/sha256/integrity 三证与 dist-tags 回读真值行由 sre 发包后回填，coding 阶段不预填、不伪造。

---

## Configuration

`baseUrl` / `token` / `deviceName` are configured in the profile's `cordis.patch.yml`
(`grape-tools.config`). **`baseUrl` and `token` are read from that file only** — the plugin no
longer reads `GRAPE_BASE_URL` / `GRAPE_SERVER_URL` / `GRAPE_API_TOKEN` and has no built-in default,
so a mis-pointed environment fails loudly instead of silently talking to another server.

```yaml
- id: grape-tools
  name: '@grape-dev/grape-dsh'
  config:
    baseUrl: 'https://beta.grapedev.cn:9443'  # required — the ONLY source of the environment
    token: 'grape_xxx'                        # required — config only (GRAPE_API_TOKEN is ignored)
    deviceName: 'dsh-worker-001'              # optional; must start with `dsh` (default: dsh-<hostname>)
    bin: ''                                   # optional → GRAPE_CLI_BIN or `grape` from PATH
    timeout: 30
```

Environment isolation: the local worker's `RUNTIME_SERVER_URL` in `~/.grape/runtime.env` must match
`config.baseUrl`. When they differ, the panel treats this environment as having **no worker**,
shows `环境不匹配` (server mismatch), refuses to start/restart it, and the only action is
**接入本机** (reinstall), which rewrites `runtime.env` and re-issues the credential under the
configured device name.

Device-name precedence (the single rule used by `/onboard` — the same name is used for the server
lookup and for the credential/install step): `config.deviceName` → the local `RUNTIME_DEVICE_NAME`
in `runtime.env` → `dsh-<hostname>`. So **a new registration / a rename follows the config**; the
`runtime.env` value is only the output of the previous install and never overrides the config.
Renaming (configured name ≠ running name) requires **注销本机** first (it stops the old process),
then **接入本机** — hot-renaming would leave the old process heartbeating under the old name.
When the server state cannot be read (bad API key / unreachable network) and a worker is already
installed, onboarding is refused instead of guessing "new machine" and minting another credential.

Environment variables still work for the standalone CLI (`GRAPE_BASE_URL`, `GRAPE_API_TOKEN`,
`GRAPE_TIMEOUT`, `GRAPE_CLI_BIN`), but the plugin itself resolves `baseUrl` and `token` from its
config only.

## Token channel (0700 dir + 0600 file + `GRAPE_AUTH_FILE`)

The token **value** never travels in a command line or in an environment variable. One channel
covers all three places a `grape` call can come from:

| Scenario | How the token reaches the CLI |
|---|---|
| Plugin spawning `grape` (every `grape_*` tool) | child env carries only `GRAPE_AUTH_FILE` → 0600 file; `GRAPE_API_TOKEN` / `GRAPE_SESSION_TOKEN` are stripped from the child env |
| Model shell (agent `bash`) | `GRAPE_AUTH_FILE` (a **path**, and its name does not match dsh's `/KEY\|PASSWORD\|SECRET\|TOKEN/i` scrub) survives into the shell; a new shell reads the file instead of inheriting the token |
| Headless worker | same variable, inherited from the host process env; no shellEnv service needed |

- **Where it lives:** `os.tmpdir()/grape-dsh-tok-<pid>-XXXXXX/token` — directory mode `0700`,
  file mode `0600`. Nothing is written inside the repository or the npm package
  (`test/pack-token-surface.test.mjs` proves it end to end).
- **Precedence** (task identity first): an engine-provided `GRAPE_AUTH_FILE` (the task-scoped
  session token file) is never overwritten; otherwise a file is generated from
  `GRAPE_SESSION_TOKEN`; otherwise from `grape-tools.config.token` (the plugin's single source).
  Replacing a session-token file with the user-level key would make task-scoped commands fail,
  which is why the engine's file wins.
- **Lifecycle:** one file per token per process (reused, not re-created per call); a hot config
  change (`token` rotated) rebuilds it and removes the old directory; `dispose` / process exit
  removes it; a file deleted behind the plugin's back is re-created on next use; startup sweeps
  `grape-dsh-tok-*` leftovers **only** when they are older than 24 h *and* their pid is gone, so a
  long-running host's live file is never swept away. The path published into the process env at
  mount time is **not a one-shot snapshot**: every resolve re-validates it against the token of the
  source that produced it plus file existence, so a hot token change or an external deletion
  *after* mount still rebuilds the file for both tool calls and the model shell. Cleanup is
  **process-scoped, not call-scoped**:
  a failed (non-zero exit) or aborted call does **not** delete the file — an in-flight call may
  still read it — and reclamation happens on process exit / plugin dispose.
- **Takeover:** the workspace token file (`.grape-takeover-token`, `0600`, in a `0700` workspace
  created by the plugin) is written by the same implementation and exported as `GRAPE_AUTH_FILE`
  by `.grape-takeover-env.sh` / `.ps1`, so `source`-ing the env file restores the channel by path.
  That env file is the only artifact that still carries the value, because the server-rendered
  report/finish scripts read it; it is a `0600` file the agent sources explicitly, not inherited
  process env.
- **Windows boundary (real strength):** `chmod` on Windows only flips the read-only bit — `0600`
  is **not** an ACL. The equivalent guarantee is: the file lives in a per-process directory whose
  name is unpredictable (`grape-dsh-tok-<pid>-<random>`), the current user is the only writer, the
  file is never shared across sessions, and it is deleted on exit. On a multi-user Windows host,
  treat the token as reachable by an administrator. If that is not acceptable, run dsh under a
  dedicated Windows user (or inside WSL2, where the POSIX `0600`/`0700` modes are real).

---

## Version gate

The plugin can be told it is too old, and enforces that locally.

- The host fetches `GET /api/version-gate` from your Grape server (cached 5 minutes) and reads the
  `grape-dsh` entry: `{ "services": { "grape-dsh": { "recommend_min_version": "0.5.7", "required_min_version": "" } } }`.
  Both keys always exist; an empty string means "no limit".
- Versions are compared on the first three segments only (`0.5.6+anything` compares as `0.5.6`);
  equal to a threshold passes.
- `recommend` shows a dismissible banner (12 h; shown again when the installed version changes).
- `required` disables the panel and every `grape_*` tool, and prints the upgrade command.
- It never fails closed: not configured, 401, 5xx or timeout all mean "no gate".

Operators set the limits in the server `meta` table:
`version_gate:grape-dsh:recommend_min_version` and `version_gate:grape-dsh:required_min_version`
(an empty value clears a limit).

Upgrade through the app's own CLI, for example:

```powershell
aishell plugin --profile desktop add @grape-dev/grape-dsh@0.6.0
```

## Tools (39)

| Group | Tools |
|---|---|
| Pipeline (5) | `grape_trigger_pipeline` `grape_get_task_status` `grape_wait_task` `grape_get_pipeline_info` `grape_get_pipeline_roadmap` |
| Issues (13) | `grape_list_issues` `grape_list_my_issues` `grape_get_issue_detail` `grape_create_issue` `grape_cancel_issue` `grape_resume_issue` `grape_start_issue` `grape_get_issue_events` `grape_list_repo_events` `grape_search` `grape_create_issue_comment` `grape_list_issue_comments` `grape_upload_issue_attachment` |
| Events (1) | `grape_terminate_event` |
| Loops (6) | `grape_list_scenes` `grape_apply_scene` `grape_list_scenes_for_repo` `grape_copy_scene` `grape_get_scene_detail` `grape_update_scene` |
| Repos (5) | `grape_list_managed_repos` `grape_list_repos_member` `grape_get_repo_project_info` `grape_host_repo` `grape_sync_repos` |
| Skills (3) | `grape_list_skills` `grape_get_skill_detail` `grape_search_skills` |
| Knowledge (2) | `grape_list_knowledge` `grape_get_knowledge_detail` |
| Dashboard (2) | `grape_get_repo_dashboard` `grape_get_ops_overview` |
| Templates (2) | `grape_list_project_templates` `grape_create_project` |

Design boundary: **trigger, observe, advance on user decisions, never interfere with node-to-node
handoff**. A2A transitions stay inside Grape. Takeover is the one explicit exception: it is a
user-authorized action that replaces a cloud task with a local session.

---

## Pipeline state semantics

The panel never hard-codes the node chain: it renders the issue's **scene nodes**
(`scenes detail --scene_id … --repo …`). When the scene cannot be loaded it falls back to the
first-appearance order of pipeline events and shows “scene unknown, inferred from events”.
Overall state and progress come from Grape business fields, not from the pipeline top-level `status`.

| Grape field | Display |
|---|---|
| `issue_task_status=completed` or `issue_stage=done` | completed |
| `pending_review` (`issue_task_status` / `review_status`) | awaiting review |
| `active` / `processing` / `running` | running (运行中, aliases share one label) |
| `failed` / `cancelled` | failed / cancelled |
| scene node that never ran | pending (待处理) |
| node in another node's `skip` list | skipped |
| unrecognized `status` / `status_num` | unknown status (raw value kept in hover title) |

- Repeated tags from redispatch/retry take the largest `seq`, occupy **one** box, and show “retry N”.
- Nodes outside the scene are still shown and marked “outside scene”.
- Progress = completed boxes / rendered boxes (deduplicated scene nodes), so `done ≤ total` and the
  denominator always equals the number of boxes.
- Pipeline top-level `status` is only an **event-level hint** (whether the current event finished),
  never “requirement completed”.
- Status vocabulary (labels, phases, UI tones) is single-sourced in `src/status-label.ts`:
  `status_num` 0–6 shares labels with string statuses (0 pending / 1 running / 2 completed /
  3 failed / 4 cancelled / 5 skipped / 6 awaiting review); unknown values fall back to
  “未知状态”. Panels query `statusTone` / `statusNumTone` instead of keeping local tone tables.
- Write routes (start / confirm-done / handoff) forward `expected_status` / `expected_updated_at`;
  a 409 whose platform version differs from the expectation returns `status_conflict` with the
  platform's current values; the client writes those values back into the task snapshot and
  force-refreshes task/pin (including the `issue-start` preflight, without blocking chat opening).
  Pin refresh failures keep old data and mark it “可能过期”
  (5min threshold aligned with #65 — no 15s short TTL).

---

## Takeover workflow

```
Panel → issue card → "Take over" on a running node
  1. Grape cancels the cloud task and issues a `tko_` token (repo-scoped, 12h)
  2. Server renders the prompt + assets for this host OS
  3. Plugin materialises the workspace and opens a local dsh session with the prompt
  4. The local agent reports progress  →  .grape-takeover-report.sh|ps1
  5. The local agent submits a summary  →  .grape-takeover-request-finish.sh|ps1
  6. User clicks "Confirm complete · dispatch next node" → Grape records the structured
     conclusion and dispatches the next node (never re-runs this one)
Abort = hand the node back to the pipeline; Grape redispatches the *current* node.
```

---

## Local worker status

The panel no longer reduces the machine state to a single `running` boolean. The host derives one
of 12 states from local facts **and** the server's `runtime-devices` row
(`health / last_seen_at / worker_version`):

- **Server heartbeat wins inside `2 × RUNTIME_HEARTBEAT_INTERVAL`.** If the server says `online`
  within that window, a failed local probe is reported as **"probe unavailable / server online"**
  — never as "not running", and it never triggers an auto-start.
- **Probe failures never start a worker.** Timeouts, a missing `powershell`/`ps`, or permission
  errors are first-class states (`probe-failed`, `server-online-probe-failed`).
- **Start guard.** If any live agent process is found (including child processes and non-venv
  interpreters), or the probe failed, the start routes refuse to launch a second worker.
- **Post-start verification.** After starting, the host re-reads `runtime.env`, checks
  `RUNTIME_DEVICE_NAME` / `RUNTIME_SERVER_URL` / `RUNTIME_TOKEN` against the expected device row,
  and records pid, exit code and a stderr summary.
- **Diagnosable panel.** Each device card has a collapsible **"basis"** section and a
  **"copy diagnostics"** button; the copied text is redacted (`RUNTIME_TOKEN`, `tk_`, `grape_`,
  `tko_`, `rta_`, `Bearer`, `api_key`…).

Full state diagram and troubleshooting tree: `docs/local-worker-and-takeover-stop.md` §8.

---

## Architecture

### Tracking SDK is vendored, not a dependency

The tracker lives in [`src/track/`](src/track/) and is bundled into `lib/client.js` at build time.
Its wire contract (`sdk: { name: "grape-track", version: "0.1.0", schema: 1 }`) is **frozen** and
independent of the plugin version, so moving it back out into a standalone package later changes
nothing that the server sees — event names, props and envelope stay identical. Keep the directory
free of plugin-specific imports, and the extraction is a mechanical move plus an import path change.

### Host-side telemetry (0.7.0, Issue #86)

- **A — host tool event `tool.invoke`** (action): covers all 39 `grape_*` model-facing tools across
  the `native` / `cli` / `run` channels. Props are limited to `tool`, `duration_ms`,
  `outcome` (`ok` / `error` / `timeout`) and `channel` (`native` / `cli` / `run`); tool arguments
  and repo/path values are never sent, and payloads go through the existing `normalizeProps`
  redaction/key-blacklist. Hook sits at the `execute` exit, so cache hits still count A while
  making zero API requests (B does not replace A).
- **C — heartbeat extension**: `sys.heartbeat` adds `local_tool_invokes` (local cumulative tool
  invocations) and `local_tool_dropped` (local dropped tool batches) alongside `local_pv`,
  `local_events` and `dropped`; existing queue max 200 / 5 min heartbeat baseline unchanged.
- **Host tracker transport**: Node-persisted `device_id` (0700 directory / 0600 file, silently
  falls back to memory on failure), direct `POST ${baseUrl}/api/track/collect` with
  `Authorization: Bearer <token>`, `x-grape-app: grape-dsh` and `x-grape-app-version`
  (alias `x-grape-version`); 401/403 self-disable, token rotation rebuilds, missing token drops
  samples without throwing, and reporting is fire-and-forget (never changes tool results/exit codes).
- **B — API channel headers**: host direct API requests (host-fetch, chat, worker onboarding,
  `grapeApiCall`, track forwarding) carry `x-grape-app: grape-dsh` + `x-grape-app-version`; CLI
  spawn injects `GRAPE_APP_ID=grape-dsh` / `GRAPE_APP_VERSION=<package version>` for header
  pass-through by the grape CLI. Headers feed server-side channel capacity baselines and
  cross-checks, they do not replace A.
- **Disclosure (D2=a / D8=a)**: when a token is configured, the telemetry token channel can
  associate telemetry with that account identity（token 通道身份可关联）; when no token is
  configured the host drops samples（未配 token 宿主丢样本）. Host telemetry is enabled by
  default（默认开启）; `GRAPE_TELEMETRY=0` is the one-switch off（一票关）, and
  `track.enabled: false` in config also disables it.


```
dsh agent (DeepSeek model)
  → grape_* tool call
    → execGrape() spawns `grape … --json-out`
      → grape CLI → Grape HTTP API (FastAPI)
    → single-line JSON parsed → returned to the model
    → presentCall / render / presentResult render structured cards

dsh sidebar panel (client half)
  → /grape-worker-api/*  (plugin host routes)
    → Grape panel / takeover / worker endpoints
```

---

## Development

```bash
npm install
npm run typecheck    # server half + client half
npm run build        # compile to lib/ and bundle the client half
npm run dev          # watch mode
```

## License

MIT