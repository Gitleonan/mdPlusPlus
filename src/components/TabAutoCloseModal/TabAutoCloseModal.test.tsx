import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TabAutoCloseModal } from './TabAutoCloseModal';
import { useTabAutoCloseStore } from '../../stores/tabAutoCloseStore';

describe('TabAutoCloseModal', () => {
  const maxTabs = () => useTabAutoCloseStore.getState().maxTabs;
  const input = () => screen.getByRole('spinbutton') as HTMLInputElement;

  beforeEach(() => useTabAutoCloseStore.setState({ enabled: true, maxTabs: 20 }));
  afterEach(cleanup);

  it('输入过程中不生效，失焦后才提交', () => {
    render(<TabAutoCloseModal open onClose={vi.fn()} />);
    fireEvent.change(input(), { target: { value: '1' } });
    expect(maxTabs()).toBe(20);
    fireEvent.change(input(), { target: { value: '15' } });
    fireEvent.blur(input());
    expect(maxTabs()).toBe(15);
  });

  it('按 Esc 关闭时也会提交', () => {
    const onClose = vi.fn();
    render(<TabAutoCloseModal open onClose={onClose} />);
    fireEvent.change(input(), { target: { value: '12' } });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(maxTabs()).toBe(12);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('清空输入时保留原上限并回显', () => {
    render(<TabAutoCloseModal open onClose={vi.fn()} />);
    fireEvent.change(input(), { target: { value: '' } });
    fireEvent.blur(input());
    expect(maxTabs()).toBe(20);
    expect(input().value).toBe('20');
  });
});
