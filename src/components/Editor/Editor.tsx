import { useEffect, useRef, useCallback, useState } from 'react';
import { useTabsStore } from '../../stores/tabsStore';
import { useEditStore } from '../../stores/editStore';
import { useToastStore } from '../../stores/toastStore';
import { writeFile } from '../../ipc/files';
import { detectEol, normalizeEol, restoreEol } from '../../utils/eol';
import { useAnnotationStore } from '../../stores/annotationStore';
import { normalizeQuote } from '../../features/annotations/anchor';
import { renderMarkdownDocument } from '../../features/markdown/render';
import { highlightMarkdownLine } from './highlight';
import { benchTypingEnd, benchTypingStart } from '../../features/bench/bench';

function createHighlightedLine(line: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = 'editor-highlight-line';
  span.innerHTML = highlightMarkdownLine(line);
  return span;
}

function syncHighlightedLines(pre: HTMLPreElement, source: string, previousLines: string[]): string[] {
  const nextLines = source.split('\n');

  if (pre.children.length !== previousLines.length) {
    const fragment = document.createDocumentFragment();
    nextLines.forEach((line) => fragment.appendChild(createHighlightedLine(line)));
    pre.replaceChildren(fragment);
    return nextLines;
  }

  let start = 0;
  while (
    start < previousLines.length
    && start < nextLines.length
    && previousLines[start] === nextLines[start]
  ) {
    start += 1;
  }

  let previousEnd = previousLines.length - 1;
  let nextEnd = nextLines.length - 1;
  while (
    previousEnd >= start
    && nextEnd >= start
    && previousLines[previousEnd] === nextLines[nextEnd]
  ) {
    previousEnd -= 1;
    nextEnd -= 1;
  }

  if (start > previousEnd && start > nextEnd) return nextLines;

  for (let i = start; i <= previousEnd; i += 1) {
    pre.children[start]?.remove();
  }

  const fragment = document.createDocumentFragment();
  for (let i = start; i <= nextEnd; i += 1) {
    fragment.appendChild(createHighlightedLine(nextLines[i]));
  }
  pre.insertBefore(fragment, pre.children[start] ?? null);

  return nextLines;
}

/**
 * Markdown 文本编辑器——在编辑模式下替代 Content 区域。
 * 双层方案：透明 textarea 叠加高亮 <pre>，实现语法着色。
 * 高亮通过 requestAnimationFrame 更新，与浏览器渲染周期同步，减少布局抖动。
 */
