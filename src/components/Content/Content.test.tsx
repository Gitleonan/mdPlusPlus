import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { useTabsStore } from '../../stores/tabsStore';
import { useRevisionStore } from '../../stores/revisionStore';
import {
  resetDiscardConfirmForTests,
  useDiscardConfirmStore,
} from '../../stores/discardConfirmStore';
import { useToastStore } from '../../stores/toastStore';
import { openLocalPath } from '../../ipc/opener';
import {
  countMarkdownWords,
  getActiveHeadingId,
  Content,
  peekPendingAnchorForTests,
  resetPendingAnchorsForTests,
} from './Content';

vi.mock('../../ipc/files', () => ({
  resolveImages: vi.fn().mockResolvedValue(undefined),
  syncImageScope: vi.fn().mockResolvedValue(undefined),
  watchFiles: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../features/markdown/highlight', () => ({
  highlightCodeBlocks: vi.fn(async (html: string) => html),
}));

vi.mock('../../features/markdown/mermaid', () => ({
  renderMermaidInContainer: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../ipc/opener', () => ({
  openExternalUrl: vi.fn().mockResolvedValue(undefined),
  openLocalPath: vi.fn().mockResolvedValue(undefined),
}));

beforeEach(() => {
  resetDiscardConfirmForTests();
  resetPendingAnchorsForTests();
  useToastStore.setState({ toasts: [] });
  vi.mocked(openLocalPath).mockClear();
  useTabsStore.setState({ tabs: [], activeTabId: null });
  useRevisionStore.setState({
    isRevisionMode: false,
    targetTabId: null,
    revisions: [],
    currentRevisionId: null,
    currentSegmentIndex: 0,
    snapshotSource: '',
  });
});

describe('countMarkdownWords', () => {
  it('counts CJK characters and latin words from markdown text', () => {
    const source = '# 开发进度记录\n\n完成 export PDF and smooth scroll.\n\n`ignoredCode()`';

    expect(countMarkdownWords(source)).toBe(13);
  });

  it('excludes YAML frontmatter metadata from the count', () => {
    const body = '# 开发进度记录\n\n完成 export PDF and smooth scroll.\n\n`ignoredCode()`';
    const withFrontMatter = `---\nname: task-record\ndescription: 测试描述 metadata\n---\n${body}`;

    expect(countMarkdownWords(withFrontMatter)).toBe(countMarkdownWords(body));
  });
});

describe('getActiveHeadingId', () => {
  it('returns the latest heading above the viewport offset', () => {
    const container = document.createElement('div');
    container.innerHTML = '<h1 id="intro">Intro</h1><h2 id="details">Details</h2>';
    const [intro, details] = Array.from(container.querySelectorAll<HTMLElement>('h1,h2'));

    Object.defineProperty(intro, 'offsetTop', { value: 20 });
    Object.defineProperty(details, 'offsetTop', { value: 240 });
    container.scrollTop = 160;

    expect(getActiveHeadingId(container, 96)).toBe('details');
  });

  it('returns null without headings', () => {
    const container = document.createElement('div');
    container.innerHTML = '<p>No headings</p>';

    expect(getActiveHeadingId(container)).toBeNull();
  });
});

