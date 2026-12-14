import { isMac } from './platform';

/**
 * 路径比较归一化：统一分隔符并转小写用于去重。
 * Windows: 反斜杠 + 大小写不敏感 → 统一为反斜杠小写
 * macOS:   正斜杠 + HFS/APFS 默认大小写不敏感 → 仅转小写
 * Linux:   正斜杠 + 大小写敏感 → 保留原样
 */
export function normalizePathKey(p: string): string {
  if (isMac()) {
    return p.toLowerCase();
  }
  return p.replace(/\//g, '\\').replace(/\\+/g, '\\').toLowerCase();
}
