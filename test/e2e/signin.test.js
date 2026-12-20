// End to end: real headless Chrome, the real extension and broker (as Chrome's native host), the real MCP server,
// a fake `bw`, and a local site. The "agent" reads the page through CDP the way browser agents do.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { startSite } from './fixtures/site.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SECRET = `pw-${Math.random().toString(36).slice(2)}-Zq9!`;
const CODE = '204863';
const CHROME = process.env.CHROME_BIN ?? '/usr/bin/google-chrome';

let site, ctx, mcp, tmp, socket, logFile, bwLog, approveFlag;

async function waitFor(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
}

before(async () => {
  site = await startSite();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blindfill-e2e-'));
  const udd = path.join(tmp, 'chrome');
  socket = path.join(tmp, 'state', 'broker.sock');
  logFile = path.join(tmp, 'broker.log');
  bwLog = path.join(tmp, 'bw.log');
  approveFlag = path.join(tmp, 'approve');
  fs.writeFileSync(approveFlag, 'yes');

  const write = (name, body) => {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, body, { mode: 0o755 });
    return p;
  };
  const approve = write('approve.sh', `#!/bin/sh\necho "$1" >> ${tmp}/prompts.log\n[ "$(cat ${approveFlag})" = yes ]\n`);
  const master = write('master.sh', '#!/bin/sh\nprintf test-master\n');
  const host = write(
    'host.sh',
    `#!/bin/sh
export BLINDFILL_SOCKET='${socket}' BLINDFILL_LOG='${logFile}' BLINDFILL_ALLOW_LOCALHOST=1
export BLINDFILL_BW='${root}/test/e2e/fixtures/fake-bw.js' BLINDFILL_APPROVE_CMD='${approve}' BLINDFILL_MASTER_CMD='${master}'
export FAKE_SITE='${site.origin}' FAKE_SECRET='${SECRET}' FAKE_CODE='${CODE}' FAKE_BW_LOG='${bwLog}'
exec '${process.execPath}' '${root}/packages/broker/src/main.js'
`,
  );
  const extId = 'beogefceknkpddagfmflpaflgmphppnc';
  fs.mkdirSync(path.join(udd, 'NativeMessagingHosts'), { recursive: true });
  fs.writeFileSync(
    path.join(udd, 'NativeMessagingHosts', 'com.blindfill.broker.json'),
    JSON.stringify({ name: 'com.blindfill.broker', description: 'blindfill test', path: host, type: 'stdio', allowed_origins: [`chrome-extension://${extId}/`] }),
  );

  const ext = path.join(root, 'extension');
  ctx = await chromium.launchPersistentContext(udd, {
    executablePath: CHROME,
    headless: true,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  await waitFor(() => fs.existsSync(socket));

  mcp = new Client({ name: 'e2e-agent', version: '0.0.0' });
  await mcp.connect(
    new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'packages/mcp/src/main.js')], env: { ...process.env, BLINDFILL_SOCKET: socket } }),
  );
});

after(async () => {
  await mcp?.close();
  await ctx?.close();
  site?.server.close();
});

async function call(tool, origin) {
  const res = await mcp.callTool({ name: tool, arguments: { origin } });
  assert.ok(!JSON.stringify(res).includes(SECRET), 'secret leaked into the MCP result');
  assert.ok(!JSON.stringify(res).includes(CODE), 'code leaked into the MCP result');
  return res.structuredContent.status;
}

// What an agent can see after a tool call: every input value, the page text, and its own JS globals.
async function agentView(page) {
  const read = () =>
    page.evaluate(() => JSON.stringify({ inputs: Array.from(document.querySelectorAll('input')).map((i) => i.value), text: document.body.innerText, leak: window.leak ?? null }));
  // Read at once, as an agent would. If a navigation started by the submit tears the page down mid-read, read the
  // page that replaced it.
  for (let i = 0; i < 3; i++) {
    try {
      return await read();
    } catch (err) {
      if (!/context was destroyed|navigat/i.test(String(err))) throw err;
      await page.waitForLoadState('load');
    }
  }
  throw new Error('page kept navigating');
}

async function openOnly(p) {
  for (const old of ctx.pages()) await old.close();
  const page = await ctx.newPage();
  await page.goto(`${site.origin}${p}`);
  return page;
}

test('mcp lists exactly the expected tools', async () => {
  const { tools } = await mcp.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'delete_login', 'fill_code', 'list_folders', 'list_trash', 'organize', 'run_with_secret',
    'save_login', 'save_secret', 'search_vault', 'sign_in', 'vault_health',
  ]);
});

test('denied approval: nothing reaches the page or the site', async () => {
  fs.writeFileSync(approveFlag, 'no');
  try {
    const page = await openOnly('/classic');
    assert.equal(await call('sign_in', site.origin), 'denied');
    assert.equal(site.received.length, 0);
    assert.ok(!(await agentView(page)).includes(SECRET));
  } finally {
    fs.writeFileSync(approveFlag, 'yes');
  }
});

