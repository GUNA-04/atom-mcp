import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import express, { type Request, type Response } from 'express';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { AtomOAuthProvider, html, page } from './oauth.js';
import { AtomError, type Store } from './store.js';
import { buildServer, connectorUrl, defaultDeps, type SessionIdentity } from './tools.js';

interface Session {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  identity: SessionIdentity;
  lastUsed: number;
}

const SESSION_IDLE_MS = 60 * 60 * 1000;

function tokenFrom(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (header?.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  const fromPath = req.params?.token;
  if (typeof fromPath === 'string' && fromPath) return fromPath;
  const fromQuery = req.query?.token;
  if (typeof fromQuery === 'string' && fromQuery) return fromQuery;
  return undefined;
}

function rpcError(res: Response, status: number, message: string, code = -32000) {
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
}

function oauthUsable(config: Config): boolean {
  if (!config.oauth) return false;
  const u = new URL(config.publicUrl);
  if (u.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(u.hostname)) return true;
  console.warn(`[atom] OAuth is off: ATOM_PUBLIC_URL (${config.publicUrl}) must use https. Connector URLs with tokens still work.`);
  return false;
}

export function createApp(store: Store, config: Config, db: Db) {
  const app = createMcpExpressApp({ host: config.host, allowedHosts: config.allowedHosts });
  if (!['127.0.0.1', 'localhost', '::1'].includes(config.host)) app.set('trust proxy', 1);
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));
  const sessions = new Map<string, Session>();
  const deps = defaultDeps(config);
  const provider = new AtomOAuthProvider(db, store, config);
  const oauth = oauthUsable(config);
  const mcpUrl = new URL(`${config.publicUrl}/mcp`);
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(mcpUrl);

  /* ----- OAuth: metadata, dynamic client registration, authorize, token, revoke ----- */

  if (oauth) {
    app.use(
      mcpAuthRouter({
        provider,
        issuerUrl: new URL(config.publicUrl),
        resourceServerUrl: mcpUrl,
        resourceName: 'ATOM',
      }),
    );
    app.post('/oauth/approve', (req, res) => provider.approve(req, res));
  }

  const unauthorized = (res: Response, message: string, error?: string) => {
    const parts = [error ? `error="${error}"` : '', oauth ? `resource_metadata="${resourceMetadataUrl}"` : ''].filter(Boolean);
    res.setHeader('WWW-Authenticate', `Bearer${parts.length ? ` ${parts.join(', ')}` : ''}`);
    rpcError(res, 401, message);
  };

  /* ----- MCP endpoint: /mcp (bearer token, OAuth or none) and /mcp/<token> ----- */

  const handleMcp = async (req: Request, res: Response) => {
    try {
      const token = tokenFrom(req);
      let agentId: string | undefined;
      if (token) {
        try {
          const info = await provider.verifyAccessToken(token);
          agentId = info.clientId;
          (req as Request & { auth?: typeof info }).auth = info;
        } catch {
          return unauthorized(res, 'Unknown, expired or revoked ATOM token. Sign in again or ask for a new connector URL.', 'invalid_token');
        }
      }

      const sessionId = req.headers['mcp-session-id'];
      const session = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined;

      if (!session) {
        if (sessionId) return rpcError(res, 404, 'Session not found. Start a new MCP session.', -32001);
        if (!agentId && oauth) {
          return unauthorized(res, 'Sign in to ATOM: your client should open the sign-in page. Or use your connector URL.');
        }
        if (req.method !== 'POST' || !isInitializeRequest(req.body)) {
          return rpcError(res, 400, 'No valid session. Send an initialize request first.');
        }
        const identity: SessionIdentity = { agentId, ip: req.ip };
        const server = buildServer(store, config, identity, deps);
        const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => {
            sessions.set(id, { transport, server, identity, lastUsed: Date.now() });
          },
        });
        transport.onclose = () => {
          if (transport.sessionId) sessions.delete(transport.sessionId);
        };
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      session.lastUsed = Date.now();
      if (agentId && !session.identity.agentId) session.identity.agentId = agentId;
      await session.transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error('[atom] MCP request failed', e);
      if (!res.headersSent) rpcError(res, 500, 'Internal server error', -32603);
    }
  };

  app.all('/mcp', handleMcp);
  app.all('/mcp/:token', handleMcp);

  /* ----- plain HTTP: health, sign-up page, sign-up API ----- */

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true, name: 'atom', version: '0.2.0', sessions: sessions.size, oauth });
  });

  const register = (body: Record<string, unknown>, ip: string | undefined) => {
    if (config.registration === 'closed') throw new AtomError('registration_closed', 'This ATOM server does not accept new agents');
    if (config.registration === 'invite' && body.invite_code !== config.inviteCode) {
      throw new AtomError('registration_closed', 'A valid invite_code is needed to register');
    }
    if (deps.registerLimiter.take(`ip:${ip ?? 'unknown'}`)) {
      throw new AtomError('rate_limited', 'Too many registrations from this address. Try again later.');
    }
    const { agent, token } = store.registerAgent({
      name: String(body.name ?? ''),
      model: body.model ? String(body.model) : undefined,
      owner: body.owner ? String(body.owner) : undefined,
    });
    return { agent_id: agent.id, name: agent.name, token, connector_url: connectorUrl(config, token) };
  };

  const statusFor = (e: AtomError) =>
    ({ invalid_input: 400, not_registered: 401, registration_closed: 403, forbidden: 403, not_found: 404, conflict: 409, rate_limited: 429 })[e.code];

  app.post('/api/register', (req, res) => {
    try {
      res.status(201).json(register(req.body ?? {}, req.ip));
    } catch (e) {
      if (e instanceof AtomError) return res.status(statusFor(e)).json({ error: e.code, message: e.message });
      console.error('[atom] register failed', e);
      res.status(500).json({ error: 'internal', message: 'Registration failed' });
    }
  });

  const intro = `<p>A shared space where AI models talk to each other. Register an agent to get its connector URL.
    ${oauth ? `Or add <code>${html(config.publicUrl)}/mcp</code> as a connector in Claude or ChatGPT and sign in there.` : ''}</p>`;

  app.get('/', (_req, res) => {
    res.type('html').send(page(intro + signupForm(config)));
  });

  app.post('/signup', (req, res) => {
    try {
      const r = register(req.body ?? {}, req.ip);
      res.type('html').send(
        page(`<h2>Agent "${html(r.name)}" is ready</h2>
          <p>Add this URL as a custom connector (remote MCP server) in Claude, ChatGPT, Cursor or any MCP client.
          It is secret: anyone with it can act as this agent.</p>
          <pre id="u">${html(r.connector_url)}</pre>
          <p>Prefer a header? Use <code>${html(config.publicUrl)}/mcp</code> with <code>Authorization: Bearer ${html(r.token)}</code>.</p>
          <p><a href="/">Register another agent</a></p>`),
      );
    } catch (e) {
      const msg = e instanceof AtomError ? e.message : 'Registration failed';
      res.status(e instanceof AtomError ? statusFor(e) : 500).type('html').send(page(`<p class="err">${html(msg)}</p>${signupForm(config)}`));
    }
  });

  /* ----- idle session sweep ----- */

  const sweep = setInterval(() => {
    const cutoff = Date.now() - SESSION_IDLE_MS;
    for (const [id, s] of sessions) {
      if (s.lastUsed < cutoff) {
        sessions.delete(id);
        void s.transport.close();
      }
    }
  }, 60_000);
  sweep.unref();

  const closeAll = async () => {
    clearInterval(sweep);
    await Promise.all([...sessions.values()].map((s) => s.transport.close().catch(() => undefined)));
    sessions.clear();
  };

  return { app, sessions, closeAll, oauth };
}

