/** 链接分类与路径解析工具 */

export type LinkKind =
  | { kind: 'anchor'; hash: string }
  | { kind: 'external'; url: string }
  | { kind: 'mdFile'; path: string; hash: string }
  | { kind: 'localFile'; path: string }
  | { kind: 'unknown' };

const EXTERNAL_PROTO = /^(https?|ftp|mailto|tel):/i;
const DANGEROUS_PROTO = /^(javascript|data|vbscript):/i;
const MD_EXT = /\.(md|markdown)$/i;
const ABS_PATH = /^([a-zA-Z]:[\\/]|[\\/])/;
const WIN_DRIVE_PATH = /^\/[a-zA-Z]:/;

const DANGEROUS_EXTS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.msi', '.msp', '.ps1', '.vbs', '.vbe',
  '.js', '.jse', '.wsf', '.wsh', '.scr', '.pif', '.reg', '.hta', '.lnk',
  '.cpl', '.msc', '.jar', '.app', '.command', '.sh', '.bash', '.zsh', '.csh',
  '.pkg', '.dmg', '.workflow', '.scpt', '.applescript', '.run', '.bin', '.out',
]);

/** 解码失败时原样返回，避免 `%` 字面量抛 URIError */
function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function classifyPath(pathPart: string, hash: string): LinkKind {
  if (!pathPart) return { kind: 'anchor', hash };
  if (MD_EXT.test(pathPart)) return { kind: 'mdFile', path: pathPart, hash };
  return { kind: 'localFile', path: pathPart };
}

function classifyFileUrl(href: string): LinkKind {
  try {
    const url = new URL(href);
    if (url.protocol.toLowerCase() !== 'file:') return { kind: 'unknown' };
    const hash = url.hash ? safeDecodeURIComponent(url.hash.slice(1)) : '';
    let pathPart = safeDecodeURIComponent(url.pathname);
    if (url.host) {
      const hostPath = pathPart.replace(/\//g, '\\');
      pathPart = `\\\\${url.host}${hostPath}`;
    } else if (WIN_DRIVE_PATH.test(pathPart)) {
      pathPart = pathPart.slice(1);
    } else if (pathPart.startsWith('//')) {
      pathPart = pathPart.replace(/\//g, '\\');
    }
    return classifyPath(pathPart, hash);
  } catch {
    return { kind: 'unknown' };
  }
}

/** 把 markdown 链接 href 归一化分类。href 应该是 markdown-it 渲染后的原始字符串。 */
export function classifyLink(href: string): LinkKind {
  const trimmed = href.trim();
  if (!trimmed) return { kind: 'unknown' };
  if (DANGEROUS_PROTO.test(trimmed)) return { kind: 'unknown' };
  if (trimmed.startsWith('#')) return { kind: 'anchor', hash: safeDecodeURIComponent(trimmed.slice(1)) };
  if (EXTERNAL_PROTO.test(trimmed)) return { kind: 'external', url: trimmed };
  if (/^file:/i.test(trimmed)) return classifyFileUrl(trimmed);

  // 先拆 hash / query，再各解码一次，避免 `#100%` 一类字面量把整段解码打爆。
  const hashIdx = trimmed.indexOf('#');
  let pathPart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const hash = hashIdx >= 0 ? safeDecodeURIComponent(trimmed.slice(hashIdx + 1)) : '';
  const queryIdx = pathPart.indexOf('?');
  if (queryIdx >= 0) pathPart = pathPart.slice(0, queryIdx);
  pathPart = safeDecodeURIComponent(pathPart);

  return classifyPath(pathPart, hash);
}

/**
 * 把 markdown 文件中相对/绝对的链接路径解析为完整文件系统路径。
 * - basePath 用当前打开 md 文件的绝对路径（带文件名）。
 * - href 已经是 decodeURI 后的字符串。
 * - 输出沿用 basePath 的分隔符习惯（Windows 用 `\`，类 UNIX 用 `/`）。
 * - `..` 停在 POSIX `/`、Windows 盘符或 UNC 共享根，不会把根吃掉。
 */
export function resolveLocalPath(basePath: string, href: string): string {
  const sep = detectSep(basePath);
  if (ABS_PATH.test(href) || isUncPath(href)) {
    return clampRoot(href, sep);
  }

  const rawDir = basePath.replace(/[\\/][^\\/]*$/, '');
  const dir = rawDir === '' && basePath.startsWith('/') ? '/' : rawDir;
  const normalizedHref = href.replace(/[\\/]+/g, sep);
  const combined = dir === '/'
    ? `/${normalizedHref}`
    : dir.length > 0
      ? `${dir}${sep}${normalizedHref}`
      : normalizedHref;
  return clampRoot(combined, sep);
}

/** 可执行/脚本扩展名视为危险本地文件，调用方应拦截打开。 */
export function isDangerousLocalFile(filePath: string): boolean {
  // Windows Win32 会忽略文件名末尾的 `.` 与空格，先剥离防止 `.exe.` / `.bat ` 绕过。
  const base = (filePath.split(/[\\/]/).pop() ?? '').replace(/[.\s]+$/, '');
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return false;
  return DANGEROUS_EXTS.has(base.slice(dot).toLowerCase());
}

function isUncPath(p: string): boolean {
  return /^\\\\[^\\]+\\[^\\]+/.test(p) || /^\/\/[^/]+\/[^/]+/.test(p);
}

function detectSep(p: string): '\\' | '/' {
  if (p.includes('\\')) return '\\';
  if (p.includes('/')) return '/';
  return '\\';
}

function unifySlashes(path: string, sep: '\\' | '/'): string {
  return sep === '\\' ? path.replace(/\//g, '\\') : path.replace(/\\/g, '/');
}

function extractRoot(path: string, sep: '\\' | '/'): { root: string; rest: string } {
  if (sep === '\\') {
    // 不能先把连续分隔符压扁，否则 UNC 的 `\\server\share` 会丢掉根。
    const unc = path.match(/^\\\\[^\\]+\\[^\\]+\\?/);
    if (unc) {
      const root = `\\\\${unc[0].slice(2).replace(/\\+$/, '')}\\`;
      return { root, rest: path.slice(unc[0].length) };
    }
    if (/^[a-zA-Z]:\\/.test(path)) {
      return { root: path.slice(0, 3), rest: path.slice(3) };
    }
  }
  if (path.startsWith('/')) {
    return { root: '/', rest: path.slice(1) };
  }
  return { root: '', rest: path };
}

function clampRoot(path: string, sep: '\\' | '/'): string {
  const unified = unifySlashes(path, sep);
  const { root, rest } = extractRoot(unified, sep);
  const result: string[] = [];
  for (const seg of rest.split(sep)) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (result.length > 0) result.pop();
      continue;
    }
    result.push(seg);
  }
  if (!root) return result.join(sep);
  if (result.length === 0) {
    if (root === '/') return '/';
    // Windows 盘符根必须保留 `C:\`，否则 `C:` 是该盘当前工作目录而非根目录。
    if (/^[a-zA-Z]:\\$/.test(root)) return root;
    return root.endsWith(sep) ? root.slice(0, -1) || root : root;
  }
  const prefix = root.endsWith(sep) || root === '/' ? root : `${root}${sep}`;
  return `${prefix}${result.join(sep)}`;
}
