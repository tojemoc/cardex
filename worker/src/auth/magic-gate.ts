import type { Env, MagicLinkData } from '../types.js';
import { magicCodeKey } from '../lib/kv.js';

const MAGIC_TTL_MS = 900_000;
const RESERVATION_BUFFER_MS = 60_000;
const CODE_ATTEMPT_LIMIT = 8;
const DO_DELETE_BATCH_SIZE = 128;

/**
 * Serializes passcode reservation and attempts per email, plus single-use
 * credential claims per token. Both roles use separate Durable Object ids.
 */
export class CardexMagicLinkGate {
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    const { pathname } = new URL(request.url);
    if (pathname === '/reserve') return this.reserve(request);
    if (pathname === '/consume') return this.consume(request);
    if (pathname === '/attempt') return this.admitAttempt();
    if (pathname === '/attempt/reset') return this.resetAttempts();
    return new Response('Not found', { status: 404 });
  }

  /** Reserve a currently unused passcode for one email, then write both KV aliases. */
  private async reserve(request: Request): Promise<Response> {
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return Response.json({ ok: false }, { status: 400 });
    }

    const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    if (
      typeof input.userId !== 'string' || !input.userId
      || typeof input.email !== 'string' || !input.email.includes('@')
      || typeof input.expires !== 'number' || !Number.isFinite(input.expires)
      || typeof input.token !== 'string' || !input.token
      || typeof input.code !== 'string' || !/^\d{6}$/.test(input.code)
    ) {
      return Response.json({ ok: false }, { status: 400 });
    }

    const data: MagicLinkData = {
      userId:  input.userId,
      email:   input.email,
      expires: input.expires,
      token:   input.token,
      code:    input.code,
    };

    const ok = await this.state.blockConcurrencyWhile(async () => {
      const key = `code:${data.code}`;
      const existingExpiry = await this.state.storage.get<number>(key);
      if (typeof existingExpiry === 'number' && existingExpiry > Date.now()) return false;

      const reservationExpires = data.expires + RESERVATION_BUFFER_MS;
      await this.state.storage.transaction(async (txn) => {
        await txn.put('issuer', true);
        await txn.put(key, reservationExpires);
        const currentAlarm = await txn.getAlarm();
        if (!currentAlarm || reservationExpires < currentAlarm) {
          await txn.setAlarm(reservationExpires);
        }
      });

      const body = JSON.stringify(data);
      try {
        await Promise.all([
          this.env.CARDEX_KV.put(`magiclink:${data.token}`, body, { expirationTtl: 900 }),
          this.env.CARDEX_KV.put(magicCodeKey(data.email, data.code), body, { expirationTtl: 900 }),
        ]);
      } catch (error) {
        // Keeping the reservation is safe: it only blocks this passcode until expiry.
        console.error('Magic credential write failed:', error);
        return false;
      }
      return true;
    });

    return Response.json({ ok }, { status: ok ? 200 : 409 });
  }

  /** Admit one passcode verification attempt inside a sliding 15-minute window. */
  private async admitAttempt(): Promise<Response> {
    const result = await this.state.blockConcurrencyWhile(async () => {
      return this.state.storage.transaction(async (txn) => {
        const now     = Date.now();
        const cutoff  = now - MAGIC_TTL_MS;
        const stored  = await txn.get<number[]>('passcodeAttempts');
        const attempts = Array.isArray(stored)
          ? stored.filter((time) => typeof time === 'number' && time > cutoff)
          : [];
        if (attempts.length >= CODE_ATTEMPT_LIMIT) return { allowed: false };
        attempts.push(now);
        await txn.put('issuer', true);
        await txn.put('passcodeAttempts', attempts);
        const attemptExpires = now + MAGIC_TTL_MS;
        const currentAlarm = await txn.getAlarm();
        if (!currentAlarm || attemptExpires < currentAlarm) {
          await txn.setAlarm(attemptExpires);
        }
        return { allowed: true };
      });
    });
    return Response.json(result, { status: result.allowed ? 200 : 429 });
  }

  private async resetAttempts(): Promise<Response> {
    await this.state.blockConcurrencyWhile(async () => {
      await this.state.storage.delete('passcodeAttempts');
    });
    return Response.json({ ok: true });
  }

  /** Claim either representation of a credential exactly once. */
  private async consume(request: Request): Promise<Response> {
    let primaryKey = '';
    try {
      const body = await request.json<{ primaryKey?: string }>();
      primaryKey = body.primaryKey?.trim() ?? '';
    } catch {
      return Response.json({ data: null }, { status: 400 });
    }
    if (!primaryKey) return Response.json({ data: null }, { status: 400 });

    const data = await this.state.blockConcurrencyWhile(async () => {
      const record = await this.env.CARDEX_KV.get<MagicLinkData>(primaryKey, 'json');
      if (!record) return null;

      const claimed = await this.state.storage.transaction(async (txn) => {
        if (await txn.get<boolean>('consumed')) return false;
        await txn.put('consumed', true);
        await txn.setAlarm(Date.now() + MAGIC_TTL_MS);
        return true;
      });
      if (!claimed) return null;

      const token = record.token || '';
      const code = record.code || '';
      const email = record.email || '';
      try {
        await Promise.all([
          token ? this.env.CARDEX_KV.delete(`magiclink:${token}`) : Promise.resolve(),
          code && email ? this.env.CARDEX_KV.delete(magicCodeKey(email, code)) : Promise.resolve(),
          this.env.CARDEX_KV.delete(primaryKey),
        ]);
      } catch (error) {
        // The durable claim above is authoritative; failed KV cleanup cannot
        // reissue a session because retries still see the consumed marker.
        console.error('Magic credential cleanup failed:', error);
      }
      return record;
    });

    return Response.json({ data });
  }

  async alarm(): Promise<void> {
    if (!(await this.state.storage.get<boolean>('issuer'))) {
      await this.state.storage.deleteAll();
      return;
    }

    const now = Date.now();
    const entries = await this.state.storage.list<number>({ prefix: 'code:' });
    const expiredKeys: string[] = [];
    let earliest = 0;
    for (const [key, expires] of entries) {
      if (typeof expires !== 'number' || expires <= now) {
        expiredKeys.push(key);
      } else if (!earliest || expires < earliest) {
        earliest = expires;
      }
    }
    for (let index = 0; index < expiredKeys.length; index += DO_DELETE_BATCH_SIZE) {
      await this.state.storage.delete(expiredKeys.slice(index, index + DO_DELETE_BATCH_SIZE));
    }

    const cutoff = now - MAGIC_TTL_MS;
    const stored = await this.state.storage.get<number[]>('passcodeAttempts');
    const attempts = Array.isArray(stored)
      ? stored.filter((time) => typeof time === 'number' && time > cutoff)
      : [];
    if (stored && attempts.length !== stored.length) {
      if (attempts.length) await this.state.storage.put('passcodeAttempts', attempts);
      else await this.state.storage.delete('passcodeAttempts');
    }
    if (attempts.length) {
      const attemptExpires = Math.min(...attempts) + MAGIC_TTL_MS;
      if (!earliest || attemptExpires < earliest) earliest = attemptExpires;
    }

    if (earliest) await this.state.storage.setAlarm(earliest);
    else await this.state.storage.deleteAll();
  }
}
