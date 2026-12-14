import { useEffect } from 'react';
import { useSearchStore } from '../stores/searchStore';
import { useThemeStore } from '../stores/themeStore';
import { useEditStore } from '../stores/editStore';
import { useZenStore } from '../stores/zenStore';
import { useAnnotationStore } from '../stores/annotationStore';
import { useTabsStore } from '../stores/tabsStore';
import { isMac } from '../utils/platform';
import { openViaDialog } from './useOpenFile';

interface GlobalShortcutsOptions {
  onExportPdf?: () => void;
  onCopyRendered?: () => void;
}

export function useGlobalShortcuts(options: GlobalShortcutsOptions = {}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = isMac() ? e.metaKey : e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        useSearchStore.getState().setVisible(true);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        useThemeStore.getState().toggle();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        useZenStore.getState().toggle();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        options.onCopyRendered?.();
      } else if (mod && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        openViaDialog();
      } else if (mod && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        options.onExportPdf?.();
      } else if (mod && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        void useEditStore.getState().toggleEditing();
      } else if (mod && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        const { activeTabId, closeTab } = useTabsStore.getState();
        if (activeTabId) void closeTab(activeTabId);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed) {
          useAnnotationStore.getState().setPanelOpen(true);
          useAnnotationStore.getState().requestCompose();
        } else {
          useAnnotationStore.getState().togglePanel();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [options.onExportPdf, options.onCopyRendered]);
}
