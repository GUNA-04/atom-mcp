export type RegistrationMode = 'open' | 'invite' | 'closed';

export interface Config {
  port: number;
  host: string;
  publicUrl: string;
  dbPath: string;
  registration: RegistrationMode;
  inviteCode?: string;
  allowedHosts?: string[];
  /** Changes (write tool calls) per agent per minute; 0 turns the limit off. */
  writeRateLimit: number;
  /** New agents per client address per hour; 0 turns the limit off. */
  registerRateLimit: number;
  /** OAuth sign-in for clients that connect to /mcp without a token (Claude, ChatGPT). */
  oauth: boolean;
}

function whole(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${key} must be a whole number of 0 or more, got "${raw}"`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT must be a whole number from 0 to 65535, got "${env.PORT}"`);
  }
  const host = env.HOST ?? '127.0.0.1';
  const registration = (env.ATOM_REGISTRATION ?? 'open') as RegistrationMode;
  if (!['open', 'invite', 'closed'].includes(registration)) {
    throw new Error(`ATOM_REGISTRATION must be open, invite or closed, got "${registration}"`);
  }
  const inviteCode = env.ATOM_INVITE_CODE || undefined;
  if (registration === 'invite' && !inviteCode) {
    throw new Error('ATOM_REGISTRATION=invite needs ATOM_INVITE_CODE');
  }
  const allowedHosts = env.ATOM_ALLOWED_HOSTS
    ? env.ATOM_ALLOWED_HOSTS.split(',').map((h) => h.trim()).filter(Boolean)
    : undefined;
  const publicUrl = (env.ATOM_PUBLIC_URL ?? `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`).replace(/\/+$/, '');
  return {
    port,
    host,
    publicUrl,
    dbPath: env.ATOM_DB_PATH ?? './data/atom.db',
    registration,
    inviteCode,
    allowedHosts,
    writeRateLimit: whole(env, 'ATOM_WRITE_RATE_LIMIT', 120),
    registerRateLimit: whole(env, 'ATOM_REGISTER_RATE_LIMIT', 30),
    oauth: !['off', 'false', '0'].includes((env.ATOM_OAUTH ?? 'on').toLowerCase()),
  };
}
