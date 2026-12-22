import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';

import cookieParser from 'cookie-parser';
import express from 'express';
import type {
  NextFunction,
  Request as ExpressRequest,
  Response as ExpressResponse,
} from 'express';

import type { AuthUser, LoginRequest, SessionResponse } from '../shared/contracts.js';
import {
  loginToNas,
  normalizeNasUrl,
  proxyZReader,
  validateToken,
} from './nasClient.js';
import { normalizeVirtualPath } from './pathNormalizer.js';
import {
  decodeSignedSession,
  encodeSignedSession,
  parseBoolEnv,
  resolveTargetNasUrl,
  type SessionPayload,
} from './security.js';

const PORT = Number(process.env.PORT) || 3080;
const ZSPACE_URL = normalizeNasUrl(process.env.ZSPACE_URL || '');
const LOCK_ZSPACE_URL = parseBoolEnv(process.env.LOCK_ZSPACE_URL);
const EFFECTIVE_LOCK = LOCK_ZSPACE_URL && Boolean(ZSPACE_URL);
if (LOCK_ZSPACE_URL && !ZSPACE_URL) {
  console.warn(
    '[zspace-server] WARNING: LOCK_ZSPACE_URL=true 但未配置有效的 ZSPACE_URL，锁定无法生效。',
  );
}
const configuredSecret = (process.env.SESSION_SECRET || '').trim();
if (!configuredSecret) {
  console.warn(
    '[zspace-server] WARNING: 未配置 SESSION_SECRET，已生成临时随机密钥；服务重启后现有登录会话将失效。',
  );
}
const SESSION_SECRET = configuredSecret || crypto.randomBytes(32).toString('hex');
const SESSION_COOKIE = 'zreader_session';
const SESSION_MAX_AGE = 30 * 24 * 3600 * 1000;
const CONVERT_TIMEOUT_MS = 180_000;

const app = express();

app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function getSession(req: ExpressRequest): SessionPayload | null {
  const cookies = isRecord(req.cookies) ? req.cookies : undefined;
  const raw = cookies?.[SESSION_COOKIE];
  if (typeof raw !== 'string') return null;
  const session = decodeSignedSession(raw, SESSION_SECRET);
  if (!session) return null;
  if (EFFECTIVE_LOCK && session.nasUrl !== ZSPACE_URL) return null;
  return session;
}

function setSessionCookie(req: ExpressRequest, res: ExpressResponse, session: SessionPayload): void {
  const forwardedProto = req.headers['x-forwarded-proto'];
  const firstProto = (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const secure = req.secure || firstProto === 'https';
  res.cookie(SESSION_COOKIE, encodeSignedSession(session, SESSION_SECRET), {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: SESSION_MAX_AGE,
    path: '/',
  });
}

function clearSessionCookie(res: ExpressResponse): void {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

function unauthorized(res: ExpressResponse): void {
  res.status(401).json({ code: '401', msg: '未登录或会话已过期', data: null });
}

function getSplat(req: ExpressRequest): string {
  const params = req.params as Record<string, unknown>;
  const raw = params.splat;
  if (Array.isArray(raw)) {
    return raw.map((part) => String(part)).join('/');
  }
  if (typeof raw === 'string') return raw;
  // 兜底：从路径中剥离前缀（例如 /api/zreader/books/list）
  const match = /^\/api\/(?:zreader|cover)\/?(.*)$/.exec(req.path);
  return match ? match[1] : '';
}

function copyUpstreamHeader(upstream: Response, res: ExpressResponse, name: string): void {
  const value = upstream.headers.get(name);
  if (value) res.setHeader(name, value);
}

async function pipeWebBody(
  body: NodeWebReadableStream<Uint8Array>,
  res: ExpressResponse,
): Promise<void> {
  const nodeStream = Readable.fromWeb(body);
  await pipeline(nodeStream, res);
}

// ---------------------------------------------------------------------------
// 健康检查
// ---------------------------------------------------------------------------

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, nasUrlLocked: EFFECTIVE_LOCK });
});

// ---------------------------------------------------------------------------
// 认证
// ---------------------------------------------------------------------------

