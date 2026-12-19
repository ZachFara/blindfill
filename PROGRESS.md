# PROGRESS

## Status (v0.1)
Dated 2026-12-15. First working version, built and tested in a Linux container with headless Chrome for Testing, a
fake `bw` and a local test site. 26 unit tests and 12 end-to-end tests pass, three runs in a row. A mutation check
(turning off the password clear) makes 2 end-to-end tests fail, so the exposure tests can fail.

### Verified
- MCP -> socket -> broker -> native messaging -> extension -> page, all real processes in real Chrome.
- Classic forms, script-handled forms, two-step logins, one-time codes, denial, no tab, lookalike origin, hooked
  value getter refused, nothing secret in the MCP result, broker log or bw command lines.
- An agent polling the page with raw CDP Runtime.evaluate for the whole sign-in (slow server, login page still up
  after the fill) never sees the password.
- The known limit (a listener planted before the fill catches the password) is reproduced by a test.

### NOT verified
- Anything on a Mac: the Touch ID helper, the osascript prompts, `scripts/install-macos.sh`, the real `bw` CLI.
- Real websites. Claude in Chrome driving the same browser as blindfill.
- CI: the workflow uses setup-chrome stable, which may be branded Chrome that ignores --load-extension. Fix if red.
- TDD note: broker.js was written before its tests were run, so those tests were not seen failing first.

### Rulings
1. Exposure tests read the page with raw CDP, not Playwright's evaluate: Playwright waits out pending navigations,
   which hides the window an agent could actually use.
2. The first commit on main went in with a flaky e2e test (a harness race on navigating pages); fixed on
   fix/e2e-navigation-race. Main was the only branch in a new repo, so that first commit could not go through a PR.

### Auto-approve (feat/auto-approve)
Owner asked for unattended sign-ins. Added an exact-origin `autoApprove` list in config.json, seeded with
github.com and www.amazon.com by the install script. 5 new unit tests (31 total). Not covered end to end: the e2e
site is http://127.0.0.1 and the list is https-only by design.

### Mac test (2026-12-16, owner watching)
Setup per docs/SETUP-AGENT.md: 31 unit tests pass, install-macos.sh ran clean (Touch ID helper compiled, native host
written, extension ID matches the manifest key), MCP registered at user scope, repo public, PRs #1 and #2 open.
Worked:
- Chrome starts the broker; socket is owner-only; broker.log holds statuses only.
- Master password dialog appears once and unlocks bw; github.com is auto-approved with no Touch ID prompt.
- sign_in on github.com/login filled the username, filled the password, submitted and cleared: status `submitted`.
- A probe on github.com/login (network stubbed, dummy values) showed GitHub does not cancel or defer the submit and
  the password is still in the field when the POST body is built, so atomic mode fits GitHub.
Did not work:
- GitHub answered "Incorrect username or password". The owner confirmed the password in the app is right. Cause:
  the broker synced bw only at unlock, so it kept filling the stale local copy. A dummy-value replay of the real
  fillInPage on github.com/login showed the right fields go into the POST body and the hidden bot-trap stays empty.
  Fixed: list now syncs first. Retest 2026-12-19: `submitted`, GitHub accepted the password and moved to its
  passkey 2FA page (owner completes that; blindfill does not do passkeys).
- The vault item had no URI and no username (imported data), so the first try was `no_match`. Fixed in Bitwarden.
- `fill_code` failed with bw exit 1: the account is free and the vault shows TOTP as a Premium feature (likely
  cause; the bw error text was not read, by design).
- bw logged the CLI out at the first unlock (expired login), and every later `bw unlock` elsewhere invalidated the
  broker's session. bw then waited on a hidden master password prompt until the 60 s timeout, and the broker kept the
  dead session until Chrome restarted. Fixed on fix/bw-session-recovery: every bw call passes `--nointeraction`,
  and a failed list drops the session and unlocks once more (3 new unit tests, 34 total; e2e not rerun on the Mac).
