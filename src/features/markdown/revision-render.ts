import type Token from 'markdown-it/lib/token.mjs';
import type { Revision, RevisionHunk } from '../../types';
import { md } from './plugins';
import { parseMarkdownWithMeta } from './render';

export interface RevisionPreviewResult {
  html: string;
  changeCount: number;
  /** 与 DOM 中 data-rev-seg 编号一一对应的变更组源码行范围 */
  segments: RevisionChangeSegment[];
}

export interface RevisionChangeSegment {
  index: number;
  oldStart: number | null;
  oldEnd: number | null;
  newStart: number | null;
  newEnd: number | null;
}

interface DocBlock {
  startLine: number;
  endLine: number;
  html: string;
  tag: string;
  type: string;
  items?: DocBlock[];
  ordinal?: number;
}

const previewCache = new WeakMap<object, RevisionPreviewResult>();

/**
 * 复用同一份 Revision 对象的 AST 预览缓存，避免 addRevision 计数与 RevisionPreview 渲染各算一遍。
 */
export function getRevisionPreview(
  revision: Pick<Revision, 'oldSource' | 'newSource' | 'hunks'> & { changeCount?: number },
): RevisionPreviewResult {
  const cached = previewCache.get(revision);
  if (cached) return cached;
  const computed = buildRevisionPreview(revision.oldSource, revision.newSource, revision.hunks);
  previewCache.set(revision, computed);
  return computed;
}

interface LineMaps {
  removedOldLines: Set<number>;
  addedNewLines: Set<number>;
  oldToNew: Map<number, number>;
  newToOld: Map<number, number>;
}

interface StreamEntry {
  kind: 'unchanged' | 'removed' | 'added';
  html: string;
  listItem: boolean;
  prefix: string;
  suffix: string;
  startLine: number;
  endLine: number;
}

/**
 * 按完整 AST 对齐 old/new 文档，输出带 rev-seg 锚点的修订预览 HTML。
 * 不切片源码，因此围栏、表格、公式、frontmatter 都保持结构完整。
 */
export function buildRevisionPreview(
  oldSource: string,
  newSource: string,
  hunks: RevisionHunk[],
): RevisionPreviewResult {
  const maps = buildLineMaps(normalizeHunks(hunks));
  const oldDoc = partitionDocument(oldSource);
  const newDoc = partitionDocument(newSource);
  const { changedOld, changedNew } = detectChangedBlocks(oldDoc, newDoc, maps);

  const stream = interleaveBlocks(oldDoc, newDoc, changedOld, changedNew, maps);
  const expanded = expandListPairs(stream, maps);
  return serializeStream(expanded);
}

/**
 * 导航与计数必须和 DOM 里 `#rev-seg-N` 的个数一致。
 * Wave 3 会把 changeCount 写进 Revision；未写入时现场重算。
 */
export function countRevisionChanges(
  revision: Pick<Revision, 'oldSource' | 'newSource' | 'hunks'> & { changeCount?: number },
): number {
  if (typeof revision.changeCount === 'number') return revision.changeCount;
  return getRevisionPreview(revision).changeCount;
}

/**
 * 按修订预览的变更组决定重建源码：被撤回的组恢复旧行、丢弃新增行，
 * 其余组保持新内容。组编号与 DOM 中 data-rev-seg 一致。
 */
