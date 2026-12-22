/**
 * 路径与公钥规范化工具。
 *
 * NAS 返回的 file_path 可能是真实存储路径（/tmp/zfsv3/... 或 /tmp/zfsv2/...），
 * 对外统一暴露虚拟路径（如 /sata11/my/data/...），以便前端与官方 App 语义一致。
 */

const ZFSV3_PUBLIC_RE = /^\/tmp\/zfsv3\/([^/]+)\/public(\/.*)?$/;
const ZFSV3_USER_DATA_RE = /^\/tmp\/zfsv3\/([^/]+)\/[^/]+\/data(\/.*)?$/;
const ZFSV2_PUBLIC_RE = /^\/tmp\/zfsv2\/zenith_sata\/public(\/.*)?$/;
const ZFSV2_USER_DATA_RE = /^\/tmp\/zfsv2\/zenith_sata\/[^/]+\/data(\/.*)?$/;

/**
 * 将 NAS 真实存储路径转换为虚拟路径。
 * - /tmp/zfsv3/<disk>/public/...        -> /<disk>/public/...
 * - /tmp/zfsv3/<disk>/<user>/data/...   -> /<disk>/my/data/...
 * - /tmp/zfsv2/zenith_sata/public/...   -> /sata1/public/...
 * - /tmp/zfsv2/zenith_sata/<user>/data/... -> /sata1/my/data/...
 * 已经是虚拟路径或空字符串则原样返回。
 */
export function normalizeVirtualPath(p: string): string {
  if (typeof p !== 'string') return '';
  const raw = p.trim();
  if (!raw) return p;

  let m = ZFSV3_PUBLIC_RE.exec(raw);
  if (m) return `/${m[1]}/public${m[2] ?? ''}`;

  m = ZFSV3_USER_DATA_RE.exec(raw);
  if (m) return `/${m[1]}/my/data${m[2] ?? ''}`;

  m = ZFSV2_PUBLIC_RE.exec(raw);
  if (m) return `/sata1/public${m[1] ?? ''}`;

  m = ZFSV2_USER_DATA_RE.exec(raw);
  if (m) return `/sata1/my/data${m[1] ?? ''}`;

  return raw;
}

const PEM_BEGIN_RE = /-----BEGIN [A-Z0-9 ]+-----/;
const PEM_END_RE = /-----END [A-Z0-9 ]+-----/;

/**
 * 规范化极空间 /key/pub 返回的公钥。
 * data.key 可能已经带有 PEM 头尾，也可能只是一段 base64；
 * 不带头尾时必须每 64 字符换行并包裹 PEM 头尾，否则 OpenSSL 会报 ERR_OSSL_UNSUPPORTED。
 */
export function normalizePemPublicKey(raw: string): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '';

  if (PEM_BEGIN_RE.test(text) && PEM_END_RE.test(text)) {
    return text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .join('\n');
  }

  const body = text
    .replace(/-----[^-]+-----/g, '')
    .replace(/\s+/g, '');
  if (!body) return '';

  const lines: string[] = [];
  for (let i = 0; i < body.length; i += 64) {
    lines.push(body.slice(i, i + 64));
  }
  return `-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeNode(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeNode(item));
  }
  if (!isPlainRecord(value)) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) {
    if (key === 'file_path' && typeof val === 'string') {
      out[key] = normalizeVirtualPath(val);
    } else {
      out[key] = normalizeNode(val);
    }
  }
  return out;
}

/**
 * 递归遍历对象/数组，把名为 file_path 的字符串字段规范化为虚拟路径。
 * 不修改入参，返回结构相同的新对象/数组。
 */
export function normalizeBookPaths<T>(data: T): T {
  return normalizeNode(data) as T;
}