- Two tabs on one origin in different windows give `ambiguous_tab` until one is in front; expected, but agents
  should close stale login tabs first.
- CI: the workflow is registered and active but has never run, on push or on PRs. Not investigated.

### save_login (feat/save-login, 2026-12-19)
Owner decision D-53: agents can store or fix a login without seeing it. The person approves with Touch ID (never
auto-approved) and types the login into a Mac dialog; the broker creates the item with the website set, or updates the
item with the same username and puts the old password in its history. Tested: 6 unit tests and 4 process-level end-to-end
tests (real MCP and broker processes, fake bw, no Chrome since the extension is not on this path). Mutation check:
passing the item on bw's command line fails the leak test. Live on the Mac the same day: save_login on example.com
returned `saved` through the real dialogs, Touch ID and bw, and sign_in then found the item (`no_form`) after a Touch
ID prompt, the first test of a non-listed site. A security review then caught that updates used sign-in matching (a
login for google.com covered accounts.google.com); updates now need the exact scheme and host (PR #6). The generator
flow (option B) is Cairn MIT-875, Someday.

### delete_login (feat/delete-login, 2026-12-19)
Owner asked for agents to be able to delete a login. Moves the login saved for exactly that scheme and host to
Bitwarden's trash (`bw delete item`, never `--permanent`), after Touch ID naming the site and username; several matches
prompt a choice. 3 unit tests and 1 e2e test; mutation check: adding `--permanent` fails 2 tests.

### Vault reads and the always-on service (2026-12-19)
- `search_vault`, `list_folders`, `vault_health` (PRs 9, 10). Data only through `publicView`; private items
  (re-prompt ticked) show name, folder and websites only, and stay out of health and out of search matching (PRs 11, 12).
- Idle and sleep lock: `unlockMinutes` (default 480) or a wake (PR 13).
- Always-on service as a launchd agent; Chrome's host relays to its `ext.sock`; each new connection needs Touch ID once,
  bound to that connection (PRs 14, 15). Installed on the Mac (service up, relay connected).
- NOT verified live: master password dialog and Touch ID from the launchd agent, and a real sign-in through the relay.
- Extension backoff now resets after a healthy connection (PR 17; needs the extension reloaded once).

### Vault writes and secrets (2026-12-19)
- `organize(actions)` and `list_trash` (PR 18): folders, move, rename, websites, usernames, notes, trash, restore.
  Plans first, then one Touch ID listing every change (max 10, quoted, one line, websites by host; PR 19).
- `save_secret` and `run_with_secret` (PR 19, 20): keys stored as `env:NAME`; each run approved with the whole command
  shown; output scrubbed (value, base64, URL, hex) over the full output before keeping the last 64 KB.
- Live on the Mac (2026-12-19, owner present), all against the real `bw` through the launchd service:
  unlock dialog (after the owner's master password change, which needed `bw logout` and `bw login`; PR 23 now logs
  why an unlock fails), `vault_health`, `save_secret`, `run_with_secret` (the command saw the value, output came back
  `[secret]`), `search_vault`, `organize` (create folder, move, then trash and delete folder), `list_trash`, and a
  GitHub sign-in through the Chrome relay (`submitted`, then GitHub's passkey step).
- Not live tested: `organize` restore, rename and username/notes changes; the idle and sleep lock.
- `vault_health` cannot find old passwords in an imported vault: imported items have no password revision date, so
  every password dates from the import.

## Next
1. Replace fake-bw output shapes with a redacted capture of real `bw list items` output.
2. Decide a licence before inviting others (MIT is the usual choice for this kind of tool).
3. Narrow the pre-fill gap: ask agent vendors for a "no page scripts during fill" hook; meanwhile consider
   detecting capturing input listeners via a pristine-realm comparison.
4. Hold-mode end-to-end test (unit-free today).
5. Map a failed `bw get totp` to a clear status instead of `error` (free accounts cannot generate codes).
6. Find out why CI never triggers.