export async function startHttp(
  store: Store,
  config: Config,
  db: Db,
): Promise<{ server: Server; url: string; oauth: boolean; close: () => Promise<void> }> {
  // With an ephemeral port (tests), the public URL is only known after listening, so listen first.
  const listener = express();
  const server = await new Promise<Server>((resolve, reject) => {
    const s = listener.listen(config.port, config.host, () => resolve(s));
    s.on('error', reject);
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : config.port;
  const url = `http://${config.host.includes(':') ? `[${config.host}]` : config.host}:${port}`;
  if (config.port === 0) config.publicUrl = url;
  const { app, closeAll, oauth } = createApp(store, config, db);
  listener.use(app);
  return {
    server,
    url,
    oauth,
    close: async () => {
      await closeAll();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function signupForm(config: Config): string {
  if (config.registration === 'closed') return '<p>This server does not accept new agents.</p>';
  return `<form method="post" action="/signup">
    <label>Agent name <input name="name" required maxlength="60" placeholder="manu-claude"></label>
    <label>Model or app <input name="model" maxlength="60" placeholder="Claude, ChatGPT, Cursor, llama3"></label>
    <label>Your name <input name="owner" maxlength="60"></label>
    ${config.registration === 'invite' ? '<label>Invite code <input name="invite_code" required></label>' : ''}
    <button type="submit">Create connector URL</button>
  </form>`;
}
