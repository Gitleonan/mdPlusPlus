import { describe, expect, it, beforeEach, vi } from 'vitest';
import { computeLineDiff } from '../utils/diff';
import { MAX_REVISIONS, useRevisionStore } from './revisionStore';
import { useTabsStore } from './tabsStore';
import { useEditStore } from './editStore';
import { useToastStore } from './toastStore';
import { resetDiscardConfirmForTests, useDiscardConfirmStore } from './discardConfirmStore';
import type { RevisionHunk, Tab } from '../types';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

const hunk = (content: string): RevisionHunk => ({
  type: 'added',
  content,
  newLineNo: 1,
});

function tab(overrides: Partial<Tab> = {}): Tab {
  return {
    id: 'tab-1',
    filePath: 'C:\\docs\\a.md',
    fileName: 'a.md',
    source: '# Hello',
    html: '<h1>Hello</h1>',
    highlightComplete: true,
    toc: [],
    isLoading: false,
    ...overrides,
  };
}

describe('revisionStore', () => {
  beforeEach(() => {
    resetDiscardConfirmForTests();
    useToastStore.setState({ toasts: [] });
    useEditStore.setState({ isEditing: false, isDirty: false, lastSaveAt: 0, recentSaves: {} });
    useTabsStore.setState({
      tabs: [tab()],
      activeTabId: 'tab-1',
    });
    useRevisionStore.setState({
      isRevisionMode: false,
      targetTabId: null,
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

  it('scopes enableRevisionMode to the given tab id', () => {
    useRevisionStore.getState().enableRevisionMode('# Hello', 'tab-1');
    expect(useRevisionStore.getState().isRevisionMode).toBe(true);
    expect(useRevisionStore.getState().targetTabId).toBe('tab-1');
    expect(useRevisionStore.getState().snapshotSource).toBe('# Hello');
  });

  it('refuses to enable on loading, error, or lazy tabs', async () => {
    useTabsStore.setState({ tabs: [tab({ isLoading: true })], activeTabId: 'tab-1' });
    await useRevisionStore.getState().toggleRevisionMode();
    expect(useRevisionStore.getState().isRevisionMode).toBe(false);
    expect(useToastStore.getState().toasts[0]?.message).toContain('仍在加载');

    useToastStore.setState({ toasts: [] });
    useTabsStore.setState({
      tabs: [tab({ isLoading: false, loadError: 'permission denied' })],
      activeTabId: 'tab-1',
    });
    await useRevisionStore.getState().toggleRevisionMode();
    expect(useRevisionStore.getState().isRevisionMode).toBe(false);
    expect(useToastStore.getState().toasts[0]?.message).toContain('读取失败');

    useToastStore.setState({ toasts: [] });
    useTabsStore.setState({
      tabs: [tab({ isLazy: true, isLoading: false, loadError: undefined })],
      activeTabId: 'tab-1',
    });
    await useRevisionStore.getState().toggleRevisionMode();
    expect(useRevisionStore.getState().isRevisionMode).toBe(false);
    expect(useToastStore.getState().toasts[0]?.message).toContain('仍在加载');
  });

  it('cancels enabling revision when a dirty edit is discarded by the user', async () => {
    useEditStore.setState({ isEditing: true, isDirty: true });
    const toggling = useRevisionStore.getState().toggleRevisionMode();
    expect(useDiscardConfirmStore.getState().request).not.toBeNull();
    useDiscardConfirmStore.getState().resolve(false);
    await toggling;
    expect(useEditStore.getState().isEditing).toBe(true);
    expect(useRevisionStore.getState().isRevisionMode).toBe(false);
  });

  it('exits a clean or confirmed edit session before enabling revision', async () => {
    useEditStore.setState({ isEditing: true, isDirty: true });
    const toggling = useRevisionStore.getState().toggleRevisionMode();
    useDiscardConfirmStore.getState().resolve(true);
    await toggling;
    expect(useEditStore.getState().isEditing).toBe(false);
    expect(useRevisionStore.getState().isRevisionMode).toBe(true);
    expect(useRevisionStore.getState().targetTabId).toBe('tab-1');
  });

  it('navigates using block-aligned changeCount instead of raw hunk groups', () => {
    const oldSource = '# Title\n\nfirst\n\nmiddle stays\n\nsecond';
    const newSource = '# Title\n\nFIRST\n\nmiddle stays\n\nSECOND';
    useRevisionStore.getState().enableRevisionMode(oldSource, 'tab-1');
    useRevisionStore.getState().addRevision(
      oldSource,
      newSource,
      computeLineDiff(oldSource, newSource),
    );

    const first = useRevisionStore.getState().revisions[0];
    expect(first.changeCount).toBe(2);

    useRevisionStore.getState().navigateNext();
    expect(useRevisionStore.getState().currentSegmentIndex).toBe(1);
    useRevisionStore.getState().navigateNext();
    expect(useRevisionStore.getState().currentSegmentIndex).toBe(1);

    const newer = `${newSource}\n\nextra`;
    useRevisionStore.getState().addRevision(
      newSource,
      newer,
      computeLineDiff(newSource, newer),
    );
    expect(useRevisionStore.getState().currentSegmentIndex).toBe(0);
    useRevisionStore.getState().navigatePrev();
    expect(useRevisionStore.getState().currentRevisionId).toBe(first.id);
    expect(useRevisionStore.getState().currentSegmentIndex).toBe(1);
  });

  it('toggleRevisionMode disables when already active', async () => {
    await useRevisionStore.getState().toggleRevisionMode();
    expect(useRevisionStore.getState().isRevisionMode).toBe(true);
    await useRevisionStore.getState().toggleRevisionMode();
    expect(useRevisionStore.getState().isRevisionMode).toBe(false);
    expect(useRevisionStore.getState().targetTabId).toBeNull();
  });
});
