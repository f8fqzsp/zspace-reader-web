import crypto from 'node:crypto';

import type { AuthUser } from '../shared/contracts.js';
import { normalizeNasUrl } from './nasClient.js';

export interface SessionPayload {
  nasUrl: string;
  token: string;
  user: AuthUser;
  nasName: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseBoolEnv(value: string | undefined): boolean {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

function signPayload(payloadB64: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

export function encodeSignedSession(session: SessionPayload, secret: string): string {
  const payloadB64 = Buffer.from(JSON.stringify(session), 'utf8').toString('base64url');
  const sigB64 = signPayload(payloadB64, secret);
  return `${payloadB64}.${sigB64}`;
}

export function decodeSignedSession(raw: string, secret: string): SessionPayload | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parts = raw.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, sigB64] = parts;
    if (!payloadB64 || !sigB64) return null;

    const expectedSigB64 = signPayload(payloadB64, secret);
    const actual = Buffer.from(sigB64, 'utf8');
    const expected = Buffer.from(expectedSigB64, 'utf8');
    if (actual.length !== expected.length || actual.byteLength !== expected.byteLength) {
      return null;
    }
    if (!crypto.timingSafeEqual(actual, expected)) return null;

    const parsed: unknown = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!isRecord(parsed)) return null;

    const nasUrl = normalizeNasUrl(typeof parsed.nasUrl === 'string' ? parsed.nasUrl : '');
    const token = typeof parsed.token === 'string' ? parsed.token : '';
    if (!nasUrl || !token.trim()) return null;

    const userRaw = parsed.user;
    const user: AuthUser =
      isRecord(userRaw) && typeof userRaw.username === 'string'
        ? (userRaw as unknown as AuthUser)
        : { username: 'zspace' };

    return {
      nasUrl,
      token,
      user,
      nasName: typeof parsed.nasName === 'string' ? parsed.nasName : '',
    };
  } catch {
    return null;
  }
}

export function resolveTargetNasUrl(
  requestedUrl: string,
  configuredUrl: string,
  locked: boolean,
): { nasUrl: string; error?: string } {
  if (locked === true) {
    const configured = normalizeNasUrl(configuredUrl);
    if (!configured) {
      return {
        nasUrl: '',
        error: '服务端已启用 LOCK_ZSPACE_URL，但未配置有效的 ZSPACE_URL',
      };
    }
    return { nasUrl: configured };
  }
  return { nasUrl: normalizeNasUrl(requestedUrl) || normalizeNasUrl(configuredUrl) };
}