describe('Content', () => {
  it('navigating revisions scrolls into view and never rewrites preview html', async () => {
    const source = '# Title\n\nfirst\n\nsecond';
    useRevisionStore.setState({
      isRevisionMode: true,
      targetTabId: 'tab-1',
      snapshotSource: '# Title\n\nfirst',
      revisions: [{
        id: 'rev-1',
        timestamp: 1,
        oldSource: '# Title\n\nfirst',
        newSource: source,
        hunks: [
          { type: 'unchanged', content: '# Title' },
          { type: 'unchanged', content: '' },
          { type: 'unchanged', content: 'first' },
          { type: 'added', content: '' },
          { type: 'added', content: 'second' },
        ],
      }],
      currentRevisionId: 'rev-1',
      currentSegmentIndex: 0,
    });
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [{
        id: 'tab-1',
        filePath: 'C:\\docs\\current.md',
        fileName: 'current.md',
        source,
        html: '<p>rendered</p>',
        highlightComplete: true,
        toc: [],
        isLoading: false,
      }],
    });

    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    let writes = 0;
    Object.defineProperty(Element.prototype, 'innerHTML', {
      configurable: true,
      get() {
        return descriptor?.get?.call(this);
      },
      set(value) {
        if ((this as HTMLElement).classList?.contains('rev-preview')) writes += 1;
        descriptor?.set?.call(this, value);
      },
    });
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    try {
      const { container } = render(<Content />);
      await waitFor(() => {
        expect(container.querySelector('.rev-preview')).not.toBeNull();
      });
      const writesAfterRender = writes;
      expect(writesAfterRender).toBeGreaterThan(0);

      act(() => {
        useRevisionStore.getState().navigateNext();
      });
      await waitFor(() => expect(scrollSpy).toHaveBeenCalled());

      expect(writes).toBe(writesAfterRender);
    } finally {
      if (descriptor) Object.defineProperty(Element.prototype, 'innerHTML', descriptor);
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('injects the current html after loading finishes even when the html string did not change', async () => {
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [{
        id: 'tab-1',
        filePath: 'C:\\doc.md',
        fileName: 'doc.md',
        source: '# Title',
        html: '<h1>Title</h1>',
        highlightComplete: true,
        toc: [],
        isLoading: true,
      }],
    });

    const { container } = render(<Content />);
    expect(screen.getByText('正在加载文件…')).toBeInTheDocument();

    await act(async () => {
      useTabsStore.setState((state) => ({
        tabs: state.tabs.map((tab) => ({ ...tab, isLoading: false })),
      }));
    });

    const main = container.querySelector('.md-content');
    expect(main).toHaveTextContent('Title');
  });

  it('opens relative markdown links in a new tab', async () => {
    const openTab = vi.fn().mockResolvedValue(undefined);
    useTabsStore.setState({
      openTab,
      activeTabId: 'tab-1',
      tabs: [{
        id: 'tab-1',
        filePath: 'C:\\docs\\current.md',
        fileName: 'current.md',
        source: '[Next](./next.md)',
        html: '<p><a href="./next.md">Next</a></p>',
        highlightComplete: true,
        toc: [],
        isLoading: false,
      }],
    });

    render(<Content />);
    fireEvent.click(screen.getByText('Next'));

    await waitFor(() => {
      expect(openTab).toHaveBeenCalledWith('C:\\docs\\next.md');
    });
  });

  it('selects only the preview content on Ctrl+A', async () => {
    const sidebar = document.createElement('aside');
    sidebar.textContent = '目录标题';
    document.body.appendChild(sidebar);

    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [{
        id: 'tab-1',
        filePath: 'C:\\docs\\current.md',
        fileName: 'current.md',
        source: '# Title\n\nBody',
        html: '<h1>Title</h1><p>Body</p>',
        highlightComplete: true,
        toc: [],
        isLoading: false,
      }],
    });

    const { container } = render(<Content />);
    const main = container.querySelector<HTMLElement>('.md-content');
    expect(main).not.toBeNull();

    await waitFor(() => expect(main).toHaveTextContent('Title'));

    const event = new KeyboardEvent('keydown', {
      key: 'a',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    main!.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(window.getSelection()?.toString()).toBe('TitleBody');
    expect(window.getSelection()?.toString()).not.toContain('目录标题');

    sidebar.remove();
  });

  it('creates line numbers from the real code text line count', async () => {
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [{
        id: 'tab-1',
        filePath: 'C:\\docs\\current.md',
        fileName: 'current.md',
        source: '```js\n\n```',
        html: '<div class="code-block-wrapper"><pre class="shiki"><code><span class="line">a</span>\n\n<span class="line">b</span>\n\n<span class="line">c</span></code></pre></div>',
        highlightComplete: true,
        toc: [],
        isLoading: false,
      }],
    });

    const { container } = render(<Content />);

    await waitFor(() => {
      expect(container.querySelectorAll('.line-number')).toHaveLength(5);
    });
  });

  it('blocks dangerous local file links and confirms ordinary local files before opening', async () => {
    useTabsStore.setState({
      activeTabId: 'tab-links',
      tabs: [{
        id: 'tab-links',
        filePath: 'C:\\docs\\note.md',
        fileName: 'note.md',
        source: '[bad](./run.sh) [pdf](./spec.pdf)',
        html: '<p><a href="./run.sh">bad</a> <a href="./spec.pdf">pdf</a></p>',
        highlightComplete: true,
        toc: [],
        isLoading: false,
      }],
    });

    const { container } = render(<Content />);

    fireEvent.click(container.querySelector('a[href="./run.sh"]')!);
    expect(openLocalPath).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts[0]?.type).toBe('error');

    fireEvent.click(container.querySelector('a[href="./spec.pdf"]')!);
    expect(openLocalPath).not.toHaveBeenCalled();
    expect(useDiscardConfirmStore.getState().request?.danger).toBe(false);

    act(() => useDiscardConfirmStore.getState().resolve(true));
    await waitFor(() => {
      expect(openLocalPath).toHaveBeenCalledWith('C:\\docs\\spec.pdf');
    });
  });

  it('does not render revision preview for a non-target tab', () => {
    useRevisionStore.setState({
      isRevisionMode: true,
      targetTabId: 'tab-other',
      snapshotSource: '# A',
      revisions: [{
        id: 'rev-1',
        timestamp: 1,
        oldSource: '# A',
        newSource: '# B',
        hunks: [{ type: 'removed', content: '# A' }, { type: 'added', content: '# B' }],
      }],
      currentRevisionId: 'rev-1',
      currentSegmentIndex: 0,
    });
    useTabsStore.setState({
      activeTabId: 'tab-1',
      tabs: [{
        id: 'tab-1',
        filePath: 'C:\\docs\\current.md',
        fileName: 'current.md',
        source: '# Title',
        html: '<h1>Title</h1>',
        highlightComplete: true,
        toc: [],
        isLoading: false,
      }],
    });

    const { container } = render(<Content />);

    expect(container.querySelector('.rev-preview')).toBeNull();
    expect(container.querySelector('.md-content')).toHaveTextContent('Title');
  });

  it('scrolls directly on same-file anchor links with literal percent signs', async () => {
    const scrollIntoView = vi.fn();
    useTabsStore.setState({
      activeTabId: 'tab-anchor',
      tabs: [{
        id: 'tab-anchor',
        filePath: 'C:\\docs\\note.md',
        fileName: 'note.md',
        source: '# 100%\n\n[self](./note.md#100%)',
        html: '<h1 id="100%">100%</h1><p><a href="./note.md#100%">self</a></p>',
        highlightComplete: true,
        toc: [{ id: '100%', text: '100%', level: 1 }],
        isLoading: false,
      }],
    });

    const { container } = render(<Content />);
    const heading = container.querySelector('h1')!;
    heading.scrollIntoView = scrollIntoView;

    fireEvent.click(container.querySelector('a')!);
    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalled();
    });
  });

  it('scrolls same-file markdown anchors without leaking pending entries', async () => {
    const openTab = vi.fn().mockResolvedValue(undefined);
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    useTabsStore.setState({
      openTab,
      activeTabId: 'tab-1',
      tabs: [{
        id: 'tab-1',
        filePath: 'C:\\docs\\current.md',
        fileName: 'current.md',
        source: '[Jump](current.md#section)',
        html: '<p><a href="current.md#section">Jump</a></p><h2>Section</h2>',
        highlightComplete: true,
        toc: [{ id: 'section', level: 2, text: 'Section' }],
        isLoading: false,
      }],
    });

    render(<Content />);
    fireEvent.click(screen.getByText('Jump'));

    await waitFor(() => expect(scrollSpy).toHaveBeenCalled());
    expect(openTab).not.toHaveBeenCalled();
    expect(peekPendingAnchorForTests('C:\\docs\\current.md')).toBeUndefined();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('deletes the pending anchor when openTab rejects', async () => {
    const openTab = vi.fn().mockRejectedValue(new Error('missing'));
    useTabsStore.setState({
      openTab,
      activeTabId: 'tab-1',
      tabs: [{
        id: 'tab-1',
        filePath: 'C:\\docs\\current.md',
        fileName: 'current.md',
        source: '[Next](./next.md#sec)',
        html: '<p><a href="./next.md#sec">Next</a></p>',
        highlightComplete: true,
        toc: [],
        isLoading: false,
      }],
    });

    render(<Content />);
    fireEvent.click(screen.getByText('Next'));

    await waitFor(() => expect(openTab).toHaveBeenCalled());
    expect(peekPendingAnchorForTests('C:\\docs\\next.md')).toBeUndefined();
  });
});
