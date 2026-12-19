// The decision logic: validate, unlock, match, approve, hand the secret to the extension, answer with a status.
// Secrets only ever go to `extension.fill`. Everything returned from `handle` is a status from the closed list.

import { parseOrigin, selectItems, validateRequest, STATUSES } from '@blindfill/core';

const GRANT_MS = 2 * 60 * 1000;

export class Broker {
  constructor({ vault, ui, extension, now = Date.now, allowLocalhost = false, holdMs = () => 0, autoApprove = () => false, log = () => {} }) {
    Object.assign(this, { vault, ui, extension, now, allowLocalhost, holdMs, autoApprove, log });
    this.grants = new Map(); // origin -> { itemId, expires }
    this.running = false;
  }

  async handle(raw) {
    if (this.running) return { status: 'busy' };
    this.running = true;
    const id = Math.random().toString(36).slice(2, 8);
    try {
      const status = await this.#run(raw);
      this.log(`req ${id} done: ${status}`);
      return { status: STATUSES.includes(status) ? status : 'error' };
    } catch (err) {
      this.log(`req ${id} failed: ${err?.code ?? err?.name ?? 'error'}`); // never log the message: it may echo input
      return { status: 'error' };
    } finally {
      this.running = false;
    }
  }

  async #run(raw) {
    const req = validateRequest(raw);
    const origin = parseOrigin(req.origin, { allowLocalhost: this.allowLocalhost });

    if (!this.vault.isUnlocked()) {
      const ok = await this.vault.unlock();
      if (ok === false || !this.vault.isUnlocked()) return 'locked';
    }

    let listed;
    try {
      listed = await this.vault.list(origin);
    } catch {
      // The session went stale (another bw unlock, or bw logged out): drop it and unlock once more.
      this.vault.lock();
      const ok = await this.vault.unlock();
      if (ok === false || !this.vault.isUnlocked()) return 'locked';
      listed = await this.vault.list(origin);
    }
    const items = selectItems(listed, origin);
    if (items.length === 0) return 'no_match';

    let item = this.#granted(origin, items);
    if (!item) {
      item = await this.#pick(items);
      if (!item) return 'denied';
      const host = new URL(origin).host;
      const who = item.login.username || 'the saved account';
      if (this.autoApprove(origin) === true) {
        this.log(`auto-approved ${host}`);
      } else {
        const ok = await this.ui.approve(`allow an agent to sign in to ${host} as ${who}`);
        if (ok !== true) return 'denied';
      }
      this.grants.set(origin, { itemId: item.id, expires: this.now() + GRANT_MS });
    }

    let msg;
    if (req.op === 'login') {
      msg = { kind: 'login', origin, username: item.login.username ?? '', password: item.login.password, holdMs: this.holdMs(origin) };
    } else {
      if (!item.login.totp) return 'no_code';
      msg = { kind: 'code', origin, code: await this.vault.totp(item.id) };
    }
    const reply = await this.extension.fill(msg);
    msg = null;
    return typeof reply?.status === 'string' ? reply.status : 'error';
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
