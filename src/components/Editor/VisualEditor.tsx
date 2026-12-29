import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { buildBlockPreview, parseEditableTable, replaceBlock, serializeTable, type EditableBlock, type EditableTable } from '../../features/markdown/block-edit';
import { enhanceTables } from '../../features/markdown/table-resize';
import { setupTabs } from '../../features/markdown/tabs';
import { injectAnchors } from '../../features/markdown/anchors';
import { resolveImages } from '../../ipc/files';
import { renderMermaidInContainer } from '../../features/markdown/mermaid';

interface ActiveBlock {
  block: EditableBlock;
  base: string;
  host: HTMLElement;
  element: HTMLElement;
  cell?: [number, number];
}
interface VisualEditorProps {
  source: string;
  filePath: string;
  onChange: (source: string) => void;
  onSourceMode: () => void;
  scrollTop: number;
  onScroll: (top: number) => void;
}

export function VisualEditor({ source, filePath, onChange, onSourceMode, scrollTop, onScroll }: VisualEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<ActiveBlock | null>(null);
  const latest = useRef(source);
  const previewSource = active?.base ?? source;
  const preview = useMemo(() => {
    try { return { ...buildBlockPreview(previewSource), failed: false }; }
    catch (error) { console.error('[VisualEditor] preview failed:', error); return { html: '', blocks: [], toc: [], failed: true }; }
  }, [previewSource]);
  const blockByRange = useMemo(() => new Map(preview.blocks.map(b => [b.start + 1 + ':' + b.end, b])), [preview]);
  const first = useRef(true);
  const dismiss = () => setActive(null);

  // External reload/discard must not retain a stale source range or overwrite its new contents.
  useLayoutEffect(() => {
    if (source !== latest.current) {
      latest.current = source;
      if (active) setActive(null);
    }
  }, [source, active]);

  useLayoutEffect(() => {
    if (!active) return;
    return () => {
      active.element.hidden = false;
      active.host.remove();
    };
  }, [active]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    injectAnchors(el, preview.toc);
    // Annotate only directly editable elements, including keyboard access.
    for (const element of el.querySelectorAll<HTMLElement>('[data-line-start][data-line-end]')) {
      const block = blockByRange.get(element.dataset.lineStart + ':' + element.dataset.lineEnd);
      if (block && matchesKind(element, block)) {
        element.tabIndex = 0;
        element.dataset.blockEditable = 'true';
        element.title = '点击编辑';
      }
    }
    enhanceTables(el, 'edit:' + filePath);
    setupTabs(el);
    if (el.querySelector('img')) void resolveImages(el, filePath).catch(console.error);
    if (el.querySelector('.language-mermaid')) void renderMermaidInContainer(el).catch(console.error);
  }, [preview, filePath, blockByRange]);
  useLayoutEffect(() => {
    if (first.current && containerRef.current) {
      first.current = false;
      containerRef.current.scrollTop = scrollTop;
    }
  }, [scrollTop]);

  const change = (replacement: string) => {
    if (!active) return;
    const next = replaceBlock(active.base, active.block, replacement);
    if (next === latest.current) return;
    latest.current = next;
    onChange(next);
  };

  const activate = (element: HTMLElement, block: EditableBlock, cell?: [number, number]) => {
    const host = document.createElement(element.tagName === 'LI' ? 'li' : 'div');
    host.className = 'block-edit-host';
    // Keep the preview DOM stable while a block is being edited, including IME composition.
    const wrappedTable = element.closest<HTMLElement>('.table-block');
    const target = block.kind === 'table' && wrappedTable ? wrappedTable : element;
    target.before(host);
    target.hidden = true;
    setActive({ block, base: source, host, element: target, cell });
  };

  const findBlock = (target: Element) => {
    let el = target.closest<HTMLElement>('[data-line-start][data-line-end]');
    while (el && containerRef.current?.contains(el)) {
      const block = blockByRange.get(el.dataset.lineStart + ':' + el.dataset.lineEnd);
      if (block && matchesKind(el, block)) return { el, block };
      el = el.parentElement?.closest<HTMLElement>('[data-line-start][data-line-end]') ?? null;
    }
    return null;
  };
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) && !(target instanceof SVGElement)) return;
    // Never follow a link or toggle task checkboxes from an edit preview.
    if (target.closest('a,input')) event.preventDefault();
    if (active) {
      if (!active.host.contains(target)) dismiss();
      return;
    }
    if (target.closest('.table-col-resizer, .table-scrollbar, summary')) return;
    const found = findBlock(target);
    if (found) {
      event.preventDefault();
      const td = target.closest<HTMLTableCellElement>('td,th');
      const tr = td?.parentElement as HTMLTableRowElement | null;
      activate(found.el, found.block, td && tr ? [tr.rowIndex, td.cellIndex] : undefined);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && active && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault(); dismiss();
    } else if (!active && event.key === 'Enter' && event.target instanceof HTMLElement && event.target.dataset.blockEditable === 'true') {
      const found = findBlock(event.target);
      if (found) { event.preventDefault(); activate(found.el, found.block); }
    }
  };

  return (
    <div className="visual-editor-shell" onKeyDown={onKeyDown}>
      <div className="visual-editor-hint">点击正文或表格开始编辑 · 复杂语法可切换源码模式</div>
      <div className="visual-editor md-content" ref={containerRef} onClick={onClick}
        onScroll={e => onScroll(e.currentTarget.scrollTop)} dangerouslySetInnerHTML={{ __html: preview.html }} />
      {active && createPortal(
        <BlockPanel active={active} onChange={change} onClose={dismiss} />,
        active.host,
      )}
      {(!source || preview.failed) && <button type="button" className="visual-empty" onClick={onSourceMode}>{preview.failed ? '无法生成可视化编辑预览 · 切换全文源码' : '空白文档 · 开始输入 Markdown'}</button>}
    </div>
  );
}

