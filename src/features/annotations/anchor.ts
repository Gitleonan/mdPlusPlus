import type {
  Annotation,
  AnnotationAnchor,
  AnchorState,
  ResolvedAnnotation,
  RevisionHunk,
} from '../../types';

export interface AnchorResolution {
  state: AnchorState;
  sourceStart: number | null;
  sourceEnd: number | null;
  startLine: number;
  endLine: number;
}

/** 上下文窗口：批注锚点保存的前后文字符上限 */
export const CONTEXT_CHARS = 32;

export function normalizeQuote(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** 截取选区前后文（预览选区反查时用） */
export function contextAround(source: string, start: number, end: number): { prefix: string; suffix: string } {
  return {
    prefix: source.slice(Math.max(0, start - CONTEXT_CHARS), start),
    suffix: source.slice(end, end + CONTEXT_CHARS),
  };
}

function computeLineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function lineFromStarts(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function endLineFromOffsets(starts: number[], start: number, end: number): number {
  return lineFromStarts(starts, Math.max(start, end - 1));
}

function commonPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a[i] === b[i]) i++;
  return i;
}

function commonSuffixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a[a.length - 1 - i] === b[b.length - 1 - i]) i++;
  return i;
}

function findAll(haystack: string, needle: string): number[] {
  const hits: number[] = [];
  let index = haystack.indexOf(needle);
  // ponytail: 最多收集 500 个候选；确定性文本里更多命中也没有区分价值
  while (index !== -1 && hits.length < 500) {
    hits.push(index);
    index = haystack.indexOf(needle, index + 1);
  }
  return hits;
}

/** L2：多命中时按前后文重合度 + 距原行号距离打分 */
function pickBestHit(source: string, starts: number[], hits: number[], quoteLength: number, anchor: AnnotationAnchor): number {
  let best = hits[0];
  let bestScore = -Infinity;
  for (const hit of hits) {
    const before = source.slice(Math.max(0, hit - 64), hit);
    const after = source.slice(hit + quoteLength, hit + quoteLength + 64);
    const prefixScore = commonSuffixLength(before, anchor.prefix);
    const suffixScore = commonPrefixLength(after, anchor.suffix);
    const distance = Math.abs(lineFromStarts(starts, hit) - anchor.startLine);
    const score = prefixScore + suffixScore - Math.min(20, distance);
    if (score > bestScore) {
      bestScore = score;
      best = hit;
    }
  }
  return best;
}

function splitLines(source: string, starts: number[]): string[] {
  const lines: string[] = [];
  for (let i = 0; i < starts.length; i++) {
    const lineEnd = i + 1 < starts.length ? starts[i + 1] - 1 : source.length;
    lines.push(source.slice(starts[i], lineEnd));
  }
  return lines;
}

