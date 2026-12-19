import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../src/main.js', import.meta.url));

function initialize() {
  return new Promise((resolve, reject) => {
    const srv = spawn(process.execPath, [MAIN], { stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    srv.stdout.on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      srv.kill();
      resolve(JSON.parse(buf.slice(0, nl)).result);
    });
    srv.on('error', reject);
    srv.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } })}\n`);
  });
}

test('the server tells agents how to sign in: one tab, sign_in, check the page, hand 2FA and denials to the person', async () => {
  const { instructions } = await initialize();
  assert.equal(typeof instructions, 'string');
  for (const word of ['sign_in', 'fill_code', 'save_login', 'delete_login', 'one tab', 'denied', 'passkey', 'never ask']) assert.match(instructions, new RegExp(word, 'i'), word);
});
