// Origin rules and vault item matching. Pure functions, no I/O.

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// Bitwarden URI match types.
const MATCH = { domain: 0, host: 1, startsWith: 2, exact: 3, regex: 4, never: 5 };

/** Parse an agent-supplied URL into a web origin, or throw. */
export function parseOrigin(input, { allowLocalhost = false } = {}) {
  let url;
  try {
    url = new URL(String(input));
  } catch {
    throw new Error('not a valid origin');
  }
  const local = url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !(allowLocalhost && local)) {
    throw new Error('origin must be https');
  }
  return url.origin;
}

function parseItemUri(uri) {
  const raw = String(uri ?? '').trim();
  if (!raw) return null;
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
}

/** Does one vault item URI entry ({uri, match}) cover this origin? */
export function uriMatches(entry, origin) {
  const match = entry?.match ?? MATCH.domain;
  if (match === MATCH.regex || match === MATCH.never) return false;
  const item = parseItemUri(entry?.uri);
  if (!item) return false;
  const page = new URL(origin);
  // Stricter than Bitwarden: the scheme must agree, so an http item never fills an https page or the reverse.
  if (item.protocol !== page.protocol) return false;
  switch (match) {
    case MATCH.domain:
      return page.hostname === item.hostname || page.hostname.endsWith(`.${item.hostname}`);
    case MATCH.host:
      return page.host === item.host;
    case MATCH.startsWith:
      // shortcut: we only know the origin, not the full page URL, so path prefixes never match; upgrade if needed.
      return `${origin}/`.startsWith(item.href) || origin === item.href;
    case MATCH.exact:
      return item.href.replace(/\/$/, '') === origin;
    default:
      return false;
  }
}

/** Login items with a password and at least one URI that covers the origin. */
export function selectItems(items, origin) {
  return (Array.isArray(items) ? items : []).filter(
    (it) =>
      it?.type === 1 &&
      typeof it.login?.password === 'string' &&
      it.login.password.length > 0 &&
      (it.login.uris ?? []).some((u) => uriMatches(u, origin)),
  );
}
