# k-bench decides each Session's window size, not tmux

A Session has one window size, which every Device attached to it shares. k-bench sets that size itself, and tmux is told to leave it alone. The window takes the size of the Device the owner last turned to the Session on, and a Device letting go of the Session never changes it.

The owner turns to a Session on a Device in four ways:

- by showing it on a page they can see: a Pane, a Tab, the Workspace, a page load, or going back to it from its Chat;
- by a reconnect while the page is visible;
- by the page becoming visible again;
- by typing into it.

While a Device holds the window, the window also follows that Device's own resizes.

A Device lets go when:

- the Session leaves the screen;
- the browser tab is closed or hidden;
- the connection drops.

Who holds the window has nothing to do with the Bell: an attached Device still counts as viewing.

## Considered Options

- **tmux's own `window-size latest`.** k-bench used it until now. When the client tmux had sized the window for detached, tmux handed the window to whichever other client was active last, even a browser tab idle for hours on another Device. So opening a Transcript, which then detached the terminal, resized the window to some other Device's size. Closing it resized the window back, and Claude Code redrew after each resize. tmux also counts a hidden tab's background reconnect as activity, and has no way to know whether the owner can see a page.
- **Keep `latest`, but pin the window's size when the sizing client detaches.** That is a smaller change, but it still leaves claims to tmux's notion of activity. So a hidden tab reconnecting could still take the window, and a page becoming visible could not.

## Consequences

- A Chat ([ADR 0013](0013-a-chat-types-into-claude-code-after-reading-its-screen.md)) took the Transcript's place. The terminal stays attached under it, so opening one lets go of nothing.
- When the Device holding the window leaves for good, such as its browser tab closing, the window keeps that Device's size. It changes only when the owner next turns to the Session on another Device.
