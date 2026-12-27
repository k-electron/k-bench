# The API

The contract between the server and its clients. The rules the owner sees are in the [guide](../guide/README.md), and how a Claude Session launches and resumes is [ADR 0005](../adr/0005-k-bench-launches-claude-code.md).

## Conventions

- Every request and upgrade needs the login described in [Access](access.md). A request body must be `application/json` (415 otherwise).
- A refusal answers `{error}`, a message for the owner: 404 for an unknown Workspace or Session, 409 for a conflict, 422 for anything else invalid. On the Installed instance, whatever starts a Session, or lists or makes a folder, answers 503 when no tmux server is running, since [only the Helper may start one](../adr/0012-sessions-get-folder-access-from-a-helper-app.md).
- Every successful request that is not a `GET` answers with a `State-Revision` header. The client that made the change waits for an events snapshot whose `revision` is at least that number, and then sees its change. Revisions start again from 0 when the server restarts.

## The state

`GET /api/state` answers 200 with the state. The events WebSocket sends the same shape with `revision` added. Both are defined in `src/shared/state-protocol.ts`.

- `openWorkspaceId`: the Open Workspace (the one last opened, else the first by position), or `null` when there are no Workspaces.
- `workspaces`, in the owner's order, each `{id, name, folder, position, createdAt, missing, sessions, rightPane}`. `createdAt` only orders by age. `missing` is true when the folder no longer exists.
- `sessions`: the Prime, the Worker, then the Other Sessions in the owner's order, each `{id, name, kind, role, status, bell, activity, report}`. `kind` is `"shell"` or `"claude"`, `role` is `"prime"`, `"worker"` or `null` for an Other Session, and `status` is `"running"` or `"stopped"`. `bell` is whether it has a [Bell](bell.md). `activity` is a running Claude Session's state, `"working"`, `"waiting"` or `"idle"` ([Claude Session states](session-states.md)), and `null` for a shell or a Stopped Session. `report` is a Claude Session's Model and Context used as its status line last reported them, `{model, contextUsed, tokensUsed}`: the Model's display name, the share of Claude Code's auto-compact window used (0 to 100) and the tokens in the conversation. Each field is `null` until a report carries it and keeps its last value when one leaves it out, except that a report on a new Claude conversation empties `contextUsed` and `tokensUsed` unless it carries them. `report` is `null` for a shell and before the first report, and stays while the Session is Stopped.
- `rightPane`: `{shown, tabs}`, the Other Session ids opened in the right Pane as Tabs, in order, and the one shown, `null` for the Worker.
- `usageLimits`: `{fiveHour, weekly}`, the last reading of each Usage limit, or `null` before the first: `{usedPercentage, resetsAt, receivedAt}`, the share used (0 to 100), when its window resets and when the reading came, both in milliseconds since the epoch. Every Claude Session's status line redraws on Claude Code's refresh interval with the Usage limits as they were at that Session's own last reply, so the newest reading isn't always the latest news: a reading of a later window wins, and within a window the one used most, since its share used only grows. A limit a reading leaves out keeps its last value.

- `settings`: the owner's [Settings](../../GLOSSARY.md) in force, k-bench's defaults filled in, defined in `src/shared/settings.ts`: `{contextUsed: {yellowFrom, redFrom}}`, the token counts from which Context used is yellow and red.

A Claude Session's Launch options, conversation ID and transcript file are not in the state.

## Endpoints

