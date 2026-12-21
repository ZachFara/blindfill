import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BwVault } from '../src/vault.js';

test('every bw call passes --nointeraction, so a stale session fails fast instead of waiting on a hidden prompt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-vault-'));
  const log = path.join(dir, 'args');
  const bin = path.join(dir, 'bw');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" >> '${log}'\ncase "$1" in unlock) echo key;; list) echo '[]';; *) echo 123456;; esac\n`, { mode: 0o755 });
  const vault = new BwVault({ bin, askMaster: async () => 'master-not-a-real-one' });
  assert.equal(await vault.unlock(), true);
  await vault.list('https://github.com');
  await vault.totp('0f0f0f0f-0000-0000-0000-000000000000');
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(lines.length, 4); // unlock, sync, list, get totp
  for (const l of lines) assert.match(l, /--nointeraction/, l);
});

test('list syncs first, so an edit made in the Bitwarden app is used on the next sign-in', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-vault-'));
  const log = path.join(dir, 'args');
  const bin = path.join(dir, 'bw');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$1" >> '${log}'\ncase "$1" in list) echo '[]';; *) echo ok;; esac\n`, { mode: 0o755 });
  const vault = new BwVault({ bin, askMaster: async () => null });
  vault.session = 'not-a-real-session';
  await vault.list('https://github.com');
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['sync', 'list']);
});

test('create and edit send the item on stdin as base64 JSON, never on the command line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-vault-'));
  const log = path.join(dir, 'args');
  const bin = path.join(dir, 'bw');
  fs.writeFileSync(bin, `#!/bin/sh\necho "ARGS $@" >> '${log}'\necho "STDIN $(cat)" >> '${log}'\necho '{}'\n`, { mode: 0o755 });
  const vault = new BwVault({ bin, askMaster: async () => null });
  vault.session = 'not-a-real-session';
  const item = { type: 1, name: 'x', login: { username: 'u', password: 'SECRET-pw-1', uris: [] } };
  await vault.create(item);
  await vault.edit('0f0f0f0f-0000-0000-0000-000000000000', item);
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  const args = lines.filter((l) => l.startsWith('ARGS'));
  assert.deepEqual(args, ['ARGS create item --nointeraction', 'ARGS edit item 0f0f0f0f-0000-0000-0000-000000000000 --nointeraction']);
  for (const l of lines.filter((x) => x.startsWith('STDIN'))) {
    assert.deepEqual(JSON.parse(Buffer.from(l.slice(6), 'base64').toString('utf8')), item);
  }
  await assert.rejects(vault.edit('not an id; rm -rf', item));
});

test('trash runs bw delete item without --permanent, with a checked id', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-vault-'));
  const log = path.join(dir, 'args');
  const bin = path.join(dir, 'bw');
  fs.writeFileSync(bin, `#!/bin/sh\necho "$@" >> '${log}'\n`, { mode: 0o755 });
  const vault = new BwVault({ bin, askMaster: async () => null });
  vault.session = 'not-a-real-session';
  await vault.trash('0f0f0f0f-0000-0000-0000-000000000000');
  assert.equal(fs.readFileSync(log, 'utf8').trim(), 'delete item 0f0f0f0f-0000-0000-0000-000000000000 --nointeraction');
  await assert.rejects(vault.trash('x; rm -rf ~'));
});

test('folder and trash commands: names go on stdin, ids are checked, nothing is permanent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-vault-'));
  const log = path.join(dir, 'args');
  const bin = path.join(dir, 'bw');
  fs.writeFileSync(bin, `#!/bin/sh\necho "ARGS $@" >> '${log}'\n[ -t 0 ] || echo "STDIN $(cat)" >> '${log}'\necho '[]'\n`, { mode: 0o755 });
  const vault = new BwVault({ bin, askMaster: async () => null });
  vault.session = 'not-a-real-session';
  const id = '0b6f7a1e-1111-4c1d-9e6a-000000000001';
  await vault.createFolder('Work');
  await vault.editFolder(id, 'Money');
  await vault.deleteFolder(id);
  await vault.restore(id);
  await vault.listTrash();
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  const argLines = lines.filter((l) => l.startsWith('ARGS'));
  assert.match(argLines[0], /^ARGS create folder --nointeraction/);
  assert.match(argLines[1], new RegExp(`^ARGS edit folder ${id} --nointeraction`));
  assert.match(argLines[2], new RegExp(`^ARGS delete folder ${id} --nointeraction`));
  assert.match(argLines[3], new RegExp(`^ARGS restore item ${id} --nointeraction`));
  assert.match(argLines[4], /^ARGS list items --trash/);
  const stdins = lines.filter((l) => l.startsWith('STDIN') && l.length > 6).map((l) => JSON.parse(Buffer.from(l.slice(6), 'base64').toString()));
  assert.deepEqual(stdins.slice(0, 2), [{ name: 'Work' }, { name: 'Money' }]);
  assert.ok(!argLines.join(' ').includes('Work') && !argLines.join(' ').includes('--permanent'));
  await assert.rejects(vault.deleteFolder('../../x'));
});

test('unlock says why it failed: cancelled, or bw refused (never the password)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-vault-'));
  const bin = path.join(dir, 'bw');
  fs.writeFileSync(bin, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const why = [];
  const refused = new BwVault({ bin, askMaster: async () => 'wrong-master', log: (l) => why.push(l) });
  assert.equal(await refused.unlock(), false);
  const cancelled = new BwVault({ bin, askMaster: async () => null, log: (l) => why.push(l) });
  assert.equal(await cancelled.unlock(), false);
  assert.deepEqual(why, [...Array(3).fill('unlock refused by bw: bw_exit_1'), 'unlock cancelled']);
});

function retryBw(dir) {
  const bin = path.join(dir, 'bw');
  fs.writeFileSync(
    bin,
    `#!/bin/sh
[ -f '${dir}/loggedout' ] && { echo "You are not logged in." >&2; exit 1; }
[ "$BLINDFILL_MASTER" = right ] && { echo key; exit 0; }
echo "Invalid master password." >&2; exit 1
`,
    { mode: 0o755 },
  );
  return bin;
}

test('a wrong master password asks again in the same request, up to 3 tries', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-vault-'));
  const tries = [];
  const answers = ['typo', 'typo2', 'right'];
  const vault = new BwVault({ bin: retryBw(dir), askMaster: async (attempt) => (tries.push(attempt), answers.shift()) });
  assert.equal(await vault.unlock(), true);
  assert.deepEqual(tries, [1, 2, 3]);

  const tries2 = [];
  const never = new BwVault({ bin: retryBw(dir), askMaster: async (attempt) => (tries2.push(attempt), 'wrong') });
  assert.equal(await never.unlock(), false);
  assert.deepEqual(tries2, [1, 2, 3]);
});

test('cancel stops the retries, and a logged-out bw is not retried', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-vault-'));
  const tries = [];
  const answers = ['typo', null];
  const vault = new BwVault({ bin: retryBw(dir), askMaster: async (attempt) => (tries.push(attempt), answers.shift()) });
  assert.equal(await vault.unlock(), false);
  assert.deepEqual(tries, [1, 2]);

  fs.writeFileSync(path.join(dir, 'loggedout'), '');
  const why = [];
  let asked = 0;
  const out = new BwVault({ bin: retryBw(dir), askMaster: async () => (asked++, 'right'), log: (l) => why.push(l) });
  assert.equal(await out.unlock(), false);
  assert.equal(asked, 1);
  assert.deepEqual(why, ['unlock refused by bw: not logged in (run bw login)']);
});
