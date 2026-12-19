import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Broker } from '../src/broker.js';

const SECRET = 'hunter2-SECRET-9f3a';
const CODE = '481516';

function item(id, username, uri, totp = null) {
  return { id, name: `item ${id}`, type: 1, login: { username, password: SECRET, totp, uris: [{ uri, match: null }] } };
}

function setup({ items = [item('1', 'zach@example.com', 'https://github.com', 'otpauth://x')], approve = true, pick = 0, fillStatus = 'submitted', staleSessions = 0, creds = { username: 'zach@example.com', password: 'n3w-SECRET' }, autoApprove = () => false } = {}) {
  const calls = { approve: [], choose: [], fills: [], unlock: 0, list: 0, saved: [], asked: 0 };
  let unlocked = false;
  const vault = {
    isUnlocked: () => unlocked,
    unlock: async () => {
      calls.unlock++;
      unlocked = true;
    },
    lock: () => {
      unlocked = false;
    },
    list: async () => {
      calls.list++;
      if (staleSessions-- > 0) throw Object.assign(new Error('bw failed'), { code: 'bw_exit_1' });
      return structuredClone(items);
    },
    listAll: async ({ folderId } = {}) => structuredClone(items).filter((it) => !folderId || it.folderId === folderId),
    folders: async () => [{ id: 'f1', name: 'Banking' }],
    totp: async () => CODE,
    create: async (item) => calls.saved.push({ op: 'create', item }),
    edit: async (id, item) => calls.saved.push({ op: 'edit', id, item }),
    trash: async (id) => calls.saved.push({ op: 'trash', id }),
  };
  const ui = {
    approve: async (text) => {
      calls.approve.push(text);
      return approve;
    },
    choose: async (opts) => {
      calls.choose.push(opts);
      return pick;
    },
    askLogin: async () => {
      calls.asked++;
      return creds;
    },
  };
  const extension = {
    fill: async (msg) => {
      calls.fills.push(msg);
      return { status: fillStatus };
    },
  };
  const broker = new Broker({ vault, ui, extension, now: () => 1000, autoApprove });
  return { broker, calls };
}

test('login fills with the matching item and answers with a status only', async () => {
  const { broker, calls } = setup();
  const res = await broker.handle({ op: 'login', origin: 'https://github.com' });
  assert.deepEqual(res, { status: 'submitted' });
  assert.equal(calls.fills.length, 1);
  assert.equal(calls.fills[0].password, SECRET);
  assert.equal(calls.fills[0].origin, 'https://github.com');
  assert.match(calls.approve[0], /github\.com/);
  assert.match(calls.approve[0], /zach@example\.com/);
});

test('the reply never contains the secret, whatever the extension sends back', async () => {
  const { broker } = setup({ fillStatus: `oops ${SECRET}` });
  const res = await broker.handle({ op: 'login', origin: 'https://github.com' });
  assert.deepEqual(res, { status: 'error' });
  assert.ok(!JSON.stringify(res).includes(SECRET));
});

test('denied approval never reaches the extension', async () => {
  const { broker, calls } = setup({ approve: false });
  assert.deepEqual(await broker.handle({ op: 'login', origin: 'https://github.com' }), { status: 'denied' });
  assert.equal(calls.fills.length, 0);
});

test('a lookalike origin gets no_match and no prompt', async () => {
  const { broker, calls } = setup();
  assert.deepEqual(await broker.handle({ op: 'login', origin: 'https://github.com.evil.io' }), { status: 'no_match' });
  assert.equal(calls.approve.length, 0);
});

test('http origins are refused before the vault is touched', async () => {
  const { broker, calls } = setup();
  assert.deepEqual(await broker.handle({ op: 'login', origin: 'http://github.com' }), { status: 'error' });
  assert.equal(calls.unlock, 0);
});

test('several accounts ask the user to choose, and the choice is what fills', async () => {
  const items = [item('1', 'a@x.com', 'https://github.com'), item('2', 'b@x.com', 'https://github.com')];
  const { broker, calls } = setup({ items, pick: 1 });
  await broker.handle({ op: 'login', origin: 'https://github.com' });
  assert.deepEqual(calls.choose[0], ['a@x.com', 'b@x.com']);
  assert.equal(calls.fills[0].username, 'b@x.com');
});

test('a cancelled choice is denied', async () => {
  const items = [item('1', 'a@x.com', 'https://github.com'), item('2', 'b@x.com', 'https://github.com')];
  const { broker, calls } = setup({ items, pick: -1 });
  assert.deepEqual(await broker.handle({ op: 'login', origin: 'https://github.com' }), { status: 'denied' });
  assert.equal(calls.fills.length, 0);
});

