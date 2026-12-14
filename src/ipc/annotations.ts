import { invoke } from '@tauri-apps/api/core';
import { normalizePathKey } from '../utils/path';
import type { Annotation, AnnotationFile } from '../types';

export interface AnnotationRepository {
  load(filePath: string): Promise<AnnotationFile | null>;
  save(filePath: string, items: Annotation[]): Promise<void>;
}

function assertAnnotationFile(value: unknown): AnnotationFile | null {
  if (!value || typeof value !== 'object') return null;
  const file = value as Partial<AnnotationFile>;
  if (file.version !== 1 || !Array.isArray(file.items)) return null;
  const items = file.items.filter(
    (item): item is Annotation =>
      !!item
      && typeof item.id === 'string'
      && typeof item.comment === 'string'
      && !!item.anchor
      && typeof item.anchor.quote === 'string',
  );
  return { ...(file as AnnotationFile), items };
}

/** FNV-1a 兜底（仅当 WebView 无 SubtleCrypto 时使用），确定性即可，不做安全用途 */
function fnvPathKey(raw: string): string {
  const bytes = new TextEncoder().encode(raw);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * 批注文件键：normalizePathKey 后取 SHA-256 前 16 位十六进制。
 * 必须在调用时计算：WebView2 在 tauri:// 与 dev http 下都提供 SubtleCrypto；
 * 极端缺 crypto.subtle 的环境退化到 FNV-1a（同一环境内仍稳定）。
 */
export async function annotationPathKey(filePath: string): Promise<string> {
  const normalized = normalizePathKey(filePath);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return `fnv-${fnvPathKey(normalized)}`;
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  const bytes = new Uint8Array(digest).slice(0, 8);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export const tauriAnnotationRepository: AnnotationRepository = {
  async load(filePath) {
    const pathKey = await annotationPathKey(filePath);
    const raw = await invoke<string | null>('read_annotations', { pathKey });
    if (raw == null) return null;
    try {
      return assertAnnotationFile(JSON.parse(raw));
    } catch (err) {
      console.error('[annotations] 批注文件解析失败', err);
      return null;
    }
  },

  async save(filePath, items) {
    const pathKey = await annotationPathKey(filePath);
    const file: AnnotationFile = {
      version: 1,
      filePath,
      updatedAt: Date.now(),
      items,
    };
    await invoke('write_annotations', { pathKey, content: JSON.stringify(file, null, 2) });
  },
};

/** 无痕模式与单测使用的内存实现 */
export function createMemoryAnnotationRepository(): AnnotationRepository {
  const store = new Map<string, AnnotationFile>();
  return {
    async load(filePath) {
      const file = store.get(normalizePathKey(filePath));
      return file ? structuredClone(file) : null;
    },
    async save(filePath, items) {
      store.set(normalizePathKey(filePath), {
        version: 1,
        filePath,
        updatedAt: Date.now(),
        items: structuredClone(items),
      });
    },
  };
}

export const memoryAnnotationRepository = createMemoryAnnotationRepository();
