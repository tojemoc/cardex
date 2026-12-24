import type { Env }              from '../types.js';
import { jsonResponse }          from '../lib/http.js';
import { generateOtpCode, generateRandomToken } from '../lib/encoding.js';
import { upsertUserByEmail, getUser, putMagicLink, getAndDeleteMagicLink } from '../lib/kv.js';
import { issueToken }            from './jwt.js';
import { sendBrevoEmail, requestOrigin, buildMagicEmailHtml } from '../lib/email.js';

const MAGIC_TTL_MS      = 15 * 60 * 1_000; // 15 minutes

function magicGateStub(env: Env, email: string) {
  const id = env.MAGIC_LINK_GATE.idFromName(`reserve:${email}`);
  return env.MAGIC_LINK_GATE.get(id);
}

async function admitCodeAttempt(env: Env, email: string): Promise<boolean> {
  const res = await magicGateStub(env, email).fetch('https://magic-link-gate/attempt', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    '{}',
  });
  return res.ok;
}

async function resetCodeAttempts(env: Env, email: string): Promise<void> {
  await magicGateStub(env, email).fetch('https://magic-link-gate/attempt/reset', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    '{}',
  });
}

// ── Send ──────────────────────────────────────────────────────────────────────

export async function magicSend(request: Request, env: Env): Promise<Response> {
  const body  = await request.json<{ email?: unknown } | null>();
  const email = typeof body?.email === 'string' ? body.email.toLowerCase().trim() : '';
  if (!email || !email.includes('@')) return jsonResponse({ error: 'Invalid email' }, 400, env);

  const userId = await upsertUserByEmail(env, email);
  const token  = generateRandomToken();
  let code     = '';

  // The issuer gate serializes reservations per email; retry only the rare collision.
  for (let attempt = 0; attempt < 10 && !code; attempt++) {
    const candidate = generateOtpCode();
    const written   = await putMagicLink(env, {
      userId,
      email,
      expires: Date.now() + MAGIC_TTL_MS,
      token,
      code:    candidate,
    });
    if (written) code = candidate;
  }
  if (!code) return jsonResponse({ error: 'Could not allocate a sign-in passcode' }, 500, env);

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
  const body       = await request.json<{ token?: unknown; email?: unknown } | null>();
  const credential = typeof body?.token === 'string' ? body.token.trim() : '';
  if (!credential) return jsonResponse({ error: 'Missing token' }, 400, env);

  const isCode = /^\d{6}$/.test(credential);
  const email  = isCode && typeof body?.email === 'string'
    ? body.email.toLowerCase().trim()
    : undefined;
  if (isCode) {
    if (!email || !email.includes('@')) {
      return jsonResponse({ error: 'Email is required when verifying a passcode' }, 400, env);
    }
    const admitted = await admitCodeAttempt(env, email);
    if (!admitted) {
      return jsonResponse({ error: 'Too many passcode attempts. Try again later.' }, 429, env);
    }
  }

  const data = await getAndDeleteMagicLink(env, credential, isCode ? email : undefined);
  if (!data) return jsonResponse({ error: 'Link expired or already used' }, 401, env);
  if (isCode && email && data.email !== email) {
    return jsonResponse({ error: 'Link expired or already used' }, 401, env);
  }
  if (Date.now() > data.expires) return jsonResponse({ error: 'Link expired' }, 401, env);

  const user = await getUser(env, data.userId);
  if (!user) return jsonResponse({ error: 'User not found' }, 404, env);

  if (isCode && email) {
    try {
      await resetCodeAttempts(env, email);
    } catch (error) {
      console.error('Could not reset passcode attempts:', error);
    }
  }

  const jwtToken = await issueToken(data.userId, env);
  return jsonResponse({ token: jwtToken, userId: data.userId, username: user.username }, 200, env);
}
