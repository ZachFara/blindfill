// The decision logic: validate, unlock, match, approve, hand the secret to the extension, answer with a status.
// Secrets only ever go to `extension.fill`. `handle` answers a status from the closed list, plus `data` for vault
// reads, which is built only from publicView.

import { runCommand } from './exec.js';
import { isPrivate, isPrivateFolder, parseOrigin, publicView, scrub, UNSAFE, selectItems, uriMatches, validateRequest, vaultHealth, STATUSES } from '@blindfill/core';

const GRANT_MS = 2 * 60 * 1000;
const MAX_CHANGES = 10; // every change must fit in one readable prompt
const SHOWN = 80; // longest value a prompt shows whole; longer values from the agent are refused, not cut
// A value as shown in a prompt: one line, quoted with quotes inside escaped, and an existing long name visibly shortened.
const show = (v) => {
  const s = String(v ?? '').replace(new RegExp(UNSAFE.source, 'gu'), ' ');
  return JSON.stringify(s.length > SHOWN ? `${s.slice(0, SHOWN - 1)}…` : s);
};
const SLEEP_GAP_MS = 5 * 60 * 1000; // ticks run every 30 s; a longer gap means the Mac slept

export class Broker {
  constructor({ vault, ui, extension, now = Date.now, exec = runCommand, idleMs = Infinity, allowLocalhost = false, holdMs = () => 0, autoApprove = () => false, log = () => {} }) {
    Object.assign(this, { vault, ui, extension, now, exec, idleMs, allowLocalhost, holdMs, autoApprove, log });
    this.grants = new Map(); // origin -> { itemId, expires }
    this.running = false;
    this.lastUsed = this.lastTick = now();
  }

  /** Called on a timer: locks the vault after idleMs without a request, or when the Mac has slept. */
  tick() {
    const t = this.now();
    if (t - this.lastTick > SLEEP_GAP_MS) this.slept = true; // kept until it can act: a request may be running
    this.lastTick = t;
    if (this.running || !this.vault.isUnlocked()) return;
    const slept = this.slept;
    this.slept = false;
    if (slept || t - this.lastUsed > this.idleMs) {
      this.vault.lock();
      this.grants.clear();
      this.log(slept ? 'locked after sleep' : 'locked after idle');
    }
  }

  async handle(raw) {
    if (this.running) return { status: 'busy' };
    this.running = true;
    const id = Math.random().toString(36).slice(2, 8);
    try {
      const out = await this.#run(raw);
      const { status, data } = typeof out === 'string' ? { status: out } : out;
      this.log(`req ${id} done: ${status}`);
      if (!STATUSES.includes(status)) return { status: 'error' };
      return data === undefined ? { status } : { status, data };
    } catch (err) {
      this.log(`req ${id} failed: ${err?.code ?? err?.name ?? 'error'}`); // never log the message: it may echo input
      return { status: 'error' };
    } finally {
      this.running = false;
      this.lastUsed = this.now();
    }
  }

  async #run(raw) {
    const req = validateRequest(raw);
    const origin = req.origin === undefined ? null : parseOrigin(req.origin, { allowLocalhost: this.allowLocalhost });

    if (!this.vault.isUnlocked()) {
      const ok = await this.vault.unlock();
      if (ok === false || !this.vault.isUnlocked()) return 'locked';
    }

