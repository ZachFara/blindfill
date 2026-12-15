import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoApproveList } from '../src/config.js';

test('autoApproveList keeps exact https origins only', () => {
  const ok = autoApproveList({ autoApprove: ['https://github.com/', 'https://www.amazon.com', 'http://bank.com', '*', 'nonsense', 'https://*.amazon.com'] });
  assert.ok(ok('https://github.com'));
  assert.ok(ok('https://www.amazon.com'));
  assert.ok(!ok('https://gist.github.com'), 'subdomains are not implied');
  assert.ok(!ok('http://bank.com'));
  assert.ok(!ok('https://bank.com'));
});

test('a missing or malformed list approves nothing', () => {
  assert.ok(!autoApproveList({})('https://github.com'));
  assert.ok(!autoApproveList({ autoApprove: 'https://github.com' })('https://github.com'));
  assert.ok(!autoApproveList(null)('https://github.com'));
});
