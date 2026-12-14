import { describe, expect, it } from 'vitest';
import { annotationPathKey, createMemoryAnnotationRepository } from './annotations';

describe('annotationPathKey', () => {
  it('输出 16 位十六进制', async () => {
    expect(await annotationPathKey('E:/docs/note.md')).toMatch(/^[0-9a-f]{16}$/);
  });

  it('同一路径稳定，大小写与分隔符差异归一到同一键', async () => {
    const a = await annotationPathKey('E:/Docs/Note.md');
    const b = await annotationPathKey('E:/Docs/Note.md');
    expect(a).toBe(b);
    // normalizePathKey 在 Windows/macOS 上都转小写
    expect(await annotationPathKey('e:/docs/note.md')).toBe(a);
  });
});

describe('createMemoryAnnotationRepository', () => {
  it('保存后可读回，不同仓库实例互不影响', async () => {
    const repo = createMemoryAnnotationRepository();
    await repo.save('E:/a.md', []);
    expect(await repo.load('E:/a.md')).toMatchObject({ version: 1, items: [] });
    expect(await repo.load('E:/b.md')).toBeNull();
    expect(await createMemoryAnnotationRepository().load('E:/a.md')).toBeNull();
  });
});
