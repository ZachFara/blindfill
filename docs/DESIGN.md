# blindfill design

## TLDR

blindfill lets a browser agent (Claude in Chrome, or any agent with an MCP client) sign in to websites with logins
from your Bitwarden vault without the agent ever seeing the password or one-time code. The agent asks for a sign-in on
an origin; you approve it with Touch ID; a small Chrome extension fills and submits the form in one JavaScript task and
clears the field before anything else on the page can run. The agent only gets back a status.

## Contents

1. Problem
2. Goals and non-goals
3. Architecture
4. The request flow
5. Zero-exposure: what is guaranteed and what is not
6. Matching and approval rules
7. Setup on a Mac

## 1. Problem

Agents that drive a browser stall at login pages. The options today are to hand the agent the password (it lands in
the model's context, logs and transcripts) or to take over and type it yourself. 1Password ships a closed integration
with Anthropic that solves this for 1Password users. Bitwarden users have nothing equivalent.

## 2. Goals and non-goals

Goals:
- The secret never enters the MCP server, the model's context, or any log. This is a hard rule enforced by tests.
- Every fill is approved by the user, with the real origin and account shown, by biometrics where available, unless
  the user has put that exact origin on the auto-approve list.
- The secret is filled only into the top frame of a tab whose origin matches the vault item.
- The secret exists in the page for as short a time as the site allows: by default one JavaScript task.
- Lightweight: no server, no account, Node plus a Chrome extension plus the official `bw` CLI.

Non-goals (v1): passkeys (the platform handles those), credit cards and identities, Firefox and Safari, Windows and
Linux approval prompts, organisations and shared collections beyond what `bw` already returns.

## 3. Architecture

```
agent ──MCP stdio──▶ blindfill-mcp ──unix socket──▶ broker (native host) ──native messaging──▶ extension ──▶ page
                     (no secrets)    (status only)   holds bw session          secret travels      fills, submits,
                                                     runs approval             only on this leg    clears in 1 task
```

- `packages/core`: pure logic with tests. Origin rules, item matching, request validation, wire framing.
- Always-on service (`packages/broker/src/service.js`, a launchd agent): the same broker, started at login, so the
  vault stays unlocked across Chrome restarts and vault tools work with Chrome closed. It locks after `unlockMinutes`
  without a request (config.json, default 480) or when the Mac sleeps. The Chrome-started host (`main.js`) then only
  relays native messages to the service's `ext.sock`. Any program of the user's could connect to that socket, so each
  new connection is untrusted until the person approves it with Touch ID (a site approval in the same request counts,
  and its prompt names the new Chrome). Trust and the secret are bound to the connection that was current when the
  request started, so a program that connects while a prompt is open gets neither. Limit: the service cannot check
  which program is on the other end of `ext.sock`; the Touch ID prompt is the guard.
  Without the service, `main.js` runs the broker itself, as before.
- `packages/broker`: the native messaging host Chrome starts for the extension. It unlocks `bw` once (master password
  in a native macOS dialog, held in memory only), runs the approval prompt, looks up the item and sends the secret to
  the extension. It also listens on a user-only unix socket for requests from the MCP server, and answers them with a
  status only.
- `packages/mcp`: the MCP server the agent talks to. Four tools: `sign_in(origin)`, `fill_code(origin)`,
  `save_login(origin)` (the person types the login into a dialog; the broker writes it to bw on stdin) and
  `delete_login(origin)` (moves the exact-site login to Bitwarden's trash, never permanently). Writes always need Touch ID.
  Reads: `search_vault` and `list_folders` return data built only by `publicView` (packages/core/src/view.js): no
  passwords, codes, passkeys, hidden fields, history, card or identity details. Items with Bitwarden's master password
  re-prompt ticked, or in a folder named Private (any case), are private and show only name, folder and websites.
  Agents may move items into Private but never out, and may not rename or delete that folder.
  `organize(actions)` plans a batch against the vault first (any problem: nothing changes, nothing is asked), then one
  Touch ID prompt lists the changes. It edits only names, folders, websites, usernames, notes and the trash state; the
  item, password included, makes a round trip through bw's stdin. Private items keep their username and notes.
  `save_secret(name)` stores a pasted value as login item `env:NAME` (the shape the dotfiles' Bitwarden-to-Keychain
  script reads). `run_with_secret` runs one single-line command via `/bin/sh -c` with that value in one environment
  variable, after a Touch ID prompt showing the whole command, every time; the broker's own environment (`BW_*`,
  `BLINDFILL_*`) is not passed on. Output is scrubbed of the value and its base64, URL and hex forms. Limit: a command
  can transform or send the key elsewhere; the person reading the prompt is the guard. The broker is busy while a
  command runs (up to 2 minutes).
- `extension/`: Manifest V3 extension. Holds no vault. Receives one fill at a time and injects a single function.
- `helpers/approve`: a Swift script that shows the Touch ID prompt (LocalAuthentication). Falls back to a dialog.

Why the secret never touches the MCP side: the MCP server and the broker share only the unix socket, and the broker
has no code path that writes a secret to that socket. The secret's only route is broker stdout (a pipe Chrome owns) to
the extension (or, with the service, the user-only `ext.sock` to the approved relay). Tests check the MCP result, the
socket traffic, and that an unapproved `ext.sock` connection receives nothing (test/e2e/service.test.js).

## 4. The request flow

1. The agent calls `sign_in` with the origin of the page it is on.
2. The MCP server forwards `{op: "login", origin}` to the broker socket.
3. The broker validates the origin (https only, except localhost in test mode), unlocks `bw` if needed, lists matching
   items and filters them again with its own matching rules (it does not trust the CLI's filter alone).
4. More than one account: the user picks one in a native list. None: status `no_match`.
5. The user approves "Let the agent sign in to github.com as zach@example.com?" with Touch ID. A grant lasts two
   minutes for that origin and account, so the code step that follows does not prompt again.
6. The broker sends the fill to the extension. The extension finds the one tab on that origin (the active one if
   several) and runs the fill function in the top frame, in the extension's isolated world.
7. The fill function checks `location.origin` again, fills username and password, submits, and clears the password
   field, all in one synchronous task. It returns a status.
8. The broker drops its references to the secret and answers the MCP server with the status.

Multi-step logins (username on one page, password on the next) return `username_only`; the agent calls `sign_in`
again on the password page and the grant covers it.

## 5. Zero-exposure: what is guaranteed and what is not

Guaranteed by construction and tested:
- The model, the MCP server and the broker socket never carry the secret.
- No screenshot, accessibility snapshot or page-text read can contain the secret, because none of them can run inside
  the fill task, and the field is empty when the task ends.
- JavaScript the agent runs after the fill (for example `document.querySelector('[type=password]').value`) gets an
  empty string.
- The secret is not filled into a cross-origin frame or a tab whose origin does not match the item.

Not guaranteed (known limits, stated plainly):
- The site's own JavaScript sees the password during the fill, as it must to log you in. An agent that runs JavaScript
  in the page before the fill can plant a listener or patch `fetch` and catch it the same way. Closing this needs the
  agent's browser tool to refuse page scripts during a fill, which only the agent vendor can do. This is the gap
  between blindfill and 1Password's integration. Mitigation: blindfill refuses (`tampered`) when the input value
  getter or setter has been replaced. It does not refuse wrapped `fetch` or `XMLHttpRequest`, because monitoring tools
  wrap those on many real sites (shortcut: toString can be spoofed; upgrade to a pristine-realm comparison if a real
  bypass is seen). See docs/decisions/0001-atomic-fill.md.
- Sites that read the field after the submit task (rare, slow JavaScript logins) fail in atomic mode. A per-site hold
  mode keeps the value up to `holdMs` and clears it when the type changes or the time is up. Hold mode widens the
  window, so it is opt-in per origin in the config.
- Processes running as you can connect to the broker socket and ask for a sign-in. They still need your approval, and
  they only get a status. While `bw` runs (about a second per request) the session key is in that child process's
  environment, where a same-user process watching at that moment could read it. Anything already running as you can
  usually do worse, so this is out of scope, but it is not zero.
- Frameworks that copy the value into their own state (React controlled inputs) keep it in memory until the page
  navigates.

## 6. Matching and approval rules

- Origin must be `https:`; `http://localhost` and `http://127.0.0.1` only with `BLINDFILL_ALLOW_LOCALHOST=1`.
- Item URI match follows Bitwarden's match types: domain (host or a subdomain of it), host (exact host and port),
  starts with, exact. Regular expression and never do not match.
- Auto-approve: origins listed in `config.json` under `autoApprove` skip the approval prompt (exact https origins,
  no wildcards). Matching, frame and tab rules are unchanged, and an account choice still prompts. This trades the
  only defense against a misled agent for unattended use, so the README tells people to keep high-value sites off it.
- The agent gets only a status: `submitted`, `submitted_hold`, `username_only`, `saved`, `deleted`, `denied`, `no_match`, `no_tab`,
  `ambiguous_tab`, `no_form`, `origin_changed`, `tampered`, `locked`, `error`. It never gets the item name or username.

## 7. Setup on a Mac

See README.md. One-time: install `bw` and `bw login`, load the extension, run `scripts/install-macos.sh` to register
the native host, add the MCP server to your agent.
