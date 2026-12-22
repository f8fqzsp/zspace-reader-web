import { describe, expect, it } from 'vitest';

import { normalizeNasUrl } from './nasClient.js';
import {
  decodeSignedSession,
  encodeSignedSession,
  parseBoolEnv,
  resolveTargetNasUrl,
  type SessionPayload,
} from './security.js';

const SECRET = 'test-secret-for-hmac-sha256';

const sampleSession: SessionPayload = {
  nasUrl: 'http://192.168.1.100:5055',
  token: 'token-value',
  user: { username: 'alice' },
  nasName: 'Home NAS',
};

describe('normalizeNasUrl', () => {
  it('保留合法的 http/https 地址', () => {
    expect(normalizeNasUrl('http://192.168.1.100:5055')).toBe('http://192.168.1.100:5055');
    expect(normalizeNasUrl('https://nas.example.com')).toBe('https://nas.example.com');
    expect(normalizeNasUrl('https://nas.example.com/base')).toBe('https://nas.example.com/base');
  });

  it('缺少协议时自动补全 http://', () => {
    expect(normalizeNasUrl('192.168.1.100:5055')).toBe('http://192.168.1.100:5055');
    expect(normalizeNasUrl('nas.local:5055')).toBe('http://nas.local:5055');
  });

  it('去掉末尾斜杠并 trim 输入', () => {
    expect(normalizeNasUrl('  http://192.168.1.100:5055///  ')).toBe(
      'http://192.168.1.100:5055',
    );
    expect(normalizeNasUrl('https://nas.example.com/base/')).toBe(
      'https://nas.example.com/base',
    );
  });

  it('空值返回空字符串', () => {
    expect(normalizeNasUrl('')).toBe('');
    expect(normalizeNasUrl('   ')).toBe('');
  });

  it('非法 URL 与非 http/https 协议返回空字符串', () => {
    expect(normalizeNasUrl('http://')).toBe('');
    expect(normalizeNasUrl('not a url ::://')).toBe('');
    expect(normalizeNasUrl('file:///etc/passwd')).toBe('');
    expect(normalizeNasUrl('ftp://1.2.3.4')).toBe('');
    expect(normalizeNasUrl('javascript:alert(1)')).toBe('');
  });
});

describe('parseBoolEnv', () => {
  it('true/1/yes/on（含大小写和空格）返回 true', () => {
    expect(parseBoolEnv('true')).toBe(true);
    expect(parseBoolEnv('1')).toBe(true);
    expect(parseBoolEnv('YES')).toBe(true);
    expect(parseBoolEnv('on')).toBe(true);
    expect(parseBoolEnv('  True  ')).toBe(true);
    expect(parseBoolEnv('  ON ')).toBe(true);
    expect(parseBoolEnv(' Yes ')).toBe(true);
  });

  it('false/0/空串/undefined 返回 false', () => {
    expect(parseBoolEnv('false')).toBe(false);
    expect(parseBoolEnv('0')).toBe(false);
    expect(parseBoolEnv('')).toBe(false);
    expect(parseBoolEnv(undefined)).toBe(false);
    expect(parseBoolEnv('maybe')).toBe(false);
  });
});

describe('encodeSignedSession / decodeSignedSession', () => {
  it('往返成功', () => {
    const encoded = encodeSignedSession(sampleSession, SECRET);
    expect(encoded.split('.')).toHaveLength(2);
    expect(decodeSignedSession(encoded, SECRET)).toEqual(sampleSession);
  });

  it('篡改 payload 失败', () => {
    const [payloadB64, sigB64] = encodeSignedSession(sampleSession, SECRET).split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({ ...sampleSession, token: 'other-token' }),
      'utf8',
    ).toString('base64url');
    expect(decodeSignedSession(`${tamperedPayload}.${sigB64}`, SECRET)).toBeNull();
    const flipped = Buffer.from(payloadB64, 'base64url');
    flipped[0] ^= 0xff;
    expect(
      decodeSignedSession(`${flipped.toString('base64url')}.${sigB64}`, SECRET),
    ).toBeNull();
  });

  it('篡改签名失败', () => {
    const [payloadB64, sigB64] = encodeSignedSession(sampleSession, SECRET).split('.');
    const tamperedSig = Buffer.from(sigB64, 'base64url');
    tamperedSig[0] ^= 0x01;
    expect(
      decodeSignedSession(`${payloadB64}.${tamperedSig.toString('base64url')}`, SECRET),
    ).toBeNull();
  });

  it('无签名旧格式 base64 失败', () => {
    const legacy = Buffer.from(JSON.stringify(sampleSession), 'utf8').toString('base64url');
    expect(decodeSignedSession(legacy, SECRET)).toBeNull();
  });

  it('错误 secret 失败', () => {
    const encoded = encodeSignedSession(sampleSession, SECRET);
    expect(decodeSignedSession(encoded, 'wrong-secret')).toBeNull();
  });
});

describe('resolveTargetNasUrl', () => {
  it('未锁定时优先 requested，再回退 configured', () => {
    expect(
      resolveTargetNasUrl('http://192.168.1.200:5055', 'http://192.168.1.100:5055', false),
    ).toEqual({ nasUrl: 'http://192.168.1.200:5055' });
    expect(resolveTargetNasUrl('', 'http://192.168.1.100:5055', false)).toEqual({
      nasUrl: 'http://192.168.1.100:5055',
    });
    expect(resolveTargetNasUrl('', '', false)).toEqual({ nasUrl: '' });
  });

  it('锁定时忽略 requested 强制返回 configured', () => {
    expect(
      resolveTargetNasUrl('http://192.168.1.200:5055', 'http://192.168.1.100:5055', true),
    ).toEqual({ nasUrl: 'http://192.168.1.100:5055' });
  });

  it('锁定但未配置 configured 返回 error', () => {
    const result = resolveTargetNasUrl('http://192.168.1.200:5055', '', true);
    expect(result.nasUrl).toBe('');
    expect(result.error).toBe('服务端已启用 LOCK_ZSPACE_URL，但未配置有效的 ZSPACE_URL');
    const invalid = resolveTargetNasUrl('http://192.168.1.200:5055', 'ftp://1.2.3.4', true);
    expect(invalid.nasUrl).toBe('');
    expect(invalid.error).toBe('服务端已启用 LOCK_ZSPACE_URL，但未配置有效的 ZSPACE_URL');
  });
});
