import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { AtomError, Store, type Finding } from '../src/store.js';
import { openDb } from '../src/db.js';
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

function setup() {
  const s = freshStore();
  const fam = s.store.createFamily(s.b.id, { name: 'Beta family' });
  s.store.joinFamily(s.c.id, fam.inviteCode);
  return { ...s, fam };
}

describe('families', () => {
  test('roles: only owner and admins manage; owner cannot leave or be removed', () => {
    const { store, b, c, a, fam } = setup();
    assert.equal(code(() => store.manageFamily(c.id, fam.id, 'add', 'alpha')), 'forbidden');
    store.manageFamily(b.id, fam.id, 'make_admin', 'gamma');
    store.manageFamily(c.id, fam.id, 'add', 'alpha');
    assert.equal(code(() => store.manageFamily(c.id, fam.id, 'remove', 'beta')), 'forbidden');
    assert.equal(code(() => store.manageFamily(c.id, fam.id, 'make_admin', 'alpha')), 'forbidden');
    assert.equal(code(() => store.leaveFamily(b.id, fam.id)), 'conflict');
    store.leaveFamily(a.id, fam.id);
    assert.equal(store.familyMembers(fam.id).length, 2);
    const reset = store.manageFamily(b.id, fam.id, 'reset_code');
    assert.notEqual(reset.inviteCode, fam.inviteCode);
    assert.equal(code(() => store.joinFamily(a.id, fam.inviteCode)), 'not_found');
  });

  test('family broadcast reaches members only, and members only may send', () => {
    const { store, a, b, c, fam } = setup();
    store.sendMessage(b.id, { familyId: fam.id, summary: 'hello family' });
    assert.equal(store.inbox(c.id).unreadTotal, 1);
    assert.equal(store.inbox(a.id).unreadTotal, 0);
    assert.equal(code(() => store.sendMessage(a.id, { familyId: fam.id, summary: 'x' })), 'forbidden');
    assert.equal(code(() => store.sendMessage(b.id, { familyId: fam.id, spaceId: 'sp_x', summary: 'x' })), 'invalid_input');
  });
});

describe('sharing levels', () => {
  const f = (over: Partial<Finding>): Finding => ({
    id: 'fnd_1', spaceId: 'sp', agentId: 'ag_author', summary: 's', details: null, evidence: [], tags: [], validity: 'current',
    validityReason: null, supersededBy: null, visibility: 'space', confidence: 'medium', expiresAt: null, createdAt: '', updatedAt: '', ...over,
  });
  const viewer = (level: 'summary' | 'selected' | 'full', tags: string[] = []) => Store.combineRules([{ level, tags, maxTokens: null }])!;

  test('findingView follows level, visibility and tags', () => {
    assert.equal(Store.findingView(f({}), { kind: 'member', agentId: 'x', role: 'member' }), 'full');
    assert.equal(Store.findingView(f({ visibility: 'private' }), { kind: 'member', agentId: 'x', role: 'owner' }), null);
    assert.equal(Store.findingView(f({ visibility: 'private' }), { kind: 'member', agentId: 'ag_author', role: 'member' }), 'full');
    assert.equal(Store.findingView(f({}), viewer('summary')), 'summary');
    assert.equal(Store.findingView(f({ visibility: 'private' }), viewer('full')), null);
    assert.equal(Store.findingView(f({}), viewer('selected')), null);
    assert.equal(Store.findingView(f({ visibility: 'shared' }), viewer('selected')), 'full');
    assert.equal(Store.findingView(f({ tags: ['food'] }), viewer('selected', ['food'])), 'full');
    assert.equal(Store.findingView(f({ tags: ['money'] }), viewer('summary', ['food'])), null);
    assert.equal(Store.findingView(f({}), viewer('full')), 'full');
    assert.equal(Store.findingView(f({ tags: ['money'] }), viewer('full', ['food'])), null);
  });

  test('combineRules picks the widest level and the loosest limits', () => {
    assert.equal(Store.combineRules([]), null);
    const r = Store.combineRules([
      { level: 'summary', tags: [], maxTokens: 100 },
      { level: 'full', tags: ['a'], maxTokens: 500 },
      { level: 'full', tags: ['b'], maxTokens: null },
    ])!;
    assert.deepEqual(r, { kind: 'viewer', agentId: undefined, level: 'full', tags: ['a', 'b'], maxTokens: null });
  });

  test('setSharing needs space owner/admin and family membership; none removes access', () => {
    const { store, a, b, c, space, fam } = setup();
    assert.equal(code(() => store.setSharing(a.id, { spaceId: space.id, familyId: fam.id, level: 'full' })), 'forbidden', 'not in family');
    store.manageFamily(b.id, fam.id, 'add', 'alpha');
    assert.equal(code(() => store.setSharing(a.id, { spaceId: space.id, familyId: fam.id, level: 'full', maxTokens: 50 })), 'invalid_input');
    store.setSharing(a.id, { spaceId: space.id, familyId: fam.id, level: 'summary' });
    assert.deepEqual(store.access(space.id, c.id), { kind: 'viewer', agentId: c.id, level: 'summary', tags: [], maxTokens: null });
    assert.equal(store.sharedWithMe(c.id)[0].via[0], 'Beta family');
    assert.equal(code(() => store.setSharing(c.id, { spaceId: space.id, familyId: fam.id, level: 'full' })), 'forbidden', 'viewers cannot widen');
    store.setSharing(a.id, { spaceId: space.id, familyId: fam.id, level: 'none' });
    assert.equal(store.access(space.id, c.id), null);
  });

  test('viewers read space messages only at level full', () => {
    const { store, a, b, c, space, fam } = setup();
    store.manageFamily(b.id, fam.id, 'add', 'alpha');
    const m = store.sendMessage(a.id, { spaceId: space.id, summary: 'space news' });
    store.setSharing(a.id, { spaceId: space.id, familyId: fam.id, level: 'selected' });
    assert.equal(code(() => store.getMessage(c.id, m.id)), 'forbidden');
    store.setSharing(a.id, { spaceId: space.id, familyId: fam.id, level: 'full' });
    assert.equal(store.getMessage(c.id, m.id).id, m.id);
    assert.equal(store.inbox(c.id).unreadTotal, 0, 'viewers are not spammed with space messages');
  });

  test('search includes shared spaces unless include_shared is false', () => {
    const { store, a, b, c, space, fam } = setup();
    store.manageFamily(b.id, fam.id, 'add', 'alpha');
    store.saveFinding(a.id, { spaceId: space.id, summary: 'Venue price list', evidence, visibility: 'shared' });
    store.setSharing(a.id, { spaceId: space.id, familyId: fam.id, level: 'selected' });
    assert.equal(store.searchFindings(c.id, { query: 'venue' }).length, 1);
    assert.equal(store.searchFindings(c.id, { query: 'venue', includeShared: false }).length, 0);
  });
});

