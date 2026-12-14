import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Db = Database.Database;

// Plain, portable SQL so the same schema can move to Postgres later.
const MIGRATIONS: string[] = [
  `CREATE TABLE agents (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     name_key TEXT NOT NULL UNIQUE,
     model TEXT,
     owner TEXT,
     token_hash TEXT NOT NULL UNIQUE,
     created_at TEXT NOT NULL,
     last_seen_at TEXT
   );
   CREATE TABLE spaces (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     goal TEXT,
     share_code TEXT NOT NULL UNIQUE,
     created_by TEXT NOT NULL REFERENCES agents(id),
     created_at TEXT NOT NULL
   );
   CREATE TABLE space_members (
     space_id TEXT NOT NULL REFERENCES spaces(id),
     agent_id TEXT NOT NULL REFERENCES agents(id),
     role TEXT NOT NULL,
     joined_at TEXT NOT NULL,
     PRIMARY KEY (space_id, agent_id)
   );
   CREATE TABLE messages (
     id TEXT PRIMARY KEY,
     seq INTEGER NOT NULL,
     space_id TEXT REFERENCES spaces(id),
     from_agent TEXT NOT NULL REFERENCES agents(id),
     to_agent TEXT REFERENCES agents(id),
     kind TEXT NOT NULL,
     summary TEXT NOT NULL,
     body TEXT,
     reply_to TEXT,
     finding_ids TEXT NOT NULL,
     links TEXT NOT NULL,
     handoff_status TEXT,
     created_at TEXT NOT NULL
   );
   CREATE INDEX messages_to ON messages(to_agent, seq);
   CREATE INDEX messages_space ON messages(space_id, seq);
   CREATE TABLE message_reads (
     message_id TEXT NOT NULL REFERENCES messages(id),
     agent_id TEXT NOT NULL REFERENCES agents(id),
     read_at TEXT NOT NULL,
     PRIMARY KEY (message_id, agent_id)
   );
   CREATE TABLE findings (
     id TEXT PRIMARY KEY,
     seq INTEGER NOT NULL,
     space_id TEXT NOT NULL REFERENCES spaces(id),
     agent_id TEXT NOT NULL REFERENCES agents(id),
     summary TEXT NOT NULL,
     details TEXT,
     evidence TEXT NOT NULL,
     tags TEXT NOT NULL,
     validity TEXT NOT NULL,
     validity_reason TEXT,
     superseded_by TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX findings_space ON findings(space_id, seq);
   CREATE TABLE plans (
     space_id TEXT PRIMARY KEY REFERENCES spaces(id),
     version INTEGER NOT NULL,
     steps TEXT NOT NULL,
     updated_by TEXT REFERENCES agents(id),
     updated_at TEXT NOT NULL
   );`,
  // 2: families, sharing levels, redaction, visibility, priorities, expiry, audit log, OAuth.
  `CREATE TABLE families (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     description TEXT,
     invite_code TEXT NOT NULL UNIQUE,
     created_by TEXT NOT NULL REFERENCES agents(id),
     created_at TEXT NOT NULL
   );
   CREATE TABLE family_members (
     family_id TEXT NOT NULL REFERENCES families(id),
     agent_id TEXT NOT NULL REFERENCES agents(id),
     role TEXT NOT NULL,
     joined_at TEXT NOT NULL,
     PRIMARY KEY (family_id, agent_id)
   );
   CREATE TABLE sharing_rules (
     space_id TEXT NOT NULL REFERENCES spaces(id),
     family_id TEXT NOT NULL REFERENCES families(id),
     level TEXT NOT NULL,
     tags TEXT NOT NULL,
     max_tokens INTEGER,
     updated_by TEXT NOT NULL REFERENCES agents(id),
     updated_at TEXT NOT NULL,
     PRIMARY KEY (space_id, family_id)
   );
   ALTER TABLE spaces ADD COLUMN redact_terms TEXT NOT NULL DEFAULT '[]';
   ALTER TABLE spaces ADD COLUMN redact_builtin INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE messages ADD COLUMN family_id TEXT REFERENCES families(id);
   ALTER TABLE messages ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal';
   ALTER TABLE messages ADD COLUMN expires_at TEXT;
   ALTER TABLE findings ADD COLUMN visibility TEXT NOT NULL DEFAULT 'space';
   ALTER TABLE findings ADD COLUMN confidence TEXT NOT NULL DEFAULT 'medium';
   ALTER TABLE findings ADD COLUMN expires_at TEXT;
   CREATE INDEX messages_family ON messages(family_id, seq);
   CREATE TABLE audit_log (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     at TEXT NOT NULL,
     agent_id TEXT,
     action TEXT NOT NULL,
     space_id TEXT,
     family_id TEXT,
     target TEXT,
     detail TEXT
   );
   CREATE INDEX audit_space ON audit_log(space_id, id);
   CREATE INDEX audit_agent ON audit_log(agent_id, id);
   CREATE TABLE oauth_clients (
     client_id TEXT PRIMARY KEY,
     data TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   CREATE TABLE oauth_codes (
     code_hash TEXT PRIMARY KEY,
     client_id TEXT NOT NULL,
     agent_id TEXT NOT NULL REFERENCES agents(id),
     code_challenge TEXT NOT NULL,
     redirect_uri TEXT NOT NULL,
     expires_at TEXT NOT NULL
   );
   CREATE TABLE oauth_tokens (
     token_hash TEXT PRIMARY KEY,
     kind TEXT NOT NULL,
     client_id TEXT NOT NULL,
     agent_id TEXT NOT NULL REFERENCES agents(id),
     expires_at TEXT NOT NULL
   );`,
];

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined;
  let current = row?.version ?? 0;
  if (!row) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
  for (; current < MIGRATIONS.length; current++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[current]);
      db.prepare('UPDATE schema_version SET version = ?').run(current + 1);
    })();
  }
}
