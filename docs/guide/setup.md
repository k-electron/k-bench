# Setup

From nothing to a running k-bench, then updating and uninstalling it. k-bench works on macOS only, and Tailscale is the only way to reach it.

You need:

- A Mac, which k-bench calls the Host.
- Node 26 or later. Check with `node --version`.
- tmux: `brew install tmux`.
- Tailscale on the Host, and on every phone or computer you will browse from, all signed in to the same tailnet login.

## 1. Set up Tailscale

k-bench is published on your tailnet with `tailscale serve`, which serves it over HTTPS. That needs HTTPS certificates turned on for your tailnet, and it is the one step people most often miss.

1. Install Tailscale on the Host from [tailscale.com/download](https://tailscale.com/download) and sign in. Do the same, with the same account, on your phone and any other computer you want to use k-bench from.
2. Open the [DNS page of the Tailscale admin console](https://login.tailscale.com/admin/dns). You need to be an admin of your tailnet to change it.
3. Turn on MagicDNS, if it is not on already.
4. Under **HTTPS Certificates**, choose **Enable HTTPS**, and acknowledge the notice that your machine names and your tailnet's DNS name will be published on a public ledger (Certificate Transparency, where every public TLS certificate is recorded).

Tailscale's own page, [Enabling HTTPS](https://tailscale.com/kb/1153/enabling-https), describes these steps and the ledger. You do not need to request a certificate yourself: `tailscale serve` takes care of that. [Tailscale Serve](https://tailscale.com/kb/1312/serve) describes the feature k-bench uses.

k-bench finds the Tailscale command-line tool on its own, either on your PATH or inside `/Applications/Tailscale.app`. If it can't, the install tells you so.

You can check this step at any time with `k-bench status`: its "HTTPS certificates are available" line passes once it is done.

## 2. Install k-bench

```sh
npm i -g @k-electron/k-bench
k-bench install
```

`k-bench install` sets k-bench up as a service that starts when you log in, publishes it with `tailscale serve` on HTTPS port 443, and prints its URL, which looks like `https://<your-host>.<tailnet>.ts.net/`. It lets in only your own tailnet login, which it reads from Tailscale; `--login you@example.com` sets it yourself. [Packaging and the install](../internals/packaging.md#k-bench-install) says what it does, step by step.

Open that URL in a browser on any of your machines on the tailnet, signed in with the same login. Your data lives in `~/Library/Application Support/k-bench/`, and k-bench's log is `~/Library/Logs/k-bench/k-bench.log`.

The first install also makes macOS ask you some questions: see [Folder access](#folder-access).

To see every step before anything happens, run:

```sh
k-bench install --dry-run
```

A dry run prints each step with `would:` in front and changes nothing. It still checks tmux, Tailscale and the HTTPS port, so it also warns you about the port conflict below.

Then run `k-bench status`: it should say `All checks passed.`

### Folder access

macOS lets a program into some of your folders, such as Documents, only once you allow it. Your Sessions and the folder picker share one answer, because they run under a small app, the [Helper](../../GLOSSARY.md), which `k-bench install` sets up.

macOS asks on the Host's own screen, so be there for the first install. It asks one question each for Documents, Desktop, Downloads and, if you use it, iCloud Drive. Click **Allow** for each. Declining is fine: it only keeps your Sessions out of that folder, and you can [allow it later](troubleshooting.md#a-session-cant-open-documents).

`k-bench install` waits up to two minutes for your answers, then carries on. k-bench works meanwhile, without the folders you haven't allowed yet.

### If the HTTPS port is already taken

If something else is already published by `tailscale serve` on port 443, `k-bench install` stops before it changes anything and says:

```text
k-bench install: HTTPS port 443 already serves something other than k-bench:
  ...what is there...
Nothing was changed. Publish k-bench on another port with `--https-port <n>` (for example `--https-port 8443`), or replace what is on port 443 with `--force`.
```

Your options:

- **Keep both.** Publish k-bench on another HTTPS port:

  ```sh
  k-bench install --https-port 8443
  ```

  The URL it prints then ends with the port, for example `https://<your-host>.<tailnet>.ts.net:8443/`. Use `tailscale serve status` to see what is published today.
- **Replace the other service.** `k-bench install --force` removes whatever is on the port, then publishes k-bench there. Do this only when you mean it: the other service stops being published.

Running `k-bench install` again over k-bench's own earlier install is not a conflict and needs neither flag.

### The options

| Command                               | What it does                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------- |
| `k-bench install`                     | Install or update k-bench and publish it on HTTPS port 443.                             |
| `k-bench install --dry-run`           | Show every step and change nothing.                                                     |
| `k-bench install --login <login>`     | Use this tailnet login instead of reading yours from Tailscale.                         |
| `k-bench install --https-port <n>`    | Publish on HTTPS port `n` instead of 443.                                               |
| `k-bench install --force`             | Replace whatever else is published on that port.                                        |
| `k-bench status`                      | Check that everything is set up and healthy. See [Troubleshooting](troubleshooting.md). |
| `k-bench restart-sessions`            | Stop the Sessions outside the Helper, after asking. See [Updating](#3-updating).        |
| `k-bench restart-sessions --yes`      | The same, without asking.                                                               |
| `k-bench uninstall`                   | Remove the service. See below.                                                          |
| `k-bench --version`, `k-bench --help` | Print the version of the npm package, or the usage.                                     |

## 3. Updating

Updating is two commands:

```sh
npm i -g @k-electron/k-bench
k-bench install
```

The first upgrades the npm package, and the second installs it as the running service. Upgrading the package alone changes nothing that is running: k-bench keeps serving the copy it installed until you run `k-bench install`.

Every Session keeps running through an update, and open browser tabs reconnect on their own, so there is nothing to reload. `k-bench status` shows the installed version, and the [CHANGELOG](../../CHANGELOG.md) says what changed.

[Folder access](#folder-access) lasts through updates of k-bench, Node and tmux. The exception is a release that changes the Helper itself: macOS then asks again, and the CHANGELOG says so.

**Updating from a version without the Helper.** Sessions that are running keep running, but outside the Helper, so they don't have its folder access, and nor does the folder picker. That lasts until you log out, restart the Mac or run `k-bench restart-sessions`, which asks first and then stops them. Either way, they become [Stopped Sessions](using-k-bench.md#stopped-sessions) that you start again. The same goes for Sessions that are running when a release changes the Helper, or when you uninstall k-bench and install it again.

## 4. Uninstalling

```sh
k-bench uninstall --dry-run   # shows what it would do, changes nothing
k-bench uninstall
```

`k-bench uninstall` removes the service and the Helper, and keeps your data: every Workspace and Session is still listed, Sessions that are running carry on until you end them or restart the Mac, and the logs stay. Run `k-bench install` again and k-bench is back as it was, though macOS may ask about your folders again. [Packaging and the install](../internals/packaging.md#k-bench-uninstall) says what it removes, step by step.

To remove everything, including your data:

```sh
k-bench uninstall --purge
```

`--purge` also deletes the database and the logs, and ends every Session. That cannot be undone. Use `--dry-run` with it first if you want to see what it would delete.

Neither form removes the `k-bench` command itself. For that, run `npm uninstall -g @k-electron/k-bench`.

Next: [Using k-bench](using-k-bench.md).
