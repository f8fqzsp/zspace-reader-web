import crypto from 'node:crypto';

import type { AuthUser } from '../shared/contracts.js';
import { normalizeBookPaths, normalizePemPublicKey } from './pathNormalizer.js';

export const DEFAULT_NAS_URL = '';

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);

export interface NasLoginResult {
  token: string;
  user: AuthUser;
  nasName: string;
}

export interface ZReaderProxyResult {
  status: number;
  contentType: string;
  body: string;
}

type AnyRecord = Record<string, unknown>;

function isRecord(value: unknown): value is AnyRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function envelopeMessage(payload: unknown): string {
  if (!isRecord(payload)) return '';
  const msg = firstString(payload.msg, payload.message, payload.error, payload.errmsg);
  const code = firstString(payload.code, payload.status);
  if (msg && code && code !== '200') return `${msg}（code=${code}）`;
  return msg;
}

async function readJsonSafe(resp: Response): Promise<unknown> {
  const text = await resp.text().catch(() => '');
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * 规范化 NAS 地址：trim、自动补全 http://、仅允许 http/https、去掉末尾斜杠。
 * 空值或非法地址返回空字符串。
 */
export function normalizeNasUrl(url: string): string {
  const raw = typeof url === 'string' ? url.trim() : '';
  if (!raw) return '';

  let candidate = raw;
  if (!/^https?:\/\//i.test(raw)) {
    // 显式非 http(s) 协议（file://、ftp://、javascript: 等）直接解析后由协议校验拒绝；
    // 形如 host:port 的输入视为缺少协议前缀。
    const hasExplicitScheme =
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) &&
      !/^[a-zA-Z][a-zA-Z0-9+.-]*:\d+(?:[/?#]|$)/.test(raw);
    candidate = hasExplicitScheme ? raw : `http://${raw}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/**
 * 使用 NAS 公钥加密凭据并登录极空间。
 */
export async function loginToNas(
  nasUrl: string,
  username: string,
  password: string,
): Promise<NasLoginResult> {
  const base = normalizeNasUrl(nasUrl);
  if (!base) {
    throw new Error('请填写有效的极空间 NAS 地址（例如 http://192.168.1.100:5055）');
  }
  const user = typeof username === 'string' ? username.trim() : '';
  const pass = typeof password === 'string' ? password.trim() : '';
  if (!user || !pass) {
    throw new Error('请输入极空间账号和密码');
  }

  // 1. 获取登录公钥
  let keyResp: Response;
  try {
    keyResp = await fetch(`${base}/key/pub?signme=1&webagent=v2&rnd=${Date.now()}`);
  } catch (err) {
    throw new Error(`无法连接极空间 NAS（${base}），请检查地址与网络：${errorMessage(err)}`);
  }
  const keyPayload = await readJsonSafe(keyResp);
  if (!keyResp.ok) {
    const extra = envelopeMessage(keyPayload);
    throw new Error(`获取 NAS 公钥失败（HTTP ${keyResp.status}）${extra ? `：${extra}` : ''}`);
  }
  const keyData = isRecord(keyPayload) && isRecord(keyPayload.data) ? keyPayload.data : undefined;
  const rawKey = firstString(
    keyData?.key,
    isRecord(keyPayload) ? keyPayload.key : undefined,
  );
  if (!rawKey) {
    const extra = envelopeMessage(keyPayload);
    throw new Error(`获取 NAS 公钥失败：响应中缺少 data.key${extra ? `（${extra}）` : ''}`);
  }

  // 2. 用 RSA 公钥加密账号密码
  const pem = normalizePemPublicKey(rawKey);
  const encrypt = (value: string): string =>
    crypto
      .publicEncrypt(
        { key: pem, padding: crypto.constants.RSA_PKCS1_PADDING },
        Buffer.from(value, 'utf8'),
      )
      .toString('base64');

  let encUsername: string;
  let encPassword: string;
  try {
    encUsername = encrypt(user);
    encPassword = encrypt(pass);
  } catch (err) {
    throw new Error(`加密登录凭据失败，NAS 公钥可能无效：${errorMessage(err)}`);
  }

  // 3. 提交登录表单
  const form = new URLSearchParams({
    username: encUsername,
    password: encPassword,
    plat: 'web',
    webagent: 'v2',
    rnd: String(Date.now()),
  });

  let loginResp: Response;
  try {
    loginResp = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    });
  } catch (err) {
    throw new Error(`登录请求失败，无法连接极空间 NAS（${base}）：${errorMessage(err)}`);
  }

  const payload = await readJsonSafe(loginResp);
  const msg = envelopeMessage(payload);
  if (!loginResp.ok) {
    throw new Error(`登录失败（HTTP ${loginResp.status}）${msg ? `：${msg}` : '：账号或密码错误'}`);
  }

  const payloadRecord = isRecord(payload) ? payload : undefined;
  const data = payloadRecord && isRecord(payloadRecord.data) ? payloadRecord.data : payloadRecord;

  // 4. 提取 token（兼容多种返回结构，以及 Set-Cookie 中的 token）
  const cookieHeader =
    typeof loginResp.headers.getSetCookie === 'function'
      ? loginResp.headers.getSetCookie().join('; ')
      : loginResp.headers.get('set-cookie') ?? '';
  const cookieTokenMatch = /(?:^|[;,\s])token=([^;,\s]+)/.exec(cookieHeader);
  const cookieToken = cookieTokenMatch ? decodeURIComponent(cookieTokenMatch[1]) : '';

  const token = firstString(
    data?.token,
    data?.access_token,
    data?.accessToken,
    data?.auth_token,
    data?.authToken,
    isRecord(data?.user) ? data.user.token : undefined,
    payloadRecord?.token,
    payloadRecord?.access_token,
    cookieToken,
  );
  if (!token) {
    const code = payloadRecord ? firstString(payloadRecord.code, payloadRecord.status) : '';
    if (code && code !== '200') {
      throw new Error(`登录失败：${msg || `NAS 返回 code=${code}`}`);
    }
    throw new Error(`登录失败：响应中缺少登录令牌${msg ? `（${msg}）` : ''}`);
  }

  // 5. 提取用户信息与 NAS 名称
  const userSrc = isRecord(data?.user)
    ? data.user
    : isRecord(data?.userInfo)
      ? data.userInfo
      : isRecord(data?.user_info)
        ? data.user_info
        : isRecord(data?.profile)
          ? data.profile
          : {};

  const authUser: AuthUser = {
    username: firstString(
      userSrc.username,
      userSrc.user_name,
      userSrc.userName,
      userSrc.account,
      userSrc.name,
    ) || user,
    nickname: firstString(
      userSrc.nickname,
      userSrc.nick_name,
      userSrc.nickName,
      userSrc.display_name,
      userSrc.name,
    ) || undefined,
    avatar: firstString(
      userSrc.avatar,
      userSrc.avatar_url,
      userSrc.avatarUrl,
      userSrc.head_img,
      userSrc.headImg,
    ) || undefined,
  };

  const systemSrc = isRecord(data?.system) ? data.system : {};
  const deviceSrc = isRecord(data?.device) ? data.device : {};
  const nasName = firstString(
    data?.nasName,
    data?.nas_name,
    data?.device_name,
    data?.deviceName,
    deviceSrc.name,
    deviceSrc.nas_name,
    systemSrc.nas_name,
    systemSrc.nasName,
    payloadRecord?.nasName,
    payloadRecord?.nas_name,
  );

  return { token, user: authUser, nasName };
}

/**
 * 校验 token 是否有效：GET /zreader/api/v1/category/list 返回 HTTP 200 且 code === "200"。
 */
export async function validateToken(nasUrl: string, token: string): Promise<boolean> {
  if (typeof token !== 'string' || !token.trim()) return false;
  const base = normalizeNasUrl(nasUrl);
  if (!base) return false;
  try {
    const resp = await fetch(`${base}/zreader/api/v1/category/list`, {
      headers: {
        Cookie: `token=${token.trim()}`,
        Accept: 'application/json',
      },
    });
    if (!resp.ok) return false;
    const json = await resp.json().catch(() => null);
    return isRecord(json) && String(json.code) === '200';
  } catch {
    return false;
  }
}

function appendParam(params: URLSearchParams, key: string, value: unknown): void {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) appendParam(params, key, item);
    return;
  }
  if (typeof value === 'object') {
    params.append(key, JSON.stringify(value));
    return;
  }
  params.append(key, String(value));
}

/**
 * 将对象编码为 application/x-www-form-urlencoded。
 * - 数组值：保留原键逐项 append（如 bookmark_id[] 或 files）
 * - 对象值：JSON.stringify
 * - null/undefined：跳过
 */
export function toFormUrlEncoded(obj: Record<string, unknown>): string {
  const params = new URLSearchParams();
  if (!isRecord(obj)) return '';
  for (const [key, value] of Object.entries(obj)) {
    appendParam(params, key, value);
  }
  return params.toString();
}

function buildQueryString(query: unknown): string {
  if (query === null || query === undefined) return '';
  if (typeof query === 'string') return query.replace(/^\?/, '');
  if (query instanceof URLSearchParams) return query.toString();
  const params = new URLSearchParams();
  if (isRecord(query)) {
    for (const [key, value] of Object.entries(query)) {
      appendParam(params, key, value);
    }
  }
  return params.toString();
}

/**
 * 代理极阅读 zreader API：
 * - 附带 Cookie: token=<token>
 * - POST/PUT/PATCH 的 JSON body 自动转为 x-www-form-urlencoded
 * - JSON 响应中的 file_path 统一规范化为虚拟路径
 */
export async function proxyZReader(
  nasUrl: string,
  token: string,
  method: string,
  subPath: string,
  query?: unknown,
  body?: unknown,
): Promise<ZReaderProxyResult> {
  const base = normalizeNasUrl(nasUrl);
  if (!base) {
    throw new Error('未配置有效的极空间 NAS 地址');
  }
  const cleanPath = String(subPath ?? '').replace(/^\/+/, '');
  const segments = cleanPath.split('/').map((seg) => {
    try {
      return decodeURIComponent(seg);
    } catch {
      return seg;
    }
  });
  if (segments.some((seg) => seg === '..')) {
    throw new Error('非法的代理路径');
  }
  const qs = buildQueryString(query);
  const target = `${base}/zreader/api/v1/${cleanPath}${qs ? `?${qs}` : ''}`;

  const upper = (typeof method === 'string' && method ? method : 'GET').toUpperCase();
  const headers: Record<string, string> = {
    Cookie: `token=${token}`,
    Accept: 'application/json',
  };

  let requestBody: string | undefined;
  if (BODY_METHODS.has(upper) && body !== null && body !== undefined) {
    if (body instanceof URLSearchParams) {
      requestBody = body.toString();
    } else if (typeof body === 'string') {
      const trimmed = body.trim();
      if (trimmed) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          requestBody = isRecord(parsed) ? toFormUrlEncoded(parsed) : trimmed;
        } catch {
          requestBody = trimmed;
        }
      }
    } else if (isRecord(body)) {
      const encoded = toFormUrlEncoded(body);
      if (encoded) requestBody = encoded;
    } else {
      requestBody = String(body);
    }
    if (requestBody !== undefined) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
  }

  let resp: Response;
  try {
    resp = await fetch(target, {
      method: upper,
      headers,
      body: requestBody,
    });
  } catch (err) {
    throw new Error(`请求极阅读服务失败（${base}）：${errorMessage(err)}`);
  }

  const text = await resp.text();
  const contentType = resp.headers.get('content-type') || '';
  let outBody = text;
  let outContentType = contentType || 'application/json; charset=utf-8';

  if (contentType.toLowerCase().includes('json') || /^\s*[[{]/.test(text)) {
    try {
      const parsed: unknown = JSON.parse(text);
      outBody = JSON.stringify(normalizeBookPaths(parsed));
      outContentType = 'application/json; charset=utf-8';
    } catch {
      // 非合法 JSON，按原始文本透传
    }
  }

  return { status: resp.status, contentType: outContentType, body: outBody };
}
