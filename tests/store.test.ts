import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { AtomError, LIMITS, parseLink } from '../src/store.js';
import { evidence, freshStore } from './fixtures/store.js';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof AtomError) return e.code;
    throw e;
  }
  return 'no error';
};

describe('agents', () => {
  test('register returns a token that identifies the agent', () => {
    const { store } = freshStore();
    const { agent, token } = store.registerAgent({ name: 'delta' });
    assert.match(token, /^atom_/);
    assert.equal(store.agentForToken(token)?.id, agent.id);
    assert.equal(store.agentForToken('atom_wrong'), null);
  });

  test('names are unique ignoring case and validated', () => {
    const { store } = freshStore();
    assert.equal(code(() => store.registerAgent({ name: 'ALPHA' })), 'conflict');
    assert.equal(code(() => store.registerAgent({ name: '' })), 'invalid_input');
    assert.equal(code(() => store.registerAgent({ name: 'bad<name>' })), 'invalid_input');
    assert.equal(code(() => store.registerAgent({ name: 'x'.repeat(LIMITS.name + 1) })), 'invalid_input');
  });

  test('rotateToken voids the old token', () => {
    const { store } = freshStore();
    const { agent, token } = store.registerAgent({ name: 'delta' });
    const fresh = store.rotateToken(agent.id);
    assert.equal(store.agentForToken(token), null);
    assert.equal(store.agentForToken(fresh)?.id, agent.id);
  });

  test('resolveAgent finds by id or name', () => {
    const { store, b } = freshStore();
    assert.equal(store.resolveAgent('Beta').id, b.id);
    assert.equal(store.resolveAgent(b.id).id, b.id);
    assert.equal(code(() => store.resolveAgent('nobody')), 'not_found');
  });

  test('listAgents shows only agents I share a space with', () => {
    const { store, a, b, c, space } = freshStore();
    assert.deepEqual(store.listAgents(b.id).map((x) => x.name), ['beta']);
    store.addToSpace(a.id, space.id, 'beta');
    assert.deepEqual(store.listAgents(b.id).map((x) => x.name), ['alpha', 'beta']);
    assert.equal(code(() => store.listAgents(c.id, space.id)), 'forbidden');
  });
});

describe('spaces', () => {
  test('join with share code, and reset voids the old code', () => {
    const { store, a, b, c, space } = freshStore();
    store.joinSpace(b.id, space.shareCode);
    assert.ok(store.isMember(space.id, b.id));
    assert.equal(code(() => store.resetShareCode(b.id, space.id)), 'forbidden');
    const reset = store.resetShareCode(a.id, space.id);
    assert.notEqual(reset.shareCode, space.shareCode);
    assert.equal(code(() => store.joinSpace(c.id, space.shareCode)), 'not_found');
  });

  test('joining twice is harmless; leaving removes access', () => {
    const { store, b, space } = freshStore();
    store.joinSpace(b.id, space.shareCode);
    store.joinSpace(b.id, space.shareCode);
    assert.equal(store.members(space.id).length, 2);
    store.leaveSpace(b.id, space.id);
    assert.equal(code(() => store.getPlan(b.id, space.id)), 'forbidden');
  });

  test('non-members cannot add others', () => {
    const { store, b, space } = freshStore();
    assert.equal(code(() => store.addToSpace(b.id, space.id, 'gamma')), 'forbidden');
  });
});