/** 折叠空白与 Markdown 内联符号，L3 容错比较用 */
function normalizeLoose(text: string): string {
  return text.replace(/[`*_~]/g, '').replace(/\s+/g, ' ').trim();
}

interface LineMatch {
  startOffset: number;
  endOffset: number;
}

/** L3a：±30 行内按整行窗口做空白/Markdown 符号不敏感匹配 */
function fuzzyLineMatch(source: string, starts: number[], lines: string[], anchor: AnnotationAnchor, quote: string): LineMatch | null {
  const quoteLineCount = quote.split('\n').length;
  const wanted = normalizeLoose(quote);
  if (!wanted) return null;
  const firstLine = Math.max(1, anchor.startLine - 30);
  const lastCandidate = Math.min(lines.length - quoteLineCount + 1, anchor.endLine + 30);
  let best: { distance: number; match: LineMatch } | null = null;

  for (let line = firstLine; line <= lastCandidate; line++) {
    const candidate = lines.slice(line - 1, line - 1 + quoteLineCount).join('\n');
    if (normalizeLoose(candidate) !== wanted) continue;
    const startOffset = starts[line - 1];
    const endLineIndex = line - 1 + quoteLineCount - 1;
    const endOffset = endLineIndex + 1 < starts.length ? starts[endLineIndex + 1] - 1 : source.length;
    const distance = Math.abs(line - anchor.startLine);
    if (!best || distance < best.distance) {
      best = { distance, match: { startOffset, endOffset } };
    }
  }
  return best?.match ?? null;
}

/** L3b：±50 行内最长公共子串重合率 ≥ 0.75 */
function similarityMatch(source: string, starts: number[], lines: string[], anchor: AnnotationAnchor, quote: string): LineMatch | null {
  const windowStartLine = Math.max(1, anchor.startLine - 50);
  const windowEndLine = Math.min(lines.length, anchor.endLine + 50);
  const startOffset = starts[windowStartLine - 1];
  const endOffset = windowEndLine < starts.length ? starts[windowEndLine] - 1 : source.length;
  const windowText = source.slice(startOffset, endOffset);
  if (!quote.length || !windowText.length) return null;
  // ponytail: O(n·m) 动态规划，窗口 ±50 行足够小；超长选区直接放弃避免卡顿
  if (windowText.length * quote.length > 8_000_000) return null;

  const dp = new Uint16Array(quote.length + 1);
  let bestLength = 0;
  let bestEnd = 0;
  for (let i = 0; i < windowText.length; i++) {
    for (let j = quote.length; j >= 1; j--) {
      if (windowText.charCodeAt(i) === quote.charCodeAt(j - 1)) {
        dp[j] = dp[j - 1] + 1;
        if (dp[j] > bestLength) {
          bestLength = dp[j];
          bestEnd = i;
        }
      } else {
        dp[j] = 0;
      }
    }
  }
  if (bestLength / quote.length < 0.75) return null;
  return {
    startOffset: startOffset + bestEnd - bestLength + 1,
    endOffset: startOffset + bestEnd + 1,
  };
}

/**
 * 三级降级锚点重定位。
 * L1 精确偏移 → L2 上下文消歧搜索 → L3 模糊匹配 → L4 失效（orphaned）。
 */
export function resolveAnchor(source: string, anchor: AnnotationAnchor): AnchorResolution {
  const quote = normalizeQuote(anchor.quote);
  const starts = computeLineStarts(source);

  if (quote.length > 0) {
    // L1：源码偏移仍精确命中
    if (
      anchor.sourceStart != null
      && anchor.sourceEnd != null
      && anchor.sourceStart >= 0
      && anchor.sourceEnd <= source.length
      && source.slice(anchor.sourceStart, anchor.sourceEnd) === quote
    ) {
      return {
        state: 'anchored',
        sourceStart: anchor.sourceStart,
        sourceEnd: anchor.sourceEnd,
        startLine: lineFromStarts(starts, anchor.sourceStart),
        endLine: endLineFromOffsets(starts, anchor.sourceStart, anchor.sourceEnd),
      };
    }

    // L2：全文搜索，按前后文与行距消歧
    const hits = findAll(source, quote);
    if (hits.length > 0) {
      const hit = pickBestHit(source, starts, hits, quote.length, anchor);
      return {
        state: 'anchored',
        sourceStart: hit,
        sourceEnd: hit + quote.length,
        startLine: lineFromStarts(starts, hit),
        endLine: endLineFromOffsets(starts, hit, hit + quote.length),
      };
    }

    const lines = splitLines(source, starts);

    // L3a：±30 行内忽略空白与内联符号的整行窗口匹配
    const fuzzy = fuzzyLineMatch(source, starts, lines, anchor, quote);
    if (fuzzy) {
      return {
        state: 'fuzzy',
        sourceStart: fuzzy.startOffset,
        sourceEnd: fuzzy.endOffset,
        startLine: lineFromStarts(starts, fuzzy.startOffset),
        endLine: endLineFromOffsets(starts, fuzzy.startOffset, fuzzy.endOffset),
      };
    }

    // L3b：±50 行内最长公共子串重合率 ≥ 0.75
    const similar = similarityMatch(source, starts, lines, anchor, quote);
    if (similar) {
      return {
        state: 'fuzzy',
        sourceStart: similar.startOffset,
        sourceEnd: similar.endOffset,
        startLine: lineFromStarts(starts, similar.startOffset),
        endLine: endLineFromOffsets(starts, similar.startOffset, similar.endOffset),
      };
    }
  }

  // L4：锚点失效，保留原行号供「跳至原行号附近 / 去核对」
  return {
    state: 'orphaned',
    sourceStart: null,
    sourceEnd: null,
    startLine: anchor.startLine,
    endLine: anchor.endLine,
  };
}

interface HunkGroupRange {
  index: number;
  newStart: number;
  newEnd: number;
}

/** 变更组在「新文件」中的行区间，用于把失效批注关联到 diff 块 */
export function hunkGroupRanges(hunks: RevisionHunk[]): HunkGroupRange[] {
  const groups: HunkGroupRange[] = [];
  let cursor = 1;
  let current: HunkGroupRange | null = null;

  for (const hunk of hunks) {
    if (hunk.type === 'unchanged') {
      if (current) {
        groups.push(current);
        current = null;
      }
      if (hunk.newLineNo != null) cursor = hunk.newLineNo + 1;
      continue;
    }
    if (!current) current = { index: groups.length, newStart: cursor, newEnd: cursor };
    if (hunk.type === 'added' && hunk.newLineNo != null) {
      current.newStart = Math.min(current.newStart, hunk.newLineNo);
      current.newEnd = Math.max(current.newEnd, hunk.newLineNo);
      cursor = hunk.newLineNo + 1;
    }
  }
  if (current) groups.push(current);
  return groups;
}

/**
 * 批量解析批注：重定位 + 按文档位置排序 + 1-based 展示序号，
 * 传入修订 hunks 时给重叠的批注标注 linkedRevSegment。
 */
export function resolveAnnotations(
  items: Annotation[],
  source: string,
  hunks?: RevisionHunk[],
): ResolvedAnnotation[] {
  const ranges = hunks ? hunkGroupRanges(hunks) : [];

  const resolved = items.map((annotation) => {
    const resolution = resolveAnchor(source, annotation.anchor);
    const linked = ranges.find(
      (range) => resolution.startLine <= range.newEnd && resolution.endLine >= range.newStart,
    );
    return {
      annotation,
      index: 0,
      anchorState: resolution.state,
      sourceStart: resolution.sourceStart,
      sourceEnd: resolution.sourceEnd,
      startLine: resolution.startLine,
      endLine: resolution.endLine,
      ...(linked ? { linkedRevSegment: linked.index } : {}),
    };
  });

  resolved.sort((a, b) => {
    const aPos = a.sourceStart ?? Number.MAX_SAFE_INTEGER;
    const bPos = b.sourceStart ?? Number.MAX_SAFE_INTEGER;
    if (aPos !== bPos) return aPos - bPos;
    if (a.startLine !== b.startLine) return a.startLine - b.startLine;
    return a.annotation.createdAt - b.annotation.createdAt;
  });

  resolved.forEach((item, i) => {
    item.index = i + 1;
  });
  return resolved;
}

/** 行号区间 → LF 源码偏移（预览反查命中时回填 sourceStart/End） */
export function lineRangeOffsets(source: string, startLine: number, endLine: number): { start: number; end: number } {
  const starts = computeLineStarts(source);
  const startIndex = Math.min(Math.max(startLine - 1, 0), starts.length - 1);
  const endIndex = Math.min(Math.max(endLine - 1, 0), starts.length - 1);
  const start = starts[startIndex];
  const end = endIndex + 1 < starts.length ? starts[endIndex + 1] - 1 : source.length;
  return { start, end: Math.max(start, end) };
}

/** 行号（1-based） */
export function lineNumberAt(source: string, offset: number): number {
  return lineFromStarts(computeLineStarts(source), Math.max(0, Math.min(offset, source.length)));
}
