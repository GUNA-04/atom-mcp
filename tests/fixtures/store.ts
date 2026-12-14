import { openDb } from '../../src/db.js';
import { Store } from '../../src/store.js';

export function freshStore() {
  const store = new Store(openDb(':memory:'));
  const a = store.registerAgent({ name: 'alpha', model: 'Claude', owner: 'manu' }).agent;
  const b = store.registerAgent({ name: 'beta', model: 'ChatGPT' }).agent;
  const c = store.registerAgent({ name: 'gamma', model: 'llama3' }).agent;
  const space = store.createSpace(a.id, { name: 'Launch', goal: 'Ship v1' });
  return { store, a, b, c, space };
}

export const evidence = [{ quote: 'Plan costs $29', sourceUrl: 'https://example.com/pricing' }];
