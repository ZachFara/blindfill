# 0001 Atomic fill in the extension's isolated world

Decision: the extension fills, submits and clears the password in one synchronous function run in the isolated
world, after a separate main-world check that the input value accessors are native.

Why: JavaScript is single-threaded per page. While that function runs, no other task can: not a screenshot, not a
DevTools protocol evaluate, not page timers. Form submission builds its data synchronously during `requestSubmit`, and
script-handled forms usually read the fields in the submit handler, which also runs inside the same task. So the site
gets the password and the field is empty before anything else can look. The isolated world gives us untouched DOM
setters even if page script has patched the main world's.

Rejected:
- Typing keystrokes through the debugger: the secret would sit in the field across many tasks.
- Leaving the value and clearing on navigation: anything run between fill and navigation could read it.
- Refusing when fetch or XHR are wrapped: monitoring tools wrap them on many real sites, so most fills would fail.

Cost: sites that read the field after the submit task fail; they need opt-in hold mode.
