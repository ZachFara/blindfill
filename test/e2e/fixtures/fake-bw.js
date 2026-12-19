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
    folderId: 'f-bank',
    notes: 'plain note',
    fields: [{ name: 'pin', value: `${process.env.FAKE_SECRET}-field`, type: 1 }],
    passwordHistory: [{ password: `${process.env.FAKE_SECRET}-history`, lastUsedDate: '2026-01-01' }],
    login: { username: 'zach@example.com', password: process.env.FAKE_SECRET, totp: 'otpauth://totp/x?secret=ABC', uris: [{ uri: site, match: null }] },
  },
  {
    id: '0b6f7a1e-2222-4c1d-9e6a-000000000002',
    name: 'private bank',
    type: 1,
    reprompt: 1,
    folderId: 'f-bank',
    notes: 'PRIVATE-NOTE',
    login: { username: 'PRIVATE-USER', password: `${process.env.FAKE_SECRET}-bank`, uris: [{ uri: 'https://bank.example', match: null }] },
  },
  { id: '0b6f7a1e-5555-4c1d-9e6a-000000000005', name: 'env:TEST_KEY', type: 1, login: { username: null, password: `${process.env.FAKE_SECRET}-key`, uris: [] } },
  { id: '0b6f7a1e-3333-4c1d-9e6a-000000000003', name: 'visa', type: 3, card: { number: `${process.env.FAKE_SECRET}-4111`, code: '123' } },
];
const folders = [{ id: 'f-bank', name: 'Banking' }];
const trashed = [
  { id: '0b6f7a1e-4444-4c1d-9e6a-000000000004', name: 'old login', type: 1, deletedDate: '2026-12-01T00:00:00.000Z', login: { username: 'old@example.com', password: `${process.env.FAKE_SECRET}-trashed`, uris: [] } },
];
const store = (entry) => fs.appendFileSync(process.env.FAKE_BW_STORE, `${JSON.stringify(entry)}\n`);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

if (args[0] === 'unlock') {
  if (process.env.BLINDFILL_MASTER !== 'test-master') process.exit(1);
  process.stdout.write(SESSION);
} else if (args[0] === 'sync') {
  process.stdout.write('Syncing complete.');
} else if (args[0] === 'list' && args[1] === 'items') {
  if (process.env.BW_SESSION !== SESSION) process.exit(1);
  const q = flag('--search')?.toLowerCase();
  const fid = flag('--folderid');
  const url = flag('--url');
  const hit = (it) =>
    (!q || JSON.stringify([it.name, it.login?.username, it.login?.uris]).toLowerCase().includes(q)) &&
    (!fid || it.folderId === fid) &&
    (!url || (it.login?.uris ?? []).some((u) => u.uri === url));
  process.stdout.write(JSON.stringify(args.includes('--trash') ? trashed : items.filter(hit)));
} else if (args[0] === 'list' && args[1] === 'folders') {
  if (process.env.BW_SESSION !== SESSION) process.exit(1);
  process.stdout.write(JSON.stringify(folders));
} else if (args[0] === 'get' && args[1] === 'totp') {
  if (process.env.BW_SESSION !== SESSION) process.exit(1);
  process.stdout.write(process.env.FAKE_CODE);
} else if ((args[0] === 'create' || args[0] === 'edit') && args[1] === 'item') {
  // The item arrives base64-encoded on stdin; the store file stands in for the vault, so it is meant to hold secrets.
  if (process.env.BW_SESSION !== SESSION) process.exit(1);
  const item = JSON.parse(Buffer.from(fs.readFileSync(0, 'utf8').trim(), 'base64').toString('utf8'));
  if (args[0] === 'edit') item.id = args[2];
  fs.appendFileSync(process.env.FAKE_BW_STORE, `${JSON.stringify({ op: args[0], item })}\n`);
  process.stdout.write(JSON.stringify({ ...item, id: item.id ?? 'new-item-id' }));
} else if (args[0] === 'delete' && args[1] === 'item') {
  if (process.env.BW_SESSION !== SESSION) process.exit(1);
  fs.appendFileSync(process.env.FAKE_BW_STORE, `${JSON.stringify({ op: 'delete', id: args[2], permanent: args.includes('--permanent') })}\n`);
} else if (args[1] === 'folder' && ['create', 'edit', 'delete'].includes(args[0])) {
  if (process.env.BW_SESSION !== SESSION) process.exit(1);
  const folder = args[0] === 'delete' ? undefined : JSON.parse(Buffer.from(fs.readFileSync(0, 'utf8').trim(), 'base64').toString('utf8'));
  const id = args[2]?.startsWith('--') ? undefined : args[2];
  store({ op: `${args[0]}_folder`, ...(id ? { id } : {}), ...(folder ? { folder } : {}) });
  process.stdout.write(JSON.stringify({ id: id ?? 'f-new', ...folder }));
} else if (args[0] === 'restore' && args[1] === 'item') {
  if (process.env.BW_SESSION !== SESSION) process.exit(1);
  store({ op: 'restore', id: args[2] });
} else {
  process.exit(2);
}
