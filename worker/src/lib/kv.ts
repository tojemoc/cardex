import type {
  Env, User, Credential, ChallengeData, MagicLinkData,
  PasskeySetupLinkData, PasskeySetupGrantData, Card, Tombstone,
} from '../types.js';

// ── User ─────────────────────────────────────────────────────────────────────

export const getUser = (env: Env, userId: string) =>
  env.CARDEX_KV.get<User>(`user:${userId}`, 'json');

export const putUser = (env: Env, user: User) =>
  env.CARDEX_KV.put(`user:${user.id}`, JSON.stringify(user));

export const getUserIdByEmail = (env: Env, email: string) =>
  env.CARDEX_KV.get(`email:${email}`);

export const putEmailIndex = (env: Env, email: string, userId: string) =>
  env.CARDEX_KV.put(`email:${email}`, userId);

// ── Credential ────────────────────────────────────────────────────────────────

export const getCredential = (env: Env, credId: string) =>
  env.CARDEX_KV.get<Credential>(`cred:${credId}`, 'json');

export const putCredential = (env: Env, credId: string, cred: Credential) =>
  env.CARDEX_KV.put(`cred:${credId}`, JSON.stringify(cred));

export const deleteCredential = (env: Env, credId: string) =>
  env.CARDEX_KV.delete(`cred:${credId}`);

// ── Challenge ─────────────────────────────────────────────────────────────────

export const putChallenge = (env: Env, token: string, data: ChallengeData) =>
  env.CARDEX_KV.put(`challenge:${token}`, JSON.stringify(data), { expirationTtl: 300 });

export async function getAndDeleteChallenge(
  env:   Env,
  token: string,
): Promise<ChallengeData | null> {
  const data = await env.CARDEX_KV.get<ChallengeData>(`challenge:${token}`, 'json');
  if (data) await env.CARDEX_KV.delete(`challenge:${token}`);
  return data;
}

// ── Magic link ────────────────────────────────────────────────────────────────

const MAGIC_TTL_SEC = 900;

export function magicCodeKey(email: string, code: string): string {
  const encodedEmail = encodeURIComponent(email.trim().toLowerCase());
  return `cardex:magiccode:${encodedEmail}:${code.trim()}`;
}

/** Reserve and write a credential through its per-email gate; false means the passcode was already active. */
export async function putMagicLink(env: Env, data: MagicLinkData): Promise<boolean> {
  const id   = env.MAGIC_LINK_GATE.idFromName(`reserve:${data.email}`);
  const stub = env.MAGIC_LINK_GATE.get(id);
  const res  = await stub.fetch('https://magic-link-gate/reserve', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(data),
  });
  if (!res.ok) return false;
  const body = await res.json<{ ok?: boolean }>();
  return body.ok === true;
}

/** Consume by long token, or by email-scoped six-digit passcode. */
export async function getAndDeleteMagicLink(
  env:   Env,
  tokenOrCode: string,
  emailForCode?: string,
): Promise<MagicLinkData | null> {
  const raw = tokenOrCode.trim();
  if (!raw) return null;

  const isCode = /^\d{6}$/.test(raw);
  let primaryKey: string;
  if (isCode) {
    const email = emailForCode?.trim().toLowerCase();
    if (!email) return null;
    primaryKey = magicCodeKey(email, raw);
  } else {
    primaryKey = `magiclink:${raw}`;
  }

  // Peek only to route token and passcode representations to the same gate.
  const peek = await env.CARDEX_KV.get<MagicLinkData>(primaryKey, 'json');
  if (!peek) return null;

  const id   = env.MAGIC_LINK_GATE.idFromName(peek.token || raw);
  const stub = env.MAGIC_LINK_GATE.get(id);
  const res = await stub.fetch('https://magic-link-gate/consume', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({ primaryKey }),
  });
  if (!res.ok) return null;
  const body = await res.json<{ data: MagicLinkData | null }>();
  return body.data ?? null;
}

// ── Passkey setup (email-confirmed registration) ────────────────────────────

export const putPasskeySetupLink = (env: Env, token: string, data: PasskeySetupLinkData) =>
  env.CARDEX_KV.put(`passkeysetup:${token}`, JSON.stringify(data), { expirationTtl: 900 });

export async function getAndDeletePasskeySetupLink(
  env:   Env,
  token: string,
): Promise<PasskeySetupLinkData | null> {
  const data = await env.CARDEX_KV.get<PasskeySetupLinkData>(`passkeysetup:${token}`, 'json');
  if (data) await env.CARDEX_KV.delete(`passkeysetup:${token}`);
  return data;
}

export const putPasskeySetupGrant = (env: Env, token: string, data: PasskeySetupGrantData) =>
  env.CARDEX_KV.put(`passkeygrant:${token}`, JSON.stringify(data), { expirationTtl: 600 });

export const getPasskeySetupGrant = (env: Env, token: string) =>
  env.CARDEX_KV.get<PasskeySetupGrantData>(`passkeygrant:${token}`, 'json');

export const deletePasskeySetupGrant = (env: Env, token: string) =>
  env.CARDEX_KV.delete(`passkeygrant:${token}`);

export async function getAndDeletePasskeySetupGrant(
  env:   Env,
  token: string,
): Promise<PasskeySetupGrantData | null> {
  const data = await env.CARDEX_KV.get<PasskeySetupGrantData>(`passkeygrant:${token}`, 'json');
  if (data) await env.CARDEX_KV.delete(`passkeygrant:${token}`);
  return data;
}

// ── Cards ─────────────────────────────────────────────────────────────────────

export const getCards = (env: Env, userId: string) =>
  env.CARDEX_KV.get<Card[]>(`cards:${userId}`, 'json');

export const putCards = (env: Env, userId: string, cards: Card[]) =>
  env.CARDEX_KV.put(`cards:${userId}`, JSON.stringify(cards));

// ── Tombstones ────────────────────────────────────────────────────────────────

export const getTombstones = (env: Env, userId: string) =>
  env.CARDEX_KV.get<Tombstone[]>(`tombstones:${userId}`, 'json');

export const putTombstones = (env: Env, userId: string, tombstones: Tombstone[]) =>
  env.CARDEX_KV.put(`tombstones:${userId}`, JSON.stringify(tombstones));

// ── User upsert (shared by passkey + magic link registration) ─────────────────

export async function upsertUserByEmail(
  env:   Env,
  email: string,
): Promise<string> {
  const existing = await getUserIdByEmail(env, email);
  if (existing) return existing;

  const userId   = crypto.randomUUID();
  const username = (email.split('@')[0] ?? '').replace(/[^a-z0-9_]/gi, '').slice(0, 20) || 'user';

  await putUser(env, { id: userId, username, email, createdAt: new Date().toISOString() });
  await putEmailIndex(env, email, userId);

  return userId;
}
