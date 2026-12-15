import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ipc/annotations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ipc/annotations')>();
  return {
    ...actual,
    tauriAnnotationRepository: actual.createMemoryAnnotationRepository(),
  };
});

import { useAnnotationStore } from './annotationStore';
import { normalizePathKey } from '../utils/path';
import type { AnnotationAnchor } from '../types';

const FILE = 'E:/notes/annotation-store-test.md';
const SOURCE = '第一行\n需要修改的句子\n最后一行';
const KEY = normalizePathKey(FILE);

function makeAnchor(): AnnotationAnchor {
  return {
    quote: '需要修改的句子',
    prefix: '第一行\n',
    suffix: '\n最后一行',
    startLine: 2,
    endLine: 2,
    sourceStart: 4,
    sourceEnd: 11,
    originView: 'preview',
  };
}

describe('annotationStore', () => {
  beforeEach(() => {
    useAnnotationStore.setState({ byFile: {}, sources: {}, panelOpen: false, filter: 'open' });
  });

  it('创建批注：去空白、定位排序、序号从 1 开始', async () => {
    const created = await useAnnotationStore.getState().create(FILE, SOURCE, makeAnchor(), '  这里需要例子  ');
    expect(created?.comment).toBe('这里需要例子');

    const resolved = useAnnotationStore.getState().byFile[KEY];
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({ index: 1, anchorState: 'anchored', startLine: 2, endLine: 2 });
  });

  it('空意见不创建批注', async () => {
    await useAnnotationStore.getState().create(FILE, SOURCE, makeAnchor(), '   ');
    expect(useAnnotationStore.getState().byFile[KEY] ?? []).toHaveLength(0);
  });

  it('创建后可从仓库重新加载（持久化往返）', async () => {
    await useAnnotationStore.getState().create(FILE, SOURCE, makeAnchor(), '意见 A');
    useAnnotationStore.setState({ byFile: {}, sources: {} });

    await useAnnotationStore.getState().load(FILE, SOURCE);
    const resolved = useAnnotationStore.getState().byFile[KEY];
    expect(resolved).toHaveLength(1);
    expect(resolved[0].annotation.comment).toBe('意见 A');
  });

  it('更新意见、切换状态、删除', async () => {
    await useAnnotationStore.getState().create(FILE, SOURCE, makeAnchor(), '旧意见');
    const id = useAnnotationStore.getState().byFile[KEY][0].annotation.id;

    await useAnnotationStore.getState().updateComment(FILE, id, ' 新意见 ');
    expect(useAnnotationStore.getState().byFile[KEY][0].annotation.comment).toBe('新意见');

    await useAnnotationStore.getState().setStatus(FILE, id, 'resolved');
    expect(useAnnotationStore.getState().byFile[KEY][0].annotation.status).toBe('resolved');

    await useAnnotationStore.getState().remove(FILE, id);
    expect(useAnnotationStore.getState().byFile[KEY]).toHaveLength(0);
  });

  it('reanchor 在外部改动后重定位行号，并给重叠批注挂修订组', async () => {
    await useAnnotationStore.getState().create(FILE, SOURCE, makeAnchor(), '意见');
    const shifted = '新增行\n第一行\n需要修改的句子\n最后一行';
    const hunks = [
      { type: 'added' as const, content: '新增行', newLineNo: 1 },
      { type: 'unchanged' as const, content: '第一行', oldLineNo: 1, newLineNo: 2 },
      { type: 'unchanged' as const, content: '需要修改的句子', oldLineNo: 2, newLineNo: 3 },
    ];
    useAnnotationStore.getState().reanchor(FILE, shifted, hunks);

    const resolved = useAnnotationStore.getState().byFile[KEY][0];
    expect(resolved.startLine).toBe(3);
    expect(resolved.endLine).toBe(3);
    expect(resolved.linkedRevSegment).toBeUndefined();
  });

  it('不同文件互不影响', async () => {
    await useAnnotationStore.getState().create(FILE, SOURCE, makeAnchor(), '文件 A');
    await useAnnotationStore.getState().create('E:/notes/other.md', SOURCE, makeAnchor(), '文件 B');
    await useAnnotationStore.getState().remove(FILE, useAnnotationStore.getState().byFile[KEY][0].annotation.id);

    const other = useAnnotationStore.getState().byFile[normalizePathKey('E:/notes/other.md')];
    expect(other).toHaveLength(1);
  });

  it('clearAnnotations 清空当前文件全部批注并同步持久化，不影响其他文件', async () => {
    await useAnnotationStore.getState().create(FILE, SOURCE, makeAnchor(), '意见 A');
    await useAnnotationStore.getState().create(FILE, SOURCE, makeAnchor(), '意见 B');
    useAnnotationStore.getState().select(useAnnotationStore.getState().byFile[KEY][0].annotation.id);
    useAnnotationStore.getState().setStatus(FILE, useAnnotationStore.getState().byFile[KEY][0].annotation.id, 'resolved');
    const otherFile = 'E:/notes/other.md';
    await useAnnotationStore.getState().create(otherFile, SOURCE, makeAnchor(), '文件 B');

    await useAnnotationStore.getState().clearAnnotations(FILE);

    expect(useAnnotationStore.getState().byFile[KEY]).toEqual([]);
    expect(useAnnotationStore.getState().selectedId).toBeNull();
    expect(useAnnotationStore.getState().byFile[normalizePathKey(otherFile)]).toHaveLength(1);

    // 内存状态清空后从仓库重新加载，确认持久化同样为空
    useAnnotationStore.setState((state) => ({
      byFile: Object.fromEntries(Object.entries(state.byFile).filter(([key]) => key !== KEY)),
      sources: {},
    }));
    await useAnnotationStore.getState().load(FILE, SOURCE);
    expect(useAnnotationStore.getState().byFile[KEY]).toHaveLength(0);
  });
});
