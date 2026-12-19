// The two links the broker has: Chrome native messaging (stdin/stdout, carries secrets to the extension) and a
// user-only unix socket (carries requests in and statuses out, never secrets).

import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { encodeNative, NativeDecoder } from '@blindfill/core';

const FILL_TIMEOUT_MS = 20_000;

export class ExtensionLink {
  constructor({ input = process.stdin, output = process.stdout, onClose = () => {} } = {}) {
    this.output = output;
    this.pending = new Map();
    this.next = 1;
    const decoder = new NativeDecoder((m) => this.#onMessage(m));
    input.on('data', (chunk) => decoder.push(chunk));
    input.on('end', onClose);
  }

  #onMessage(m) {
    const p = this.pending.get(m?.id);
    if (!p) return;
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    p.resolve({ status: typeof m.status === 'string' ? m.status : 'error' });
  }

  fill(msg) {
    const id = this.next++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ status: 'error' });
      }, FILL_TIMEOUT_MS);
      this.pending.set(id, { resolve, timer });
      this.output.write(encodeNative({ id, type: 'fill', ...msg }));
    });
  }
}

/**
 * The extension as seen by the always-on service: whichever Chrome-started relay connected last. Each new connection
 * starts untrusted; the broker asks the person before its first fill.
 */
export class RelayLink {
  link = null;
  trusted = false;

  get connected() {
    return this.link !== null;
  }

  attach(conn) {
    this.conn?.destroy();
    this.conn = conn;
    this.trusted = false;
    const drop = () => {
      if (this.conn !== conn) return;
      this.conn = this.link = null;
      this.trusted = false;
    };
    conn.on('close', drop);
    conn.on('error', () => {});
    this.link = new ExtensionLink({ input: conn, output: conn, onClose: drop });
  }

  trust() {
    this.trusted = true;
  }

  fill(msg) {
    return this.link ? this.link.fill(msg) : Promise.resolve({ status: 'no_extension' });
  }
}

/** The service's socket for the Chrome-started relay; it carries secrets, so it is user-only like its folder. */
export function listenExtension(socketPath, relay) {
  try {
    fs.unlinkSync(socketPath);
  } catch {}
  const server = net.createServer((conn) => relay.attach(conn));
  server.listen(socketPath, () => fs.chmodSync(socketPath, 0o600));
  return server;
}

export const extSocketPath = (socketPath) => path.join(path.dirname(socketPath), 'ext.sock');

/** Listen for newline-delimited JSON requests. `handle` returns {status} or, for vault reads, {status, data}. */
export function listenSocket(socketPath, handle) {
  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(socketPath), 0o700);
  try {
    fs.unlinkSync(socketPath);
  } catch {}
  const server = net.createServer((conn) => {
    let buf = '';
    conn.setEncoding('utf8');
    conn.on('data', async (d) => {
      buf += d;
      if (buf.length > 16 * 1024) return conn.destroy();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let res;
        try {
          res = await handle(JSON.parse(line));
        } catch {
          res = { status: 'error' };
        }
        conn.write(`${JSON.stringify(res.data === undefined ? { status: res.status } : { status: res.status, data: res.data })}\n`);
      }
    });
    conn.on('error', () => {});
  });
  server.listen(socketPath, () => fs.chmodSync(socketPath, 0o600));
  return server;
}

export function defaultSocketPath(env = process.env) {
  if (env.BLINDFILL_SOCKET) return env.BLINDFILL_SOCKET;
  const home = env.HOME ?? '/tmp';
  const base = process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'blindfill') : path.join(home, '.local', 'state', 'blindfill');
  return path.join(base, 'broker.sock');
}
