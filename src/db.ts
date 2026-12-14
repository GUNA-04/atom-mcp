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
