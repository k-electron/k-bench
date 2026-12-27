# Using k-bench

Open the URL that `k-bench install` printed. The sidebar lists your Workspaces, and the main view shows the Open Workspace: its Prime in the left Pane and its Worker in the right one. The words in this page are defined in [GLOSSARY.md](../../GLOSSARY.md).

![The Prime on the left, and a dev server in the right Pane, whose Tabs show the Worker and the dev server](../images/desktop.png)

## Workspaces

A Workspace points at one project folder on your Mac, and every Session in it starts in that folder. A folder has at most one Workspace, so a project never gets two Primes and two Workers editing the same files. Creating a Workspace on a folder that already has one takes you to that Workspace instead, and **Change folder** refuses such a folder, naming the Workspace that has it.

**New Workspace** opens a folder picker. **Places** on its left jumps to Home, to the folders that already hold your Workspaces, or to Computer, the top of the disk. You can also type or paste a path into the bar above the list, and make new folders for a new project: nothing is made on disk until you choose **Create**.

Creating a Workspace makes its Prime and Worker with it, both Stopped until you open it. The Workspace's name defaults to the folder's name. **Change folder** in the Workspace's **...** menu uses the same picker. Deleting a Workspace ends all its Sessions, and never touches the folder on disk.

The sidebar marks each Session with an icon: a crown for the Prime, a hammer for the Worker, a sparkle for another Claude Session and `>_` for a shell. A Stopped Session is dimmed.

### Missing

A Workspace is Missing when its folder no longer exists, because you moved, renamed or deleted it. Its tile shows a warning mark. Sessions already running in it carry on, but none can start or restart there, and the attempt says "Folder does not exist". Every other Workspace keeps working.

To fix it, open the Workspace and choose **Change folder**, from the note under its name, its **...** menu or the Pane, and point it at the folder's new place. Its Prime and Worker then start there. If you put the folder back where it was, the mark goes away by itself.

## The Prime and the Worker

Every Workspace has exactly one Prime and one Worker. They are Claude Sessions that k-bench makes with the Workspace, and they last as long as it does. They can't be renamed or deleted, and no Other Session can take their names.

