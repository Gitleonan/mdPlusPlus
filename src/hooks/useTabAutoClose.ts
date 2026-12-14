import { useEffect, useRef } from 'react';
import type { Tab } from '../types';
import { useTabsStore } from '../stores/tabsStore';
import { useTabAutoCloseStore } from '../stores/tabAutoCloseStore';
import { useEditStore } from '../stores/editStore';
import { useToastStore } from '../stores/toastStore';

/** 30 秒巡检一次：分钟级精度足够，又不频繁唤醒 WebView */
const CHECK_INTERVAL_MS = 30_000;

export interface ExpiredTabQuery {
  tabs: Tab[];
  activeTabId: string | null;
  /** 每个标签最近一次处于激活状态的时间戳 */
  lastSeen: ReadonlyMap<string, number>;
  now: number;
  limitMs: number;
  isDirtyTab: (id: string) => boolean;
}

/** 找出闲置超时且可安全关闭的标签：当前标签、钉住、脏草稿一律跳过 */
export function collectExpiredTabIds(query: ExpiredTabQuery): string[] {
  const { tabs, activeTabId, lastSeen, now, limitMs, isDirtyTab } = query;
  return tabs
    .filter((tab) => tab.id !== activeTabId)
    .filter((tab) => !tab.pinned)
    .filter((tab) => !isDirtyTab(tab.id))
    .filter((tab) => now - (lastSeen.get(tab.id) ?? now) >= limitMs)
    .map((tab) => tab.id);
}

/** 长期未查看的标签页自动关闭；切回标签即重置其空闲计时 */
export function useTabAutoClose(): void {
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const lastSeenRef = useRef(new Map<string, number>());
  const previousActiveRef = useRef<string | null>(null);

  // 激活即重置，离开即起算：计时基于"离开该标签后的空闲时长"。
  // 只记激活时刻会让被看了很久的标签在切走后立刻过期。
  useEffect(() => {
    const now = Date.now();
    const previous = previousActiveRef.current;
    if (previous) lastSeenRef.current.set(previous, now);
    if (activeTabId) lastSeenRef.current.set(activeTabId, now);
    previousActiveRef.current = activeTabId;
  }, [activeTabId]);

  useEffect(() => {
    const sweep = () => {
      const { enabled, timeoutMinutes } = useTabAutoCloseStore.getState();
      const { tabs } = useTabsStore.getState();
      const lastSeen = lastSeenRef.current;
      const now = Date.now();

      // 清掉已关闭标签的记录；新出现的标签从此刻开始计时
      const present = new Set(tabs.map((t) => t.id));
      for (const id of lastSeen.keys()) {
        if (!present.has(id)) lastSeen.delete(id);
      }
      for (const tab of tabs) {
        if (!lastSeen.has(tab.id)) lastSeen.set(tab.id, now);
      }

      if (!enabled) {
        // 停用期间持续刷新基线，重新启用时所有标签从启用时刻起算
        for (const tab of tabs) lastSeen.set(tab.id, now);
        return;
      }

      // 编辑器只挂在当前标签上；保留脏检查，避免将来支持后台编辑时误关草稿
      const editing = useEditStore.getState();
      const { activeTabId: currentActiveId } = useTabsStore.getState();
      const expired = collectExpiredTabIds({
        tabs,
        activeTabId: currentActiveId,
        lastSeen,
        now,
        limitMs: timeoutMinutes * 60_000,
        isDirtyTab: (id) => editing.isEditing && editing.isDirty && currentActiveId === id,
      });
      if (expired.length === 0) return;
      for (const id of expired) useTabsStore.getState().closeTabNow(id);
      useToastStore.getState().push(
        `已自动关闭 ${expired.length} 个 ${timeoutMinutes} 分钟未查看的标签页`,
        'info',
      );
    };

    const timer = window.setInterval(sweep, CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);
}