export function applyRevisionDecisions(
  revision: Pick<Revision, 'oldSource' | 'newSource' | 'hunks'> & { changeCount?: number },
  rejectedSegments: Iterable<number>,
): string {
  const rejected = new Set(rejectedSegments);
  if (rejected.size === 0) return revision.newSource;

  const segments = getRevisionPreview(revision).segments.filter((s) => rejected.has(s.index));
  const oldRanges = segments
    .filter((s): s is RevisionChangeSegment & { oldStart: number; oldEnd: number } =>
      s.oldStart != null && s.oldEnd != null)
    .map((s) => [s.oldStart, s.oldEnd] as const);
  const newRanges = segments
    .filter((s): s is RevisionChangeSegment & { newStart: number; newEnd: number } =>
      s.newStart != null && s.newEnd != null)
    .map((s) => [s.newStart, s.newEnd] as const);
  const within = (line: number, ranges: ReadonlyArray<readonly [number, number]>) =>
    ranges.some(([start, end]) => line >= start && line <= end);

  const parts: string[] = [];
  for (const hunk of normalizeHunks(revision.hunks)) {
    if (hunk.type === 'unchanged') {
      parts.push(hunk.content);
    } else if (hunk.type === 'added') {
      const line = hunk.newLineNo;
      // 与撤回块相邻的新增空行也属于这次变更，一并丢弃，避免留下多余空行
      const adjacentBlank = hunk.content.trim() === ''
        && line != null
        && (within(line + 1, newRanges) || within(line - 1, newRanges));
      if (line == null || (!within(line, newRanges) && !adjacentBlank)) parts.push(hunk.content);
    } else if (hunk.oldLineNo != null && within(hunk.oldLineNo, oldRanges)) {
      parts.push(hunk.content);
    }
  }
  if (parts.length === 0) return '';
  return parts.join('\n') + (revision.newSource.endsWith('\n') ? '\n' : '');
}

function normalizeHunks(hunks: RevisionHunk[]): RevisionHunk[] {
  const missing = hunks.some((h) =>
    (h.type !== 'added' && h.oldLineNo == null) || (h.type !== 'removed' && h.newLineNo == null),
  );
  if (!missing) return hunks;

  let oldLineNo = 1;
  let newLineNo = 1;
  return hunks.map((h) => {
    if (h.type === 'removed') {
      return { ...h, oldLineNo: oldLineNo++ };
    }
    if (h.type === 'added') {
      return { ...h, newLineNo: newLineNo++ };
    }
    return { ...h, oldLineNo: oldLineNo++, newLineNo: newLineNo++ };
  });
}

function buildLineMaps(hunks: RevisionHunk[]): LineMaps {
  const removedOldLines = new Set<number>();
  const addedNewLines = new Set<number>();
  const oldToNew = new Map<number, number>();
  const newToOld = new Map<number, number>();
  for (const h of hunks) {
    if (h.type === 'removed' && h.oldLineNo != null) {
      removedOldLines.add(h.oldLineNo);
    } else if (h.type === 'added' && h.newLineNo != null) {
      addedNewLines.add(h.newLineNo);
    } else if (h.type === 'unchanged' && h.oldLineNo != null && h.newLineNo != null) {
      oldToNew.set(h.oldLineNo, h.newLineNo);
      newToOld.set(h.newLineNo, h.oldLineNo);
    }
  }
  return { removedOldLines, addedNewLines, oldToNew, newToOld };
}

function partitionDocument(source: string): DocBlock[] {
  const parsed = parseMarkdownWithMeta(source);
  const blocks: DocBlock[] = [];
  if (parsed.frontMatterCard) {
    blocks.push({
      startLine: 1,
      endLine: Math.max(1, parsed.frontMatterEndLine),
      html: parsed.frontMatterCard,
      tag: 'frontmatter',
      type: 'frontmatter',
    });
  }

  const tokens = parsed.tokens;
  const lastLine = Math.max(1, source.split('\n').length);
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token.type === 'footnote_block_open') {
      const close = findMatchingClose(tokens, i);
      const slice = tokens.slice(i, close + 1);
      blocks.push(makeBlock(slice, parsed, lastLine));
      i = close + 1;
      continue;
    }
    if (token.level !== 0) {
      i += 1;
      continue;
    }
    if (token.nesting === 0) {
      blocks.push(makeBlock([token], parsed, lastLine));
      i += 1;
      continue;
    }
    if (token.nesting === 1) {
      const close = findMatchingClose(tokens, i);
      const slice = tokens.slice(i, close + 1);
      const block = makeBlock(slice, parsed, lastLine);
      if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
        block.items = extractListItems(slice, parsed, lastLine);
      }
      blocks.push(block);
      i = close + 1;
      continue;
    }
    i += 1;
  }
  return blocks;
}

