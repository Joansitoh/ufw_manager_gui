<div align="center">

<img src="docs/pingu.svg" width="132" alt="UFW Manager's penguin" />

# UFW Manager

**See and control the firewall of your Linux servers from your desktop.**<br />
Over SSH. Nothing to install on the server. No way to lock yourself out by accident.

[![CI](https://github.com/Joansitoh/ufw_manager_gui/actions/workflows/ci.yml/badge.svg)](https://github.com/Joansitoh/ufw_manager_gui/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Joansitoh/ufw_manager_gui?color=ff8200)](https://github.com/Joansitoh/ufw_manager_gui/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Joansitoh/ufw_manager_gui/total?color=00857c)](https://github.com/Joansitoh/ufw_manager_gui/releases)
[![License](https://img.shields.io/badge/license-MIT-2c343f)](LICENSE.txt)

[Install](#install) · [Features](#features) · [Safety](#safety) · [Development](#development)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/rules-dark.png" />
  <img src="docs/rules.png" width="860" alt="Each rule is a lane that crosses the firewall or stops at it" />
</picture>

</div>

## Install

**Windows**: paste this in PowerShell. Run it again whenever you want to update.

```powershell
irm https://raw.githubusercontent.com/Joansitoh/ufw_manager_gui/master/install.ps1 | iex
```

It installs the [latest release](https://github.com/Joansitoh/ufw_manager_gui/releases/latest) for
your user, without administrator rights, after checking its SHA-256. You can
[read the script](install.ps1) first.

**macOS and Linux**: download the file for your system from the
[latest release](https://github.com/Joansitoh/ufw_manager_gui/releases/latest).

| System                | File          |
| --------------------- | ------------- |
| macOS, Apple silicon  | `…-arm64.dmg` |
| macOS, Intel          | `…-x64.dmg`   |
| Debian, Ubuntu        | `.deb`        |
| Any other Linux (x64) | `.AppImage`   |

> [!NOTE]
> The apps are not signed with a paid certificate. If you download them by hand, Windows shows a
> SmartScreen notice, and macOS asks you to allow the app in _Settings › Privacy & Security_.

Then add a server with its address and your SSH user. That user has to be `root` or able to use
`sudo`. If the server has no UFW yet, the app offers to install it.

## Features

- 🧱 **Rules you can see.** Every rule is a lane that crosses the wall or stops at it, in the order
  UFW reads them. Add, edit, move and delete all kinds: ports, ranges, app profiles, addresses,
  interfaces, routed traffic, IPv4 and IPv6.
- 📋 **Paste a command.** `ufw allow from 10.0.0.0/8 to any port 5432` fills in the form for you.
- 🔎 **What is really exposed.** Lists what is listening on the server and who can reach it,
  including Docker ports that skip UFW.
- 📜 **Live log.** Search it, see who gets blocked the most, and block them in one click.
- 🖥️ **Many servers at once**, in tabs, with a password, a key file or your SSH agent.
- ↩️ **Undo**, default policies, log level, and rule files to copy a setup to another server.
- 🌗 **Light and dark**, following your system.

| What is exposed                                              | Who gets blocked              |
| ------------------------------------------------------------ | ----------------------------- |
| ![Services grouped by who can reach them](docs/services.png) | ![Firewall log](docs/log.png) |

## Safety

A mistake in a remote firewall can leave you outside. So each change goes through this:

```mermaid
flowchart LR
  A[Your change] --> B{Would SSH<br/>still let you in?}
  B -- no --> W[Warning]
  B -- yes --> C[Back up<br/>and apply]
  C --> D{New SSH<br/>connection works?}
  D -- yes --> E[Done]
  D -- no --> F[Previous rules<br/>restored]
  C -. app cut off .-> G[Server restores them<br/>itself in 90 s]
```

- **All or nothing.** If any command fails, everything goes back to how it was. The backup is in
  `/var/lib/ufw-manager-gui` on the server.
- **It gets along with fail2ban** and others who edit the rules. If they change while you are at it,
  your change is not applied to the wrong place, and undoing warns you when it would discard theirs.
- **Server identity.** You confirm the host key the first time, and get a warning if it changes.
- **Passwords** are only stored if you ask, encrypted by the operating system. The sudo password
  never appears on a command line.
- **No free-form commands.** Rules are validated field by field; pasted commands are parsed, never
  executed. The interface is sandboxed, without Node.js or network access.

<details>
<summary><b>What does the app need on the server?</b></summary>

SSH access as `root`, or as a user who can use `sudo` to run `sh`. Installing UFW from the app works
with apt, dnf, pacman, zypper and apk. The list of services needs `ss`, part of iproute2. Users whose
login shell is `csh` or `tcsh` are not supported.

</details>

<details>
<summary><b>I come from version 1.x</b></summary>

Your saved servers are imported the first time you open 2.0. Version 1.x never stored passwords, so
you will be asked for them once.

</details>

## Development

Needs Node.js 22.12 or later. On Windows, the tests also need Git for Windows.

```sh
npm install
npm run dev        # the app, with live reload
npm run check      # types, lint, tests and build
npm run test:e2e   # drives the built app through its main flows
```

| Folder         | Contents                                                            |
| -------------- | ------------------------------------------------------------------- |
| `src/shared`   | Rule model, validation, command building, parsers. No dependencies. |
| `src/main`     | SSH sessions, scripts run on the server, stored servers             |
| `src/renderer` | Interface, in React                                                 |
| `test`         | Tests, and a fake SSH server so that they need no real one          |

### Tests and releases

[One workflow](.github/workflows/ci.yml) looks at the files that changed and runs only what they can
affect: tests, the interface, a real UFW with real iptables, or the packages for the three systems.

Every push or merge to `master` that changes the app publishes a release with its installers. The
version comes from the commit messages since the last one:

| Commit                        | Version       |
| ----------------------------- | ------------- |
| `fix: …` or anything else     | 2.0.0 → 2.0.1 |
| `feat: …`                     | 2.0.0 → 2.1.0 |
| `feat!: …`, `BREAKING CHANGE` | 2.0.0 → 3.0.0 |

To choose it yourself, raise `version` in `package.json` above the last release.

## License

[MIT](LICENSE.txt)
