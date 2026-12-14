import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRevisionShortcuts } from './useRevisionShortcuts';
import { useRevisionStore } from '../stores/revisionStore';
import { useTabsStore } from '../stores/tabsStore';
import { useEditStore } from '../stores/editStore';
import { isMac } from '../utils/platform';

vi.mock('../utils/platform', () => ({
  isMac: vi.fn(() => false),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

describe('useRevisionShortcuts', () => {
  beforeEach(() => {
    vi.mocked(isMac).mockReturnValue(false);
    useEditStore.setState({ isEditing: false, isDirty: false, lastSaveAt: 0, recentSaves: {} });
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
    useRevisionStore.setState({
      isRevisionMode: false,
      targetTabId: null,
      revisions: [],
      currentRevisionId: null,
      currentSegmentIndex: 0,
      snapshotSource: '',
    });
  });

  function press(init: KeyboardEventInit) {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    window.dispatchEvent(event);
    return event;
  }

  it('toggles revision mode with Ctrl+Shift+R even when Caps Lock makes key R', async () => {
    renderHook(() => useRevisionShortcuts());
    const event = press({ key: 'R', ctrlKey: true, shiftKey: true });
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => {
      expect(useRevisionStore.getState().isRevisionMode).toBe(true);
      expect(useRevisionStore.getState().targetTabId).toBe('tab-1');
    });

    press({ key: 'r', ctrlKey: true, shiftKey: true });
    await vi.waitFor(() => {
      expect(useRevisionStore.getState().isRevisionMode).toBe(false);
    });
  });

  it('uses metaKey on macOS and ignores ctrl-only chords', async () => {
    vi.mocked(isMac).mockReturnValue(true);
    renderHook(() => useRevisionShortcuts());

    press({ key: 'r', ctrlKey: true, shiftKey: true });
    expect(useRevisionStore.getState().isRevisionMode).toBe(false);

    press({ key: 'r', metaKey: true, shiftKey: true });
    await vi.waitFor(() => {
      expect(useRevisionStore.getState().isRevisionMode).toBe(true);
    });
  });
});
