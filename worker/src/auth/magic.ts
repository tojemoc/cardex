import type { Env }              from '../types.js';
import { jsonResponse }          from '../lib/http.js';
import { generateOtpCode, generateRandomToken } from '../lib/encoding.js';
import { upsertUserByEmail, getUser, putMagicLink, getAndDeleteMagicLink } from '../lib/kv.js';
import { issueToken }            from './jwt.js';
import { sendBrevoEmail, requestOrigin, buildMagicEmailHtml } from '../lib/email.js';

const MAGIC_TTL_MS          = 15 * 60 * 1_000; // 15 minutes
const CODE_ATTEMPT_LIMIT    = 8;
const CODE_ATTEMPT_TTL_SEC  = 900;

function clientIp(request: Request): string {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

/** Prefix ending after encoded email so delimiter-bearing addresses cannot collide. */
function codeAttemptPrefix(ip: string, email: string): string {
  return `cardex:magicfail:${ip}:${encodeURIComponent(email)}:`;
}

/**
 * Count failed-attempt slots under a shared prefix. Each failure writes its own
 * key so concurrent requests cannot under-count via read-modify-write races.
 */
async function countCodeAttempts(env: Env, ip: string, email: string): Promise<number> {
  const listed = await env.CARDEX_KV.list({ prefix: codeAttemptPrefix(ip, email) });
  return listed.keys.length;
}

async function checkCodeAttemptLimit(
  env:   Env,
  ip:    string,
  email: string,
): Promise<{ ok: true } | { ok: false; response: Response }> {
  const count = await countCodeAttempts(env, ip, email);
  if (count >= CODE_ATTEMPT_LIMIT) {
    return {
      ok:       false,
      response: jsonResponse({ error: 'Too many passcode attempts. Try again later.' }, 429, env),
    };
  }
  return { ok: true };
}

async function recordCodeAttempt(env: Env, ip: string, email: string): Promise<void> {
  const slot = crypto.randomUUID();
  await env.CARDEX_KV.put(`${codeAttemptPrefix(ip, email)}${slot}`, '1', {
    expirationTtl: CODE_ATTEMPT_TTL_SEC,
  });
}

// ── Send ──────────────────────────────────────────────────────────────────────

export async function magicSend(request: Request, env: Env): Promise<Response> {
  const body = await request.json<{ email?: string }>();
  const email = body.email?.toLowerCase().trim();
  if (!email || !email.includes('@')) return jsonResponse({ error: 'Invalid email' }, 400, env);

  const userId = await upsertUserByEmail(env, email);
  const token  = generateRandomToken();
  const code   = generateOtpCode();

  await putMagicLink(env, { userId, email, expires: Date.now() + MAGIC_TTL_MS, token, code });

  const origin   = requestOrigin(request, env);
  const magicUrl = `${origin}/?magic=${encodeURIComponent(token)}`;

  const result = await sendBrevoEmail({
    apiKey:    env.BREVO_API_KEY,
    to:        email,
    fromEmail: env.EMAIL_FROM      || 'noreply@cardex.app',
    fromName:  env.EMAIL_FROM_NAME || 'Cardex',
    subject:   'Your Cardex sign-in code',
    html:      buildMagicEmailHtml({ magicUrl, code }),
  });

  if (!result.ok) {
    console.error('Brevo error:', result.body);
    return jsonResponse({ error: 'Failed to send email. Check BREVO_API_KEY.' }, 502, env);
  }

  return jsonResponse({ ok: true }, 200, env);
}

// ── Verify ────────────────────────────────────────────────────────────────────

export async function magicVerify(request: Request, env: Env): Promise<Response> {
  const body       = await request.json<{ token?: string; email?: string }>();
  const credential = body.token?.trim() ?? '';
  if (!credential) return jsonResponse({ error: 'Missing token' }, 400, env);

  const isCode = /^\d{6}$/.test(credential);
  const email  = body.email?.toLowerCase().trim();
  if (isCode) {
    if (!email || !email.includes('@')) {
      return jsonResponse({ error: 'Email is required when verifying a passcode' }, 400, env);
    }
    const limit = await checkCodeAttemptLimit(env, clientIp(request), email);
    if (!limit.ok) return limit.response;
  }

  const data = await getAndDeleteMagicLink(env, credential, isCode ? email : undefined);
  if (!data) {
    if (isCode && email) await recordCodeAttempt(env, clientIp(request), email);
    return jsonResponse({ error: 'Link expired or already used' }, 401, env);
  }
  if (isCode && email && data.email !== email) {
    await recordCodeAttempt(env, clientIp(request), email);
    return jsonResponse({ error: 'Link expired or already used' }, 401, env);
  }
  if (Date.now() > data.expires) return jsonResponse({ error: 'Link expired' }, 401, env);

  const user = await getUser(env, data.userId);
  if (!user) return jsonResponse({ error: 'User not found' }, 404, env);

  const jwtToken = await issueToken(data.userId, env);
  return jsonResponse({ token: jwtToken, userId: data.userId, username: user.username }, 200, env);
}
