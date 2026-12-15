# PROGRESS

## Status (v0.1)
Dated 2026-12-15. First working version, built and tested in a Linux container with headless Chrome for Testing, a
fake `bw` and a local test site. 26 unit tests and 11 end-to-end tests pass. A mutation check (turning off the
password clear) makes 3 end-to-end tests fail, so the exposure tests can fail.

### Verified
- MCP -> socket -> broker -> native messaging -> extension -> page, all real processes in real Chrome.
- Classic forms, script-handled forms, two-step logins, one-time codes, denial, no tab, lookalike origin, hooked
  value getter refused, nothing secret in the MCP result, broker log or bw command lines.
- The known limit (a listener planted before the fill catches the password) is reproduced by a test.

### NOT verified
- Anything on a Mac: the Touch ID helper, the osascript prompts, `scripts/install-macos.sh`, the real `bw` CLI.
- Real websites. Claude in Chrome driving the same browser as blindfill.
- CI: the workflow uses setup-chrome stable, which may be branded Chrome that ignores --load-extension. Fix if red.
- TDD note: broker.js was written before its tests were run, so those tests were not seen failing first.

## Next
1. Owner test on the Mac: install, then a real sign-in on a throwaway account with Touch ID.
2. Replace fake-bw output shapes with a redacted capture of real `bw list items` output.
3. Decide a licence before inviting others (MIT is the usual choice for this kind of tool).
4. Narrow the pre-fill gap: ask agent vendors for a "no page scripts during fill" hook; meanwhile consider
   detecting capturing input listeners via a pristine-realm comparison.
5. Hold-mode end-to-end test (unit-free today).
