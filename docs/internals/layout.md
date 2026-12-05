# Source layout

What each module owns, and any rule that lives only there. The code says how.

## `scripts/`

- `k-bench.ts`: the `k-bench` command. `install.ts`, `uninstall.ts` and `status.ts` are its subcommands, `install-lib.ts` the installer's pure parts, and `command-lib.ts` what the three share. [Packaging](packaging.md) owns how they work.
- `tailscale-serve.ts`: reads the `tailscale serve` configuration, and owns the rule for which entry is k-bench's.
- `dev.mjs` and `dev-serve.ts`: `pnpm dev` and `pnpm dev:serve`, the Dev instance.
- `smoke.ts`: `pnpm smoke`.
- `release.ts`, `release-plan.ts`, `check-npm.ts` and `release-lib.ts`: the release tooling ([Releasing](releasing.md)).
- `fix-node-pty.mjs`: restores the execute bit pnpm drops from node-pty's `spawn-helper`.
- `record-hero.ts` and `scrub-recording.ts`: `pnpm screenshots:record` and `pnpm screenshots:scrub`, which make the README's hero recording and scrub private strings from it.
- `screenshots/`: `pnpm screenshots`, which takes the docs' images with Playwright, one set per `*.shots.ts` file. `demo-home.ts` is the made-up home folder they run in, `privacy.ts` what must never show in an image, `recording.ts` the recording format and `play.ts` its player; `images.ts`, `fixtures.ts` and `global-setup.ts` support them.

## `src/server/`

- `main.ts`: the entry point. `server.ts` wires one instance together and stops it in order: it only composes the modules, and connects each one's "state changed" event, and the Bell watch, to the state feed.
- `config.ts`: what differs between the Installed instance, the Dev instance and tests.
- `access-guard.ts`: the login and Origin checks ([Access](access.md)).
- `app.ts`: the HTTP API ([The API](api.md)), mapping the service's refusals to status codes.
- `static.ts`: serves the built front end.
- `service.ts`: the domain rules: what may be created, changed, opened, deleted or restarted, and when a Prime and Worker start.
- `store.ts`: the SQLite database and its append-only migrations. It never records whether a Session is running ([ADR 0002](../adr/0002-tmux-is-the-source-of-truth-for-liveness.md)).
- `tmux.ts`: the only module that runs tmux, as a general adapter that knows nothing about Claude Code: it starts a Session running the command it is given, lists Sessions with the pane options its caller names, changes a pane option only while it has a given value, and waits on channels, also calling its watchers now and then without a signal, so a missed one is caught up. It keeps no state about Sessions, owns the Bell rule ([The Bell](bell.md)), and binds the wheel to scroll History one line per report. Its server configuration passes OSC 52 copies and terminal hyperlinks (OSC 8) through to the browser terminal, and it starts every Session with `FORCE_HYPERLINK=1`, since Claude Code sends no hyperlinks inside tmux without it. That is set on the Session, not the tmux server, because a server an earlier k-bench started keeps its old environment.
- `session-program.ts`: what a Session runs, on every launch, from its stored row: a login shell or Claude Code, by its kind. For a Claude Session it decides the [Launch options](api.md#launch-options) (k-bench's for a Prime or Worker's role, otherwise the Session's own) and whether to start or resume ([Restarting resumes the conversation](../guide/claude-code.md#restarting-resumes-the-conversation)), which takes no record of whether a Session has ever started. It owns the flags, the `--settings` that place the hooks, the status line wrapper around the owner's own status line, and the launcher script ([ADR 0005](../adr/0005-k-bench-launches-claude-code.md)).
- `session-states.ts`: Working, Waiting and Idle ([Claude Session states](session-states.md)): the hooks that write them, their pane options and channel, the owner's answer ending Waiting, settling to Idle, the one read of a Session's state, and the event that says one changed.
- `claude-report-intake.ts`: what Claude Code reports to be kept ([ADR 0005](../adr/0005-k-bench-launches-claude-code.md)): the conversation each Claude Session has moved to, with its Transcript's file, and the status line readings, which carry each Claude Session's Model and Context used and the owner's Usage limits. It owns how they arrive (the `SessionStart` hook, and each reading's file in the data folder), is the only thing that stores them, and says when it has, so the state feed hears of it. A transcript file is taken only when it is named for its conversation. Every status line input is a reading, so the Model and Context used arrive before the first reply and on plans without Usage limits. A reading is a file, not a tmux option like the hooks' reports, because a whole status line input can be several kilobytes. It is named after its Session at launch, so one left just before the Session stopped, or while k-bench was down, is still that Session's. The Model and Context used go with their Session; the Usage limits are the owner's. State and Transcript reads don't wait for reports, so a Transcript opened within milliseconds of a `/clear` may show the conversation before.
- `claude-commands.ts`: what the Session program, the states and the intake share to put commands into a launch: the hooks' shape, the silent hook and shell quoting.
- `reconciler.ts`: squares the store with tmux: liveness and orphans only ([ADR 0002](../adr/0002-tmux-is-the-source-of-truth-for-liveness.md)). It kills tmux sessions with no store row, sparing those being started, at startup, on every state read and on every Transcript read.
- `transcript.ts`: the Transcript reader, the only module that reads Claude Code's transcript files. Claude Code documents where they live but not their lines, which change between releases, so an entry it doesn't recognise becomes a raw item, never an error ([ADR 0005](../adr/0005-k-bench-launches-claude-code.md)). `transcript-pager.ts` reads whole lines backwards from the end of the file a chunk at a time, so a long conversation opens as fast as a short one, and `transcript-entries.ts` turns Claude Code's entries into turns of k-bench's own items.
- `attachments.ts`: a browser terminal's whole life on a Session, including which terminal holds the Session's window and sizes it ([ADR 0011](../adr/0011-k-bench-decides-each-sessions-window-size-not-tmux.md)), and telling `session-states.ts` what the owner sends. `terminal.ts` is the terminal WebSocket, a thin adapter onto it.
- `state-feed.ts`: change detection and revisions for the events WebSocket, `events.ts`.
- `directories.ts`: a folder's subfolders, for the folder picker.
- `naming.ts`: the "(2)"-style suffix for a name already taken.