- `GET /api/health`: 200 `{status: "ok"}`. What `k-bench status` asks.
- `GET /api/directories?path=&hidden=1`: 200 `{path, parent?, directories, root}`, the subfolders (`{name, path}`) of `path` for the folder picker, and `root`, the picker's Home. Without `path` it lists where the picker opens. Hidden folders only with `hidden=1`. 422 unless `path` is an existing absolute folder.
- `POST /api/workspaces` `{folder, name?, createMissingFolders?}`: 201 `{id, name, folder}`. Creates a Workspace with its Prime and Worker, neither started. With `createMissingFolders: true` a missing folder is made once every other check has passed. 409 for a taken name, or for a folder another Workspace has, with `{workspace: {id, name}}` naming it. 422 for a folder that doesn't exist or can't be made.
- `PATCH /api/workspaces/:id` `{name?, folder?, createMissingFolders?}`: 200 the Workspace. Renames it and/or changes its folder, making neither change if one is refused. 409 as for creating, 422 for a blank name or a folder that doesn't exist, 404.
- `PUT /api/workspaces/order` `{ids}`: 200 `{ids}`. 422 unless it lists every Workspace exactly once.
- `DELETE /api/workspaces/:id`: 204. Ends its Sessions and forgets it; the folder is never touched. 404.
- `POST /api/workspaces/:id/open`: 200 `{id}`. Makes it the Open Workspace and, unless it is Missing, starts its Stopped Prime and Worker, answering once they have started. It changes nothing else, so its right Pane stays as it was. 404.
- `PUT /api/workspaces/:id/right-pane` `{shown, tabs}`: 200 `{shown, tabs}`. Replaces the right Pane record. 422 unless every Tab is an Other Session of the Workspace, at most once, and `shown` is `null` or one of the tabs. 404.
- `POST /api/workspaces/:id/sessions` `{name?, claude?}`: 201 `{id, name}`. Creates and starts a shell Session or, with `claude`, a Claude Session with those [Launch options](#launch-options). A blank name gives "session N". 409 for a taken name, "Prime" or "Worker". 422 for a Missing Workspace or a Launch option that isn't one of the choices, naming the field (`claude.model`). 404.
- `PUT /api/workspaces/:id/sessions/order` `{ids}`: 200 `{ids}`. 422 unless it lists every Other Session of the Workspace exactly once (never the Prime or Worker). 404.
- `PATCH /api/sessions/:id` `{name}`: 200 `{id, name}`. 409 for a taken name, "Prime" or "Worker", or a Prime or Worker; 422 for a blank name; 404.
- `DELETE /api/sessions/:id`: 204. Ends its program and forgets it and its Tab. 409 for a Prime or Worker, 404.
- `POST /api/sessions/:id/restart`: 200 `{id, name}`. Starts a Stopped Session again; a running one is left alone. 422 when its folder is gone, 404.
- `GET /api/claude/launch-options`: 200, the Launch options last used to create a Claude Session, all Default when there are none.
- `GET /api/sessions/:id/chat/page`: 200, a page of the Session's [Chat](../../GLOSSARY.md), defined in `src/shared/chat-protocol.ts` with every kind of item in it. `{status: "ok", turns, start, before}` holds the conversation's latest turns (about 20), oldest first, the cursor its first turn starts at, and `before`, a cursor for the page before them, or `null` at the conversation's start. `?before=<cursor>` asks for that page: the turns before the ones that answered the cursor, with its own `before`, so following each cursor until `null` reads the whole conversation back with no turn lost or repeated. A cursor is opaque. It holds a place in the conversation's file, which Claude Code only appends to, and which conversation that is. A conversation with no messages yet has no turns, and so does one whose file isn't there, since Claude Code writes the file only once the first message is sent. Instead of turns, `{status}` says why there are none: `"shell"` for a shell, `"restart"` for a Claude Session whose Claude Code hasn't reported the file, as one launched before k-bench followed transcripts never does until it restarts, `"unreadable"` for a file that is there but can't be read, and `"changed"` for a cursor the file no longer reaches: the file shrank or went, or the Claude Session moved to another conversation (`/clear`). 404 for an unknown Session.
- `POST /api/sessions/:id/chat/send` `{text, how}`: 204 once `text` is typed into Claude Code's prompt box, and sent if `how` is `"send"`; `"edit"` leaves it there for the owner. 409, with nothing typed, unless Claude Code shows its prompt box ([ADR 0013](../adr/0013-a-chat-types-into-claude-code-after-reading-its-screen.md)), or when sending would lose text the owner put aside there. 422 for a message with nothing in it, or a lone `/` or `!`. 404.
- `POST /api/sessions/:id/chat/stop`: 204 once Claude has been interrupted, as Esc does. Asked again within a second it does nothing more, since Claude Code takes a second Esc as another key. 409 unless the Session is Working and shows its prompt box. 404.

- `PUT /api/settings/context-used` `{yellowFrom, redFrom}`: 200 the pair. Saves when Context used turns yellow and red, in tokens. 422 unless each is a whole number of thousands from 1,000 to 1,000,000 and `yellowFrom` is below `redFrom`.
- `DELETE /api/settings/context-used`: 204. Forgets the owner's pair, so it takes k-bench's default.

## Launch options

`{model, effort, advisor, focusView}`, defined in `src/shared/launch-options.ts`. A field left out is Default, which passes no flag, so the owner's own Claude Code settings apply. `src/server/session-program.ts` maps each choice to Claude Code's flags.

- `model`: `default`, `fable`, `opus`, `sonnet` or `haiku`.
- `effort`: `default`, `low`, `medium`, `high`, `xhigh` or `max`.
- `advisor`: `default`, `off`, `fable`, `opus` or `sonnet`.
- `focusView`: a boolean, `false` by default.

A Prime or Worker is always launched with k-bench's current options for its role, and none are stored with it.

## WebSockets

- `GET /api/sessions/:id/terminal?cols=&rows=&claim=`: one Session's terminal, opened at the client's size; `claim=1` claims the Session's window as it opens. Output arrives as binary frames. The client sends JSON text frames: `{type: "input", data, automatic?}`, `{type: "resize", cols, rows}` and `{type: "claim"}`. Defined in `src/shared/terminal-protocol.ts`.
  - One terminal holds the Session's window and sizes it. A terminal takes the hold with `claim=1`, a `claim` message, or input; a `resize` from the holder resizes the window, and from any other terminal only that terminal's own tmux client. `automatic: true` marks input the terminal sent by itself (answers to tmux's queries), which never claims. When a client should claim is [ADR 0011](../adr/0011-k-bench-decides-each-sessions-window-size-not-tmux.md)'s rule.
  - Close code 4410 means the terminal has ended (the Session was deleted or is Stopped), so the client must not reconnect; 1011 means it couldn't be attached, and the client may try again.
- `GET /api/sessions/:id/chat?from=`: one Session's Chat, kept up to date. The server sends JSON text frames, defined in `src/shared/chat-protocol.ts`: the latest page, then each item as it is added or changes, the messages Claude Code holds in its queue, and whether the Session takes a message now. `from`, a page's `start`, opens it from there instead, so a client that was away catches up with no gap. A new page replaces everything when the Session moves to another conversation. Clients send nothing. Close code 4410 means the Session was deleted.
- `GET /api/events`: the full state with its `revision`, as a JSON text frame, on connect and again whenever it changes, whether from a request on any Device or from tmux, such as a shell exiting. Clients send nothing.
