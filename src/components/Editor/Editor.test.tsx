import { act, fireEvent, render } from '@testing-library/react';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { useTabsStore } from '../../stores/tabsStore';
import { useEditStore } from '../../stores/editStore';
import { useRevisionStore } from '../../stores/revisionStore';
import {
  resetDiscardConfirmForTests,
  useDiscardConfirmStore,
} from '../../stores/discardConfirmStore';
import { readFile, writeFile } from '../../ipc/files';
import { Editor } from './Editor';

vi.mock('../../ipc/files', () => ({
  readFile: vi.fn(),
  watchFiles: vi.fn().mockResolvedValue(undefined),
  syncImageScope: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue('# refreshed'),
}));

function tabFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tab-1',
    filePath: 'C:\\doc.md',
    fileName: 'doc.md',
    source: Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join('\n'),
    html: '<p>doc</p>',
    highlightComplete: true,
    toc: [],
    isLoading: false,
    ...overrides,
  };
}

describe('Editor', () => {
  let innerHTMLDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    vi.useRealTimers();
    vi.mocked(invoke).mockResolvedValue('# refreshed');
    vi.mocked(readFile).mockResolvedValue('# refreshed');
    vi.mocked(writeFile).mockReset();
    vi.mocked(writeFile).mockResolvedValue(undefined);
    resetDiscardConfirmForTests();
    useEditStore.setState({
      isEditing: false,
      isDirty: false,
      lastSaveAt: 0,
      recentSaves: {},
    });
    useRevisionStore.setState({
      isRevisionMode: false,
      revisions: [],
      currentRevisionId: null,
      currentSegmentIndex: 0,
      snapshotSource: '',
    });
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [tabFixture()],
    });
  });

  afterEach(() => {
    if (innerHTMLDescriptor) {
      Object.defineProperty(Element.prototype, 'innerHTML', innerHTMLDescriptor);
      innerHTMLDescriptor = undefined;
    }
    vi.useRealTimers();
  });

  it('edits the requested table cell in place and saves the original CRLF document', async () => {
    const source = '# 采购报告\r\n\r\n| 项目 | 备注 |\r\n| --- | :---: |\r\n| 原料 | 原备注 |\r\n\r\n正文保留\r\n';
    useTabsStore.setState({ tabs: [tabFixture({ source })] });
    useEditStore.setState({ isEditing: true });
    const { container, getByLabelText, getByRole } = render(<Editor />);
    expect(getByRole('button', { name: '可视化' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(container.querySelector('.visual-editor td:nth-child(2)')!);
    const input = getByLabelText('第 1 行第 2 列') as HTMLTextAreaElement;
    expect(input.value).toBe('原备注');
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: '已核验 | 通过' } });
    expect(useEditStore.getState().isDirty).toBe(true);
    await act(async () => { fireEvent.click(container.querySelector('.editor-save-btn')!); });
    expect(writeFile).toHaveBeenCalledWith('C:\\doc.md', source.replace('原备注', '已核验 \\| 通过'));
    fireEvent.click(getByRole('button', { name: '完成' }));
    expect(container.querySelector('.visual-editor td:nth-child(2)')?.textContent).toBe('已核验 | 通过');
    fireEvent.click(getByRole('button', { name: /^源码$/ }));
    expect(container.querySelector<HTMLTextAreaElement>('.editor-textarea')?.value).toContain('已核验 \\| 通过');
  });

  it('keeps table focus during typing, moves by Tab and Enter, and supports row/column changes and reset', () => {
    const source = '| A | B |\n| --- | ---: |\n| 1 | 2 |\n| 3 | 4 |';
    useTabsStore.setState({ tabs: [tabFixture({ source })] });
    const { container, getByLabelText, getByRole } = render(<Editor />);
    fireEvent.click(container.querySelector('.visual-editor td')!);
    const input = getByLabelText('第 1 行第 1 列') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '中文' } });
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(document.activeElement).toBe(getByLabelText('第 1 行第 2 列'));
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(document.activeElement).toBe(getByLabelText('第 2 行第 2 列'));
    fireEvent.click(getByRole('button', { name: '+ 行' }));
    expect(getByLabelText('第 3 行第 2 列')).toBeInTheDocument();
    fireEvent.click(getByRole('button', { name: '+ 列' }));
    expect(getByLabelText('第 3 行第 3 列')).toBeInTheDocument();
    fireEvent.click(getByRole('button', { name: '− 列' }));
    expect(container.querySelectorAll('.block-table-scroll th')).toHaveLength(2);
    fireEvent.click(getByRole('button', { name: '− 行' }));
    expect(container.querySelectorAll('.block-table-scroll tbody tr')).toHaveLength(2);
    fireEvent.click(getByRole('button', { name: '还原本块' }));
    expect(container.querySelector<HTMLTextAreaElement>('.editor-textarea')!.value).toBe(source);
  });

  it('preserves edits when switching visual and source mode and accepts a second block edit', () => {
    const source = '# 标题\n\n| A | B |\n| --- | --- |\n| x | y |\n\n段落';
    useTabsStore.setState({ tabs: [tabFixture({ source })] });
    const { container, getByLabelText, getByRole } = render(<Editor />);
    fireEvent.click(container.querySelector('.visual-editor td:nth-child(2)')!);
    fireEvent.change(getByLabelText('第 1 行第 2 列'), { target: { value: '新值' } });
    fireEvent.click(getByRole('button', { name: /^源码$/ }));
    const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea')!;
    expect(textarea.value).toContain('新值');
    fireEvent.change(textarea, { target: { value: textarea.value.replace('段落', '新段落') } });
    fireEvent.click(getByRole('button', { name: '可视化' }));
    expect(container.querySelector('.visual-editor p')?.textContent).toBe('新段落');
    fireEvent.click(container.querySelector('.visual-editor p')!);
    fireEvent.change(getByLabelText('编辑当前内容块'), { target: { value: '第三次修改' } });
    fireEvent.click(getByRole('button', { name: '完成' }));
    expect(textarea.value).toBe(source.replace('| x | y |', '| x | 新值 |').replace('段落', '第三次修改'));
  });

  it('edits a heading and a list item without changing their Markdown markers or sibling content', () => {
    const source = '## 原标题 ##\n\n- 第一项\n- 第二项\n\n尾部';
    useTabsStore.setState({ tabs: [tabFixture({ source })] });
    const { container, getByLabelText, getByRole } = render(<Editor />);
    fireEvent.click(container.querySelector('.visual-editor h2')!);
    expect(getByLabelText('编辑当前内容块')).toHaveValue('原标题');
    fireEvent.change(getByLabelText('编辑当前内容块'), { target: { value: '新标题' } });
    fireEvent.click(getByRole('button', { name: '完成' }));
    fireEvent.click(container.querySelector('.visual-editor li')!);
    expect(getByLabelText('编辑当前内容块')).toHaveValue('第一项');
    fireEvent.change(getByLabelText('编辑当前内容块'), { target: { value: '新列表项' } });
    fireEvent.click(getByRole('button', { name: '完成' }));
    expect(container.querySelector<HTMLTextAreaElement>('.editor-textarea')!.value).toBe(source.replace('原标题', '新标题').replace('第一项', '新列表项'));
  });

  it('does not allow a discarded active table to overwrite an externally refreshed file', async () => {
    const source = '| A | B |\n| --- | --- |\n| 1 | 2 |';
    useTabsStore.setState({ tabs: [tabFixture({ source })] });
    useEditStore.setState({ isEditing: true });
    const { container, getByLabelText, queryByLabelText } = render(<Editor />);
    fireEvent.click(container.querySelector('.visual-editor td')!);
    fireEvent.change(getByLabelText('第 1 行第 1 列'), { target: { value: 'draft' } });
    const reload = useTabsStore.getState().reloadTab('tab-1');
    act(() => useDiscardConfirmStore.getState().resolve(true));
    await act(async () => { await reload; });
    expect(queryByLabelText('第 1 行第 1 列')).not.toBeInTheDocument();
    expect(container.querySelector<HTMLTextAreaElement>('.editor-textarea')?.value).toBe('# refreshed');
    expect(container.querySelector('.visual-editor h1')?.textContent).toBe('refreshed');
  });

  it('does not treat Chinese IME confirmation as navigation, and keeps the typed draft', () => {
    const source = '| A | B |\n| --- | --- |\n| 1 | 2 |';
    useTabsStore.setState({ tabs: [tabFixture({ source })] });
    const { container, getByLabelText } = render(<Editor />);
    fireEvent.click(container.querySelector('.visual-editor td')!);
    const input = getByLabelText('第 1 行第 1 列') as HTMLTextAreaElement;
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: '中文' } });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(document.activeElement).toBe(input);
    fireEvent.compositionEnd(input);
    expect(container.querySelector<HTMLTextAreaElement>('.editor-textarea')?.value).toContain('| 中文 | 2 |');
  });

  it('starts at the preview scroll position when entering edit mode', () => {
    useTabsStore.getState().setScrollTop('tab-1', 320);
    const { container } = render(<Editor />);
    const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea');
    const pre = container.querySelector<HTMLPreElement>('.editor-highlight');

    expect(textarea?.scrollTop).toBe(320);
    expect(pre?.scrollTop).toBe(320);
  });

  it('does not rebuild the whole highlight layer with innerHTML while typing', () => {
    vi.useFakeTimers();
    const source = Array.from({ length: 5_000 }, (_, i) => `line ${i + 1}`).join('\n');
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [tabFixture({ filePath: 'C:\\large.md', fileName: 'large.md', source, html: '<p>large</p>' })],
    });

    innerHTMLDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    const innerHTMLWrites = vi.fn();
    Object.defineProperty(Element.prototype, 'innerHTML', {
      configurable: true,
      get() {
        return innerHTMLDescriptor?.get?.call(this);
      },
      set(value) {
        if (this instanceof HTMLPreElement) {
          innerHTMLWrites(value);
        }
        innerHTMLDescriptor?.set?.call(this, value);
      },
    });

    const { container } = render(<Editor />);
    const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea');
    expect(textarea).not.toBeNull();
    const writesAfterInitialRender = innerHTMLWrites.mock.calls.length;

    fireEvent.change(textarea!, { target: { value: `${source}\n# new heading` } });
    vi.advanceTimersByTime(200);

    expect(innerHTMLWrites).toHaveBeenCalledTimes(writesAfterInitialRender);
  });

  it('syncs the textarea when an external refresh lands while the draft is not dirty', () => {
    const { container } = render(<Editor />);
    const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea')!;
    expect(textarea.value).toContain('line 1');

    act(() => {
      useTabsStore.getState().updateSource('tab-1', '# refreshed', {
        html: '<h1>refreshed</h1>',
        toc: [],
      });
    });

    expect(textarea.value).toBe('# refreshed');
  });

  it('does not overwrite a dirty draft when the store changes underneath it', () => {
    const { container } = render(<Editor />);
    const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea')!;
    fireEvent.change(textarea, {
      target: {
        value: '# local draft',
        selectionStart: '# local draft'.length,
        selectionEnd: '# local draft'.length,
      },
    });
    expect(useEditStore.getState().isDirty).toBe(true);

    act(() => {
      useTabsStore.getState().updateSource('tab-1', '# external update', {
        html: '<h1>external</h1>',
        toc: [],
      });
    });

    expect(textarea.value).toBe('# local draft');
  });

  it('shows the refreshed disk content after the user confirms discarding a draft', async () => {
    const { container } = render(<Editor />);
    const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea')!;
    fireEvent.change(textarea, {
      target: {
        value: '# local draft',
        selectionStart: '# local draft'.length,
        selectionEnd: '# local draft'.length,
      },
    });
    useEditStore.setState({ isEditing: true, isDirty: true });

    const reload = useTabsStore.getState().reloadTab('tab-1');
    expect(useDiscardConfirmStore.getState().request).not.toBeNull();
    act(() => useDiscardConfirmStore.getState().resolve(true));
    await act(async () => { await reload; });

    expect(textarea.value).toBe('# refreshed');
    expect(useEditStore.getState().isDirty).toBe(false);
  });

  it('renders highlight lines inline with literal newlines and no zero-width filler', () => {
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [tabFixture({ source: 'alpha\n\nbeta' })],
    });
    const { container } = render(<Editor />);
    const pre = container.querySelector<HTMLPreElement>('.editor-highlight')!;
    const lines = Array.from(pre.querySelectorAll('.editor-highlight-line'));

    expect(lines).toHaveLength(3);
    expect(pre.innerHTML).not.toContain('&#8203;');
    expect(pre.textContent).not.toContain('\u200b');
    expect(pre.textContent).toBe('alpha\n\nbeta\n');
    lines.forEach((line) => {
      expect(line.textContent?.endsWith('\n')).toBe(true);
    });
  });

  it('updates the highlight layer live during IME composition commit', async () => {
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [tabFixture({ source: '5. ' })],
    });
    const { container } = render(<Editor />);
    const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea')!;
    const pre = container.querySelector<HTMLPreElement>('.editor-highlight')!;

    fireEvent.compositionStart(textarea);
    fireEvent.compositionUpdate(textarea, { data: "ce'shi" });
    fireEvent.change(textarea, { target: { value: "5. ce'shi" } });
    await act(async () => { await Promise.resolve(); });

    expect(pre.textContent).toContain("ce'shi");

    fireEvent.change(textarea, { target: { value: '5. 测试一下' } });
    fireEvent.compositionEnd(textarea);
    await act(async () => { await Promise.resolve(); });

    expect(pre.textContent).toContain('测试一下');
    expect(pre.textContent).not.toContain("ce'shi");
  });

  it('restores the highlight layer when IME composition is cancelled', async () => {
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [tabFixture({ source: '5. ' })],
    });
    const { container } = render(<Editor />);
    const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea')!;
    const pre = container.querySelector<HTMLPreElement>('.editor-highlight')!;

    fireEvent.compositionStart(textarea);
    fireEvent.change(textarea, { target: { value: "5. ce'shi" } });
    await act(async () => { await Promise.resolve(); });
    expect(pre.textContent).toContain("ce'shi");

    textarea.value = '5. ';
    fireEvent.compositionEnd(textarea);
    await act(async () => { await Promise.resolve(); });

    expect(pre.textContent).toBe('5. \n');
  });

  it('does not overwrite textarea.value from an external refresh while composing', () => {
    const { container } = render(<Editor />);
    const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea')!;

    fireEvent.compositionStart(textarea);
    fireEvent.change(textarea, { target: { value: 'composing…' } });

    act(() => {
      useTabsStore.getState().updateSource('tab-1', '# external during ime', {
        html: '<h1>external</h1>',
        toc: [],
      });
    });

    expect(textarea.value).toBe('composing…');
  });

  it('keeps a newer draft and isDirty after typing mid-save', async () => {
    useEditStore.setState({ isEditing: true, isDirty: false });
    let resolveSave: () => void = () => {};
    vi.mocked(writeFile).mockImplementation(
      () => new Promise<void>((resolve) => { resolveSave = resolve; }),
    );

    const { container } = render(<Editor />);
    const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea')!;
    fireEvent.change(textarea, { target: { value: 'v1' } });

    const saveButton = container.querySelector<HTMLButtonElement>('.editor-save-btn')!;
    fireEvent.click(saveButton);
    expect(saveButton).toHaveTextContent('保存中…');

    fireEvent.change(textarea, { target: { value: 'v2' } });
    expect(textarea.value).toBe('v2');
    expect(useEditStore.getState().isDirty).toBe(true);

    await act(async () => { resolveSave(); });

    expect(textarea.value).toBe('v2');
    expect(useEditStore.getState().isDirty).toBe(true);
    expect(saveButton).not.toBeDisabled();
    expect(saveButton).toHaveTextContent('保存');
  });

  it('does not clear the new tab dirty state when a previous tab save finishes', async () => {
    useEditStore.setState({ isEditing: true, isDirty: false });
    let resolveSave: () => void = () => {};
    vi.mocked(writeFile).mockImplementation(
      () => new Promise<void>((resolve) => { resolveSave = resolve; }),
    );

    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [
        tabFixture({ id: 'tab-1', filePath: 'C:\\a.md', fileName: 'a.md', source: 'aaa' }),
        tabFixture({ id: 'tab-2', filePath: 'C:\\b.md', fileName: 'b.md', source: 'bbb' }),
      ],
    });

    const { container } = render(<Editor />);
    const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea')!;
    fireEvent.change(textarea, { target: { value: 'aaa-draft' } });
    fireEvent.click(container.querySelector('.editor-save-btn')!);

    act(() => {
      useTabsStore.setState({ activeTabId: 'tab-2' });
    });
    fireEvent.change(container.querySelector('.editor-textarea')!, { target: { value: 'bbb-draft' } });
    expect(useEditStore.getState().isDirty).toBe(true);

    await act(async () => { resolveSave(); });

    expect(container.querySelector<HTMLTextAreaElement>('.editor-textarea')!.value).toBe('bbb-draft');
    expect(useEditStore.getState().isDirty).toBe(true);
    expect(container.querySelector('.editor-save-btn')).toHaveTextContent('保存');
  });

  it('syncs native pre.scrollTop instead of a translateY transform', () => {
    const { container } = render(<Editor />);
    const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea')!;
    const pre = container.querySelector<HTMLPreElement>('.editor-highlight')!;

    textarea.scrollTop = 180;
    textarea.scrollLeft = 12;
    fireEvent.scroll(textarea);

    expect(pre.scrollTop).toBe(180);
    expect(pre.scrollLeft).toBe(12);
    expect(pre.style.transform).not.toContain('translateY');
  });

  it('disables revision mode when entering edit mode', async () => {
    useRevisionStore.getState().enableRevisionMode('# watched');
    expect(useRevisionStore.getState().isRevisionMode).toBe(true);

    await act(async () => {
      await useEditStore.getState().toggleEditing();
    });

    expect(useEditStore.getState().isEditing).toBe(true);
    expect(useRevisionStore.getState().isRevisionMode).toBe(false);
  });

  it('does not save during exit animation when edit mode has already ended', async () => {
    useEditStore.setState({ isEditing: true, isDirty: true });
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [
        tabFixture({ id: 'tab-1', filePath: 'C:\\a.md', source: 'aaa' }),
        tabFixture({ id: 'tab-2', filePath: 'C:\\b.md', source: '', isLoading: true }),
      ],
    });
    render(<Editor />);

    // 模拟退出动画期间：isEditing 已变 false 且切到了加载中的新 tab，但 Editor 尚未卸载
    act(() => {
      useEditStore.setState({ isEditing: false, isDirty: false });
      useTabsStore.setState({ activeTabId: 'tab-2' });
    });

    fireEvent.keyDown(window, { key: 's', ctrlKey: true, metaKey: true });
    await act(async () => { await Promise.resolve(); });

    expect(writeFile).not.toHaveBeenCalled();
  });

  it('cancels a pending highlight rAF when IME composition starts', async () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancel = window.cancelAnimationFrame;
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const cancelSpy = vi.fn((id: number) => {
      rafCallbacks[id - 1] = () => {};
    });
    window.cancelAnimationFrame = cancelSpy;

    try {
      useTabsStore.setState({
        activeTabId: 'tab-1',
        tabs: [tabFixture({ source: '5. ' })],
      });
      const { container } = render(<Editor />);
      const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea')!;
      const pre = container.querySelector<HTMLPreElement>('.editor-highlight')!;

      // 普通输入排队一个 rAF
      fireEvent.change(textarea, { target: { value: '5. a' } });
      expect(rafCallbacks.length).toBe(1);

      // rAF 还没执行前就开始中文 IME 组合
      fireEvent.compositionStart(textarea);
      expect(cancelSpy).toHaveBeenCalled();
      fireEvent.change(textarea, { target: { value: "5. ace'shi" } });
      expect(pre.textContent).toContain("ce'shi");

      // 即使触发残留帧，也不会抹掉正在组合的文本
      rafCallbacks.forEach((cb) => cb(0));
      expect(pre.textContent).toContain("ce'shi");
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancel;
    }
  });

  it('allows saving again immediately when editing within 1.5s after a save', async () => {
    useEditStore.setState({ isEditing: true, isDirty: false });
    const { container } = render(<Editor />);
    const textarea = container.querySelector<HTMLTextAreaElement>('.editor-textarea')!;
    const saveButton = container.querySelector<HTMLButtonElement>('.editor-save-btn')!;

    fireEvent.change(textarea, { target: { value: 'v1' } });
    await act(async () => { fireEvent.click(saveButton); });
    expect(saveButton).toHaveTextContent('已保存 ✓');

    // 1.5s 内再次编辑，保存按钮应立刻恢复可用并响应保存
    fireEvent.change(textarea, { target: { value: 'v2' } });
    expect(saveButton).not.toBeDisabled();
    expect(saveButton).toHaveTextContent('保存');

    await act(async () => { fireEvent.click(saveButton); });
    expect(writeFile).toHaveBeenCalledTimes(2);
    expect(writeFile).toHaveBeenLastCalledWith('C:\\doc.md', 'v2');
  });
});
