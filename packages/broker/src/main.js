#!/usr/bin/env node
// Native messaging host entry point. Chrome starts this when the extension connects and stops it when Chrome quits.
// If the always-on service runs, this only relays Chrome's messages to it; otherwise it is the broker itself.
// stdout belongs to Chrome's native messaging protocol: nothing else may write to it.

import net from 'node:net';
import { ExtensionLink, defaultSocketPath, extSocketPath } from './links.js';
import { runBroker } from './run.js';

const conn = net.createConnection(extSocketPath(defaultSocketPath()));
conn.once('connect', () => {
  process.stdin.pipe(conn);
  conn.pipe(process.stdout);
  process.stdin.on('end', () => process.exit(0));
  conn.on('close', () => process.exit(0)); // the extension reconnects, and finds the service or runs a broker
});
conn.once('error', () => {
  const run = runBroker({
    extension: new ExtensionLink({
      onClose: () => {
        run.vault.lock();
        run.server.close();
        process.exit(0);
      },
    }),
  });
});
