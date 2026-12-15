import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOrigin, uriMatches, selectItems } from '../src/origin.js';

test('parseOrigin accepts https and strips path', () => {
  assert.equal(parseOrigin('https://github.com/login?x=1'), 'https://github.com');
});

test('parseOrigin rejects http unless localhost is allowed', () => {
  assert.throws(() => parseOrigin('http://example.com'), /https/);
  assert.throws(() => parseOrigin('http://localhost:8080'), /https/);
  assert.equal(parseOrigin('http://localhost:8080/a', { allowLocalhost: true }), 'http://localhost:8080');
  assert.throws(() => parseOrigin('http://example.com', { allowLocalhost: true }), /https/);
});

test('parseOrigin rejects junk and non-web schemes', () => {
  assert.throws(() => parseOrigin('javascript:alert(1)'), /https/);
  assert.throws(() => parseOrigin('not a url'), /origin/);
});

test('domain match covers the host and its subdomains, not lookalikes', () => {
  assert.ok(uriMatches({ uri: 'https://github.com', match: null }, 'https://github.com'));
  assert.ok(uriMatches({ uri: 'github.com', match: null }, 'https://gist.github.com'));
  assert.ok(!uriMatches({ uri: 'https://github.com', match: null }, 'https://evilgithub.com'));
  assert.ok(!uriMatches({ uri: 'https://github.com', match: null }, 'https://github.com.evil.io'));
  assert.ok(!uriMatches({ uri: 'https://login.example.com', match: 0 }, 'https://example.com'));
});

test('host match needs the exact host and port', () => {
  assert.ok(uriMatches({ uri: 'https://a.example.com', match: 1 }, 'https://a.example.com'));
  assert.ok(!uriMatches({ uri: 'https://a.example.com', match: 1 }, 'https://b.a.example.com'));
  assert.ok(!uriMatches({ uri: 'https://a.example.com:8443', match: 1 }, 'https://a.example.com'));
});

test('starts-with and exact compare against the origin', () => {
  assert.ok(uriMatches({ uri: 'https://example.com', match: 2 }, 'https://example.com'));
  assert.ok(uriMatches({ uri: 'https://example.com/', match: 3 }, 'https://example.com'));
  assert.ok(!uriMatches({ uri: 'https://example.com/login', match: 3 }, 'https://example.com'));
});

test('regex and never do not match', () => {
  assert.ok(!uriMatches({ uri: '.*', match: 4 }, 'https://example.com'));
  assert.ok(!uriMatches({ uri: 'https://example.com', match: 5 }, 'https://example.com'));
});

test('an http item uri never matches an https origin and vice versa', () => {
  assert.ok(!uriMatches({ uri: 'http://example.com', match: 1 }, 'https://example.com'));
});

test('selectItems keeps only logins with a password whose uris match', () => {
  const items = [
    { id: '1', type: 1, login: { username: 'a', password: 'p', uris: [{ uri: 'https://github.com', match: null }] } },
    { id: '2', type: 1, login: { username: 'b', password: 'p', uris: [{ uri: 'https://evilgithub.com', match: null }] } },
    { id: '3', type: 2, login: null },
    { id: '4', type: 1, login: { username: 'c', password: null, uris: [{ uri: 'https://github.com', match: null }] } },
  ];
  assert.deepEqual(selectItems(items, 'https://github.com').map((i) => i.id), ['1']);
});
