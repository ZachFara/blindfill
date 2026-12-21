import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicView, isPrivate } from '../src/view.js';

const S = 'S3CRET';
const folders = { f1: 'Banking' };
const login = {
  id: 'a1',
  type: 1,
  name: 'GitHub',
  folderId: 'f1',
  notes: 'recovery hint: ask Sam',
  revisionDate: '2026-12-01T00:00:00Z',
  reprompt: 0,
  fields: [
    { name: 'team', value: 'core', type: 0 },
    { name: 'pin', value: `${S}-hidden-field`, type: 1 },
  ],
  passwordHistory: [{ password: `${S}-old`, lastUsedDate: '2026-01-01' }],
  login: {
    username: 'zach@example.com',
    password: `${S}-pw`,
    totp: `otpauth://totp/x?secret=${S}TOTP`,
    uris: [{ uri: 'https://github.com', match: null }],
    fido2Credentials: [{ keyValue: `${S}-passkey` }],
  },
};

test('a normal login shows name, folder, websites, username, notes, text fields and flags, and no secret', () => {
  const v = publicView(login, folders);
  assert.deepEqual(v, {
    id: 'a1',
    type: 'login',
    name: 'GitHub',
    folder: 'Banking',
    websites: ['https://github.com'],
    private: false,
    username: 'zach@example.com',
    notes: 'recovery hint: ask Sam',
    fields: [{ name: 'team', value: 'core' }],
    has_password: true,
    has_totp: true,
    passkeys: 1,
    revised: '2026-12-01T00:00:00Z',
  });
  assert.ok(!JSON.stringify(v).includes(S));
});

test('a private login (re-prompt ticked) shows only name, folder and websites', () => {
  const v = publicView({ ...login, reprompt: 1 }, folders);
  assert.equal(isPrivate({ reprompt: 1 }), true);
  assert.deepEqual(v, { id: 'a1', type: 'login', name: 'GitHub', folder: 'Banking', websites: ['https://github.com'], private: true });
});

test('cards, identities and ssh keys never show their details', () => {
  const card = { id: 'c', type: 3, name: 'Visa', notes: 'n', card: { number: `${S}4111`, code: `${S}123` } };
  const ident = { id: 'i', type: 4, name: 'Me', identity: { ssn: `${S}-ssn`, passportNumber: `${S}-pp` } };
  const ssh = { id: 's', type: 5, name: 'key', sshKey: { privateKey: `${S}-priv` } };
  for (const it of [card, ident, ssh]) assert.ok(!JSON.stringify(publicView(it, {})).includes(S), it.name);
  assert.equal(publicView(card, {}).type, 'card');
  assert.equal(publicView(card, {}).notes, 'n');
});

test('malformed items do not throw and leak nothing', () => {
  for (const it of [{}, { type: 1 }, { type: 1, login: null, fields: null, notes: null }]) {
    assert.doesNotThrow(() => publicView(it, {}));
  }
});

test('an item in a folder named Private (any case) is private', () => {
  const it = { id: 'b', type: 1, name: 'Chase', folderId: 'fp', notes: 'pin', login: { username: 'z', uris: [] } };
  assert.equal(isPrivate(it, { fp: 'private' }), true);
  assert.equal(isPrivate(it, { fp: 'Banking' }), false);
  assert.deepEqual(publicView(it, { fp: 'Private' }), { id: 'b', type: 'login', name: 'Chase', folder: 'Private', websites: [], private: true });
});
