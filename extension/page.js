// Functions injected into the page by background.js. Each must be self-contained: Chrome serialises the function
// source, so nothing outside its body is available when it runs.

/**
 * Runs in the page's MAIN world before a fill. Refuses when the input value accessors have been replaced, which is
 * the direct way for page-level script (including script an agent planted) to read a filled password.
 * shortcut: toString can be spoofed and fetch/XHR wrappers are not checked (monitoring tools wrap them on many real
 * sites); upgrade to a pristine-realm comparison if a bypass is seen in practice.
 */
export function tamperCheck() {
  const native = (f) => typeof f === 'function' && /\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(f));
  const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  return Boolean(d) && native(d.get) && native(d.set) && native(Function.prototype.toString);
}

/**
 * Runs in the extension's ISOLATED world. Fills, submits and clears in one synchronous task, so no other script,
 * screenshot or DOM read can run while the secret is in the page (except the site's own event handlers).
 * Returns a status string only.
 */
export function fillInPage(p) {
  if (location.origin !== p.origin) return 'origin_changed';
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const set = (el, v) => setter.call(el, v);
  const usable = (el) => el && !el.disabled && !el.readOnly && el.getClientRects().length > 0;
  const fire = (el) => {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const all = (sel) => Array.from(document.querySelectorAll(sel)).filter(usable);
  const SUBMIT_WORDS = /sign ?in|log ?in|continue|next|submit|verify|confirm/i;

  const submit = (anchor) => {
    const form = anchor.form;
    if (form) {
      const btn = form.querySelector('button[type=submit], input[type=submit], button:not([type])');
      form.requestSubmit(btn && btn.form === form ? btn : undefined);
      return true;
    }
    for (let scope = anchor.parentElement; scope; scope = scope.parentElement) {
      const btn = Array.from(scope.querySelectorAll('button, [role=button], input[type=submit]')).find(
        (b) => usable(b) && SUBMIT_WORDS.test(b.textContent || b.value || b.getAttribute('aria-label') || ''),
      );
      if (btn) {
        btn.click();
        return true;
      }
    }
    return false;
  };

  const clearLater = (el, ms) => {
    const clear = () => {
      set(el, '');
      obs.disconnect();
      clearTimeout(timer);
    };
    const obs = new MutationObserver(() => {
      if (el.type !== 'password' || !el.isConnected) clear();
    });
    obs.observe(el, { attributes: true, attributeFilter: ['type'] });
    const timer = setTimeout(clear, ms);
  };

  if (p.kind === 'code') {
    const field =
      all('input[autocomplete="one-time-code"]')[0] ||
      all('input[type=text], input[type=tel], input[type=number], input:not([type])').find((el) =>
        /otp|totp|code|2fa|mfa|token|verif/i.test(`${el.name} ${el.id} ${el.getAttribute('aria-label') ?? ''} ${el.placeholder ?? ''}`),
      );
    if (!field) return 'no_form';
    set(field, p.code);
    fire(field);
    submit(field);
    set(field, '');
    return 'submitted';
  }

  const passwords = all('input[type=password]');
  const pw = passwords.find((el) => el.autocomplete !== 'new-password') ?? passwords[0];
  const userSel = 'input[autocomplete~="username"], input[autocomplete~="email"], input[type=email], input[type=text], input:not([type])';
  const users = all(userSel);
  const user = pw
    ? users.filter((u) => u.form === pw.form && u.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING).pop()
    : users.find((u) => /user|email|login|account/i.test(`${u.name} ${u.id} ${u.autocomplete} ${u.type}`)) ?? users[0];

  if (!pw) {
    if (!user || !p.username) return 'no_form';
    set(user, p.username);
    fire(user);
    submit(user);
    return 'username_only';
  }
  if (user && p.username) {
    set(user, p.username);
    fire(user);
  }
  set(pw, p.password);
  fire(pw);
  if (!submit(pw)) {
    set(pw, '');
    return 'no_form';
  }
  if (p.holdMs > 0 && pw.isConnected && pw.value) {
    clearLater(pw, p.holdMs);
    return 'submitted_hold';
  }
  set(pw, '');
  return 'submitted';
}