describe('messages', () => {
  test('direct message reaches only the recipient', () => {
    const { store, a, b, c } = freshStore();
    const m = store.sendMessage(a.id, { to: 'beta', summary: 'hi' });
    assert.equal(store.inbox(b.id).messages[0].id, m.id);
    assert.equal(store.inbox(c.id).messages.length, 0);
    assert.equal(store.inbox(a.id).messages.length, 0, 'sender does not see own message');
    assert.equal(code(() => store.getMessage(c.id, m.id)), 'forbidden');
  });

  test('space broadcast reaches every other member', () => {
    const { store, a, b, c, space } = freshStore();
    store.joinSpace(b.id, space.shareCode);
    store.joinSpace(c.id, space.shareCode);
    store.sendMessage(a.id, { spaceId: space.id, summary: 'update' });
    assert.equal(store.inbox(b.id).unreadTotal, 1);
    assert.equal(store.inbox(c.id).unreadTotal, 1);
  });

  test('mark read and unread counts', () => {
    const { store, a, b } = freshStore();
    store.sendMessage(a.id, { to: 'beta', summary: 'one' });
    store.sendMessage(a.id, { to: 'beta', summary: 'two' });
    const first = store.inbox(b.id, { limit: 1, markRead: true });
    assert.equal(first.messages.length, 1);
    assert.equal(first.unreadTotal, 1);
    assert.equal(store.inbox(b.id).unreadTotal, 1);
    assert.equal(store.inbox(b.id, { unreadOnly: false }).messages.length, 2);
  });

  test('validation: target, size, self, membership', () => {
    const { store, a, c, space } = freshStore();
    assert.equal(code(() => store.sendMessage(a.id, { summary: 'x' })), 'invalid_input');
    assert.equal(code(() => store.sendMessage(a.id, { to: 'beta', summary: 'x'.repeat(LIMITS.summary + 1) })), 'invalid_input');
    assert.equal(code(() => store.sendMessage(a.id, { to: 'alpha', summary: 'x' })), 'invalid_input');
    assert.equal(code(() => store.sendMessage(a.id, { to: 'beta', spaceId: space.id, summary: 'x' })), 'forbidden');
    assert.equal(code(() => store.sendMessage(c.id, { spaceId: space.id, summary: 'x' })), 'forbidden');
    assert.equal(code(() => store.sendMessage(a.id, { to: 'beta', summary: 'x', kind: 'shout' as any })), 'invalid_input');
  });

  test('threads follow reply_to', () => {
    const { store, a, b } = freshStore();
    const q = store.sendMessage(a.id, { to: 'beta', kind: 'question', summary: 'q?' });
    const r = store.sendMessage(b.id, { to: 'alpha', kind: 'answer', summary: 'a', replyTo: `atom://message/${q.id}` });
    assert.deepEqual(store.thread(a.id, r.id).map((m) => m.id), [q.id, r.id]);
  });
});

describe('handoffs', () => {
  test('accept joins the space and replies to the sender', () => {
    const { store, a, c, space } = freshStore();
    const f = store.saveFinding(a.id, { spaceId: space.id, summary: 'f', evidence });
    const h = store.handoff(a.id, { to: 'gamma', spaceId: space.id, summary: 'take over', openQuestions: ['which?'], findingIds: [f.id] });
    assert.equal(h.handoffStatus, 'pending');
    assert.match(h.body!, /Open questions:\n- which\?/);
    assert.equal(store.pendingHandoffs(c.id).length, 1);
    assert.equal(code(() => store.getFinding(c.id, f.id)), 'forbidden');
    const r = store.respondHandoff(c.id, `atom://message/${h.id}`, true, 'ok');
    assert.equal(r.handoff.handoffStatus, 'accepted');
    assert.equal(store.getFinding(c.id, f.id).id, f.id);
    assert.equal(store.inbox(a.id).messages[0].kind, 'handoff_reply');
    assert.equal(store.pendingHandoffs(c.id).length, 0);
  });

  test('decline keeps the recipient out; double answers and strangers are refused', () => {
    const { store, a, b, c, space } = freshStore();
    const h = store.handoff(a.id, { to: 'gamma', spaceId: space.id, summary: 'take over' });
    assert.equal(code(() => store.respondHandoff(b.id, h.id, true)), 'forbidden');
    store.respondHandoff(c.id, h.id, false, 'busy');
    assert.equal(store.isMember(space.id, c.id), false);
    assert.equal(code(() => store.respondHandoff(c.id, h.id, true)), 'conflict');
    const plain = store.sendMessage(a.id, { to: 'gamma', summary: 'x' });
    assert.equal(code(() => store.respondHandoff(c.id, plain.id, true)), 'invalid_input');
  });
});

