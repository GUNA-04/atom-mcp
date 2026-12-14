import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brief, estimateTokens, fitToBudget } from '../src/budget.js';

test('estimateTokens is about four characters per token', () => {
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2);
  assert.equal(estimateTokens(''), 0);
});

test('brief keeps the first sentence and caps length', () => {
  assert.equal(brief('First one. Second one.'), 'First one.');
  assert.equal(brief('x'.repeat(200), 10).length, 10);
  assert.equal(brief('No full stop'), 'No full stop');
});

test('fitToBudget keeps everything without a budget', () => {
  const r = fitToBudget({ a: 1 }, [{ key: 'xs', items: [1, 2, 3] }], undefined);
  assert.deepEqual(r.context.xs, [1, 2, 3]);
  assert.deepEqual(r.omitted, {});
});

test('fitToBudget interleaves lists and counts what it leaves out', () => {
  const item = 'x'.repeat(40); // ~10 tokens each
  const r = fitToBudget({}, [{ key: 'a', items: [item, item, item] }, { key: 'b', items: [item, item, item] }], 40);
  assert.ok(r.tokens <= 40);
  assert.ok(r.context.a.length >= 1 && r.context.b.length >= 1, 'both lists get room');
  assert.equal(r.context.a.length + r.context.b.length + (r.omitted.a ?? 0) + (r.omitted.b ?? 0), 6);
});

test('fitToBudget with a budget below the fixed part keeps no items', () => {
  const r = fitToBudget({ big: 'y'.repeat(400) }, [{ key: 'a', items: ['z'] }], 10);
  assert.deepEqual(r.context.a, []);
  assert.equal(r.omitted.a, 1);
});
