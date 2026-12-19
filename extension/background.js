// Service worker. Keeps a native messaging port to the broker (which also keeps this worker alive), receives one fill
// at a time, picks the tab, and injects the page functions. It stores nothing.

import { tamperCheck, fillInPage } from './page.js';

const HOST = 'com.blindfill.broker';
let port = null;
let retry = 0;

function connect() {
  const startedAt = Date.now();
  port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(() => {
    port = null;
    // A connection that lasted was healthy (the service restarted): retry fast. Quick failures back off.
    retry = Date.now() - startedAt > 10_000 ? 0 : Math.min(retry + 1, 6);
    setTimeout(connect, 1000 * 2 ** retry); // backoff up to about a minute
  });
}

async function pickTab(origin) {
  const tabs = (await chrome.tabs.query({})).filter((t) => {
    try {
      return new URL(t.url).origin === origin;
    } catch {
      return false;
    }
  });
  if (tabs.length === 0) return { status: 'no_tab' };
  if (tabs.length === 1) return { tab: tabs[0] };
  const [focused] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const hit = tabs.find((t) => t.id === focused?.id) ?? (tabs.filter((t) => t.active).length === 1 ? tabs.find((t) => t.active) : null);
  return hit ? { tab: hit } : { status: 'ambiguous_tab' };
}

async function fill(msg) {
  const picked = await pickTab(msg.origin);
  if (!picked.tab) return picked.status;
  const target = { tabId: picked.tab.id, frameIds: [0] };
  const [check] = await chrome.scripting.executeScript({ target, world: 'MAIN', func: tamperCheck });
  if (check?.result !== true) return 'tampered';
  const payload = { kind: msg.kind, origin: msg.origin, username: msg.username, password: msg.password, code: msg.code, holdMs: msg.holdMs ?? 0 };
  const [res] = await chrome.scripting.executeScript({ target, world: 'ISOLATED', func: fillInPage, args: [payload] });
  return typeof res?.result === 'string' ? res.result : 'error';
}

async function onMessage(msg) {
  if (msg?.type !== 'fill') return;
  retry = 0;
  let status;
  try {
    status = await fill(msg);
  } catch {
    status = 'error';
  }
  port?.postMessage({ id: msg.id, status });
}

chrome.runtime.onStartup.addListener(() => port || connect());
chrome.runtime.onInstalled.addListener(() => port || connect());
connect();
