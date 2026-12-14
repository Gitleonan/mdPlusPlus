import { describe, expect, it } from 'vitest';
import { collectExpiredTabIds } from './useTabAutoClose';
import type { Tab } from '../types';

function makeTab(id: string, extra: Partial<Tab> = {}): Tab {
  return {
    id,
    filePath: `C:/docs/${id}.md`,
    fileName: `${id}.md`,
    source: '',
    html: '',
    highlightComplete: true,
    toc: [],
    tocExpanded: {},
    isLoading: false,
    ...extra,
  };
}

describe('collectExpiredTabIds', () => {
  const now = 10_000_000;
  const limitMs = 30 * 60_000;

  it('只回收闲置超时的标签', () => {
    const lastSeen = new Map([
      ['old', now - limitMs - 1],
      ['fresh', now - 1000],
    ]);
    const ids = collectExpiredTabIds({
      tabs: [makeTab('old'), makeTab('fresh')],
      activeTabId: null,
      lastSeen,
      now,
      limitMs,
      isDirtyTab: () => false,
    });
    expect(ids).toEqual(['old']);
  });

  it('跳过当前标签、钉住标签和脏草稿', () => {
    const lastSeen = new Map([
      ['active', now - limitMs * 2],
      ['pinned', now - limitMs * 2],
      ['dirty', now - limitMs * 2],
      ['idle', now - limitMs * 2],
    ]);
    const ids = collectExpiredTabIds({
      tabs: [
        makeTab('active'),
        makeTab('pinned', { pinned: true }),
        makeTab('dirty'),
        makeTab('idle'),
      ],
      activeTabId: 'active',
      lastSeen,
      now,
      limitMs,
      isDirtyTab: (id) => id === 'dirty',
    });
    expect(ids).toEqual(['idle']);
  });

  it('没有计时记录的标签视为刚出现，不回收', () => {
    const ids = collectExpiredTabIds({
      tabs: [makeTab('fresh')],
      activeTabId: null,
      lastSeen: new Map(),
      now,
      limitMs,
      isDirtyTab: () => false,
    });
    expect(ids).toEqual([]);
  });
});
