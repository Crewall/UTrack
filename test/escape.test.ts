import assert from 'node:assert/strict';
import { test } from 'node:test';

// escape.ts touches browser globals at load: provide just enough of them.
(globalThis as Record<string, unknown>).location = new URL('http://localhost:8765/');
(globalThis as Record<string, unknown>).history = { replaceState() {} };
(globalThis as Record<string, unknown>).window = globalThis;
const { normalizeUrl } = await import('../src/client/escape.ts');

test('emergency page addresses are understood the way people type them', () => {
  assert.equal(normalizeUrl('example.com/report'), 'https://example.com/report');
  assert.equal(normalizeUrl('https://mail.example.com'), 'https://mail.example.com/');
  assert.equal(normalizeUrl('http://intranet/wiki'), 'http://intranet/wiki');
  assert.equal(normalizeUrl('intranet:8080/x'), 'http://intranet:8080/x');
  assert.equal(normalizeUrl('localhost:8899/report'), 'http://localhost:8899/report');
  assert.equal(normalizeUrl('192.168.1.5/jira'), 'http://192.168.1.5/jira');
  assert.equal(normalizeUrl('javascript:alert(1)'), null, 'never a script address');
  assert.equal(normalizeUrl('file:///etc/passwd'), null);
  assert.equal(normalizeUrl('   '), null);
});
