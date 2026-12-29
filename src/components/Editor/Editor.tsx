import { useEffect, useLayoutEffect, useRef, useCallback, useState } from 'react';
import { useTabsStore } from '../../stores/tabsStore';
import { useEditStore } from '../../stores/editStore';
import { useToastStore } from '../../stores/toastStore';
import { useAnnotationStore } from '../../stores/annotationStore';
import { writeFile } from '../../ipc/files';
import { detectEol, normalizeEol, restoreEol } from '../../utils/eol';
import { isMac } from '../../utils/platform';
import { normalizePathKey } from '../../utils/path';
import { normalizeQuote } from '../../features/annotations/anchor';
import { renderMarkdownDocument } from '../../features/markdown/render';
import { benchTypingEnd, benchTypingStart } from '../../features/bench/bench';
import { VisualEditor } from './VisualEditor';

/** 同一路径的写盘任务串行化，防止跨编辑会话的旧写入反超覆盖新写入。 */
const saveQueueByPath = new Map<string, Promise<void>>();

function enqueueSaveByPath(filePath: string, task: () => Promise<void>): Promise<void> {
  const key = normalizePathKey(filePath);
  const prev = saveQueueByPath.get(key);
  const next = prev ? prev.then(task, task) : task();
  saveQueueByPath.set(key, next);
  void next.finally(() => {
    if (saveQueueByPath.get(key) === next) saveQueueByPath.delete(key);
  }).catch(() => {});
  return next;
}

/**
 * 对 Markdown 单行源码做轻量正则着色。
 * 用正则给标题/粗体/斜体/代码/链接/引用加 HTML 颜色标签。
 */
