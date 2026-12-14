import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact, redactDeep } from '../src/redact.js';

const on = { builtin: true, terms: [] };

test('built-in rules hide emails, phones, cards and keys', () => {
  const out = redact('Mail a.b@x.com, call +1 415 555 0100, card 4111 1111 1111 1111, key sk-abcdefghijklmnopqrstuv, password: hunter2', on);
  assert.ok(!out.includes('a.b@x.com') && out.includes('[redacted email]'));
  assert.ok(!out.includes('415 555') && !out.includes('4111'));
  assert.ok(!out.includes('sk-abc') && !out.includes('hunter2'));
});

test('ordinary prices and dates survive', () => {
  assert.equal(redact('Costs $29 per seat from 2026-12-14', on), 'Costs $29 per seat from 2026-12-14');
});

test('custom terms are hidden case-insensitively and treated literally', () => {
  assert.equal(redact('Meet at Rose Villa, rose villa!', { builtin: false, terms: ['Rose Villa'] }), 'Meet at [redacted], [redacted]!');
  assert.equal(redact('cost (a+b)', { builtin: false, terms: ['(a+b)'] }), 'cost [redacted]');
});

test('builtin off leaves text alone', () => {
  assert.equal(redact('x@y.com', { builtin: false, terms: [] }), 'x@y.com');
});

test('redactDeep keeps links and ids, redacts text', () => {
  const v = redactDeep({ link: 'atom://finding/fnd_x', summary: 'mail me@x.com', findings: ['atom://finding/fnd_1'], nested: [{ note: 'a@b.co' }] }, on);
  assert.equal(v.link, 'atom://finding/fnd_x');
  assert.deepEqual(v.findings, ['atom://finding/fnd_1']);
  assert.equal(v.summary, 'mail [redacted email]');
  assert.equal(v.nested[0].note, '[redacted email]');
});