test('a code right after a login reuses the grant and does not prompt again', async () => {
  const { broker, calls } = setup();
  await broker.handle({ op: 'login', origin: 'https://github.com' });
  const res = await broker.handle({ op: 'code', origin: 'https://github.com' });
  assert.deepEqual(res, { status: 'submitted' });
  assert.equal(calls.approve.length, 1);
  assert.equal(calls.fills[1].kind, 'code');
  assert.equal(calls.fills[1].code, CODE);
});

test('a code with no grant prompts first', async () => {
  const { broker, calls } = setup();
  await broker.handle({ op: 'code', origin: 'https://github.com' });
  assert.equal(calls.approve.length, 1);
});

test('a code for an item without totp is no_code', async () => {
  const { broker } = setup({ items: [item('1', 'a@x.com', 'https://github.com', null)] });
  assert.deepEqual(await broker.handle({ op: 'code', origin: 'https://github.com' }), { status: 'no_code' });
});

test('a second request while one runs is busy', async () => {
  const { broker } = setup();
  const first = broker.handle({ op: 'login', origin: 'https://github.com' });
  assert.deepEqual(await broker.handle({ op: 'login', origin: 'https://github.com' }), { status: 'busy' });
  await first;
});

test('the vault is unlocked once and kept', async () => {
  const { broker, calls } = setup();
  await broker.handle({ op: 'login', origin: 'https://github.com' });
  await broker.handle({ op: 'login', origin: 'https://github.com' });
  assert.equal(calls.unlock, 1);
});

test('an auto-approved origin fills with no prompt', async () => {
  const { broker, calls } = setup();
  broker.autoApprove = (origin) => origin === 'https://github.com';
  assert.deepEqual(await broker.handle({ op: 'login', origin: 'https://github.com' }), { status: 'submitted' });
  assert.equal(calls.approve.length, 0);
  assert.equal(calls.fills.length, 1);
});

test('an origin not on the list still prompts', async () => {
  const { broker, calls } = setup({ items: [item('1', 'a@x.com', 'https://mail.example.com')] });
  broker.autoApprove = (origin) => origin === 'https://github.com';
  await broker.handle({ op: 'login', origin: 'https://mail.example.com' });
  assert.equal(calls.approve.length, 1);
});

test('auto-approve does not loosen matching: a lookalike is still no_match', async () => {
  const { broker, calls } = setup();
  broker.autoApprove = () => true;
  assert.deepEqual(await broker.handle({ op: 'login', origin: 'https://github.com.evil.io' }), { status: 'no_match' });
  assert.equal(calls.fills.length, 0);
});

test('a stale bw session is dropped and the vault unlocked again, so no Chrome restart is needed', async () => {
  const { broker, calls } = setup({ staleSessions: 1 });
  const first = await broker.handle({ op: 'login', origin: 'https://github.com' });
  assert.deepEqual(first, { status: 'submitted' });
  assert.equal(calls.unlock, 2);
  assert.equal(calls.list, 2);
});

test('save always asks for approval, even on an auto-approved site, and answers only "saved"', async () => {
  const { broker, calls } = setup({ items: [], autoApprove: () => true });
  const res = await broker.handle({ op: 'save', origin: 'https://example.com' });
  assert.deepEqual(res, { status: 'saved' });
  assert.equal(calls.approve.length, 1);
  assert.match(calls.approve[0], /save.*example\.com/);
  assert.equal(calls.saved[0].op, 'create');
  assert.equal(calls.saved[0].item.login.password, 'n3w-SECRET');
  assert.deepEqual(calls.saved[0].item.login.uris, [{ uri: 'https://example.com', match: null }]);
  assert.equal(calls.fills.length, 0);
});

test('save updates the item with the same username and keeps the old password in its history', async () => {
  const { broker, calls } = setup();
  assert.deepEqual(await broker.handle({ op: 'save', origin: 'https://github.com' }), { status: 'saved' });
  assert.equal(calls.saved[0].op, 'edit');
  assert.equal(calls.saved[0].id, '1');
  assert.equal(calls.saved[0].item.login.password, 'n3w-SECRET');
  assert.equal(calls.saved[0].item.passwordHistory[0].password, SECRET);
});

test('save is denied without asking for the login when approval is refused, and when the dialog is cancelled', async () => {
  const refused = setup({ approve: false });
  assert.deepEqual(await refused.broker.handle({ op: 'save', origin: 'https://github.com' }), { status: 'denied' });
  assert.equal(refused.calls.asked, 0);
  const cancelled = setup({ creds: null });
  assert.deepEqual(await cancelled.broker.handle({ op: 'save', origin: 'https://github.com' }), { status: 'denied' });
  assert.equal(cancelled.calls.saved.length + refused.calls.saved.length, 0);
});