function makeBlock(
  slice: Token[],
  parsed: ReturnType<typeof parseMarkdownWithMeta>,
  fallbackEnd: number,
): DocBlock {
  const open = slice[0];
  const span = lineSpanOf(slice, parsed.bodyStartLine, fallbackEnd);
  return {
    startLine: span[0],
    endLine: span[1],
    html: parsed.restorePipes(md.renderer.render(slice, md.options, parsed.env)),
    tag: open.tag || open.type,
    type: open.type,
  };
}

function extractListItems(
  listTokens: Token[],
  parsed: ReturnType<typeof parseMarkdownWithMeta>,
  fallbackEnd: number,
): DocBlock[] {
  const items: DocBlock[] = [];
  let i = 1;
  while (i < listTokens.length - 1) {
    const token = listTokens[i];
    if (token.type === 'list_item_open') {
      const close = findMatchingClose(listTokens, i);
      items.push(makeBlock(listTokens.slice(i, close + 1), parsed, fallbackEnd));
      i = close + 1;
      continue;
    }
    i += 1;
  }
  return items;
}

function lineSpanOf(slice: Token[], bodyStartLine: number, fallbackEnd: number): [number, number] {
  let start = Infinity;
  let end = -Infinity;
  for (const token of slice) {
    if (!token.map) continue;
    start = Math.min(start, token.map[0] + bodyStartLine + 1);
    end = Math.max(end, token.map[1] + bodyStartLine);
  }
  if (!Number.isFinite(start) || end < start) {
    return [fallbackEnd, fallbackEnd];
  }
  return [start, end];
}

function findMatchingClose(tokens: Token[], openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i++) {
    if (tokens[i].nesting === 1) depth += 1;
    else if (tokens[i].nesting === -1) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return tokens.length - 1;
}

function buildLineIndex(blocks: DocBlock[]): Map<number, number[]> {
  const index = new Map<number, number[]>();
  blocks.forEach((block, bi) => {
    for (let l = block.startLine; l <= block.endLine; l++) {
      const list = index.get(l);
      if (list) list.push(bi);
      else index.set(l, [bi]);
    }
  });
  return index;
}

function findSharedOldIndices(
  nb: DocBlock,
  oldLineIndex: Map<number, number[]>,
  maps: LineMaps,
): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (let nl = nb.startLine; nl <= nb.endLine; nl++) {
    const ol = maps.newToOld.get(nl);
    if (ol == null) continue;
    const candidates = oldLineIndex.get(ol);
    if (!candidates) continue;
    for (const oi of candidates) {
      if (!seen.has(oi)) {
        seen.add(oi);
        out.push(oi);
      }
    }
  }
  return out;
}

function findSharedNewIndices(
  ob: DocBlock,
  newLineIndex: Map<number, number[]>,
  maps: LineMaps,
): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (let ol = ob.startLine; ol <= ob.endLine; ol++) {
    const nl = maps.oldToNew.get(ol);
    if (nl == null) continue;
    const candidates = newLineIndex.get(nl);
    if (!candidates) continue;
    for (const ni of candidates) {
      if (!seen.has(ni)) {
        seen.add(ni);
        out.push(ni);
      }
    }
  }
  return out;
}

