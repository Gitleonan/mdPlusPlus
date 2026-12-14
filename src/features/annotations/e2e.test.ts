import { describe, expect, it, beforeEach, vi } from 'vitest';
import { computeLineDiff } from '../../utils/diff';
import { useAnnotationStore } from '../../stores/annotationStore';
import { useRevisionStore } from '../../stores/revisionStore';
import { buildAnnotationPrompt } from './prompt';
import type { AnnotationAnchor } from '../../types';
import { writeFile } from '../../ipc/files';

vi.mock('../../ipc/annotations', async () => {
  const actual = await import('../../ipc/annotations');
  return {
    ...actual,
    tauriAnnotationRepository: actual.createMemoryAnnotationRepository(),
  };
});

vi.mock('../../ipc/files', () => ({
  writeFile: vi.fn(async () => undefined),
}));

vi.mock('../markdown/render', () => ({
  renderMarkdownDocument: () => ({ html: '', toc: [] }),
}));

const FILE = 'E:\\docs\\e2e.md';
const V1 = '# Title\n\nhello world\n';
const V2 = '# Title\n\nhello world\nnew line from AI\n';

function anchorOf(source: string, quote: string): AnnotationAnchor {
  const start = source.indexOf(quote);
  return {
    quote,
    prefix: source.slice(Math.max(0, start - 32), start),
    suffix: source.slice(start + quote.length, start + quote.length + 32),
    startLine: source.slice(0, start).split('\n').length,
    endLine: source.slice(0, start + quote.length).split('\n').length,
    sourceStart: start,
    sourceEnd: start + quote.length,
    originView: 'preview',
  };
}

describe('批注主闭环：创建 → 复制 → 外部改动 → diff → 逐块确认', () => {
  beforeEach(() => {
    useRevisionStore.getState().disableRevisionMode();
    useAnnotationStore.setState({ byFile: {}, sources: {}, selectedId: null });
    vi.mocked(writeFile).mockClear();
  });

  it('完整走通：撤回保持批注可定位，保留记录决定', async () => {
    // 1. 用户在预览里选中 hello world 并写批注
    const created = await useAnnotationStore
      .getState()
      .create(FILE, V1, anchorOf(V1, 'hello world'), '把 hello 改成 hi');
    expect(created).not.toBeNull();
    const resolvedBefore = useAnnotationStore.getState().byFile[Object.keys(useAnnotationStore.getState().byFile)[0]];
    expect(resolvedBefore).toHaveLength(1);
    expect(resolvedBefore[0].anchorState).toBe('anchored');

    // 2. 复制给 AI（prompt 含文件、行号与意见）
    const prompt = buildAnnotationPrompt(FILE, resolvedBefore);
    expect(prompt).toContain('e2e.md');
    expect(prompt).toContain('hello world');
    expect(prompt).toContain('把 hello 改成 hi');
    expect(prompt).toContain('第 3 行');

    // 3. 监听中：AI 从外部追加了一行
    useRevisionStore.getState().enableRevisionMode(V1);
    const hunks = computeLineDiff(V1, V2);
    useRevisionStore.getState().addRevision(V1, V2, hunks);
    useAnnotationStore.getState().reanchor(FILE, V2, hunks);

    // 4. 批注仍能重定位（选中内容未受改动波及，不挂变更组）
    const resolvedAfter = useAnnotationStore.getState().byFile[Object.keys(useAnnotationStore.getState().byFile)[0]];
    expect(resolvedAfter[0].anchorState).toBe('anchored');
    expect(resolvedAfter[0].linkedRevSegment).toBeUndefined();

    // 5. 逐块确认：先撤回这一块 → 文件写回 V1，批注保持定位
    const revision = useRevisionStore.getState().revisions[0];
    await useRevisionStore.getState().rejectSegment(FILE, 0);
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(vi.mocked(writeFile).mock.calls[0][1]).toBe(V1);
    expect(useRevisionStore.getState().revisions[0].newSource).toBe(V1);
    const afterReject = useAnnotationStore.getState().byFile[Object.keys(useAnnotationStore.getState().byFile)[0]];
    expect(afterReject[0].anchorState).toBe('anchored');

    // 6. 再来一轮：这次保留
    useAnnotationStore.getState().reanchor(FILE, V2, computeLineDiff(V1, V2));
    useRevisionStore.getState().addRevision(V1, V2, computeLineDiff(V1, V2));
    useRevisionStore.getState().acceptSegment(0);
    const revId = useRevisionStore.getState().currentRevisionId!;
    expect(useRevisionStore.getState().hunkDecisions[`${revId}:0`]).toBe('accepted');
    void revision;
  });
});
