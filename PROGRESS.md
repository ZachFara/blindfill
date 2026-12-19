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

## Next
1. Owner test on the Mac: install, then a real sign-in on a throwaway account with Touch ID.
2. Replace fake-bw output shapes with a redacted capture of real `bw list items` output.
3. Decide a licence before inviting others (MIT is the usual choice for this kind of tool).
4. Narrow the pre-fill gap: ask agent vendors for a "no page scripts during fill" hook; meanwhile consider
   detecting capturing input listeners via a pristine-realm comparison.
5. Hold-mode end-to-end test (unit-free today).
