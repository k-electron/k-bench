# Install verification

The install changes the real system, so it is checked by hand, not by automated tests (only its pure parts are unit-tested in `test/install.test.ts`, and the packed command's dry run in `test/packed-command.test.ts`). How to install is in [CONTRIBUTING](../../CONTRIBUTING.md#install-from-a-checkout); how the install works is in [Packaging](packaging.md).

## Checklist

Create a couple of Sessions first, then:

1. After `pnpm install-app`, k-bench opens at the tailnet HTTPS URL from your phone.
2. A request from another tailnet identity, or with no Tailscale identity, is refused with 403 (for example `curl http://127.0.0.1:7680/api/state` on the Host, which sends no identity).
3. `launchctl kickstart -k gui/$(id -u)/com.k-bench.server` restarts k-bench and every Session is still running.
4. Run `pnpm install-app` again: every Session is still running.
5. Log out and in again: k-bench comes back on its own, with every Workspace and Session still listed, and the Sessions show Stopped (logging out of the Host ends their programs). Each can be restarted from its ⋯ menu; a Claude Session resumes its Claude conversation. Rebooting the Host gives the same result.
6. `pnpm dev:serve` publishes the Dev instance on port 8443 and the same login check refuses other identities.
7. Throughout, the Dev instance's `./.data/` and `k-bench-dev` socket are untouched by the install, and the Installed instance's data and `k-bench` socket are untouched by `pnpm dev` and `pnpm test`.
8. Every install ends by printing the URL, and opening it works. On port 443 the URL has no port; after `--https-port 8443` it ends `:8443/`.
9. `k-bench status` after an install: every check shows `ok`, the exit status is 0, and it prints the installed version (the one in `app/build-info.json`) and the same URL the install printed. Then break one thing at a time and check that the matching line shows `FAIL` with a fix and the exit status is non-zero: `launchctl bootout gui/$(id -u)/com.k-bench.server` (LaunchAgent not loaded, server not answering; `k-bench install` brings it back), and a tmux missing from PATH (`PATH=/usr/bin:/bin k-bench status`, if tmux lives elsewhere). The Tailscale checks can only be seen failing with Tailscale logged out or turned off, so do that on a Host where you can afford it.

### The Helper and folder access

Only macOS can show these. The first item needs a Host, or a macOS user account, that has never had the Helper. To see folder access in any item, run `ls ~/Documents` in a Session and open Documents in the folder picker: both work, or neither does.

1. The first `k-bench install` makes macOS ask on the Host's screen, in k-bench's name, once each for Documents, Desktop, Downloads and, if it is used, iCloud Drive. Allow all but one: the install names the allowed ones and the refused one, and finishes. `k-bench status` shows a `note` for the refused one and still exits 0.
2. Turn the refused folder on in System Settings > Privacy & Security > Files & Folders, then run `k-bench install`: it now lists every folder as allowed, and a Session can open that one.
3. Leave the questions unanswered during a first install: it carries on after two minutes, k-bench opens at its URL, and `k-bench status` notes that macOS is waiting. Answering then clears the note.
4. Access survives, with no new question, each of: `k-bench install` again, an install of a different build with the same `CFBundleVersion`, `brew upgrade node` (or `brew reinstall node`) followed by a `launchctl kickstart -k` of the server, a logout and a reboot. After the last two, a Session started as soon as k-bench opens starts too.
5. The pending switch, on a disposable instance: with nothing installed, install 0.11.1, the last release without the Helper, start two Sessions, then install this version. Both Sessions are still running, the install and `k-bench status` say they are outside the Helper, and `~/Library/Application Support/k-bench/helper/tmux.pid` doesn't exist.
6. From there, run `k-bench restart-sessions` in Terminal. Answering no stops nothing. Answering yes stops every Session, opening the Workspace starts its Prime and Worker, and `tmux -L k-bench display-message -p '#{pid}'` prints what `tmux.pid` holds. A second run says there is nothing to do.
7. Repeat items 5 and 6, running `k-bench restart-sessions` inside one of the Sessions: that Session ends too, and k-bench can still start Sessions afterwards.
8. `launchctl bootout gui/$(id -u)/com.k-bench.helper` leaves every Session running, and `k-bench status` fails "the Helper is loaded". `k-bench install` brings it back, with no new question.
9. After raising `CFBundleVersion` in `helper/Info.plist`, in a throwaway change, `pnpm install-app` replaces the Helper, macOS asks again and the running Sessions are reported as outside it.

Removing the Helper is under [Uninstall and purge](#uninstall-and-purge).

### Port conflicts

Use `tailscale serve status` to look before and after each item. These touch your real `tailscale serve` setup, so only do them on a Host where you can afford to lose and recreate a throwaway entry (for example `tailscale serve --bg --https=8443 http://127.0.0.1:3000`, removed afterwards with `tailscale serve --https=8443 off`).

1. With a throwaway entry on port 8443, `k-bench install --dry-run --https-port 8443` exits with an error naming `--https-port` and `--force`, and `tailscale serve status` is unchanged. Without `--dry-run` the same holds, and nothing else (app folder, LaunchAgent) changes either.
2. `k-bench install --https-port 8443 --force` replaces the throwaway entry: `tailscale serve status` shows k-bench there and the URL printed ends `:8443/`.
3. Running `k-bench install --https-port 8443` again, with k-bench's own entry already there, proceeds without `--force` and leaves the same entry.
4. If something else serves port 443, plain `k-bench install` stops and leaves it alone; `k-bench install --https-port 8443` publishes k-bench beside it and the 443 service still works.
5. `--force` on a port serving a TCP forward (`tailscale serve --bg --tcp=5432 tcp://localhost:5432`) removes it and publishes k-bench there. This is the one item that depends on `tailscale serve --tcp=<port> off`, which the unit tests cannot confirm.

## Installing from the packed package

The checklist above holds for both routes. Check the npm route too whenever packaging or the installer changes:

1. `pnpm build && npm pack`, then `npm install --global ./k-electron-k-bench-<version>.tgz` (this replaces any earlier global k-bench package; use `--prefix <tmp>` to keep it away from your real one, and then run `<tmp>/bin/k-bench`).
2. `k-bench install --dry-run` lists every step and changes nothing; it does not offer to build.
3. With Sessions running, `k-bench install`: every Session is still running, `app/build-info.json` has the package `version` and no `commit`, and the first line the server logs in `~/Library/Logs/k-bench/k-bench.log` names that version.
4. `pnpm install-app` from a checkout still works: `build-info.json` has the `version` and the `commit`, and the startup line names both.
5. Run `npm install --global` of a different build over the first one: the running server keeps serving from `app/` until the next `k-bench install`.

## Uninstall and purge

`k-bench uninstall` and `k-bench uninstall --purge` change the real system, and `--purge` is destructive. Look with `tailscale serve status`, `launchctl print gui/$(id -u)/com.k-bench.server` and `tmux -L k-bench list-sessions` before and after each item. When you are done, reinstall (`k-bench install`, or `pnpm install-app`) to get the Installed instance back.

**Never run the purge items on a machine whose Sessions or Workspaces you care about.** `--purge` deletes the database and ends the `k-bench` tmux server, which ends every Session, and nothing brings them back. Do them on a Host (or a macOS user account) whose Installed instance is disposable. The non-purge items are safe for Sessions, but still stop the service and unpublish it until you reinstall.

1. `k-bench uninstall --dry-run` prints every step and changes nothing: the LaunchAgent still loads, `tailscale serve status` and the app folder are unchanged. It says what it would keep (the data folder and the `k-bench` tmux server) and `k-bench uninstall --purge --dry-run` says it would delete the data and end every Session. It also works, and says "nothing to ..." for each missing piece, when k-bench is not installed (run it again after item 3, and after item 6).
2. With another service on a different port (for example `tailscale serve --bg --https=8444 http://127.0.0.1:3000`, a throwaway entry removed afterwards with `tailscale serve --https=8444 off`) beside k-bench's, the dry run names only k-bench's own entry for removal, and says it leaves the other alone.
3. With a few Sessions running, `k-bench uninstall`: the LaunchAgent is gone (`launchctl print` fails, the plist is deleted, it does not come back at next login), and so are the Helper's (`com.k-bench.helper`) and the `helper` folder, k-bench's `tailscale serve` entry is gone and the other entry still serves, the `app` folder is gone, and `~/Library/Application Support/k-bench/` still holds the database. The Sessions are still running (`tmux -L k-bench list-sessions`), and the output lists what was kept.
4. `k-bench install` afterwards restores k-bench with every Workspace listed and the Sessions that kept running still running. They are outside the new Helper, and `k-bench status` says so.
5. Run item 3 again with k-bench already uninstalled: it exits 0 and each step says there is nothing to remove.
6. Purge, only on a disposable instance (see the warning): `k-bench uninstall --purge` also deletes `~/Library/Application Support/k-bench/` and `~/Library/Logs/k-bench/` and ends the tmux server (`tmux -L k-bench list-sessions` finds no server). The output says plainly that the data is deleted and every Session ended. A `k-bench install` after it starts from an empty database.
7. Uninstall was run while Tailscale is not running: the other steps still happen, the error names the serve entry that was not removed, and the exit status is non-zero.

The packed command's uninstall, against stub `launchctl`, `tailscale` and `tmux` and a temp HOME, is covered by `test/packed-command.test.ts`; the items above are what the stubs cannot confirm (real launchd, a real `tailscale serve ... off` and a real tmux server ending).
