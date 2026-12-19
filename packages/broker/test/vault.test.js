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
