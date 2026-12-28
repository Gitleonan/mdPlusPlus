import { beforeEach, describe, expect, it, vi } from 'vitest';

const STORAGE_KEY = 'mdpp.restoreTabsOnStartup';

async function loadStore() {
  vi.resetModules();
  return (await import('./sessionRestoreStore')).useSessionRestoreStore;
}

describe('sessionRestoreStore', () => {
  beforeEach(() => localStorage.clear());

  it('defaults to enabled for existing users', async () => {
    expect((await loadStore()).getState().enabled).toBe(true);
  });

  it('persists disabled and re-enabled preferences across module reloads', async () => {
    const store = await loadStore();
    store.getState().setEnabled(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBe('0');
    const restarted = await loadStore();
    expect(restarted.getState().enabled).toBe(false);
    restarted.getState().setEnabled(true);
    expect(localStorage.getItem(STORAGE_KEY)).toBe('1');
    expect((await loadStore()).getState().enabled).toBe(true);
  });
});