function matchesKind(element: HTMLElement, block: EditableBlock) {
  const tag = element.tagName;
  return block.kind === 'table' ? tag === 'TABLE'
    : block.kind === 'heading' ? /^H[1-6]$/.test(tag)
    : block.kind === 'paragraph' ? tag === 'P'
    : block.kind === 'list' ? tag === 'LI'
    : tag === 'PRE' || tag === 'BLOCKQUOTE';
}

/** Keep basic heading/list markers intact; complex syntax remains local Markdown. */
function editableText(block: EditableBlock) {
  const trailing = block.source.match(/\n[ \t]*(?:\n[ \t]*)*$/)?.[0] ?? '';
  const single = trailing ? block.source.slice(0, -trailing.length) : block.source;
  if (!single.includes('\n')) {
    const match = block.kind === 'heading'
      ? /^( {0,3}#{1,6}[ \t]+)(.*?)([ \t]+#+[ \t]*)?$/.exec(single)
      : block.kind === 'list' ? /^( {0,3}(?:[-+*]|\d+[.)])[ \t]+)(.*)$/.exec(single) : null;
    if (match) {
      const prefix = match[1], suffix = match[3] ?? '';
      return { value: match[2], wrap: (text: string) => prefix + text.replace(/[\r\n]+/g, ' ') + suffix + trailing };
    }
  }
  return { value: block.source, wrap: (text: string) => text };
}

function BlockPanel({ active, onChange, onClose }: {
  active: ActiveBlock; onChange: (text: string) => void; onClose: () => void;
}) {
  const table = useMemo(() => active.block.kind === 'table' ? parseEditableTable(active.block.source) : null, [active]);
  const textModel = useMemo(() => editableText(active.block), [active.block]);
  const [text, setText] = useState(textModel.value);
  const [reset, setReset] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const simple = active.block.kind === 'paragraph' || active.block.kind === 'heading' || active.block.kind === 'list';
  const label = active.block.kind === 'table' ? '表格编辑' : simple ? '块编辑' : '块源码编辑';
  useEffect(() => {
    if (!table) input.current?.focus();
  }, [table]);
  return <div className="block-edit-panel">
    <div className="block-edit-toolbar">
      <strong>{label}</strong>
      {active.block.kind === 'table' && !table && <span>复杂表格，使用源码以保护原格式</span>}
      <button type="button" onClick={() => { setText(textModel.value); onChange(active.block.source); setReset(v => v + 1); }}>还原本块</button>
      <button type="button" className="block-done" onClick={onClose}>完成</button>
    </div>
    {table ? <TableEditor key={reset} initial={table} cell={active.cell} onChange={onChange} /> :
      <textarea ref={input} className="block-source-input" aria-label="编辑当前内容块"
        rows={Math.min(14, Math.max(2, text.split('\n').length + 1))} value={text}
        onChange={e => { setText(e.target.value); onChange(textModel.wrap(e.target.value)); }} spellCheck={false} />}
  </div>;
}