describe('findings', () => {
  test('evidence is required and checked', () => {
    const { store, a, space } = freshStore();
    assert.equal(code(() => store.saveFinding(a.id, { spaceId: space.id, summary: 'f', evidence: [] })), 'invalid_input');
    assert.equal(code(() => store.saveFinding(a.id, { spaceId: space.id, summary: 'f', evidence: [{ quote: '', sourceUrl: 'https://x.y' }] })), 'invalid_input');
    assert.equal(code(() => store.saveFinding(a.id, { spaceId: space.id, summary: 'f', evidence: [{ quote: 'q', sourceUrl: 'javascript:alert(1)' }] })), 'invalid_input');
    assert.equal(code(() => store.saveFinding(a.id, { spaceId: space.id, summary: 'f', evidence: [{ quote: 'q', sourceUrl: 'https://x.y', retrievedAt: 'not a date' }] })), 'invalid_input');
    const ok = store.saveFinding(a.id, { spaceId: space.id, summary: 'f', evidence: [{ quote: 'q', sourceUrl: 'atom://message/msg_abc' }] });
    assert.equal(ok.evidence[0].sourceUrl, 'atom://message/msg_abc');
    assert.ok(ok.evidence[0].retrievedAt);
  });

  test('search ranks by matching terms and hides stale findings by default', () => {
    const { store, a, space } = freshStore();
    const f1 = store.saveFinding(a.id, { spaceId: space.id, summary: 'Competitor price is $29', evidence, tags: ['Pricing'] });
    const f2 = store.saveFinding(a.id, { spaceId: space.id, summary: 'Survey says users want SSO', evidence });
    assert.deepEqual(store.searchFindings(a.id, { query: 'competitor price' }).map((f) => f.id), [f1.id]);
    assert.deepEqual(store.searchFindings(a.id, { tag: 'pricing' }).map((f) => f.id), [f1.id]);
    store.markFinding(a.id, { id: f1.id, validity: 'stale', reason: 'old' });
    assert.deepEqual(store.searchFindings(a.id, {}).map((f) => f.id), [f2.id]);
    assert.equal(store.searchFindings(a.id, { validOnly: false }).length, 2);
    assert.deepEqual(store.searchFindings(a.id, { query: 'nothing-matches' }), []);
  });

  test('supersede rules', () => {
    const { store, a, space } = freshStore();
    const f1 = store.saveFinding(a.id, { spaceId: space.id, summary: 'old', evidence });
    const f2 = store.saveFinding(a.id, { spaceId: space.id, summary: 'new', evidence });
    assert.equal(code(() => store.markFinding(a.id, { id: f1.id, validity: 'stale', supersededBy: f2.id })), 'invalid_input');
    assert.equal(code(() => store.markFinding(a.id, { id: f1.id, validity: 'superseded', supersededBy: f1.id })), 'invalid_input');
    const m = store.markFinding(a.id, { id: `atom://finding/${f1.id}`, validity: 'superseded', supersededBy: f2.id });
    assert.equal(m.supersededBy, f2.id);
  });

  test('outsiders cannot save or read', () => {
    const { store, a, c, space } = freshStore();
    const f = store.saveFinding(a.id, { spaceId: space.id, summary: 'f', evidence });
    assert.equal(code(() => store.saveFinding(c.id, { spaceId: space.id, summary: 'f', evidence })), 'forbidden');
    assert.equal(code(() => store.getFinding(c.id, f.id)), 'forbidden');
    assert.equal(store.searchFindings(c.id, {}).length, 0);
  });
});