app.post('/api/auth/login', async (req, res) => {
  const body: LoginRequest = isRecord(req.body) ? (req.body as LoginRequest) : {};
  const rawNasUrl = typeof body.nasUrl === 'string' ? body.nasUrl.trim() : '';
  const target = resolveTargetNasUrl(rawNasUrl, ZSPACE_URL, LOCK_ZSPACE_URL);
  if (target.error || !target.nasUrl) {
    res.status(400).json({
      authenticated: false,
      nasUrl: ZSPACE_URL,
      nasUrlLocked: EFFECTIVE_LOCK,
      message:
        target.error || '请填写有效的极空间 NAS 地址（例如 http://192.168.1.100:5055）',
    });
    return;
  }
  const nasUrl = target.nasUrl;
  const tokenInput = typeof body.token === 'string' ? body.token.trim() : '';
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  try {
    // 方式一：直接提供 token（先校验有效性）
    if (tokenInput && !(username && password.trim())) {
      const valid = await validateToken(nasUrl, tokenInput);
      if (!valid) {
        res.status(401).json({
          authenticated: false,
          nasUrl,
          nasUrlLocked: EFFECTIVE_LOCK,
          message: '登录令牌无效或已过期',
        });
        return;
      }
      const user: AuthUser = username ? { username } : { username: 'zspace' };
      const session: SessionPayload = { nasUrl, token: tokenInput, user, nasName: '' };
      setSessionCookie(req, res, session);
      const response: SessionResponse = {
        authenticated: true,
        user,
        nasUrl,
        nasName: session.nasName,
        nasUrlLocked: EFFECTIVE_LOCK,
      };
      res.json(response);
      return;
    }

    // 方式二：账号密码登录
    if (!username || !password.trim()) {
      res.status(400).json({
        authenticated: false,
        nasUrl,
        nasUrlLocked: EFFECTIVE_LOCK,
        message: '请输入极空间账号和密码',
      });
      return;
    }

    const result = await loginToNas(nasUrl, username, password);
    const session: SessionPayload = {
      nasUrl,
      token: result.token,
      user: result.user,
      nasName: result.nasName,
    };
    setSessionCookie(req, res, session);
    const response: SessionResponse = {
      authenticated: true,
      user: result.user,
      nasUrl,
      nasName: result.nasName,
      nasUrlLocked: EFFECTIVE_LOCK,
    };
    res.json(response);
  } catch (err) {
    res.status(401).json({
      authenticated: false,
      nasUrl,
      nasUrlLocked: EFFECTIVE_LOCK,
      message: errorMessage(err),
    });
  }
});

app.get('/api/auth/me', async (req, res) => {
  const session = getSession(req);
  if (!session) {
    const response: SessionResponse = {
      authenticated: false,
      nasUrl: ZSPACE_URL,
      nasUrlLocked: EFFECTIVE_LOCK,
    };
    res.json(response);
    return;
  }

  const valid = await validateToken(session.nasUrl, session.token);
  if (!valid) {
    clearSessionCookie(res);
    const response: SessionResponse = {
      authenticated: false,
      nasUrl: session.nasUrl,
      nasUrlLocked: EFFECTIVE_LOCK,
    };
    res.json(response);
    return;
  }

  const response: SessionResponse = {
    authenticated: true,
    user: session.user,
    nasUrl: session.nasUrl,
    nasName: session.nasName,
    nasUrlLocked: EFFECTIVE_LOCK,
  };
  res.json(response);
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// zreader API 反向代理（Express 5 通配写法）
// ---------------------------------------------------------------------------

app.all('/api/zreader/{*splat}', async (req, res) => {
  const session = getSession(req);
  if (!session) {
    unauthorized(res);
    return;
  }

  const subPath = getSplat(req);
  const upper = req.method.toUpperCase();
  const hasBody = upper === 'POST' || upper === 'PUT' || upper === 'PATCH';

  try {
    const result = await proxyZReader(
      session.nasUrl,
      session.token,
      upper,
      subPath,
      req.query,
      hasBody ? req.body : undefined,
    );
    res.status(result.status);
    res.setHeader('Content-Type', result.contentType);
    res.send(result.body);
  } catch (err) {
    res.status(502).json({
      code: '502',
      msg: errorMessage(err),
      data: null,
    });
  }
});

// ---------------------------------------------------------------------------
// 封面静态资源代理
// ---------------------------------------------------------------------------

app.get('/api/cover/{*splat}', async (req, res) => {
  const session = getSession(req);
  if (!session) {
    unauthorized(res);
    return;
  }

  const rest = getSplat(req).replace(/^\/+/, '');
  const hasTraversal = rest.split('/').some((seg) => {
    try {
      return decodeURIComponent(seg) === '..';
    } catch {
      return seg === '..';
    }
  });
  if (hasTraversal) {
    res.status(400).json({ code: '400', msg: '非法的封面路径', data: null });
    return;
  }
  const target = `${normalizeNasUrl(session.nasUrl)}/zreader_static/${rest}`;

  try {
    const upstream = await fetch(target, {
      headers: {
        Cookie: `token=${session.token}`,
        Accept: 'image/*,*/*;q=0.8',
        'Accept-Encoding': 'identity',
      },
    });

    res.status(upstream.status);
    res.setHeader(
      'Cache-Control',
      upstream.ok ? 'public, max-age=86400' : 'no-store',
    );
    copyUpstreamHeader(upstream, res, 'content-type');
    copyUpstreamHeader(upstream, res, 'content-length');

    if (!upstream.body) {
      res.end();
      return;
    }
    await pipeWebBody(
      upstream.body as unknown as NodeWebReadableStream<Uint8Array>,
      res,
    );
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({ code: '502', msg: `封面代理失败：${errorMessage(err)}`, data: null });
    } else {
      res.destroy();
    }
  }
});

// ---------------------------------------------------------------------------
// 书籍文件下载代理（必须使用 /v2/file/download）
// ---------------------------------------------------------------------------

app.get('/api/book/file', async (req, res) => {
  const session = getSession(req);
  if (!session) {
    unauthorized(res);
    return;
  }

  const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
  if (!rawPath.trim()) {
    res.status(400).json({ code: '400', msg: '缺少 path 参数', data: null });
    return;
  }

  const vpath = normalizeVirtualPath(rawPath);
  const target = `${normalizeNasUrl(session.nasUrl)}/v2/file/download?path=${encodeURIComponent(vpath)}`;

  const headers: Record<string, string> = {
    Cookie: `token=${session.token}`,
    Accept: '*/*',
    'Accept-Encoding': 'identity',
  };
  const range = req.headers.range;
  if (typeof range === 'string' && range) {
    headers.Range = range;
  }

  try {
    const upstream = await fetch(target, { headers });

    res.status(upstream.status);
    copyUpstreamHeader(upstream, res, 'content-type');
    copyUpstreamHeader(upstream, res, 'content-length');
    copyUpstreamHeader(upstream, res, 'content-range');
    copyUpstreamHeader(upstream, res, 'accept-ranges');

    if (!upstream.body) {
      res.end();
      return;
    }
    await pipeWebBody(
      upstream.body as unknown as NodeWebReadableStream<Uint8Array>,
      res,
    );
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({ code: '502', msg: `文件下载失败：${errorMessage(err)}`, data: null });
    } else {
      res.destroy();
    }
  }
});

