import type { ResolvedAnnotation } from '../../types';

/**
 * 把解析后的批注画在 DOM 上：预览视图用 <mark>，编辑视图用透明文字叠层。
 *
 * 预览：按「叶子块元素」定位——选择器里 blocks 带 data-line-start/end，
 * 行号附近的块优先，块内用文本 indexOf 找到 quote，再用 Range 包裹。
 * 跨行批注按 quote 的换行逐行匹配到各块。所有 mark 都挂 data-ann-id，
 * 点击时通过 closest 反查。重复绘制前先拆掉旧的 mark，不破坏搜索高亮。
 *
 * 编辑：mirror 高亮层——每行一个 .editor-highlight-line span，只给命中的
 * 子串套 <mark class="ed-ann-bg">，文字透明，布局与高亮层逐像素一致。
 */

export interface PaintedAnnotation {
  id: string;
  index: number;
  /** 用于页边标号定位的块元素（批注最后一个命中块） */
  endBlock: Element | null;
  blocked: Element[];
}

interface BlockInfo {
  el: Element;
  lineStart: number;
  lineEnd: number;
}

function leafBlocks(container: Element): BlockInfo[] {
  const all = Array.from(container.querySelectorAll('[data-line-start]'));
  return all
    .filter((el) => !el.querySelector('[data-line-start]'))
    .map((el) => ({
      el,
      lineStart: Number(el.getAttribute('data-line-start') ?? 0),
      lineEnd: Number(el.getAttribute('data-line-end') ?? 0),
    }))
    .filter((b) => b.lineStart > 0)
    .sort((a, b) => a.lineStart - b.lineStart);
}

function textNodesWithin(root: Node): Text[] {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest('script, style, .ann-gutter-layer')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  let node = walker.nextNode();
  while (node) {
    nodes.push(node as Text);
    node = walker.nextNode();
  }
  return nodes;
}

/** 在块内按文本查找 needle，返回 Range；找不到返回 null。 */
function rangeForText(block: Element, needle: string): Range | null {
  if (!needle) return null;
  const nodes = textNodesWithin(block);
  let joined = '';
  for (const node of nodes) joined += node.data;
  const idx = joined.indexOf(needle);
  if (idx < 0) return null;

  const locate = (globalOffset: number): { node: Text; offset: number } | null => {
    let cursor = 0;
    for (const node of nodes) {
      const next = cursor + node.data.length;
      if (globalOffset <= next) {
        return { node, offset: Math.max(0, globalOffset - cursor) };
      }
      cursor = next;
    }
    return null;
  };

  const start = locate(idx);
  const end = locate(idx + needle.length);
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

function wrapRange(range: Range, annotation: ResolvedAnnotation): HTMLElement {
  const mark = document.createElement('mark');
  mark.className = `ann-mark ann-mark-${annotation.anchorState}`;
  mark.dataset.annId = annotation.annotation.id;
  if (annotation.annotation.status === 'resolved') mark.classList.add('ann-mark-resolved');
  const fragment = range.extractContents();
  mark.appendChild(fragment);
  range.insertNode(mark);
  return mark;
}

function unwrapMarks(container: Element): void {
  const marks = Array.from(container.querySelectorAll('mark.ann-mark'));
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
  }
}

/**
 * 逐行匹配 quote：单行批注直接整句；多行批注按行拆开，
 * 每行在对应行号的块里找子串。
 */
function paintOne(
  blocks: BlockInfo[],
  annotation: ResolvedAnnotation,
): Element[] {
  const { startLine, endLine } = annotation;
  const quoteLines = annotation.annotation.anchor.quote.split('\n');
  const painted: Element[] = [];

  if (startLine === endLine || quoteLines.length === 1) {
    const needle = quoteLines[0].trim();
    if (!needle) return painted;
    // 行号最近的块优先，其次文档顺序
    const ordered = [...blocks].sort(
      (a, b) => Math.abs(a.lineStart - startLine) - Math.abs(b.lineStart - startLine),
    );
    for (const block of ordered) {
      const range = rangeForText(block.el, needle);
      if (range) {
        wrapRange(range, annotation);
        painted.push(block.el);
        break;
      }
    }
    return painted;
  }

  for (const block of blocks) {
    if (block.lineEnd < startLine || block.lineStart > endLine) continue;
    const from = Math.max(startLine, block.lineStart);
    const to = Math.min(endLine, block.lineEnd);
    for (let line = from; line <= to; line += 1) {
      const raw = quoteLines[line - startLine] ?? '';
      const needle = raw.trim();
      if (!needle) continue;
      const range = rangeForText(block.el, needle);
      if (range) {
        wrapRange(range, annotation);
        painted.push(block.el);
      }
    }
  }
  return painted;
}

/** 预览视图：重绘批注高亮与页边标号。 */
export function paintPreviewAnnotations(
  container: HTMLElement,
  annotations: ResolvedAnnotation[],
): PaintedAnnotation[] {
  unwrapMarks(container);
  container.querySelector('.ann-gutter-layer')?.remove();

  const blocks = leafBlocks(container);
  const painted: PaintedAnnotation[] = [];

  for (const annotation of annotations) {
    if (annotation.anchorState === 'orphaned') continue;
    const blocked = paintOne(blocks, annotation);
    painted.push({
      id: annotation.annotation.id,
      index: annotation.index,
      endBlock: blocked[blocked.length - 1] ?? null,
      blocked,
    });
  }

  renderPreviewGutter(container, painted, annotations);
  return painted;
}

