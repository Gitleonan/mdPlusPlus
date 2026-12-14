import { create } from 'zustand';
import type { Revision, RevisionHunk } from '../types';
import { countRevisionChanges, getRevisionPreview } from '../features/markdown/revision-render';
import { useTabsStore } from './tabsStore';
import { useEditStore } from './editStore';
import { useToastStore } from './toastStore';

interface RevisionState {
  // --- State ---
  isRevisionMode: boolean;
  /** 修订监听绑定的标签；其它标签仍走普通刷新，不写入本 store */
  targetTabId: string | null;
  revisions: Revision[];
  currentRevisionId: string | null;
  /** 当前 revision 内的变更点索引（segment 粒度，从 0 开始） */
  currentSegmentIndex: number;
  snapshotSource: string;

  // --- Actions ---
  enableRevisionMode: (source: string, tabId?: string) => void;
  disableRevisionMode: () => void;
  /** 统一入口：TitleBar / 快捷键都走这里，负责就绪检查与编辑互斥 */
  toggleRevisionMode: () => Promise<void>;
  addRevision: (oldSource: string, newSource: string, hunks: RevisionHunk[]) => void;
  /** 下一个变更点：当前 revision 内推进，到末尾则跳到下一条 revision 的首块 */
  navigateNext: () => void;
  /** 上一个变更点：当前 revision 内回退，到开头则跳到上一条 revision 的末块 */
  navigatePrev: () => void;
  setCurrentRevision: (id: string) => void;
}

let revSeq = 0;
/** 只保留最近的修订，避免长时间监听外部修改导致内存无限增长。 */
export const MAX_REVISIONS = 50;
const MAX_REVISION_BYTES = 24 * 1024 * 1024;

function revisionBytes(revision: Revision): number {
  return revision.oldSource.length
    + revision.newSource.length
    + revision.hunks.reduce((sum, hunk) => sum + hunk.content.length + 16, 0);
}

function trimRevisions(revisions: Revision[]): Revision[] {
  let start = 0;
  let totalBytes = revisions.reduce((sum, r) => sum + revisionBytes(r), 0);
  while (
    revisions.length - start > 1
    && (revisions.length - start > MAX_REVISIONS || totalBytes > MAX_REVISION_BYTES)
  ) {
    totalBytes -= revisionBytes(revisions[start]);
    start += 1;
  }
  return start === 0 ? revisions : revisions.slice(start);
}

function segmentCount(revision: Revision): number {
  return countRevisionChanges(revision);
}

export const useRevisionStore = create<RevisionState>((set, get) => ({
  isRevisionMode: false,
  targetTabId: null,
  revisions: [],
  currentRevisionId: null,
  currentSegmentIndex: 0,
  snapshotSource: '',

  enableRevisionMode: (source, tabId) => set({
    isRevisionMode: true,
    snapshotSource: source,
    // 只在函数内 getState，避免与 tabsStore/editStore 的循环初始化抢到半成品 store。
    targetTabId: tabId ?? useTabsStore.getState().activeTabId,
    revisions: [],
    currentRevisionId: null,
    currentSegmentIndex: 0,
  }),

  disableRevisionMode: () => set({
    isRevisionMode: false,
    targetTabId: null,
    revisions: [],
    currentRevisionId: null,
    currentSegmentIndex: 0,
    snapshotSource: '',
  }),

  async toggleRevisionMode() {
    if (get().isRevisionMode) {
      get().disableRevisionMode();
      return;
    }

    const tabsState = useTabsStore.getState();
    const activeTab = tabsState.tabs.find((t) => t.id === tabsState.activeTabId);
    if (!activeTab) return;
    if (activeTab.isLoading || activeTab.loadError || activeTab.isLazy) {
      if (activeTab.loadError) {
        useToastStore.getState().push('文件读取失败，无法监听变更', 'error');
      } else {
        useToastStore.getState().push('文件仍在加载，请稍候', 'info');
      }
      return;
    }

    // 编辑与修订互斥：脏草稿走 discard 确认，用户取消则保持编辑。
    if (useEditStore.getState().isEditing) {
      await useEditStore.getState().reset(false);
      if (useEditStore.getState().isEditing) return;
    }

    const fresh = useTabsStore.getState();
    const stillActive = fresh.tabs.find((t) => t.id === fresh.activeTabId);
    if (!stillActive || stillActive.isLoading || stillActive.loadError || stillActive.isLazy) {
      return;
    }
    get().enableRevisionMode(stillActive.source, stillActive.id);
  },

  addRevision: (oldSource, newSource, hunks) => {
    const id = `rev-${++revSeq}`;
    const revision: Revision = {
      id,
      timestamp: Date.now(),
      oldSource,
      newSource,
      hunks,
    };
    // 预计算并写入 WeakMap 缓存，RevisionPreview 直接复用，不重复解析大文档。
    revision.changeCount = getRevisionPreview(revision).changeCount;
    set((state) => {
      const revisions = trimRevisions([...state.revisions, revision]);
      return { revisions, currentRevisionId: id, currentSegmentIndex: 0 };
    });
  },

  navigateNext: () => {
    const { currentRevisionId, revisions, currentSegmentIndex } = get();
    const idx = revisions.findIndex((r) => r.id === currentRevisionId);
    if (idx < 0) return;
    const cur = revisions[idx];
    const segCount = segmentCount(cur);
    if (currentSegmentIndex < segCount - 1) {
      set({ currentSegmentIndex: currentSegmentIndex + 1 });
    } else if (idx < revisions.length - 1) {
      set({ currentRevisionId: revisions[idx + 1].id, currentSegmentIndex: 0 });
    }
  },

  navigatePrev: () => {
    const { currentRevisionId, revisions, currentSegmentIndex } = get();
    const idx = revisions.findIndex((r) => r.id === currentRevisionId);
    if (idx < 0) return;
    if (currentSegmentIndex > 0) {
      set({ currentSegmentIndex: currentSegmentIndex - 1 });
    } else if (idx > 0) {
      const prev = revisions[idx - 1];
      set({
        currentRevisionId: prev.id,
        currentSegmentIndex: Math.max(0, segmentCount(prev) - 1),
      });
    }
  },

  setCurrentRevision: (id) => set({ currentRevisionId: id, currentSegmentIndex: 0 }),
}));
