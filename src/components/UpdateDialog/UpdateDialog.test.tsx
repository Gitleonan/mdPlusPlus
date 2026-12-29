import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { UpdateDialog } from './UpdateDialog';
import { useUpdateStore } from '../../stores/updateStore';

describe('UpdateDialog download progress', () => {
  afterEach(() => {
    cleanup();
    useUpdateStore.getState().reset();
  });

  it('replaces the animated unknown-size indicator when total size becomes known', () => {
    useUpdateStore.setState({
      status: 'downloading', dialogOpen: true, progress: null, downloaded: 0, total: null,
    });
    render(<UpdateDialog />);
    const track = screen.getByRole('progressbar', { name: '更新下载进度' });
    const sweeping = track.querySelector('.update-progress-indeterminate');
    expect(sweeping).toBeInTheDocument();
    expect(track).not.toHaveAttribute('aria-valuenow');

    act(() => {
      useUpdateStore.setState({ progress: 0.27, downloaded: 1800000, total: 6666667 });
    });
    const fill = track.querySelector('.update-progress-fill') as HTMLElement;
    expect(sweeping).not.toBeInTheDocument();
    expect(fill).not.toBe(sweeping);
    expect(fill.style.width).toBe('27%');
    expect(fill.style.transform).toBe('');
    expect(track).toHaveAttribute('aria-valuenow', '27');
    expect(screen.getByText('27%')).toBeInTheDocument();

    act(() => useUpdateStore.setState({ progress: 1 }));
    expect(fill.style.width).toBe('100%');
    expect(track).toHaveAttribute('aria-valuenow', '100');
  });

  it.each([[0, '0'], [-0.1, '0'], [1.5, '100']])(
    'keeps the displayed and visual percentage in range (%s)',
    (progress, expected) => {
      useUpdateStore.setState({ status: 'downloading', dialogOpen: true, progress });
      render(<UpdateDialog />);
      const track = screen.getByRole('progressbar');
      expect(track).toHaveAttribute('aria-valuenow', expected);
      expect(track.querySelector('.update-progress-fill')).toHaveStyle({ width: expected + '%' });
    },
  );
});
