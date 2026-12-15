import { useEffect } from 'react';
import type { Tab } from '../types';
import { getActivationRank, useTabsStore } from '../stores/tabsStore';
import { useTabAutoCloseStore } from '../stores/tabAutoCloseStore';
import { useRevisionStore } from '../stores/revisionStore';
import { useToastStore } from '../stores/toastStore';

/** 等标签数稳定后再回收：一次拖入多个文件时只处理、提示一次 */
const SETTLE_MS = 300;

export interface ExcessTabQuery {
  tabs: Tab[];
  maxTabs: number;
  /** 标签最近一次被激活的序号，越大越近 */
  rankOf: (id: string) => number;
  isProtected: (tab: Tab) => boolean;
}

/**
 * 找出超过上限时应关闭的标签，最久没切换到的排在最前。
 * 受保护的标签占用名额但不会被关，因此可关的不够时，剩余数量仍可能高于上限。
 */
export function collectExcessTabs(query: ExcessTabQuery): Tab[] {
  const { tabs, maxTabs, rankOf, isProtected } = query;
  const excess = tabs.length - maxTabs;
  if (excess <= 0) return [];
  return tabs
    .filter((tab) => !isProtected(tab))
    .sort((a, b) => rankOf(a.id) - rankOf(b.id))
    .slice(0, excess);
}

function closeExcessTabs(): void {
  const { enabled, maxTabs } = useTabAutoCloseStore.getState();
  if (!enabled) return;
  const { tabs, activeTabId, closeTabNow } = useTabsStore.getState();
  const revisionTabId = useRevisionStore.getState().targetTabId;
  const closing = collectExcessTabs({
    tabs,
    maxTabs,
    rankOf: getActivationRank,
    // 未保存的草稿只存在于当前标签，跳过当前标签即可保住；
    // 正在监听修订的标签一关就会丢掉修订记录，同样跳过。
    isProtected: (tab) => tab.id === activeTabId || tab.id === revisionTabId || Boolean(tab.pinned),
  });
  if (closing.length === 0) return;
  for (const tab of closing) closeTabNow(tab.id);
  const what = closing.length === 1
    ? `「${closing[0].fileName}」`
    : `「${closing[0].fileName}」等 ${closing.length} 个标签页`;
  useToastStore.getState().push(`标签页超过 ${maxTabs} 个，已关闭最久未查看的${what}`, 'info');
}

/** 标签数超过上限时，自动关闭最久没有切换到的标签页 */
export function useTabAutoClose(): void {
  const tabCount = useTabsStore((s) => s.tabs.length);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const revisionTabId = useRevisionStore((s) => s.targetTabId);
  const enabled = useTabAutoCloseStore((s) => s.enabled);
  const maxTabs = useTabAutoCloseStore((s) => s.maxTabs);

  // activeTabId / revisionTabId 变化会解除某个标签的保护，也要重新检查
  useEffect(() => {
    if (!enabled || tabCount <= maxTabs) return;
    const timer = window.setTimeout(closeExcessTabs, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [tabCount, activeTabId, revisionTabId, enabled, maxTabs]);
}