## `src/shared/`

The server, the browser and the tests all import these, so they use no Node APIs.

- `state-protocol.ts`: the state snapshot, the `State-Revision` header and the events path. The Usage limits and each Claude Session's Model and Context used in it are facts, the last reported; the browser works out what to show from them and the time, so a limit can change with the clock and no new snapshot.
- `terminal-protocol.ts`: the terminal WebSocket's messages and close codes.
- `launch-options.ts`: the Launch options, their choices, the defaults, and k-bench's own for a Prime and a Worker.
- `session-roles.ts`: the one way the server and the browser tell the Prime, the Worker and the Other Sessions apart.
- `transcript-protocol.ts`: a Transcript page in k-bench's own items, so the browser never sees Claude Code's format.

## `web/src/`

Vite, React, Tailwind, shadcn/ui and xterm.js; `@/` aliases `web/src/`. `main.tsx` mounts `App.tsx`, the shell, inside the one `TooltipProvider`. The shell sits inside shadcn/ui's `SidebarProvider`, with everything beside the sidebar in its `SidebarInset`, and picks the desktop layout or the Phone layout. `index.css` is the global styles and the theme tokens, `lib/utils.ts` shadcn/ui's class helper, and `lib/focus.ts` decides whether a closing menu or dialog hands focus back to its trigger. What a Device keeps is in browser storage under `k-bench.*` keys, each owned by the module that reads it; `perWorkspaceStorage.ts` reads and writes the ones kept per Workspace.

State and connections:

- `api.ts`: the typed client for the HTTP API.
- `stateClient.ts`: the events WebSocket kept connected, and waiting for a change to show, with no React. `useAppState.ts` mirrors it into React and builds the owner's actions. It lays a right Pane change over every snapshot until one from the Host shows it, so an older snapshot can't swap the Pane back.
- `terminalConnection.ts`: one terminal's WebSocket, with no React and no xterm.js: when it retries and when it stops for good, and when it claims the Session's window ([ADR 0011](../adr/0011-k-bench-decides-each-sessions-window-size-not-tmux.md)). The browser's counterpart of `attachments.ts`.

Views:

