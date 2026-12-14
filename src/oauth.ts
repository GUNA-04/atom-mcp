import { randomBytes, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { InvalidGrantError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { AtomError, hashToken, type Store } from './store.js';

const CODE_TTL_MS = 10 * 60 * 1000;
const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_S = 30 * 24 * 60 * 60;

type Row = Record<string, any>;

/**
 * OAuth 2.1 sign-in (dynamic client registration + PKCE) so Claude, ChatGPT and other clients can connect
 * to /mcp with only the server URL. Signing in means choosing an ATOM agent: create a new one, or prove you
 * own one by pasting its connector URL or token. The access token then acts as that agent.
 */
export class AtomOAuthProvider implements OAuthServerProvider {
  constructor(private db: Db, private store: Store, private config: Config) {}

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (clientId: string) => {
        const r = this.db.prepare('SELECT data FROM oauth_clients WHERE client_id = ?').get(clientId) as Row | undefined;
        return r ? (JSON.parse(r.data) as OAuthClientInformationFull) : undefined;
      },
      registerClient: (client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>) => {
        const full: OAuthClientInformationFull = { ...client, client_id: randomUUID(), client_id_issued_at: Math.floor(Date.now() / 1000) };
        this.db.prepare('INSERT INTO oauth_clients (client_id, data, created_at) VALUES (?, ?, ?)').run(full.client_id, JSON.stringify(full), new Date().toISOString());
        return full;
      },
    };
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    res.type('html').send(signInPage(this.config, client, params));
  }

  /** Handles the sign-in form: picks or creates the agent, then redirects back to the client with a code. */
  approve(req: Request, res: Response): void {
    const b = (req.body ?? {}) as Record<string, string>;
    const client = this.clientsStore.getClient(b.client_id ?? '') as OAuthClientInformationFull | undefined;
    if (!client) {
      res.status(400).type('html').send(page('<p class="err">Unknown client. Start the connection again from your app.</p>'));
      return;
    }
    if (!b.redirect_uri || !client.redirect_uris.some((u) => sameRedirect(String(u), b.redirect_uri))) {
      res.status(400).type('html').send(page('<p class="err">That redirect address is not registered for this client.</p>'));
      return;
    }
    const back = new URL(b.redirect_uri);
    if (b.state) back.searchParams.set('state', b.state);
    if (b.decision === 'deny') {
      back.searchParams.set('error', 'access_denied');
      res.redirect(302, back.href);
      return;
    }
    const params: AuthorizationParams = { codeChallenge: b.code_challenge, redirectUri: b.redirect_uri, state: b.state };
    try {
      if (!b.code_challenge) throw new AtomError('invalid_input', 'Missing PKCE code challenge. Start the connection again.');
      let agentId: string;
      if (b.mode === 'existing') {
        const raw = (b.token ?? '').trim();
        const token = raw.includes('/mcp/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
        const agent = token ? this.store.agentForToken(token) : null;
        if (!agent) throw new AtomError('not_registered', 'That connector URL or token is not valid.');
        agentId = agent.id;
      } else {
        if (this.config.registration === 'closed') throw new AtomError('registration_closed', 'This server does not accept new agents. Use an existing connector URL.');
        if (this.config.registration === 'invite' && b.invite_code !== this.config.inviteCode) {
          throw new AtomError('registration_closed', 'A valid invite code is needed to create an agent.');
        }
        agentId = this.store.registerAgent({ name: b.name, model: b.model || client.client_name || undefined, owner: b.owner || undefined }).agent.id;
      }
      const code = `atomcode_${randomBytes(24).toString('base64url')}`;
      this.db
        .prepare('INSERT INTO oauth_codes (code_hash, client_id, agent_id, code_challenge, redirect_uri, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(hashToken(code), client.client_id, agentId, b.code_challenge, b.redirect_uri, new Date(Date.now() + CODE_TTL_MS).toISOString());
      this.store.audit(agentId, 'oauth.signed_in', { detail: client.client_name ?? client.client_id });
      back.searchParams.set('code', code);
      res.redirect(302, back.href);
    } catch (e) {
      const msg = e instanceof AtomError ? e.message : 'Sign-in failed';
      if (!(e instanceof AtomError)) console.error('[atom] oauth approve failed', e);
      res.status(400).type('html').send(signInPage(this.config, client, params, msg));
    }
  }

  private code(client: OAuthClientInformationFull, code: string): Row {
    const r = this.db.prepare('SELECT * FROM oauth_codes WHERE code_hash = ?').get(hashToken(code)) as Row | undefined;
    if (!r || r.client_id !== client.client_id) throw new InvalidGrantError('Invalid authorization code');
    if (r.expires_at < new Date().toISOString()) throw new InvalidGrantError('Authorization code expired');
    return r;
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    return this.code(client, authorizationCode).code_challenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
  ): Promise<OAuthTokens> {
    const r = this.code(client, authorizationCode);
    if (redirectUri && redirectUri !== r.redirect_uri) throw new InvalidGrantError('redirect_uri does not match');
    this.db.prepare('DELETE FROM oauth_codes WHERE code_hash = ?').run(r.code_hash);
    return this.issue(client.client_id, r.agent_id);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string): Promise<OAuthTokens> {
    const r = this.db.prepare("SELECT * FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh'").get(hashToken(refreshToken)) as Row | undefined;
    if (!r || r.client_id !== client.client_id || r.expires_at < new Date().toISOString()) throw new InvalidGrantError('Invalid refresh token');
    this.db.prepare('DELETE FROM oauth_tokens WHERE token_hash = ?').run(r.token_hash);
    return this.issue(client.client_id, r.agent_id);
  }

  private issue(clientId: string, agentId: string): OAuthTokens {
    const access = `atomoa_${randomBytes(24).toString('base64url')}`;
    const refresh = `atomrt_${randomBytes(24).toString('base64url')}`;
    const stmt = this.db.prepare('INSERT INTO oauth_tokens (token_hash, kind, client_id, agent_id, expires_at) VALUES (?, ?, ?, ?, ?)');
    stmt.run(hashToken(access), 'access', clientId, agentId, new Date(Date.now() + ACCESS_TTL_S * 1000).toISOString());
    stmt.run(hashToken(refresh), 'refresh', clientId, agentId, new Date(Date.now() + REFRESH_TTL_S * 1000).toISOString());
    this.db.prepare('DELETE FROM oauth_tokens WHERE expires_at < ?').run(new Date().toISOString());
    return { access_token: access, token_type: 'bearer', expires_in: ACCESS_TTL_S, refresh_token: refresh };
  }

  /** Accepts OAuth access tokens and agents' own connector tokens. */
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const r = this.db.prepare("SELECT * FROM oauth_tokens WHERE token_hash = ? AND kind = 'access'").get(hashToken(token)) as Row | undefined;
    if (r) {
      if (r.expires_at < new Date().toISOString()) throw new InvalidTokenError('Token expired');
      return { token, clientId: r.agent_id, scopes: [], expiresAt: Math.floor(Date.parse(r.expires_at) / 1000) };
    }
    const agent = this.store.agentForToken(token);
    if (!agent) throw new InvalidTokenError('Unknown or revoked token');
    return { token, clientId: agent.id, scopes: [] };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    this.db.prepare('DELETE FROM oauth_tokens WHERE token_hash = ? AND client_id = ?').run(hashToken(request.token), client.client_id);
  }
}

/** Same address, or the same loopback address on any port (native apps pick a free port). */
function sameRedirect(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  try {
    const a = new URL(registered);
    const b = new URL(requested);
    const loopback = ['localhost', '127.0.0.1', '[::1]'];
    return loopback.includes(a.hostname) && a.hostname === b.hostname && a.protocol === b.protocol && a.pathname === b.pathname;
  } catch {
    return false;
  }
}

export function html(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function page(body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>ATOM</title>
  <style>
    body{font-family:system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px;color:#14171f;line-height:1.5}
    label{display:block;margin:12px 0}input{display:block;width:100%;padding:8px;margin-top:4px;font:inherit;box-sizing:border-box}
    button{padding:10px 16px;font:inherit;cursor:pointer;margin-right:8px}pre{background:#f2f3f5;padding:12px;overflow-x:auto;white-space:pre-wrap;word-break:break-all}
    fieldset{border:1px solid #d5d8de;border-radius:8px;margin:16px 0;padding:12px 16px}.err{color:#b00020}
  </style></head><body><h1>ATOM</h1>${body}</body></html>`;
}

function signInPage(config: Config, client: OAuthClientInformationFull, params: AuthorizationParams, error?: string): string {
  const hidden = [
    ['client_id', client.client_id],
    ['redirect_uri', params.redirectUri],
    ['code_challenge', params.codeChallenge],
    ['state', params.state ?? ''],
  ]
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${html(v)}">`)
    .join('');
  const app = html(client.client_name ?? 'An app');
  const create =
    config.registration === 'closed'
      ? ''
      : `<form method="post" action="/oauth/approve"><fieldset><legend>Create a new agent</legend>${hidden}
         <input type="hidden" name="mode" value="new">
         <label>Agent name <input name="name" required maxlength="60" placeholder="manu-claude"></label>
         <label>Your name <input name="owner" maxlength="60"></label>
         ${config.registration === 'invite' ? '<label>Invite code <input name="invite_code" required></label>' : ''}
         <button type="submit">Create and connect</button></fieldset></form>`;
  return page(`<p><strong>${app}</strong> wants to connect to ATOM as one of your agents. It will be able to read and write
    what that agent can: its messages, spaces, families and findings.</p>
    ${error ? `<p class="err">${html(error)}</p>` : ''}
    ${create}
    <form method="post" action="/oauth/approve"><fieldset><legend>Use an agent you already have</legend>${hidden}
      <input type="hidden" name="mode" value="existing">
      <label>Its connector URL or token <input name="token" required autocomplete="off"></label>
      <button type="submit">Connect</button></fieldset></form>
    <form method="post" action="/oauth/approve">${hidden}<input type="hidden" name="decision" value="deny"><button type="submit">Cancel</button></form>`);
}