    if (req.op === 'search') return this.#search(req.args);
    if (req.op === 'health') {
      const folders = await this.#session(() => this.vault.folders());
      const items = folders && (await this.#session(() => this.vault.listAll()));
      if (!items) return 'locked';
      const names = Object.fromEntries(folders.map((f) => [f.id, f.name]));
      // Private items stay out: their flags (reused, missing username) are details the agent may not see.
      const report = vaultHealth(items.filter((it) => !isPrivate(it, names)), { now: this.now() });
      const name = new Map(items.map((it) => [it.id, publicView(it).name]));
      const named = (id) => ({ id, name: name.get(id) ?? '' });
      const data = Object.fromEntries(Object.entries(report).map(([k, v]) => [k, v.map((x) => (Array.isArray(x) ? x.map(named) : named(x)))]));
      return { status: 'ok', data };
    }
    if (req.op === 'folders') {
      const folders = await this.#session(() => this.vault.folders());
      if (folders === null) return 'locked';
      return { status: 'ok', data: folders.map((f) => ({ id: String(f.id), name: String(f.name) })) };
    }

    if (req.op === 'organize') return this.#organize(req.args.actions);
    if (req.op === 'save_secret') return this.#saveSecret(req.args);
    if (req.op === 'run') return this.#runWithSecret(req.args);
    if (req.op === 'trash') {
      const folders = await this.#session(() => this.vault.folders());
      const trashed = folders && (await this.#session(() => this.vault.listTrash()));
      if (!trashed) return 'locked';
      const names = Object.fromEntries(folders.map((f) => [f.id, f.name]));
      return { status: 'ok', data: trashed.map((it) => ({ ...publicView(it, names), deleted: it.deletedDate ?? null })) };
    }

    if (req.op === 'save') return this.#save(origin);
    if (req.op === 'delete') return this.#delete(origin);

    // Through the always-on service, bind this request to the Chrome connection current now: trust and the secret go to
    // that connection only, even if another program connects while a prompt is open.
    const ext = typeof this.extension.current === 'function' ? this.extension.current() : this.extension;
    if (!ext) return 'no_extension';
    const untrusted = ext.trusted === false;
    const listed = await this.#list(origin);
    if (listed === null) return 'locked';
    const items = selectItems(listed, origin);
    if (items.length === 0) return 'no_match';
    const host = new URL(origin).host;
    let approvedNow = false;

    let item = this.#granted(origin, items);
    if (!item) {
      item = await this.#pick(items);
      if (!item) return 'denied';
      const who = item.login.username || 'the saved account';
      if (this.autoApprove(origin) === true) {
        this.log(`auto-approved ${host}`);
      } else {
        const via = untrusted ? ', through the Chrome that just connected' : '';
        const ok = await this.ui.approve(`allow an agent to sign in to ${host} as ${who}${via}`);
        if (ok !== true) return 'denied';
        approvedNow = true;
      }
      this.grants.set(origin, { itemId: item.id, expires: this.now() + GRANT_MS });
    }

    // A Chrome connection to the always-on service is trusted only after the person approves it once (a site approval
    // in this same request names it too). Any other program of yours could connect to that socket.
    if (untrusted) {
      if (!approvedNow && (await this.ui.approve(`allow the Chrome that just connected to fill logins for agents (${host}) until it quits`)) !== true) return 'denied';
      ext.trusted = true;
    }

    let msg;
    if (req.op === 'login') {
      msg = { kind: 'login', origin, username: item.login.username ?? '', password: item.login.password, holdMs: this.holdMs(origin) };
    } else {
      if (!item.login.totp) return 'no_code';
      msg = { kind: 'code', origin, code: await this.vault.totp(item.id) };
    }
    const reply = await ext.fill(msg);
    msg = null;
    return typeof reply?.status === 'string' ? reply.status : 'error';
  }

  #list(origin) {
    return this.#session(() => this.vault.list(origin));
  }