function detectChangedBlocks(oldDoc: DocBlock[], newDoc: DocBlock[], maps: LineMaps) {
  const changedOld = oldDoc.map(() => false);
  const changedNew = newDoc.map(() => false);
  const oldLineIndex = buildLineIndex(oldDoc);
  const newLineIndex = buildLineIndex(newDoc);

  newDoc.forEach((block, i) => {
    if (blockHasAdded(block, maps) || blockHasMappedRemoval(block, maps)) {
      changedNew[i] = true;
    }
  });
  oldDoc.forEach((block, i) => {
    if (blockHasRemoved(block, maps)) changedOld[i] = true;
  });

  // 旧块有删行且与新块共享未改行 → 新块也算变更（围栏内纯删除）。
  newDoc.forEach((nb, ni) => {
    if (changedNew[ni]) return;
    for (const oi of findSharedOldIndices(nb, oldLineIndex, maps)) {
      if (changedOld[oi]) {
        changedNew[ni] = true;
        break;
      }
    }
  });
  oldDoc.forEach((ob, oi) => {
    if (changedOld[oi]) return;
    for (const ni of findSharedNewIndices(ob, newLineIndex, maps)) {
      if (changedNew[ni]) {
        changedOld[oi] = true;
        break;
      }
    }
  });

  // 引用定义、脚注定义等不进 token.map 或跨块影响渲染结果：对齐块 HTML 不同也视为变更。
  newDoc.forEach((nb, ni) => {
    if (changedNew[ni]) return;
    for (const oi of findSharedOldIndices(nb, oldLineIndex, maps)) {
      if (!changedOld[oi]) {
        if (oldDoc[oi].html !== nb.html) {
          changedNew[ni] = true;
          changedOld[oi] = true;
        }
        break;
      }
    }
  });

  // 脚注区本身没有稳定源码行号映射，按块位置对齐比较 HTML。
  const oldFootIdx = oldDoc.findIndex((b) => b.type === 'footnote_block_open');
  const newFootIdx = newDoc.findIndex((b) => b.type === 'footnote_block_open');
  if (oldFootIdx >= 0 && newFootIdx >= 0) {
    if (oldDoc[oldFootIdx].html !== newDoc[newFootIdx].html) {
      changedOld[oldFootIdx] = true;
      changedNew[newFootIdx] = true;
    }
  } else if (oldFootIdx >= 0) {
    changedOld[oldFootIdx] = true;
  } else if (newFootIdx >= 0) {
    changedNew[newFootIdx] = true;
  }

  return { changedOld, changedNew };
}

function blockHasAdded(block: DocBlock, maps: LineMaps): boolean {
  for (let l = block.startLine; l <= block.endLine; l++) {
    if (maps.addedNewLines.has(l)) return true;
  }
  return false;
}

function blockHasRemoved(block: DocBlock, maps: LineMaps): boolean {
  for (let l = block.startLine; l <= block.endLine; l++) {
    if (maps.removedOldLines.has(l)) return true;
  }
  return false;
}

function blockHasMappedRemoval(block: DocBlock, maps: LineMaps): boolean {
  let osMin = Infinity;
  let osMax = -Infinity;
  for (let l = block.startLine; l <= block.endLine; l++) {
    const ol = maps.newToOld.get(l);
    if (ol == null) continue;
    osMin = Math.min(osMin, ol);
    osMax = Math.max(osMax, ol);
  }
  if (!Number.isFinite(osMin)) return false;
  for (let ol = osMin; ol <= osMax; ol++) {
    if (maps.removedOldLines.has(ol)) return true;
  }
  return false;
}

function sharesUnchangedLines(oldBlock: DocBlock, newBlock: DocBlock, maps: LineMaps): boolean {
  for (let ol = oldBlock.startLine; ol <= oldBlock.endLine; ol++) {
    const nl = maps.oldToNew.get(ol);
    if (nl != null && nl >= newBlock.startLine && nl <= newBlock.endLine) return true;
  }
  return false;
}

function findFirstNewBlockAfter(newDoc: DocBlock[], line: number): number {
  let lo = 0;
  let hi = newDoc.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    // 脚注块总在文末，不参与按源码行号二分
    if (newDoc[mid].type === 'footnote_block_open' || newDoc[mid].startLine > line) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return lo;
}

