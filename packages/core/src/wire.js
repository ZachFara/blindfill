// Wire formats: Chrome native messaging frames and the MCP-to-broker request.

const MAX_FRAME = 1024 * 1024; // Chrome caps host-bound messages at 1 MB.

/** The only answers the broker ever gives the MCP side. None can carry a secret. */
export const STATUSES = [
  'ok',
  'submitted',
  'submitted_hold',
  'username_only',
  'saved',
  'deleted',
  'denied',
  'no_match',
  'no_code',
  'no_tab',
  'ambiguous_tab',
  'no_form',
  'origin_changed',
  'tampered',
  'locked',
  'no_extension',
  'busy',
  'error',
];

export function encodeNative(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  if (body.length > MAX_FRAME) throw new Error('native message too large');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

export class NativeDecoder {
  constructor(onMessage) {
    this.onMessage = onMessage;
    this.buf = Buffer.alloc(0);
  }

  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 4) {
      const len = this.buf.readUInt32LE(0);
      if (len > MAX_FRAME) throw new Error('native message too large');
      if (this.buf.length < 4 + len) return;
      const body = this.buf.subarray(4, 4 + len);
      this.buf = this.buf.subarray(4 + len);
      this.onMessage(JSON.parse(body.toString('utf8')));
    }
  }
}

const ORIGIN_OPS = ['login', 'code', 'save', 'delete'];
const str = (max, min = 0) => (v) => typeof v === 'string' && v.length >= min && v.length <= max;
const ID = (v) => typeof v === 'string' && /^[0-9a-f-]{8,64}$/i.test(v);
// Line breaks, control and text-direction characters could make an approval prompt read as something else.
export const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const line = (max, min = 0) => (v) => str(max, min)(v) && !UNSAFE.test(v);
const NAME = line(200, 1);
const NOTES = (v) => str(10_000)(v) && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(v);

/** Vault changes an agent may ask for. None reads or sets a password, code, passkey or the re-prompt flag. */
const ACTIONS = {
  create_folder: { name: NAME },
  rename_folder: { folder: NAME, name: NAME },
  delete_folder: { folder: NAME },
  move: { id: ID, folder: line(200) }, // '' means No Folder
  rename: { id: ID, name: NAME },
  add_website: { id: ID, uri: line(1000, 1) },
  set_username: { id: ID, username: line(200) },
  set_notes: { id: ID, notes: NOTES },
  trash: { id: ID },
  restore: { id: ID },
};

function validActions(actions) {
  if (!Array.isArray(actions) || actions.length < 1 || actions.length > 50) return null;
  const out = [];
  for (const a of actions) {
    const spec = ACTIONS[a?.op];
    if (!spec) return null;
    const clean = { op: a.op };
    for (const [k, ok] of Object.entries(spec)) {
      if (!ok(a[k])) return null;
      clean[k] = a[k];
    }
    out.push(clean);
  }
  return out;
}

const ENV = (v) => typeof v === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(v);
// One line, so the approval prompt shows exactly what runs.
const COMMAND = (v) => str(1000, 1)(v) && !/[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(v);
const ABSOLUTE = (v) => str(1000, 1)(v) && v.startsWith('/');

// op -> { arg: check }. Args may be left out unless listed in REQUIRED; `actions` is required for organize.
const ARG_OPS = {
  search: { query: str(200), folder: str(200) },
  folders: {},
  health: {},
  trash: {},
  organize: {},
  save_secret: { name: ENV, folder: str(200) },
  run: { name: ENV, env_var: ENV, command: COMMAND, cwd: ABSOLUTE },
};
const REQUIRED = { save_secret: ['name'], run: ['name', 'env_var', 'command'] };

/** Validate a request arriving on the broker socket. Returns a fresh object with known fields only. */
export function validateRequest(req) {
  if (!req || typeof req !== 'object') throw new Error('request must be an object');
  if (ORIGIN_OPS.includes(req.op)) {
    if (typeof req.origin !== 'string' || !req.origin) throw new Error('origin is required');
    return { op: req.op, origin: req.origin };
  }
  const allowed = ARG_OPS[req.op];
  if (!allowed) throw new Error('unknown op');
  const args = {};
  for (const [k, ok] of Object.entries(allowed)) {
    const v = req.args?.[k];
    if (v === undefined) {
      if (REQUIRED[req.op]?.includes(k)) throw new Error(`${k} is required`);
      continue;
    }
    if (!ok(v)) throw new Error(`${k} is not valid`);
    args[k] = v;
  }
  if (req.op === 'organize') {
    args.actions = validActions(req.args?.actions);
    if (!args.actions) throw new Error('actions: 1 to 50 known actions, each with all its fields');
  }
  return { op: req.op, args };
}
