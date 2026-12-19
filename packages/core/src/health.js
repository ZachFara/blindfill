// Vault health report over `bw list items` output. Every value is an item id: no names, usernames,
// passwords, hashes or lengths leave this function.

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const CLASSES = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/];

function hostname(uri) {
  const s = uri.trim();
  try {
    return new URL(s.includes('://') ? s : `https://${s}`).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

function groups(map) {
  return [...map.values()].filter((ids) => ids.length > 1);
}

function push(map, key, id) {
  const ids = map.get(key);
  if (!ids) map.set(key, [id]);
  else if (!ids.includes(id)) ids.push(id);
}

export function vaultHealth(items, { now = Date.now() } = {}) {
  const report = { weak: [], reused: [], old: [], missing_website: [], missing_username: [], duplicates: [] };
  const byPassword = new Map();
  const bySite = new Map();

  for (const item of items ?? []) {
    if (item?.type !== 1 || item.deletedDate) continue;
    const { id } = item;
    const login = item.login ?? {};
    const pw = login.password;
    const username = login.username ?? '';
    const uris = (login.uris ?? []).map((u) => u?.uri ?? '').filter((u) => u.trim());

    if (pw) {
      if (pw.length < 12 || CLASSES.filter((re) => re.test(pw)).length < 2) report.weak.push(id);
      push(byPassword, pw, id);
      const changed = Date.parse(login.passwordRevisionDate || item.revisionDate);
      if (now - changed > YEAR_MS) report.old.push(id);
    }
    if (!uris.length) report.missing_website.push(id);
    if (!username) report.missing_username.push(id);
    for (const uri of uris) {
      const host = hostname(uri);
      // JSON key keeps host and username apart without a separator that could collide
      if (host) push(bySite, JSON.stringify([host, username]), id);
    }
  }

  report.reused = groups(byPassword);
  const seen = new Set();
  for (const ids of groups(bySite)) {
    const key = ids.join('\n');
    if (seen.has(key)) continue;
    seen.add(key);
    report.duplicates.push(ids);
  }
  return report;
}