function interleaveBlocks(
  oldDoc: DocBlock[],
  newDoc: DocBlock[],
  changedOld: boolean[],
  changedNew: boolean[],
  maps: LineMaps,
): Array<{ kind: StreamEntry['kind']; block: DocBlock }> {
  type Raw = { kind: StreamEntry['kind']; block: DocBlock; newIndex: number; tie: number; oldIndex: number };
  const raw: Raw[] = [];
  const newLineIndex = buildLineIndex(newDoc);
  const newFootIdx = newDoc.findIndex((b) => b.type === 'footnote_block_open');

  newDoc.forEach((block, ni) => {
    raw.push({
      kind: changedNew[ni] ? 'added' : 'unchanged',
      block,
      newIndex: ni,
      tie: 1,
      oldIndex: 0,
    });
  });

  oldDoc.forEach((block, oi) => {
    if (!changedOld[oi]) return;
    let newIndex = -1;
    // 脚注区始终与新版脚注区在文末成对呈现，不按源码定义行插到正文中间。
    if (block.type === 'footnote_block_open') {
      newIndex = newFootIdx >= 0 ? newFootIdx : newDoc.length;
    } else {
      const shared = findSharedNewIndices(block, newLineIndex, maps);
      if (shared.length > 0) {
        newIndex = Math.min(...shared);
      } else {
        let lastUnchangedNew = 0;
        for (let ol = block.startLine - 1; ol >= 1; ol--) {
          const nl = maps.oldToNew.get(ol);
          if (nl != null) {
            lastUnchangedNew = nl;
            break;
          }
        }
        newIndex = findFirstNewBlockAfter(newDoc, lastUnchangedNew);
      }
    }
    raw.push({ kind: 'removed', block, newIndex, tie: 0, oldIndex: oi });
  });

  raw.sort((a, b) => a.newIndex - b.newIndex || a.tie - b.tie || a.oldIndex - b.oldIndex);
  return raw.map(({ kind, block }) => ({ kind, block }));
}

function isListBlock(block: DocBlock): boolean {
  return block.type === 'bullet_list_open' || block.type === 'ordered_list_open';
}

function expandListPairs(
  stream: Array<{ kind: StreamEntry['kind']; block: DocBlock }>,
  maps: LineMaps,
): StreamEntry[] {
  const out: StreamEntry[] = [];
  for (let i = 0; i < stream.length; i++) {
    const cur = stream[i];
    const next = stream[i + 1];
    if (
      cur.kind === 'removed'
      && next?.kind === 'added'
      && isListBlock(cur.block)
      && isListBlock(next.block)
      && cur.block.tag === next.block.tag
      && listsShareUnchangedItem(cur.block, next.block, maps)
    ) {
      out.push(...decomposeListPair(cur.block, next.block, maps));
      i += 1;
      continue;
    }
    out.push(blockToEntry(cur.kind, cur.block));
  }
  return out;
}

function listsShareUnchangedItem(oldList: DocBlock, newList: DocBlock, maps: LineMaps): boolean {
  if (!oldList.items?.length || !newList.items?.length) return false;
  return oldList.items.some((oi) => newList.items!.some((ni) => sharesUnchangedLines(oi, ni, maps)));
}

function parseOlStart(html: string): number {
  const m = /<ol\b[^>]*\bstart="(\d+)"/.exec(html);
  return m ? Number(m[1]) : 1;
}

function withListOrdinal(html: string, ordinal: number | undefined): string {
  if (ordinal == null) return html;
  return html.replace(/<li\b([^>]*)>/, (match, attrs: string) => {
    if (/\bvalue=/.test(attrs)) return match;
    return `<li${attrs} value="${ordinal}">`;
  });
}

function decomposeListPair(oldList: DocBlock, newList: DocBlock, maps: LineMaps): StreamEntry[] {
  const isOrdered = newList.tag === 'ol';
  const oldStart = isOrdered ? parseOlStart(oldList.html) : 1;
  const newStart = isOrdered ? parseOlStart(newList.html) : 1;
  const oldItems = (oldList.items ?? []).map((item, idx) => (
    isOrdered ? { ...item, ordinal: oldStart + idx } : item
  ));
  const newItems = (newList.items ?? []).map((item, idx) => (
    isOrdered ? { ...item, ordinal: newStart + idx } : item
  ));

  const { changedOld, changedNew } = detectChangedBlocks(oldItems, newItems, maps);
  const itemStream = interleaveBlocks(oldItems, newItems, changedOld, changedNew, maps);
  if (itemStream.length === 0) return [];

  const open = listOpenTag(newList);
  const close = isOrdered ? '</ol>\n' : '</ul>\n';
  return itemStream.map((entry, idx) => ({
    kind: entry.kind,
    html: isOrdered ? withListOrdinal(entry.block.html, entry.block.ordinal) : entry.block.html,
    listItem: true,
    prefix: idx === 0 ? open : '',
    suffix: idx === itemStream.length - 1 ? close : '',
    startLine: entry.block.startLine,
    endLine: entry.block.endLine,
  }));
}

