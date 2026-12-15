#!/usr/bin/env node
// MCP server for agents. It forwards sign-in requests to the broker socket and returns the broker's status.
// It never receives a secret: the broker answers this socket with {status} only.

import net from 'node:net';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';

const HELP = {
  submitted: 'Filled and submitted. Check the page to see whether the sign-in worked.',
  submitted_hold: 'Filled and submitted (hold mode). Check the page.',
  username_only: 'Only a username field was on the page; it was filled and submitted. Call sign_in again on the password page.',
  denied: 'The person declined, or cancelled the prompt. Do not retry unless they ask.',
  no_match: 'No saved Bitwarden login matches this origin.',
  no_code: 'The saved login has no one-time code set up.',
  no_tab: 'No open tab is on that origin. Navigate there first.',
  ambiguous_tab: 'Several tabs are on that origin and none is active. Close the extras or focus one.',
  no_form: 'No login form was found on the page.',
  origin_changed: 'The tab left that origin before the fill. Nothing was filled.',
  tampered: 'The page has modified functions a fill relies on, so blindfill refused to fill.',
  locked: 'The vault is locked and was not unlocked.',
  no_extension: 'The blindfill Chrome extension is not running.',
  busy: 'Another sign-in is in progress. Wait and retry once.',
  error: 'Something went wrong. Ask the person to sign in themselves.',
};

function socketPath(env = process.env) {
  if (env.BLINDFILL_SOCKET) return env.BLINDFILL_SOCKET;
  const home = env.HOME ?? '/tmp';
  return process.platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support', 'blindfill', 'broker.sock')
    : path.join(home, '.local', 'state', 'blindfill', 'broker.sock');
}

function ask(op, origin) {
  return new Promise((resolve) => {
    const conn = net.createConnection(socketPath());
    let buf = '';
    const done = (status) => {
      conn.destroy();
      resolve(status);
    };
    conn.setTimeout(6 * 60_000, () => done('error')); // long: the person may take a while to approve
    conn.on('error', () => done('no_extension'));
    conn.on('connect', () => conn.write(`${JSON.stringify({ op, origin })}\n`));
    conn.on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      try {
        done(String(JSON.parse(buf.slice(0, nl)).status));
      } catch {
        done('error');
      }
    });
  });
}

function reply(status) {
  const known = Object.hasOwn(HELP, status) ? status : 'error';
  return {
    content: [{ type: 'text', text: `${known}: ${HELP[known]}` }],
    structuredContent: { status: known },
    isError: !['submitted', 'submitted_hold', 'username_only'].includes(known),
  };
}

const originArg = z.object({
  origin: z.string().describe('Origin of the page with the login form, for example https://github.com'),
});

export function createServer() {
  const server = new McpServer({ name: 'blindfill', version: '0.1.0' });
  server.registerTool(
    'sign_in',
    {
      description:
        "Sign in to the login form on the open tab at this origin with the person's saved Bitwarden login. The person approves with Touch ID. You never see the username or password; you get a status.",
      inputSchema: originArg,
      outputSchema: z.object({ status: z.string() }),
    },
    async ({ origin }) => reply(await ask('login', origin)),
  );
  server.registerTool(
    'fill_code',
    {
      description:
        'Fill and submit the one-time code field on the open tab at this origin, from the same saved login. Use after sign_in when the site asks for a 2FA code.',
      inputSchema: originArg,
      outputSchema: z.object({ status: z.string() }),
    },
    async ({ origin }) => reply(await ask('code', origin)),
  );
  return server;
}

void serveStdio(createServer);
