import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vaultHealth } from '../src/health.js';

const NOW = Date.parse('2026-12-01T00:00:00Z');
const RECENT = '2026-11-01T00:00:00.000Z';
const STRONG = 'Correct-Horse-9-Battery';

let n = 0;
function login({ password = STRONG, username = 'me@example.com', uris = ['https://example.com/login'], ...rest } = {}) {
  n += 1;
  return {
    id: rest.id ?? `id-${n}`,
    name: `item ${n}`,
    type: 1,
    revisionDate: rest.revisionDate ?? RECENT,
    deletedDate: rest.deletedDate ?? null,
    reprompt: 0,
    login: {
      username,
      password,
      totp: null,
      uris: uris.map((uri) => ({ uri, match: null })),
      passwordRevisionDate: rest.passwordRevisionDate ?? null,
      fido2Credentials: [],
    },
  };
}

const empty = { weak: [], reused: [], old: [], missing_website: [], missing_username: [], duplicates: [] };

test('a healthy vault reports nothing', () => {
  assert.deepEqual(vaultHealth([login({ id: 'a' })], { now: NOW }), empty);
  assert.deepEqual(vaultHealth([], { now: NOW }), empty);
});

test('weak: short, or a single character class; no password is skipped', () => {
  const items = [
    login({ id: 'short', password: 'Ab1!xyz', uris: ['a.com'] }),
    login({ id: 'lower', password: 'abcdefghijklmnop', uris: ['b.com'] }),
    login({ id: 'digits', password: '1234567890123456', uris: ['c.com'] }),
    login({ id: 'two-classes', password: 'abcdefghijklmn12', uris: ['d.com'] }),
    login({ id: 'none', password: null, uris: ['e.com'] }),
    login({ id: 'blank', password: '', uris: ['f.com'] }),
  ];
  assert.deepEqual(vaultHealth(items, { now: NOW }).weak, ['short', 'lower', 'digits']);
});

test('reused: groups of ids sharing a password, in order of first appearance', () => {
  const items = [
    login({ id: 'a', password: 'Shared-Pass-One-1', uris: ['a.com'] }),
    login({ id: 'b', password: 'Unique-Pass-Two-2', uris: ['b.com'] }),
    login({ id: 'c', password: 'Shared-Pass-Three-3', uris: ['c.com'] }),
    login({ id: 'd', password: 'Shared-Pass-One-1', uris: ['d.com'] }),
    login({ id: 'e', password: 'Shared-Pass-Three-3', uris: ['e.com'] }),
    login({ id: 'f', password: 'Shared-Pass-One-1', uris: ['f.com'] }),
    login({ id: 'g', password: null, uris: ['g.com'] }),
    login({ id: 'h', password: null, uris: ['h.com'] }),
  ];
  assert.deepEqual(vaultHealth(items, { now: NOW }).reused, [['a', 'd', 'f'], ['c', 'e']]);
});

test('old: passwordRevisionDate wins over revisionDate; no password is skipped', () => {
  const items = [
    login({ id: 'old-rev', revisionDate: '2025-01-01T00:00:00Z', uris: ['a.com'], password: 'Pass-Word-Aa-11' }),
    login({ id: 'old-pw', revisionDate: RECENT, passwordRevisionDate: '2024-06-01T00:00:00Z', uris: ['b.com'], password: 'Pass-Word-Bb-22' }),
    login({ id: 'new-pw', revisionDate: '2020-01-01T00:00:00Z', passwordRevisionDate: RECENT, uris: ['c.com'], password: 'Pass-Word-Cc-33' }),
    login({ id: 'no-pw', revisionDate: '2020-01-01T00:00:00Z', password: null, uris: ['d.com'] }),
    login({ id: 'edge', revisionDate: new Date(NOW - 365 * 86400000).toISOString(), uris: ['e.com'], password: 'Pass-Word-Ee-55' }),
  ];
  assert.deepEqual(vaultHealth(items, { now: NOW }).old, ['old-rev', 'old-pw']);
});

