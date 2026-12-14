export type RegistrationMode = 'open' | 'invite' | 'closed';

export interface Config {
  port: number;
  host: string;
  publicUrl: string;
  dbPath: string;
  registration: RegistrationMode;
  inviteCode?: string;
  allowedHosts?: string[];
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
  };
}
