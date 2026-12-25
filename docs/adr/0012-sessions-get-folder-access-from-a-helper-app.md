# Sessions get their folder access from a helper app, not from node

macOS decides whether a program may read protected folders, such as Documents, by the app it holds responsible for that program, not by the user it runs as. The server used to start tmux, so macOS held Homebrew's `node` responsible for every Session. That `node` has no stable signature, so to macOS each Node update is a new program with none of the old one's access.

So on the Installed instance a small app, the Helper, starts tmux and stays running, as a LaunchAgent of its own. macOS holds it responsible for every Session. Besides that it only asks for the folders and records the answers, so it rarely changes, and updating k-bench, Node or tmux leaves it alone. The folder picker reads folders through it too, so the picker and the Sessions can always see the same ones.

It asks for Documents, Desktop, Downloads and iCloud Drive, not Full Disk Access. macOS has no permission for the home folder as a whole, and the rest of it, apart from other apps' private data, needs none. Full Disk Access would also open the owner's Mail, Messages and Safari data to anything running in a Session, Claude Code included. An owner who wants that can turn it on for the Helper themselves.

The Helper is signed without an Apple Developer account, so macOS knows it by the hash of its exact build.

## Considered Options

- **Granting access to `node`.** It lasts only until the next Node update.
- **A private copy of Node.** It would hold still between Node updates, but k-bench would then have to ship Node's security fixes itself.
- **Terminal.app starting tmux.** Sessions would share Terminal's access, but Terminal would have to open at every login.
- **A shell script as the LaunchAgent.** macOS didn't hold `/bin/zsh` responsible for the tmux it started, as [tried here](https://github.com/k-electron/k-bench/pull/367).
- **An Apple Developer ID signature.** Access should then outlast changes to the Helper, but it costs a yearly fee for something that rarely changes.

## Consequences

- An install must keep the Helper it finds unless the Helper's own version has changed, or it is damaged. Rebuilding it with another compiler can change its hash, and the owner would have to grant access again.
- A running tmux server can't be moved under the Helper. An owner updating from an earlier k-bench keeps their Sessions, without the new access, until they log out, restart the Mac or choose to restart their Sessions.
- The server must never start tmux itself on the Installed instance, or macOS holds `node` responsible again.
