// What an agent may see of a vault item. Every read goes through publicView: it copies an allow-list of fields and
// never passwords, TOTP seeds, passkeys, hidden fields, password history, card, identity or SSH key details.

const TYPES = { 1: 'login', 2: 'note', 3: 'card', 4: 'identity', 5: 'ssh_key' };

export const isPrivateFolder = (name) => String(name ?? '').toLowerCase() === 'private';

/** Private: Bitwarden's "Master password re-prompt" is ticked, or the item is in a folder named Private. */
export function isPrivate(item, folders = {}) {
  return item?.reprompt === 1 || isPrivateFolder(folders[item?.folderId]);
}

export function publicView(item, folders = {}) {
  const login = item?.login ?? {};
  const view = {
    id: String(item?.id ?? ''),
    type: TYPES[item?.type] ?? 'other',
    name: String(item?.name ?? ''),
    folder: folders[item?.folderId] ?? null,
    websites: (login.uris ?? []).map((u) => u?.uri).filter((u) => typeof u === 'string' && u),
    private: isPrivate(item, folders),
  };
  if (view.private) return view;
  view.notes = String(item?.notes ?? '');
  if (view.type !== 'login') return view;
  return {
    ...view,
    username: String(login.username ?? ''),
    fields: (item.fields ?? []).filter((f) => f?.type === 0).map((f) => ({ name: String(f.name ?? ''), value: String(f.value ?? '') })),
    has_password: Boolean(login.password),
    has_totp: Boolean(login.totp),
    passkeys: (login.fido2Credentials ?? []).length,
    revised: item.revisionDate ?? null,
  };
}
