#!/usr/bin/env node
// The always-on service, started at login by launchd. It holds the vault session between Chrome restarts, serves the
// agent socket, and reaches the extension through whichever Chrome-started relay connects to its extension socket.

import { RelayLink, listenExtension, extSocketPath } from './links.js';
import { runBroker } from './run.js';

const relay = new RelayLink();
const { socketPath, log } = runBroker({ extension: relay });
listenExtension(extSocketPath(socketPath), relay);
log('service up');
