# SPOPI architecture

SPOPI is a Tauri v2 desktop GUI around the Pi coding agent. Pi stays the only harness. The app never re-implements the agent loop, tools, compaction, checkpoints, subagents, or MCP.

This file holds the rules the code must keep: transport, security and host boundaries, ownership, and each feature's invariants. What each feature does for the user, how to reach it, and how to configure or turn it off is in [`docs/FEATURES.md`](docs/FEATURES.md). Read both before changing a feature; update both when a change touches behavior and an invariant.

```
WebView (vanilla JS)
  → http://127.0.0.1:<port>/v2/ws
  → Rust HostServer (axum)
  → PiRuntime
  → embedded pi --mode rpc --extension spopi-bridge.mjs
```

Product identity: binary `spopi.exe`, Tauri id `app.spopi.desktop`, app data `%APPDATA%\spopi\` + `spopi.sqlite3` (one folder: `data/app_paths.rs` `config_dir()`). A database left in Tauri's `%APPDATA%\app.spopi.desktop\` by an older build moves there on first start. `SPOPI_APP_DATA_DIR` overrides that folder (sqlite, the UI overlay, terminal state, and session UI profiles) so a scratch profile does not write the user's files. A scratch profile also skips the start-up sweep of unused dated projects. WebView2's cache and the log file stay in `%LOCALAPPDATA%\app.spopi.desktop\`, where Tauri keeps them.

Installed layout: `resources/public` (UI), `resources/extensions` (bundled extension bundles, the permission extension's `.wasm`, spopi-verify's skills), `resources/pi` (Pi binary), `resources/agent-browser` (agent-browser binary), `resources/skills/spopi-customize`. Pi is fetched by `scripts/fetch-pi-binary.js` from `scripts/pi-version.json`. agent-browser is fetched by `scripts/fetch-agent-browser.js` from `scripts/agent-browser-version.json` (release assets of `vercel-labs/agent-browser`; Windows ARM uses the win32-x64 asset). The host finds each next to `public/`; a debug build falls back to the source tree. On Windows, a resources path with a space is mirrored whole to `%TEMP%\spopi-ext\<version>\` (or `C:\ProgramData\spopi\...` when `%TEMP%` has a space too) before it goes on Pi's command line. Pi config stays at `~/.pi/agent` (shared with the TUI) unless `PI_CODING_AGENT_DIR` points at another agent directory. Embedded Pi version is pinned in `scripts/pi-version.json` (currently **1.6.1**); `bun run bump:pi <version>` moves it, see `docs/PI_BUMP.md`. Do not fall back to an older minor.

## Transport

- **HTTP** (`host/server/`): `/health`, `/health/runtime`, `/api/files/content` (GET/PUT), `/api/files/create`, `/api/files/rename`, `/api/files/delete`, session list, static `public/`.
- **WebSocket** `/v2/ws`: frames classified by `host/router.rs` `RoutedAction` — `Runtime` (forwarded to Pi RPC), `Host` (`host_request` ops), `Data` (read-only file/session queries), `Subscribe`, `Terminal`, `Git`.
- **Runtime mutations** (`prompt`, `steer`, `follow_up`, `compact`, `bash`, `fork`, `clone`, `set_model`, …) require `idempotencyKey`. Tree navigation stays a bridge command.
- The host binds `127.0.0.1` only. A loopback peer with a loopback `Host` header is trusted and there is no device token. A request with no `Origin` header is allowed: the bridge, scripts, and `agent-browser` send none. A request with an `Origin` header is allowed only from `http://127.0.0.1:<port>`, `http://localhost:<same port>`, `tauri://localhost`, or `http://tauri.localhost`. Any other Origin, including `null`, gets 403 `origin_not_allowed`. The check is `origin_allowed` in `src-tauri/src/host/server/auth.rs`, on `/v2/ws` and on loopback API routes.
- The WebSocket write queue holds 2048 frames. `try_send` on a full queue closes that client, so a client that stops reading is dropped and other clients keep going. If the runtime broadcast falls behind, the host sends `event_sequence_gap` and the client reloads the chat.
- The WebView receives that capability only on `window.spopi.capability`.
- Port: `SPOPI_HOST_PORT` if set, otherwise scan `57620`–`57651`, then ephemeral. The WebView origin is always `http://127.0.0.1:<bound>`.
- A Tauri command never navigates the window that invoked it. It returns the URL and the page loads it (`loadOpenedPage` in `public/app/session/workspace-actions.js`; `SourceWindow::Caller` in `workspace_windows.rs`). Navigating from inside the command cancels the pending IPC request, and Tauri's IPC script then sends the same command again: a second folder picker, or a second Pi.

