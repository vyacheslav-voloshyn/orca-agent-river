# Orca plugins: research notes

Sources: a clone of `stablyai/orca` at 9625a5b0236 (paths relative to it), the typings written by `orca plugin types` for Orca 1.4.277, and the catalogs `stablyai/orca-plugins`, `stablyai/orca-community-plugins` and `stablyai/orca-community-mirror` (read with `gh api`, 2026-11-27). The clone's Orca version was not checked. Unverified items were not run in a live Orca.

## 1. Panel kinds

- `ui: "html"` (default) shows `entry` in an isolated Electron webview. `ui: "components"` draws a tree Orca renders with its own controls (`docs/reference/plugin-manifest.md`, PanelContribution).
- Frame CSP (`docs/reference/plugin-isolated-frames.md:22-25`): inline script and style allowed; images, fonts and connections limited to `'self'`, `data:` and `blob:`; `frame-src 'none'`.
- The session also denies network (`plugin-isolated-frames.md:26-45`), so fonts and images ship in the plugin folder. External links go through `orca.shell.openExternal`, which needs a click.
- Inline `<svg>`, inline styles, CSS `@keyframes` and `requestAnimationFrame` are not restricted. CodePulse and Petting Friends use them (section 4). Unverified in a live render.
- Components panels draw only the catalog in `docs/reference/plugin-declarative-ui.md` (lines 372-400). It has no SVG, canvas or animation component. `Image` takes static PNG, JPEG or WebP (line 481). An animated SVG river cannot be a components panel.

## 2. Worker plus html panel in one plugin: yes

- Profiles are ordered `data < declarative < sandboxed-ui < trusted-worker` (`src/shared/plugins/contributions/plugin-execution-profile.ts:10-14`), so a `trusted-worker` plugin may declare panels.
- Example, `examples/plugins/hello-orca/orca-plugin.json`: `"execution": "trusted-worker"`, `"main": "main.mjs"`, `"panels": [{ "id": "hello", "title": "Hello Orca", "icon": "plug", "entry": "panel.html" }]`.
- Panel side: `orca-frame/index.d.ts:91` (`readonly plugin: PluginBridgeApi`, "request its handlers, hear what it posts"). Implementation: `src/shared/plugins/frames/plugin-panel-shell-facades.ts:50-57` calls `plugin.request`.
- Worker side: `orca-worker/index.d.ts:82` (`OrcaWorkerApi`) and `:107` (`panels: PanelsApi`), with `handle(name, fn)` and `post(event, payload, {panel?})`. Post limit: 256 KiB, 200 per 10 s (same file).
- `docs/reference/plugin-authoring.md:255`: "in a frame, the same methods are on `orca.plugin`".
- Community plugin with this shape: `chandraliuswanto/orca-subagent-graph` 0.4.2, `"execution": "trusted-worker", "main": "src/worker.ts"`, `"entry": "panel/index.html"`.
- A `trusted-worker` plugin runs as the user with full access and needs approval (`plugin-authoring.md:52-64`).

## 3. Capabilities for an agent tree

Host API table: `docs/reference/plugin-host-api.md`, lines 15-55. Surfaces are worker, panel or editor.

- `agent:read`: `agents.list` (line 31, panel allowed) returns `terminalId, title, agent, state, stateStartedAt, sessionId, task`. Event `agent.status.changed` (line 402).
- `workspace:read`: `workspace.readContext` (panel allowed), `workspace.list`, `terminal.list`.
- `history:read`: `agent.listSessions` (line 378, worker only) returns `sessionId, agent, title, workspaceId, branch, createdAt, updatedAt, messageCount, totalTokens, running`, newest first, with no conversation or file paths.
- Reply: `terminal.sendText({terminalId, text, enter?})` (line 66, `terminal:send`, worker only). Panels get no terminal-typing method (`src/shared/plugins/manifest/plugin-schema-policy-notes.ts:21`).
- Start: `agent.launch` (line 274, `agent:launch`), `agent.resume` (line 338). Stop: no host method stops an agent (Ctrl-C through `sendText` is unverified).
- Show: `terminal.focus` (line 314, `workspace:write`, desktop only), `workspace.open` (line 242).
- The worker can run the `orca` CLI. Subagent Graph does (`src/cli.ts`, `run`, with `--json`).