- `workspaceView.ts`: works out the desktop's Panes from the state (what each shows, the Tabs, which is shut, which has the keyboard), and components render what it says. It owns each Workspace's divider, shut Pane and Pane with the keyboard, kept on this Device so a Workspace opens as the [Open Workspace](../../GLOSSARY.md) rule says; the right Pane's Tabs are the Host's. It also owns what runs once per page load at any size: opening the Open Workspace, the browser tab's title, and forgetting stale stored choices.
- `phoneView.ts`: the same for the Phone layout: which Session of the Open Workspace is on screen, kept per Workspace on this Device.
- `workspaces.ts`: what both views and the sidebar read off the state: the Open Workspace, and which marker a Session shows and which hint other Sessions give ([The marker](session-states.md#the-marker)).
- `folders.ts`: the folder picker's pure path work: Places, breadcrumbs, typed paths and new folder names.
- `transcriptView.ts`: which Transcripts are open on this page, one per Pane and one for the Phone layout, each for the Session it was opened for, so it closes once its place shows another, or none (a Pane shut to its Rail, or a change of layout). Nothing about it is kept. `transcriptPages.ts` fetches an open Transcript's turns: the latest page as it opens, then each page before as the owner scrolls near the top, which `Transcript` adds above. `Transcript` keeps the reader's place itself as turns are added or change height (Markdown and highlighting arrive late, the Pane resizes), rather than leaving it to the browser's scroll anchoring, which not every iPhone browser has.
- `transcriptMarkdown.ts`: the one place a Transcript's text becomes HTML. markdown-it leaves raw HTML as text and links only addresses written with `http://` or `https://`, since a file name such as `plan.md` would otherwise link to a domain, and draws an image as a Link to it, so opening a Transcript fetches no address. DOMPurify sanitises the HTML, because replies hold arbitrary text. `shikiHighlighter.ts` is shiki, the only module that knows it; `highlighting.ts` fetches it with `import()`, and each language's grammar the first time a code block in it shows, so the terminal's first load doesn't grow. `preloadReading.ts` decides when shiki and Markdown load: once the browser is idle after a Claude Session's terminal first shows, so they are usually ready before the first Transcript opens and its text doesn't reflow as they arrive, but never hold up the terminal; or as a Transcript opens, if that comes first.
- `useIsPhone.ts`: the one breakpoint for the Phone layout. `useKeyboardUp.ts`: whether the on-screen keyboard is up, and the area the app fits into then. `useSidebarCollapsed.ts`: whether the sidebar is collapsed on this Device, which `App.tsx` hands the `SidebarProvider`.

The terminal:

- `terminalLook.ts`: the terminal's one look ([ADR 0009](../adr/0009-the-terminal-stays-on-xterm-js-drawn-in-the-dom.md)), which `Pane` shares so no seam shows.
- `terminalInput.ts`: input that doesn't come from the keyboard (the Extra keys, the one-shot Ctrl, Paste), sent the way typed keys are.
- `wheelReports.ts`: the only web module that knows tmux scrolls one line per wheel report, the binding in `tmux.ts`.
- `touchScroll.ts`: turns drags and flicks into whole-line scrolls, and tells its caller of a tap, which the caller may claim so the browser makes no click of it. It knows nothing of xterm.js or tmux.
- `links.ts`: the one place that decides what a [Link](../../GLOSSARY.md) is, how it opens and which click or tap opens it, plain-text web addresses included. It catches an opening click before it reaches the terminal, because xterm.js reports a click to tmux on mousedown, before its own link handling runs. It leaves out a plain-text address that reaches the last column, as [the guide](../guide/using-k-bench.md#history-scrolling-and-copying) tells the owner, because tmux redraws the screen itself and xterm.js can't rejoin a wrapped row. A Transcript's Links open through the same check and opener.
- `usageLimits.ts`: the one place a Usage limits reading and the time become what the sidebar shows (Pace, how full it reads, whether it is maxed or out of date), so every view of a limit agrees, and agrees with the owner's own status line. `useUsageLimitViews` keeps that current with the clock, waking at a limit's reset so it greys without a new snapshot.
- `contextUsed.ts`: the one place a Claude Session's report becomes what a Context used meter shows (the rounded share, how full it reads, greyed while Stopped, and the Model and tokens), so every meter agrees.
- `smartTyping.ts`: where Smart typing is offered, and each Session's choice on this Device. `mirroredField.ts` is its DOM and xterm.js side ([ADR 0006](../adr/0006-smart-typing-mirrors-the-typed-line.md)), `smartTypingEdit.ts` the pure comparison that turns a keyboard edit into Backspaces and text.

## `web/src/components/`

Components render what the view modules decide.

- `Transcript`: a Claude Session's Transcript, drawn over the element around the terminal rather than inside `Pane`, so it covers exactly the terminal's area without measuring it, and survives its Session becoming Stopped. The terminal stays mounted underneath. While the Transcript is open the terminal doesn't take the keyboard and lets go of its Session, so its [Bell](bell.md) can be raised, and it takes both back as the Transcript closes. In the Phone layout it takes back only the Session, because taking the keyboard would raise the on-screen keyboard. `TranscriptItem` draws each item, `TranscriptTool` an opened tool call (its input as code, a diff or JSON, and its result), and `CodeBlock` every piece of code or output in it.
- `Markdown`: a Transcript's Markdown text, with every code block, however deep in a list or quote, drawn as a `CodeBlock` into the place the HTML keeps for it, so each is highlighted and has a copy button. `LazyMarkdown` keeps it, with markdown-it and DOMPurify, out of the first load. `CopyButton` copies a message, a reply or code. `LinkedText` makes the web addresses in the rest (code, a tool's output, thinking) Links, by the rule in `links.ts`, as React elements rather than HTML.
- `WorkspaceView`: the desktop's two Panes, their label bars, the divider and the Rails. Each label bar ends with a Claude Session's Transcript toggle and a Context used ring for the Session its Pane shows; focusing the ring only opens its tooltip, so it leaves the keyboard where it was instead of handing it to that Pane's terminal. `RightPaneTabs` is the right Pane's Tabs, on shadcn/ui's `Tabs` with no `TabsContent`, so switching Tabs never animates the Pane. `DesktopTitle` is the desktop's top bar: the Open Workspace, then the Session with the keyboard, which `workspaceView.ts` works out, with its Model and Context used. `ContextUsedMeter` is every Context used meter, a bar or a ring as its caller chooses, coloured with `usageLimitColours.ts` and drawn with the `MeterRing` the Usage limit rings use, so it looks like the Usage limits. `TopBarContextUsed` is the top bar's Model and meter: as the top bar narrows, the Workspace's name is cut first, then the bar becomes a ring, then the Model is cut, and the Session's name and the ring stay whole. A narrow top bar always shows the ring, by its width and not by the Phone layout, so a narrow desktop window gets the ring too. `SessionMarker` is a Session's one marker, the same everywhere it shows ([The marker](session-states.md#the-marker)), and `StatusDot` the dot it, a Workspace's tile and the phone's hints share. `Pane` is a Session's terminal, or Restart when it is Stopped; `MissingPane` stands in for a Stopped Session of a Missing Workspace.
- `PhoneView`: the Phone layout's Session, its title and the Sessions sheet the title opens, each with the Session's `SessionMarker`. `ExtraKeys` is the Extra keys row, laid out as equal columns so every key is the same width. It holds a Claude Session's Transcript toggle, and disables every other key while the Transcript is open, so none, an armed Ctrl included, can reach a Session the owner can't see. `TypingKeys` are the few keys that float over the terminal while the on-screen keyboard is up.
- `TerminalView`: xterm.js on a terminal connection, where the terminal modules above plug in. When it attaches again as a Transcript closes, it keeps the old screen until tmux's redraw is complete and swaps them in one frame, so no frame shows an empty terminal. A reconnect takes the same path. tmux marks where its redraw ends with synchronized output, which `tmux.ts` turns on for the browser terminal.
- `Sidebar`: the sidebar and its menus, on shadcn/ui's `Sidebar`: beside the Panes it collapses to tiles, and in the Phone layout it is the drawer. `SidebarTree` is its expanded rows (a Claude Session's carries a `ContextUsedMeter` ring), `SidebarTiles` its collapsed tiles, `SidebarDialogs` the dialogs its menus open, and `UsageLimitRows` and `UsageLimitRings` the Usage limits at the bottom of its footer, as rows when expanded and as rings when collapsed. `usageLimitColours.ts` colours both, so they look alike. `Reorderable` is every drag-to-reorder list, so a click, tap or swipe stays itself.
- `NewWorkspaceDialog`, `EditWorkspaceDialog`, `DeleteWorkspaceDialog`, `NewClaudeDialog`, `RenameSessionDialog`, `DeleteSessionDialog`: one dialog each. `FolderPicker` is the folder picker New Workspace and Change folder share: its Places and folder list are shadcn `Command`s, and it renders what `folders.ts` works out. Its path field's suggestions are hand-built, because a `Command` always selects one and Enter must go to the typed path.
- `WorkspaceTile`: a Workspace's letter tile, coloured from its name. `SessionIcon`: a Session's icon, by role and kind. `IconButton`: an icon-only button, named in a tooltip except in the Phone layout.
- `ui/`: the shadcn/ui components. `ui/sidebar.tsx` differs from shadcn/ui's in three ways: it has no keyboard shortcut, so Ctrl+B always reaches the terminal; it keeps no cookie, since `useSidebarCollapsed.ts` remembers the choice; and it uses `useIsPhone.ts` as its breakpoint.

## `test/` and `e2e/`

- `test/`: the Vitest tests, Seams 1 and 3. `test/harness/` holds their harnesses and `fake-claude.sh`, the stand-in for Claude Code.
- `e2e/`: the Playwright specs and harness, Seam 2.

See [Test seams](test-seams.md) and [Testing](../testing.md).
