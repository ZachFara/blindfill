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
  saved: 'Saved to Bitwarden. Call sign_in to use it.',
  deleted: "Moved to Bitwarden's trash. The person can restore it there for 30 days.",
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

const INSTRUCTIONS = `Use blindfill whenever a site in the person's Chrome needs a login. Never ask the person for a password or code, never type one, and never read one from the page.
1. Open the site's login page in Chrome and keep only one tab on that origin (two tabs give ambiguous_tab).
2. Call sign_in with the origin, e.g. https://github.com. Do not read the page or take screenshots until it returns.
3. Read the page to see whether it worked. On username_only, call sign_in again on the password page.
4. If the site asks for a one-time code, call fill_code once. A passkey, security key or failed fill_code is for the person: ask them to finish that step.
5. To store or fix a login, call save_login with the origin. The person types it into a Mac dialog; never ask for it in chat. To remove one, call delete_login: it goes to Bitwarden's trash.
6. To look things up, use search_vault, list_folders, list_trash and vault_health: they never return passwords or codes. Items marked private show only name, folder and websites; leave them alone unless the person asks. To tidy the vault, send every change in one organize call so the person approves it once. For an API key, call save_secret (the person pastes it) and run_with_secret to use it; never ask for a key in chat or print it.
7. On denied, stop and do not retry. On no_match, tell the person the login is missing from Bitwarden or has no website saved. On error, ask them to sign in themselves.`;

function socketPath(env = process.env) {
  if (env.BLINDFILL_SOCKET) return env.BLINDFILL_SOCKET;
  const home = env.HOME ?? '/tmp';
  return process.platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support', 'blindfill', 'broker.sock')
    : path.join(home, '.local', 'state', 'blindfill', 'broker.sock');
}

function ask(op, origin, args) {
  return new Promise((resolve) => {
    const conn = net.createConnection(socketPath());
    let buf = '';
    const done = (status, data) => {
      conn.destroy();
      resolve({ status, data });
    };
    conn.setTimeout(6 * 60_000, () => done('error')); // long: the person may take a while to approve
    conn.on('error', () => done('no_extension'));
    conn.on('connect', () => conn.write(`${JSON.stringify({ op, origin, args })}\n`));
    conn.on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      try {
        const res = JSON.parse(buf.slice(0, nl));
        done(String(res.status), res.data);
      } catch {
        done('error');
      }
    });
  });
}

function reply({ status }) {
  const known = Object.hasOwn(HELP, status) ? status : 'error';
  return {
    content: [{ type: 'text', text: `${known}: ${HELP[known]}` }],
    structuredContent: { status: known },
    isError: !['submitted', 'submitted_hold', 'username_only', 'saved', 'deleted'].includes(known),
  };
}

const originArg = z.object({
  origin: z.string().describe('Origin of the page with the login form, for example https://github.com'),
});

// Vault reads: the broker builds data from its public view of each item (no passwords, codes or private details).
function replyData(res) {
  if (res.status !== 'ok' && res.data === undefined) return reply(res);
  if (res.status !== 'ok') {
    const r = reply(res);
    return { ...r, content: [...r.content, { type: 'text', text: JSON.stringify(res.data) }], structuredContent: { ...r.structuredContent, data: res.data } };
  }
  return { content: [{ type: 'text', text: JSON.stringify(res.data) }], structuredContent: { status: 'ok', data: res.data } };
}

const dataOut = z.object({ status: z.string(), data: z.any().optional() });