test('missing_website and missing_username', () => {
  const items = [
    login({ id: 'no-uris', uris: [], username: 'a' }),
    login({ id: 'blank-uri', uris: ['', '  '], username: 'b' }),
    login({ id: 'ok', uris: ['', 'x.com'], username: 'c' }),
    login({ id: 'no-user', username: null, uris: ['y.com'] }),
    login({ id: 'blank-user', username: '', uris: ['z.com'] }),
  ];
  const nulls = { ...login({ id: 'null-uris', username: 'd' }), login: { username: 'd', password: 'Pass-Word-Zz-99', uris: null } };
  const r = vaultHealth([...items, nulls], { now: NOW });
  assert.deepEqual(r.missing_website, ['no-uris', 'blank-uri', 'null-uris']);
  assert.deepEqual(r.missing_username, ['no-user', 'blank-user']);
});

test('duplicates: same lowercased hostname and username, scheme-less uri means https', () => {
  const items = [
    login({ id: 'a', username: 'me', uris: ['https://GitHub.com/login', 'https://gitlab.com'], password: 'Pass-Word-Aa-11' }),
    login({ id: 'b', username: 'me', uris: ['github.com:8443'], password: 'Pass-Word-Bb-22' }),
    login({ id: 'c', username: 'other', uris: ['https://github.com'], password: 'Pass-Word-Cc-33' }),
    login({ id: 'd', username: 'me', uris: ['http://gitlab.com/x', 'https://github.com/again'], password: 'Pass-Word-Dd-44' }),
    login({ id: 'e', username: 'me', uris: ['https://gitlab.com', 'https://github.com'], password: 'Pass-Word-Ee-55' }),
    login({ id: 'f', username: 'me', uris: ['not a url %%%'], password: 'Pass-Word-Ff-66' }),
  ];
  // groups come out in order of first appearance (github.com via a, then gitlab.com via a); c differs by username, f has no host
  assert.deepEqual(vaultHealth(items, { now: NOW }).duplicates, [['a', 'b', 'd', 'e'], ['a', 'd', 'e']]);
});

test('an identical group found under two hostnames is listed once', () => {
  const items = [
    login({ id: 'a', username: 'me', uris: ['https://one.com', 'https://two.com'], password: 'Pass-Word-Aa-11' }),
    login({ id: 'b', username: 'me', uris: ['https://two.com', 'one.com'], password: 'Pass-Word-Bb-22' }),
  ];
  assert.deepEqual(vaultHealth(items, { now: NOW }).duplicates, [['a', 'b']]);
});

test('deleted items and non-login items are ignored', () => {
  const items = [
    login({ id: 'live', password: 'Same-Pass-Word-1', uris: ['a.com'] }),
    login({ id: 'gone', password: 'Same-Pass-Word-1', uris: ['a.com'], deletedDate: RECENT }),
    { id: 'note', name: 'note', type: 2, revisionDate: '2000-01-01T00:00:00Z', deletedDate: null, notes: 'x', secureNote: { type: 0 } },
    { id: 'card', name: 'card', type: 3, revisionDate: '2000-01-01T00:00:00Z', deletedDate: null, card: {} },
    { ...login({ id: 'weird', password: 'short' }), type: 2 },
  ];
  assert.deepEqual(vaultHealth(items, { now: NOW }), empty);
});

test('the report holds ids only: no password, username or item name', () => {
  const SECRET = 'S3CRET-xyz';
  const items = [
    login({ id: 'a', password: SECRET, username: 'alice-USERNAME', uris: ['dup.com'], revisionDate: '2020-01-01T00:00:00Z' }),
    login({ id: 'b', password: SECRET, username: 'alice-USERNAME', uris: ['dup.com'], revisionDate: '2020-01-01T00:00:00Z' }),
    login({ id: 'c', password: SECRET, username: '', uris: [] }),
  ].map((it, i) => ({ ...it, name: `NAME-${i}` }));
  const r = vaultHealth(items, { now: NOW });
  // every category fires, so the check covers every output path
  for (const key of Object.keys(empty)) assert.ok(r[key].length > 0, `${key} should be non-empty`);
  const out = JSON.stringify(r);
  assert.ok(!out.includes(SECRET));
  assert.ok(!out.includes('alice-USERNAME'));
  assert.ok(!out.includes('NAME-'));
  for (const v of Object.values(r)) for (const x of v.flat()) assert.ok(['a', 'b', 'c'].includes(x));
});