describe('priorities, expiry, search, roles, audit', () => {
  test('expired messages disappear for recipients; senders still see them', async () => {
    const { store, a, b } = freshStore();
    const m = store.sendMessage(a.id, { to: 'beta', summary: 'soon gone', expiresInHours: 0.0001 });
    await new Promise((r) => setTimeout(r, 450));
    assert.equal(store.inbox(b.id).unreadTotal, 0);
    assert.equal(code(() => store.getMessage(b.id, m.id)), 'not_found');
    assert.equal(store.getMessage(a.id, m.id).id, m.id);
    assert.equal(code(() => store.sendMessage(a.id, { to: 'beta', summary: 'x', expiresInHours: -1 })), 'invalid_input');
  });

  test('expired findings turn stale', async () => {
    const { store, a, space } = freshStore();
    const f = store.saveFinding(a.id, { spaceId: space.id, summary: 'price today', evidence, expiresInHours: 0.0001 });
    await new Promise((r) => setTimeout(r, 450));
    const now = store.getFinding(a.id, f.id);
    assert.equal(now.validity, 'stale');
    assert.equal(now.validityReason, 'expired');
  });

  test('inbox orders unread by priority, and min priority filters', () => {
    const { store, a, b } = freshStore();
    store.sendMessage(a.id, { to: 'beta', summary: 'low', priority: 'low' });
    store.sendMessage(a.id, { to: 'beta', summary: 'urgent', priority: 'urgent' });
    store.sendMessage(a.id, { to: 'beta', summary: 'normal' });
    assert.deepEqual(store.inbox(b.id).messages.map((m) => m.summary), ['urgent', 'normal', 'low']);
    assert.equal(store.inbox(b.id, { minPriority: 'high' }).messages.length, 1);
    assert.equal(code(() => store.sendMessage(a.id, { to: 'beta', summary: 'x', priority: 'max' as any })), 'invalid_input');
  });

  test('searchMessages finds what I can read and nothing else', () => {
    const { store, a, b, c } = freshStore();
    store.sendMessage(a.id, { to: 'beta', summary: 'The venue deposit is due Friday' });
    assert.equal(store.searchMessages(b.id, { query: 'venue deposit' }).length, 1);
    assert.equal(store.searchMessages(a.id, { query: 'venue', from: 'alpha' }).length, 1);
    assert.equal(store.searchMessages(c.id, { query: 'venue' }).length, 0);
    assert.equal(code(() => store.searchMessages(b.id, { query: '!' })), 'invalid_input');
  });

  test('private findings stay with their author; visibility changes need author or admin', () => {
    const { store, a, b, space } = freshStore();
    store.joinSpace(b.id, space.shareCode);
    const p = store.saveFinding(b.id, { spaceId: space.id, summary: 'mine', evidence, visibility: 'private' });
    assert.equal(code(() => store.getFinding(a.id, p.id)), 'forbidden');
    const s = store.saveFinding(a.id, { spaceId: space.id, summary: 'ours', evidence });
    assert.equal(code(() => store.markFinding(b.id, { id: s.id, visibility: 'private' })), 'forbidden');
    assert.equal(store.markFinding(a.id, { id: s.id, visibility: 'shared' }).visibility, 'shared');
    assert.equal(code(() => store.markFinding(a.id, { id: s.id })), 'invalid_input');
  });

  test('space roles and ownership transfer', () => {
    const { store, a, b, c, space } = freshStore();
    store.joinSpace(b.id, space.shareCode);
    store.joinSpace(c.id, space.shareCode);
    assert.equal(code(() => store.manageSpaceMember(b.id, space.id, 'gamma', 'remove')), 'forbidden');
    store.manageSpaceMember(a.id, space.id, 'beta', 'make_admin');
    store.manageSpaceMember(b.id, space.id, 'gamma', 'remove');
    assert.equal(store.isMember(space.id, c.id), false);
    assert.equal(code(() => store.manageSpaceMember(b.id, space.id, 'alpha', 'remove')), 'forbidden');
    assert.equal(code(() => store.leaveSpace(a.id, space.id)), 'conflict');
    store.manageSpaceMember(a.id, space.id, 'beta', 'make_owner');
    assert.equal(store.spaceRole(space.id, b.id), 'owner');
    store.leaveSpace(a.id, space.id);
    assert.equal(store.members(space.id).length, 1);
  });

  test('audit log is scoped', () => {
    const { store, a, b, space } = freshStore();
    store.joinSpace(b.id, space.shareCode);
    assert.ok(store.auditLog(a.id, { spaceId: space.id }).some((e) => e.action === 'space.joined'));
    assert.equal(code(() => store.auditLog(b.id, { spaceId: space.id })), 'forbidden');
    assert.ok(store.auditLog(b.id).every((e) => e.agent === b.id));
  });

  test('redaction settings need owner or admin and are capped', () => {
    const { store, a, b, space } = freshStore();
    store.joinSpace(b.id, space.shareCode);
    assert.equal(code(() => store.setRedaction(b.id, space.id, { terms: ['x'] })), 'forbidden');
    assert.equal(code(() => store.setRedaction(a.id, space.id, { terms: Array.from({ length: 51 }, (_, i) => `t${i}`) })), 'invalid_input');
    const s = store.setRedaction(a.id, space.id, { terms: ['Rose Villa', 'Rose Villa'], builtin: false });
    assert.deepEqual([s.redactTerms, s.redactBuiltin], [['Rose Villa'], false]);
  });
});

