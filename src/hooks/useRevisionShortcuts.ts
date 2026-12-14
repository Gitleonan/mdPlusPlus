import { useEffect } from 'react';
import { useRevisionStore } from '../stores/revisionStore';
import { isMac } from '../utils/platform';

/** Ctrl/⌘+Shift+R 切换监听变更模式；Caps Lock 下 key 可能是 'R' */
export function useRevisionShortcuts() {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const mod = isMac() ? e.metaKey : e.ctrlKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        void useRevisionStore.getState().toggleRevisionMode();
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
}
