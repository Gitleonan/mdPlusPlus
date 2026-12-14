import { describe, expect, it, beforeEach, vi } from 'vitest';

vi.mock('../ipc/files', () => ({ writeFile: vi.fn(async () => undefined) }));
vi.mock('../features/markdown/render', () => ({
  renderMarkdownDocument: () => ({ html: '', toc: [] }),
}));

import { MAX_REVISIONS, applyHunkDecisions, useRevisionStore } from './revisionStore';
import { computeLineDiff } from '../utils/diff';
import { writeFile } from '../ipc/files';
import type { Revision, RevisionHunk } from '../types';

const hunk = (content: string): RevisionHunk => ({
  type: 'added',
  content,
  newLineNo: 1,
});

describe('revisionStore', () => {
  beforeEach(() => {
    useRevisionStore.setState({
      isRevisionMode: false,
      revisions: [],
      currentRevisionId: null,
      currentSegmentIndex: 0,
      snapshotSource: '',
    });
  });

  it('keeps a bounded number of revisions while preserving the latest one', () => {
    useRevisionStore.getState().enableRevisionMode('');
    for (let i = 0; i < MAX_REVISIONS + 5; i++) {
      useRevisionStore.getState().addRevision(`old ${i}`, `new ${i}`, [hunk(`line ${i}`)]);
    }
    const state = useRevisionStore.getState();
    expect(state.revisions).toHaveLength(MAX_REVISIONS);
    expect(state.revisions[state.revisions.length - 1]?.newSource).toBe(`new ${MAX_REVISIONS + 4}`);
    expect(state.currentRevisionId).toBe(state.revisions[state.revisions.length - 1]?.id);
  });

  it('does not mutate the payload when under the limit', () => {
    useRevisionStore.getState().enableRevisionMode('base');
    useRevisionStore.getState().addRevision('base', 'next', [hunk('next')]);
    expect(useRevisionStore.getState().revisions).toHaveLength(1);
    expect(useRevisionStore.getState().revisions[0].oldSource).toBe('base');
  });

  it('acceptSegment 记录当前变更组的决定', () => {
    useRevisionStore.setState({ hunkDecisions: {} });
    useRevisionStore.getState().enableRevisionMode('a\n');
    useRevisionStore.getState().addRevision('a\n', 'b\n', computeLineDiff('a\n', 'b\n'));
    const revisionId = useRevisionStore.getState().currentRevisionId!;

    useRevisionStore.getState().acceptSegment();
    expect(useRevisionStore.getState().hunkDecisions[`${revisionId}:0`]).toBe('accepted');
  });

  it('rejectSegment 撤回当前块：恢复旧内容并写回文件、diff 重算', async () => {
    vi.mocked(writeFile).mockClear();
    const oldSource = 'a\nb\nc\n';
    const newSource = 'a\nB\nc\n';
    const revision: Revision = {
      id: 'rev-reject',
      timestamp: 0,
      oldSource,
      newSource,
      hunks: computeLineDiff(oldSource, newSource),
    };
    useRevisionStore.setState({
      isRevisionMode: true,
      revisions: [revision],
      currentRevisionId: revision.id,
      currentSegmentIndex: 0,
      hunkDecisions: {},
      snapshotSource: oldSource,
    });

    await useRevisionStore.getState().rejectSegment('E:/notes/reject.md');

    const state = useRevisionStore.getState();
    expect(writeFile).toHaveBeenCalledWith('E:/notes/reject.md', oldSource);
    expect(state.revisions[0].newSource).toBe(oldSource);
    expect(state.revisions[0].hunks.every((h) => h.type === 'unchanged')).toBe(true);
    expect(state.currentSegmentIndex).toBe(0);
    expect(state.hunkDecisions).toEqual({});
  });

  it('只撤回指定组，其余已保留组仍应用', async () => {
    const oldSource = 'one\nkeep\nthree\n';
    const newSource = 'ONE\nkeep\nthree\nfour\n';
    const revision: Revision = {
      id: 'rev-partial',
      timestamp: 0,
      oldSource,
      newSource,
      hunks: computeLineDiff(oldSource, newSource),
    };
    useRevisionStore.setState({
      isRevisionMode: true,
      revisions: [revision],
      currentRevisionId: revision.id,
      currentSegmentIndex: 1,
      hunkDecisions: { [`${revision.id}:0`]: 'accepted' },
      snapshotSource: oldSource,
    });

    await useRevisionStore.getState().rejectSegment('E:/notes/partial.md');

    // 第二组（新增 four）撤回，第一组（one→ONE）保留
    expect(useRevisionStore.getState().revisions[0].newSource).toBe('ONE\nkeep\nthree\n');
  });
});

describe('applyHunkDecisions', () => {
  const oldSource = 'one\ntwo\nthree\n';
  const newSource = 'ONE\ntwo\nthree\nfour\nfive\n';
  const hunks = computeLineDiff(oldSource, newSource);

  it('默认保留全部变更', () => {
    expect(applyHunkDecisions(hunks, {}, true)).toBe(newSource);
  });

  it('rejected 组恢复旧行、丢弃新增行', () => {
    expect(applyHunkDecisions(hunks, { 0: 'rejected' }, true)).toBe('one\ntwo\nthree\nfour\nfive\n');
    expect(applyHunkDecisions(hunks, { 1: 'rejected' }, true)).toBe('ONE\ntwo\nthree\n');
    expect(applyHunkDecisions(hunks, { 0: 'rejected', 1: 'rejected' }, true)).toBe(oldSource);
  });
});
