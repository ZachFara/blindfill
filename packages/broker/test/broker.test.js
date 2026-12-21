import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Broker } from '../src/broker.js';

const SECRET = 'hunter2-SECRET-9f3a';
const CODE = '481516';

function item(id, username, uri, totp = null) {
  return { id, name: `item ${id}`, type: 1, login: { username, password: SECRET, totp, uris: [{ uri, match: null }] } };
}

function setup({ items = [item('1', 'zach@example.com', 'https://github.com', 'otpauth://x')], approve = true, pick = 0, fillStatus = 'submitted', staleSessions = 0, trashItems = [], creds = { username: 'zach@example.com', password: 'n3w-SECRET' }, autoApprove = () => false } = {}) {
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
    folders: async () => [{ id: 'f1', name: 'Banking' }, { id: 'fp', name: 'Private' }],
    listTrash: async () => structuredClone(trashItems),
    createFolder: async (name) => (calls.saved.push({ op: 'create_folder', name }), { id: 'f-new', name }),
    editFolder: async (id, name) => calls.saved.push({ op: 'rename_folder', id, name }),
    deleteFolder: async (id) => calls.saved.push({ op: 'delete_folder', id }),
    restore: async (id) => calls.saved.push({ op: 'restore', id }),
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

const A = '0b6f7a1e-1111-4c1d-9e6a-000000000001';
const B = '0b6f7a1e-2222-4c1d-9e6a-000000000002';
const named = (id, name, extra = {}) => ({ ...item(id, `${name}@example.com`, `https://${name}.example`), name, ...extra });
const organize = (broker, actions) => broker.handle({ op: 'organize', args: { actions } });

test('organize asks Touch ID once with a summary, then applies every action in order', async () => {
  const { broker, calls } = setup({ items: [named(A, 'github'), named(B, 'bank')] });
  const res = await organize(broker, [
    { op: 'create_folder', name: 'Work' },
    { op: 'move', id: A, folder: 'Work' },
    { op: 'rename', id: A, name: 'GitHub (work)' },
    { op: 'add_website', id: A, uri: 'https://gist.github.com' },
    { op: 'set_username', id: B, username: 'me@bank.example' },
    { op: 'set_notes', id: B, notes: 'branch: downtown' },
    { op: 'trash', id: B },
  ]);
  assert.deepEqual(res, { status: 'ok', data: { done: 7 } });
  assert.equal(calls.approve.length, 1);
  for (const words of ['create folder "Work"', 'move "github" to "Work"', 'rename "github"', 'trash "bank"']) assert.ok(calls.approve[0].includes(words), words);
  assert.deepEqual(calls.saved.map((x) => x.op), ['create_folder', 'edit', 'edit', 'edit', 'edit', 'edit', 'trash']);
  const lastA = calls.saved.filter((x) => x.id === A).at(-1).item;
  assert.equal(lastA.folderId, 'f-new');
  assert.equal(lastA.name, 'GitHub (work)');
  assert.deepEqual(lastA.login.uris.map((u) => u.uri), ['https://github.example', 'https://gist.github.com']);
  assert.equal(lastA.login.password, SECRET, 'the password is written back unchanged');
  const lastB = calls.saved.filter((x) => x.id === B && x.op === 'edit').at(-1).item;
  assert.equal(lastB.login.username, 'me@bank.example');
  assert.equal(lastB.notes, 'branch: downtown');
});

test('organize plans first: an unknown login or folder changes nothing and asks nothing', async () => {
  const { broker, calls } = setup({ items: [named(A, 'github')] });
  const res = await organize(broker, [{ op: 'rename', id: A, name: 'x' }, { op: 'move', id: A, folder: 'Nope' }, { op: 'trash', id: B }]);
  assert.equal(res.status, 'no_match');
  assert.equal(res.data.problems.length, 2);
  assert.deepEqual(calls.saved, []);
  assert.deepEqual(calls.approve, []);
});

test('organize never changes the username or notes of a private login, and never touches re-prompt', async () => {
  const { broker, calls } = setup({ items: [named(A, 'bank', { reprompt: 1 })] });
  const res = await organize(broker, [{ op: 'set_notes', id: A, notes: 'x' }]);
  assert.equal(res.status, 'no_match');
  assert.match(res.data.problems[0], /private/);
  await organize(broker, [{ op: 'rename', id: A, name: 'Bank' }]);
  assert.equal(calls.saved.at(-1).item.reprompt, 1);
});

test('organize: refused at the prompt, nothing changes', async () => {
  const { broker, calls } = setup({ items: [named(A, 'github')], approve: false });
  assert.equal((await organize(broker, [{ op: 'trash', id: A }])).status, 'denied');
  assert.deepEqual(calls.saved, []);
});

test('organize restores from the trash, renames and deletes folders by name', async () => {
  const { broker, calls } = setup({ items: [], trashItems: [named(A, 'old', { deletedDate: '2026-12-01' })] });
  const res = await organize(broker, [{ op: 'restore', id: A }, { op: 'rename_folder', folder: 'banking', name: 'Money' }, { op: 'delete_folder', folder: 'Money' }]);
  assert.equal(res.status, 'ok');
  assert.deepEqual(calls.saved, [{ op: 'restore', id: A }, { op: 'rename_folder', id: 'f1', name: 'Money' }, { op: 'delete_folder', id: 'f1' }]);
});

test('list_trash answers public views with the deletion date', async () => {
  const { broker } = setup({ trashItems: [named(A, 'old', { deletedDate: '2026-12-01' })] });
  const res = await broker.handle({ op: 'trash', args: {} });
  assert.equal(res.status, 'ok');
  assert.equal(res.data[0].name, 'old');
  assert.equal(res.data[0].deleted, '2026-12-01');
  assert.ok(!JSON.stringify(res).includes(SECRET));
});

const KEY_ID = '0b6f7a1e-5555-4c1d-9e6a-000000000005';
const keyItem = () => ({ id: KEY_ID, type: 1, name: 'env:OPENAI_API_KEY', reprompt: 0, login: { username: null, password: SECRET, uris: [] } });
const saveSecret = (broker, args) => broker.handle({ op: 'save_secret', args });

test('save_secret creates env:NAME after Touch ID; the value comes from the dialog and never comes back', async () => {
  const { broker, calls } = setup({ items: [] });
  broker.ui.askSecret = async (name) => ((calls.secretFor = name), 'new-KEY-value');
  const res = await saveSecret(broker, { name: 'OPENAI_API_KEY' });
  assert.deepEqual(res, { status: 'saved' });
  assert.match(calls.approve[0], /OPENAI_API_KEY/);
  assert.equal(calls.secretFor, 'OPENAI_API_KEY');
  assert.equal(calls.saved[0].op, 'create');
  assert.equal(calls.saved[0].item.name, 'env:OPENAI_API_KEY');
  assert.equal(calls.saved[0].item.login.password, 'new-KEY-value');
  assert.equal(calls.saved[0].item.folderId, null);
});

test('save_secret updates an existing key and keeps the old value in its history', async () => {
  const { broker, calls } = setup({ items: [keyItem()] });
  broker.ui.askSecret = async () => 'new-KEY-value';
  await saveSecret(broker, { name: 'OPENAI_API_KEY' });
  assert.equal(calls.saved[0].op, 'edit');
  assert.equal(calls.saved[0].item.login.password, 'new-KEY-value');
  assert.equal(calls.saved[0].item.passwordHistory[0].password, SECRET);
});

test('save_secret files into a named folder; an unknown folder changes nothing and asks nothing', async () => {
  const { broker, calls } = setup({ items: [] });
  broker.ui.askSecret = async () => 'v';
  await saveSecret(broker, { name: 'K', folder: 'banking' });
  assert.equal(calls.saved[0].item.folderId, 'f1');
  assert.equal((await saveSecret(broker, { name: 'K', folder: 'Nope' })).status, 'no_match');
  assert.equal(calls.approve.length, 1);
});

test('save_secret: refused or cancelled, nothing is saved', async () => {
  const refused = setup({ items: [], approve: false });
  let asked = 0;
  refused.broker.ui.askSecret = async () => (asked++, 'v');
  assert.equal((await saveSecret(refused.broker, { name: 'K' })).status, 'denied');
  assert.equal(asked, 0);
  const cancelled = setup({ items: [] });
  cancelled.broker.ui.askSecret = async () => null;
  assert.equal((await saveSecret(cancelled.broker, { name: 'K' })).status, 'denied');
  assert.deepEqual(cancelled.calls.saved, []);
});

const runArgs = { name: 'OPENAI_API_KEY', env_var: 'OPENAI_API_KEY', command: 'npm test', cwd: '/tmp' };

test('run gives the key to the command only, after Touch ID showing the command, and scrubs the output', async () => {
  const { broker, calls } = setup({ items: [keyItem()] });
  process.env.BLINDFILL_TEST_LEAK = 'x';
  broker.exec = async (job) => ((calls.ran = job), { code: 0, stdout: `key=${job.env.OPENAI_API_KEY}\n`, stderr: '', timedOut: false });
  const res = await broker.handle({ op: 'run', args: runArgs });
  delete process.env.BLINDFILL_TEST_LEAK;
  assert.deepEqual(res, { status: 'ok', data: { exit_code: 0, stdout: 'key=[secret]\n', stderr: '', timed_out: false } });
  assert.ok(calls.approve[0].includes('npm test') && calls.approve[0].includes('/tmp') && calls.approve[0].includes('OPENAI_API_KEY'));
  assert.equal(calls.ran.env.OPENAI_API_KEY, SECRET);
  assert.equal(calls.ran.command, 'npm test');
  assert.equal(calls.ran.cwd, '/tmp');
  assert.equal(calls.ran.env.BLINDFILL_TEST_LEAK, undefined, 'the broker environment is not passed on');
});

test('run: an unknown key asks nothing; refused, nothing runs; it asks every time', async () => {
  const none = setup({ items: [] });
  none.broker.exec = async () => assert.fail('ran');
  assert.equal((await none.broker.handle({ op: 'run', args: runArgs })).status, 'no_match');
  assert.deepEqual(none.calls.approve, []);
  const refused = setup({ items: [keyItem()], approve: false });
  refused.broker.exec = async () => assert.fail('ran');
  assert.equal((await refused.broker.handle({ op: 'run', args: runArgs })).status, 'denied');
  const twice = setup({ items: [keyItem()], autoApprove: () => true });
  twice.broker.exec = async () => ({ code: 0, stdout: '', stderr: '', timedOut: false });
  await twice.broker.handle({ op: 'run', args: runArgs });
  await twice.broker.handle({ op: 'run', args: runArgs });
  assert.equal(twice.calls.approve.length, 2);
});

test('organize shows every change, quoted, with websites by host; a batch too big for one prompt is refused', async () => {
  const { broker, calls } = setup({ items: [named(A, 'github')] });
  await organize(broker, [{ op: 'add_website', id: A, uri: 'https://github.com.evil.example/login?x=1' }, { op: 'rename', id: A, name: 'GitHub' }]);
  assert.match(calls.approve[0], /add website "github\.com\.evil\.example" to "github"/);
  assert.match(calls.approve[0], /rename "github" to "GitHub"/);
  const bad = await organize(broker, [{ op: 'add_website', id: A, uri: 'not a url' }]);
  assert.equal(bad.status, 'no_match');
  const big = await organize(broker, Array.from({ length: 11 }, (_, i) => ({ op: 'rename', id: A, name: `n${i}` })));
  assert.equal(big.status, 'no_match');
  assert.match(big.data.problems[0], /split/);
  assert.equal(calls.approve.length, 1);
});

test('run scrubs the whole output before keeping the last 64 KB, so a cut never leaves part of the key', async () => {
  const { broker } = setup({ items: [keyItem()], autoApprove: () => true });
  const tail = 'x'.repeat(64 * 1024 - 3);
  broker.exec = async () => ({ code: 0, stdout: SECRET + tail, stderr: '', timedOut: false });
  const res = await broker.handle({ op: 'run', args: runArgs });
  assert.equal(res.data.stdout, ('[secret]' + tail).slice(-64 * 1024));
});

test('organize prompt values are escaped and never cut silently: long values the agent sends are refused', async () => {
  const { broker, calls } = setup({ items: [named(A, 'x'.repeat(100))] });
  await organize(broker, [{ op: 'rename', id: A, name: 'a"; trash "everything' }]);
  assert.ok(calls.approve[0].includes('to "a\\"; trash \\"everything"'), calls.approve[0]);
  assert.ok(calls.approve[0].includes(`"${'x'.repeat(79)}…"`), 'a long existing name shows a visible ellipsis');
  const long = await organize(broker, [{ op: 'rename', id: A, name: 'y'.repeat(81) }]);
  assert.equal(long.status, 'no_match');
  const host = await organize(broker, [{ op: 'add_website', id: A, uri: `https://${'a'.repeat(70)}.github.com.evil.example` }]);
  assert.equal(host.status, 'no_match');
  assert.equal(calls.approve.length, 1);
});

test('the Private folder hides its items like re-prompt: search, health and trash show only name, folder and website', async () => {
  const hidden = { ...named(A, 'bank', { notes: 'pin 4471' }), folderId: 'fp' };
  const { broker } = setup({ items: [named('0b6f7a1e-1111-4c1d-9e6a-000000000002', 'github'), hidden], trashItems: [{ ...hidden, notes: 'pin 4471' }] });
  const found = (await broker.handle({ op: 'search', args: { query: 'bank' } })).data;
  assert.deepEqual(found, [{ id: A, type: 'login', name: 'bank', folder: 'Private', websites: ['https://bank.example'], private: true }]);
  assert.deepEqual((await broker.handle({ op: 'search', args: { query: '4471' } })).data, []);
  const health = await broker.handle({ op: 'health', args: {} });
  assert.ok(!JSON.stringify(health.data).includes(A), 'private item in health');
  const trash = await broker.handle({ op: 'trash', args: {} });
  assert.ok(!JSON.stringify(trash).includes('4471'));
});

test('organize can move items into Private but never out, and never renames or deletes the Private folder', async () => {
  const B = '0b6f7a1e-1111-4c1d-9e6a-000000000002';
  const { broker, calls } = setup({ items: [named(A, 'bank'), { ...named(B, 'chase'), folderId: 'fp' }] });
  assert.equal((await organize(broker, [{ op: 'move', id: A, folder: 'private' }])).status, 'ok');
  assert.equal(calls.saved.at(-1).item.folderId, 'fp');
  for (const a of [
    { op: 'move', id: B, folder: '' },
    { op: 'move', id: B, folder: 'Banking' },
    { op: 'set_notes', id: B, notes: 'x' },
    { op: 'rename_folder', folder: 'Private', name: 'Open' },
    { op: 'delete_folder', folder: 'PRIVATE' },
  ]) {
    const res = await organize(broker, [a]);
    assert.equal(res.status, 'no_match', JSON.stringify(a));
    assert.match(res.data.problems[0], /private/i, JSON.stringify(a));
  }
});
