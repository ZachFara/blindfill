// End to end for save_login: the real MCP server and broker processes, a fake `bw` and scripted dialogs.
// No Chrome: the extension is not on the save path, so the broker's stdin (Chrome's side) is just held open.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://127.0.0.1:4567';
const OLD = `old-${Math.random().toString(36).slice(2)}`;
const NEW = `new-${Math.random().toString(36).slice(2)}-Zq9!`;

let tmp, broker, mcp, logFile, bwLog, store, approveFlag, credsFile;

const write = (name, body, mode = 0o755) => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, body, { mode });
  return p;
};
const stored = () => (fs.existsSync(store) ? fs.readFileSync(store, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

async function call(origin, name = 'save_login') {
  const r = await mcp.callTool({ name, arguments: { origin } });
  return { status: r.structuredContent?.status, raw: JSON.stringify(r) };
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blindfill-save-'));
  const socket = path.join(tmp, 'broker.sock');
  logFile = path.join(tmp, 'broker.log');
  bwLog = path.join(tmp, 'bw.log');
  store = path.join(tmp, 'store.jsonl');
  approveFlag = write('approve-flag', 'yes', 0o644);
  credsFile = write('creds', '', 0o600);
  const approve = write('approve.sh', `#!/bin/sh\n[ "$(cat '${approveFlag}')" = yes ]\n`);
  const master = write('master.sh', '#!/bin/sh\nprintf test-master\n');
  const creds = write('creds.sh', `#!/bin/sh\n[ -s '${credsFile}' ] && cat '${credsFile}'\n`);
  broker = spawn(process.execPath, [path.join(root, 'packages/broker/src/main.js')], {
    stdio: ['pipe', 'ignore', 'ignore'],
    env: {
      ...process.env,
      BLINDFILL_SOCKET: socket,
      BLINDFILL_LOG: logFile,
      BLINDFILL_ALLOW_LOCALHOST: '1',
      BLINDFILL_BW: path.join(root, 'test/e2e/fixtures/fake-bw.js'),
      BLINDFILL_APPROVE_CMD: approve,
      BLINDFILL_MASTER_CMD: master,
      BLINDFILL_LOGIN_CMD: creds,
      FAKE_SITE: ORIGIN,
      FAKE_SECRET: OLD,
      FAKE_BW_LOG: bwLog,
      FAKE_BW_STORE: store,
    },
  });
  for (let i = 0; i < 100 && !fs.existsSync(socket); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(fs.existsSync(socket), 'broker socket never appeared');
  mcp = new Client({ name: 'e2e-agent', version: '0.0.0' });
  await mcp.connect(
    new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'packages/mcp/src/main.js')], env: { ...process.env, BLINDFILL_SOCKET: socket } }),
  );
});

after(async () => {
  await mcp?.close();
  broker?.kill();
});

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