function TableEditor({ initial, cell, onChange }: { initial: EditableTable; cell?: [number, number]; onChange: (text: string) => void }) {
  const [table, setTable] = useState(initial);
  const [selected, setSelected] = useState<[number, number]>(cell ?? [0, 0]);
  const [widths, setWidths] = useState(() => initial.alignments.map(() => 160));
  const cells = useRef(new Map<string, HTMLTextAreaElement>());
  const composing = useRef(false);
  const focus = (r: number, c: number) => cells.current.get(r + ':' + c)?.focus();
  useEffect(() => {
    focus(selected[0], selected[1]);
    // Initial focus only; subsequent moves use explicit focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const resizeCell = (input: HTMLTextAreaElement) => {
    input.style.height = 'auto';
    input.style.height = Math.max(52, input.scrollHeight + 2) + 'px';
  };
  useLayoutEffect(() => {
    for (const input of cells.current.values()) resizeCell(input);
  }, [table.cells.length, table.alignments.length, widths]);
  const update = (next: EditableTable) => { setTable(next); onChange(serializeTable(next)); };
  const changeCell = (r: number, c: number, value: string) => {
    const next = table.cells.map((row, i) => i === r ? row.map((v, j) => j === c ? value.replace(/[\r\n]+/g, ' ') : v) : row);
    update({ ...table, cells: next });
  };
  const move = (e: KeyboardEvent<HTMLTextAreaElement>, r: number, c: number) => {
    if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
    const cols = table.alignments.length;
    if (e.key === 'Tab') {
      const index = r * cols + c + (e.shiftKey ? -1 : 1);
      if (index >= 0 && index < table.cells.length * cols) {
        e.preventDefault();
        focus(Math.floor(index / cols), index % cols);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (r + 1 < table.cells.length) focus(r + 1, c);
    }
  };
  const addRow = () => {
    const at = selected[0] + 1;
    const next = [...table.cells];
    next.splice(at, 0, table.alignments.map(() => ''));
    update({ ...table, cells: next, structural: true });
    setSelected([at, selected[1]]);
  };
  const removeRow = () => {
    if (selected[0] === 0) return;
    update({ ...table, cells: table.cells.filter((_, i) => i !== selected[0]), structural: true });
    setSelected([Math.max(0, selected[0] - 1), selected[1]]);
  };
  const addColumn = () => {
    const at = selected[1] + 1;
    const alignments = [...table.alignments]; alignments.splice(at, 0, 'none');
    const next = table.cells.map(row => { const copy = [...row]; copy.splice(at, 0, ''); return copy; });
    const newWidths = [...widths]; newWidths.splice(at, 0, 160); setWidths(newWidths);
    update({ ...table, alignments, cells: next, structural: true }); setSelected([selected[0], at]);
  };
  const removeColumn = () => {
    if (table.alignments.length <= 1) return;
    const col = selected[1];
    setWidths(widths.filter((_, i) => i !== col));
    update({ ...table, alignments: table.alignments.filter((_, i) => i !== col), cells: table.cells.map(row => row.filter((_, i) => i !== col)), structural: true });
    setSelected([selected[0], Math.max(0, col - 1)]);
  };
  const row = (values: string[], r: number) => <tr key={r}>
    {values.map((value, c) => {
      const Cell = r === 0 ? 'th' : 'td';
      return <Cell key={c} className={selected[0] === r && selected[1] === c ? 'block-active-cell' : ''}>
        <textarea aria-label={r === 0 ? `表头第 ${c + 1} 列` : `第 ${r} 行第 ${c + 1} 列`}
          ref={el => { if (el) cells.current.set(r + ':' + c, el); else cells.current.delete(r + ':' + c); }}
          value={value} rows={2} wrap="soft" spellCheck={false} style={{ textAlign: table.alignments[c] === 'none' ? 'left' : table.alignments[c] }}
          onFocus={() => setSelected([r, c])} onChange={e => { resizeCell(e.target); changeCell(r, c, e.target.value); }}
          onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
          onKeyDown={e => move(e, r, c)} />
        {r === 0 && <span role="separator" aria-label={`调整第 ${c + 1} 列宽`} aria-orientation="vertical" aria-valuemin={84} aria-valuenow={widths[c]}
          tabIndex={0} className="block-column-handle"
          onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setWidths(ws => ws.map((w, i) => i === c ? Math.max(84, w + (e.key === 'ArrowRight' ? 16 : -16)) : w)); } }}
          onPointerDown={e => {
            e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId);
            e.currentTarget.dataset.dragX = String(e.clientX); e.currentTarget.dataset.dragWidth = String(widths[c]);
          }}
          onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) { const w = Math.max(84, Number(e.currentTarget.dataset.dragWidth) + e.clientX - Number(e.currentTarget.dataset.dragX)); setWidths(ws => ws.map((n, i) => i === c ? w : n)); } }} />}
      </Cell>;
    })}
  </tr>;
  return <>
    <div className="block-table-actions">
      <span>{selected[0] === 0 ? '表头' : '第 ' + selected[0] + ' 行'} · 第 {selected[1] + 1} 列</span>
      <button type="button" onClick={addRow}>+ 行</button><button type="button" disabled={selected[0] === 0} onClick={removeRow}>− 行</button>
      <button type="button" onClick={addColumn}>+ 列</button><button type="button" disabled={table.alignments.length <= 1} onClick={removeColumn}>− 列</button>
    </div>
    <div className="block-table-scroll"><table style={{ tableLayout: 'fixed', width: widths.reduce((a, b) => a + b, 0), minWidth: '100%' }}>
      <colgroup>{widths.map((width, i) => <col key={i} style={{ width }} />)}</colgroup>
      <thead>{row(table.cells[0], 0)}</thead>
      <tbody>{table.cells.slice(1).map((values, i) => row(values, i + 1))}</tbody>
    </table></div>
    <div className="block-table-hint">Tab / Shift+Tab 切换单元格 · Enter 下一行 · 拖动表头边缘调整列宽 · 换行自动显示</div>
  </>;
}