// ---------------------------------------------------------------------------
// 书籍格式转换代理（超时 180s）
// ---------------------------------------------------------------------------

app.get('/api/book/convert', async (req, res) => {
  const session = getSession(req);
  if (!session) {
    unauthorized(res);
    return;
  }

  const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
  if (!rawPath.trim()) {
    res.status(400).json({ code: '400', msg: '缺少 path 参数', data: null });
    return;
  }

  const vpath = normalizeVirtualPath(rawPath);
  const target = `${normalizeNasUrl(session.nasUrl)}/zreader/api/v1/books/convert?file_path=${encodeURIComponent(vpath)}`;

  const controller = new AbortController();
  const handleReqClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  req.on('close', handleReqClose);
  const timeoutSignal = AbortSignal.timeout(CONVERT_TIMEOUT_MS);

  try {
    const upstream = await fetch(target, {
      headers: {
        Cookie: `token=${session.token}`,
        Accept: '*/*',
        'Accept-Encoding': 'identity',
      },
      signal: AbortSignal.any([controller.signal, timeoutSignal]),
    });

    res.status(upstream.status);
    copyUpstreamHeader(upstream, res, 'content-type');
    copyUpstreamHeader(upstream, res, 'content-length');
    copyUpstreamHeader(upstream, res, 'content-disposition');
    copyUpstreamHeader(upstream, res, 'cache-control');

    if (!upstream.body) {
      res.end();
      return;
    }
    await pipeWebBody(
      upstream.body as unknown as NodeWebReadableStream<Uint8Array>,
      res,
    );
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (controller.signal.aborted && !timeoutSignal.aborted) {
      // 客户端已断开，无需再响应
      if (!res.headersSent) res.destroy();
      return;
    }
    if (name === 'TimeoutError' || name === 'AbortError') {
      if (!res.headersSent) {
        res.status(504).json({ code: '504', msg: '书籍转换超时（180 秒）', data: null });
      } else {
        res.destroy();
      }
      return;
    }
    if (!res.headersSent) {
      res.status(502).json({ code: '502', msg: `书籍转换失败：${errorMessage(err)}`, data: null });
    } else {
      res.destroy();
    }
  } finally {
    req.off('close', handleReqClose);
  }
});

// 未匹配的 /api 请求
app.use('/api', (_req, res) => {
  res.status(404).json({ code: '404', msg: '接口不存在', data: null });
});

// ---------------------------------------------------------------------------
// 生产静态托管（dist/index.html 存在时启用）
// ---------------------------------------------------------------------------

const distDir = path.resolve(process.cwd(), 'dist');
const indexHtml = path.join(distDir, 'index.html');

if (fs.existsSync(indexHtml)) {
  app.use(express.static(distDir));
  // Express 5 兼容：使用正则匹配非 /api 的 GET 请求，回退到 index.html
  app.get(/^\/(?!api(?:\/|$)).*/, (_req, res) => {
    res.sendFile(indexHtml);
  });
}

// 统一错误处理
app.use((err: unknown, _req: ExpressRequest, res: ExpressResponse, _next: NextFunction) => {
  console.error('[zspace-server] 未处理错误:', errorMessage(err));
  if (res.headersSent) {
    res.end();
    return;
  }
  res.status(500).json({ code: '500', msg: `服务内部错误：${errorMessage(err)}`, data: null });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(
    `[zspace-server] 极阅读 BFF 已启动: http://0.0.0.0:${PORT} (ZSPACE_URL=${ZSPACE_URL || '未预设，由登录页填写'}, locked=${EFFECTIVE_LOCK})`,
  );
});

export default app;
