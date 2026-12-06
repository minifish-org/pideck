# Pideck

Pideck is a local coding workspace powered by Pi Durable. Open a project in the Electron desktop app or in a terminal. The desktop app also provides a Git review panel and an interactive shell.

## Install and requirements

Download versioned builds from [GitHub Releases](https://github.com/minifish-org/pideck/releases). The v0.1.18 download targets macOS 14 or later on Apple Silicon (arm64). It is ad-hoc signed, without Developer ID signing or Apple notarization. macOS may refuse to open a downloaded build. Do not disable Gatekeeper or other system protections to install it; building from source is available below.

Install Git and keep it on `PATH` for change review. Windows also needs [Git for Windows](https://gitforwindows.org/) with Git Bash for the agent's `bash` tool; PowerShell alone does not provide that tool. Packaged builds include their own Node.js, npm, npx, and Playwright CLI, so a separate Node.js installation is unnecessary for normal packaged use. The first browser task needs an internet connection to obtain Playwright's matching browser and FFmpeg directly from their upstream download services; later tasks reuse the application-data cache.

| Platform | Requirements and validation |
| --- | --- |
| macOS | macOS 14 or later, as required by the pinned browser installer. The packaged workflow has been exercised on Apple Silicon (arm64); Intel (x64) is a packaging target awaiting native acceptance. |
| Windows | x64 packaging target. Git for Windows/Git Bash is required; native acceptance is pending. |
| Linux | x64 and arm64 packaging targets, with Chromium's supported operating-system libraries and a working desktop secret store. Native acceptance is pending. |

These are packaging targets, not a claim that every operating-system release or architecture has completed product acceptance. Release notes must state the targets actually tested for that artifact.

## Run locally

Use Node.js 24.22.3 for Electron and TUI development, matching `.nvmrc` and CI. Follow the Git/Bash requirements above. Native dependencies may require your platform's C/C++ build tools if a matching prebuilt binary is unavailable.

```sh
npm ci --engine-strict
npm run dev
```

Installation runs Electron Builder's native dependency preparation against the pinned Electron version, including node-pty's executable spawn helper. Do not skip the root install script for a working development terminal. Chord's optional React peer is narrowly overridden to retain the renderer's patched React version rather than downgrade it to the peer's exact patch.

The first development launch prepares the desktop package’s tool environment with Node.js 22.23.5, npm, and Playwright CLI. Preparation downloads pinned artifacts into `release/automation-downloads/`. Later launches reuse the verified download cache. `npm run build` only compiles the app and does not download browser executables. To prepare the tools separately, run `npm run prepare:automation`. Browser executables are prepared by the pinned upstream installer when first needed, under application data.

Choose a project folder to begin. Opening it allows Pideck to read, edit, and run commands with your user account’s permissions, including outside that folder. Pideck creates the session when you send your first message and keeps unsent text, attached images, model and thinking choices as a draft. Expand a project in the sidebar to browse its sessions. Each project's plus button stays visible and starts a session there. The search button beside **Projects** searches session titles and project names across all projects, including collapsed projects; use ↑/↓ and Enter to open a result. The plus button beside it opens another folder. **Model providers** offers each provider’s available connection methods. These may include an API key, browser sign-in, a device code, or a provider-specific configuration prompt. Choose a model and, when supported, its thinking level in the same composer menu. New sessions default to Medium when the model supports it. Manually changing the thinking level saves a preference for that project; later new sessions inherit it, while existing sessions and their draft choices keep their own settings. Unsupported levels fall back to Medium or another level the selected model supports. Connected providers with dynamic catalogs can refresh their model list. Pasted images appear as thumbnails, and images in the composer or conversation open a full preview when clicked.

During a run, the queue icon (**Queue next**) adds the message as a follow-up. Drag a queued message to move it among messages of the same kind, or focus it and use Alt+↑/↓. Hover over or focus a queued row to reveal its edit, delete and steer buttons (touch devices keep them visible). Steering applies at Durable’s next turn boundary. Editing uses the main composer: save with the check button or Enter, and cancel with × or Esc. Existing image attachments appear as clickable thumbnails and remain attached; queue editing changes only the text. Your ordinary draft, including its own attachments, returns afterward. While you edit, that message and the messages queued behind it wait in place, even when the current task finishes. Saving sends the revised text when its turn arrives; cancelling keeps the original text. Closing the window, restarting the app, or reconnecting its workspace process preserves the edit and queue position. Reopen to continue editing; only Save or Cancel releases the message. Use **Branch from here** on a committed assistant reply to create a separate session. The sidebar keeps session branches expanded beneath their native source sessions, with compact indentation and vertical ancestry guides; use ←/→ to navigate between parents and children. Projects remain collapsible. Branches still share the project folder; they are not Git branches or worktrees. Durable automatically summarizes older context as the model approaches its limit. The full conversation stays in SQLite and **Load earlier** opens more of the transcript.

Committed user messages can be copied but not edited or resent in place. Queue editing remains available for messages that have not run. Existing conversations and branches are kept.

Replies support heading links, footnotes, GitHub-style alerts, and simple collapsible details. Streaming formatting is repaired only for display; saved messages and copied source keep their original text. Code blocks follow the current appearance, can show a filename, wrap long lines, and collapse long blocks. Each block’s copy button preserves its exact whitespace; unknown languages remain plain text. Tables can wrap, scroll, expand, and copy their contents as TSV or CSV.

Markdown screenshots load on demand after the reply finishes. Pideck prefers images already saved by the native `read` tool and labels them **Saved in conversation**. Otherwise, it reads raster images only from the selected project or that conversation’s browser output and labels them **Current file**—not a historical snapshot. Read a screenshot before linking it to preserve the captured version. PNG, JPEG, WebP and GIF are supported, with a 12 MB limit for current files. Remote and embedded images are not fetched automatically. Image previews support fit, actual size, zoom, dragging, and the +/−/0/1 keys; Esc closes the preview and restores focus.

Complete `mermaid` fences render diagrams on demand, with a source toggle and image preview. Configuration directives, external assets, links and custom styles are disabled; large or invalid diagrams retain their readable source. Complete `diff`/`patch` fences show read-only proposed changes with unified/split views, explicitly marked **Proposed · not applied**. These views never apply a patch. Math and general SVG/HTML previews are not enabled.

Image-heavy conversations keep a bounded amount of image data in the live view. Older attachments and tool screenshots show **View earlier image**; click it to read the original from the conversation and open its preview. Closing the preview releases that loaded image without expanding the live transcript.

If automatic workspace recovery stops, **Reconnect** and the project/session loading retry buttons can restart the unavailable workspace host. They reattach saved state without resending messages or terminal input. Changes ignores irrelevant Git-ignored build output while continuing to refresh tracked files and Git state.

The run control sits directly above the composer. **Cancel run** stops the conversation’s current work and withdraws its queued messages, including a queued message being edited; completed file changes remain. While the queue is nonempty, the control row shows that cancellation includes the queue. A running tool card offers **Cancel this tool**, which stops only that tool and reports its cancellation to the model so the rest of the run can continue. After cancellation or a failed run, **Continue** appears when there is unanswered context. It uses Durable’s native continuation without adding a user message or sending the composer draft. Automatic model retries, provider waits, and recovery after a workspace restart share the same status row. While a run is active, a compact clock beside its control continuously shows the elapsed time from that run’s actual start, including tool rounds and retry waits. Reopening the session keeps the same start time. When the run completes, fails, or is cancelled, the clock stops at its final total and remains in the same position; reopening keeps that total. The next run, including Continue, starts a new clock. Normal completion keeps the same stop button beside the final elapsed time, greyed out and disabled.

New sessions use a short heading from the first message. The title bar shows the current session on the left. **Changes** and **Terminal** stay fixed at the window’s upper-right edge whether either panel is open or closed. When starting a new session, the project name appears until the first message is sent. Click the session title, double-click its row in the docked sidebar, or press F2 on that row to rename it. The sidebar shows when a session is running, finished, or needs attention. The finished or failed indicator clears when you reach the result in the conversation. Pideck remembers the window, the reading position in each session, complete unsent drafts, and the last reviewed file. Image data lives in the trusted host’s SQLite store; browser storage contains only references. If saved images cannot be restored, retry or discard them before sending rather than silently sending text alone.

Completed results stay unread across relaunches until you view them. When background work finishes, fails or needs attention, Pideck sends a quiet system notification with the project name, current session title (including automatically generated titles) and status. Successful work includes a single-line preview of that task's final reply, up to 160 characters, with common Markdown formatting, fenced code blocks and images removed. If no text is available, the notification shows a generic completion message. Previews never use thinking, tool output or a previous task's reply; failures keep a generic status instead of exposing raw provider errors. Session titles and reply previews may contain task details and appear on the lock screen; control their visibility in the operating system's notification settings. Click a notification to reopen its session and show the result. Reading that result or removing its session clears the reminder. On macOS, the Dock badge counts unread completed sessions and follows the system's notification permissions. Pideck first requests permission when a background reminder is needed. Focus modes and notification settings remain under the operating system's control.

On macOS, closing the window keeps AI work and project shells running, including services started in the terminal. Clicking the Dock icon reopens the workspace; opening the app again restores a minimized window. Quitting ends the host and shells. Like an update restart, it asks for confirmation while AI work is active or a terminal may have running commands or unfinished input. A workspace with no active AI work and only verified idle shells quits silently; unavailable workspace or terminal status requires confirmation. Saved conversations and unread results remain available when you reopen. Drop a project folder onto the Dock icon to open it, or use **Open Folder…** in its Dock menu. The native window title follows the current session and project. After sleep, Pideck refreshes its read-only views without resending messages, replaying shell input, or replacing a healthy shell. A renderer crash automatically recovers the interface once; another crash within a minute requires explicit recovery rather than reloading in a loop. A React rendering error offers **Recover workspace**. Recovery reattaches the running host, conversations and held queue edits without resubmitting work.

Right-click a project or session name and choose **Remove project…** or **Remove session…**. The menu also opens with Shift+F10 or the context-menu key. Removal requires confirmation. Session removal clears its conversation, draft, and tool output stored in the app’s data directory. When branches block a parent’s removal, Pideck lists them and lets you open each one. Remove each branch before removing its parent. Project removal stops its terminal and clears all its sessions and local workspace settings. Files in the project folder are kept. Reopening a removed folder starts a new workspace. Work already running in other sessions continues during removal.

On confirmed quit or update restart, Pideck briefly lets running Durable steps finish and save their results while pausing the start of new steps. Work that remains unfinished is available for Durable to resume when the workspace reopens.

Small tool edits expand in chat. Larger edits open in **Changes**, where saved patches are marked **From chat**. Select a changed file to switch from a saved patch to its current Git diff. While open, Changes refreshes as files change. User messages and the final answer of each completed run always show their timestamps and actions, without requiring hover or keyboard focus. AI timestamps, Copy, and Fork appear once beneath that final answer; intermediate text and tool rounds do not repeat these controls. Elapsed time is shown by the live run clock rather than beside message timestamps. Copy includes the selected message’s visible text and tool output without serialized tool arguments. Short command output stays visible after success; long commands use a one-line summary until explicitly expanded. Longer output can be expanded, and an explicit choice to expand or collapse survives command completion. **Changes** and **Terminal** share the right sidebar. Click either button in the chat header to show that tool, or click the active button to close the sidebar. Changes keeps its selected diff, layout, and scroll position when you switch tools or close the sidebar. Drag the sidebar edge to resize it or double-click to reset it. At smaller sizes the selected tool fills the workspace and **Back to chat** returns to the conversation. The terminal starts an interactive shell in the project folder with the shell’s normal startup files. `Ctrl+C` interrupts the foreground command. **Restart shell**, in the terminal header, replaces the shell and keeps its scrollback. A clean `exit` closes the panel, and opening **Terminal** again starts a new shell with its previous scrollback preserved. A shell with foreground/background work, unfinished input or an uncertain idle state stays alive while you hide the panel, review changes, or switch projects. A hidden shell that can be proven idle is silently reclaimed after 30 minutes; at the four-shell limit, the oldest safe hidden shell may be reclaimed sooner. Opening it again silently starts a fresh shell without preserving the old process’s directory or temporary environment. Automatic reclamation requires compatible zsh/bash prompt integration and reliable Unix process inspection; unsupported shells/platforms are retained conservatively.

Links in replies open project files in **Changes** and web pages in your browser. Unchanged files open as read-only, syntax-highlighted previews. File links with line numbers select the referenced line in the diff or the full file when that line is outside the changed section. Text previews support UTF-8 files up to 1 MB; unsupported files explain why they cannot be previewed. Paths outside the project and unsupported link types stay plain text. Model choices are grouped by provider; hover over a context value or image icon for the exact capacity and capability.

Choose **View → Appearance → Follow System, Light, or Dark** to change the whole app’s appearance, including terminals, diffs, menus, and dialogs. Pideck remembers the choice. Existing profiles keep Dark until you choose otherwise; new profiles follow the system. Switching appearance keeps running shells, terminal output, and the selected diff, layout, and scroll position.

Pideck saves API keys and sign-ins entered under **Model providers** in `provider-credentials.json` in the profile. The desktop and terminal read the same file on demand. Pideck manages the file independently of the operating system credential store and Pi CLI. On macOS and Linux the file is owned by the current user with mode `0600`. On Windows it relies on the user profile’s access controls. The file contains plaintext credentials, so protect it and its backups as you would the keys themselves. Keep custom profiles outside Git working trees, or make sure Git ignores `provider-credentials.json` and its temporary files before saving credentials there.

If you used a version with an encrypted credential store, reconnect each provider once in the desktop app. Pideck leaves the old encrypted files in place and uses the new file for saved connections. If an interrupted run reports a missing connection after upgrade, reconnect its provider and use **Continue**.

A saved connection that fails its availability check can still be changed or removed. Failed runs retain a bounded, redacted provider diagnostic when available. Supported provider environment variables are available to pi-ai in the trusted workspace process. Pideck excludes them from tool, review, and terminal subprocess environments.

## Run in a terminal

Use the same Node.js 24.22.3 setup as Electron. After installing the dependencies, build and launch the terminal client.

```sh
npm run build
npm run start:tui
```

The terminal opens the saved workspace. A `pideck` launcher on your `PATH` can open that workspace from any directory. Choose **Add project** on the welcome screen or in the sidebar, enter the path in **Project directory**, then press Enter or choose **Open project**. To open an existing project at startup, pass its directory as a positional argument or with `--project <path>`. Use `--session <id>` or `--model <provider/id>` to start at a specific conversation or model.

Manage model connections under **Model providers** in the desktop app. When the terminal opens that same profile, it uses its saved API keys and OAuth connections directly. Use `--env-only` to supply pi-ai provider environment variables, such as `DEEPSEEK_API_KEY`, without reading the saved credentials file.

Both clients use the same local project and conversation stores by default. Only one client can own a data directory at a time. Quit the other client before reopening that directory, or give the terminal a separate profile with `--data-dir /path/to/profile`. TUI also locks the metadata database used by older Electron builds. If interrupted work needs a provider the terminal cannot access, reopen the profile with the matching desktop app or supply the required connection in the terminal environment. The interrupted work stays recoverable.

Both clients open a draft when you use a project's **+** button and create the session on its first send. In the same profile, you can leave an unsent message in one client, close it, and continue editing in the other. Draft text, attachments, model and thinking choices, and in-progress queue edits are saved in the shared workspace. Each client keeps its own interface preferences. The terminal focuses the message field when you open or switch sessions and jumps to the latest message when a send is accepted. Tab moves between controls. Use Enter to send, Ctrl+J or Shift+Enter for a newline, **Stop** to cancel a running task, and **Continue** when that run can resume.

Use **Show sidebar** in the title bar to open projects and sessions. The sidebar docks beside chat in a wide terminal and opens as a drawer in a narrow one. Select a session to return to its composer, or press Escape to close the drawer and return focus to the sidebar toggle. Use **Search sessions** in the sidebar to find a session by title or project. Choose the title or use **Session actions** to rename a session. **Session actions** also opens session details and context compaction and offers session and project removal. In very narrow terminals, the title bar shows **≡** for the sidebar and **…** for session actions.

**Changes** shows changed files and their text patches and refreshes as files change. It opens beside the conversation in a wide terminal and uses the main pane in a narrow one. Press Escape or use **Back to chat** to close it. **Open project file…** reads a file by project-relative path, optionally with a line fragment such as `src/index.ts#L20`. A tool card can open its saved patch. **Model** opens a dialog for finding configured models and choosing a thinking level. **Queued messages** lets you reorder, edit, steer or discard a pending follow-up. With an image-capable model, **Attach images** accepts a PNG or JPEG path.

Click a tool's **[+]** to open its log and **[−]** to close it. Use the mouse wheel or drag the scrollbar thumb to review earlier messages. With the transcript focused, Home and End jump to the beginning and end. PNG and JPEG previews use the terminal's image support or colored character cells. Other formats retain a descriptive label. Use Electron for graphical review and diffs, the embedded shell, graphical provider management, and system notifications.

## Data and privacy

Pideck sends your prompts, attached images, relevant conversation context, and tool results through the model connection you select. Tool results can include source code and command output. Retention and use of those requests are governed by that provider; selecting a local endpoint keeps inference on that endpoint. Browser verification visits the project's URLs and any other URLs requested by the task. Checking for updates makes an anonymous request to GitHub. Pideck does not include a separate product analytics or crash-reporting service.

Conversations, queued work, tool output, drafts, browser session state, interface preferences, and saved model connections are stored locally. These files have no application-level encryption. Protect the computer and its backups accordingly. The default application data directories are:

| Platform | Directory |
| --- | --- |
| macOS | `~/Library/Application Support/pideck/` |
| Windows | `%APPDATA%\pideck\` |
| Linux | `$XDG_CONFIG_HOME/pideck/`, or `~/.config/pideck/` when unset |

An explicit `--user-data-dir` changes that location. `workspace.sqlite` stores project/session metadata and shared drafts, including attachments. `conversations.sqlite` stores Durable state, and `tool-output/` stores larger tool results. On upgrade, open both clients in turn before resuming edits if you previously used both. Each imports its legacy drafts on first launch. If a shared draft has already been edited or cleared, it takes precedence over a later legacy import. The original desktop records stay in browser storage, and the terminal saves its original records in `terminal-ui.json.legacy-drafts`. View preferences stay in desktop local storage or the terminal's `terminal-ui.json`. Isolated Playwright profiles and screenshots are kept under `automation/`. Temporary browser sockets may also exist in the operating system's temporary directory. These profiles are separate from your normal browser profile, but pages and browser state can still contain private information.

Use **Remove** in Pideck to remove a session or project and its associated saved work; project files are kept. Provider connections are managed separately under **Model providers**. The data directory, backups, and data already sent to a provider survive uninstalling the application. To discard an entire local profile, quit Pideck before deleting its data directory. This also loses its remaining conversations, drafts, settings, and saved connection file; deletion is not a promise of forensic erasure or backup removal.

Keep screenshots, browser storage, logs, `.env` files, `provider-credentials.json`, and exported conversations out of public bug reports and source commits. See [SECURITY.md](SECURITY.md) for reporting sensitive issues.

## Browser tools

Packaged Pideck includes a fixed standalone Node.js runtime with npm and npx, the complete Playwright CLI, and its matching browser installer. It does not redistribute Chrome for Testing or FFmpeg. At first use, the installer obtains these directly from the upstream service into Pideck's application-data cache; those upstream terms apply. Preparation needs an internet connection and may take time. The browser tool then uses that matching installation rather than a system Node installation or your normal browser cache. Exact versions and resource paths are recorded in `resources/automation/manifest.json` (inside `Contents/Resources/` on macOS), with the bundled tools' licenses and notices alongside the resources. [Browser distribution](docs/BROWSER_DISTRIBUTION.md) records the redistribution boundary and compatibility checks. Each conversation's browser data is separate from your normal browser profile. Playwright CLI remains available through the agent's existing `bash` tool, including its normal headed/headless browser, screenshot, snapshot, tracing, and scripting capabilities.

| Action | Shortcut |
| --- | --- |
| Open folder | ⌘/Ctrl+O |
| New session | ⌘/Ctrl+N |
| Search sessions | ⌘/Ctrl+K |
| Open model providers | ⌘/Ctrl+, |
| Toggle navigation | ⌘/Ctrl+Shift+B |
| Toggle review | ⌘/Ctrl+Shift+D |
| Toggle terminal | ⌘+Shift+T on macOS, Ctrl+\` on Windows and Linux |
| Focus prompt | ⌘/Ctrl+L |
| Navigate sidebar rows | ↑/↓, then Enter to select |
| Open a sidebar row's menu | Shift+F10 or the context-menu key |
| Request removal of a sidebar row | Delete or Backspace while the row has focus |

On macOS, Pideck checks for updates in the background at launch and on Sparkle's regular schedule while running. **Check for Updates…** starts a manual check from the Pideck menu, where you can also cancel it. Choose **Show Software Update…** in the same menu to bring an open update window forward. Choose **Install Update** once to download, verify, install and restart automatically; no second installation click is needed after the download. Pideck still asks before interrupting active AI work or terminal shells with possible running commands or unfinished input. Shells that Pideck can verify are idle close as part of the restart. If you defer the restart, the menu becomes **Restart and Update…**. Restarting preserves projects, sessions, drafts and held queue edits. Windows and Linux builds link to the release page when an update is available.

The first updater-enabled macOS build must be installed once manually: v0.1.1 and earlier contain no installer. Later updater-enabled releases use Sparkle with a public update-verification key embedded in the app. Both the update feed and archives require Ed25519 signatures; invalid or unsigned updates fail closed. This supports the current ad-hoc application signature without bypassing system protections or obtaining an Apple certificate. This does not add Apple notarization or remove first-install restrictions.

## Verify and package

Pull requests run the Electron frontend workflow through Durable and Playwright CLI and exercise the terminal client in a real PTY with tmux. Version tags and the workflow's opt-in manual native check also package a macOS app and run packaged, reliability and native lifecycle smoke checks. These checks do not publish a release.

```sh
npm run typecheck
npm run typecheck:tui
npm test
npm audit --audit-level=moderate
npm audit --prefix resources/npm-runtime --omit=dev --audit-level=moderate
npm run check:licenses
npm run verify:frontend
# The terminal check needs tmux and a preceding npm run build
npm run verify:terminal
npm run package
npm run check:distribution -- --report output/playwright/distribution.json
npm run smoke:packaged
npm run smoke:credentials # macOS: packaged GUI and terminal credential reuse after restart
npm run smoke:reliability # macOS: renderer crash recovery and safe native shell recycling
```

The frontend check uses the same bundled Node.js, CLI, and browser preparation path. Its first browser use needs the upstream download; no manual browser installation is required.

The default packaging command creates an unpacked local bundle. To prepare macOS arm64 download candidates without publishing them:

```sh
npm run package -- --mac dmg zip --arm64 --publish never
npm run sign:update -- release/Pideck-VERSION-arm64-mac.zip
```

Before a release, verify the final artifact's licenses and dependency inventory, install it with an isolated application profile and a disposable project, and run the packaged coding/browser workflow. Keep temporary reports and screenshots outside source commits. A build or a unit-test pass is not an installation or native acceptance result. Nothing in the validation workflow publishes a release.

Publish the signed `appcast.xml` beside the versioned macOS ZIP and other release attachments. `sign:update` runs Sparkle's upstream signing tools, using the `works.pideck.desktop.update-signing` account in the release builder's login Keychain. The application contains only its public key (`resources/updater-public-key.txt`), never the signing tools or private key. Keep that signing identity backed up securely; changing the embedded public key requires an authenticated key-rotation release. Package preparation downloads checksum-pinned Sparkle and Electron headers, builds the small main-process native bridge with Apple Command Line Tools, and includes Sparkle's license and notices. No compiler or extra setup is needed on the user's computer.

Packaging prepares Node.js and Playwright resources for the actual target and copies them into the app before signing. It verifies the final app's manifest, Node/npm/npx, CLI dependencies, and license notices rather than checking only the staging directory. Browser executables, profiles, and browser download caches are excluded from the app package. Supported targets are macOS and Linux on x64 or arm64, and Windows on x64. Other targets, including macOS universal and Windows arm64, fail explicitly. Linux still requires the operating-system libraries supported by the downloaded browser; preparation does not install system packages. Node.js downloads are checked against pinned SHA-256 values from the official release, and first-use browser downloads use the pinned Playwright installer's matching revision. Resource publication preserves relative symbolic links and rejects links that are absolute, broken, or escape the resource tree. Runtime profiles and output belong in application data; packaged automation resources are not an install or download cache.

The separate npm runtime includes `PIDECK-DEPENDENCIES.json` and `PIDECK-THIRD-PARTY-NOTICES.txt` for every physically installed package, including nested copies. Final packaging validates that inventory and its notice hash. Version-specific missing upstream texts are supplied from the fixed sources documented in [License supplements](licenses/README.md); a package's declared license alone cannot pass the check.

The frontend check starts Vite from Durable’s `bash` tool, drives an isolated Playwright CLI session, and reads the screenshot through Durable’s image input. It uses a deterministic test model and browser fixture. The packaged smoke test opens the real desktop app with a temporary profile and a local Responses endpoint. It uses pi-ai’s Azure adapter, streams output through Durable, runs the coding tools, reviews the result, and tests recovery by terminating the workspace process mid-request. It also checks native terminal input, scrollback, rebuilding, and resizing. The unpacked desktop bundle is written to `release/`. `npm run smoke:reliability` additionally injects real renderer crashes in the packaged app, checks consecutive-crash throttling and draft/queue/PTY reattachment without duplicate requests, verifies redacted HTTP 429 diagnostics, and exercises silent safe shell reclamation against the packaged native PTY. It uses an accelerated test clock for the 30-minute idle path and the unmodified host for capacity-pressure reclamation.

Run `node scripts/smoke-native.mjs` on macOS after packaging for windowless work, terminal/server survival and reattachment, native folder entry, window titles, quit confirmation, and wake-event resynchronization. This check uses a disposable profile and intercepts notification delivery and Dock calls: its screenshots and adapter assertions do not prove an OS banner, notification authorization, an actual Notification Center click, or hardware sleep/wake. Check those separately with the packaged app and an authorized system notification setting. Native notifications are optional and never block coding if authorization is denied.

On macOS, packaging lets electron-builder select an available signing certificate and respects explicit signing configuration and supported `CSC_*` inputs. With no signing configuration and no usable macOS application identity, the local packaging script explicitly selects ad-hoc signing, including on Apple Silicon; electron-builder 26.18 does not provide that fallback itself. It uses the pinned builder's identity filtering, so an iOS-only certificate does not suppress the fallback. A failed identity lookup stops packaging. An ad-hoc development bundle is not a Developer ID signed or notarized release.

On macOS, `npm run smoke:credentials` uses the packaged desktop app, the built terminal client, and tmux. It enters a dummy key through the desktop form in a disposable profile, checks the file owner and mode, and verifies that both clients can send authenticated requests to a local fixture after restarting. Use `-- --app /path/to/Pideck.app` to test a different package output directory.

## License and source

Pideck is licensed under [AGPL-3.0-only](LICENSE). Its source, build scripts, and dependency lockfile are available in [this repository](https://github.com/minifish-org/pideck). Source for a versioned binary must be available at its matching release tag, with the build commit recorded in its release notes; use that revision when reproducing a report. Bundled dependencies retain their own licenses and notices. The `private` flag in `package.json` prevents accidental npm publication; it does not restrict this source license or GitHub releases.
