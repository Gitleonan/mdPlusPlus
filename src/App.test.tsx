import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import App from './App';
import { useTabsStore } from './stores/tabsStore';
import { useEditStore } from './stores/editStore';
import { useRevisionStore } from './stores/revisionStore';
import { useToastStore } from './stores/toastStore';
import { useEphemeralStore } from './stores/ephemeralStore';
import { useSessionRestoreStore } from './stores/sessionRestoreStore';

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(vi.fn()),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue([]),
}));

vi.mock('./components/TitleBar/TitleBar', () => ({
  TitleBar: () => <header data-testid="titlebar" />,
}));

vi.mock('./components/Sidebar/Sidebar', () => ({
  Sidebar: () => <aside data-testid="sidebar" />,
}));

vi.mock('./components/Content/Content', () => ({
  Content: ({ contentRef }: { contentRef?: { current: HTMLDivElement | null } }) => {
    if (contentRef && contentRef.current == null) {
      const el = document.createElement('div');
      el.setAttribute('data-copy-fixture', '1');
      el.innerHTML = '<p>Hello</p><button class="code-block-copy">复制</button>';
      document.body.appendChild(el);
      contentRef.current = el;
    }
    return <main data-testid="content" />;
  },
}));

vi.mock('./components/Editor/Editor', () => ({
  Editor: () => <textarea data-testid="editor" />,
}));

vi.mock('./components/Welcome/Welcome', () => ({
  Welcome: () => <section data-testid="welcome" />,
}));

vi.mock('./components/SearchBar/SearchBar', () => ({
  SearchBar: () => <div data-testid="searchbar" />,
}));

vi.mock('./components/Lightbox/Lightbox', () => ({
  Lightbox: () => <div data-testid="lightbox" />,
}));

vi.mock('./components/ExportPdfModal/ExportPdfModal', () => ({
  ExportPdfModal: () => null,
}));

vi.mock('./components/AboutModal/AboutModal', () => ({
  AboutModal: () => null,
}));

vi.mock('./components/ThemeManager/ThemeManager', () => ({
  ThemeManager: () => null,
}));

vi.mock('./hooks/useOpenFile', () => ({
  useOpenFile: vi.fn(),
}));

vi.mock('./features/theme/useThemeInit', () => ({
  useThemeInit: vi.fn(),
}));

vi.mock('./features/fileWatch/useFileWatcher', () => ({
  useFileWatcher: vi.fn(),
}));

let shortcutOptions: {
  onExportPdf?: () => void;
  onCopyRendered?: () => void | Promise<void>;
} = {};

vi.mock('./hooks/useGlobalShortcuts', () => ({
  useGlobalShortcuts: (opts: typeof shortcutOptions) => {
    shortcutOptions = opts;
  },
}));

function readyTab() {
  return {
    id: 'tab-1',
    filePath: 'C:\\a.md',
    fileName: 'a.md',
    source: '# A',
    html: '<p>A</p>',
    highlightComplete: true,
    toc: [] as [],
    isLoading: false,
  };
}

describe('App', () => {
  const invokeMock = vi.mocked(invoke);

  beforeEach(() => {
    localStorage.clear();
    document.querySelectorAll('[data-copy-fixture]').forEach((node) => node.remove());
    shortcutOptions = {};
    useToastStore.setState({ toasts: [] });
    useEditStore.setState({ isEditing: false, isDirty: false, lastSaveAt: 0, recentSaves: {} });
    useRevisionStore.setState({
      isRevisionMode: false,
      targetTabId: null,
      revisions: [],
      currentRevisionId: null,
      currentSegmentIndex: 0,
      snapshotSource: '',
    });
    useTabsStore.setState({ tabs: [], activeTabId: null });
    useEphemeralStore.setState({ enabled: false });
    useSessionRestoreStore.setState({ enabled: true });
    invokeMock.mockClear();
    invokeMock.mockResolvedValue([]);
  });

  it('does not block the native context menu outside custom tab menus', () => {
    render(<App />);

    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
    });

    screen.getByTestId('welcome').dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
  });

  it('opens files passed on the command line once mounted', async () => {
    invokeMock.mockImplementation(async (command) => {
      if (command === 'get_startup_files') return ['C:/a.md'];
      if (command === 'read_text_file') return '# Hello';
      return [];
    });

    render(<App />);

    await waitFor(() => {
      expect(useTabsStore.getState().tabs.map((t) => t.fileName)).toEqual(['a.md']);
    });
    const s = useTabsStore.getState();
    expect(s.activeTabId).toBe(s.tabs[0].id);
  });

  it('starts clean when restore is disabled but opens an explicit file and records recent history', async () => {
    useSessionRestoreStore.getState().setEnabled(false);
    localStorage.setItem('mdpp.openTabs.v1', JSON.stringify({
      paths: ['C:/old.md'], activePath: 'C:/old.md',
    }));
    invokeMock.mockImplementation(async (command) => {
      if (command === 'get_startup_files') return ['C:/new.md'];
      if (command === 'read_text_file') return '# New';
      return [];
    });

    render(<App />);

    await waitFor(() => {
      expect(useTabsStore.getState().tabs.map((t) => t.fileName)).toEqual(['new.md']);
      expect(invokeMock).toHaveBeenCalledWith('add_recent', expect.objectContaining({
        file: expect.objectContaining({ name: 'new.md' }),
      }));
    });
    expect(localStorage.getItem('mdpp.openTabs.v1')).toBeNull();
    expect(useEphemeralStore.getState().enabled).toBe(false);
  });

  it('toasts a distinct message when exporting from edit vs revision preview', async () => {
    useTabsStore.setState({ tabs: [readyTab()], activeTabId: 'tab-1' });
    render(<App />);
    useEditStore.setState({ isEditing: true });

    shortcutOptions.onExportPdf?.();
    expect(useToastStore.getState().toasts[0]?.message).toContain('退出编辑');

    useToastStore.setState({ toasts: [] });
    useEditStore.setState({ isEditing: false });
    useRevisionStore.setState({
      isRevisionMode: true,
      targetTabId: 'tab-1',
      currentRevisionId: 'rev-1',
      revisions: [{
        id: 'rev-1',
        timestamp: 1,
        oldSource: 'a',
        newSource: 'b',
        hunks: [],
      }],
    });
    shortcutOptions.onExportPdf?.();
    expect(useToastStore.getState().toasts[0]?.message).toContain('停止监听变更');
  });

  it('copies sanitized preview html and falls back to plain text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    useTabsStore.setState({ tabs: [readyTab()], activeTabId: 'tab-1' });
    render(<App />);

    await shortcutOptions.onCopyRendered?.();
    expect(writeText).toHaveBeenCalled();
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied).toContain('Hello');
    expect(copied).not.toContain('复制');
    expect(useToastStore.getState().toasts[0]?.message).toContain('已复制');
  });

  it('asks the user to leave edit mode before copying rendered content', async () => {
    useTabsStore.setState({ tabs: [readyTab()], activeTabId: 'tab-1' });
    render(<App />);
    useEditStore.setState({ isEditing: true });

    await shortcutOptions.onCopyRendered?.();
    expect(useToastStore.getState().toasts[0]?.message).toContain('退出编辑');
  });
});
