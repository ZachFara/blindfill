// End to end for the always-on service: the real service, MCP server and relay processes, a fake bw, scripted
// dialogs and a fake extension speaking Chrome's native messaging framing on the service's extension socket.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { encodeNative, NativeDecoder } from '@blindfill/core';
import { startBroker } from './fixtures/broker-harness.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'https://127.0.0.1:4567'; // auto-approved below, so only the Chrome-connection prompt guards
const SECRET = `sec-${Math.random().toString(36).slice(2)}`;
let h, first;

// A stand-in for the extension: records every message and answers fills with `submitted`.
function fakeExtension(writeTo, readFrom) {
  const got = [];
  readFrom.on('data', (c) => decoder.push(c));
  const decoder = new NativeDecoder((m) => {
    got.push(JSON.stringify(m));
    writeTo.write(encodeNative({ id: m.id, status: 'submitted' }));
  });
  return got;
}

const connectExt = () =>
  new Promise((resolve, reject) => {
    const c = net.createConnection(h.extSocket, () => resolve(c));
    c.on('error', reject);
  });
const settle = () => new Promise((r) => setTimeout(r, 200));

before(async () => {
  h = await startBroker({ origin: ORIGIN, secret: SECRET, entry: 'service.js' });
  fs.writeFileSync(path.join(h.tmp, 'config.json'), JSON.stringify({ autoApprove: [ORIGIN] }));
});
after(async () => h?.stop());

test('with no Chrome connected, sign_in answers no_extension and vault tools still work', async () => {
  assert.equal((await h.call('sign_in', { origin: ORIGIN })).status, 'no_extension');
  assert.equal((await h.call('list_folders', {})).status, 'ok');
});

test('a new connection gets no secret until the person approves it', async () => {
  fs.writeFileSync(h.approveFlag, 'no');
  const c = await connectExt();
  const got = fakeExtension(c, c);
  await settle();
  assert.equal((await h.call('sign_in', { origin: ORIGIN })).status, 'denied');
  assert.deepEqual(got, [], 'the unapproved connection received a message');
  c.destroy();
});

test('once approved, the secret reaches only the extension: not the agent, the log or bw command lines', async () => {
  fs.writeFileSync(h.approveFlag, 'yes');
  const c = await connectExt();
  const got = fakeExtension(c, c);
  await settle();
  const r = await h.call('sign_in', { origin: ORIGIN });
  assert.equal(r.status, 'submitted');
  assert.equal(got.length, 1);
  assert.ok(got[0].includes(SECRET), 'the extension got the password');
  assert.ok(!r.raw.includes(SECRET));
  assert.ok(!fs.readFileSync(h.logFile, 'utf8').includes(SECRET));
  assert.ok(!fs.readFileSync(h.bwLog, 'utf8').includes(SECRET));
  first = c; // left open: the next connection must not inherit its trust
});

test('a second connection starts untrusted, even while the approved one is open', async () => {
  fs.writeFileSync(h.approveFlag, 'no');
  const c = await connectExt();
  const got = fakeExtension(c, c);
  await settle();
  assert.equal((await h.call('sign_in', { origin: ORIGIN })).status, 'denied');
  assert.deepEqual(got, []);
  c.destroy();
  first.destroy();
});

test('the Chrome-started host relays to the service when it is running', async () => {
  fs.writeFileSync(h.approveFlag, 'yes');
  const relay = spawn(process.execPath, [path.join(root, 'packages/broker/src/main.js')], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...process.env, BLINDFILL_SOCKET: h.socket },
  });
  const got = fakeExtension(relay.stdin, relay.stdout);
  await settle();
  const r = await h.call('sign_in', { origin: ORIGIN });
  relay.kill();
  assert.equal(r.status, 'submitted');
  assert.equal(got.length, 1);
});
