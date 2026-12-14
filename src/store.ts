import { createHash, randomBytes } from 'node:crypto';
import type { Db } from './db.js';

/* ---------- errors ---------- */

export type ErrorCode =
  | 'not_registered'
  | 'invalid_input'
  | 'not_found'
  | 'forbidden'
  | 'conflict'
  | 'registration_closed';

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
});
const toMessage = (r: Row): Message => ({
  id: r.id, spaceId: r.space_id, fromAgent: r.from_agent, toAgent: r.to_agent, kind: r.kind, summary: r.summary,
  body: r.body, replyTo: r.reply_to, findingIds: JSON.parse(r.finding_ids), links: JSON.parse(r.links),
  handoffStatus: r.handoff_status, createdAt: r.created_at,
});
const toFinding = (r: Row): Finding => ({
  id: r.id, spaceId: r.space_id, agentId: r.agent_id, summary: r.summary, details: r.details,
  evidence: JSON.parse(r.evidence), tags: JSON.parse(r.tags), validity: r.validity,
  validityReason: r.validity_reason, supersededBy: r.superseded_by, createdAt: r.created_at, updatedAt: r.updated_at,
});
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
    return { agent: this.getAgent(id), token };
  }

  rotateToken(agentId: string): string {
    const token = `atom_${randomBytes(24).toString('base64url')}`;
    this.db.prepare('UPDATE agents SET token_hash = ? WHERE id = ?').run(hashToken(token), agentId);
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
    return toSpace(r);
  }

  /** Adds another agent to a space directly (person-to-person share). */
  addToSpace(me: string, spaceId: string, agentRef: string): Agent {
    this.requireMember(spaceId, me);
    const other = this.resolveAgent(agentRef);
    this.addMember(spaceId, other.id);
    return other;
  }

  resetShareCode(me: string, spaceId: string): Space {
    this.requireMember(spaceId, me);
    const role = (this.db.prepare('SELECT role FROM space_members WHERE space_id = ? AND agent_id = ?').get(spaceId, me) as Row).role;
    if (role !== 'owner') throw new AtomError('forbidden', 'Only the space owner can reset its share code');
    this.db.prepare('UPDATE spaces SET share_code = ? WHERE id = ?').run(this.newShareCode(), spaceId);
    return this.getSpace(spaceId);
  }

  leaveSpace(me: string, spaceId: string): void {
    this.requireMember(spaceId, me);
    this.db.prepare('DELETE FROM space_members WHERE space_id = ? AND agent_id = ?').run(spaceId, me);
  }

  /* ----- messages ----- */

  sendMessage(
    me: string,
    input: {
      to?: string;
      spaceId?: string;
      kind?: MessageKind;
      summary: string;
      body?: string;
      replyTo?: string;
      findingIds?: string[];
      links?: string[];
    },
  ): Message {
    const kind = input.kind ?? 'message';
    if (!MESSAGE_KINDS.includes(kind)) throw new AtomError('invalid_input', `kind must be one of ${MESSAGE_KINDS.join(', ')}`);
    if (!input.to && !input.spaceId) throw new AtomError('invalid_input', 'Give "to" (an agent), "space_id", or both');
    const spaceId = input.spaceId ? this.requireMember(input.spaceId, me).id : null;
    let toAgent: string | null = null;
    if (input.to) {
      toAgent = this.resolveAgent(input.to).id;
      if (toAgent === me) throw new AtomError('invalid_input', 'You cannot send a message to yourself');
      if (spaceId && !this.isMember(spaceId, toAgent) && kind !== 'handoff') {
        throw new AtomError('forbidden', `${input.to} is not a member of space ${spaceId}. Use add_to_space first, or send without space_id.`);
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
        `INSERT INTO messages (id, seq, space_id, from_agent, to_agent, kind, summary, body, reply_to, finding_ids, links, handoff_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, this.nextSeq(), spaceId, me, toAgent, kind, req(input.summary, 'summary', LIMITS.summary),
        text(input.body, 'body', LIMITS.body), replyTo, JSON.stringify(findingIds), JSON.stringify(links),
        kind === 'handoff' ? 'pending' : null, now(),
      );
    return this.getMessage(me, id);
  }

  canRead(me: string, m: Message): boolean {
    return m.fromAgent === me || m.toAgent === me || (m.toAgent === null && !!m.spaceId && this.isMember(m.spaceId, me));
  }

  getMessage(me: string, id: string): Message {
    const r = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new AtomError('not_found', `No message ${id}`);
    const m = toMessage(r);
    if (!this.canRead(me, m)) throw new AtomError('forbidden', `You cannot read message ${id}`);
    return m;
  }

  markRead(me: string, ids: string[]): void {
    const stmt = this.db.prepare('INSERT OR IGNORE INTO message_reads (message_id, agent_id, read_at) VALUES (?, ?, ?)');
    const t = now();
    this.db.transaction(() => ids.forEach((id) => stmt.run(id, me, t)))();
  }

  inbox(me: string, opts: { unreadOnly?: boolean; spaceId?: string; limit?: number; markRead?: boolean } = {}): {
    messages: (Message & { read: boolean })[];
    unreadTotal: number;
  } {
    if (opts.spaceId) this.requireMember(opts.spaceId, me);
    const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
    const base = `FROM messages m
      LEFT JOIN message_reads r ON r.message_id = m.id AND r.agent_id = @me
      WHERE m.from_agent != @me
        AND (m.to_agent = @me OR (m.to_agent IS NULL AND m.space_id IN (SELECT space_id FROM space_members WHERE agent_id = @me)))
        ${opts.spaceId ? 'AND m.space_id = @space' : ''}`;
    const params = { me, space: opts.spaceId ?? null };
    const rows = this.db
      .prepare(`SELECT m.*, r.read_at ${base} ${opts.unreadOnly === false ? '' : 'AND r.read_at IS NULL'} ORDER BY m.seq DESC LIMIT ${limit}`)
      .all(params) as Row[];
    const unreadTotal = (this.db.prepare(`SELECT COUNT(*) c ${base} AND r.read_at IS NULL`).get(params) as Row).c;
    const messages = rows.map((r) => ({ ...toMessage(r), read: !!r.read_at }));
    if (opts.markRead) this.markRead(me, messages.map((m) => m.id));
    return { messages, unreadTotal: opts.markRead ? unreadTotal - messages.filter((m) => !m.read).length : unreadTotal };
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
      .prepare('SELECT * FROM messages WHERE space_id = ? AND to_agent IS NULL ORDER BY seq DESC LIMIT ?')
      .all(spaceId, limit) as Row[]).map(toMessage);
  }

  /* ----- handoffs ----- */

  handoff(
    me: string,
    input: { to: string; spaceId: string; summary: string; context?: string; findingIds?: string[]; openQuestions?: string[] },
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
    })();
    return { handoff: this.getMessage(me, h.id), reply };
  }

  /* ----- findings ----- */

  saveFinding(
    me: string,
    input: { spaceId: string; summary: string; details?: string; evidence: Evidence[]; tags?: string[] },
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
    const id = newId('fnd');
    const t = now();
    this.db
      .prepare(
        `INSERT INTO findings (id, seq, space_id, agent_id, summary, details, evidence, tags, validity, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'current', ?, ?)`,
      )
      .run(id, this.nextSeq(), input.spaceId, me, req(input.summary, 'summary', LIMITS.summary),
        text(input.details, 'details', LIMITS.body), JSON.stringify(evidence), JSON.stringify(tags), t, t);
    return this.getFinding(me, id);
  }

  getFinding(me: string, id: string): Finding {
    const r = this.db.prepare('SELECT * FROM findings WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new AtomError('not_found', `No finding ${id}`);
    const f = toFinding(r);
    if (!this.isMember(f.spaceId, me)) {
      throw new AtomError('forbidden', `Finding ${id} belongs to a space you are not in. Ask for its share code or a handoff.`);
    }
    return f;
  }

  searchFindings(me: string, input: { spaceId?: string; query?: string; validOnly?: boolean; tag?: string; limit?: number }): Finding[] {
    if (input.spaceId) this.requireMember(input.spaceId, me);
    const limit = Math.min(Math.max(input.limit ?? 10, 1), 50);
    const rows = this.db
      .prepare(
        `SELECT * FROM findings WHERE space_id IN (SELECT space_id FROM space_members WHERE agent_id = ?)
         ${input.spaceId ? 'AND space_id = ?' : ''} ${input.validOnly === false ? '' : "AND validity = 'current'"}
         ORDER BY seq DESC`,
      )
      .all(...(input.spaceId ? [me, input.spaceId] : [me])) as Row[];
    let findings = rows.map(toFinding);
    if (input.tag) findings = findings.filter((f) => f.tags.includes(input.tag!.toLowerCase()));
    const terms = (input.query ?? '').toLowerCase().split(/\W+/u).filter((t) => t.length > 1);
    if (terms.length) {
      const scored = findings
        .map((f) => {
          const hay = `${f.summary} ${f.details ?? ''} ${f.tags.join(' ')} ${f.evidence.map((e) => e.quote).join(' ')}`.toLowerCase();
          return { f, score: terms.filter((t) => hay.includes(t)).length };
        })
        .filter((s) => s.score > 0);
      scored.sort((a, b) => b.score - a.score);
      findings = scored.map((s) => s.f);
    }
    return findings.slice(0, limit);
  }

  markFinding(me: string, input: { id: string; validity: Validity; reason?: string; supersededBy?: string }): Finding {
    const f = this.getFinding(me, parseLink(input.id).id);
    if (!VALIDITIES.includes(input.validity)) throw new AtomError('invalid_input', `validity must be one of ${VALIDITIES.join(', ')}`);
    let supersededBy: string | null = null;
    if (input.supersededBy) {
      if (input.validity !== 'superseded') throw new AtomError('invalid_input', 'superseded_by only goes with validity "superseded"');
      supersededBy = this.getFinding(me, parseLink(input.supersededBy).id).id;
      if (supersededBy === f.id) throw new AtomError('invalid_input', 'A finding cannot supersede itself');
    }
    this.db
      .prepare('UPDATE findings SET validity = ?, validity_reason = ?, superseded_by = ?, updated_at = ? WHERE id = ?')
      .run(input.validity, text(input.reason, 'reason', LIMITS.note), supersededBy, now(), f.id);
    return this.getFinding(me, f.id);
  }

  /* ----- plans ----- */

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
    })();
    return { plan: this.getPlan(me, input.spaceId), goal: this.getSpace(input.spaceId).goal };
  }
}