## 4. Plugins worth reading

1. `chandraliuswanto/orca-subagent-graph` (community; mirror tag `chandraliuswanto/orca-subagent-graph/0.4.2`). Trusted worker plus html panel. The worker polls through the CLI (`src/collect.ts`, `src/schedule.ts`, `ATTENTION_MS = 30000`) and posts `graph.changed`. The panel calls `plugin.request('graph.read')` (`panel/app.js:284`), listens for `graph.changed` (`app.js:326`), reloads every 15 s (`app.js:338`) and ticks durations locally every 1 s (`app.js:331-337`). The spin animation is CSS, gated on `prefers-reduced-motion` (`panel/style.css:52-54`).
2. `bwrong/codepulse` 1.1.7 (community, path `orca/`). Trusted worker plus html panel. Relays `orca.plugin.request` (`src/panel.html:835`) and draws inline SVG donuts (line 1327).
3. `donghyun-git/petting-friends` 0.1.0 (community). Sandboxed-ui only. `src/panel.ts` runs `requestAnimationFrame(tick)` (line 278) and sets per-frame CSS custom properties (lines 188-191, 306). The only pure-animation example.
4. `stablyai/orca-runner` (official, `plugins/orca-runner`). Sandboxed-ui html panel with a 2D canvas game on `requestAnimationFrame` (`panel/index.html`, lines 218-261). No host calls.
The official catalog has no worker plugin. Not inspected: `1am.agent-deck`, `erom/orca-plugin-agent-network` (components panel with a worker) and `anthony-fp.agent-inbox`.

## 5. Dev loop

- Create: `orca plugin create <dir> --template <name>`. The `panel` template is html; `worker-panel` is components (`src/cli/plugins/authoring/plugin-template-names.ts:2-13`).
- Dev: `orca plugin dev watch <dir>` loads, reloads on save and prints the approval fingerprint (`src/cli/specs/plugin.ts:207-217`). Also `dev load`, `dev reload --approve`, `dev emit`, `dev request <name> --data`, `dev inspect`, `dev unload`.
- Test and check: documented for components panels (`plugin-declarative-ui.md:180-340`). Html panels: unverified.
- Shot: `orca plugin shot <key|dir> --panel <id> [--out]` writes `.orca/shots/<key>-<panel>.png` (`src/cli/specs/plugin-view.ts:26-29`). Html panels refuse `--act` (line 50).
- Install: `orca plugin install owner/repo[@ref] | git-url | page-url | dir` (`src/cli/specs/plugin-install.ts:18-20`). The publisher is the repo owner.
- Approval: `--approve <fingerprint>` binds to plugin, version, files and access. Any change to those needs a new fingerprint (`src/cli/specs/plugin.ts:125`). Non-interactive runs exit 3 with the re-run command (line 215).

## Implications for an agent-tree panel with an animated SVG river

- Use `execution: "trusted-worker"`, a `main` worker and an html panel. Draw the river as inline SVG, animated with CSS or rAF.
- Data path: the worker reads `agents.list` and `agent.status.changed` (agent:read), `agent.listSessions` (history:read) and `workspace.readContext`, then pushes compact state to the panel with `panels.post`. Animate on the client and send only state changes.
- Risks:
  1. No live render was done here. SVG and rAF in the webview are unverified in Orca.
  2. Stop has no host method. Reply needs `terminal:send`, which is worker-only.
  3. The CLI route depends on install paths, unverified on Linux.
  4. The CSP allows no external fonts or images.
  5. Full-access approval is a real prompt, and each access change needs a new fingerprint.
  6. Isolated frames are on by default (`plugin-frame-isolation.ts:8`). The `ORCA_PLUGIN_ISOLATED_FRAMES=0` fallback is a srcdoc iframe without `orca.shell`.
  7. The worker runs on the desktop host even for SSH or WSL workspaces (`plugin-authoring.md:213-216`).
