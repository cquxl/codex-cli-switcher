# Codex CLI Switcher

![Codex CLI Switcher logo](assets/logo.svg)

`codex-cli-switcher` is a command-line account switcher for the OpenAI Codex CLI. It keeps multiple ChatGPT/Codex logins on one server, shows the email behind each account name, activates the right account for native `codex`, and clears stale Codex app-server state so `/status` reflects the account you actually selected.

This project is built from the MIT-licensed `xhyqaq/codex-auto` workflow and adds the server-side account-switching fixes we use in practice:

- `codex-cli-switcher list` shows `name (email)`.
- `add --device-auth` works on remote/headless servers.
- `activate <name>` updates native `~/.codex/auth.json`.
- `activate <name>` also stops stale Codex app-server/proxy processes for the current user, preventing `/status` from showing the previous account.
- The legacy command name `codex-auto` is kept as an alias for compatibility.

## Why

When you use several ChatGPT Plus/Pro accounts on the same Linux server, Codex can be confusing:

- `codex login --device-auth` works, but each login overwrites `~/.codex/auth.json`.
- It is easy to forget which nickname maps to which email.
- Existing Codex TUI app-server processes can keep showing the old account in `/status`.
- Native `codex` only sees the currently active auth file.

`codex-cli-switcher` wraps those details into explicit, repeatable commands.

## Requirements

- Linux or macOS shell. For Windows, use WSL.
- Node.js 18 or newer.
- OpenAI Codex CLI installed and available as `codex`.
- ChatGPT/Codex accounts that can log in through `codex login --device-auth`.

## Install From Source

```bash
git clone https://github.com/cquxl/codex-cli-switcher.git
cd codex-cli-switcher
npm install
npm run build
npm link
```

Verify:

```bash
codex-cli-switcher --help
codex-cli-switcher list
```

Compatibility alias:

```bash
codex-auto list
```

## Core Workflow

### 1. Import the currently logged-in Codex account

If the server already has a working `~/.codex/auth.json`, import it:

```bash
codex-cli-switcher add Faker --auth ~/.codex/auth.json --config ~/.codex/config.toml
codex-cli-switcher activate Faker
```

### 2. Add another account on a remote/headless server

```bash
codex-cli-switcher add Oner --device-auth
```

Open the printed device URL in your browser, enter the one-time code, and log in to the correct ChatGPT account. Use an incognito browser window if you are switching between multiple accounts.

### 3. See account names and emails

```bash
codex-cli-switcher list
```

Example:

```text
* Faker (KcxlqAvlmuq75128@outlook.com)
  Oner (CldfuxTvvqnc604738@outlook.com)
```

The `*` marks the account currently activated for native `codex`.

### 4. Switch the native Codex CLI account

```bash
codex-cli-switcher activate Oner
codex
/status
```

Expected `/status`:

```text
Account: CldfuxTvvqnc604738@outlook.com (Plus)
```

Important: already-open `codex` TUI windows do not change accounts dynamically. Exit the old TUI and start a new `codex` after activation.

### 5. Run Codex with managed rotation

Any unrecognized arguments are forwarded to `codex`:

```bash
codex-cli-switcher --account Oner
codex-cli-switcher exec "Only reply OK"
codex-cli-switcher --model gpt-5.5
```

When a quota prompt appears during a managed session, the switcher can rotate to the next account and resume the bound session when safe.

## Commands

```bash
codex-cli-switcher list
codex-cli-switcher add <name> [--device-auth] [--auth path] [--config path]
codex-cli-switcher activate [name]
codex-cli-switcher use <name>
codex-cli-switcher remove <name>
codex-cli-switcher version
```

## Server Notes

### Remote login

Prefer device auth on SSH-only machines:

```bash
codex-cli-switcher add Keria --device-auth
```

### App-server cache

Codex TUI may start background `app-server` or `app-server proxy` processes. These can cache account state and make `/status` display the previous account. `activate` now stops current-user Codex app-server/proxy processes after swapping auth, so the next `codex` starts cleanly.

### Proxy environments

If your server requires a local proxy for `chatgpt.com` or `api.openai.com`, set it in your shell profile:

```bash
export HTTP_PROXY=http://127.0.0.1:17890
export HTTPS_PROXY=http://127.0.0.1:17890
export ALL_PROXY=socks5://127.0.0.1:17891
```

## Where Data Is Stored

By default:

```text
~/.codex-auto/accounts/<name>/auth.json
~/.codex-auto/accounts/<name>/config.toml
~/.codex-auto/state.json
```

`activate <name>` copies the selected account's `auth.json` into:

```text
~/.codex/auth.json
```

Override the switcher home:

```bash
CODEX_AUTO_HOME=/path/to/switcher-home codex-cli-switcher list
```

## Safety

- The tool never prints access tokens.
- `list` only decodes the email from the local ID token payload.
- `activate` only modifies the current user's Codex auth file.
- App-server cleanup is scoped to current-user Codex app-server/proxy processes.

## Development

```bash
npm install
npm run build
npm test
npm link
```

## Attribution

This project is derived from the MIT-licensed [`xhyqaq/codex-auto`](https://github.com/xhyqaq/codex-auto). The original license is preserved in `LICENSE`.
