import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub } from '../src/scrub.js';

const KEY = 'sk-test-Abc123+/=xyz';

test('scrub removes the secret and its common encodings', () => {
  const b64 = Buffer.from(KEY).toString('base64');
  const forms = [KEY, b64, b64.replace(/=+$/, ''), Buffer.from(KEY).toString('base64url'), encodeURIComponent(KEY), Buffer.from(KEY).toString('hex'), Buffer.from(KEY).toString('hex').toUpperCase()];
  const out = scrub(`a ${forms.join(' b ')} c`, KEY);
  for (const f of forms) assert.ok(!out.includes(f), f);
  assert.match(out, /^a \[secret\] b /);
});

test('scrub leaves text alone when the secret is absent or empty', () => {
  assert.equal(scrub('hello', KEY), 'hello');
  assert.equal(scrub('hello', ''), 'hello');
});
