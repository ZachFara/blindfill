// Prompts shown to the person: approval (Touch ID where possible), account choice, master password, a login to save.
// Each prompt is an external command so other platforms (or tests) can swap one in through an environment variable.

import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const APPROVE_SWIFT = path.resolve(here, '../../../helpers/approve/approve.swift');

function exec(cmd, args, input) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { timeout: 5 * 60_000 }, (err, stdout) => resolve({ ok: !err, out: String(stdout ?? '') }));
    if (input !== undefined) child.stdin.end(input);
  });
}

// AppleScript string literal.
const q = (s) => `"${String(s).replace(/[\\"]/g, '\\$&')}"`;

export function makeUi(env = process.env) {
  const custom = (name) => env[name] && env[name].trim();
  return {
    async approve(text) {
      if (custom('BLINDFILL_APPROVE_CMD')) return (await exec(custom('BLINDFILL_APPROVE_CMD'), [text])).ok;
      const touch = custom('BLINDFILL_APPROVE_BIN')
        ? await exec(custom('BLINDFILL_APPROVE_BIN'), [text])
        : await exec('/usr/bin/swift', [APPROVE_SWIFT, text]);
      if (touch.ok) return true;
      if (!/no-biometrics/.test(touch.out)) return false; // user cancelled or failed Touch ID
      const dlg = await exec('/usr/bin/osascript', [
        '-e',
        `display dialog ${q(text)} with title "blindfill" buttons {"Deny", "Allow"} default button "Deny" cancel button "Deny"`,
      ]);
      return dlg.ok && /Allow/.test(dlg.out);
    },

    async choose(options) {
      if (custom('BLINDFILL_CHOOSE_CMD')) {
        const r = await exec(custom('BLINDFILL_CHOOSE_CMD'), options);
        return r.ok ? Number.parseInt(r.out.trim(), 10) : -1;
      }
      const list = `{${options.map(q).join(', ')}}`;
      const r = await exec('/usr/bin/osascript', ['-e', `choose from list ${list} with title "blindfill" with prompt "Which account should the agent use?"`]);
      const picked = r.out.trim();
      return r.ok && picked !== 'false' ? options.indexOf(picked) : -1;
    },

    async askMaster(attempt = 1) {
      if (custom('BLINDFILL_MASTER_CMD')) {
        const r = await exec(custom('BLINDFILL_MASTER_CMD'), [String(attempt)]);
        return r.ok ? r.out.replace(/\n$/, '') : null;
      }
      const text =
        attempt > 1
          ? `That master password did not work. Try again (${attempt} of 3).`
          : 'Unlock Bitwarden for blindfill. It stays unlocked for blindfill until 8 hours without use or the Mac sleeps. The master password itself is not kept.';
      const r = await exec('/usr/bin/osascript', [
        '-e',
        `text returned of (display dialog ${q(text)} with title "blindfill" default answer "" with hidden answer buttons {"Cancel", "Unlock"} default button "Unlock")`,
      ]);
      return r.ok ? r.out.replace(/\n$/, '') : null;
    },

    async askLogin(host) {
      if (custom('BLINDFILL_LOGIN_CMD')) {
        const r = await exec(custom('BLINDFILL_LOGIN_CMD'), [host]);
        const [username, password] = r.out.split('\n');
        return r.ok && password ? { username, password } : null;
      }
      const ask = async (prompt, hidden) => {
        const r = await exec('/usr/bin/osascript', [
          '-e',
          `text returned of (display dialog ${q(prompt)} with title "blindfill" default answer ""${hidden ? ' with hidden answer' : ''} buttons {"Cancel", "Save"} default button "Save")`,
        ]);
        return r.ok ? r.out.replace(/\n$/, '') : null;
      };
      const username = await ask(`Username or email for ${host}`, false);
      if (username === null) return null;
      const password = await ask(`Password for ${host}. It goes straight into Bitwarden; the agent never sees it.`, true);
      return password ? { username, password } : null;
    },

    async askSecret(name) {
      if (custom('BLINDFILL_SECRET_CMD')) {
        const r = await exec(custom('BLINDFILL_SECRET_CMD'), [name]);
        return r.ok && r.out ? r.out.replace(/\n$/, '') : null;
      }
      const r = await exec('/usr/bin/osascript', [
        '-e',
        `text returned of (display dialog ${q(`Paste the value for ${name}. It goes straight into Bitwarden; the agent never sees it.`)} with title "blindfill" default answer "" with hidden answer buttons {"Cancel", "Save"} default button "Save")`,
      ]);
      return r.ok ? r.out.replace(/\n$/, '') || null : null;
    },
  };
}