export function createServer() {
  const server = new McpServer({ name: 'blindfill', version: '0.1.0' }, { instructions: INSTRUCTIONS });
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
  server.registerTool(
    'save_login',
    {
      description:
        "Save a login for this origin to the person's Bitwarden. They approve with Touch ID and type the username and password into a Mac dialog; you never see them. Updates the saved login with the same username, keeping the old password in Bitwarden's history.",
      inputSchema: originArg,
      outputSchema: z.object({ status: z.string() }),
    },
    async ({ origin }) => reply(await ask('save', origin)),
  );
  server.registerTool(
    'delete_login',
    {
      description:
        "Move the person's saved Bitwarden login for exactly this origin to Bitwarden's trash (restorable for 30 days). They approve with Touch ID; if several logins match they pick one.",
      inputSchema: originArg,
      outputSchema: z.object({ status: z.string() }),
    },
    async ({ origin }) => reply(await ask('delete', origin)),
  );
  server.registerTool(
    'search_vault',
    {
      description:
        "Search the person's Bitwarden vault. Returns items with id, type, name, folder, websites, and for non-private items the username, notes, text fields and flags (has_password, has_totp, passkeys). Never passwords, codes, card or identity details. Private items (re-prompt ticked, or in the Private folder) show only name, folder and websites; you may move items into Private but never out.",
      inputSchema: z.object({
        query: z.string().max(200).optional().describe('Text to match in names, usernames and websites'),
        folder: z.string().max(200).optional().describe('Only items in this folder (by name)'),
      }),
      outputSchema: dataOut,
    },
    async ({ query, folder }) => replyData(await ask('search', undefined, { query, folder })),
  );
  server.registerTool(
    'vault_health',
    {
      description:
        "Check the person's Bitwarden vault: weak, reused and year-old passwords, logins missing a website or username, and duplicates (same site and username). Answers with item ids and names only, never passwords.",
      inputSchema: z.object({}),
      outputSchema: dataOut,
    },
    async () => replyData(await ask('health', undefined, {})),
  );
  const action = z.object({
    op: z.enum(['create_folder', 'rename_folder', 'delete_folder', 'move', 'rename', 'add_website', 'set_username', 'set_notes', 'trash', 'restore']),
    id: z.string().optional().describe('Item id from search_vault or list_trash'),
    name: z.string().optional().describe('New item or folder name'),
    folder: z.string().optional().describe("Folder name; '' for No Folder in move"),
    uri: z.string().optional(),
    username: z.string().optional(),
    notes: z.string().optional(),
  });
  server.registerTool(
    'organize',
    {
      description:
        "Change the person's Bitwarden vault in one batch: create_folder {name}, rename_folder {folder, name}, delete_folder {folder} (its logins move to No Folder), move {id, folder}, rename {id, name}, add_website {id, uri}, set_username {id, username}, set_notes {id, notes}, trash {id} (restorable 30 days), restore {id}. Every action is checked first; if any fails, nothing changes and the problems come back. Then the person approves the whole batch with one Touch ID. Never changes passwords, codes or passkeys; private items keep their username and notes.",
      inputSchema: z.object({ actions: z.array(action).min(1).max(50) }),
      outputSchema: dataOut,
    },
    async ({ actions }) => replyData(await ask('organize', undefined, { actions })),
  );
  const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/);
  server.registerTool(
    'save_secret',
    {
      description:
        "Store an API key or other secret in the person's Bitwarden vault without seeing it: after Touch ID, a Mac dialog asks the person to paste the value, and it is saved as the login item env:NAME (updated if it exists, old value kept in history). Never ask for the value in chat.",
      inputSchema: z.object({ name: envName.describe('Like OPENAI_API_KEY'), folder: z.string().max(200).optional().describe('Existing folder name') }),
    },
    async ({ name, folder }) => reply(await ask('save_secret', undefined, { name, folder })),
  );
  server.registerTool(
    'run_with_secret',
    {
      description:
        "Run one shell command (one line, /bin/sh -c, 2-minute limit) with the stored secret env:NAME in an environment variable, without seeing the secret. The person approves the exact command with Touch ID every time. The output comes back with the secret and its common encodings replaced by [secret]. Never write the secret to files or send it anywhere other than where the command needs it.",
      inputSchema: z.object({
        name: envName.describe('The secret, stored as env:NAME'),
        env_var: envName.optional().describe('Variable the command reads; defaults to name'),
        command: z.string().min(1).max(1000),
        cwd: z.string().max(1000).optional().describe('Absolute directory; defaults to home'),
      }),
      outputSchema: dataOut,
    },
    async ({ name, env_var, command, cwd }) => replyData(await ask('run', undefined, { name, env_var: env_var ?? name, command, cwd })),
  );
  server.registerTool(
    'list_trash',
    { description: "List items in Bitwarden's trash (public view plus the deletion date). Restore one with organize.", inputSchema: z.object({}), outputSchema: dataOut },
    async () => replyData(await ask('trash', undefined, {})),
  );
  server.registerTool(
    'list_folders',
    { description: "List the folders in the person's Bitwarden vault (id and name).", inputSchema: z.object({}), outputSchema: dataOut },
    async () => replyData(await ask('folders', undefined, {})),
  );
  return server;
}

void serveStdio(createServer);
