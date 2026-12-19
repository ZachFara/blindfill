#!/usr/bin/env node
// Native messaging host entry point. Chrome starts this when the extension connects and stops it when Chrome quits.
// stdout belongs to Chrome's native messaging protocol: nothing else may write to it.

import fs from 'node:fs';
import path from 'node:path';
import { autoApproveList } from '@blindfill/core';
import { Broker } from './broker.js';
import { BwVault } from './vault.js';
import { makeUi } from './ui.js';
import { ExtensionLink, listenSocket, defaultSocketPath } from './links.js';

const env = process.env;
const socketPath = defaultSocketPath(env);
const configPath = env.BLINDFILL_CONFIG ?? path.join(path.dirname(socketPath), 'config.json');

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    return {};
  }
}

const logFile = env.BLINDFILL_LOG; // optional; statuses and error codes only
const log = (line) => {
  if (logFile) fs.appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
};

const ui = makeUi(env);
const vault = new BwVault({ bin: env.BLINDFILL_BW ?? 'bw', askMaster: () => ui.askMaster() });
let server;
const extension = new ExtensionLink({
  onClose: () => {
    vault.lock();
    server?.close();
    process.exit(0);
  },
});
const broker = new Broker({
  vault,
  ui,
  extension,
  log,
  allowLocalhost: env.BLINDFILL_ALLOW_LOCALHOST === '1',
  idleMs: (Number(readConfig().unlockMinutes) || 480) * 60_000, // lock after this long without a request
  autoApprove: (origin) => autoApproveList(readConfig())(origin), // read each time so edits apply without a restart
  holdMs: (origin) => Math.min(Number(readConfig().holdMs?.[origin] ?? 0) || 0, 10_000),
});
setInterval(() => broker.tick(), 30_000).unref();

server = listenSocket(socketPath, (req) => broker.handle(req));
log(`broker up, socket ${socketPath}`);
