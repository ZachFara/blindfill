// Best-effort removal of a secret from command output before an agent sees it. It catches the secret and its common
// encodings; a command written to transform the secret differently gets past it, which is why each run needs approval.

export function scrub(text, secret) {
  if (!secret) return text;
  const b = Buffer.from(secret, 'utf8');
  const b64 = b.toString('base64');
  const forms = new Set([secret, b64, b64.replace(/=+$/, ''), b.toString('base64url'), encodeURIComponent(secret), b.toString('hex'), b.toString('hex').toUpperCase()]);
  let out = text;
  for (const f of [...forms].sort((x, y) => y.length - x.length)) out = out.split(f).join('[secret]');
  return out;
}
