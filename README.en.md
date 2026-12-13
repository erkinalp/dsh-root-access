# dsh-root-access

English | [中文](README.md)

Real root (uid 0) for **one session** of [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). Selecting the `root-access` permission preset authenticates once through `run0` (or `pkexec`, `systemd-nspawn`, or a deployment command), then that session's bash commands and file mutations run through one private uid-0 broker. Every other session keeps its normal sandbox and process identity.

> This is not `danger-full-access`. That mode only lifts DSH's file policy; the process still runs as the user who started DSH. This plugin elevates the session's processes to uid 0.

## Install

Install into the target profile with DSH's own plugin command:

```sh
dsh --profile web plugin add "dsh-root-access@github:erkinalp/dsh-root-access#v0.2.0"
```

> Pin a tag (such as `#v0.2.0`) or a branch. pnpm cannot resolve a 64-character SHA-256 commit as an exact GitHub ref; use the codeload tarball URL when an immutable commit is required.

Restart `dsh` afterwards (the Web UI needs a host restart), select `root-access` in the permission picker, or run `/permission root-access` in the composer. The first switch opens the polkit authentication dialog.

From source / for local development:

```sh
git clone https://github.com/erkinalp/dsh-root-access.git
cd dsh-root-access
npm install
npm run build
dsh --profile web plugin add "$PWD"
```

### Requirements

- **Linux.** Elevation uses systemd 254+'s `run0`, polkit's `pkexec`, or a configured `systemd-nspawn` root filesystem.
- Interactive authentication needs a polkit agent. Desktop sessions usually provide one; on a bare terminal/SSH host without an agent, start one (for example `polkit-gnome-authentication-agent-1`) or the launch fails with `ROOT_ACCESS_TIMEOUT` after `startupTimeoutMs`.
- Windows and macOS mount the plugin but do not elevate; selecting the preset fails with a platform message.
- Node.js ≥ 24.9, DSH `>=0.2.0 <0.4.0` (0.2.x and 0.3.x).

## Features

- **One authentication, one broker.** Selecting the preset starts a uid-0 broker process; authentication happens once. The broker is terminated when the session ends, the preset changes, or the host exits.
- **Bash runs as root.** One-shot commands are forwarded through a user-side relay, while timeouts, output capture, and kill escalation stay with DSH's subprocess machinery.
- **File mutations run as root.** `write`, `edit`, `apply_patch`, and the mutating `str_replace_editor` operations route to the session's root filesystem; `read` and `read_image` use it directly. The broker reuses `dsh-fs-local`'s `LocalFileSystem`, so path identity, atomic writes, version guards, and error codes match the local provider.
- **Fail loud.** A refused authentication, a timeout, a broker that did not reach uid 0, or a host with no elevation route fails with a structured error and leaves the session on its previous preset. There is no silent fallback to the invoking user.
- **Survives restart.** `root-access` is an ordinary permission preset recorded in the session log; a restored session authenticates again on its first command.

## Configuration

The bundle patch mounts the service, the bash executor, and the filesystem provider, and adds the preset. To change configuration, override the **same row id** in the profile's own `cordis.patch.yml` (a row is replaced by id, never mounted twice):

```yaml
# ~/.dsh/profiles/web/cordis.patch.yml
- id: root-access
  name: dsh-root-access
  config:
    backend: run0
    startupTimeoutMs: 300000
    killGraceMs: 5000
```

| Field | Default | Meaning |
|---|---|---|
| `backend` | `auto` | `auto` probes `run0`, then `pkexec`, then a configured `nspawn`; or set `run0` / `pkexec` / `nspawn` / `command` explicitly |
| `command` | `[]` | Elevation prefix for `backend: command`, e.g. `["sudo", "-n"]` or a site wrapper |
| `nspawnDirectory` | empty | Root filesystem for `backend: nspawn` or `auto`'s last resort |
| `nspawnArgs` | `[]` | Extra `systemd-nspawn` arguments (for example a `--bind-ro` for the Node runtime) |
| `helperEntry` | package `lib/helper.js` | Broker entry override; rarely needed |
| `nodePath` | the running DSH Node | Node executable the broker runs under |
| `startupTimeoutMs` | `180000` | How long the user has to complete authentication |
| `killGraceMs` | `5000` | SIGTERM→SIGKILL grace for a root command group |

## Example

Switch the preset in the Web UI:

```text
/permission root-access
```

Confirm the session really runs as root:

```sh
id -u          # 0
whoami         # root
```

A one-shot headless run:

```sh
dsh --profile headless --permission-mode root-access "install nginx and enable nginx.service"
```

If `root-access` does not appear in the picker, check that the profile is base-backed and that `dsh` was restarted.

## Security

- Root can modify the whole host. Enable it only in sessions that genuinely need system-level changes, and switch back to `workspace-write` or `danger-full-access` when done.
- The broker lives exactly as long as the session. Releasing the session or switching the preset terminates it and removes root execution.
- The relay socket sits in a user-owned `0700` temporary directory, and the harness/broker channel is a private pipe, so no root-owned socket is left on disk. **Any process running as the same user can still reach that socket and execute as root** — the same trust boundary as the DSH process itself.
- Authentication is done by `run0`/`pkexec`'s polkit dialog; the plugin never collects or stores a password.
- Use it in a dedicated or rebuildable environment, and back up important data before enabling it.

## Known limitations

- **The terminal tool is not elevated.** Persistent terminal shells run as the current user; use the bash tool for root commands.
- **Some reads stay user-side.** `glob` and `grep` are ripgrep subprocesses as the user, and `apply_patch`'s preflight read plus `str_replace_editor`'s `view` also read as the user. Read root-only paths through bash until those consumers carry a session provider.
- **Linux-only elevation routes.** Windows and macOS are unsupported and fail the preset explicitly.
- **Relay kill.** If the relay is SIGKILLed before it forwards `kill`, the root command group keeps running until the session's broker is released.

## Related plugins

There is no sibling plugin series yet. More DSH plugins and development documentation:

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
- [DSH plugin development docs](https://github.com/deepseek-ai/deepseek-harness/tree/master/docs)

## AI disclosure

The initial implementation was generated by DeepSeek Harness's coding agent and reviewed by a human before being packaged for publication. The core design (per-session broker, reuse of `LocalFileSystem`, mutation routing by `sandboxPolicy.sessionId`) and its tests were verified against a real subprocess/sandbox composition. Re-run `npm test` and `npm run selfcheck` in your environment before publishing.

## License

This plugin is released under the **Mozilla Public License 2.0 (MPL-2.0)**; see [LICENSE](LICENSE). Every source file carries the MPL notice and `SPDX-License-Identifier: MPL-2.0`.

DeepSeek Harness and its `@deepseek-ai/*` packages remain under their own licenses (MIT). This plugin uses them only through `peerDependencies` and does not change their licensing.