test('after a save the next sign-in looks the login up again instead of reusing the grant', async () => {
  const { broker, calls } = setup();
  await broker.handle({ op: 'login', origin: 'https://github.com' });
  await broker.handle({ op: 'save', origin: 'https://github.com' });
  await broker.handle({ op: 'login', origin: 'https://github.com' });
  assert.equal(calls.approve.filter((t) => /sign in/.test(t)).length, 2);
});

test('save never updates a login saved for another host: a subdomain gets its own item', async () => {
  const { broker, calls } = setup({ items: [item('1', 'zach@example.com', 'google.com')] });
  assert.deepEqual(await broker.handle({ op: 'save', origin: 'https://accounts.google.com' }), { status: 'saved' });
  assert.equal(calls.saved[0].op, 'create');
  assert.deepEqual(calls.saved[0].item.login.uris, [{ uri: 'https://accounts.google.com', match: null }]);
});

test('delete moves the exact-host login to the trash after approval naming it, even on an auto-approved site', async () => {
  const { broker, calls } = setup({ autoApprove: () => true });
  assert.deepEqual(await broker.handle({ op: 'delete', origin: 'https://github.com' }), { status: 'deleted' });
  assert.deepEqual(calls.saved, [{ op: 'trash', id: '1' }]);
  assert.equal(calls.approve.length, 1);
  assert.match(calls.approve[0], /trash.*github\.com.*zach@example\.com/);
});

test('delete refused: nothing moves; a subdomain never deletes the parent site login', async () => {
  const refused = setup({ approve: false });
  assert.deepEqual(await refused.broker.handle({ op: 'delete', origin: 'https://github.com' }), { status: 'denied' });
  const sub = setup({ items: [item('1', 'zach@example.com', 'google.com')] });
  assert.deepEqual(await sub.broker.handle({ op: 'delete', origin: 'https://accounts.google.com' }), { status: 'no_match' });
  assert.equal(refused.calls.saved.length + sub.calls.saved.length, 0);
});

test('search answers ok with public views only, and filters by folder name', async () => {
  const priv = { ...item('2', 'secret@example.com', 'https://bank.example'), reprompt: 1, folderId: 'f1' };
  const { broker } = setup({ items: [item('1', 'zach@example.com', 'https://github.com'), priv] });
  const all = await broker.handle({ op: 'search', args: {} });
  assert.equal(all.status, 'ok');
  assert.deepEqual(all.data.map((v) => v.id), ['1', '2']);
  assert.ok(!JSON.stringify(all).includes(SECRET) && !JSON.stringify(all).includes('secret@example.com'));
  const banking = await broker.handle({ op: 'search', args: { folder: 'Banking' } });
  assert.deepEqual(banking.data.map((v) => v.id), ['2']);
  assert.equal(banking.data[0].folder, 'Banking');
});

test('a sign-in status never carries data', async () => {
  const { broker } = setup();
  assert.deepEqual(Object.keys(await broker.handle({ op: 'login', origin: 'https://github.com' })), ['status']);
});

test('health reports problems by id and name only', async () => {
  const twin = item('2', 'zach@example.com', 'https://github.com');
  const { broker } = setup({ items: [item('1', 'zach@example.com', 'https://github.com'), twin] });
  const r = await broker.handle({ op: 'health', args: {} });
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.data.reused, [[{ id: '1', name: 'item 1' }, { id: '2', name: 'item 2' }]]);
  assert.deepEqual(r.data.duplicates, [[{ id: '1', name: 'item 1' }, { id: '2', name: 'item 2' }]]);
  assert.ok(!JSON.stringify(r).includes(SECRET));
});

test('search matches only what the agent may see: a private username or card number never finds an item', async () => {
  const priv = { ...item('2', 'hidden@example.com', 'https://bank.example'), reprompt: 1 };
  const card = { id: '3', type: 3, name: 'visa', card: { number: '4111222233334444' } };
  const { broker } = setup({ items: [item('1', 'zach@example.com', 'https://github.com'), priv, card] });
  const ids = async (query) => (await broker.handle({ op: 'search', args: { query } })).data.map((v) => v.id);
  assert.deepEqual(await ids('hidden@'), []);
  assert.deepEqual(await ids('4444'), []);
  assert.deepEqual(await ids(SECRET), []);
  assert.deepEqual(await ids('ZACH@'), ['1']);
  assert.deepEqual(await ids('bank.example'), ['2']);
});

test('health leaves private items out entirely', async () => {
  const priv = { ...item('2', 'zach@example.com', 'https://github.com'), reprompt: 1 };
  const { broker } = setup({ items: [item('1', 'zach@example.com', 'https://github.com'), priv] });
  const r = await broker.handle({ op: 'health', args: {} });
  assert.ok(!JSON.stringify(r.data).includes('"2"'), 'private item reported');
});

