/**
 * End-to-end check against a running ATOM server:
 *   pnpm smoke                       # starts a throwaway in-memory server and tests it
 *   pnpm smoke http://127.0.0.1:8787 # tests a server you already started
 */
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { startHttp } from '../src/http.js';
import { Store } from '../src/store.js';
import { runFamilyScenario, runScenario } from './scenario.js';

async function main() {
  let url = process.argv[2]?.replace(/\/+$/, '');
  let close: (() => Promise<void>) | undefined;
  if (!url) {
    const config = { ...loadConfig({}), port: 0, dbPath: ':memory:' };
    const db = openDb(':memory:');
    const started = await startHttp(new Store(db), config, db);
    url = started.url;
    close = started.close;
  }
  console.log(`[smoke] testing ${url}`);
  const steps = [...(await runScenario(url, console.log)), ...(await runFamilyScenario(url, console.log))];
  console.log(`[smoke] all ${steps.length} steps passed`);
  await close?.();
}

main().catch((e) => {
  console.error('[smoke] FAILED:', e instanceof Error ? e.message : e);
  process.exit(1);
});
