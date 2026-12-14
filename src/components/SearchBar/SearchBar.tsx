import { useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, ChevronUp, ChevronDown, Search } from 'lucide-react';
import { useSearchStore } from '../../stores/searchStore';
import { useTabsStore } from '../../stores/tabsStore';
import { useRevisionStore } from '../../stores/revisionStore';
import { highlightMatches, clearHighlights, focusMatch } from '../../features/search/search';

interface SearchBarProps {
  contentRef: React.RefObject<HTMLDivElement>;
}

export function SearchBar({ contentRef }: SearchBarProps) {
  const { visible, keyword, total, current, contentVersion, setKeyword, setVisible, setResult, next, prev } =
    useSearchStore();
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const showingRevision = useRevisionStore((s) => (
    s.isRevisionMode && s.targetTabId === activeTabId && Boolean(s.currentRevisionId)
  ));
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (visible) inputRef.current?.focus();
  }, [visible]);

  useEffect(() => {
    const el = contentRef.current;
    if (!visible && el) {
      clearHighlights(el);
      setKeyword('');
      setResult(0, 0);
    }
  }, [visible, contentRef, setKeyword, setResult]);

  // 获取当前 tab 的 html，用于感知内容变化
  const tabHtml = useTabsStore((s) => {
    const active = s.tabs.find((t) => t.id === s.activeTabId);
    return active?.html;
  });

  // 搜索关键词或当前展示的预览 DOM 变化（含 Shiki 完成、切换修订）时重新高亮
  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    if (!keyword) {
      clearHighlights(el);
      setResult(0, 0);
      return;
    }
    // 等 DOM 更新完毕后再搜索
    const rafId = requestAnimationFrame(() => {
      const target = contentRef.current;
      if (!target) return;
      const count = highlightMatches(target, keyword);
      if (count > 0) {
        const marks = Array.from(target.querySelectorAll<HTMLElement>('mark.search-mark'));
        focusMatch(marks, 0, target);
        setResult(count, 0);
      } else {
        setResult(0, 0);
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [keyword, activeTabId, tabHtml, showingRevision, contentVersion, contentRef, setResult]);

  // 当前匹配项变化时聚焦
  useEffect(() => {
    const el = contentRef.current;
    if (!el || total === 0) return;
    const marks = Array.from(el.querySelectorAll<HTMLElement>('mark.search-mark'));
    focusMatch(marks, current, el);
  }, [current, total, contentRef]);

  const clearKeyword = () => {
    const el = contentRef.current;
    if (el) clearHighlights(el);
    setKeyword('');
    setResult(0, 0);
    inputRef.current?.focus();
  };

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          className="searchbar"
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.15, ease: [0.32, 0.72, 0, 1] }}
        >
      <div className="searchbar-input-wrap">
        <Search className="searchbar-input-icon" size={13} strokeWidth={1.8} aria-hidden="true" />
        <input
          ref={inputRef}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.shiftKey ? prev() : next(); }
            if (e.key === 'Escape') setVisible(false);
          }}
          placeholder="搜索..."
          className="searchbar-input"
        />
        {keyword && (
          <button className="searchbar-clear" onClick={clearKeyword} title="清空搜索" aria-label="清空搜索">
            <X size={12} strokeWidth={2} />
          </button>
        )}
      </div>
      <span className="searchbar-count">
        {total > 0 ? `${current + 1}/${total}` : '0/0'}
      </span>
      <button className="searchbar-btn" onClick={prev} title="上一个">
        <ChevronUp size={14} strokeWidth={1.5} />
      </button>
      <button className="searchbar-btn" onClick={next} title="下一个">
        <ChevronDown size={14} strokeWidth={1.5} />
      </button>
      <button className="searchbar-btn" onClick={() => setVisible(false)} title="关闭">
        <X size={14} strokeWidth={1.5} />
      </button>
    </motion.div>
    )}
  </AnimatePresence>
  );
}