test('tick locks the vault after idleMs without a request, and after the Mac slept', async () => {
  let t = 0;
  const locks = [];
  const vault = { lock: () => locks.push(t), isUnlocked: () => true };
  const broker = new Broker({ vault, ui: {}, extension: {}, now: () => t, idleMs: 60_000 });
  t = 30_000;
  broker.tick();
  assert.deepEqual(locks, []);
  t = 61_000;
  broker.tick(); // idle past 60 s
  assert.deepEqual(locks, [61_000]);
  const sleeper = new Broker({ vault, ui: {}, extension: {}, now: () => t, idleMs: 60 * 60_000 });
  t += 60_000;
  sleeper.tick();
  t += 20 * 60_000; // a 20-minute gap between ticks means the Mac slept
  sleeper.tick();
  assert.equal(locks.length, 2);
});

test('a request resets the idle clock and drops sign-in grants when the vault locks', async () => {
  let t = 0;
  const { broker, calls } = setup();
  broker.now = () => t;
  broker.idleMs = 60_000;
  await broker.handle({ op: 'login', origin: 'https://github.com' });
  t = 50_000;
  await broker.handle({ op: 'login', origin: 'https://github.com' }); // grant reused, clock reset
  t = 100_000;
  broker.tick();
  assert.equal(calls.approve.length, 1);
  t = 200_000;
  broker.tick();
  await broker.handle({ op: 'login', origin: 'https://github.com' });
  assert.equal(calls.unlock, 2);
  assert.equal(calls.approve.length, 2);
});

// An extension reached through the always-on service: the current connection starts untrusted.
function relayed(opts) {
  const s = setup(opts);
  const conn = (fills) => ({ trusted: false, fill: async (msg) => (fills.push(msg), { status: 'submitted' }) });
  s.link = conn(s.calls.fills);
  s.conn = conn;
  s.broker.extension = { current: () => s.link };
  return s;
}

test('relay: an auto-approved site still asks once before the first fill through a new Chrome connection', async () => {
  const s = relayed({ autoApprove: () => true });
  assert.equal((await s.broker.handle({ op: 'login', origin: 'https://github.com' })).status, 'submitted');
  assert.equal(s.calls.approve.length, 1);
  assert.match(s.calls.approve[0], /Chrome/);
  await s.broker.handle({ op: 'login', origin: 'https://github.com' });
  assert.equal(s.calls.approve.length, 1, 'trusted after the first approval');
});

test('relay: a site approval also trusts the connection, and its prompt says so', async () => {
  const s = relayed();
  assert.equal((await s.broker.handle({ op: 'login', origin: 'https://github.com' })).status, 'submitted');
  assert.equal(s.calls.approve.length, 1);
  assert.match(s.calls.approve[0], /github\.com/);
  assert.match(s.calls.approve[0], /Chrome that just connected/);
  assert.equal(s.link.trusted, true);
});

test('relay: refusing the connection fills nothing', async () => {
  const s = relayed({ autoApprove: () => true, approve: false });
  assert.equal((await s.broker.handle({ op: 'login', origin: 'https://github.com' })).status, 'denied');
  assert.equal(s.calls.fills.length, 0);
  assert.equal(s.link.trusted, false);
});

test('relay: with Chrome not connected, sign-in answers no_extension without asking', async () => {
  const s = relayed();
  s.link = null;
  assert.equal((await s.broker.handle({ op: 'login', origin: 'https://github.com' })).status, 'no_extension');
  assert.equal(s.calls.approve.length, 0);
});

test('relay: a program that connects while the prompt is open gets neither trust nor the password', async () => {
  const s = relayed({ autoApprove: () => true });
  const intruderFills = [];
  const intruder = s.conn(intruderFills);
  s.broker.ui.approve = async () => {
    s.link = intruder; // connects during the Touch ID prompt
    return true;
  };
  await s.broker.handle({ op: 'login', origin: 'https://github.com' });
  assert.deepEqual(intruderFills, []);
  assert.equal(intruder.trusted, false);
});

test('a wake noticed during a request still locks once the request ends', async () => {
  let t = 0;
  let locked = 0;
  const vault = { lock: () => locked++, isUnlocked: () => true };
  const broker = new Broker({ vault, ui: {}, extension: {}, now: () => t, idleMs: Infinity });
  broker.running = true;
  t = 20 * 60_000;
  broker.tick(); // wake noticed mid-request
  assert.equal(locked, 0);
  broker.running = false;
  t += 30_000;
  broker.tick();
  assert.equal(locked, 1);
});
