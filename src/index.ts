#!/usr/bin/env node
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { startHttp } from './http.js';
import { Store } from './store.js';

async function main() {
  const config = loadConfig();
  const db = openDb(config.dbPath);
  const store = new Store(db);
  const { url, close, oauth } = await startHttp(store, config, db);
  console.log(`[atom] listening on ${url}`);
  console.log(`[atom] MCP endpoint ${config.publicUrl}/mcp  (registration: ${config.registration}, oauth: ${oauth ? "on" : "off"})`);
  console.log(`[atom] register an agent at ${config.publicUrl}/`);

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[atom] ${signal}: shutting down`);
    await close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));
}

main().catch((e) => {
  console.error('[atom] failed to start:', e instanceof Error ? e.message : e);
  process.exit(1);
});
