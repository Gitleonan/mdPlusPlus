import { create } from 'zustand';

const STORAGE_KEY = 'mdpp.tabAutoClose.v1';
const DEFAULT_MAX_TABS = 20;
export const MIN_MAX_TABS = 1;
export const MAX_MAX_TABS = 100;

interface TabAutoCloseConfig {
  /** 是否在标签数超过上限时自动关闭最久未查看的标签页 */
  enabled: boolean;
  /** 标签页数量上限 */
  maxTabs: number;
}

interface TabAutoCloseState extends TabAutoCloseConfig {
  setEnabled: (enabled: boolean) => void;
  setMaxTabs: (maxTabs: number) => void;
}

function clampMaxTabs(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_TABS;
  return Math.min(MAX_MAX_TABS, Math.max(MIN_MAX_TABS, Math.round(value)));
}

function loadConfig(): TabAutoCloseConfig {
  try {
    // 旧版按闲置分钟数回收，同一个键里只有 enabled 仍然有效；上限缺失时取默认值
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as {
      enabled?: unknown;
      maxTabs?: unknown;
    };
    return {
      enabled: parsed.enabled !== false,
      maxTabs: typeof parsed.maxTabs === 'number' ? clampMaxTabs(parsed.maxTabs) : DEFAULT_MAX_TABS,
    };
  } catch {
    return { enabled: true, maxTabs: DEFAULT_MAX_TABS };
  }
}

function persist(config: TabAutoCloseConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // localStorage 不可用时仅本次会话生效
  }
}

export const useTabAutoCloseStore = create<TabAutoCloseState>((set, get) => ({
  ...loadConfig(),

  setEnabled(enabled) {
    set({ enabled });
    persist({ enabled, maxTabs: get().maxTabs });
  },

  setMaxTabs(value) {
    const maxTabs = clampMaxTabs(value);
    set({ maxTabs });
    persist({ enabled: get().enabled, maxTabs });
  },
}));
