import { contextAround, lineRangeOffsets } from './anchor';
import type { AnnotationAnchor } from '../../types';

/**
 * 选区 → 锚点。预览视图用 data-line-start/data-line-end 定位块，
 * 在块对应的源码区间里找选区原文；找不到（跨块、行内标记干扰）时退化为整行区间，
 * 保证任何一次选择都能落成可重定位的锚点。
 */

export interface SelectionCapture {
  anchor: AnnotationAnchor;
  rect: DOMRect;
}

function closestBlock(node: Node | null, root: HTMLElement): HTMLElement | null {
  let el = node instanceof Element ? node : node?.parentElement ?? null;
  while (el && el !== root) {
    if (el.hasAttribute('data-line-start')) return el as HTMLElement;
    el = el.parentElement;
  }
  return null;
}

function trimmedBounds(source: string, start: number, end: number): { start: number; end: number } {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(source[s])) s++;
  while (e > s && /\s/.test(source[e - 1])) e--;
  return { start: s, end: e };
}

/** 抓取当前选区；范围不在 root 内、为空或起点无块级行号时返回 null。 */
export function captureSelection(
  root: HTMLElement,
  source: string,
  originView: 'preview' | 'editor',
): SelectionCapture | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;

  const startBlock = closestBlock(range.startContainer, root);
  const endBlock = closestBlock(range.endContainer, root);
  if (!startBlock || !endBlock) return null;

  const startLine = Number(startBlock.dataset.lineStart);
  const endLine = Number(endBlock.dataset.lineEnd ?? endBlock.dataset.lineStart);
  if (!Number.isFinite(startLine) || !Number.isFinite(endLine)) return null;

  const blockStart = lineRangeOffsets(source, startLine, startLine).start;
  const blockEnd = lineRangeOffsets(source, endLine, endLine).end;

  // L1 优先：选区文本在块源码区间内逐字出现
  const needle = selection.toString().trim();
  let bounds: { start: number; end: number } | null = null;
  if (needle) {
    const direct = source.indexOf(needle, blockStart);
    if (direct !== -1 && direct + needle.length <= blockEnd) {
      bounds = { start: direct, end: direct + needle.length };
    } else {
      // 行内标记（**、[]()）等会让原文不连续：退化为整行区间
      bounds = trimmedBounds(source, blockStart, blockEnd);
    }
  } else {
    bounds = trimmedBounds(source, blockStart, blockEnd);
  }
  if (!bounds || bounds.end <= bounds.start) return null;

  const { prefix, suffix } = contextAround(source, bounds.start, bounds.end);
  const anchor: AnnotationAnchor = {
    quote: source.slice(bounds.start, bounds.end),
    prefix,
    suffix,
    startLine,
    endLine,
    sourceStart: bounds.start,
    sourceEnd: bounds.end,
    originView,
  };

  const rect = typeof range.getBoundingClientRect === 'function'
    ? range.getBoundingClientRect()
    : startBlock.getBoundingClientRect();
  return { anchor, rect };
}
