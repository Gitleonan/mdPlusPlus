import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../ipc/annotations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../ipc/annotations')>();
  return {
    ...actual,
    tauriAnnotationRepository: actual.createMemoryAnnotationRepository(),
  };
});

import { AnnotationPanel } from './AnnotationPanel';
import { useAnnotationStore } from '../../stores/annotationStore';
import { useTabsStore } from '../../stores/tabsStore';
import { normalizePathKey } from '../../utils/path';
import type { AnnotationAnchor } from '../../types';

const FILE = 'E:\\notes\\panel-test.md';
const SOURCE = '第一行\n需要修改的句子\n最后一行';
const KEY = normalizePathKey(FILE);

function makeAnchor(): AnnotationAnchor {
  return {
    quote: '需要修改的句子',
    prefix: '第一行\n',
    suffix: '\n最后一行',
    startLine: 2,
    endLine: 2,
    sourceStart: 4,
    sourceEnd: 11,
    originView: 'preview',
  };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  useTabsStore.setState({
    tabs: [{
      id: 'tab-1',
      filePath: FILE,
      fileName: 'panel-test.md',
      source: SOURCE,
      html: '<p>内容</p>',
      highlightComplete: true,
      toc: [],
      isLoading: false,
    }],
    activeTabId: 'tab-1',
  });
  useAnnotationStore.setState({
    byFile: {},
    sources: {},
    panelOpen: true,
    filter: 'open',
    selectedId: null,
  });
});

describe('AnnotationPanel 清空批注', () => {
  it('当前文档没有批注时清空按钮禁用', () => {
    render(<AnnotationPanel />);
    expect(screen.getByRole('button', { name: '清空' })).toBeDisabled();
  });

  it('首次点击进入确认态，再次点击才清空全部批注', async () => {
    await useAnnotationStore.getState().create(FILE, SOURCE, makeAnchor(), '意见 A');
    await useAnnotationStore.getState().create(FILE, SOURCE, makeAnchor(), '意见 B');
    const firstId = useAnnotationStore.getState().byFile[KEY][0].annotation.id;
    useAnnotationStore.getState().select(firstId);

    render(<AnnotationPanel />);
    const idle = screen.getByRole('button', { name: '清空' });
    expect(idle).toBeEnabled();

    fireEvent.click(idle);
    const confirming = screen.getByRole('button', { name: '确认清空' });
    expect(confirming).toBeInTheDocument();
    expect(useAnnotationStore.getState().byFile[KEY]).toHaveLength(2);

    fireEvent.click(confirming);
    await waitFor(() => {
      expect(useAnnotationStore.getState().byFile[KEY]).toEqual([]);
    });
    expect(useAnnotationStore.getState().selectedId).toBeNull();
    expect(screen.queryByText('意见 A')).not.toBeInTheDocument();
    expect(screen.getByText('选中正文，点「+ 批注」记录修改意见。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清空' })).toBeDisabled();
  });
});