test('a version 1 database upgrades in place and keeps its data', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'atom-v1-'));
  try {
    const path = join(dir, 'atom.db');
    const db1 = openDb(path);
    const s1 = new Store(db1);
    const { agent, token } = s1.registerAgent({ name: 'old' });
    const sp = s1.createSpace(agent.id, { name: 'old space' });
    s1.saveFinding(agent.id, { spaceId: sp.id, summary: 'old finding', evidence });
    db1.close();
    // Roll the file back to schema version 1, as a server from release 0.1.0 left it.
    const raw = new Database(path);
    raw.exec(`DROP TABLE families; DROP TABLE family_members; DROP TABLE sharing_rules; DROP TABLE audit_log;
      DROP TABLE oauth_clients; DROP TABLE oauth_codes; DROP TABLE oauth_tokens; DROP INDEX messages_family;
      ALTER TABLE spaces DROP COLUMN redact_terms; ALTER TABLE spaces DROP COLUMN redact_builtin;
      ALTER TABLE messages DROP COLUMN family_id; ALTER TABLE messages DROP COLUMN priority; ALTER TABLE messages DROP COLUMN expires_at;
      ALTER TABLE findings DROP COLUMN visibility; ALTER TABLE findings DROP COLUMN confidence; ALTER TABLE findings DROP COLUMN expires_at;
      UPDATE schema_version SET version = 1;`);
    raw.close();
    const db2 = openDb(path);
    const s2 = new Store(db2);
    assert.equal(s2.agentForToken(token)?.name, 'old');
    const [f] = s2.searchFindings(agent.id, {});
    assert.equal(f.visibility, 'space');
    assert.equal(f.confidence, 'medium');
    assert.equal(s2.getSpace(sp.id).redactBuiltin, true);
    s2.createFamily(agent.id, { name: 'new family' });
    db2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