export function Editor() {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const highlightedLinesRef = useRef<string[]>([]);
  /** 上次同步的 tab 与正文，用于识别目标切换和非脏状态下的外部更新。 */
  const syncedTabIdRef = useRef<string | null>(null);
  /** 上次同步到 textarea 的正文，用于区分外部更新与用户自己的输入。 */
  const syncedSourceRef = useRef('');
  const activeTab = useTabsStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const isDirty = useEditStore((s) => s.isDirty);
  const setDirty = useEditStore((s) => s.setDirty);
  const markSaved = useEditStore((s) => s.markSaved);
  const rafRef = useRef(0);
  const composingRef = useRef(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');

  /** 更新高亮层 — 按行替换变更节点，不重建整篇 HTML */
  const updateHighlight = useCallback((source: string) => {
    if (preRef.current) {
      highlightedLinesRef.current = syncHighlightedLines(
        preRef.current,
        source,
        highlightedLinesRef.current,
      );
    }
  }, []);

  /**
   * 高亮层宽度对齐 textarea 的内容盒。
   * textarea 的原生滚动条只占它自己的宽度，两层宽度不一致时软换行点不同，
   * 选区蓝块就会与高亮文字错行。clientWidth 含 padding、不含滚动条，两层
   * padding 完全相同，因此同步 clientWidth 即可精确对齐。
   */
  const syncHighlightWidth = useCallback(() => {
    const ta = textareaRef.current;
    const pre = preRef.current;
    if (!ta || !pre || ta.clientWidth === 0) return;
    pre.style.width = `${ta.clientWidth}px`;
  }, []);

  // 同步初始内容、编辑目标变化，以及非脏状态下的外部正文更新。
  //
  // 用户正在编辑时，textarea 才是当前草稿；只有用户确认刷新或当前文档
  // 未修改时才允许用 store 中的 source 覆盖它，避免外部 watcher 悄悄丢改动。
  useEffect(() => {
    if (textareaRef.current && activeTab) {
      const normalized = normalizeEol(activeTab.source);
      const targetChanged = syncedTabIdRef.current !== activeTab.id;
      const externalChanged = normalized !== syncedSourceRef.current;
      const shouldSync = targetChanged || (!isDirty && externalChanged);
      if (!shouldSync) return;
      // 高亮层与 textarea 用同一份归一化文本，避免每行尾残留 \r 以及首次按键时全量重建
      syncedTabIdRef.current = activeTab.id;
      syncedSourceRef.current = normalized;
      textareaRef.current.value = normalized;
      const scrollTop = useTabsStore.getState().getScrollTop(activeTab.id);
      textareaRef.current.scrollTop = scrollTop;
      if (preRef.current) {
        preRef.current.style.transform = `translateY(-${scrollTop}px)`;
      }
      updateHighlight(normalized);
      syncHighlightWidth();
      // 只有刚进入编辑/切换目标时才重置脏标记；非脏状态下跟随外部刷新
      // 不应改动 editStore，避免和用户下一次输入的状态提交交错。
      if (targetChanged && isDirty) setDirty(false);
    }
  }, [activeTab?.id, activeTab?.source, isDirty, updateHighlight, setDirty, syncHighlightWidth]);

  // 窗口缩放、滚动条出现/消失都会改变 textarea 的可用宽度，高亮层需随之对齐
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => syncHighlightWidth());
    observer.observe(ta);
    return () => observer.disconnect();
  }, [syncHighlightWidth]);

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  const handleChange = useCallback(() => {
    setDirty(true);
    // IME 组合期间（macOS 输入法）不更新高亮，防止干扰输入法和键盘事件
    if (composingRef.current) return;
    // 使用 requestAnimationFrame 替代 setTimeout(150ms)：
    // 与浏览器渲染周期同步，减少布局抖动，降低 macOS WKWebView 丢键风险
    cancelAnimationFrame(rafRef.current);
    const val = textareaRef.current?.value ?? '';
    // 记录用户当前草稿，避免后续 effect 把它误判为外部变更。
    syncedSourceRef.current = val;
    const typingStart = benchTypingStart();
    rafRef.current = requestAnimationFrame(() => {
      updateHighlight(val);
      benchTypingEnd(typingStart);
    });
  }, [setDirty, updateHighlight]);

  // IME 组合事件（macOS 输入法安全）：组合期间暂停高亮更新
  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
  }, []);

  const handleCompositionEnd = useCallback(() => {
    composingRef.current = false;
    const val = textareaRef.current?.value ?? '';
    syncedSourceRef.current = val;
    updateHighlight(val);
  }, [updateHighlight]);

  const handleScroll = useCallback(() => {
    if (!activeTab || !textareaRef.current) return;
    useTabsStore.getState().setScrollTop(activeTab.id, textareaRef.current.scrollTop);
    if (preRef.current) {
      preRef.current.style.transform = `translateY(-${textareaRef.current.scrollTop}px)`;
    }
  }, [activeTab]);

  const handleSave = useCallback(async () => {
    if (!activeTab || !textareaRef.current || saveState !== 'idle') return;
    const raw = textareaRef.current.value;
    // textarea 会把 CRLF/CR 归一化为 LF，保存前还原文件原始行尾，避免改一个字导致全文件 diff
    const saved = restoreEol(raw, detectEol(activeTab.source));
    setSaveState('saving');
    try {
      await writeFile(activeTab.filePath, saved);
      const rendered = renderMarkdownDocument(saved);
      useTabsStore.getState().updateSource(activeTab.id, saved, rendered);
      markSaved();
      // 本地保存后同步批注锚点（行号/偏移随编辑变化）
      useAnnotationStore.getState().reanchor(activeTab.filePath, normalizeQuote(saved));
      setSaveState('saved');
      setTimeout(() => setSaveState('idle'), 1500);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[Editor] save failed:', err);
      useToastStore.getState().push(`保存失败:${msg}`, 'error');
      setSaveState('idle');
    }
  }, [activeTab, markSaved, saveState]);

  // Ctrl+S 快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = navigator.platform.includes('Mac') ? e.metaKey : e.ctrlKey;
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleSave]);

  if (!activeTab) return null;

  return (
    <div className="editor-shell">
      <div className="editor-toolbar">
        <span className="editor-filename">{activeTab.fileName}</span>
        {isDirty && <span className="editor-dirty">● 未保存</span>}
        <button
          className={`editor-save-btn ${saveState === 'saved' ? 'editor-save-btn-done' : ''} ${saveState === 'saving' ? 'editor-save-btn-saving' : ''}`}
          onClick={handleSave}
          disabled={saveState !== 'idle'}
          title="保存 (Ctrl+S)"
        >
          {saveState === 'saving' ? '保存中…' : saveState === 'saved' ? '已保存 ✓' : '保存'}
        </button>
        <button
          className="editor-exit-btn"
          onClick={() => { void useEditStore.getState().toggleEditing(); }}
          title="退出编辑，回到预览模式 (Ctrl+E)"
        >
          退出编辑
        </button>
      </div>
      <div className="editor-viewport">
        <pre
          ref={preRef}
          className="editor-highlight"
          aria-hidden="true"
        />
        <textarea
          ref={textareaRef}
          className="editor-textarea"
          defaultValue={activeTab.source}
          onChange={handleChange}
          onCompositionStart={handleCompositionStart}
          onCompositionEnd={handleCompositionEnd}
          onScroll={handleScroll}
          spellCheck={false}
          placeholder="输入 Markdown 内容…"
        />
      </div>
    </div>
  );
}
