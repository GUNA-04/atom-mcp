import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, type Config } from '../src/config.js';
import { openDb } from '../src/db.js';
import { startHttp } from '../src/http.js';
import { Store } from '../src/store.js';
import { createHash, randomBytes } from 'node:crypto';
import { call, connect, newAgent, runFamilyScenario, runScenario } from '../scripts/scenario.js';

async function start(env: Record<string, string> = {}) {
  const config: Config = { ...loadConfig(env), port: 0, dbPath: ':memory:' };
  const db = openDb(':memory:');
  const store = new Store(db);
  const s = await startHttp(store, config, db);
  return { ...s, store, config };
}

describe('HTTP server, open registration, OAuth on (default)', () => {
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

  test('families scenario: sharing levels, budgets, redaction, priorities, audit', async () => {
    const steps = await runFamilyScenario(srv.url);
    assert.equal(steps.length, 7);
  });

  test('healthz answers', async () => {
    const r = await fetch(`${srv.url}/healthz`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).ok, true);
  });

  test('registration page and form work', async () => {
    const page = await fetch(`${srv.url}/`);
    assert.match(await page.text(), /Create connector URL/);
    const form = await fetch(`${srv.url}/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'form-agent', model: '<b>x</b>' }),
    });
    const html = await form.text();
    assert.equal(form.status, 200);
    assert.match(html, /\/mcp\/atom_/);
    const dup = await fetch(`${srv.url}/signup`, {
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
    const { client: noInit, reg } = await newAgent(srv.url, 'no-init');
    await noInit.close();
    const withToken = { ...headers, authorization: `Bearer ${reg.token}` };
    assert.equal((await fetch(`${srv.url}/mcp`, { method: 'POST', headers: withToken, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) })).status, 400);
  });

  test('a token-less connection is asked to sign in with OAuth', async () => {
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };
    const r = await fetch(`${srv.url}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(init),
    });
    assert.equal(r.status, 401);
    assert.match(r.headers.get('www-authenticate') ?? '', /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource\/mcp"/);
    const meta = await (await fetch(`${srv.url}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.equal(meta.resource, `${srv.url}/mcp`);
    const as = await (await fetch(`${srv.url}/.well-known/oauth-authorization-server`)).json();
    assert.equal(as.authorization_endpoint, `${srv.url}/authorize`);
  });

  test('OAuth sign-in: register client, create agent, exchange code, refresh, reuse agent, deny', async () => {
    const redirect = 'http://localhost:9876/callback';
    const client = await (await fetch(`${srv.url}/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [redirect], client_name: 'Test client', token_endpoint_auth_method: 'none' }),
    })).json();
    assert.ok(client.client_id);
    const signIn = async (form: Record<string, string>) => {
      const verifier = randomBytes(32).toString('base64url');
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      const q = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'st8' });
      const pageRes = await fetch(`${srv.url}/authorize?${q}`);
      assert.equal(pageRes.status, 200);
      assert.match(await pageRes.text(), /Test client/);
      const approve = await fetch(`${srv.url}/oauth/approve`, {
        method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: client.client_id, redirect_uri: redirect, code_challenge: challenge, state: 'st8', ...form }),
      });
      return { approve, verifier };
    };

    const { approve, verifier } = await signIn({ mode: 'new', name: 'oauth-agent', owner: 'manu' });
    assert.equal(approve.status, 302);
    const back = new URL(approve.headers.get('location')!);
    assert.equal(back.searchParams.get('state'), 'st8');
    const code = back.searchParams.get('code')!;
    const tokenRes = async (params: Record<string, string>) =>
      fetch(`${srv.url}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: client.client_id, ...params }) });
    const bad = await tokenRes({ grant_type: 'authorization_code', code, code_verifier: 'wrong-verifier-wrong-verifier-wrong-verifier-123', redirect_uri: redirect });
    assert.equal(bad.status, 400, 'wrong PKCE verifier is refused');
    const tokens = await (await tokenRes({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect })).json();
    assert.match(tokens.access_token, /^atomoa_/);
    const reuse = await tokenRes({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect });
    assert.equal(reuse.status, 400, 'a code works once');

    const mcp = await connect(`${srv.url}/mcp`, tokens.access_token);
    const who = await call(mcp, 'whoami');
    assert.equal(who.name, 'oauth-agent');
    await mcp.close();

    const refreshed = await (await tokenRes({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })).json();
    assert.ok(refreshed.access_token && refreshed.access_token !== tokens.access_token);
    assert.equal((await tokenRes({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })).status, 400, 'refresh tokens rotate');

    // Sign in again as an agent that already exists, by pasting its connector URL.
    const { client: other, reg } = await newAgent(srv.url, 'url-agent');
    await other.close();
    const again = await signIn({ mode: 'existing', token: reg.connector_url });
    const code2 = new URL(again.approve.headers.get('location')!).searchParams.get('code')!;
    const t2 = await (await tokenRes({ grant_type: 'authorization_code', code: code2, code_verifier: again.verifier, redirect_uri: redirect })).json();
    const mcp2 = await connect(`${srv.url}/mcp`, t2.access_token);
    assert.equal((await call(mcp2, 'whoami')).name, 'url-agent');
    await call(mcp2, 'rotate_token');
    await mcp2.close();
    await assert.rejects(connect(`${srv.url}/mcp`, t2.access_token), 'rotating the token signs out OAuth sessions');

    const wrong = await signIn({ mode: 'existing', token: 'atom_not-a-real-token' });
    assert.equal(wrong.approve.status, 400);
    const denied = await signIn({ decision: 'deny' });
    assert.equal(new URL(denied.approve.headers.get('location')!).searchParams.get('error'), 'access_denied');
  });
});

describe('HTTP server, OAuth off', () => {
  test('in-session registration and the full scenario work without OAuth', async () => {
    const srv = await start({ ATOM_OAUTH: 'off' });
    try {
      assert.equal((await (await fetch(`${srv.url}/healthz`)).json()).oauth, false);
      assert.equal((await fetch(`${srv.url}/.well-known/oauth-authorization-server`)).status, 404);
      const client = await connect(`${srv.url}/mcp`);
      const r = (await client.callTool({ name: 'check_inbox', arguments: {} })) as any;
      assert.equal(JSON.parse(r.content[0].text).error, 'not_registered');
      await client.close();
      assert.equal((await runScenario(srv.url)).length, 10);
    } finally {
      await srv.close();
    }
  });

  test('write rate limit per agent', async () => {
    const srv = await start({ ATOM_OAUTH: 'off', ATOM_WRITE_RATE_LIMIT: '3' });
    try {
      const { client } = await newAgent(srv.url, 'busy');
      for (let i = 0; i < 3; i++) await call(client, 'create_space', { name: `s${i}` });
      const r = (await client.callTool({ name: 'create_space', arguments: { name: 'one too many' } })) as any;
      assert.equal(JSON.parse(r.content[0].text).error, 'rate_limited');
      await call(client, 'list_spaces');
      await client.close();
    } finally {
      await srv.close();
    }
  });

  test('registration rate limit per address', async () => {
    const srv = await start({ ATOM_OAUTH: 'off', ATOM_REGISTER_RATE_LIMIT: '2' });
    try {
      const reg = (name: string) => fetch(`${srv.url}/api/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
      assert.equal((await reg('r1')).status, 201);
      assert.equal((await reg('r2')).status, 201);
      assert.equal((await reg('r3')).status, 429);
    } finally {
      await srv.close();
    }
  });
});

describe('HTTP server, invite and closed registration', () => {
  test('invite mode needs the code', async () => {
    const srv = await start({ ATOM_REGISTRATION: 'invite', ATOM_INVITE_CODE: 'letmein', ATOM_OAUTH: 'off' });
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