k-bench sets their Launch options. The Prime is for planning and the Worker for building: [The Prime plans and the Worker builds](claude-code.md#the-prime-plans-and-the-worker-builds) gives their Launch options and how to work with them.

**Opening a Workspace starts them.** That means choosing its name in the sidebar, or loading k-bench in a browser while it is the Open Workspace. A Stopped Prime or Worker starts then, resuming its Claude conversation, and one that is running is left alone. A reconnect doesn't count as opening.

k-bench never restarts one by itself. If you quit one or it crashes, it stays Stopped until you open the Workspace again or choose **Restart**.

## The Open Workspace

The Open Workspace is kept on your Mac, so it follows you between Devices. Open a Workspace on your laptop and your phone switches to it too. Before you have opened any, it is the first Workspace in your order. Deleting it makes the first Workspace the Open Workspace, without starting its Sessions.

No Pane ever shows a Session from another Workspace. To work on another project, open its Workspace.

## Other Sessions

The **+** next to the Open Workspace's name makes an Other Session, which opens in the right Pane and starts in the Workspace's folder:

- **New shell** starts your login shell. Use it for a dev server, a test watcher or anything else.
- **New Claude…** opens a dialog for a name and the Launch options, then launches Claude Code. See [Using k-bench with Claude Code](claude-code.md#start-a-claude-session).

A Session left unnamed is called "session 1", "session 2" and so on. You rename, reorder and delete Other Sessions from the sidebar; dragging reorders them, and the Prime and Worker always stay at the top. Deleting a Session ends its program and everything running in it.

A Session is a program on your Mac, not a page in your browser. Closing the browser tab, locking your phone or losing your connection leaves it running, and the page reconnects on its own. You can view one Session on several Devices at once. The terminal takes the size of the Device you last turned to it on, by showing it, coming back to its browser tab or typing into it, and keeps that size when the Device lets go. A browser tab you can't see never takes the size.

## Panes, Tabs and Rails

Outside the Phone layout the main view has two Panes. The left Pane always shows the Prime. The right Pane shows the Worker, or an Other Session you opened there.

Each Other Session you open in the right Pane gets a Tab, after the Worker's, which always comes first. Removing a Tab leaves its Session running, and you can open it again from the sidebar.

Drag the divider between the Panes to resize them. Drag it to an edge to shut that Pane: it becomes a Rail, a thin strip naming its Session. Choose the Rail, or open something into that Pane, to bring it back.

Your keystrokes go to the Pane you last opened something in or clicked into, or to the open one if that Pane is shut. A new Workspace starts with them going to the Prime.

## What is kept where

Most of what you choose is kept on your Mac, the Host, and every Device shows it the same. A few choices are kept by each Device, so a laptop and a phone can each be set up their own way, and opening a Workspace brings them back as the [Open Workspace](../../GLOSSARY.md) entry says.

| On the Host, shared by every Device                       | On each Device                                                               |
| --------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Workspaces and their order                                | Each Workspace's divider, which Pane is shut, and which gets your keystrokes |
| Each Workspace's Sessions and their order                 | Whether the sidebar is collapsed                                             |
| The Open Workspace                                        | The Session the Phone layout last showed in each Workspace                   |
| Each Workspace's right Pane: its Tabs and which one shows | Smart typing, on or off for each Session                                     |
| The Launch options last used in the New Claude dialog     | Chat or terminal, for each Claude Session                                    |
| The last reading of each of your Usage limits             | What you have written in each Chat and not sent                              |
| Each Claude Session's last Model and Context used         |                                                                              |
| Your [Settings](#settings)                                |                                                                              |

Anything kept on the Host survives a restart of k-bench, a logout and a restart of the Mac. Anything kept on a Device lives in that browser's storage, and survives a reload.

## Settings

Settings are how k-bench itself looks and behaves. They don't change your Sessions' Launch options or Claude Code's own settings. While the Settings page is open no Session counts as viewed, so a Bell rung meanwhile stays.

- **Context used**: the token counts from which [the meters](claude-code.md#see-each-sessions-model-and-context-used) turn yellow and red. They apply to every Claude Session, whatever its Model.

Until you change one of your Settings, or after you reset it, it takes k-bench's default, so a later k-bench can bring you a better one.

## Stopped Sessions

A Session is Stopped when its program no longer exists: it exited, or you logged out of your Mac or restarted it, which ends every program you were running.

- **Logout or restart.** k-bench comes back on its own when you log in again, with every Workspace and Session still listed, all Stopped. Opening a Workspace starts its Prime and Worker. Restart any Other Session from its **...** menu, or with the **Restart** button its Pane shows.
- **What a restart starts.** A shell Session gets a fresh shell in the same folder, so a dev server needs starting again. A Claude Session resumes its Claude conversation with its Launch options, as [Restarting resumes the conversation](claude-code.md#restarting-resumes-the-conversation) explains.
- **Updating k-bench** stops no Session. See [Updating](setup.md#3-updating).

k-bench starts when you log in to the Mac, not when it boots to the login window, and the Mac has to be on and awake for you to reach it.

## Bells

A Session raises a Bell when its program rings the terminal bell, for example `printf '\a'`. The Session shows an amber dot wherever it appears, and its Workspace's tile shows one while that Workspace isn't open. On a Claude Session the Bell shares one marker with [its state](claude-code.md#see-what-a-claude-session-is-doing). The Bell clears when you view that Session. Reading its [Chat](claude-code.md#chat-with-a-claude-session) is viewing it too.

A Bell is a mark on the page. It makes no sound and sends no push notification. It survives a k-bench restart, and is lost only with the Session's program, after a logout or a Mac restart.

If a Bell never shows, see [Troubleshooting](troubleshooting.md#a-session-never-shows-a-bell). To make Claude Code ring it, see [Using k-bench with Claude Code](claude-code.md#make-claude-code-ring-the-bell-when-it-is-waiting).

## History, scrolling and copying

Each Session keeps up to 50,000 lines of History on your Mac, so it is there however you come back to the Session.

- **Scroll** with the mouse wheel or trackpad. Scroll back to the bottom, or press `q`, to return to the live screen. In the Phone layout, drag with one finger, or flick to glide.
- **Copy** by dragging over text with the mouse: it is copied when you let go. If that doesn't work in your browser, hold **Shift** while you drag, then copy with `⌘C`.
- The Phone layout has no way to select text in a terminal. Use a desktop browser, or a Claude Session's [Chat](claude-code.md#chat-with-a-claude-session), where text selects as on any page.
- **Open a Link** on a desktop with `⌘`-click (Ctrl-click off a Mac). It opens in a new browser tab, and the Session never sees the click. A Link the program marks opens whole even when it wraps. A web address printed as plain text is a Link too, unless it runs to the right edge: it has probably wrapped, and would open cut off. A plain click or a drag works as on any other text. Sessions start with `FORCE_HYPERLINK=1` so that Claude Code marks its Links; a Claude Session started before you upgraded needs a restart for that.

For what Focus view does to the History, see [Focus view](claude-code.md#focus-view).

## The Phone layout

On a narrow screen, such as a phone's, k-bench shows one Session of the Open Workspace at a time.

![A Session in the Phone layout, with the Extra keys along the bottom](../images/phone-terminal.png)

- **The drawer**, from the menu button, holds the sidebar. A Workspace you open shows its Prime if it has no Session kept on this Device, or that Session was deleted. To reach the Prime or the Worker, choose it in the drawer or the title sheet.
- **The title sheet.** Tap the title at the top to switch between the Open Workspace's Sessions without the drawer.
- **Dots** in the top bar: a dot on the title means another Session of this Workspace has a Bell, and a dot on the menu button means a Session of another Workspace has a Bell or is [Waiting](claude-code.md#see-what-a-claude-session-is-doing). On the Settings page, which has no title to carry a dot, the menu button's stands for every Workspace.
- The Session the Phone layout shows is kept apart from the right Pane on your desktop, so the two never fight.
- **The on-screen keyboard** comes up only when you tap the terminal. Showing another Session, choosing a Workspace, loading the page and creating a Session leave it down, and the Extra keys still reach the Session on screen. Tapping a Link opens it in a new browser tab instead, and leaves the keyboard down.
- **The Extra keys** along the bottom are Esc (⎋), Tab (⇥), Shift-Tab (⇤), Ctrl, the four arrows and Enter (⏎). **Ctrl** is one-shot: it applies to the next key you press, on the Extra keys or the on-screen keyboard. While the on-screen keyboard is up, only a few of the Extra keys show, in the terminal's top-right corner, with a key to close the keyboard. Close it to get Ctrl and Shift-Tab back.
- **A Claude Session's [Chat](claude-code.md#chat-with-a-claude-session)** covers the Extra keys too. Switching between it and the terminal leaves the on-screen keyboard as it was, up or down.
- **New line** (⇧⏎), among the keys shown while the keyboard is up, [starts a New line without sending](claude-code.md#start-a-new-line-without-sending).
- **Paste**, among the keys shown while the keyboard is up, pastes your clipboard's text into the Session. It appears only where the browser lets a page read the clipboard. On an iPhone, the system may ask you to tap "Paste" first.
- **Smart typing**, on an iPhone only, lets the keyboard's autocorrect, suggestions, double-space for a period and hold to delete work in a Session. The changes reach the program as Backspaces and new text, so Claude Code's `/` menu and shell completion still work. In a shell Session it suggests words but never replaces them or adds capitals, so `ls` stays `ls`. It is on for a new Session. Turn it off, with the last of the Extra keys, for a Session that runs a full-screen program such as vim or less. The switch shows only while the keyboard is down, and takes effect the next time it opens.

While the keyboard is up, the Session takes the smaller size, so another Device viewing it sees it shrink too until that Device is used again.

Next: [Using k-bench with Claude Code](claude-code.md).
