import { create } from 'zustand';

interface SearchState {
  keyword: string;
  visible: boolean;
  total: number;
  current: number;
  /** 预览 DOM 发生整体替换（含异步 Shiki 完成）时递增，通知 SearchBar 重挂高亮 */
  contentVersion: number;
  setKeyword: (k: string) => void;
  setVisible: (v: boolean) => void;
  setResult: (total: number, current: number) => void;
  bumpContentVersion: () => void;
  next: () => void;
  prev: () => void;
}

export const useSearchStore = create<SearchState>((set) => ({
  keyword: '',
  visible: false,
  total: 0,
  current: 0,
  contentVersion: 0,
  setKeyword: (keyword) => set({ keyword }),
  setVisible: (visible) => set({ visible }),
  setResult: (total, current) => set({ total, current }),
  bumpContentVersion: () => set((s) => ({ contentVersion: s.contentVersion + 1 })),
  next: () => set((s) => ({ current: s.total ? (s.current + 1) % s.total : 0 })),
  prev: () => set((s) => ({ current: s.total ? (s.current - 1 + s.total) % s.total : 0 })),
}));
