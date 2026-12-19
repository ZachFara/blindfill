// End to end for save_login: the real MCP server and broker processes, a fake `bw` and scripted dialogs.
// No Chrome: the extension is not on the save path, so the broker's stdin (Chrome's side) is just held open.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startBroker } from './fixtures/broker-harness.js';

const ORIGIN = 'http://127.0.0.1:4567';
const OLD = `old-${Math.random().toString(36).slice(2)}`;
const NEW = `new-${Math.random().toString(36).slice(2)}-Zq9!`;

let h, logFile, bwLog, approveFlag, credsFile, stored;
const call = async (origin, name = 'save_login') => h.call(name, { origin });

before(async () => {
  h = await startBroker({ origin: ORIGIN, secret: OLD });
  ({ logFile, bwLog, approveFlag, credsFile, stored } = h);
});

after(async () => h?.stop());

test('save_login stores a new login with the website and username; the agent gets only "saved"', async () => {
  fs.writeFileSync(credsFile, `new@example.com\n${NEW}\n`);
  const r = await call(ORIGIN);
  assert.equal(r.status, 'saved');
  assert.ok(!r.raw.includes(NEW), 'password in the MCP result');
  const last = stored().at(-1);
  assert.equal(last.op, 'create');
  assert.equal(last.item.login.username, 'new@example.com');
  assert.equal(last.item.login.password, NEW);
  assert.deepEqual(last.item.login.uris.map((u) => u.uri), [ORIGIN]);
});

test('save_login for a saved username updates that item and keeps the old password in its history', async () => {
  fs.writeFileSync(credsFile, `zach@example.com\n${NEW}\n`);
  assert.equal((await call(ORIGIN)).status, 'saved');
  const last = stored().at(-1);
  assert.equal(last.op, 'edit');
  assert.equal(last.item.id, '0b6f7a1e-1111-4c1d-9e6a-000000000001');
  assert.equal(last.item.login.password, NEW);
  assert.equal(last.item.passwordHistory[0].password, OLD);
});

test('Touch ID refused or dialog cancelled: nothing is saved', async () => {
  const before = stored().length;
  fs.writeFileSync(approveFlag, 'no');
  fs.writeFileSync(credsFile, `x@example.com\n${NEW}\n`);
  assert.equal((await call(ORIGIN)).status, 'denied');
  fs.writeFileSync(approveFlag, 'yes');
  fs.writeFileSync(credsFile, '');
  assert.equal((await call(ORIGIN)).status, 'denied');
  assert.equal(stored().length, before);
});

test('nothing secret in the broker log or on the bw command lines', () => {
  const log = fs.readFileSync(logFile, 'utf8');
  assert.ok(!log.includes(NEW) && !log.includes(OLD) && !log.includes('test-master'), 'secret in broker log');
  const bw = fs.readFileSync(bwLog, 'utf8');
  for (const s of [NEW, OLD, 'test-master', 'FAKE-SESSION-KEY']) assert.ok(!bw.includes(s), `${s.slice(0, 4)}... on a bw command line`);
});

test('delete_login moves the saved login to the trash, never permanently', async () => {
  fs.writeFileSync(approveFlag, 'no');
  assert.equal((await call(ORIGIN, 'delete_login')).status, 'denied');
  fs.writeFileSync(approveFlag, 'yes');
  const r = await call(ORIGIN, 'delete_login');
  assert.equal(r.status, 'deleted');
  assert.deepEqual(stored().at(-1), { op: 'delete', id: '0b6f7a1e-1111-4c1d-9e6a-000000000001', permanent: false });
});