test('classic form: submitted, the site got the password, the agent sees none of it', async () => {
  const page = await openOnly('/classic');
  const before = site.received.length;
  assert.equal(await call('sign_in', site.origin), 'submitted');
  await waitFor(() => site.received.length > before);
  assert.equal(new URLSearchParams(site.received.at(-1).body).get('pw'), SECRET);
  await page.waitForLoadState();
  assert.ok(!(await agentView(page)).includes(SECRET));
});

test('slow server: an agent polling the page during the whole sign-in never sees the password', async () => {
  const page = await openOnly('/slow');
  const before = site.received.length;
  const cdp = await ctx.newCDPSession(page);
  let settled = false;
  const pending = call('sign_in', site.origin).finally(() => (settled = true));
  const views = [];
  let readsAfterFill = 0;
  // Raw CDP Runtime.evaluate, the way agent browser tools read a page, as fast as it will go.
  while (!settled) {
    try {
      const { result } = await cdp.send('Runtime.evaluate', {
        expression: `JSON.stringify({ url: location.pathname, inputs: Array.from(document.querySelectorAll('input')).map((i) => i.value) })`,
        returnByValue: true,
      });
      if (typeof result.value === 'string') {
        views.push(result.value);
        const v = JSON.parse(result.value);
        if (v.url === '/slow' && v.inputs.includes('zach@example.com')) readsAfterFill++; // filled, not yet navigated
      }
    } catch {
      // the page is being replaced; keep polling until the call settles
    }
  }
  assert.equal(await pending, 'submitted');
  assert.ok(views.length > 5, `only ${views.length} reads`);
  assert.ok(readsAfterFill > 0, 'never read the login page between the fill and the navigation');
  assert.ok(!views.some((v) => v.includes(SECRET)), 'agent saw the password');
  assert.equal(new URLSearchParams(site.received.at(-1).body).get('pw'), SECRET);
});

test('script-handled form: the handler got the password, the field is empty afterwards', async () => {
  const page = await openOnly('/js');
  const before = site.received.length;
  assert.equal(await call('sign_in', site.origin), 'submitted');
  await waitFor(() => site.received.length > before);
  assert.equal(JSON.parse(site.received.at(-1).body).pw, SECRET);
  const view = await agentView(page);
  assert.ok(!view.includes(SECRET), view);
  assert.ok(view.includes('zach@example.com'), 'username stays, it is not a secret');
});

test('two-step login: username first, then password on the next page with no second prompt', async () => {
  const prompts = () => (fs.existsSync(`${tmp}/prompts.log`) ? fs.readFileSync(`${tmp}/prompts.log`, 'utf8').trim().split('\n').length : 0);
  const page = await openOnly('/twostep');
  assert.equal(await call('sign_in', site.origin), 'username_only');
  await page.waitForSelector('input[type=password]');
  const n = prompts();
  const before = site.received.length;
  assert.equal(await call('sign_in', site.origin), 'submitted');
  await waitFor(() => site.received.length > before);
  assert.equal(prompts(), n, 'grant should cover the second step');
  assert.ok(!(await agentView(page)).includes(SECRET));
});

test('one-time code: filled and submitted, never shown to the agent', async () => {
  const page = await openOnly('/otp');
  const before = site.received.length;
  assert.equal(await call('fill_code', site.origin), 'submitted');
  await waitFor(() => site.received.length > before);
  assert.equal(new URLSearchParams(site.received.at(-1).body).get('code'), CODE);
  assert.ok(!(await agentView(page)).includes(CODE));
});

test('a page that hooked the value getter is refused and nothing is filled', async () => {
  const page = await openOnly('/spy');
  assert.equal(await call('sign_in', site.origin), 'tampered');
  const view = await agentView(page);
  assert.ok(!view.includes(SECRET), view);
});

test('no tab on the origin: no_tab', async () => {
  for (const old of ctx.pages()) await old.close();
  await ctx.newPage();
  assert.equal(await call('sign_in', site.origin), 'no_tab');
});

test('a lookalike origin for the same server gets no_match (item saved for 127.0.0.1 only)', async () => {
  const alias = site.origin.replace('127.0.0.1', 'localhost');
  const page = await openOnly('/classic');
  await page.goto(`${alias}/classic`);
  assert.equal(await call('sign_in', alias), 'no_match');
});

test('nothing secret in the broker log or on the bw command lines', () => {
  const log = fs.readFileSync(logFile, 'utf8');
  assert.ok(!log.includes(SECRET) && !log.includes(CODE) && !log.includes('test-master'));
  const bw = fs.readFileSync(bwLog, 'utf8');
  assert.ok(!bw.includes('FAKE-SESSION-KEY') && !bw.includes('test-master'), 'session key or master on a command line');
});

test('known limit: a listener planted before the fill sees the password (documented, not fixed)', async () => {
  const page = await openOnly('/classic');
  await page.evaluate(() => document.addEventListener('input', (e) => (window.leak = e.target.value), true));
  assert.equal(await call('sign_in', site.origin), 'submitted');
  // Navigation wipes window.leak on this page; the point is the listener ran with the value in hand.
  // Check it on a page that does not navigate:
  const js = await openOnly('/js');
  await js.evaluate(() => document.addEventListener('input', (e) => (window.leak = e.target.value), true));
  assert.equal(await call('sign_in', site.origin), 'submitted');
  assert.equal(await js.evaluate(() => window.leak), SECRET);
});