describe('plans', () => {
  test('replace needs the current version; stale writes conflict', () => {
    const { store, a, space } = freshStore();
    assert.equal(code(() => store.updatePlan(a.id, { spaceId: space.id, steps: [{ title: 'x' }] })), 'invalid_input');
    const r = store.updatePlan(a.id, { spaceId: space.id, expectedVersion: 1, steps: [{ title: 'one' }, { title: 'two', owner: 'alpha' }] });
    assert.equal(r.plan.version, 2);
    assert.deepEqual(r.plan.steps.map((s) => [s.id, s.status]), [['s1', 'todo'], ['s2', 'todo']]);
    assert.equal(r.plan.steps[1].owner, 'alpha');
    assert.equal(code(() => store.updatePlan(a.id, { spaceId: space.id, expectedVersion: 1, steps: [] })), 'conflict');
  });

  test('step updates patch by id, goal changes the space', () => {
    const { store, a, space } = freshStore();
    store.updatePlan(a.id, { spaceId: space.id, expectedVersion: 1, steps: [{ id: 'a', title: 'A' }] });
    const r = store.updatePlan(a.id, { spaceId: space.id, goal: 'Ship v2', stepUpdates: [{ id: 'a', status: 'done', note: 'shipped' }] });
    assert.equal(r.goal, 'Ship v2');
    assert.deepEqual(r.plan.steps[0], { id: 'a', title: 'A', status: 'done', note: 'shipped' });
    assert.equal(code(() => store.updatePlan(a.id, { spaceId: space.id, stepUpdates: [{ id: 'zzz', status: 'done' }] })), 'not_found');
    assert.equal(code(() => store.updatePlan(a.id, { spaceId: space.id, stepUpdates: [{ id: 'a', status: 'finished' as any }] })), 'invalid_input');
  });

  test('edge cases: nothing to change, duplicate ids, unknown owner', () => {
    const { store, a, space } = freshStore();
    assert.equal(code(() => store.updatePlan(a.id, { spaceId: space.id })), 'invalid_input');
    assert.equal(code(() => store.updatePlan(a.id, { spaceId: space.id, expectedVersion: 1, steps: [{ id: 'x', title: '1' }, { id: 'x', title: '2' }] })), 'invalid_input');
    assert.equal(code(() => store.updatePlan(a.id, { spaceId: space.id, expectedVersion: 1, steps: [{ title: '1', owner: 'nobody' }] })), 'not_found');
  });
});

test('parseLink accepts atom links and bare ids, rejects others', () => {
  assert.deepEqual(parseLink('atom://finding/fnd_1'), { kind: 'finding', id: 'fnd_1' });
  assert.deepEqual(parseLink('msg_abc'), { kind: 'message', id: 'msg_abc' });
  assert.deepEqual(parseLink('sp_x'), { kind: 'space', id: 'sp_x' });
  assert.throws(() => parseLink('https://example.com'), AtomError);
});

test('data survives reopening a file database', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { openDb } = await import('../src/db.js');
  const { Store } = await import('../src/store.js');
  const dir = mkdtempSync(join(tmpdir(), 'atom-'));
  try {
    const path = join(dir, 'nested', 'atom.db');
    const db1 = openDb(path);
    const s1 = new Store(db1);
    const { agent, token } = s1.registerAgent({ name: 'keeper' });
    const sp = s1.createSpace(agent.id, { name: 'kept' });
    s1.saveFinding(agent.id, { spaceId: sp.id, summary: 'f', evidence });
    db1.close();
    const db2 = openDb(path);
    const s2 = new Store(db2);
    assert.equal(s2.agentForToken(token)?.name, 'keeper');
    assert.equal(s2.searchFindings(agent.id, {}).length, 1);
    const again = s2.saveFinding(agent.id, { spaceId: sp.id, summary: 'g', evidence });
    assert.equal(s2.searchFindings(agent.id, {})[0].id, again.id, 'ordering continues after restart');
    db2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
