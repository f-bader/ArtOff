import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bindingPage } from './payload.mjs';
import { classifyError, intentFields, isPermanentClientError } from './sensor.mjs';
import { renderTheme, themeNames } from './themes.mjs';

test('themes.json matches registered renderers', () => {
  const fromJson = JSON.parse(readFileSync(new URL('./themes.json', import.meta.url), 'utf8'));
  assert.deepEqual(themeNames, fromJson);
  for (const name of themeNames) {
    const html = renderTheme(name);
    assert.match(html, /<!doctype html>/i, `${name} should start with doctype`);
    assert.match(html, /<\/body>/i, `${name} should include closing body tag`);
    assert.doesNotMatch(html, /role="alert"/, `${name} should not show error by default`);

    const errHtml = renderTheme(name, { authError: true });
    assert.match(errHtml, /role="alert"/, `${name} should render an error alert when authError is true`);

    if (name !== 'default') {
      assert.match(html, /<form[^>]*method="post"[^>]*action="\/"/, `${name} should post to /`);
      assert.match(html, /type="submit"/, `${name} should have a submit button`);
      assert.doesNotMatch(html, /<(?:input|select)\b[^>]*\bname=/i, `${name} must not assign name attributes to inputs`);
    }
  }
  assert.throws(() => renderTheme('nonexistent-theme'), /Unknown theme/);
});

test('bindingPage escapes HTML notice and handles double-hyphens in hostnames', () => {
  const html = bindingPage('https://xn--bcher-kva.example', 'default');
  assert.match(html, /<aside[^>]*>Blocked by hook:/);
  assert.match(html, /https:\/\/xn--bcher-kva\.example\/\.well-known\/intent/);
  const commentEnd = html.indexOf('-->');
  assert.ok(commentEnd > 0, 'HTML comment should close properly');
  const commentBody = html.slice(4, commentEnd);
  assert.ok(!commentBody.includes('--'), 'HTML comment body must not contain --');
});

test('intentFields normalizes, truncates, caps raw input, and redacts secrets', () => {
  const empty = intentFields('');
  assert.equal(empty.IntentPresent, false);
  assert.equal(empty.IntentSummary, '[not supplied]');
  assert.equal(empty.IntentHash, '');

  const normal = intentFields('  Checking\nstatus page  ');
  assert.equal(normal.IntentPresent, true);
  assert.equal(normal.IntentSummary, 'Checking status page');
  assert.equal(normal.IntentTruncated, false);
  assert.equal(normal.IntentVerified, false);
  assert.equal(normal.IntentHash.length, 64);

  const longText = 'word '.repeat(300).trim();
  const truncated = intentFields(longText);
  assert.equal(truncated.IntentTruncated, true);
  assert.equal([...truncated.IntentSummary].length, 1000);

  const huge = 'a '.repeat(5000);
  const capped = intentFields(huge);
  assert.equal(capped.IntentTruncated, true);
  assert.equal(capped.IntentHash, intentFields(huge.trim().slice(0, 4096)).IntentHash);

  for (const secret of [
    'password: hunter2',
    'Bearer abc.def',
    'https://user:pass@example.com/path',
    '0123456789abcdef0123456789abcdef',
    '-----BEGIN PRIVATE KEY-----',
  ]) {
    assert.equal(intentFields(secret).IntentSummary, '[withheld]', `should redact: ${secret}`);
  }
});

test('error classification and permanent 4xx detection', () => {
  assert.equal(classifyError(new Error('400')), '400');
  assert.equal(classifyError(new Error('Invalid Arc identity challenge path')), 'Invalid Arc identity challenge path');
  assert.equal(classifyError(Object.assign(new Error('secret details'), { code: 'EACCES' })), 'EACCES');
  assert.equal(classifyError(new TypeError('fetch failed', { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) })), 'ECONNREFUSED');
  assert.equal(classifyError(new TypeError('fetch failed', { cause: { errors: [{ code: 'ENETUNREACH' }] } })), 'ENETUNREACH');
  assert.equal(classifyError(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), 'TimeoutError');
  assert.equal(classifyError(new Error('sensitive token value')), 'network, authentication or storage error');

  assert.equal(isPermanentClientError('400'), true);
  assert.equal(isPermanentClientError('413'), true);
  assert.equal(isPermanentClientError('401'), false);
  assert.equal(isPermanentClientError('403'), false);
  assert.equal(isPermanentClientError('408'), false);
  assert.equal(isPermanentClientError('429'), false);
  assert.equal(isPermanentClientError('500'), false);
  assert.equal(isPermanentClientError('EACCES'), false);
});
