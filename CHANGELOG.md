# Changelog

## 0.2.0 - 2026-12-13

- Support DSH `0.3.0-rc.1` (and 0.2.x): `engines.dsh` widened to `>=0.2.0 <0.4.0`, peer ranges include the 0.3 prerelease line.
- Ship a self-contained permission preset service (`dsh-root-access/permission`) that accepts `elevation: root`; a stock host no longer needs the in-tree elevation patch.
- Detect root mode from the durable preset, so the stock `/permission` command and restored Sessions elevate on first use.
- Updated the test harness to the 0.3 Session/Agent API; 48 tests across broker, filesystem, service, relay, executor, preset, and lazy-detection suites.


## 0.1.0 - 2026-12-11

First publishable release, extracted from the in-tree DSH implementation.

- One-time `run0` / `pkexec` / `systemd-nspawn` / custom-command authentication starts a per-session uid-0 broker; the broker is released with the session.
- Bash commands run as root through a user-side relay, keeping the host's timeout, output, and kill semantics.
- File mutations (`write`, `writeBytes`, `editText`, `patchText`, `deleteFile`, `moveFile`) route by `sandboxPolicy.sessionId`; `read` and `read_image` select the root provider explicitly.
- The `root-access` permission preset authenticates before writing its knobs and leaves the previous preset on failure.
- Reuses `dsh-fs-local`'s `LocalFileSystem` in the broker so path identity, atomic writes, version guards, and error codes match the local provider.
- Verified with 43 package tests (broker protocol, filesystem surface, service lifecycle, relay, executor routing, backend selection) plus the DSH in-tree suites; built entries typecheck and pack.
