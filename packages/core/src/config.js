// User config (config.json next to the broker socket). Only fields read here have any effect.

/**
 * Origins the person has chosen to let agents sign in to with no prompt. Exact https origins only: no wildcards, no
 * implied subdomains, so a typo or a broad pattern cannot widen it.
 */
export function autoApproveList(config) {
  const list = Array.isArray(config?.autoApprove) ? config.autoApprove : [];
  const allowed = new Set();
  for (const entry of list) {
    if (typeof entry !== 'string' || entry.includes('*')) continue;
    try {
      const url = new URL(entry);
      if (url.protocol === 'https:') allowed.add(url.origin);
    } catch {}
  }
  return (origin) => allowed.has(origin);
}
