import test from 'node:test';
import assert from 'node:assert/strict';
import { redactBody, redactHeaders, redactUrl } from '../extension/redaction.js';

test('network redaction hides sensitive headers and URL parameters', () => {
  const headers = redactHeaders({ Authorization: 'Bearer secret', Accept: 'application/json', Cookie: 'sid=secret' });
  assert.deepEqual(headers, { Authorization: '[REDACTED]', Accept: 'application/json', Cookie: '[REDACTED]' });
  const url = redactUrl('https://example.test/api?token=secret&view=full');
  assert.match(url, /token=%5BREDACTED%5D/);
  assert.match(url, /view=full/);
  assert.doesNotMatch(url, /secret/);
});

test('network redaction handles JSON and form-like bodies', () => {
  const json = redactBody(JSON.stringify({ token: 'secret', nested: { password: 'p', keep: 'yes' } }));
  assert.deepEqual(JSON.parse(json), { token: '[REDACTED]', nested: { password: '[REDACTED]', keep: 'yes' } });
  const form = redactBody('token=secret&mode=preview');
  assert.equal(form, 'token=[REDACTED]&mode=preview');
});