function listOpenTag(list: DocBlock): string {
  const attrs = new RegExp(`<${list.tag}\\b([^>]*)>`).exec(list.html)?.[1] ?? '';
  return `<${list.tag}${attrs}>\n`;
}

function blockToEntry(kind: StreamEntry['kind'], block: DocBlock): StreamEntry {
  return {
    kind,
    html: block.html,
    listItem: false,
    prefix: '',
    suffix: '',
    startLine: block.startLine,
    endLine: block.endLine,
  };
}

function serializeStream(entries: StreamEntry[]): RevisionPreviewResult {
  let groupIdx = -1;
  let inGroup = false;
  let html = '';
  const segments: RevisionChangeSegment[] = [];
  let current: RevisionChangeSegment | null = null;

  for (const entry of entries) {
    if (entry.kind === 'unchanged') {
      inGroup = false;
      current = null;
      html += entry.prefix + entry.html + entry.suffix;
      continue;
    }
    const isFirst = !inGroup;
    if (isFirst) {
      groupIdx += 1;
      inGroup = true;
      current = { index: groupIdx, oldStart: null, oldEnd: null, newStart: null, newEnd: null };
      segments.push(current);
    }
    if (current) {
      if (entry.kind === 'removed') {
        current.oldStart = current.oldStart == null
          ? entry.startLine
          : Math.min(current.oldStart, entry.startLine);
        current.oldEnd = current.oldEnd == null
          ? entry.endLine
          : Math.max(current.oldEnd, entry.endLine);
      } else {
        current.newStart = current.newStart == null
          ? entry.startLine
          : Math.min(current.newStart, entry.startLine);
        current.newEnd = current.newEnd == null
          ? entry.endLine
          : Math.max(current.newEnd, entry.endLine);
      }
    }
    const wrapped = entry.listItem
      ? annotateListItem(entry.html, entry.kind, groupIdx, isFirst)
      : wrapBlock(entry.html, entry.kind, groupIdx, isFirst);
    html += entry.prefix + wrapped + entry.suffix;
  }

  return { html, changeCount: groupIdx + 1, segments };
}

function scopeRemovedFootnoteIds(html: string, groupIdx: number): string {
  return html
    .replace(/\bid="(fn(?:ref)?[^"]*)"/g, `id="rev-del-${groupIdx}-$1"`)
    .replace(/\bhref="#(fn(?:ref)?[^"]*)"/g, `href="#rev-del-${groupIdx}-$1"`);
}

function wrapBlock(
  html: string,
  kind: 'removed' | 'added',
  groupIdx: number,
  isFirst: boolean,
): string {
  const cls = kind === 'removed' ? 'rev-block rev-del' : 'rev-block rev-add';
  const id = isFirst ? ` id="rev-seg-${groupIdx}"` : '';
  const body = kind === 'removed' ? scopeRemovedFootnoteIds(html, groupIdx) : html;
  return `<div class="${cls}"${id} data-rev-seg="${groupIdx}">${body}</div>`;
}

function annotateListItem(
  html: string,
  kind: 'removed' | 'added',
  groupIdx: number,
  isFirst: boolean,
): string {
  const revClass = kind === 'removed' ? 'rev-block rev-del' : 'rev-block rev-add';
  const body = kind === 'removed' ? scopeRemovedFootnoteIds(html, groupIdx) : html;
  return body.replace(/<li\b([^>]*)>/, (_m, attrs: string) => {
    const classMatch = /\sclass="([^"]*)"/.exec(attrs);
    let nextAttrs = attrs;
    if (classMatch) {
      nextAttrs = nextAttrs.replace(classMatch[0], ` class="${classMatch[1]} ${revClass}"`);
    } else {
      nextAttrs += ` class="${revClass}"`;
    }
    const id = isFirst ? ` id="rev-seg-${groupIdx}"` : '';
    return `<li${nextAttrs}${id} data-rev-seg="${groupIdx}">`;
  });
}
