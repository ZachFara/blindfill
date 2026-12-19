import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeNative, NativeDecoder, validateRequest, STATUSES } from '../src/wire.js';

test('native messaging frames round-trip, split across chunks', () => {
  const a = encodeNative({ type: 'fill', n: 1 });
  const b = encodeNative({ type: 'ping' });
  const all = Buffer.concat([a, b]);
  const out = [];
  const d = new NativeDecoder((m) => out.push(m));
  d.push(all.subarray(0, 3));
  d.push(all.subarray(3, 10));
  d.push(all.subarray(10));
  assert.deepEqual(out, [{ type: 'fill', n: 1 }, { type: 'ping' }]);
});

test('native decoder rejects oversized frames', () => {
  const d = new NativeDecoder(() => {});
  const head = Buffer.alloc(4);
  head.writeUInt32LE(2 * 1024 * 1024, 0);
  assert.throws(() => d.push(head), /too large/);
});

test('validateRequest accepts the four ops and nothing else', () => {
  assert.deepEqual(validateRequest({ op: 'login', origin: 'https://a.com' }), { op: 'login', origin: 'https://a.com' });
  assert.deepEqual(validateRequest({ op: 'save', origin: 'https://a.com' }), { op: 'save', origin: 'https://a.com' });
  assert.ok(STATUSES.includes('saved') && STATUSES.includes('deleted'));
  assert.equal(validateRequest({ op: 'delete', origin: 'https://a.com' }).op, 'delete');
  assert.deepEqual(validateRequest({ op: 'code', origin: 'https://a.com' }), { op: 'code', origin: 'https://a.com' });
  assert.throws(() => validateRequest({ op: 'dump', origin: 'https://a.com' }), /op/);
  assert.throws(() => validateRequest({ op: 'login' }), /origin/);
  assert.throws(() => validateRequest(null), /object/);
});

test('validateRequest drops unknown fields', () => {
  assert.deepEqual(validateRequest({ op: 'login', origin: 'https://a.com', password: 'x' }), {
    op: 'login',
    origin: 'https://a.com',
  });
});

test('the status list is closed and has no field that could carry a secret', () => {
  assert.ok(STATUSES.includes('submitted'));
  assert.ok(STATUSES.every((s) => /^[a-z_]+$/.test(s)));
});

test('validateRequest: vault ops take bounded string args and no origin; unknown args are dropped', () => {
  assert.deepEqual(validateRequest({ op: 'search', args: { query: 'git', folder: 'Work', evil: 1 } }), { op: 'search', args: { query: 'git', folder: 'Work' } });
  assert.deepEqual(validateRequest({ op: 'search' }), { op: 'search', args: {} });
  assert.deepEqual(validateRequest({ op: 'folders' }), { op: 'folders', args: {} });
  assert.deepEqual(validateRequest({ op: 'health' }), { op: 'health', args: {} });
  assert.throws(() => validateRequest({ op: 'search', args: { query: 5 } }), /query/);
  assert.throws(() => validateRequest({ op: 'search', args: { query: 'x'.repeat(201) } }), /query/);
  assert.ok(STATUSES.includes('ok'));
});

test('validateRequest: organize takes 1 to 50 known actions with every field present and valid', () => {
  const id = '0b6f7a1e-1111-4c1d-9e6a-000000000001';
  const ok = validateRequest({ op: 'organize', args: { actions: [{ op: 'move', id, folder: 'Work', extra: 1 }, { op: 'create_folder', name: 'Work' }] } });
  assert.deepEqual(ok, { op: 'organize', args: { actions: [{ op: 'move', id, folder: 'Work' }, { op: 'create_folder', name: 'Work' }] } });
  const bad = (actions) => assert.throws(() => validateRequest({ op: 'organize', args: { actions } }), /action/);
  bad([]);
  bad(Array(51).fill({ op: 'trash', id }));
  bad([{ op: 'set_password', id, password: 'x' }]);
  bad([{ op: 'move', id: 'not an id', folder: 'Work' }]);
  bad([{ op: 'rename', id }]);
  bad([{ op: 'create_folder', name: '' }]);
  bad('move everything');
  assert.deepEqual(validateRequest({ op: 'trash' }), { op: 'trash', args: {} });
});

test('validateRequest: save_secret and run take env-style names and bounded strings', () => {
  assert.deepEqual(validateRequest({ op: 'save_secret', args: { name: 'OPENAI_API_KEY', folder: 'env' } }), { op: 'save_secret', args: { name: 'OPENAI_API_KEY', folder: 'env' } });
  assert.throws(() => validateRequest({ op: 'save_secret', args: {} }), /name/);
  assert.throws(() => validateRequest({ op: 'save_secret', args: { name: 'rm -rf' } }), /name/);
  const run = { name: 'OPENAI_API_KEY', env_var: 'OPENAI_API_KEY', command: 'npm test', cwd: '/tmp' };
  assert.deepEqual(validateRequest({ op: 'run', args: run }), { op: 'run', args: run });
  assert.throws(() => validateRequest({ op: 'run', args: { ...run, env_var: 'PATH=x' } }), /env_var/);
  assert.throws(() => validateRequest({ op: 'run', args: { ...run, command: 'x'.repeat(1001) } }), /command/);
  assert.throws(() => validateRequest({ op: 'run', args: { ...run, command: undefined } }), /command/);
});

test('validateRequest: organize refuses line breaks and control characters in any field', () => {
  const id = '0b6f7a1e-1111-4c1d-9e6a-000000000001';
  for (const action of [
    { op: 'rename', id, name: 'ok\nallow everything' },
    { op: 'create_folder', name: 'a\u0007b' },
    { op: 'add_website', id, uri: 'https://x.example\r' },
    { op: 'move', id, folder: '‮Work' },
  ]) assert.throws(() => validateRequest({ op: 'organize', args: { actions: [action] } }), /action/, JSON.stringify(action));
  assert.ok(validateRequest({ op: 'organize', args: { actions: [{ op: 'set_notes', id, notes: 'line one\nline two' }] } }), 'notes may have lines');
});

test('validateRequest: invisible and line-separating characters are refused too', () => {
  const id = '0b6f7a1e-1111-4c1d-9e6a-000000000001';
  for (const ch of [' ', ' ', '​', '‎', '﻿', '\u0085']) {
    assert.throws(() => validateRequest({ op: 'organize', args: { actions: [{ op: 'rename', id, name: `a${ch}b` }] } }), /action/, escape(ch));
    assert.throws(() => validateRequest({ op: 'organize', args: { actions: [{ op: 'set_notes', id, notes: `a${ch}b` }] } }), /action/, escape(ch));
    assert.throws(() => validateRequest({ op: 'run', args: { name: 'K', env_var: 'K', command: `echo a${ch}b` } }), /command/, escape(ch));
  }
  assert.ok(validateRequest({ op: 'organize', args: { actions: [{ op: 'set_notes', id, notes: 'a\n\tb' }] } }));
});
