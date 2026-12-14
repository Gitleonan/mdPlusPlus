import { create } from 'zustand';

const STORAGE_KEY = 'mdpp.tabAutoClose.v1';
const DEFAULT_TIMEOUT_MINUTES = 30;
const MIN_TIMEOUT_MINUTES = 1;
/** 最多 24 小时，避免误填把超时变成"永不过期" */
const MAX_TIMEOUT_MINUTES = 24 * 60;

interface TabAutoCloseState {
  /** 是否启用长期未查看标签页自动关闭 */
  enabled: boolean;
  /** 闲置多久后关闭（分钟） */
  timeoutMinutes: number;
  setEnabled: (enabled: boolean) => void;
  setTimeoutMinutes: (minutes: number) => void;
}

function clampMinutes(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TIMEOUT_MINUTES;
  return Math.min(MAX_TIMEOUT_MINUTES, Math.max(MIN_TIMEOUT_MINUTES, Math.round(value)));
}

function loadConfig(): { enabled: boolean; timeoutMinutes: number } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { enabled: true, timeoutMinutes: DEFAULT_TIMEOUT_MINUTES };
    const parsed = JSON.parse(raw) as { enabled?: unknown; timeoutMinutes?: unknown };
    return {
      enabled: parsed.enabled !== false,
      timeoutMinutes: clampMinutes(Number(parsed.timeoutMinutes)),
    };
  } catch {
    return { enabled: true, timeoutMinutes: DEFAULT_TIMEOUT_MINUTES };
  }
}

function persist(enabled: boolean, timeoutMinutes: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled, timeoutMinutes }));
  } catch {
    // localStorage 不可用时仅本次会话生效
  }
}

export const useTabAutoCloseStore = create<TabAutoCloseState>((set, get) => ({
  ...loadConfig(),

  setEnabled(enabled) {
    set({ enabled });
    persist(enabled, get().timeoutMinutes);
  },

  setTimeoutMinutes(minutes) {
    const timeoutMinutes = clampMinutes(minutes);
    set({ timeoutMinutes });
    persist(get().enabled, timeoutMinutes);
  },
}));
