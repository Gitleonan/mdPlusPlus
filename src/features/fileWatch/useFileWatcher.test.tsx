import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listen } from '@tauri-apps/api/event';
import { useTabsStore } from '../../stores/tabsStore';
import { useEditStore } from '../../stores/editStore';
import { useRevisionStore } from '../../stores/revisionStore';
import { readFile } from '../../ipc/files';
import { useFileWatcher } from './useFileWatcher';
import { useToastStore } from '../../stores/toastStore';
import type { Tab } from '../../types';

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

vi.mock('../../ipc/files', () => ({
  readFile: vi.fn(),
  watchFiles: vi.fn().mockResolvedValue(undefined),
  syncImageScope: vi.fn().mockResolvedValue(undefined),
}));

function tab(overrides: Partial<Tab> = {}): Tab {
  return {
    id: 'tab-1',
    filePath: 'C:\\Docs\\Note.md',
    fileName: 'Note.md',
    source: '# Old',
    html: '<h1>Old</h1>',
    highlightComplete: true,
    toc: [],
    isLoading: false,
    ...overrides,
  };
}

describe('useFileWatcher', () => {
  beforeEach(() => {
    vi.mocked(listen).mockReset();
    vi.mocked(readFile).mockReset();
    useToastStore.setState({ toasts: [] });
    useEditStore.setState({
      isEditing: false,
      isDirty: false,
      lastSaveAt: 0,
      recentSaves: {},
    });
    useRevisionStore.setState({
      isRevisionMode: false,
      targetTabId: null,
      revisions: [],
      currentRevisionId: null,
      currentSegmentIndex: 0,
      snapshotSource: '',
    });
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [tab()],
    });
  });

  async function emit(paths: string[]) {
    let handler: ((event: { payload: string[] }) => Promise<void> | void) | null = null;
    vi.mocked(listen).mockImplementation((async (_name: string, cb: typeof handler) => {
      handler = cb;
      return () => {};
    }) as typeof listen);
    renderHook(() => useFileWatcher());
    await handler!({ payload: paths });
    await Promise.resolve();
    await Promise.resolve();
  }

  it('refreshes a tab when Windows delivers the same path with different case and slashes', async () => {
    vi.mocked(readFile).mockResolvedValue('# New');
    await emit(['c:/docs/note.MD']);

    expect(useTabsStore.getState().tabs[0].source).toBe('# New');
    expect(useTabsStore.getState().tabs[0].html).toContain('New');
  });

  it('keeps a dirty edit when the same file changes on disk and applies update on discard', async () => {
    vi.mocked(readFile).mockResolvedValue('# External change');
    useEditStore.setState({ isEditing: true, isDirty: true });

    await emit(['C:\\Docs\\Note.md']);

    expect(useTabsStore.getState().tabs[0].source).toBe('# Old');
    expect(useToastStore.getState().toasts[0].message).toContain('草稿已保留');
    expect(useEditStore.getState().pendingDiskUpdate).toEqual({
      tabId: 'tab-1',
      source: '# External change',
    });

    await useEditStore.getState().reset(true);
    expect(useTabsStore.getState().tabs[0].source).toBe('# External change');
  });

  it('does not show dirty-draft toast for a self-save echo while user keeps typing', async () => {
    useEditStore.setState({ isEditing: true, isDirty: true });
    useEditStore.getState().recordSelfSave('C:\\Docs\\Note.md', '# saved v1');
    vi.mocked(readFile).mockResolvedValue('# saved v1');

    await emit(['C:\\Docs\\Note.md']);

    expect(useToastStore.getState().toasts).toHaveLength(0);
    expect(useEditStore.getState().pendingDiskUpdate).toBeNull();
  });

  it('still refreshes tab.source when revision mode sees newSource equal to revision baseline', async () => {
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [tab({ source: '# Stale', html: '<h1>Stale</h1>' })],
    });
    useRevisionStore.getState().enableRevisionMode('# Baseline', 'tab-1');
    vi.mocked(readFile).mockResolvedValue('# Baseline');

    await emit(['C:\\Docs\\Note.md']);

    expect(useRevisionStore.getState().revisions).toHaveLength(0);
    expect(useTabsStore.getState().tabs[0].source).toBe('# Baseline');
  });

  it('does not mute File B when File A was just saved', async () => {
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [
        tab(),
        tab({
          id: 'tab-2',
          filePath: 'C:\\Docs\\Other.md',
          fileName: 'Other.md',
          source: '# B old',
          html: '<h1>B old</h1>',
        }),
      ],
    });
    useEditStore.getState().recordSelfSave('C:\\Docs\\Note.md', '# saved A');
    vi.mocked(readFile).mockImplementation(async (path: string) => (
      path.includes('Other') ? '# B new' : '# saved A'
    ));

    await emit(['C:\\Docs\\Note.md', 'C:\\Docs\\Other.md']);

    const tabs = useTabsStore.getState().tabs;
    expect(tabs.find((t) => t.id === 'tab-1')?.source).toBe('# Old');
    expect(tabs.find((t) => t.id === 'tab-2')?.source).toBe('# B new');
  });

  it('does not mute a same-file external edit within 2s when content differs', async () => {
    useEditStore.getState().recordSelfSave('C:\\Docs\\Note.md', '# saved A');
    vi.mocked(readFile).mockResolvedValue('# different external');

    await emit(['C:\\Docs\\Note.md']);

    expect(useTabsStore.getState().tabs[0].source).toBe('# different external');
  });

  it('records revisions only for the monitored tab and still refreshes others', async () => {
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [
        tab({ source: '# A', html: '<h1>A</h1>' }),
        tab({
          id: 'tab-2',
          filePath: 'C:\\Docs\\Other.md',
          fileName: 'Other.md',
          source: '# B',
          html: '<h1>B</h1>',
        }),
      ],
    });
    useRevisionStore.getState().enableRevisionMode('# A', 'tab-1');
    vi.mocked(readFile).mockImplementation(async (path: string) => (
      path.includes('Other') ? '# B new' : '# A new'
    ));

    await emit(['C:\\Docs\\Note.md', 'C:\\Docs\\Other.md']);

    const rev = useRevisionStore.getState();
    expect(rev.revisions).toHaveLength(1);
    expect(rev.revisions[0].newSource).toBe('# A new');
    expect(rev.revisions[0].oldSource).toBe('# A');
    expect(useTabsStore.getState().tabs.find((t) => t.id === 'tab-2')?.source).toBe('# B new');
  });

  it('skips unloaded lazy tabs', async () => {
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [tab({ isLazy: true, source: '' })],
    });
    vi.mocked(readFile).mockResolvedValue('# disk');

    await emit(['C:\\Docs\\Note.md']);

    expect(readFile).not.toHaveBeenCalled();
    expect(useTabsStore.getState().tabs[0].source).toBe('');
  });

  it('ignores a tab that is closed while readFile is in flight', async () => {
    let resolveRead!: (value: string) => void;
    const readPromise = new Promise<string>((resolve) => { resolveRead = resolve; });
    vi.mocked(readFile).mockReturnValue(readPromise);

    let handler: ((event: { payload: string[] }) => Promise<void> | void) | null = null;
    vi.mocked(listen).mockImplementation((async (_name: string, cb: typeof handler) => {
      handler = cb;
      return () => {};
    }) as typeof listen);
    renderHook(() => useFileWatcher());
    const pending = handler!({ payload: ['C:\\Docs\\Note.md'] });
    await vi.waitFor(() => expect(readFile).toHaveBeenCalled());
    useTabsStore.setState({ tabs: [], activeTabId: null });
    resolveRead('# New');
    await pending;

    expect(useTabsStore.getState().tabs).toHaveLength(0);
  });

  it('keeps a draft that becomes dirty while readFile is in flight', async () => {
    let resolveRead!: (value: string) => void;
    const readPromise = new Promise<string>((resolve) => { resolveRead = resolve; });
    vi.mocked(readFile).mockReturnValue(readPromise);

    let handler: ((event: { payload: string[] }) => Promise<void> | void) | null = null;
    vi.mocked(listen).mockImplementation((async (_name: string, cb: typeof handler) => {
      handler = cb;
      return () => {};
    }) as typeof listen);
    renderHook(() => useFileWatcher());
    const pending = handler!({ payload: ['C:\\Docs\\Note.md'] });
    await vi.waitFor(() => expect(readFile).toHaveBeenCalled());
    useEditStore.setState({ isEditing: true, isDirty: true });
    resolveRead('# External');
    await pending;

    expect(useTabsStore.getState().tabs[0].source).toBe('# Old');
    expect(useToastStore.getState().toasts[0].message).toContain('草稿已保留');
  });
});
