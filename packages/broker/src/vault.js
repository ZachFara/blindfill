// Bitwarden CLI adapter. The session key lives only in this process's memory and is passed to `bw` through the
// child's environment, never on the command line (where other processes could read it with `ps`).

import { execFile } from 'node:child_process';

function run(bin, args, env, input) {
  return new Promise((resolve, reject) => {
    // --nointeraction: with a stale session bw would otherwise wait forever on a hidden master password prompt.
    const child = execFile(bin, [...args, '--nointeraction'], { env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024, timeout: 60_000 }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error('bw failed');
        e.code = `bw_exit_${err.code ?? 'unknown'}`;
        e.loggedOut = /not logged in/i.test(stderr); // bw's own message; stderr is never logged or returned
        reject(e);
      } else resolve(stdout);
    });
    child.stdin.end(input); // nothing to send still closes stdin, so bw never waits on it
  });
}

const UNLOCK_TRIES = 3;
const ITEM_ID = /^[0-9a-f-]{8,64}$/i;
const encode = (item) => Buffer.from(JSON.stringify(item), 'utf8').toString('base64');

export class BwVault {
  constructor({ bin = 'bw', askMaster, log = () => {} }) {
    this.bin = bin;
    this.log = log; // reasons only, never the password
    this.askMaster = askMaster; // async () => string | null
    this.session = null;
  }

  isUnlocked() {
    return this.session !== null;
  }

  // A wrong master password asks again in the same request, so a typo doesn't fail the agent's call.
  async unlock() {
    for (let attempt = 1; attempt <= UNLOCK_TRIES; attempt++) {
      const master = await this.askMaster(attempt);
      if (!master) {
        this.log('unlock cancelled');
        return false;
      }
      try {
        const key = (await run(this.bin, ['unlock', '--passwordenv', 'BLINDFILL_MASTER', '--raw'], { BLINDFILL_MASTER: master })).trim();
        if (!key) return false;
        this.session = key;
        return true;
      } catch (err) {
        if (err.loggedOut) {
          this.log('unlock refused by bw: not logged in (run bw login)');
          return false;
        }
        this.log(`unlock refused by bw: ${err.code}`);
      }
    }
    return false;
  }

  lock() {
    this.session = null;
  }

  async list(origin) {
    // Sync first: bw reads a local copy, so an edit made in the Bitwarden app would otherwise be missed.
    await run(this.bin, ['sync'], { BW_SESSION: this.session }).catch(() => {});
    const out = await run(this.bin, ['list', 'items', '--url', origin], { BW_SESSION: this.session });
    return JSON.parse(out);
  }

  async listAll({ folderId } = {}) {
    await run(this.bin, ['sync'], { BW_SESSION: this.session }).catch(() => {});
    const args = ['list', 'items', ...(folderId ? ['--folderid', folderId] : [])];
    return JSON.parse(await run(this.bin, args, { BW_SESSION: this.session }));
  }

  async folders() {
    return JSON.parse(await run(this.bin, ['list', 'folders'], { BW_SESSION: this.session }));
  }

  async totp(id) {
    if (!ITEM_ID.test(id)) throw new Error('bad item id');
    return (await run(this.bin, ['get', 'totp', id], { BW_SESSION: this.session })).trim();
  }

  // The item (with its password) goes on stdin, never on the command line where `ps` could read it.
  async create(item) {
    await run(this.bin, ['create', 'item'], { BW_SESSION: this.session }, encode(item));
  }

  // Bitwarden's trash, never --permanent: restorable for 30 days.
  async trash(id) {
    if (!ITEM_ID.test(id)) throw new Error('bad item id');
    await run(this.bin, ['delete', 'item', id], { BW_SESSION: this.session });
  }

  async edit(id, item) {
    if (!ITEM_ID.test(id)) throw new Error('bad item id');
    await run(this.bin, ['edit', 'item', id], { BW_SESSION: this.session }, encode(item));
  }

  async listTrash() {
    return JSON.parse(await run(this.bin, ['list', 'items', '--trash'], { BW_SESSION: this.session }));
  }

  async restore(id) {
    if (!ITEM_ID.test(id)) throw new Error('bad item id');
    await run(this.bin, ['restore', 'item', id], { BW_SESSION: this.session });
  }

  async createFolder(name) {
    return JSON.parse(await run(this.bin, ['create', 'folder'], { BW_SESSION: this.session }, encode({ name })));
  }

  async editFolder(id, name) {
    if (!ITEM_ID.test(id)) throw new Error('bad folder id');
    await run(this.bin, ['edit', 'folder', id], { BW_SESSION: this.session }, encode({ name }));
  }

  // Bitwarden moves the folder's items to No Folder; the items themselves stay.
  async deleteFolder(id) {
    if (!ITEM_ID.test(id)) throw new Error('bad folder id');
    await run(this.bin, ['delete', 'folder', id], { BW_SESSION: this.session });
  }
}