function renderPreviewGutter(
  container: HTMLElement,
  painted: PaintedAnnotation[],
  annotations: ResolvedAnnotation[],
): void {
  const items = painted
    .map((item) => {
      const resolved = annotations.find((a) => a.annotation.id === item.id);
      if (!resolved) return null;
      // 找不到命中块时按起始行号回退到最近的块
      let block = item.endBlock;
      if (!block) {
        const target = resolved.startLine;
        let best: Element | null = null;
        let bestDistance = Infinity;
        for (const info of leafBlocks(container)) {
          const distance = Math.abs(info.lineStart - target);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = info.el;
          }
        }
        block = best;
      }
      if (!block) return null;
      return {
        id: item.id,
        index: item.index,
        top: (block as HTMLElement).offsetTop,
        resolved,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => a.index - b.index);

  if (!items.length) return;

  const layer = document.createElement('div');
  layer.className = 'ann-gutter-layer';
  layer.setAttribute('aria-hidden', 'true');
  let lastBottom = -Infinity;
  for (const item of items) {
    const badge = document.createElement('span');
    badge.className = `ann-badge${item.resolved.annotation.status === 'resolved' ? ' ann-badge-resolved' : ''}`;
    badge.dataset.annId = item.id;
    badge.textContent = String(item.index);
    const top = Math.max(item.top, lastBottom + 22);
    badge.style.top = `${Math.round(top)}px`;
    lastBottom = top;
    layer.appendChild(badge);
  }
  container.appendChild(layer);
}

/** 选中文字时，给编辑器叠层生成 HTML；无批注时返回空串（不渲染叠层）。 */
export function editorAnnotationLayerHtml(
  text: string,
  annotations: ResolvedAnnotation[],
): string {
  const entries = annotations.filter((a) => a.anchorState !== 'orphaned');
  if (!entries.length) return '';

  const lines = text.split('\n');
  const needlesByLine = new Map<number, { needle: string; id: string }[]>();

  for (const annotation of entries) {
    const quoteLines = annotation.annotation.anchor.quote.split('\n');
    for (let line = annotation.startLine; line <= annotation.endLine; line += 1) {
      const needle = (quoteLines[line - annotation.startLine] ?? '').trim();
      if (!needle) continue;
      const list = needlesByLine.get(line) ?? [];
      list.push({ needle, id: annotation.annotation.id });
      needlesByLine.set(line, list);
    }
  }

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const html = lines.map((line, idx) => {
    const lineNo = idx + 1;
    const needles = needlesByLine.get(lineNo);
    if (!needles || !line.trim()) {
      return `<span class="editor-highlight-line">${line.length ? esc(line) : '&#8203;'}</span>`;
    }
    // 收集命中区间，重叠的只保留先到的（v1 不做嵌套叠色）
    const spans: { start: number; end: number; id: string }[] = [];
    for (const { needle, id } of needles) {
      let from = 0;
      let idxInLine = line.indexOf(needle, from);
      while (idxInLine >= 0) {
        const end = idxInLine + needle.length;
        if (!spans.some((s) => idxInLine < s.end && end > s.start)) {
          spans.push({ start: idxInLine, end, id });
        }
        from = end;
        idxInLine = line.indexOf(needle, from);
      }
    }
    if (!spans.length) return `<span class="editor-highlight-line">${esc(line)}</span>`;
    spans.sort((a, b) => a.start - b.start);
    let out = '';
    let cursor = 0;
    for (const span of spans) {
      out += esc(line.slice(cursor, span.start));
      out += `<mark class="ed-ann-bg" data-ann-id="${span.id}">${esc(line.slice(span.start, span.end))}</mark>`;
      cursor = span.end;
    }
    out += esc(line.slice(cursor));
    return `<span class="editor-highlight-line">${out}</span>`;
  });

  return html.join('\n');
}

/** 编辑器页边标号：badge 直接挂在 .editor-highlight 内，随 transform 滚动。 */
export function paintEditorGutter(
  pre: HTMLElement,
  annotations: ResolvedAnnotation[],
): void {
  pre.querySelectorAll('.ann-ed-badge').forEach((n) => n.remove());
  const painted = annotations.filter((a) => a.anchorState !== 'orphaned');
  if (!painted.length) return;
  const lineEls = pre.querySelectorAll('.editor-highlight-line');
  let lastBottom = -Infinity;
  for (const annotation of painted) {
    const lineEl = lineEls[annotation.startLine - 1] as HTMLElement | undefined;
    if (!lineEl) continue;
    const badge = document.createElement('span');
    badge.className = `ann-ed-badge${annotation.annotation.status === 'resolved' ? ' ann-badge-resolved' : ''}`;
    badge.dataset.annId = annotation.annotation.id;
    badge.textContent = String(annotation.index);
    const top = Math.max(
      lineEl.offsetTop + (lineEl.offsetHeight - 18) / 2,
      lastBottom + 20,
    );
    badge.style.top = `${Math.round(top)}px`;
    lastBottom = top;
    pre.appendChild(badge);
  }
}
