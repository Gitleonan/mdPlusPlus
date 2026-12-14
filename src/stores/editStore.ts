import { create } from 'zustand';
import { useTabsStore } from './tabsStore';
import { normalizePathKey } from '../utils/path';
import { useDiscardConfirmStore } from './discardConfirmStore';
import { useToastStore } from './toastStore';
import { useRevisionStore } from './revisionStore';
import { renderMarkdownDocument } from '../features/markdown/render';

/** 自身保存回声的抑制窗口：期内且内容一致才视为本应用写入。 */
const SELF_SAVE_TTL_MS = 2000;
/** 过期条目回收阈值，避免 recentSaves 无限增长。 */
const SELF_SAVE_PRUNE_MS = 5000;

interface RecentSave {
  at: number;
  content: string;
}

interface PendingDiskUpdate {
  tabId: string;
  source: string;
}

interface EditState {
  /** 当前是否处于编辑模式 */
  isEditing: boolean;
  /** 当前是否有未保存的修改 */
  isDirty: boolean;
  /**
   * 最后保存的时间戳（兼容既有测试夹具；file watcher 已全面改用 isSelfSaveEvent）。
   */
  lastSaveAt: number;
  /** 按归一化路径记录的最近一次自身写入，用于区分本机保存与外部修改 */
  recentSaves: Record<string, RecentSave>;
  /** 脏草稿期间收到的外部磁盘更新，放弃草稿退出编辑时应用，避免回退到旧预览 */
  pendingDiskUpdate: PendingDiskUpdate | null;
  /** force=true 跳过确认（保存成功后的自动流转等场景） */
  toggleEditing: (force?: boolean) => Promise<void>;
  setDirty: (dirty: boolean) => void;
  markSaved: (filePath?: string, content?: string) => void;
  recordSelfSave: (filePath: string, content: string) => void;
  clearSelfSave: (filePath: string) => void;
  isSelfSaveEvent: (filePath: string, diskContent?: string) => boolean;
  setPendingDiskUpdate: (tabId: string, source: string) => void;
  /** 仅用于已确认丢弃或 tab 已不存在；默认有脏修改时先确认 */
  reset: (force?: boolean) => Promise<void>;
}

function pruneRecentSaves(
  recentSaves: Record<string, RecentSave>,
  now: number,
): Record<string, RecentSave> {
  let changed = false;
  const next: Record<string, RecentSave> = {};
  for (const [key, entry] of Object.entries(recentSaves)) {
    if (now - entry.at > SELF_SAVE_PRUNE_MS) {
      changed = true;
      continue;
    }
    next[key] = entry;
  }
  return changed ? next : recentSaves;
}

function applyPendingDiskUpdate(pending: PendingDiskUpdate | null) {
  if (!pending) return;
  const tabsState = useTabsStore.getState();
  const target = tabsState.tabs.find((t) => t.id === pending.tabId);
  if (!target || target.isLazy || target.source === pending.source) return;
  const rendered = renderMarkdownDocument(pending.source);
  tabsState.updateSource(pending.tabId, pending.source, rendered);
}

export const useEditStore = create<EditState>((set, get) => ({
  isEditing: false,
  isDirty: false,
  lastSaveAt: 0,
  recentSaves: {},
  pendingDiskUpdate: null,

  async toggleEditing(force = false) {
    const { isEditing, isDirty } = get();
    if (!isEditing) {
      const s = useTabsStore.getState();
      const active = s.tabs.find((t) => t.id === s.activeTabId);
      // 读取失败的 tab 正文为空；若放行编辑，Ctrl+S 会用空内容覆盖原文件。
      if (!active || active.isLoading || active.loadError || active.isLazy) {
        if (active?.loadError) {
          useToastStore.getState().push('文件读取失败，无法进入编辑模式', 'error');
        } else if (active) {
          useToastStore.getState().push('文件仍在加载，请稍候', 'info');
        }
        return;
      }
      // 编辑与修订互斥：进入编辑前关掉修订预览，避免两套正文抢同一份 DOM。
      if (useRevisionStore.getState().isRevisionMode) {
        useRevisionStore.getState().disableRevisionMode();
      }
    }
    // 从编辑切回预览且有未保存修改:拦截并确认,防静默丢弃(原来这里直接清 isDirty)
    if (!force && isEditing && isDirty) {
      const s = useTabsStore.getState();
      const fileName = s.tabs.find((t) => t.id === s.activeTabId)?.fileName ?? '当前文档';
      // WebView 里 window.confirm 会被直接放行,必须走应用内异步确认。
      const ok = await useDiscardConfirmStore.getState().ask(
        '放弃未保存的修改？',
        `「${fileName}」有未保存的修改，退出编辑后将丢失。`,
        '放弃并退出',
      );
      if (!ok) return;
    }
    const pending = isEditing ? get().pendingDiskUpdate : null;
    set({ isEditing: !isEditing, isDirty: false, pendingDiskUpdate: null });
    if (isEditing) {
      applyPendingDiskUpdate(pending);
    }
  },

  setDirty(dirty) {
    set({ isDirty: dirty });
  },

  recordSelfSave(filePath, content) {
    const now = Date.now();
    const key = normalizePathKey(filePath);
    const recentSaves = { ...pruneRecentSaves(get().recentSaves, now) };
    recentSaves[key] = { at: now, content };
    set({ recentSaves, lastSaveAt: now });
  },

  clearSelfSave(filePath) {
    const key = normalizePathKey(filePath);
    const { [key]: _removed, ...rest } = get().recentSaves;
    set({ recentSaves: rest });
  },

  isSelfSaveEvent(filePath, diskContent) {
    const entry = get().recentSaves[normalizePathKey(filePath)];
    if (!entry) return false;
    if (Date.now() - entry.at > SELF_SAVE_TTL_MS) return false;
    if (diskContent === undefined) return true;
    return entry.content === diskContent;
  },

  markSaved(filePath, content) {
    if (filePath != null && content != null) {
      get().recordSelfSave(filePath, content);
    }
    set({ isDirty: false, lastSaveAt: Date.now(), pendingDiskUpdate: null });
  },

  setPendingDiskUpdate(tabId, source) {
    set({ pendingDiskUpdate: { tabId, source } });
  },

  async reset(force = false) {
    const { isEditing, isDirty } = get();
    if (!force && isEditing && isDirty) {
      const s = useTabsStore.getState();
      const fileName = s.tabs.find((t) => t.id === s.activeTabId)?.fileName ?? '当前文档';
      const ok = await useDiscardConfirmStore.getState().ask(
        '放弃未保存的修改？',
        `「${fileName}」有未保存的修改，离开后将丢失。`,
        '放弃并离开',
      );
      if (!ok) return;
    }
    const pending = get().pendingDiskUpdate;
    set({ isEditing: false, isDirty: false, pendingDiskUpdate: null });
    applyPendingDiskUpdate(pending);
  },
}));
