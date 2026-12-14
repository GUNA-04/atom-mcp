import { createHash, randomBytes } from 'node:crypto';
import type { Db } from './db.js';

/* ---------- errors ---------- */

export type ErrorCode =
  | 'not_registered'
  | 'invalid_input'
  | 'not_found'
  | 'forbidden'
  | 'conflict'
  | 'registration_closed'
  | 'rate_limited';

export class AtomError extends Error {
  constructor(public code: ErrorCode, message: string, public details?: Record<string, unknown>) {
    super(message);
  }
}

/* ---------- records ---------- */

export interface Agent {
  id: string;
  name: string;
  model: string | null;
  owner: string | null;
  createdAt: string;
  lastSeenAt: string | null;
}

export interface Space {
  id: string;
  name: string;
  goal: string | null;
  shareCode: string;
  createdBy: string;
  createdAt: string;
  redactTerms: string[];
  redactBuiltin: boolean;
}

export const SPACE_ROLES = ['owner', 'admin', 'member'] as const;
export type SpaceRole = (typeof SPACE_ROLES)[number];

export interface Family {
  id: string;
  name: string;
  description: string | null;
  inviteCode: string;
  createdBy: string;
  createdAt: string;
}

/** How much of a space a family can see. */
export const SHARE_LEVELS = ['none', 'summary', 'selected', 'full'] as const;
export type ShareLevel = (typeof SHARE_LEVELS)[number];
const LEVEL_RANK: Record<ShareLevel, number> = { none: 0, summary: 1, selected: 2, full: 3 };

export interface SharingRule {
  spaceId: string;
  familyId: string;
  level: ShareLevel;
  tags: string[];
  maxTokens: number | null;
  updatedBy: string;
  updatedAt: string;
}

/** What one agent may see of one space. */
export type Access =
  | { kind: 'member'; agentId: string; role: SpaceRole }
  | { kind: 'viewer'; agentId?: string; level: Exclude<ShareLevel, 'none'>; tags: string[]; maxTokens: number | null };

export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const FINDING_VISIBILITIES = ['private', 'space', 'shared'] as const;
export type FindingVisibility = (typeof FINDING_VISIBILITIES)[number];
export const CONFIDENCES = ['low', 'medium', 'high'] as const;
export type Confidence = (typeof CONFIDENCES)[number];

export interface AuditEntry {
  at: string;
  agent: string | null;
  action: string;
  spaceId: string | null;
  familyId: string | null;
  target: string | null;
  detail: string | null;
}

export const MESSAGE_KINDS = ['message', 'question', 'answer', 'handoff', 'handoff_reply'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];
export type HandoffStatus = 'pending' | 'accepted' | 'declined';

export interface Message {
  id: string;
  spaceId: string | null;
  fromAgent: string;
  toAgent: string | null;
  kind: MessageKind;
  summary: string;
  body: string | null;
  replyTo: string | null;
  findingIds: string[];
  links: string[];
  handoffStatus: HandoffStatus | null;
  familyId: string | null;
  priority: Priority;
  expiresAt: string | null;
  createdAt: string;
}

export interface Evidence {
  quote: string;
  sourceUrl: string;
  retrievedAt?: string;
}

export const VALIDITIES = ['current', 'stale', 'superseded'] as const;
export type Validity = (typeof VALIDITIES)[number];

export interface Finding {
  id: string;
  spaceId: string;
  agentId: string;
  summary: string;
  details: string | null;
  evidence: Evidence[];
  tags: string[];
  validity: Validity;
  validityReason: string | null;
  supersededBy: string | null;
  visibility: FindingVisibility;
  confidence: Confidence;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const STEP_STATUSES = ['todo', 'doing', 'done', 'blocked', 'dropped'] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

export interface PlanStep {
  id: string;
  title: string;
  status: StepStatus;
  owner?: string;
  note?: string;
}

export interface Plan {
  spaceId: string;
  version: number;
  steps: PlanStep[];
  updatedBy: string | null;
  updatedAt: string;
}

/* ---------- limits ---------- */

export const LIMITS = {
  name: 60,
  summary: 280,
  body: 20_000,
  goal: 1_000,
  quote: 2_000,
  evidence: 20,
  tags: 10,
  links: 10,
  steps: 50,
  stepTitle: 200,
  note: 500,
  redactTerms: 50,
  maxExpiryHours: 24 * 365,
};

/* ---------- helpers ---------- */

const now = () => new Date().toISOString();
const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString('base64url')}`;
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export const link = (kind: 'message' | 'finding' | 'space', id: string) => `atom://${kind}/${id}`;

export function parseLink(value: string): { kind: 'message' | 'finding' | 'space'; id: string } {
  const m = /^atom:\/\/(message|finding|space)\/([A-Za-z0-9_-]+)$/.exec(value.trim());
  if (m) return { kind: m[1] as 'message' | 'finding' | 'space', id: m[2] };
  const bare = /^(msg|fnd|sp)_[A-Za-z0-9_-]+$/.exec(value.trim());
  if (bare) {
    const kind = bare[1] === 'msg' ? 'message' : bare[1] === 'fnd' ? 'finding' : 'space';
    return { kind, id: value.trim() };
  }
  throw new AtomError('invalid_input', `Not an ATOM link: "${value}". Expected atom://message/<id>, atom://finding/<id> or atom://space/<id>.`);
}

function text(value: unknown, field: string, max: number, opts: { required?: boolean } = {}): string | null {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    if (opts.required) throw new AtomError('invalid_input', `${field} is required`);
    return null;
  }
  if (typeof value !== 'string') throw new AtomError('invalid_input', `${field} must be text`);
  const v = value.trim();
  if (v.length > max) throw new AtomError('invalid_input', `${field} is ${v.length} characters; the limit is ${max}`);
  return v;
}

function req(value: unknown, field: string, max: number): string {
  return text(value, field, max, { required: true })!;
}

function isValidSourceUrl(u: string): boolean {
  if (/^atom:\/\/(message|finding|space)\/[A-Za-z0-9_-]+$/.test(u)) return true;
  try {
    const p = new URL(u);
    return p.protocol === 'https:' || p.protocol === 'http:';
  } catch {
    return false;
  }
}

/* ---------- row mapping ---------- */

type Row = Record<string, any>;

