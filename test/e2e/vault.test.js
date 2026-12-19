// End to end for the vault tools (search, folders): real MCP and broker processes, a fake bw seeded with secrets in
// every secret field and a private login. Nothing secret or private may reach the agent.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBroker } from './fixtures/broker-harness.js';

const ORIGIN = 'http://127.0.0.1:4567';
const SECRET = `sec-${Math.random().toString(36).slice(2)}`;
let h;

before(async () => {
  h = await startBroker({ origin: ORIGIN, secret: SECRET });
});
after(async () => h?.stop());

test('search_vault returns every item through the public view and nothing secret or private', async () => {
  const r = await h.call('search_vault', {});
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.data.map((v) => v.name), ['test site', 'private bank', 'visa']);
  const site = r.data[0];
  assert.equal(site.username, 'zach@example.com');
  assert.equal(site.folder, 'Banking');
  assert.equal(site.notes, 'plain note');
  assert.equal(site.has_totp, true);
  assert.deepEqual(r.data[1], { id: '0b6f7a1e-2222-4c1d-9e6a-000000000002', type: 'login', name: 'private bank', folder: 'Banking', websites: ['https://bank.example'], private: true });
  for (const leak of [SECRET, 'PRIVATE-USER', 'PRIVATE-NOTE', 'ABC']) assert.ok(!r.raw.includes(leak), `${leak.slice(0, 7)} reached the agent`);
});

test('search_vault filters by text and by folder name', async () => {
  assert.deepEqual((await h.call('search_vault', { query: 'visa' })).data.map((v) => v.name), ['visa']);
  assert.deepEqual((await h.call('search_vault', { folder: 'Banking' })).data.map((v) => v.name), ['test site', 'private bank']);
  assert.equal((await h.call('search_vault', { folder: 'Nope' })).status, 'no_match');
});

test('list_folders returns folder names and ids', async () => {
  const r = await h.call('list_folders', {});
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.data, [{ id: 'f-bank', name: 'Banking' }]);
});

test('vault_health answers by name and never with a password', async () => {
  const r = await h.call('vault_health', {});
  assert.equal(r.status, 'ok');
  assert.deepEqual(Object.keys(r.data).sort(), ['duplicates', 'missing_username', 'missing_website', 'old', 'reused', 'weak']);
  assert.ok(!r.raw.includes(SECRET));
});
