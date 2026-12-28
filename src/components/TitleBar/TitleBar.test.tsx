import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { useTabsStore } from '../../stores/tabsStore';
import { useEditStore } from '../../stores/editStore';
import { useRevisionStore } from '../../stores/revisionStore';
import { useSessionRestoreStore } from '../../stores/sessionRestoreStore';
import { useEphemeralStore } from '../../stores/ephemeralStore';
import { TitleBar } from './TitleBar';
import { openContainingFolder } from '../../ipc/opener';

vi.mock('../../hooks/useOpenFile', () => ({
  openViaDialog: vi.fn(),
}));

vi.mock('../../ipc/opener', () => ({
  openLocalPath: vi.fn().mockResolvedValue(undefined),
  openContainingFolder: vi.fn().mockResolvedValue(undefined),
}));

beforeEach(() => {
  vi.mocked(openContainingFolder).mockClear();
  useEphemeralStore.setState({ enabled: false });
  useSessionRestoreStore.setState({ enabled: true });
  useEditStore.setState({ isEditing: false, isDirty: false, lastSaveAt: 0, recentSaves: {} });
  useRevisionStore.setState({
    isRevisionMode: false,
    targetTabId: null,
    revisions: [],
    currentRevisionId: null,
    currentSegmentIndex: 0,
    snapshotSource: '',
  });
  useTabsStore.setState({
    tabs: [{
      id: 'tab-1',
      filePath: 'C:\\docs\\note.md',
      fileName: 'note.md',
      source: '# Note',
      html: '<h1>Note</h1>',
      highlightComplete: true,
      toc: [],
      isLoading: false,
    }],
    activeTabId: 'tab-1',
  });
});

describe('TitleBar tab context menu', () => {
  it('reveals the tab file in Explorer from the open containing location action', async () => {
    render(
      <TitleBar
        onExport={vi.fn()}
        onAbout={vi.fn()}
        onThemeManager={vi.fn()}
        onTabAutoClose={vi.fn()}
      />,
    );

    fireEvent.contextMenu(screen.getByText('note.md'));
    fireEvent.click(await screen.findByRole('menuitem', { name: '打开所在位置' }));

    await waitFor(() => {
      expect(openContainingFolder).toHaveBeenCalledWith('C:\\docs\\note.md');
    });
  }, 20_000);

  it('toggles startup tab restoration from More without closing the active tab', async () => {
    render(<TitleBar onExport={vi.fn()} onAbout={vi.fn()} onThemeManager={vi.fn()} onTabAutoClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '更多选项' }));
    const item = await screen.findByRole('menuitemcheckbox', { name: '启动时恢复标签页' });
    expect(item).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(item);
    expect(useSessionRestoreStore.getState().enabled).toBe(false);
    expect(localStorage.getItem('mdpp.restoreTabsOnStartup')).toBe('0');
    expect(screen.getByText('note.md')).toBeInTheDocument();
    expect(useEphemeralStore.getState().enabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '更多选项' }));
    const unchecked = await screen.findByRole('menuitemcheckbox', { name: '启动时恢复标签页' });
    expect(unchecked).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(unchecked);
    expect(useSessionRestoreStore.getState().enabled).toBe(true);
  });

  it('disables monitoring while the active tab is loading, failed, or lazy', () => {
    useTabsStore.setState((s) => ({
      tabs: s.tabs.map((t) => ({ ...t, isLoading: true })),
    }));
    const { rerender } = render(
      <TitleBar
        onExport={vi.fn()}
        onAbout={vi.fn()}
        onThemeManager={vi.fn()}
        onTabAutoClose={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: '开始监听变更' })).toBeDisabled();

    useTabsStore.setState((s) => ({
      tabs: s.tabs.map((t) => ({ ...t, isLoading: false, loadError: 'fail' })),
    }));
    rerender(<TitleBar
        onExport={vi.fn()}
        onAbout={vi.fn()}
        onThemeManager={vi.fn()}
        onTabAutoClose={vi.fn()}
      />);
    expect(screen.getByRole('button', { name: '开始监听变更' })).toBeDisabled();

    useTabsStore.setState((s) => ({
      tabs: s.tabs.map((t) => ({ ...t, loadError: undefined, isLazy: true })),
    }));
    rerender(<TitleBar
        onExport={vi.fn()}
        onAbout={vi.fn()}
        onThemeManager={vi.fn()}
        onTabAutoClose={vi.fn()}
      />);
    expect(screen.getByRole('button', { name: '开始监听变更' })).toBeDisabled();
  });

  it('toggles revision mode from the monitoring button', async () => {
    render(<TitleBar
        onExport={vi.fn()}
        onAbout={vi.fn()}
        onThemeManager={vi.fn()}
        onTabAutoClose={vi.fn()}
      />);
    fireEvent.click(screen.getByRole('button', { name: '开始监听变更' }));
    await waitFor(() => {
      expect(useRevisionStore.getState().isRevisionMode).toBe(true);
      expect(useRevisionStore.getState().targetTabId).toBe('tab-1');
    });
  });

  it('disables export in edit mode and active revision preview', () => {
    const { rerender } = render(
      <TitleBar
        onExport={vi.fn()}
        onAbout={vi.fn()}
        onThemeManager={vi.fn()}
        onTabAutoClose={vi.fn()}
      />,
    );
    useEditStore.setState({ isEditing: true });
    rerender(<TitleBar
        onExport={vi.fn()}
        onAbout={vi.fn()}
        onThemeManager={vi.fn()}
        onTabAutoClose={vi.fn()}
      />);
    expect(screen.getByRole('button', { name: /导出/ })).toBeDisabled();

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
    rerender(<TitleBar
        onExport={vi.fn()}
        onAbout={vi.fn()}
        onThemeManager={vi.fn()}
        onTabAutoClose={vi.fn()}
      />);
    expect(screen.getByRole('button', { name: /导出/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /导出/ })).toHaveAttribute(
      'title',
      expect.stringContaining('停止监听变更'),
    );
  });
});
