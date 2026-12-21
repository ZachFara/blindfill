# blindfill

Let an AI agent sign in with your Bitwarden logins without ever seeing a password, one-time code or API key.

## TLDR

The agent calls `sign_in("https://github.com")`. You approve with Touch ID. A Chrome extension fills the form, submits it
and clears the field in one JavaScript task. The agent gets back a status like `submitted`, never the secret.

macOS and Chrome only. Early (v0.1). Not affiliated with Bitwarden or Anthropic.

## Why not the existing Bitwarden MCP servers?

| | Agent sees secrets | Signs in to sites |
|---|---|---|
| [Bitwarden's official MCP](https://github.com/bitwarden/mcp-server) | Yes, by design | No, hands values to the agent |
| [bw-mcp](https://pypi.org/project/bw-mcp/) | No, redacted | No |
| blindfill | No | Yes, fills the page itself |

## How it works

```
agent ─MCP─▶ blindfill-mcp ─unix socket─▶ broker (launchd service) ─native messaging─▶ extension ─▶ page
             statuses only                 bw CLI, Touch ID            secret only here       fill, submit, clear
```

The broker runs at login and keeps the vault unlocked until 8 hours idle or the Mac sleeps. Design: [docs/DESIGN.md](docs/DESIGN.md).

## Tools

| Tool | What it does |
|---|---|
| `sign_in(origin)`, `fill_code(origin)` | Fill and submit the login or 2FA code on the open tab |
| `save_login(origin)`, `delete_login(origin)` | Save or fix a login (you type it into a Mac dialog), or move it to the trash |
| `save_secret(name)`, `run_with_secret(name, command)` | Store an API key, or run one approved command with it; output is scrubbed |
| `search_vault`, `list_folders`, `list_trash`, `vault_health` | Read the vault without secrets |
| `organize(actions)` | Folders, moves, renames, websites, trash and restore; one Touch ID per batch |

Every write asks for Touch ID. Items in a folder named Private, or with Bitwarden's "Master password re-prompt" ticked,
are hidden from agents except their name, folder and website. Agents can move items into Private, never out.

## Security

Covered by end-to-end tests:
- The secret never reaches the MCP server, the model, a log or a command line.
- Fills go only to the top frame of a tab whose origin matches the saved login. Lookalike domains get `no_match`.
- After the fill, screenshots, page text and the agent's own JavaScript see an empty field.
- A page that hooks the input's value getter or setter is refused.

Not covered: an agent that runs JavaScript in the page before the fill can catch the password, as the site itself does.
Sites that read the field after submit need hold mode (`"holdMs"` in `config.json`).

## Install (macOS)

Needs Node 20+, Chrome, the Xcode command line tools and the Bitwarden CLI.

```sh
brew install bitwarden-cli && bw login
git clone https://github.com/ZachFara/blindfill && cd blindfill
scripts/install-macos.sh                     # prints its plan and asks first
claude mcp add --scope user blindfill -- "$(command -v node)" "$PWD/packages/mcp/src/main.js"
```

Then load `extension/` in Chrome (chrome://extensions, Developer mode, Load unpacked).

To skip Touch ID on a few sites, list exact origins in `~/Library/Application Support/blindfill/config.json`:
`{ "autoApprove": ["https://github.com"] }`. Keep email and banking off it.

## Development

```sh
npm install && git config core.hooksPath scripts/hooks
npm test                 # unit
npm run test:e2e         # set CHROME_BIN to a Chrome for Testing build
```

Rules for contributors and agents: [AGENTS.md](AGENTS.md). Status: [PROGRESS.md](PROGRESS.md).
