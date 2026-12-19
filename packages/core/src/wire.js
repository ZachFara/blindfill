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
const ARG_OPS = { search: ['query', 'folder'], folders: [], health: [] }; // op -> allowed string args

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
  for (const k of allowed) {
    const v = req.args?.[k];
    if (v === undefined) continue;
    if (typeof v !== 'string' || v.length > 200) throw new Error(`${k} must be a string of at most 200 characters`);
    args[k] = v;
  }
  return { op: req.op, args };
}
