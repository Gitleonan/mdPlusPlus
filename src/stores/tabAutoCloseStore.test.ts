import { beforeEach, describe, expect, it, vi } from 'vitest';

const STORAGE_KEY = 'mdpp.tabAutoClose.v1';

async function loadStore() {
  vi.resetModules();
  return (await import('./tabAutoCloseStore')).useTabAutoCloseStore;
}

describe('tabAutoCloseStore', () => {
  beforeEach(() => localStorage.clear());

  it('默认启用，上限 20', async () => {
    const store = await loadStore();
    expect(store.getState()).toMatchObject({ enabled: true, maxTabs: 20 });
  });

  it('沿用旧版配置的开关，忽略已废弃的分钟数', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled: false, timeoutMinutes: 45 }));
    const store = await loadStore();
    expect(store.getState()).toMatchObject({ enabled: false, maxTabs: 20 });
  });

  it('上限限制在 1–100 并持久化', async () => {
    const store = await loadStore();
    store.getState().setMaxTabs(500);
    expect(store.getState().maxTabs).toBe(100);
    store.getState().setMaxTabs(8);
    expect((await loadStore()).getState().maxTabs).toBe(8);
  });
});
