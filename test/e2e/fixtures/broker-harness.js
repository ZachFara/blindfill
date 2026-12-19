// Starts the real broker (fed by a held-open stdin instead of Chrome) and the real MCP server, with a fake bw and
// scripted dialogs. For tests of paths that do not touch the extension.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export async function startBroker({ origin, secret, entry = 'main.js' }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blindfill-broker-'));
  const write = (name, body, mode = 0o755) => {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, body, { mode });
    return p;
  };
  const h = {
    tmp,
    logFile: path.join(tmp, 'broker.log'),
    bwLog: path.join(tmp, 'bw.log'),
    store: path.join(tmp, 'store.jsonl'),
    approveFlag: write('approve-flag', 'yes', 0o644),
    credsFile: write('creds', '', 0o600),
    secretFile: write('secret', '', 0o600),
  };
  const socket = path.join(tmp, 'broker.sock');
  const approve = write('approve.sh', `#!/bin/sh\n[ "$(cat '${h.approveFlag}')" = yes ]\n`);
  const master = write('master.sh', '#!/bin/sh\nprintf test-master\n');
  const creds = write('creds.sh', `#!/bin/sh\n[ -s '${h.credsFile}' ] && cat '${h.credsFile}'\n`);
  const secretCmd = write('secret.sh', `#!/bin/sh\n[ -s '${h.secretFile}' ] && cat '${h.secretFile}'\n`);
  h.socket = socket;
  h.extSocket = path.join(tmp, 'ext.sock');
  const broker = spawn(process.execPath, [path.join(root, 'packages/broker/src/', entry)], {
    stdio: ['pipe', 'ignore', 'ignore'],
    env: {
      ...process.env,
      BLINDFILL_SOCKET: socket,
      BLINDFILL_LOG: h.logFile,
      BLINDFILL_ALLOW_LOCALHOST: '1',
      BLINDFILL_BW: path.join(root, 'test/e2e/fixtures/fake-bw.js'),
      BLINDFILL_APPROVE_CMD: approve,
      BLINDFILL_MASTER_CMD: master,
      BLINDFILL_LOGIN_CMD: creds,
      BLINDFILL_SECRET_CMD: secretCmd,
      FAKE_SITE: origin,
      FAKE_SECRET: secret,
      FAKE_BW_LOG: h.bwLog,
      FAKE_BW_STORE: h.store,
    },
  });
  for (let i = 0; i < 100 && !fs.existsSync(socket); i++) await new Promise((r) => setTimeout(r, 100));
  if (!fs.existsSync(socket)) throw new Error('broker socket never appeared');
  const mcp = new Client({ name: 'e2e-agent', version: '0.0.0' });
  await mcp.connect(
    new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'packages/mcp/src/main.js')], env: { ...process.env, BLINDFILL_SOCKET: socket } }),
  );
  h.mcp = mcp;
  h.env = broker.spawnargs && { BLINDFILL_SOCKET: socket };
  h.stored = () => (fs.existsSync(h.store) ? fs.readFileSync(h.store, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  h.call = async (name, args) => {
    const r = await mcp.callTool({ name, arguments: args });
    return { status: r.structuredContent?.status, data: r.structuredContent?.data, raw: JSON.stringify(r) };
  };
  h.stop = async () => {
    await mcp.close();
    broker.kill();
  };
  return h;
}
