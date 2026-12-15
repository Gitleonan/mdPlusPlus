import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectExcessTabs, useTabAutoClose } from './useTabAutoClose';
import { useTabsStore } from '../stores/tabsStore';
import { useTabAutoCloseStore } from '../stores/tabAutoCloseStore';
import { useRevisionStore } from '../stores/revisionStore';
import { useToastStore } from '../stores/toastStore';
import type { Tab } from '../types';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue('# Hello'),
}));

function makeTab(id: string, extra: Partial<Tab> = {}): Tab {
  return {
    id,
    filePath: `C:/docs/${id}.md`,
    fileName: `${id}.md`,
    source: '',
    html: '',
    highlightComplete: true,
    toc: [],
    isLoading: false,
    ...extra,
  };
}

describe('collectExcessTabs', () => {
  const ranks: Record<string, number> = { a: 3, b: 1, c: 2, d: 4 };
  const rankOf = (id: string) => ranks[id] ?? 0;
  const tabs = ['a', 'b', 'c', 'd'].map((id) => makeTab(id));
  const collect = (maxTabs: number, protectedIds: string[] = []) => collectExcessTabs({
    tabs,
    maxTabs,
    rankOf,
    isProtected: (tab) => protectedIds.includes(tab.id),
  }).map((t) => t.id);

  it('没超过上限时一个都不关', () => {
    expect(collect(4)).toEqual([]);
    expect(collect(10)).toEqual([]);
  });

  it('只关超出的数量，最久未切换的优先', () => {
    expect(collect(3)).toEqual(['b']);
    expect(collect(2)).toEqual(['b', 'c']);
  });

  it('跳过受保护的标签，顺延到下一个最久未切换的', () => {
    expect(collect(3, ['b'])).toEqual(['c']);
  });

  it('可关的不够时，关完为止', () => {
    expect(collect(1, ['a', 'b', 'c'])).toEqual(['d']);
  });
});

describe('useTabAutoClose', () => {
  const names = () => useTabsStore.getState().tabs.map((t) => t.fileName);
  const idOf = (name: string) => useTabsStore.getState().tabs.find((t) => t.fileName === name)!.id;
  const open = async (...files: string[]) => {
    for (const f of files) await useTabsStore.getState().openTab(`C:/${f}`);
  };
  const settle = () => act(() => { vi.advanceTimersByTime(300); });

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    useTabsStore.setState({ tabs: [], activeTabId: null });
    useRevisionStore.getState().disableRevisionMode();
    useToastStore.setState({ toasts: [] });
    useTabAutoCloseStore.setState({ enabled: true, maxTabs: 3 });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('超过上限时关闭最久没切换到的标签，而不是最早打开的', async () => {
    renderHook(() => useTabAutoClose());
    await act(async () => {
      await open('a.md', 'b.md', 'c.md');
      await useTabsStore.getState().setActive(idOf('a.md'));
      await open('d.md');
    });
    settle();
    expect(names()).toEqual(['a.md', 'c.md', 'd.md']);
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual([
      '标签页超过 3 个，已关闭最久未查看的「b.md」',
    ]);
  });

  it('没超过上限时，放多久都不关', async () => {
    renderHook(() => useTabAutoClose());
    await act(() => open('a.md', 'b.md', 'c.md'));
    act(() => { vi.advanceTimersByTime(24 * 60 * 60_000); });
    expect(names()).toEqual(['a.md', 'b.md', 'c.md']);
  });

  it('一次打开多个文件只提示一次', async () => {
    renderHook(() => useTabAutoClose());
    await act(() => open('a.md', 'b.md', 'c.md', 'd.md', 'e.md'));
    settle();
    expect(names()).toEqual(['c.md', 'd.md', 'e.md']);
    expect(useToastStore.getState().toasts).toHaveLength(1);
  });

  it('关闭功能时不回收，调低上限后立即生效', async () => {
    useTabAutoCloseStore.setState({ enabled: false });
    renderHook(() => useTabAutoClose());
    await act(() => open('a.md', 'b.md', 'c.md', 'd.md'));
    settle();
    expect(names()).toHaveLength(4);

    act(() => { useTabAutoCloseStore.setState({ enabled: true, maxTabs: 2 }); });
    settle();
    expect(names()).toEqual(['c.md', 'd.md']);
  });

  it('正在监听修订的标签不关，停止监听后再补关', async () => {
    renderHook(() => useTabAutoClose());
    useTabAutoCloseStore.setState({ maxTabs: 1 });
    await act(async () => {
      await open('a.md');
      useRevisionStore.getState().enableRevisionMode('# Hello', idOf('a.md'));
      await open('b.md');
    });
    settle();
    expect(names()).toEqual(['a.md', 'b.md']);

    act(() => { useRevisionStore.getState().disableRevisionMode(); });
    settle();
    expect(names()).toEqual(['b.md']);
  });
});
