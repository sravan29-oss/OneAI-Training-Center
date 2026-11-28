import assert from 'node:assert/strict';
import test from 'node:test';
import { readAccessTokenExpiry } from '../shared/session.js';

test('client renewal reads a numeric JWT expiry and falls back for malformed tokens', () => {
  const accessToken = (payload: string) => 'header.' + Buffer.from(payload).toString('base64url') + '.signature';
  assert.equal(readAccessTokenExpiry(accessToken('{"exp":1500000}')), 1_500_000_000);
  assert.equal(readAccessTokenExpiry(accessToken('{"exp":"1500000"}')), 0);
  assert.equal(readAccessTokenExpiry(accessToken('{')), 0);
  assert.equal(readAccessTokenExpiry('header.%invalid%.signature'), 0);
  assert.equal(readAccessTokenExpiry(''), 0);
});
