# blindfill

Let a browser agent sign in with your Bitwarden logins without ever seeing the password or one-time code.

## TLDR

The agent calls `sign_in(origin)`. You approve with Touch ID. A small Chrome extension fills the form, submits it and
clears the password field in one JavaScript task, then the agent gets back a status such as `submitted`. The password
never passes through the MCP server, the model's context or any log. It is a free, open take on what 1Password's
Claude integration does, built only on public pieces: the Bitwarden CLI, Chrome native messaging and MCP.

Status: early and experimental (v0.1). macOS and Chrome only. Not affiliated with Bitwarden or Anthropic.

## Contents

1. How it works
2. What it protects against, and what it does not
3. Install (macOS)
4. Use with an agent
5. Development

## 1. How it works

```
agent ─MCP─▶ blindfill-mcp ─unix socket─▶ broker (Chrome native host) ─native messaging─▶ extension ─▶ page
             no secrets      status only     unlocks bw, Touch ID        secret only here       fill, submit, clear
```

The broker normally runs as an always-on service (a launchd agent), so the vault stays unlocked across Chrome restarts
until `unlockMinutes` idle (default 480) or the Mac sleeps. Chrome's host then just relays to it, and the first fill
after Chrome starts asks for Touch ID once.

Full design: [docs/DESIGN.md](docs/DESIGN.md).

## 2. What it protects against, and what it does not

Protected (each has an end-to-end test):
- The model and MCP server never receive the secret. Tool results are a fixed list of statuses.
- Screenshots, page text and JavaScript the agent runs after the fill see an empty password field.
- Fills only go to the top frame of a tab whose origin matches the saved login. Lookalike domains get `no_match`.
- Every new origin needs your approval; one approval covers that origin for two minutes (for two-step logins and 2FA).
- A page that has replaced the input value getter or setter is refused (`tampered`).

Not protected:
- An agent that runs JavaScript in the page before the fill can plant an input listener and catch the password the
  same way the site's own login code does. There is a test that shows this. Closing it needs cooperation from the
  agent's browser tool, which is what 1Password's integration has and this project does not.
- Sites whose login code reads the field after the submit event are not supported in the default mode. Opt such a site
  into hold mode in `config.json` (`{"holdMs": {"https://example.com": 3000}}`), which keeps the value up to that long.

## 3. Install (macOS)

Needs Node 20+, Chrome, the Xcode command line tools (for the Touch ID helper) and the Bitwarden CLI.

```sh
brew install bitwarden-cli
bw login                       # once; blindfill asks for your master password to unlock when first used
git clone https://github.com/ZachFara/blindfill && cd blindfill
scripts/install-macos.sh       # prints its plan and asks first
```

Then load `extension/` in Chrome (chrome://extensions, Developer mode, Load unpacked).

## 4. Use with an agent

Add the MCP server to your agent, for example in a Claude config:

```json
{ "mcpServers": { "blindfill": { "command": "node", "args": ["/path/to/blindfill/packages/mcp/src/main.js"] } } }
```

### Auto-approve (no prompt)

To let agents sign in to some sites with nobody at the computer, list them in
`~/Library/Application Support/blindfill/config.json`:

```json
{ "autoApprove": ["https://github.com", "https://www.amazon.com"] }
```

Exact https origins only: no wildcards, and subdomains are not included unless listed. Changes apply on the next
request. Keep email, banking and Apple or Google accounts off this list: an agent misled by a web page could otherwise
sign in there with nobody to stop it, and email can reset everything else. If a listed site has more than one saved
account, blindfill still asks which one. The vault still needs your master password once after Chrome restarts.

Tools: `sign_in(origin)`, `fill_code(origin)`, `save_login(origin)`, `delete_login(origin)`,
`search_vault(query?, folder?)`, `list_folders()`, `list_trash()`, `save_secret(name)` (you paste an API key into a dialog; stored as `env:NAME`),
`run_with_secret(name, command)` (runs one approved command with the key in its environment, output scrubbed),
`organize(actions)` (folders, moving, renaming,
websites, usernames, notes, trash and restore, one Touch ID per batch) and `vault_health()` (ids and names of logins with weak, reused or
year-old passwords, a missing website or username, or a duplicate; never a password). The agent opens the login page, calls
`sign_in` with the page's origin, and checks the page afterwards. `save_login` stores or fixes a login: you approve with
Touch ID (always, even for auto-approved sites) and type the username and password into a Mac dialog. It updates the
saved login with the same username and keeps the old password in Bitwarden's history. `delete_login` moves the login
saved for exactly that site to Bitwarden's trash (restorable for 30 days), again only after Touch ID.

## 5. Development

```sh
npm install
git config core.hooksPath scripts/hooks   # once per clone
npm test                                  # unit tests
npm run test:e2e                          # headless Chrome; set CHROME_BIN to a Chrome for Testing build
```

Map of the repo and rules for contributors and agents: [AGENTS.md](AGENTS.md). Status and next steps: [PROGRESS.md](PROGRESS.md).
