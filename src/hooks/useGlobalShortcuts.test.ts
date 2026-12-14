import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useGlobalShortcuts } from './useGlobalShortcuts';
import { useTabsStore } from '../stores/tabsStore';
import { useSearchStore } from '../stores/searchStore';
import { isMac } from '../utils/platform';

vi.mock('../utils/platform', () => ({
  isMac: vi.fn(() => false),
}));

vi.mock('./useOpenFile', () => ({
  openViaDialog: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

describe('useGlobalShortcuts', () => {
  beforeEach(() => {
    vi.mocked(isMac).mockReturnValue(false);
    useSearchStore.setState({ visible: false, keyword: '', total: 0, current: 0 });
    useTabsStore.setState({
      tabs: [{
        id: 'tab-1',
        filePath: 'C:\\a.md',
        fileName: 'a.md',
        source: '# A',
        html: '<p>A</p>',
        highlightComplete: true,
        toc: [],
        isLoading: false,
      }],
      activeTabId: 'tab-1',
    });
  });

  function press(init: KeyboardEventInit) {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    window.dispatchEvent(event);
    return event;
  }

  it('closes the active tab with Ctrl+W', () => {
    const closeTab = vi.fn().mockResolvedValue(undefined);
    useTabsStore.setState({ closeTab } as Partial<ReturnType<typeof useTabsStore.getState>>);
    renderHook(() => useGlobalShortcuts());

    const event = press({ key: 'w', ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(closeTab).toHaveBeenCalledWith('tab-1');
  });

  it('invokes onCopyRendered with Ctrl+Shift+C', () => {
    const onCopyRendered = vi.fn();
    renderHook(() => useGlobalShortcuts({ onCopyRendered }));

    const event = press({ key: 'C', ctrlKey: true, shiftKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(onCopyRendered).toHaveBeenCalled();
  });

  it('opens search with Ctrl+F', () => {
    renderHook(() => useGlobalShortcuts());
    press({ key: 'f', ctrlKey: true });
    expect(useSearchStore.getState().visible).toBe(true);
  });

  it('uses metaKey instead of ctrlKey on macOS', () => {
    vi.mocked(isMac).mockReturnValue(true);
    const closeTab = vi.fn().mockResolvedValue(undefined);
    useTabsStore.setState({ closeTab } as Partial<ReturnType<typeof useTabsStore.getState>>);
    renderHook(() => useGlobalShortcuts());

    press({ key: 'w', ctrlKey: true });
    expect(closeTab).not.toHaveBeenCalled();

    press({ key: 'w', metaKey: true });
    expect(closeTab).toHaveBeenCalledWith('tab-1');
  });
});