function highlightMarkdownLine(line: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  if (line.length === 0) return '';
  if (/^```/.test(line)) return `<span class="ed-fence">${esc(line)}</span>`;

  const headingMatch = line.match(/^(#{1,6}\s)(.*)/);
  if (headingMatch) return `<span class="ed-heading">${esc(headingMatch[1])}${esc(headingMatch[2])}</span>`;
  if (/^>\s?/.test(line)) return `<span class="ed-blockquote">${esc(line)}</span>`;

  const listMatch = line.match(/^(\s*[-*+]\s|\s*\d+\.\s)/);
  if (listMatch) return `<span class="ed-list-marker">${esc(listMatch[0])}</span>${esc(line.slice(listMatch[0].length))}`;
  if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return `<span class="ed-hr">${esc(line)}</span>`;

  if (!/[`!\[\]*_~]/.test(line)) return esc(line);

  let result = esc(line);
  // 内联代码（单反引号）
  result = result.replace(/`([^`]+)`/g, '<span class="ed-inline-code">`$1`</span>');
  // 图片 + 链接（支持含嵌套括号的 URL，如 wiki 链接）
  result = result.replace(/!\[([^\]]*)\]\(([^()]*(?:\([^()]*\)[^()]*?)*)\)/g, '<span class="ed-image">![$1]($2)</span>');
  result = result.replace(/\[([^\]]+)\]\(([^()]*(?:\([^()]*\)[^()]*?)*)\)/g, '<span class="ed-link">[$1]($2)</span>');
  // 粗体
  result = result.replace(/(\*\*|__)(.+?)\1/g, '<span class="ed-bold">$1$2$1</span>');
  // 斜体：lookahead/lookbehind 防止跨越粗体标记，[^<>()]+ 防止跨越 HTML 标签和 URL 括号
  result = result.replace(/(?<!\*)\*(?!\*)([^<>()]+)(?<!\*)\*(?!\*)/g, '<span class="ed-italic">*$1*</span>');
  result = result.replace(/(?<!_)_(?!_)([^<>()]+)(?<!_)_(?!_)/g, '<span class="ed-italic">_$1_</span>');
  // 删除线
  result = result.replace(/~~(.+?)~~/g, '<span class="ed-strikethrough">~~$1~~</span>');
  return result;
}

function createHighlightedLine(line: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = 'editor-highlight-line';
  span.innerHTML = highlightMarkdownLine(line);
  // 每行以字面 '\n' 收尾，让 <pre> 与 textarea 共用同一个 IFC，不再插入零宽空格。
  span.appendChild(document.createTextNode('\n'));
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

function syncHighlightScroll(textarea: HTMLTextAreaElement, pre: HTMLPreElement | null) {
  if (!pre) return;
  pre.scrollTop = textarea.scrollTop;
  pre.scrollLeft = textarea.scrollLeft;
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
  const rafRef = useRef(0);
  const composingRef = useRef(false);
  const editRevisionRef = useRef(0);
  const mountedRef = useRef(true);
  const saveTimerRef = useRef<number | null>(null);
  const activeTab = useTabsStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const isDirty = useEditStore((s) => s.isDirty);
  const setDirty = useEditStore((s) => s.setDirty);
  const [mode, setMode] = useState<'visual' | 'source'>('visual');
  const [visualSource, setVisualSource] = useState(() => normalizeEol(activeTab?.source ?? ''));
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current != null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  /** 更新高亮层 — 按行替换变更节点，不重建整篇 HTML，并在高度变化后重同步滚动位置 */
  const updateHighlight = useCallback((source: string) => {
    if (preRef.current) {
      highlightedLinesRef.current = syncHighlightedLines(
        preRef.current,
        source,
        highlightedLinesRef.current,
      );
      if (textareaRef.current) {
        syncHighlightScroll(textareaRef.current, preRef.current);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelAnimationFrame(rafRef.current);
      if (saveTimerRef.current != null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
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
      // 同标签 IME 组合期间 textarea.value 是正在拼的草稿，绝不能被外部 source 盖掉；
      // 切换目标标签时强制结束组合态并清掉旧 rAF。
      if (!targetChanged && composingRef.current) return;
      cancelAnimationFrame(rafRef.current);
      if (targetChanged) {
        composingRef.current = false;
        editRevisionRef.current += 1;
        clearSaveTimer();
        setSaveState('idle');
      } else {
        editRevisionRef.current += 1;
      }
      // 高亮层与 textarea 用同一份归一化文本，避免每行尾残留 \r 以及首次按键时全量重建
      syncedTabIdRef.current = activeTab.id;
      syncedSourceRef.current = normalized;
      textareaRef.current.value = normalized;
      setVisualSource(normalized);
      // 先填满 <pre> 再恢复 scrollTop，避免 <pre> 还是空内容时 scrollTop 被浏览器钳制到 0。
      updateHighlight(normalized);
      const scrollTop = useTabsStore.getState().getScrollTop(activeTab.id);
      textareaRef.current.scrollTop = scrollTop;
      syncHighlightScroll(textareaRef.current, preRef.current);
      // 只有刚进入编辑/切换目标时才重置脏标记；非脏状态下跟随外部刷新
      // 不应改动 editStore，避免和用户下一次输入的状态提交交错。
      if (targetChanged && isDirty) setDirty(false);
    }
  }, [activeTab?.id, activeTab?.source, isDirty, updateHighlight, setDirty, clearSaveTimer]);

  const recordDraft = useCallback((val: string) => {
    setDirty(true);
    editRevisionRef.current += 1;
    clearSaveTimer();
    setSaveState((prev) => (prev === 'saved' ? 'idle' : prev));
    // 记录用户当前草稿，避免后续 effect 把它误判为外部变更。
    syncedSourceRef.current = val;
    if (mode === 'visual') setVisualSource(val);
  }, [setDirty, clearSaveTimer, mode]);

  const handleChange = useCallback(() => {
    const val = textareaRef.current?.value ?? '';
    recordDraft(val);
    cancelAnimationFrame(rafRef.current);
    if (composingRef.current) {
      updateHighlight(val);
      return;
    }
    const expectedTabId = syncedTabIdRef.current;
    const typingStart = benchTypingStart();
    rafRef.current = requestAnimationFrame(() => {
      if (!mountedRef.current || composingRef.current || syncedTabIdRef.current !== expectedTabId) {
        return;
      }
      const latest = textareaRef.current?.value ?? val;
      syncedSourceRef.current = latest;
      updateHighlight(latest);
      benchTypingEnd(typingStart);
    });
  }, [recordDraft, updateHighlight]);

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
    // 取消挂起的普通输入 rAF，避免旧帧回写抹掉刚出现的 IME 组合文本。
    cancelAnimationFrame(rafRef.current);
    const val = textareaRef.current?.value ?? '';
    if (val !== syncedSourceRef.current) {
      syncedSourceRef.current = val;
      updateHighlight(val);
    }
  }, [updateHighlight]);

  const handleCompositionUpdate = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    const expectedTabId = syncedTabIdRef.current;
    const val = textareaRef.current?.value ?? '';
    syncedSourceRef.current = val;
    updateHighlight(val);
    // WebKit 常在改 textarea.value 之前先发 compositionupdate，微任务里再读一次。
    queueMicrotask(() => {
      if (!mountedRef.current || syncedTabIdRef.current !== expectedTabId) return;
      const latest = textareaRef.current?.value ?? '';
      if (latest === syncedSourceRef.current) return;
      syncedSourceRef.current = latest;
      updateHighlight(latest);
    });
  }, [updateHighlight]);

  const handleCompositionEnd = useCallback(() => {
    composingRef.current = false;
    cancelAnimationFrame(rafRef.current);
    const val = textareaRef.current?.value ?? '';
    if (val !== syncedSourceRef.current) {
      editRevisionRef.current += 1;
      clearSaveTimer();
      setSaveState((prev) => (prev === 'saved' ? 'idle' : prev));
    }
    syncedSourceRef.current = val;
    updateHighlight(val);
  }, [updateHighlight, clearSaveTimer]);

  const handleScroll = useCallback(() => {
    if (!activeTab || !textareaRef.current) return;
    useTabsStore.getState().setScrollTop(activeTab.id, textareaRef.current.scrollTop);
    syncHighlightScroll(textareaRef.current, preRef.current);
  }, [activeTab]);

  const handleSave = useCallback(async () => {
    const editState = useEditStore.getState();
    // 退出动画期间组件尚未卸载，必须确认仍在编辑态且当前编辑会话对应活动就绪标签。
    if (!editState.isEditing) return;
    const tabsState = useTabsStore.getState();
    const tab = tabsState.tabs.find((t) => t.id === tabsState.activeTabId);
    if (!tab || tab.isLoading || tab.loadError || tab.isLazy) return;
    if (!textareaRef.current || syncedTabIdRef.current !== tab.id) return;
    if (saveState === 'saving') return;

    const targetTabId = tab.id;
    const targetPath = tab.filePath;
    const eol = detectEol(tab.source);
    const saveRev = editRevisionRef.current;
    const raw = textareaRef.current.value;
    // textarea 会把 CRLF/CR 归一化为 LF，保存前还原文件原始行尾，避免改一个字导致全文件 diff
    const saved = restoreEol(raw, eol);
    clearSaveTimer();
    setSaveState('saving');

    await enqueueSaveByPath(targetPath, async () => {
      const edit = useEditStore.getState();
      edit.recordSelfSave(targetPath, saved);
      try {
        await writeFile(targetPath, saved);
        edit.recordSelfSave(targetPath, saved);
        const stillExists = useTabsStore.getState().tabs.some((t) => t.id === targetTabId);
        if (stillExists) {
          const rendered = renderMarkdownDocument(saved);
          useTabsStore.getState().updateSource(targetTabId, saved, rendered);
          // 本地保存后同步批注锚点（行号/偏移随编辑变化）
          useAnnotationStore.getState().reanchor(targetPath, normalizeQuote(saved));
        }
        const sameTab = mountedRef.current && syncedTabIdRef.current === targetTabId;
        if (sameTab && editRevisionRef.current === saveRev) {
          syncedSourceRef.current = raw;
          edit.markSaved(targetPath, saved);
          setSaveState('saved');
          clearSaveTimer();
          saveTimerRef.current = window.setTimeout(() => {
            saveTimerRef.current = null;
            if (mountedRef.current && syncedTabIdRef.current === targetTabId) {
              setSaveState('idle');
            }
          }, 1500);
          return;
        }
        if (sameTab && editRevisionRef.current !== saveRev) {
          setSaveState('idle');
          return;
        }
        // 保存中途切走了 tab：不要动新 tab 的 isDirty / saveState
      } catch (err) {
        edit.clearSelfSave(targetPath);
        const msg = err instanceof Error ? err.message : String(err);
        console.error('[Editor] save failed:', err);
        useToastStore.getState().push(`保存失败:${msg}`, 'error');
        if (mountedRef.current && syncedTabIdRef.current === targetTabId) {
          setSaveState('idle');
        }
      }
    });
  }, [saveState, clearSaveTimer]);

  // Ctrl+S / ⌘+S 快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const mod = isMac() ? e.metaKey : e.ctrlKey;
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleSave]);

  useLayoutEffect(() => {
    if (mode !== 'source' || !activeTab || !textareaRef.current) return;
    textareaRef.current.scrollTop = useTabsStore.getState().getScrollTop(activeTab.id);
    syncHighlightScroll(textareaRef.current, preRef.current);
  }, [mode, activeTab?.id]);

  const selectMode = (next: 'visual' | 'source') => {
    const draft = textareaRef.current?.value ?? '';
    if (next === 'visual') setVisualSource(draft);
    else updateHighlight(draft);
    setMode(next);
  };
  const handleVisualChange = (next: string) => {
    if (!textareaRef.current || textareaRef.current.value === next) return;
    textareaRef.current.value = next;
    // No full-source highlighting while a table cell is being edited. Rebuild once on source-mode entry.
    cancelAnimationFrame(rafRef.current);
    recordDraft(next);
  };

  if (!activeTab) return null;

  return (
    <div className="editor-shell">
      <div className="editor-toolbar">
        <span className="editor-filename">{activeTab.fileName}</span>
        {isDirty && <span className="editor-dirty">● 未保存</span>}
        <div className="editor-mode-switch" role="group" aria-label="编辑方式">
          <button type="button" aria-pressed={mode === 'visual'} onClick={() => selectMode('visual')}>可视化</button>
          <button type="button" aria-pressed={mode === 'source'} onClick={() => selectMode('source')}>源码</button>
        </div>
        <button
          className={`editor-save-btn ${saveState === 'saved' ? 'editor-save-btn-done' : ''} ${saveState === 'saving' ? 'editor-save-btn-saving' : ''}`}
          onClick={() => { void handleSave(); }}
          disabled={saveState === 'saving'}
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
      {mode === 'visual' && <VisualEditor key={activeTab.id} source={syncedTabIdRef.current === activeTab.id ? visualSource : normalizeEol(activeTab.source)} filePath={activeTab.filePath}
        onChange={handleVisualChange} onSourceMode={() => selectMode('source')}
        scrollTop={useTabsStore.getState().getScrollTop(activeTab.id)}
        onScroll={top => useTabsStore.getState().setScrollTop(activeTab.id, top)} />}
      <div className={`editor-viewport ${mode === 'visual' ? 'editor-viewport-hidden' : ''}`} aria-hidden={mode === 'visual'}>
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
          onCompositionUpdate={handleCompositionUpdate}
          onCompositionEnd={handleCompositionEnd}
          onScroll={handleScroll}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          placeholder="输入 Markdown 内容…"
        />
      </div>
    </div>
  );
}