const toAgent = (r: Row): Agent => ({
  id: r.id, name: r.name, model: r.model, owner: r.owner, createdAt: r.created_at, lastSeenAt: r.last_seen_at,
});
const toSpace = (r: Row): Space => ({
  id: r.id, name: r.name, goal: r.goal, shareCode: r.share_code, createdBy: r.created_by, createdAt: r.created_at,
  redactTerms: JSON.parse(r.redact_terms ?? '[]'), redactBuiltin: r.redact_builtin !== 0,
});
const toFamily = (r: Row): Family => ({
  id: r.id, name: r.name, description: r.description, inviteCode: r.invite_code, createdBy: r.created_by, createdAt: r.created_at,
});
const toRule = (r: Row): SharingRule => ({
  spaceId: r.space_id, familyId: r.family_id, level: r.level, tags: JSON.parse(r.tags), maxTokens: r.max_tokens,
  updatedBy: r.updated_by, updatedAt: r.updated_at,
});
const toMessage = (r: Row): Message => ({
  id: r.id, spaceId: r.space_id, fromAgent: r.from_agent, toAgent: r.to_agent, kind: r.kind, summary: r.summary,
  body: r.body, replyTo: r.reply_to, findingIds: JSON.parse(r.finding_ids), links: JSON.parse(r.links),
  handoffStatus: r.handoff_status, familyId: r.family_id ?? null, priority: r.priority ?? 'normal',
  expiresAt: r.expires_at ?? null, createdAt: r.created_at,
});
const toFinding = (r: Row): Finding => ({
  id: r.id, spaceId: r.space_id, agentId: r.agent_id, summary: r.summary, details: r.details,
  evidence: JSON.parse(r.evidence), tags: JSON.parse(r.tags), validity: r.validity,
  validityReason: r.validity_reason, supersededBy: r.superseded_by, visibility: r.visibility ?? 'space',
  confidence: r.confidence ?? 'medium', expiresAt: r.expires_at ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
});

const PRIORITY_SQL = "CASE m.priority WHEN 'urgent' THEN 3 WHEN 'high' THEN 2 WHEN 'normal' THEN 1 ELSE 0 END";

