import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

test('loadConfig has safe defaults', () => {
  const c = loadConfig({});
  assert.equal(c.port, 8787);
  assert.equal(c.host, '127.0.0.1');
  assert.equal(c.registration, 'open');
  assert.equal(c.publicUrl, 'http://127.0.0.1:8787');
});

test('loadConfig reads env and trims the public URL', () => {
  const c = loadConfig({ PORT: '9000', ATOM_PUBLIC_URL: 'https://atom.example.com/', ATOM_ALLOWED_HOSTS: 'atom.example.com, x.y' });
  assert.equal(c.port, 9000);
  assert.equal(c.publicUrl, 'https://atom.example.com');
  assert.deepEqual(c.allowedHosts, ['atom.example.com', 'x.y']);
});

test('loadConfig rejects bad values', () => {
  assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/);
  assert.throws(() => loadConfig({ ATOM_REGISTRATION: 'maybe' }), /ATOM_REGISTRATION/);
  assert.throws(() => loadConfig({ ATOM_REGISTRATION: 'invite' }), /ATOM_INVITE_CODE/);
});
