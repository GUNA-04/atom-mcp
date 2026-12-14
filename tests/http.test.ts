import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, type Config } from '../src/config.js';
import { openDb } from '../src/db.js';
import { startHttp } from '../src/http.js';
import { Store } from '../src/store.js';
import { call, connect, runScenario } from '../scripts/scenario.js';

async function start(env: Record<string, string> = {}) {
  const config: Config = { ...loadConfig(env), port: 0, dbPath: ':memory:' };
  const store = new Store(openDb(':memory:'));
  const s = await startHttp(store, config);
  return { ...s, store, config };
}

describe('HTTP server, open registration', () => {
  let srv: Awaited<ReturnType<typeof start>>;
  before(async () => {
    srv = await start();
  });
  after(async () => {
    await srv.close();
  });

  test('full two-provider scenario calls every tool end to end', async () => {
    const steps = await runScenario(srv.url);
    assert.equal(steps.length, 10);
  });

  test('healthz answers', async () => {
    const r = await fetch(`${srv.url}/healthz`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).ok, true);
  });

  test('registration page and form work', async () => {
    const page = await fetch(`${srv.url}/`);
    assert.match(await page.text(), /Create connector URL/);
    const form = await fetch(`${srv.url}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'form-agent', model: '<b>x</b>' }),
    });
    const html = await form.text();
    assert.equal(form.status, 200);
    assert.match(html, /\/mcp\/atom_/);
    const dup = await fetch(`${srv.url}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'form-agent' }),
    });
    assert.equal(dup.status, 409);
  });

  test('JSON registration API, then connect with a bearer header', async () => {
    const r = await fetch(`${srv.url}/api/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'api-agent', model: 'Cursor' }),
    });
    assert.equal(r.status, 201);
    const body = await r.json();
    const client = await connect(`${srv.url}/mcp`, body.token);
    assert.equal((await call(client, 'whoami')).name, 'api-agent');
    const again = await client.callTool({ name: 'register_agent', arguments: { name: 'other' } });
    assert.equal(again.isError, true, 'an identified connection cannot register a second agent');
    await client.close();
    const bad = await fetch(`${srv.url}/api/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
    });
    assert.equal(bad.status, 400);
  });

  test('unknown tokens get 401, unknown sessions 404, missing init 400', async () => {
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    assert.equal((await fetch(`${srv.url}/mcp/atom_nope`, { method: 'POST', headers, body: JSON.stringify(init) })).status, 401);
    assert.equal((await fetch(`${srv.url}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': 'nope' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) })).status, 404);
    assert.equal((await fetch(`${srv.url}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) })).status, 400);
  });

  test('tools without an identity explain how to register', async () => {
    const client = await connect(`${srv.url}/mcp`);
    const r = (await client.callTool({ name: 'check_inbox', arguments: {} })) as any;
    assert.equal(r.isError, true);
    assert.equal(JSON.parse(r.content[0].text).error, 'not_registered');
    await client.close();
  });
});

describe('HTTP server, invite and closed registration', () => {
  test('invite mode needs the code', async () => {
    const srv = await start({ ATOM_REGISTRATION: 'invite', ATOM_INVITE_CODE: 'letmein' });
    try {
      const no = await fetch(`${srv.url}/api/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x' }) });
      assert.equal(no.status, 403);
      const yes = await fetch(`${srv.url}/api/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x', invite_code: 'letmein' }) });
      assert.equal(yes.status, 201);
      const client = await connect(`${srv.url}/mcp`);
      const r = await client.callTool({ name: 'register_agent', arguments: { name: 'y' } });
      assert.equal(r.isError, true);
      await call(client, 'register_agent', { name: 'y', invite_code: 'letmein' });
      await client.close();
    } finally {
      await srv.close();
    }
  });

  test('closed mode refuses everyone', async () => {
    const srv = await start({ ATOM_REGISTRATION: 'closed' });
    try {
      const r = await fetch(`${srv.url}/api/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x' }) });
      assert.equal(r.status, 403);
      assert.match(await (await fetch(`${srv.url}/`)).text(), /does not accept new agents/);
    } finally {
      await srv.close();
    }
  });
});