## Customizations

User side: [`docs/FEATURES.md#ui-overlay-and-safe-mode`](docs/FEATURES.md#ui-overlay-and-safe-mode). The host serves `<app data>/ui/<path>` before the shipped `public/<path>` when the override is not stale and safe mode is off. `user.css` is linked last and is empty when missing. The host polls the overlay every second and sends `ui_reload`: a change to `user.css` alone swaps the stylesheet in place, and any other change asks the user to reload. Locale overrides are partial JSON merged by the i18n loader. A version change that also changes the shipped file marks the override stale until Settings → Customizations marks it merged. `spopi.exe --safe`, the settings toggle, or two starts that never send `ui_ready` serve the shipped tree only.

`spopi-bridge` adds two prompt lines and, through `resources_discover`, the bundled `spopi-customize` skill. The second line (`context-budget.ts`) states the model's context window and Pi's compaction point; it is rebuilt each run from the active model and `SettingsManager`, so it changes only with them and never carries a live token count. `ui-map.md` next to that skill is generated by `scripts/build-ui-map.mjs`. The TUI does not load the bridge, so it has neither.

Pi sees the window through `spopi_screenshot` (user side: [`docs/FEATURES.md#pi-looks-at-spopi`](docs/FEATURES.md#pi-looks-at-spopi)). The tool is registered on every platform. The bridge tool fetches `GET /api/ui/screenshot?cwd=<project>` from `SPOPI_HOST_ORIGIN`; the host picks the window showing that project, else the focused one, and captures a PNG of the page it is showing. Windows uses WebView2's `Page.captureScreenshot` through `CallDevToolsProtocolMethod`, macOS uses `WKWebView.takeSnapshot`, and Linux uses WebKitGTK's snapshot of the visible page. None of these opens a debugging port. The prompt line stays byte-identical for the life of the Pi process, because it only reads environment set at spawn.

Pi's long commands run in dock tabs (user side: [`docs/FEATURES.md#dock-terminal-problems-cockpit`](docs/FEATURES.md#dock-terminal-problems-cockpit)). `spopi_terminal_run` posts to `POST /api/terminal/run` with the session id; the host (`host/server/http/terminal_run.rs`) picks the connected window whose Pi runs that session, else one on the same project, and `terminal/agent_run.rs` opens a PTY in that window's terminal partition with `bash -lc <command>`, then sends the window a `terminal_opened` event so it shows the tab. The host keeps a 512 KB output tail per Pi tab for `GET /api/terminal/output`; `POST /api/terminal/stop` kills the process tree like closing the tab. Pi's tabs are left out of the persisted tab list. The guard checks the tool through the permission extension's `shellTools`, so the bash rules decide before the host is called.

## Security boundary

- The loopback listener stays on `127.0.0.1`. Phone access is a second listener, off by default, HTTPS only, bound to one chosen address, never `0.0.0.0`.
- Phone TLS uses a certificate from the SPOPI local CA in `%APPDATA%\spopi\tls\` (`host/phone/cert.rs`), whichever interface is chosen; a Tailscale address is only listed first. The CA key does not leave that folder.
- A phone pairs with a single-use code. The host stores only the SHA-256 of the device token. Tiers are Observe, Control, and Full. The router refuses anything the tier does not allow.
- A paired phone gets the same effective UI as the desktop (shipped files plus the overlay). Its tier is enforced by the host, so a changed UI cannot widen what a phone may do. The phone listener sends a Content-Security-Policy, `nosniff`, `no-referrer`, and HSTS. The loopback listener does not.
- Workspace file paths go through `host_data::safe_join`. Never concatenate user paths onto the workspace root.
- `open_external` accepts only `http:`, `https:`, and `mailto:`. On Windows it opens through ShellExecute, never `cmd /C start`. Other schemes stay in the chat.
- Frontend-writable preferences use the `ui.` prefix (`preference-gateway.js` → `get_preference` / `set_preference`).
- Project-local Pi extensions load because the user picked the folder (`approve: true` on spawned pi).
- `/api/ui/screenshot` is a loopback route like the rest; the phone listener has its own router without `/api` routes, so a phone cannot read the window through it.
- `/api/terminal/run`, `/api/terminal/output`, and `/api/terminal/stop` run commands, so they are loopback routes that also refuse any request with an `Origin` or `Sec-Fetch-Site` header, and the POST routes take only a JSON body. A web page in a local browser cannot reach them; a local process already can run commands.
- Live debugging by the model is off unless `ui.modelLiveDebug` is true at startup. `platform/live_debug.rs` then picks one free loopback port for the process and every window builder gets the same WebView2 arguments (wry's defaults plus `--remote-debugging-port`), because WebView2 windows that share a data folder must use identical arguments. While it is on, any local process can drive SPOPI's windows; the setting text says so.
- SQLite (`spopi.sqlite3`) is app state only: layout and `ui.*`. The Focus preset is `ui.layout.focus`. `sessionStorage` keeps only per-tab handoff values (client id, the project a window left, the instance-swap flag, the held follow-up queue, and composer drafts), never preferences. It is not a second session store. Session JSONL is owned by Pi under `~/.pi/agent/sessions`, or `$PI_CODING_AGENT_DIR/sessions` when that variable is set.

## Host boundary

The host does not grow a second agent. Two rules:

- The main host binds loopback only. Phone access is the separate HTTPS listener in `host/phone`.
- Read a live session through Pi RPC (`get_entries`, `get_tree`, `get_session_stats`) when that session's runtime is up. While a runtime is up, the bridge lists sessions through `SessionManager.list` / `listAll`. `data/session_format.rs` is the JSONL fallback for first paint, search, and cost when no runtime exists. If Pi moves sessions to sqlite, that file is the only fallback to replace.

Host `/v2` operations return `host::op_error::OpError` and succeed with `host_ok`. Windows `\\?\` prefixes go through one helper, `data::paths::strip_verbatim_prefix`. File HTTP handlers run disk work in `spawn_blocking`.

Pi's `protocol`, `server`, and `sqlite-node` packages are why this host stays a window over one `pi --mode rpc` process instead of a second session backend.

## Settings file

The bridge writes `settings.json` while a runtime is up. Every key Pi has a setter for goes through Pi's `SettingsManager` (`bridge/pi-settings.ts`), which throws when Pi could not read or write the file instead of skipping the save: skill rules, package and resource filters, cache warming, the global default thinking level, per-model thinking levels, global auto-compaction, auto-retry, `enabledModels`, and the steering and follow-up queue modes. `settings-io.ts` keeps only what Pi has no setter for: the project-scope thinking level and auto-compaction (Pi's setters write global settings only), `thinkingBudgets`, the provider rename (one atomic write across `modelThinkingLevels`, `enabledModels`, and `defaultProvider`), the raw configuration editor, and the non-settings files `models.json` and `pi-permission-system/config.json`. It takes the same `settings.json.lock` directory (stale after 10 seconds) and is not a second settings API. The bridge resolves the agent folder only through Pi's `getAgentDir()`, so `PI_CODING_AGENT_DIR` is honored at call time. After a write, an idle Pi reloads; a busy Pi keeps the restart message. The raw configuration editor takes that lock and does not flush `SettingsManager` inside it.
Rust writes that file only when no Pi is running: creating a project and Keep chats take `data/settings_lock.rs` and write atomically. The host does not install skills or toggle packages. Picker visibility stays in `spopi-models.json`. Composer stars stay in Pi's `enabledModels`. Those two stores are separate on purpose.

## Pi process environment

`pi/launch.rs` passes these to `pi --mode rpc` when they are set: `SPOPI_PUBLIC_DIR` (shipped UI), `SPOPI_UI_OVERLAY` (`<app data>/ui`), `SPOPI_SKILL_DIR` (bundled skills), `SPOPI_INSTALL_DIR` (the folder that holds the app), `SPOPI_HOST_ORIGIN` (the loopback host address), `SPOPI_CDP_PORT` (only when live debugging by the model is on), `SPOPI_AGENT_BROWSER` (`1` or `0` from `ui.agentBrowser.enabled`; unset means on), `AGENT_BROWSER_EXECUTABLE_PATH` when the user set it, and `PI_CODING_AGENT_DIR`. `SPOPI_SURF` is `1` only when `npm:surf-cli` is installed and enabled, and it is computed on every spawn. Pi's PATH is the user PATH with AppImage entries removed, then the bundled agent-browser directory first when `SPOPI_AGENT_BROWSER_DIR` is set, then the usual extra bins (on Windows that includes `%ProgramFiles%\nodejs`). The host sets the `SPOPI_*` values at startup, except `SPOPI_SURF`, which follows the package switch after a Pi restart. The permission recipes deny writes under the agent `extensions/` folder, `SPOPI_INSTALL_DIR`, `SPOPI_PUBLIC_DIR`, and `SPOPI_EXTENSIONS_MIRROR` (set only when the extensions run from the space-free copy). The host passes these as plain drive paths: an extended-length `\\?\C:\...` root turns into a `//?/C:/...` pattern that never matches a tool path. `get_permission_mode` writes Ask on first run and otherwise never writes: it returns `{ mode, stale, reasons }`, and a recipe that lacks one of today's root denies comes back stale. `PI_TIMING=1` and stderr logging are on only when the host runs with `SPOPI_PERF=1`.

## Module ownership

| Area | Owns | Must not |
|---|---|---|
| `public/app/app.js` | Composition root: gateways, then `mountX` | Feature DOM, domain branching |
| `public/app/` | One concern per file. DOM modules export `mountX`; object modules export `createX` | Import-time side effects |
| `extensions/spopi-bridge.ts` | Bundled Pi extension. `extensions/bridge/` handles `/spopi-config` | Re-implement Pi tools |
| `extensions/spopi-verify.ts` | Bundled Pi extension. `extensions/spopi-verify/` is the end-of-run check and the verify-recipe and browser-check skills | Tools, prompt text beyond its skill entries, a SPOPI host dependency |
| `extensions/spopi-tool-output.ts` | Bundled Pi extension. `extensions/spopi-tool-output/` saves long tool results and edits model context | Tools, prompt text, a SPOPI host dependency, changing raw history |
| `src-tauri/src/host/server/` | HTTP (`http/`), websocket (`ws/`), and host operations | File walks and git porcelain |
| `src-tauri/src/pi/runtime.rs` | Spawn and supervise `pi --mode rpc` | Agent logic |
| `src-tauri/src/pi/launch.rs` | Embedded binary and `--extension` paths | Editing session JSONL |
| `src-tauri/src/git/dispatch.rs` | Git status, writes, and websocket `dispatch` | A second Pi process |

New frontend files: two `// ABOUTME:` lines, co-located `*.test.js`, CSS in a sibling file listed in `public/stylesheets.json`, strings via `t()` in every locale file under `public/locales/`.

Split a module along a seam when a change touches that area. Moves are a content-free `git mv` (`refactor(move): …`). Rust areas live under `src-tauri/src/`: `host/`, `pi/`, `terminal/`, `git/`, `data/`, `packages/`, `platform/`, `metrics/`, `editor/`, and `dependencies/`. Dispatch lives in `src-tauri/src/host/server/ops/dispatch.rs`. Bundled extensions are `spopi-bridge`, `pi-permission-system`, `spopi-verify`, and `spopi-tool-output`.

## Adopted extensions (recommended, not bundled)

Installed into `~/.pi/agent` with `pi install npm:<pkg>` so the TUI sees the same tools. SPOPI renders them; it does not vendor them.

| Need | Package | SPOPI surface |
|---|---|---|
| Checkpoints / restore | `pi-workspace-history` | Review Turn and Session scopes (`turn-snapshots.json`), `/undo` and `/redo` |
| Subagents | `pi-subagents` | Workers under Sessions |
| Web | `pi-web-access` | Agent tool; Recommended card |

Bundled (shipped as `--extension`): `spopi-bridge`, `@gotgenes/pi-permission-system`, `spopi-verify`, and `spopi-tool-output`. Ask, Auto-edit, and Full access are recipes in `~/.pi/agent/extensions/pi-permission-system/config.json`. The composer chip cycles them. The permission extension asks before risky actions. It is not a sandbox: Pi runs with the user's permissions. Protected roots stay on `path_write` deny in every recipe. Auto-edit's `bash` map allows `agent-browser` page commands and `open` on loopback URLs; the asks for other hosts, `eval`, and profile or CDP flags come after the allows, because the last matching pattern wins. Every mode denies `agent-browser upgrade*` and `*agent-browser* upgrade*`. Every recipe also writes `shellTools.spopi_terminal_run` (command `command`, folder `cwd`) next to any other entries, so that tool goes through the bash checks. Auto-edit also allows the `spopi_screenshot`, `spopi_ui_copy`, and `spopi_terminal_read` tools, and, when `SPOPI_CDP_PORT` is set, page commands with `--cdp <that port>` (not `open`, `back`, `forward`), followed again by the non-CDP asks. Reading the mode never rewrites the user's file. `get_permission_mode` reports a recipe as stale (`reasons`: `root-denies`, `skill-reads`, `upgrade-deny`, `full-bash`, `auto-edit`) when it lacks a root deny, the skill-read allow, or the upgrade deny, or when an Auto-edit recipe's tool allows or port no longer match. The composer posts one notice, and Settings → General → Guard shows an Update button that calls `set_permission_mode` with the same mode. Permission `select` prompts dock on the approval bar.

## Verify gate

Behavior and configuration: [`docs/FEATURES.md#verify-gate`](docs/FEATURES.md#verify-gate). Invariants:

- `extensions/spopi-verify.ts` stays a plain Pi extension with no SPOPI host dependency; `pi -e extensions/spopi-verify.ts` must keep working in the TUI.
- It runs at Pi's `agent_before_settle` boundary and continues by returning a `custom_message` entry with `continue: true`. Do not pre-check `event.context.canContinue`: that preview is `false` on every completed turn until a handler adds an entry, and Pi re-checks after committing the drafts.
- It runs commands only in trusted projects. The command is the project's own code, and Pi's trust decision is the consent to run it.
- It runs through Pi's local bash executor (`createLocalBashOperations` with Pi's `shellPath`), never a bare `bash` spawn: on Windows that can resolve to the WSL launcher.
- It adds no tool. Its only prompt text is the one-line entry Pi lists for the `browser-check` skill, offered only when `SPOPI_AGENT_BROWSER` is not `0` and `agent-browser` is on PATH; `verify-recipe` has `disable-model-invocation`. The skills sit in `extensions/spopi-verify/skills/` and are copied beside the bundle, because the entry resolves them from its own location. The repair message stays plainly worded and offers a way out when the error is not the model's; an order to fix every diagnostic measured worse than no feedback.
- The number of continuations per run is capped (`maxRepairs`, plus at most one for secrets), and a repair turn with no edit ends it.
- The secret scan (`extensions/spopi-verify/secret-scan.ts`) only reads the changed files in-process, so it runs without project trust. The full value of a found secret never leaves that module: messages carry its first characters and fingerprints are hashes.
- The WebView renders a displayed `custom_message` from `entry_appended` as a system note (`public/app/chat/custom-message-note.js`).
- The Problems tab gets each check's findings as JSON on the `spopi-verify-findings` widget (`ctx.ui.setWidget`), sent only when `SPOPI_HOST_ORIGIN` is set, so the TUI never draws it. `public/app/extension-ui/extension-ui-hooks.js` takes that key before any widget is drawn.

`pi-lens` is no longer recommended. Its per-edit runners blocked Pi's main thread on large generated files, and per-edit diagnostics in the model's context measured worse than one check at the end of a run.

## Long tool output

Behavior and configuration: [`docs/FEATURES.md#long-tool-output`](docs/FEATURES.md#long-tool-output). Invariants:

- `extensions/spopi-tool-output.ts` stays a plain Pi extension with no SPOPI host dependency; `pi -e extensions/spopi-tool-output.ts` must keep working in the TUI.
- Save, do not truncate: truncating drops the line that mattered. The model gets a digest that names the saved file.
- `tool_result` saves the file and adds `details.spopiToolOutput` (`path`, `bytes`, `lines`, `shownHead`, `shownTail`). `turn_end` appends a `context_edit` whose replacement is the digest. Pi commits boundary entries before the next model request, so the model never receives the full result and the cached prefix never holds it.
- Raw history, `get_tree`, exports, and the tool card keep the full result. Never rewrite the session JSONL.
- The file lives in the project under `.pi/tmp/tool-output/` so Auto-edit can read it without an outside-the-project prompt. `.pi/tmp/` ignores itself. A Pi-truncated shell result's temp file is copied only from the OS temp folder.
- If the project is not writable, the result passes through unchanged.
- It adds no tool and no system-prompt text. The tool card links the saved file (`public/app/ui/tool-card.js`).

There is no plan mode. Planning works the way Pi intends: ask Pi to write the plan to a markdown file, edit it in the editor, then ask Pi to work through it.

## Components

A component creates every node under its root and never looks up an id another module created. It talks to other components through the session store or commands. DOM entry points are `mountX(root, deps)` and return `{ update, destroy, refs }`. Services are `createX(deps)`, have no DOM, and return methods plus `subscribe` when they hold state. A file holds one component or service, plus private helpers.

## Session runtime

`createSessionRuntime(deps)` in `public/app/session/session-runtime.js` returns `{ getState, subscribe, dispatch, commands, start, switchSession }`. State holds the target, session title and model, transcript turns, queue, plan, status (including extension keys such as `pi-permission-system`), the session tree, and the center or layout mode. Actions are `{ type: "rpc", event }`, `{ type: "snapshot", snapshot }`, and the file, terminal, message, composer, and editor actions. The store notifies subscribers after each dispatch. Reducers are pure and tested without a DOM.

A run is idle only at `agent_settled`. `agent_end` leaves it working: Pi may still retry, run the end-of-run check, or deliver a queued message. If the Pi process exits during a run, `runtime_closed` ends it so the window does not stay on Stop. An idle exit does not send that event. Switching back to a running chat paints one snapshot, then applies frames newer than that snapshot.

## Types

JSDoc plus `tsc --noEmit` (`scripts/check-types.mjs`). There is no app build step. Pi types come from `@earendil-works/pi-coding-agent` through JSDoc imports. Use `unknown` and narrow it. Do not use `any`. Bridge extensions are TypeScript and share that `tsc` run. Opt a JS file in with `// @ts-check`.

## RPC coverage and the fake provider

`docs/RPC_COVERAGE.md` lists every Pi RPC command and event as handled, unused, or forbidden. `new_session` and `switch_session` stay forbidden: the host owns session identity (`src-tauri/src/pi/coordinator.rs`). `scripts/check-rpc-coverage.mjs` fails if a command or event is missing from that doc. Tests and `bun run smoke:stream` use `extensions/testing/spopi-fake-provider.ts` when `SPOPI_FAKE_PROVIDER=1`. It does not call a live model. Release builds (`build:extensions:release`) leave it out of the installer.

## Host operations

Every `host_request` op. Data-plane reads are WS `type: "data_request"` (not `host_request`) and are listed separately.

| Op | Rust | JS gateway |
|---|---|---|
| `get_preference` | `dispatch_preference_operation` | `preference-gateway.get` |
| `list_preferences` | `dispatch_preference_operation` | `preference-gateway.list` |
| `set_preference` | `dispatch_preference_operation` | `preference-gateway.set` |
| `remove_preference` | `dispatch_preference_operation` | `preference-gateway.remove` |
| `list_pi_packages` | `dispatch_host_operation` | `control-gateway.listPiPackages` |
| `browse_pi_packages` | `dispatch_host_operation` | `control-gateway.browsePiPackages` |
| `check_pi_package_updates` | `dispatch_host_operation` | `control-gateway.checkPiPackageUpdates` |
| `install_pi_package` | `dispatch_host_operation` | `control-gateway.installPiPackage` |
| `remove_pi_package` | `dispatch_host_operation` | `control-gateway.removePiPackage` |
| `update_pi_package` | `dispatch_host_operation` | `control-gateway.updatePiPackage` |
| `list_mcp_servers` | `dispatch_host_operation` | `control-gateway.listMcpServers` |
| `add_mcp_server` | `dispatch_host_operation` | `control-gateway.addMcpServer` |
| `remove_mcp_server` | `dispatch_host_operation` | `control-gateway.removeMcpServer` |
| `list_local_addresses` | `dispatch_host_operation` | `control-gateway.listLocalAddresses` |
| `open_path` | `dispatch_host_operation` | `control-gateway.openPath` |
| `reveal_path` | `dispatch_host_operation` | `control-gateway.revealPath` |
| `open_external` | `dispatch_host_operation` | `control-gateway.openExternal` |
| `shadow_history_files` | `dispatch_host_operation` | `control-gateway.shadowHistoryFiles` |
| `shadow_history_file_pair` | `dispatch_host_operation` | `control-gateway.shadowHistoryFilePair` |
| `resolve_workspace` | `dispatch_host_operation` | `control-gateway.resolveWorkspace` |
| `create_project` | `dispatch_host_operation` | `control-gateway.createProject` |
| `sweep_project` | `dispatch_host_operation` | `control-gateway.sweepProject` |
| `project_chats` | `dispatch_host_operation` | `control-gateway.projectChats` |
| `relink_project` | `dispatch_host_operation` | `control-gateway.relinkProject` |
| `keep_chats_in_project` | `dispatch_host_operation` | `control-gateway.keepChatsInProject` |
| `rename_project` | `dispatch_host_operation` | `control-gateway.renameProject` |
| `close_project` | `dispatch_host_operation` | `control-gateway.closeProject` |
| `forget_workspace` | `dispatch_host_operation` | `control-gateway.forgetWorkspace` |
| `delete_sessions` | `dispatch_host_operation` | `control-gateway.deleteSessions` |
| `pick_skill_folder` | `dispatch_host_operation` | `control-gateway.pickSkillFolder` |
| `session_ui_profile_load` | `dispatch_host_operation` | `control-gateway.loadSessionUiProfile` |
| `session_ui_profile_save` | `dispatch_host_operation` | `control-gateway.saveSessionUiProfile` |
| `review_drafts_load` | `dispatch_host_operation` | `control-gateway.loadReviewDrafts` |
| `review_drafts_save` | `dispatch_host_operation` | `control-gateway.saveReviewDrafts` |
| `git_identity_get` | `dispatch_host_operation` | `control-gateway.getGitIdentity` |
| `git_identity_set` | `dispatch_host_operation` | `control-gateway.setGitIdentity` |
| `create_worktree` | `dispatch_host_operation` | `control-gateway.createWorktree` |
| `merge_worktree` | `dispatch_host_operation` | `control-gateway.mergeWorktree` |
| `remove_worktree` | `dispatch_host_operation` | `control-gateway.removeWorktree` |
| `restart_runtime` | `dispatch_host_operation` | `control-gateway.restartRuntime` |
| `engine_scrape` | `http::engine::dispatch_extra` | `control-gateway.engineScrape` |
| `check_dependencies` | `dispatch_host_operation` | `control-gateway.checkDependencies` |
| `start_dependency_install` | `dispatch_host_operation` | `control-gateway.startDependencyInstall` |
| `dependency_install_status` | `dispatch_host_operation` | `control-gateway.dependencyInstallStatus` |
| `cancel_dependency_install` | `dispatch_host_operation` | `control-gateway.cancelDependencyInstall` |
| `surf_extension_path` | `dispatch_host_operation` | `control-gateway.surfExtensionPath` |
| `surf_connect` | `dispatch_host_operation` | `control-gateway.surfConnect` |
| `surf_status` | `dispatch_host_operation` | `control-gateway.surfStatus` |
| `read_package_config` | `dispatch_host_operation` | `control-gateway.readPackageConfig` |
| `write_package_config` | `dispatch_host_operation` | `control-gateway.writePackageConfig` |
| `open_browser_extensions` | `dispatch_host_operation` | `control-gateway.openBrowserExtensions` |

Data-request ops (`data-gateway.js`): `list_files`, `list_sessions`, `list_all_sessions`, `list_launcher_sessions`, `search_sessions`, `cost_dashboard`, `workspace_info`, `read_session_messages`.

`read_session_messages` without a range returns the full array, as before. `tail`, `beforeEntryId`, `aroundEntryId`, and `aroundQuery` return one batch plus `totalMessages`, `messageCount`, `lastEntryId`, and the before-counts. `runtime_snapshot_request` may carry `messageCount` and `lastEntryId`. When Pi is not streaming, compacting, or holding a pending message, and `get_entries` with `since` set to that leaf id returns nothing with the same `leafId`, the snapshot sets `messagesOmitted` and leaves `messages` out. Pi's `messageCount` is the compacted context, not the branch length, so it is never compared with the disk count. The session tree loads its entries when its panel is opened.

Review drafts live in `review-drafts.json` in the app data folder, one list per project path (`review_draft_store.rs`). Review still never writes project files. A git worktree is a normal workspace. SPOPI writes no Pi settings into it, and reads which checkout it belongs to from its `.git` file.

`scripts/check-host-ops.mjs` cross-checks this table against the operation arms in `src-tauri/src/host/server/ops/dispatch.rs` and the gateways.

`read_package_config` and `write_package_config` take a package name. The host resolves the path from its own table and refuses an unknown name or invalid JSON. The file text is not logged. `surf_status` reads Surf's native host manifest; the live connection test runs only when the request asks for it.

The MCP ops run the bundled `pi mcp` CLI and are desktop-only. A successful add or remove fans out `mcp_config_changed`. Bridge ops in `extensions/bridge/project-trust-handlers.ts`: `get_mcp_project_trust`, `trust_project_in_pi` (only `ProjectTrustStore.set`), and `mcp_config_changed` (`scheduleReload`). SPOPI does not write `mcp.json`, `mcp-auth.json`, or `trust.json`.

## HTTP routes (files / git)

| Route | Handler | Notes |
|---|---|---|
| `GET /api/files/content` | `http::files::read_file_content` | `safe_join` |
| `PUT /api/files/content` | `http::files::write_file_content` | mtime guard |
| `GET /api/files/stat` | `http::files::file_stat` | size and mtime; the editor polls it to follow the disk |
| `POST /api/files/create` | `http::files::create_entry` | `safe_join`; refuses the workspace root, `.git`, and an existing path |
| `POST /api/files/rename` | `http::files::rename_entry` | `safe_join`; same refusals; case-only renames keep the new spelling |
| `POST /api/files/delete` | `http::files::delete_entry` | moves the file or folder to the recycle bin |
| `GET /health` | `http::routes::health` | protocol, bundled Pi version, `appDataScratch` |
| `GET /health/runtime` | `http::routes::health_runtime` | E2E ready signal |
| `GET /api/search` | `http::search::search_handler` | ripgrep, then walk |

Websocket Git commands are `git::dispatch` in `src-tauri/src/git/dispatch.rs`. They run on blocking workers (`spawn_blocking`). A push returns at once and uses its own worker. A read stops after 10 seconds, a write after 30 seconds, a commit after 5 minutes, a push after 2 minutes, and a worktree command after 10 minutes. The host stores no Git snapshot. A commit carries the HEAD and index tree the window last saw, and the host compares those with a fresh read. A mismatch is `staged changed`. A file that is partly staged needs one confirmation (`confirmPartial`) before the commit proceeds.

There is no `GET /api/git/diff`, `GET /api/git/stat`, or `GET /api/workspace-info`. Git status and diffs are websocket commands. `workspace_info` stays a data-request op.

## Layout intent

Rail | sidebar | editor-over-dock | full-height chat. The visual sketch stays in the workspace outside this repo. Deviations are allowed when the running app is clearly better; log them in the workspace verification notes.

## Tests

- Frontend: vitest + jsdom, co-located `*.test.js`.
- Rust: `#[cfg(test)]` in the same file; `bun run check:rust`.
- Pi RPC: `bun run smoke:pi-rpc` against the pinned binary.
- Screenshots: `bun run e2e:shot` writes into the workspace verification folder, not into this repo.
- `scripts/e2e/shot.mjs` drives a live host. They need `SPOPI_VERIFY_ROOT`, `SPOPI_E2E_REPO`, and `SPOPI_E2E_NONREPO`, and they stop unless `/health` reports `appDataScratch: true` (the host was started with `SPOPI_APP_DATA_DIR`).
