import { create } from 'zustand';

const STORAGE_KEY = 'mdpp.restoreTabsOnStartup';

interface SessionRestoreState {
  /** 仅控制启动时恢复历史标签，不影响最近文件、批注或无痕会话。 */
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
}

function readInitial(): boolean {
  try {
    // 默认开启，保持升级前的会话恢复行为。
    return localStorage.getItem(STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export const useSessionRestoreStore = create<SessionRestoreState>((set) => ({
  enabled: readInitial(),
  setEnabled(enabled) {
    try {
      localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // localStorage 不可用时，本次会话内仍然生效。
    }
    set({ enabled });
  },
}));