  // Runs a vault call; null if the vault could not be unlocked again.
  async #session(fn) {
    try {
      return await fn();
    } catch {
      // The session went stale (another bw unlock, or bw logged out): drop it and unlock once more.
      this.vault.lock();
      const ok = await this.vault.unlock();
      if (ok === false || !this.vault.isUnlocked()) return null;
      return fn();
    }
  }

  // Plans every action against the current vault first; any problem means nothing changes and nothing is asked. Then one
  // Touch ID prompt lists the changes, and they run in order. Only names, folders, websites, usernames, notes and the
  // trash state change: never a password, code, passkey or the re-prompt flag. Private logins keep username and notes.
  async #organize(actions) {
    const folders = await this.#session(() => this.vault.folders());
    const items = folders && (await this.#session(() => this.vault.listAll()));
    const trashed = items && (actions.some((a) => a.op === 'restore') ? await this.#session(() => this.vault.listTrash()) : []);
    if (!trashed) return 'locked';
    const live = new Map(items.map((it) => [it.id, it]));
    const binned = new Map(trashed.map((it) => [it.id, it]));
    const dirs = new Map(folders.map((f) => [String(f.name).toLowerCase(), { id: f.id }])); // name -> ref, id set on creation
    const fname = Object.fromEntries(folders.map((f) => [f.id, f.name]));
    const problems = [];
    const lines = [];
    const steps = [];
    const save = (it, change) => steps.push(async () => (change(it), this.vault.edit(it.id, it)));
    for (const [i, a] of actions.entries()) {
      const it = a.id === undefined ? null : (a.op === 'restore' ? binned : live).get(a.id);
      const fail = (why) => problems.push(`action ${i + 1} (${a.op}): ${why}`);
      if (a.id !== undefined && !it) {
        fail(a.op === 'restore' ? 'not in the trash' : 'no such item');
        continue;
      }
      if ((a.op === 'set_username' || a.op === 'set_notes') && isPrivate(it, fname)) {
        fail('the login is private');
        continue;
      }
      // Moving an item out of Private, or renaming or deleting that folder, would show agents what it hides.
      if (a.op === 'move' && isPrivateFolder(fname[it.folderId]) && !isPrivateFolder(a.folder)) {
        fail('the item is in the Private folder; only you can move it out');
        continue;
      }
      if ((a.op === 'rename_folder' || a.op === 'delete_folder') && isPrivateFolder(a.folder)) {
        fail('the Private folder is protected');
        continue;
      }
      if ((a.op === 'add_website' || a.op === 'set_username') && it.type !== 1) {
        fail('not a login');
        continue;
      }
      if ([a.name, a.folder, a.username].some((v) => v !== undefined && v.length > SHOWN)) {
        fail(`a value is longer than the prompt can show (${SHOWN} characters)`);
        continue;
      }
      const name = it ? publicView(it).name : '';
      const dir = (n) => dirs.get(n.toLowerCase());
      if (a.op === 'create_folder') {
        if (dir(a.name)) fail('a folder with that name exists');
        else {
          const ref = { id: null };
          dirs.set(a.name.toLowerCase(), ref);
          lines.push(`create folder ${show(a.name)}`);
          steps.push(async () => (ref.id = (await this.vault.createFolder(a.name)).id));
        }
      } else if (a.op === 'rename_folder' || a.op === 'delete_folder') {
        const ref = dir(a.folder);
        if (!ref) fail('no such folder');
        else {
          dirs.delete(a.folder.toLowerCase());
          if (a.op === 'rename_folder') {
            dirs.set(a.name.toLowerCase(), ref);
            lines.push(`rename folder ${show(a.folder)} to ${show(a.name)}`);
            steps.push(() => this.vault.editFolder(ref.id, a.name));
          } else {
            lines.push(`delete folder ${show(a.folder)} (its logins move to No Folder)`);
            steps.push(() => this.vault.deleteFolder(ref.id));
          }
        }
      } else if (a.op === 'move') {
        const ref = a.folder === '' ? { id: null } : dir(a.folder);
        if (!ref) fail('no such folder');
        else {
          lines.push(`move ${show(name)} to ${a.folder ? show(a.folder) : 'No Folder'}`);
          save(it, (x) => (x.folderId = ref.id));
        }
      } else if (a.op === 'rename') {
        lines.push(`rename ${show(name)} to ${show(a.name)}`);
        save(it, (x) => (x.name = a.name));
      } else if (a.op === 'add_website') {
        let host;
        try {
          host = new URL(a.uri.includes('://') ? a.uri : `https://${a.uri}`).host;
        } catch {}
        if (!host) fail('the website must be a URL');
        else if (host.length > SHOWN) fail(`the website's host is longer than the prompt can show (${SHOWN} characters)`);
        else {
          lines.push(`add website ${show(host)} to ${show(name)}`);
          save(it, (x) => (x.login.uris = [...(x.login.uris ?? []), { uri: a.uri, match: null }]));
        }
      } else if (a.op === 'set_username') {
        lines.push(`set the username of ${show(name)} to ${show(a.username)}`);
        save(it, (x) => (x.login.username = a.username));
      } else if (a.op === 'set_notes') {
        lines.push(`set the notes of ${show(name)}`);
        save(it, (x) => (x.notes = a.notes || null));
      } else if (a.op === 'trash') {
        lines.push(`trash ${show(name)}`);
        steps.push(() => this.vault.trash(it.id));
      } else if (a.op === 'restore') {
        lines.push(`restore ${show(name)}`);
        steps.push(() => this.vault.restore(it.id));
      }
    }
    if (lines.length > MAX_CHANGES) problems.unshift(`${lines.length} changes are more than one prompt can show (${MAX_CHANGES}): split the batch`);
    if (problems.length) return { status: 'no_match', data: { problems } };
    if ((await this.ui.approve(`allow an agent to change your vault: ${lines.join('; ')}`)) !== true) return 'denied';
    let done = 0;
    try {
      for (const step of steps) {
        await step();
        done++;
      }
    } catch (err) {
      this.log(`organize stopped after ${done}: ${err?.code ?? 'error'}`);
      return { status: 'error', data: { done } };
    }
    this.grants.clear(); // items may have moved or gone
    return { status: 'ok', data: { done } };
  }

  // An API key or other secret, stored as a login item named env:NAME with the value as its password (the shape
  // ~/Ark/dotfiles' Bitwarden-to-Keychain script reads). The value comes from a dialog and goes to bw on stdin.
  async #saveSecret({ name, folder }) {
    const folders = await this.#session(() => this.vault.folders());
    const items = folders && (await this.#session(() => this.vault.listAll()));
    if (!items) return 'locked';
    let folderId = null;
    if (folder !== undefined) {
      folderId = folders.find((f) => String(f.name).toLowerCase() === folder.toLowerCase())?.id;
      if (!folderId) return 'no_match';
    }
    if ((await this.ui.approve(`allow an agent to save the secret ${name} in Bitwarden (you paste it next)`)) !== true) return 'denied';
    const value = await this.ui.askSecret(name);
    if (!value) return 'denied';
    const same = items.find((it) => it.type === 1 && it.name === `env:${name}`);
    if (same) {
      const old = same.login.password;
      same.login.password = value;
      if (old) same.passwordHistory = [{ lastUsedDate: new Date(this.now()).toISOString(), password: old }, ...(same.passwordHistory ?? [])];
      if (folder !== undefined) same.folderId = folderId;
      await this.vault.edit(same.id, same);
    } else {
      await this.vault.create({
        type: 1,
        name: `env:${name}`,
        notes: null,
        favorite: false,
        folderId,
        organizationId: null,
        collectionIds: null,
        fields: [],
        reprompt: 0,
        login: { username: null, password: value, totp: null, uris: [] },
      });
    }
    return 'saved';
  }

  // Runs one command with the secret in one environment variable, after a Touch ID prompt that shows the whole command,
  // every time. The output is scrubbed of the secret, best effort: the prompt is the real guard.
  async #runWithSecret({ name, env_var, command, cwd = process.env.HOME ?? '/' }) {
    const items = await this.#session(() => this.vault.listAll());
    if (!items) return 'locked';
    const key = items.find((it) => it.type === 1 && it.name === `env:${name}` && it.login?.password);
    if (!key) return 'no_match';
    if ((await this.ui.approve(`allow an agent to run this with your ${name} as $${env_var}, in ${cwd}: ${command}`)) !== true) return 'denied';
    const secret = key.login.password;
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BW_|BLINDFILL_)/.test(k)));
    env[env_var] = secret;
    const r = await this.exec({ command, cwd, env });
    this.log(`run exit ${r.code}`);
    const keep = (text) => scrub(text, secret).slice(-64 * 1024); // scrub first: a cut could split the secret
    return { status: 'ok', data: { exit_code: r.code, stdout: keep(r.stdout), stderr: keep(r.stderr), timed_out: r.timedOut } };
  }

  async #search({ query, folder }) {
    const folders = await this.#session(() => this.vault.folders());
    if (folders === null) return 'locked';
    const names = Object.fromEntries(folders.map((f) => [f.id, f.name]));
    let folderId;
    if (folder !== undefined) {
      folderId = folders.find((f) => String(f.name).toLowerCase() === folder.toLowerCase())?.id;
      if (!folderId) return 'no_match';
    }
    const items = await this.#session(() => this.vault.listAll({ folderId }));
    if (items === null) return 'locked';
    const views = (Array.isArray(items) ? items : []).map((it) => publicView(it, names));
    // Match the query against the public view only: bw's own search also looks at fields the agent may not see.
    const q = query?.toLowerCase();
    const seen = (v) => JSON.stringify([v.name, v.websites, v.username ?? '', v.notes ?? '']).toLowerCase();
    return { status: 'ok', data: q ? views.filter((v) => seen(v).includes(q)) : views };
  }

  // The person types the login into a dialog; it goes from there to bw's stdin and nowhere else.
  async #save(origin) {
    const host = new URL(origin).host;
    // Never auto-approved: a write to the vault always needs the person.
    if ((await this.ui.approve(`allow an agent to save a login for ${host} (you type it next)`)) !== true) return 'denied';
    const creds = await this.ui.askLogin(host);
    if (!creds?.password) return 'denied';
    const username = creds.username ?? '';
    const listed = await this.#list(origin);
    if (listed === null) return 'locked';
    const same = this.#exact(listed, origin).find((it) => (it.login?.username ?? '') === username);
    if (same) {
      const old = same.login.password;
      same.login.password = creds.password;
      if (old && old !== creds.password) {
        same.passwordHistory = [{ lastUsedDate: new Date(this.now()).toISOString(), password: old }, ...(same.passwordHistory ?? [])];
      }
      await this.vault.edit(same.id, same);
    } else {
      await this.vault.create({
        type: 1,
        name: host,
        notes: null,
        favorite: false,
        folderId: null,
        organizationId: null,
        collectionIds: null,
        fields: [],
        reprompt: 0,
        login: { username, password: creds.password, totp: null, uris: [{ uri: origin, match: null }] },
      });
    }
    this.grants.delete(origin);
    return 'saved';
  }

  async #delete(origin) {
    const listed = await this.#list(origin);
    if (listed === null) return 'locked';
    const items = this.#exact(listed, origin);
    if (items.length === 0) return 'no_match';
    const item = await this.#pick(items);
    if (!item) return 'denied';
    const host = new URL(origin).host;
    const who = item.login.username || 'the saved account';
    // Never auto-approved, like save.
    if ((await this.ui.approve(`allow an agent to trash your ${host} login (${who}); Bitwarden keeps it 30 days`)) !== true) return 'denied';
    await this.vault.trash(item.id);
    this.grants.delete(origin);
    return 'deleted';
  }

  // Writes touch only logins saved for this exact scheme and host (Bitwarden match type 1), never a parent domain's.
  #exact(listed, origin) {
    return (Array.isArray(listed) ? listed : []).filter(
      (it) => it?.type === 1 && (it.login?.uris ?? []).some((u) => uriMatches({ uri: u?.uri, match: 1 }, origin)),
    );
  }

  #granted(origin, items) {
    const g = this.grants.get(origin);
    if (!g || g.expires < this.now()) {
      this.grants.delete(origin);
      return null;
    }
    return items.find((i) => i.id === g.itemId) ?? null;
  }

  async #pick(items) {
    if (items.length === 1) return items[0];
    const i = await this.ui.choose(items.map((it) => it.login.username || it.name || 'unnamed'));
    return Number.isInteger(i) && i >= 0 && i < items.length ? items[i] : null;
  }
}
