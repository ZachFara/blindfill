#!/usr/bin/env node
// Stand-in for the Bitwarden CLI in end-to-end tests. Mirrors the commands and output shapes blindfill uses.
// shortcut: hand-written shapes, not a redacted capture of real `bw` output; replace with a capture on the owner's Mac.
import fs from 'node:fs';

const SESSION = 'FAKE-SESSION-KEY';
const args = process.argv.slice(2);
const site = process.env.FAKE_SITE; // e.g. http://127.0.0.1:4567
const record = (line) => process.env.FAKE_BW_LOG && fs.appendFileSync(process.env.FAKE_BW_LOG, `${line}\n`);
record(`${args.join(' ')} | session=${process.env.BW_SESSION ? 'set' : 'unset'}`);

const items = [
  {
    id: '0b6f7a1e-1111-4c1d-9e6a-000000000001',
    name: 'test site',
    type: 1,
    login: { username: 'zach@example.com', password: process.env.FAKE_SECRET, totp: 'otpauth://totp/x?secret=ABC', uris: [{ uri: site, match: null }] },
  },
];

if (args[0] === 'unlock') {
  if (process.env.BLINDFILL_MASTER !== 'test-master') process.exit(1);
  process.stdout.write(SESSION);
} else if (args[0] === 'sync') {
  process.stdout.write('Syncing complete.');
} else if (args[0] === 'list' && args[1] === 'items') {
  if (process.env.BW_SESSION !== SESSION) process.exit(1);
  process.stdout.write(JSON.stringify(items));
} else if (args[0] === 'get' && args[1] === 'totp') {
  if (process.env.BW_SESSION !== SESSION) process.exit(1);
  process.stdout.write(process.env.FAKE_CODE);
} else {
  process.exit(2);
}