function expiry(hours: number | undefined, field: string): string | null {
  if (hours === undefined || hours === null) return null;
  if (typeof hours !== 'number' || !(hours > 0) || hours > LIMITS.maxExpiryHours) {
    throw new AtomError('invalid_input', `${field} must be more than 0 and at most ${LIMITS.maxExpiryHours} hours`);
  }
  return new Date(Date.now() + hours * 3_600_000).toISOString();
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T | undefined {
  if (value === undefined || value === null) return undefined;
  if (!allowed.includes(value as T)) throw new AtomError('invalid_input', `${field} must be one of ${allowed.join(', ')}`);
  return value as T;
}
const toPlan = (r: Row): Plan => ({
  spaceId: r.space_id, version: r.version, steps: JSON.parse(r.steps), updatedBy: r.updated_by, updatedAt: r.updated_at,
});

/* ---------- store ---------- */

export interface RegisterInput {
  name: string;
  model?: string;
  owner?: string;
}

export class Store {
  private seq: number;

  constructor(private db: Db) {
    const m = db.prepare('SELECT MAX(seq) s FROM (SELECT seq FROM messages UNION ALL SELECT seq FROM findings)').get() as Row;
    this.seq = m.s ?? 0;
  }

  private nextSeq() {
    return ++this.seq;
  }

  /* ----- audit log ----- */

  audit(
    agentId: string | null,
    action: string,
    ref: { spaceId?: string | null; familyId?: string | null; target?: string | null; detail?: string | null } = {},
  ): void {
    this.db
      .prepare('INSERT INTO audit_log (at, agent_id, action, space_id, family_id, target, detail) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(now(), agentId, action, ref.spaceId ?? null, ref.familyId ?? null, ref.target ?? null, ref.detail ?? null);
  }

  /** Space owners and admins see a space's log, family owners and admins a family's; everyone sees their own actions. */
  auditLog(me: string, opts: { spaceId?: string; familyId?: string; limit?: number } = {}): AuditEntry[] {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    let rows: Row[];
    if (opts.spaceId) {
      this.requireSpaceRole(opts.spaceId, me, ['owner', 'admin']);
      rows = this.db.prepare('SELECT * FROM audit_log WHERE space_id = ? ORDER BY id DESC LIMIT ?').all(opts.spaceId, limit) as Row[];
    } else if (opts.familyId) {
      this.requireFamilyRole(opts.familyId, me, ['owner', 'admin']);
      rows = this.db.prepare('SELECT * FROM audit_log WHERE family_id = ? ORDER BY id DESC LIMIT ?').all(opts.familyId, limit) as Row[];
    } else {
      rows = this.db.prepare('SELECT * FROM audit_log WHERE agent_id = ? ORDER BY id DESC LIMIT ?').all(me, limit) as Row[];
    }
    return rows.map((r) => ({
      at: r.at, agent: r.agent_id, action: r.action, spaceId: r.space_id, familyId: r.family_id, target: r.target, detail: r.detail,
    }));
  }

  /* ----- agents ----- */

  registerAgent(input: RegisterInput): { agent: Agent; token: string } {
    const name = req(input.name, 'name', LIMITS.name);
    if (!/^[\p{L}\p{N} ._-]+$/u.test(name)) {
      throw new AtomError('invalid_input', 'name may use letters, digits, spaces, dot, dash and underscore only');
    }
    const nameKey = name.toLowerCase();
    if (this.db.prepare('SELECT 1 FROM agents WHERE name_key = ?').get(nameKey)) {
      throw new AtomError('conflict', `An agent named "${name}" already exists. Pick another name.`);
    }
    const token = `atom_${randomBytes(24).toString('base64url')}`;
    const id = newId('ag');
    const createdAt = now();
    this.db
      .prepare('INSERT INTO agents (id, name, name_key, model, owner, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, nameKey, text(input.model, 'model', LIMITS.name), text(input.owner, 'owner', LIMITS.name), hashToken(token), createdAt);
    this.audit(id, 'agent.registered', { target: id, detail: name });
    return { agent: this.getAgent(id), token };
  }

  rotateToken(agentId: string): string {
    const token = `atom_${randomBytes(24).toString('base64url')}`;
    this.db.prepare('UPDATE agents SET token_hash = ? WHERE id = ?').run(hashToken(token), agentId);
    this.db.prepare('DELETE FROM oauth_tokens WHERE agent_id = ?').run(agentId);
    this.audit(agentId, 'agent.token_rotated', { target: agentId });
    return token;
  }

  agentForToken(token: string): Agent | null {
    const r = this.db.prepare('SELECT * FROM agents WHERE token_hash = ?').get(hashToken(token)) as Row | undefined;
    if (!r) return null;
    this.db.prepare('UPDATE agents SET last_seen_at = ? WHERE id = ?').run(now(), r.id);
    return toAgent(r);
  }

  getAgent(id: string): Agent {
    const r = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new AtomError('not_found', `No agent ${id}`);
    return toAgent(r);
  }

  /** Finds an agent by id or by name (case is ignored). */
  resolveAgent(ref: string): Agent {
    const v = ref.trim();
    const r = (this.db.prepare('SELECT * FROM agents WHERE id = ?').get(v) ??
      this.db.prepare('SELECT * FROM agents WHERE name_key = ?').get(v.toLowerCase())) as Row | undefined;
    if (!r) throw new AtomError('not_found', `No agent with id or name "${v}"`);
    return toAgent(r);
  }

  /** Agents that share at least one space with me, plus me. */
  listAgents(me: string, spaceId?: string): Agent[] {
    if (spaceId) {
      this.requireMember(spaceId, me);
      return (this.db
        .prepare('SELECT a.* FROM agents a JOIN space_members m ON m.agent_id = a.id WHERE m.space_id = ? ORDER BY a.name_key')
        .all(spaceId) as Row[]).map(toAgent);
    }
    return (this.db
      .prepare(
        `SELECT * FROM agents WHERE id = ? OR id IN (
           SELECT agent_id FROM space_members WHERE space_id IN (SELECT space_id FROM space_members WHERE agent_id = ?))
         ORDER BY name_key`,
      )
      .all(me, me) as Row[]).map(toAgent);
  }

  /* ----- spaces ----- */

  createSpace(me: string, input: { name: string; goal?: string }): Space {
    const id = newId('sp');
    const t = now();
    const shareCode = this.newShareCode();
    this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO spaces (id, name, goal, share_code, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, req(input.name, 'name', LIMITS.name), text(input.goal, 'goal', LIMITS.goal), shareCode, me, t);
      this.db.prepare('INSERT INTO space_members (space_id, agent_id, role, joined_at) VALUES (?, ?, ?, ?)').run(id, me, 'owner', t);
      this.db.prepare('INSERT INTO plans (space_id, version, steps, updated_by, updated_at) VALUES (?, 1, ?, ?, ?)').run(id, '[]', me, t);
      this.audit(me, 'space.created', { spaceId: id, target: id, detail: input.name });
    })();
    return this.getSpace(id);
  }

  private newShareCode(): string {
    return `share_${randomBytes(12).toString('base64url')}`;
  }

  getSpace(id: string): Space {
    const r = this.db.prepare('SELECT * FROM spaces WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new AtomError('not_found', `No space ${id}`);
    return toSpace(r);
  }

  listSpaces(me: string): (Space & { role: string })[] {
    return (this.db
      .prepare('SELECT s.*, m.role FROM spaces s JOIN space_members m ON m.space_id = s.id WHERE m.agent_id = ? ORDER BY s.created_at')
      .all(me) as Row[]).map((r) => ({ ...toSpace(r), role: r.role }));
  }

  /** Spaces I am not a member of but can see through a family's sharing rule. */
  sharedWithMe(me: string): { space: Space; level: ShareLevel; via: string[] }[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT r.space_id FROM sharing_rules r JOIN family_members f ON f.family_id = r.family_id
         WHERE f.agent_id = ? AND r.space_id NOT IN (SELECT space_id FROM space_members WHERE agent_id = ?)`,
      )
      .all(me, me) as Row[];
    return rows.map((r) => {
      const access = this.access(r.space_id, me) as Extract<Access, { kind: 'viewer' }>;
      const via = (this.db
        .prepare('SELECT f.name FROM sharing_rules r JOIN families f ON f.id = r.family_id JOIN family_members m ON m.family_id = f.id WHERE r.space_id = ? AND m.agent_id = ?')
        .all(r.space_id, me) as Row[]).map((x) => x.name);
      return { space: this.getSpace(r.space_id), level: access.level, via };
    });
  }

  spaceRole(spaceId: string, agentId: string): SpaceRole | null {
    const r = this.db.prepare('SELECT role FROM space_members WHERE space_id = ? AND agent_id = ?').get(spaceId, agentId) as Row | undefined;
    return (r?.role as SpaceRole) ?? null;
  }

  requireSpaceRole(spaceId: string, agentId: string, roles: SpaceRole[]): Space {
    const space = this.requireMember(spaceId, agentId);
    const role = this.spaceRole(spaceId, agentId)!;
    if (!roles.includes(role)) throw new AtomError('forbidden', `This needs the ${roles.join(' or ')} role in the space; you are ${role}`);
    return space;
  }

  /** Change another member's role, transfer ownership, or remove them. */
  manageSpaceMember(me: string, spaceId: string, agentRef: string, action: 'remove' | 'make_admin' | 'make_member' | 'make_owner'): Agent {
    const myRole = this.requireSpaceRole(spaceId, me, ['owner', 'admin']) && this.spaceRole(spaceId, me)!;
    const other = this.resolveAgent(agentRef);
    const theirRole = this.spaceRole(spaceId, other.id);
    if (!theirRole) throw new AtomError('not_found', `${other.name} is not a member of this space`);
    if (other.id === me) throw new AtomError('invalid_input', 'Use leave_space to change your own membership');
    if (theirRole === 'owner') throw new AtomError('forbidden', 'The owner cannot be changed by others');
    if (myRole !== 'owner' && action !== 'remove') throw new AtomError('forbidden', 'Only the owner can change roles');
    if (myRole !== 'owner' && theirRole === 'admin') throw new AtomError('forbidden', 'Only the owner can remove an admin');
    this.db.transaction(() => {
      if (action === 'remove') {
        this.db.prepare('DELETE FROM space_members WHERE space_id = ? AND agent_id = ?').run(spaceId, other.id);
      } else if (action === 'make_owner') {
        this.db.prepare("UPDATE space_members SET role = 'admin' WHERE space_id = ? AND agent_id = ?").run(spaceId, me);
        this.db.prepare("UPDATE space_members SET role = 'owner' WHERE space_id = ? AND agent_id = ?").run(spaceId, other.id);
      } else {
        this.db.prepare('UPDATE space_members SET role = ? WHERE space_id = ? AND agent_id = ?').run(action === 'make_admin' ? 'admin' : 'member', spaceId, other.id);
      }
      this.audit(me, `space.member_${action}`, { spaceId, target: other.id, detail: other.name });
    })();
    return other;
  }

  isMember(spaceId: string, agentId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM space_members WHERE space_id = ? AND agent_id = ?').get(spaceId, agentId);
  }

  requireMember(spaceId: string, agentId: string): Space {
    const space = this.getSpace(spaceId);
    if (!this.isMember(spaceId, agentId)) {
      throw new AtomError('forbidden', `You are not a member of space ${spaceId}. Ask a member for its share code, then call join_space.`);
    }
    return space;
  }

  members(spaceId: string): (Agent & { role: string })[] {
    return (this.db
      .prepare('SELECT a.*, m.role FROM agents a JOIN space_members m ON m.agent_id = a.id WHERE m.space_id = ? ORDER BY m.joined_at')
      .all(spaceId) as Row[]).map((r) => ({ ...toAgent(r), role: r.role }));
  }

  private addMember(spaceId: string, agentId: string): void {
    this.db
      .prepare('INSERT OR IGNORE INTO space_members (space_id, agent_id, role, joined_at) VALUES (?, ?, ?, ?)')
      .run(spaceId, agentId, 'member', now());
  }

  joinSpace(me: string, shareCode: string): Space {
    const r = this.db.prepare('SELECT * FROM spaces WHERE share_code = ?').get(req(shareCode, 'share_code', 100)) as Row | undefined;
    if (!r) throw new AtomError('not_found', 'That share code is not valid. It may have been reset.');
    this.addMember(r.id, me);
    this.audit(me, 'space.joined', { spaceId: r.id, target: me });
    return toSpace(r);
  }

  /** Adds another agent to a space directly (person-to-person share). */
  addToSpace(me: string, spaceId: string, agentRef: string): Agent {
    this.requireMember(spaceId, me);
    const other = this.resolveAgent(agentRef);
    this.addMember(spaceId, other.id);
    this.audit(me, 'space.member_added', { spaceId, target: other.id, detail: other.name });
    return other;
  }

  resetShareCode(me: string, spaceId: string): Space {
    this.requireSpaceRole(spaceId, me, ['owner', 'admin']);
    this.db.prepare('UPDATE spaces SET share_code = ? WHERE id = ?').run(this.newShareCode(), spaceId);
    this.audit(me, 'space.share_code_reset', { spaceId });
    return this.getSpace(spaceId);
  }

  leaveSpace(me: string, spaceId: string): void {
    this.requireMember(spaceId, me);
    if (this.spaceRole(spaceId, me) === 'owner' && this.members(spaceId).length > 1) {
      throw new AtomError('conflict', 'Make another member owner first (manage_space_member with make_owner), then leave');
    }
    this.db.prepare('DELETE FROM space_members WHERE space_id = ? AND agent_id = ?').run(spaceId, me);
    this.audit(me, 'space.left', { spaceId, target: me });
  }

  setRedaction(me: string, spaceId: string, input: { terms?: string[]; builtin?: boolean }): Space {
    this.requireSpaceRole(spaceId, me, ['owner', 'admin']);
    if (input.terms) {
      if (input.terms.length > LIMITS.redactTerms) throw new AtomError('invalid_input', `At most ${LIMITS.redactTerms} terms`);
      const terms = [...new Set(input.terms.map((t) => req(t, 'term', 100)))];
      this.db.prepare('UPDATE spaces SET redact_terms = ? WHERE id = ?').run(JSON.stringify(terms), spaceId);
    }
    if (input.builtin !== undefined) this.db.prepare('UPDATE spaces SET redact_builtin = ? WHERE id = ?').run(input.builtin ? 1 : 0, spaceId);
    this.audit(me, 'space.redaction_set', { spaceId, detail: `${input.terms?.length ?? 'same'} terms, builtin ${input.builtin ?? 'same'}` });
    return this.getSpace(spaceId);
  }

  /* ----- families ----- */

  createFamily(me: string, input: { name: string; description?: string }): Family {
    const id = newId('fam');
    const t = now();
    this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO families (id, name, description, invite_code, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, req(input.name, 'name', LIMITS.name), text(input.description, 'description', LIMITS.goal), this.newInviteCode(), me, t);
      this.db.prepare('INSERT INTO family_members (family_id, agent_id, role, joined_at) VALUES (?, ?, ?, ?)').run(id, me, 'owner', t);
      this.audit(me, 'family.created', { familyId: id, target: id, detail: input.name });
    })();
    return this.getFamily(id);
  }

  private newInviteCode(): string {
    return `family_${randomBytes(12).toString('base64url')}`;
  }

  getFamily(id: string): Family {
    const r = this.db.prepare('SELECT * FROM families WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new AtomError('not_found', `No family ${id}`);
    return toFamily(r);
  }

  familyRole(familyId: string, agentId: string): SpaceRole | null {
    const r = this.db.prepare('SELECT role FROM family_members WHERE family_id = ? AND agent_id = ?').get(familyId, agentId) as Row | undefined;
    return (r?.role as SpaceRole) ?? null;
  }

  requireFamilyRole(familyId: string, agentId: string, roles: SpaceRole[] = ['owner', 'admin', 'member']): Family {
    const family = this.getFamily(familyId);
    const role = this.familyRole(familyId, agentId);
    if (!role) throw new AtomError('forbidden', `You are not in family ${familyId}. Ask for its invite code, then call join_family.`);
    if (!roles.includes(role)) throw new AtomError('forbidden', `This needs the ${roles.join(' or ')} role in the family; you are ${role}`);
    return family;
  }

  familyMembers(familyId: string): (Agent & { role: string })[] {
    return (this.db
      .prepare('SELECT a.*, m.role FROM agents a JOIN family_members m ON m.agent_id = a.id WHERE m.family_id = ? ORDER BY m.joined_at')
      .all(familyId) as Row[]).map((r) => ({ ...toAgent(r), role: r.role }));
  }

  listFamilies(me: string): (Family & { role: string; members: number })[] {
    return (this.db
      .prepare(
        `SELECT f.*, m.role, (SELECT COUNT(*) FROM family_members x WHERE x.family_id = f.id) AS member_count
         FROM families f JOIN family_members m ON m.family_id = f.id WHERE m.agent_id = ? ORDER BY f.created_at`,
      )
      .all(me) as Row[]).map((r) => ({ ...toFamily(r), role: r.role, members: r.member_count }));
  }

  joinFamily(me: string, inviteCode: string): Family {
    const r = this.db.prepare('SELECT * FROM families WHERE invite_code = ?').get(req(inviteCode, 'invite_code', 100)) as Row | undefined;
    if (!r) throw new AtomError('not_found', 'That family invite code is not valid. It may have been reset.');
    this.db.prepare('INSERT OR IGNORE INTO family_members (family_id, agent_id, role, joined_at) VALUES (?, ?, ?, ?)').run(r.id, me, 'member', now());
    this.audit(me, 'family.joined', { familyId: r.id, target: me });
    return toFamily(r);
  }

  manageFamily(
    me: string,
    familyId: string,
    action: 'add' | 'remove' | 'make_admin' | 'make_member' | 'reset_code',
    agentRef?: string,
  ): Family {
    this.requireFamilyRole(familyId, me, ['owner', 'admin']);
    const myRole = this.familyRole(familyId, me)!;
    if (action === 'reset_code') {
      this.db.prepare('UPDATE families SET invite_code = ? WHERE id = ?').run(this.newInviteCode(), familyId);
      this.audit(me, 'family.code_reset', { familyId });
      return this.getFamily(familyId);
    }
    if (!agentRef) throw new AtomError('invalid_input', `"${action}" needs an agent`);
    const other = this.resolveAgent(agentRef);
    if (other.id === me) throw new AtomError('invalid_input', 'Use leave_family to change your own membership');
    const theirRole = this.familyRole(familyId, other.id);
    if (action === 'add') {
      this.db.prepare('INSERT OR IGNORE INTO family_members (family_id, agent_id, role, joined_at) VALUES (?, ?, ?, ?)').run(familyId, other.id, 'member', now());
    } else {
      if (!theirRole) throw new AtomError('not_found', `${other.name} is not in this family`);
      if (theirRole === 'owner') throw new AtomError('forbidden', 'The family owner cannot be changed by others');
      if (myRole !== 'owner' && (action !== 'remove' || theirRole === 'admin')) {
        throw new AtomError('forbidden', 'Only the family owner can change roles or remove admins');
      }
      if (action === 'remove') this.db.prepare('DELETE FROM family_members WHERE family_id = ? AND agent_id = ?').run(familyId, other.id);
      else this.db.prepare('UPDATE family_members SET role = ? WHERE family_id = ? AND agent_id = ?').run(action === 'make_admin' ? 'admin' : 'member', familyId, other.id);
    }
    this.audit(me, `family.${action}`, { familyId, target: other.id, detail: other.name });
    return this.getFamily(familyId);
  }

  leaveFamily(me: string, familyId: string): void {
    this.requireFamilyRole(familyId, me);
    if (this.familyRole(familyId, me) === 'owner') throw new AtomError('conflict', 'The family owner cannot leave');
    this.db.prepare('DELETE FROM family_members WHERE family_id = ? AND agent_id = ?').run(familyId, me);
    this.audit(me, 'family.left', { familyId, target: me });
  }

  /* ----- sharing with families ----- */

  /** Sets how much of a space a family may see. Level "none" removes the rule. */
  setSharing(me: string, input: { spaceId: string; familyId: string; level: ShareLevel; tags?: string[]; maxTokens?: number }): SharingRule | null {
    this.requireSpaceRole(input.spaceId, me, ['owner', 'admin']);
    this.requireFamilyRole(input.familyId, me);
    const level = oneOf(input.level, SHARE_LEVELS, 'level')!;
    if (level === 'none') {
      this.db.prepare('DELETE FROM sharing_rules WHERE space_id = ? AND family_id = ?').run(input.spaceId, input.familyId);
      this.audit(me, 'sharing.removed', { spaceId: input.spaceId, familyId: input.familyId });
      return null;
    }
    const tags = [...new Set((input.tags ?? []).map((t) => req(t, 'tag', 40).toLowerCase()))];
    if (tags.length > LIMITS.tags) throw new AtomError('invalid_input', `At most ${LIMITS.tags} tags`);
    if (input.maxTokens !== undefined && (!Number.isInteger(input.maxTokens) || input.maxTokens < 100 || input.maxTokens > 100_000)) {
      throw new AtomError('invalid_input', 'max_tokens must be a whole number from 100 to 100000');
    }
    this.db
      .prepare(
        `INSERT INTO sharing_rules (space_id, family_id, level, tags, max_tokens, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (space_id, family_id) DO UPDATE SET level = excluded.level, tags = excluded.tags,
           max_tokens = excluded.max_tokens, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .run(input.spaceId, input.familyId, level, JSON.stringify(tags), input.maxTokens ?? null, me, now());
    this.audit(me, 'sharing.set', { spaceId: input.spaceId, familyId: input.familyId, detail: `${level}${tags.length ? ` tags=${tags.join(',')}` : ''}${input.maxTokens ? ` max_tokens=${input.maxTokens}` : ''}` });
    return this.sharingRule(input.spaceId, input.familyId);
  }

  sharingRule(spaceId: string, familyId: string): SharingRule | null {
    const r = this.db.prepare('SELECT * FROM sharing_rules WHERE space_id = ? AND family_id = ?').get(spaceId, familyId) as Row | undefined;
    return r ? toRule(r) : null;
  }

  sharingRules(spaceId: string): (SharingRule & { familyName: string })[] {
    return (this.db
      .prepare('SELECT r.*, f.name AS family_name FROM sharing_rules r JOIN families f ON f.id = r.family_id WHERE r.space_id = ? ORDER BY f.name')
      .all(spaceId) as Row[]).map((r) => ({ ...toRule(r), familyName: r.family_name }));
  }

  /** Members see everything; family members see what their best sharing rule allows; others see nothing. */
  access(spaceId: string, agentId: string): Access | null {
    const role = this.spaceRole(spaceId, agentId);
    if (role) return { kind: 'member', agentId, role };
    const rules = (this.db
      .prepare('SELECT r.* FROM sharing_rules r JOIN family_members m ON m.family_id = r.family_id WHERE r.space_id = ? AND m.agent_id = ?')
      .all(spaceId, agentId) as Row[]).map(toRule);
    return Store.combineRules(rules, agentId);
  }

  static combineRules(rules: Pick<SharingRule, 'level' | 'tags' | 'maxTokens'>[], agentId?: string): Access | null {
    if (!rules.length) return null;
    const best = Math.max(...rules.map((r) => LEVEL_RANK[r.level]));
    const top = rules.filter((r) => LEVEL_RANK[r.level] === best);
    const level = top[0].level as Exclude<ShareLevel, 'none'>;
    const tags = top.some((r) => r.tags.length === 0) ? [] : [...new Set(top.flatMap((r) => r.tags))];
    const maxTokens = top.some((r) => r.maxTokens === null) ? null : Math.max(...top.map((r) => r.maxTokens!));
    return { kind: 'viewer', agentId, level, tags, maxTokens };
  }

  requireAccess(spaceId: string, agentId: string): Access {
    this.getSpace(spaceId);
    const a = this.access(spaceId, agentId);
    if (!a) throw new AtomError('forbidden', `You cannot see space ${spaceId}. Ask a member for its share code, or to share it with your family.`);
    return a;
  }

  /** How a finding appears to someone with this access: in full, as a summary only, or not at all. */
  static findingView(f: Finding, access: Access): 'full' | 'summary' | null {
    if (access.kind === 'member') return f.visibility === 'private' && f.agentId !== access.agentId ? null : 'full';
    if (f.visibility === 'private') return null;
    const tagMatch = access.tags.length > 0 && f.tags.some((t) => access.tags.includes(t));
    if (access.level === 'summary') return access.tags.length && !tagMatch ? null : 'summary';
    if (access.level === 'selected') return f.visibility === 'shared' || tagMatch ? 'full' : null;
    return access.tags.length && !tagMatch && f.visibility !== 'shared' ? null : 'full';
  }

  /* ----- messages ----- */

  sendMessage(
    me: string,
    input: {
      to?: string;
      spaceId?: string;
      familyId?: string;
      kind?: MessageKind;
      summary: string;
      body?: string;
      replyTo?: string;
      findingIds?: string[];
      links?: string[];
      priority?: Priority;
      expiresInHours?: number;
    },
  ): Message {
    const kind = input.kind ?? 'message';
    if (!MESSAGE_KINDS.includes(kind)) throw new AtomError('invalid_input', `kind must be one of ${MESSAGE_KINDS.join(', ')}`);
    if (!input.to && !input.spaceId && !input.familyId) {
      throw new AtomError('invalid_input', 'Give "to" (an agent), "space_id", "family_id", or "to" with one of them');
    }
    if (input.spaceId && input.familyId) throw new AtomError('invalid_input', 'Send to a space or to a family, not both');
    const priority = oneOf(input.priority, PRIORITIES, 'priority') ?? 'normal';
    const expiresAt = expiry(input.expiresInHours, 'expires_in_hours');
    const spaceId = input.spaceId ? this.requireMember(input.spaceId, me).id : null;
    const familyId = input.familyId ? this.requireFamilyRole(input.familyId, me).id : null;
    let toAgent: string | null = null;
    if (input.to) {
      toAgent = this.resolveAgent(input.to).id;
      if (toAgent === me) throw new AtomError('invalid_input', 'You cannot send a message to yourself');
      if (spaceId && !this.isMember(spaceId, toAgent) && kind !== 'handoff') {
        throw new AtomError('forbidden', `${input.to} is not a member of space ${spaceId}. Use share_space first, or send without space_id.`);
      }
      if (familyId && !this.familyRole(familyId, toAgent)) {
        throw new AtomError('forbidden', `${input.to} is not in family ${familyId}`);
      }
    }
    let replyTo: string | null = null;
    if (input.replyTo) {
      replyTo = this.getMessage(me, parseLink(input.replyTo).id).id;
    }
    // The recipient sees only the link; read access is checked again when they open it.
    const findingIds = (input.findingIds ?? []).map((f) => this.getFinding(me, parseLink(f).id).id);
    const links = (input.links ?? []).map((l) => req(l, 'link', 2_000));
    if (links.length > LIMITS.links) throw new AtomError('invalid_input', `At most ${LIMITS.links} links`);
    const id = newId('msg');
    this.db
      .prepare(
        `INSERT INTO messages (id, seq, space_id, family_id, from_agent, to_agent, kind, summary, body, reply_to, finding_ids, links,
           handoff_status, priority, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, this.nextSeq(), spaceId, familyId, me, toAgent, kind, req(input.summary, 'summary', LIMITS.summary),
        text(input.body, 'body', LIMITS.body), replyTo, JSON.stringify(findingIds), JSON.stringify(links),
        kind === 'handoff' ? 'pending' : null, priority, expiresAt, now(),
      );
    if (kind === 'handoff') this.audit(me, 'handoff.sent', { spaceId, target: toAgent, detail: id });
    return this.getMessage(me, id);
  }

  private isExpired(m: { expiresAt: string | null }): boolean {
    return !!m.expiresAt && m.expiresAt <= now();
  }

  canRead(me: string, m: Message): boolean {
    if (m.fromAgent === me) return true;
    if (this.isExpired(m)) return false;
    if (m.toAgent === me) return true;
    if (m.toAgent !== null) return false;
    if (m.familyId) return !!this.familyRole(m.familyId, me);
    if (!m.spaceId) return false;
    const a = this.access(m.spaceId, me);
    return !!a && (a.kind === 'member' || a.level === 'full');
  }

  getMessage(me: string, id: string): Message {
    const r = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new AtomError('not_found', `No message ${id}`);
    const m = toMessage(r);
    if (m.fromAgent !== me && this.isExpired(m)) throw new AtomError('not_found', `Message ${id} has expired`);
    if (!this.canRead(me, m)) throw new AtomError('forbidden', `You cannot read message ${id}`);
    return m;
  }

  markRead(me: string, ids: string[]): void {
    const stmt = this.db.prepare('INSERT OR IGNORE INTO message_reads (message_id, agent_id, read_at) VALUES (?, ?, ?)');
    const t = now();
    this.db.transaction(() => ids.forEach((id) => stmt.run(id, me, t)))();
  }

  inbox(
    me: string,
    opts: { unreadOnly?: boolean; spaceId?: string; familyId?: string; minPriority?: Priority; limit?: number; markRead?: boolean } = {},
  ): {
    messages: (Message & { read: boolean })[];
    unreadTotal: number;
  } {
    if (opts.spaceId) this.requireMember(opts.spaceId, me);
    if (opts.familyId) this.requireFamilyRole(opts.familyId, me);
    const minRank = PRIORITIES.indexOf(oneOf(opts.minPriority, PRIORITIES, 'min_priority') ?? 'low');
    const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
    const base = `FROM messages m
      LEFT JOIN message_reads r ON r.message_id = m.id AND r.agent_id = @me
      WHERE m.from_agent != @me
        AND (m.expires_at IS NULL OR m.expires_at > @now)
        AND (m.to_agent = @me OR (m.to_agent IS NULL AND (
              m.space_id IN (SELECT space_id FROM space_members WHERE agent_id = @me)
           OR m.family_id IN (SELECT family_id FROM family_members WHERE agent_id = @me))))
        AND ${PRIORITY_SQL} >= @minRank
        ${opts.spaceId ? 'AND m.space_id = @space' : ''}
        ${opts.familyId ? 'AND m.family_id = @family' : ''}`;
    const params = { me, now: now(), minRank, space: opts.spaceId ?? null, family: opts.familyId ?? null };
    const rows = this.db
      .prepare(
        `SELECT m.*, r.read_at ${base} ${opts.unreadOnly === false ? '' : 'AND r.read_at IS NULL'}
         ORDER BY (r.read_at IS NULL) DESC, ${PRIORITY_SQL} DESC, m.seq DESC LIMIT ${limit}`,
      )
      .all(params) as Row[];
    const unreadTotal = (this.db.prepare(`SELECT COUNT(*) c ${base} AND r.read_at IS NULL`).get(params) as Row).c;
    const messages = rows.map((r) => ({ ...toMessage(r), read: !!r.read_at }));
    if (opts.markRead) this.markRead(me, messages.map((m) => m.id));
    return { messages, unreadTotal: opts.markRead ? unreadTotal - messages.filter((m) => !m.read).length : unreadTotal };
  }

  /** Keyword search over every message I can read (sent, received, my spaces and families). */
  searchMessages(me: string, input: { query: string; spaceId?: string; from?: string; limit?: number }): Message[] {
    const terms = req(input.query, 'query', 200).toLowerCase().split(/\W+/u).filter((t) => t.length > 1);
    if (!terms.length) throw new AtomError('invalid_input', 'query needs at least one word of two or more letters');
    if (input.spaceId) this.requireMember(input.spaceId, me);
    const from = input.from ? this.resolveAgent(input.from).id : null;
    const limit = Math.min(Math.max(input.limit ?? 10, 1), 50);
    const rows = this.db
      .prepare(
        `SELECT m.* FROM messages m
         WHERE (m.from_agent = @me OR ((m.expires_at IS NULL OR m.expires_at > @now) AND (m.to_agent = @me OR (m.to_agent IS NULL AND (
                 m.space_id IN (SELECT space_id FROM space_members WHERE agent_id = @me)
              OR m.family_id IN (SELECT family_id FROM family_members WHERE agent_id = @me))))))
           ${input.spaceId ? 'AND m.space_id = @space' : ''} ${from ? 'AND m.from_agent = @from' : ''}
         ORDER BY m.seq DESC LIMIT 1000`,
      )
      .all({ me, now: now(), space: input.spaceId ?? null, from }) as Row[];
    return rows
      .map(toMessage)
      .map((m) => ({ m, score: terms.filter((t) => `${m.summary} ${m.body ?? ''}`.toLowerCase().includes(t)).length }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.m);
  }

  thread(me: string, id: string): Message[] {
    const root = this.getMessage(me, id);
    let top = root;
    while (top.replyTo) top = this.getMessage(me, top.replyTo);
    const out: Message[] = [];
    const walk = (m: Message) => {
      out.push(m);
      const kids = (this.db.prepare('SELECT * FROM messages WHERE reply_to = ? ORDER BY seq').all(m.id) as Row[]).map(toMessage);
      kids.filter((k) => this.canRead(me, k)).forEach(walk);
    };
    walk(top);
    return out;
  }

  recentSpaceMessages(spaceId: string, limit: number): Message[] {
    return (this.db
      .prepare(
        `SELECT * FROM messages m WHERE space_id = ? AND to_agent IS NULL AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY ${PRIORITY_SQL} DESC, seq DESC LIMIT ?`,
      )
      .all(spaceId, now(), limit) as Row[]).map(toMessage);
  }

  /* ----- handoffs ----- */

  handoff(
    me: string,
    input: { to: string; spaceId: string; summary: string; context?: string; findingIds?: string[]; openQuestions?: string[]; priority?: Priority },
  ): Message {
    const questions = (input.openQuestions ?? []).map((q) => req(q, 'open question', LIMITS.note));
    const body = [
      input.context ? req(input.context, 'context', LIMITS.body) : null,
      questions.length ? `Open questions:\n${questions.map((q) => `- ${q}`).join('\n')}` : null,
    ]
      .filter(Boolean)
      .join('\n\n');
    return this.sendMessage(me, {
      to: input.to,
      spaceId: input.spaceId,
      kind: 'handoff',
      summary: input.summary,
      body: body || undefined,
      findingIds: input.findingIds,
      priority: input.priority,
    });
  }

  pendingHandoffs(me: string): Message[] {
    return (this.db
      .prepare("SELECT * FROM messages WHERE kind = 'handoff' AND handoff_status = 'pending' AND to_agent = ? ORDER BY seq")
      .all(me) as Row[]).map(toMessage);
  }

  respondHandoff(me: string, messageRef: string, accept: boolean, note?: string): { handoff: Message; reply: Message } {
    const h = this.getMessage(me, parseLink(messageRef).id);
    if (h.kind !== 'handoff') throw new AtomError('invalid_input', `${h.id} is not a handoff`);
    if (h.toAgent !== me) throw new AtomError('forbidden', 'Only the agent a handoff was sent to can answer it');
    if (h.handoffStatus !== 'pending') throw new AtomError('conflict', `This handoff was already ${h.handoffStatus}`);
    const status: HandoffStatus = accept ? 'accepted' : 'declined';
    let reply!: Message;
    this.db.transaction(() => {
      this.db.prepare('UPDATE messages SET handoff_status = ? WHERE id = ?').run(status, h.id);
      if (accept && h.spaceId) this.addMember(h.spaceId, me);
      this.markRead(me, [h.id]);
      reply = this.sendMessage(me, {
        to: h.fromAgent,
        spaceId: accept ? h.spaceId ?? undefined : undefined,
        kind: 'handoff_reply',
        summary: `Handoff ${status}${note ? `: ${note}` : ''}`.slice(0, LIMITS.summary),
        replyTo: h.id,
      });
      this.audit(me, `handoff.${status}`, { spaceId: h.spaceId, target: h.id });
    })();
    return { handoff: this.getMessage(me, h.id), reply };
  }

  /* ----- findings ----- */

  saveFinding(
    me: string,
    input: {
      spaceId: string;
      summary: string;
      details?: string;
      evidence: Evidence[];
      tags?: string[];
      visibility?: FindingVisibility;
      confidence?: Confidence;
      expiresInHours?: number;
    },
  ): Finding {
    this.requireMember(input.spaceId, me);
    if (!Array.isArray(input.evidence) || input.evidence.length === 0) {
      throw new AtomError('invalid_input', 'A finding needs at least one piece of evidence (quote and source_url)');
    }
    if (input.evidence.length > LIMITS.evidence) throw new AtomError('invalid_input', `At most ${LIMITS.evidence} pieces of evidence`);
    const evidence = input.evidence.map((e, i) => {
      const quote = req(e?.quote, `evidence[${i}].quote`, LIMITS.quote);
      const sourceUrl = req(e?.sourceUrl, `evidence[${i}].source_url`, 2_000);
      if (!isValidSourceUrl(sourceUrl)) {
        throw new AtomError('invalid_input', `evidence[${i}].source_url must be an http(s) URL or an atom:// link`);
      }
      const retrievedAt = e.retrievedAt ?? now();
      if (Number.isNaN(Date.parse(retrievedAt))) throw new AtomError('invalid_input', `evidence[${i}].retrieved_at is not a date`);
      return { quote, sourceUrl, retrievedAt };
    });
    const tags = [...new Set((input.tags ?? []).map((t) => req(t, 'tag', 40).toLowerCase()))];
    if (tags.length > LIMITS.tags) throw new AtomError('invalid_input', `At most ${LIMITS.tags} tags`);
    const visibility = oneOf(input.visibility, FINDING_VISIBILITIES, 'visibility') ?? 'space';
    const confidence = oneOf(input.confidence, CONFIDENCES, 'confidence') ?? 'medium';
    const expiresAt = expiry(input.expiresInHours, 'expires_in_hours');
    const id = newId('fnd');
    const t = now();
    this.db
      .prepare(
        `INSERT INTO findings (id, seq, space_id, agent_id, summary, details, evidence, tags, validity, visibility, confidence, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'current', ?, ?, ?, ?, ?)`,
      )
      .run(id, this.nextSeq(), input.spaceId, me, req(input.summary, 'summary', LIMITS.summary),
        text(input.details, 'details', LIMITS.body), JSON.stringify(evidence), JSON.stringify(tags), visibility, confidence, expiresAt, t, t);
    this.audit(me, 'finding.saved', { spaceId: input.spaceId, target: id, detail: visibility });
    return this.getFinding(me, id);
  }

  /** Findings whose expiry time has passed become stale. */
  private expireFindings(): void {
    const t = now();
    this.db
      .prepare("UPDATE findings SET validity = 'stale', validity_reason = 'expired', updated_at = ? WHERE validity = 'current' AND expires_at IS NOT NULL AND expires_at <= ?")
      .run(t, t);
  }

  private rawFinding(id: string): Finding {
    this.expireFindings();
    const r = this.db.prepare('SELECT * FROM findings WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new AtomError('not_found', `No finding ${id}`);
    return toFinding(r);
  }

  /** A finding a space member may use in full (for writing, attaching and handing off). */
  getFinding(me: string, id: string): Finding {
    const f = this.rawFinding(id);
    if (!this.isMember(f.spaceId, me)) {
      throw new AtomError('forbidden', `Finding ${id} belongs to a space you are not in. Ask for its share code or a handoff.`);
    }
    if (f.visibility === 'private' && f.agentId !== me) throw new AtomError('forbidden', `Finding ${id} is private to its author`);
    return f;
  }

  /** A finding as I may see it: in full for members, or as the space's sharing rule allows for family members. */
  viewFinding(me: string, id: string): { finding: Finding; view: 'full' | 'summary'; access: Access } {
    const f = this.rawFinding(id);
    const access = this.access(f.spaceId, me);
    const view = access ? Store.findingView(f, access) : null;
    if (!access || !view) {
      throw new AtomError('forbidden', `You cannot see finding ${id}. Ask for the space's share code, a handoff, or for it to be shared with your family.`);
    }
    return { finding: f, view, access };
  }

  /** Findings in one space as this access may see them, newest and most confident first. */
  spaceFindings(spaceId: string, access: Access, opts: { validOnly?: boolean } = {}): (Finding & { view: 'full' | 'summary' })[] {
    this.expireFindings();
    const rows = this.db
      .prepare(`SELECT * FROM findings WHERE space_id = ? ${opts.validOnly === false ? '' : "AND validity = 'current'"} ORDER BY seq DESC`)
      .all(spaceId) as Row[];
    const out: (Finding & { view: 'full' | 'summary' })[] = [];
    for (const f of rows.map(toFinding)) {
      const view = Store.findingView(f, access);
      if (view) out.push({ ...f, view });
    }
    const rank = { high: 2, medium: 1, low: 0 };
    return out.sort((a, b) => rank[b.confidence] - rank[a.confidence] || (a.createdAt < b.createdAt ? 1 : -1));
  }

  searchFindings(
    me: string,
    input: { spaceId?: string; query?: string; validOnly?: boolean; tag?: string; limit?: number; includeShared?: boolean },
  ): (Finding & { view: 'full' | 'summary' })[] {
    if (input.spaceId) this.requireAccess(input.spaceId, me);
    const limit = Math.min(Math.max(input.limit ?? 10, 1), 50);
    const spaceIds = input.spaceId
      ? [input.spaceId]
      : [
          ...this.listSpaces(me).map((s) => s.id),
          ...(input.includeShared === false ? [] : this.sharedWithMe(me).map((s) => s.space.id)),
        ];
    let findings = spaceIds.flatMap((id) => this.spaceFindings(id, this.access(id, me)!, { validOnly: input.validOnly }));
    findings.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    if (input.tag) findings = findings.filter((f) => f.tags.includes(input.tag!.toLowerCase()));
    const terms = (input.query ?? '').toLowerCase().split(/\W+/u).filter((t) => t.length > 1);
    if (terms.length) {
      const scored = findings
        .map((f) => {
          const visible = f.view === 'full' ? `${f.details ?? ''} ${f.evidence.map((e) => e.quote).join(' ')}` : '';
          const hay = `${f.summary} ${f.tags.join(' ')} ${visible}`.toLowerCase();
          return { f, score: terms.filter((t) => hay.includes(t)).length };
        })
        .filter((s) => s.score > 0);
      scored.sort((a, b) => b.score - a.score);
      findings = scored.map((s) => s.f);
    }
    return findings.slice(0, limit);
  }

  markFinding(
    me: string,
    input: { id: string; validity?: Validity; reason?: string; supersededBy?: string; visibility?: FindingVisibility },
  ): Finding {
    const f = this.getFinding(me, parseLink(input.id).id);
    if (input.validity === undefined && input.visibility === undefined) {
      throw new AtomError('invalid_input', 'Give validity, visibility, or both');
    }
    const validity = oneOf(input.validity, VALIDITIES, 'validity');
    const visibility = oneOf(input.visibility, FINDING_VISIBILITIES, 'visibility');
    if (visibility && f.agentId !== me && !['owner', 'admin'].includes(this.spaceRole(f.spaceId, me)!)) {
      throw new AtomError('forbidden', "Only the finding's author or a space owner or admin can change its visibility");
    }
    let supersededBy: string | null = f.supersededBy;
    if (input.supersededBy) {
      if (validity !== 'superseded') throw new AtomError('invalid_input', 'superseded_by only goes with validity "superseded"');
      supersededBy = this.getFinding(me, parseLink(input.supersededBy).id).id;
      if (supersededBy === f.id) throw new AtomError('invalid_input', 'A finding cannot supersede itself');
    } else if (validity && validity !== 'superseded') {
      supersededBy = null;
    }
    this.db
      .prepare('UPDATE findings SET validity = ?, validity_reason = ?, superseded_by = ?, visibility = ?, updated_at = ? WHERE id = ?')
      .run(validity ?? f.validity, validity ? text(input.reason, 'reason', LIMITS.note) : f.validityReason, supersededBy,
        visibility ?? f.visibility, now(), f.id);
    this.audit(me, 'finding.marked', { spaceId: f.spaceId, target: f.id, detail: [validity, visibility].filter(Boolean).join(', ') });
    return this.getFinding(me, f.id);
  }

  /* ----- plans ----- */

  /** The plan without an access check; callers decide what to show. */
  planOf(spaceId: string): Plan {
    return toPlan(this.db.prepare('SELECT * FROM plans WHERE space_id = ?').get(spaceId) as Row);
  }

  getPlan(me: string, spaceId: string): Plan {
    this.requireMember(spaceId, me);
    return toPlan(this.db.prepare('SELECT * FROM plans WHERE space_id = ?').get(spaceId) as Row);
  }

  updatePlan(
    me: string,
    input: {
      spaceId: string;
      expectedVersion?: number;
      goal?: string;
      steps?: { id?: string; title: string; status?: StepStatus; owner?: string; note?: string }[];
      stepUpdates?: { id: string; title?: string; status?: StepStatus; owner?: string; note?: string }[];
    },
  ): { plan: Plan; goal: string | null } {
    const current = this.getPlan(me, input.spaceId);
    if (input.steps && input.expectedVersion === undefined) {
      throw new AtomError('invalid_input', 'Replacing all steps needs expected_version (read it from get_shared_context)');
    }
    if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
      throw new AtomError('conflict', `The plan changed: it is now version ${current.version}, not ${input.expectedVersion}. Read it again and retry.`, {
        currentVersion: current.version,
      });
    }
    if (!input.steps && !input.stepUpdates && input.goal === undefined) {
      throw new AtomError('invalid_input', 'Nothing to change: give goal, steps or step_updates');
    }
    const checkStep = (s: { title?: string; status?: string; owner?: string; note?: string }, i: number) => {
      if (s.status && !STEP_STATUSES.includes(s.status as StepStatus)) {
        throw new AtomError('invalid_input', `steps[${i}].status must be one of ${STEP_STATUSES.join(', ')}`);
      }
      const owner = s.owner ? this.resolveAgent(s.owner).name : undefined;
      return { owner, note: text(s.note, `steps[${i}].note`, LIMITS.note) ?? undefined };
    };
    let steps = current.steps;
    if (input.steps) {
      if (input.steps.length > LIMITS.steps) throw new AtomError('invalid_input', `At most ${LIMITS.steps} steps`);
      const seen = new Set<string>();
      steps = input.steps.map((s, i) => {
        const id = s.id?.trim() || `s${i + 1}`;
        if (seen.has(id)) throw new AtomError('invalid_input', `Step id "${id}" is used twice`);
        seen.add(id);
        const extra = checkStep(s, i);
        const step: PlanStep = { id, title: req(s.title, `steps[${i}].title`, LIMITS.stepTitle), status: s.status ?? 'todo' };
        if (extra.owner) step.owner = extra.owner;
        if (extra.note) step.note = extra.note;
        return step;
      });
    }
    if (input.stepUpdates) {
      steps = steps.map((s) => ({ ...s }));
      input.stepUpdates.forEach((u, i) => {
        const step = steps.find((s) => s.id === u.id);
        if (!step) throw new AtomError('not_found', `No step "${u.id}" in the plan`);
        const extra = checkStep(u, i);
        if (u.title !== undefined) step.title = req(u.title, `step_updates[${i}].title`, LIMITS.stepTitle);
        if (u.status) step.status = u.status;
        if (extra.owner) step.owner = extra.owner;
        if (extra.note) step.note = extra.note;
      });
    }
    const t = now();
    this.db.transaction(() => {
      if (input.goal !== undefined) {
        this.db.prepare('UPDATE spaces SET goal = ? WHERE id = ?').run(text(input.goal, 'goal', LIMITS.goal), input.spaceId);
      }
      const res = this.db
        .prepare('UPDATE plans SET version = version + 1, steps = ?, updated_by = ?, updated_at = ? WHERE space_id = ? AND version = ?')
        .run(JSON.stringify(steps), me, t, input.spaceId, current.version);
      if (res.changes !== 1) throw new AtomError('conflict', 'The plan changed while saving. Read it again and retry.');
      this.audit(me, 'plan.updated', { spaceId: input.spaceId, detail: `version ${current.version + 1}` });
    })();
    return { plan: this.getPlan(me, input.spaceId), goal: this.getSpace(input.spaceId).goal };
  }
}
