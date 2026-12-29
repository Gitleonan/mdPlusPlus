import { parseMarkdownWithMeta } from './render';
import { md } from './plugins';
import { collectToc } from './toc';

export type BlockKind = 'table' | 'heading' | 'paragraph' | 'list' | 'source';
export interface EditableBlock {
  start: number; // zero-based inclusive source line
  end: number; // exclusive
  kind: BlockKind;
  source: string;
}

/** Use the same full-document parse as preview, never infer blocks from HTML or regex alone. */
export function buildBlockPreview(source: string) {
  const parsed = parseMarkdownWithMeta(source);
  const lines = source.split('\n');
  const blocks: EditableBlock[] = [];
  const seen = new Set<string>();
  for (const token of parsed.tokens) {
    // A top-level list is editable per item; nested structures stay together with their parent.
    if ((token.level !== 0 && !(token.level === 1 && token.type === 'list_item_open')) || !token.map || !token.block || token.nesting < 0) continue;
    const [a, b] = token.map;
    const start = a + parsed.bodyStartLine, end = b + parsed.bodyStartLine;
    if (start < 0 || end <= start || end > lines.length) continue;
    const raw = lines.slice(start, end).join('\n');
    const kind: BlockKind | undefined = ({
      table_open: 'table', heading_open: 'heading', paragraph_open: 'paragraph',
      list_item_open: 'list', fence: 'source',
      code_block: 'source', blockquote_open: 'source',
    } as Record<string, BlockKind>)[token.type];
    if (!kind) continue;
    // Renderers for fences/custom containers may not emit the normal attributes.
    // Such blocks always remain accessible via the original full-source editor.
    const key = start + ':' + end;
    if (seen.has(key)) continue;
    seen.add(key);
    blocks.push({ start, end, source: raw, kind });
  }
  return {
    html: parsed.frontMatterCard + parsed.restorePipes(md.renderer.render(parsed.tokens, md.options, parsed.env)),
    blocks,
    toc: collectToc(parsed.tokens),
  };
}

/** Only modify the selected range. Surrounding source and newline placement are untouched. */
export function replaceBlock(source: string, block: EditableBlock, replacement: string): string {
  const lines = source.split('\n');
  if (lines.slice(block.start, block.end).join('\n') !== block.source) return source;
  return [...lines.slice(0, block.start), ...replacement.split('\n'), ...lines.slice(block.end)].join('\n');
}

export type Alignment = 'left' | 'center' | 'right' | 'none';
export interface EditableTable {
  cells: string[][];
  alignments: Alignment[];
  original: string;
  /** Raw lines kept for unchanged rows and separators. */
  rawLines: string[];
  originalCells: string[][];
  structural: boolean;
}

/** A pipe is a delimiter only when unescaped and outside a complete code span. */
function pipePositions(line: string): number[] {
  const codeRanges = Array.from(line.matchAll(/(`+)([^\n]*?)\1/g), m => [m.index!, m.index! + m[0].length]);
  const result: number[] = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '|') continue;
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) backslashes++;
    if (backslashes % 2 || codeRanges.some(([a,b]) => i > a && i < b)) continue;
    result.push(i);
  }
  return result;
}

function splitRow(line: string): string[] | null {
  const pipes = pipePositions(line);
  if (!pipes.length) return null;
  const first = line.search(/\S/), last = line.trimEnd().length - 1;
  const begin = pipes[0] === first ? pipes.shift()! + 1 : 0;
  const end = pipes[pipes.length - 1] === last ? pipes.pop()! : line.length;
  if (end < begin) return null;
  const parts: string[] = [];
  let cursor = begin;
  for (const pipe of pipes) {
    parts.push(line.slice(cursor, pipe).trim());
    cursor = pipe + 1;
  }
  parts.push(line.slice(cursor, end).trim());
  return parts;
}

/** Conservative fallback for lossy/ambiguous tables (extra columns, missing separators). */
export function parseEditableTable(source: string): EditableTable | null {
  const rawLines = source.split('\n');
  if (rawLines.length < 2 || rawLines.some(line => /^\s{4}|^\t/.test(line))) return null;
  const header = splitRow(rawLines[0]), delim = splitRow(rawLines[1]);
  if (!header?.length || !delim || delim.length !== header.length) return null;
  if (delim.some(cell => !/^:?-+:?$/.test(cell))) return null;
  const cells = [header];
  for (const line of rawLines.slice(2)) {
    const row = splitRow(line);
    if (!row || row.length > header.length) return null;
    cells.push([...row, ...Array(header.length - row.length).fill('')]);
  }
  const alignments: Alignment[] = delim.map(cell =>
    cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : cell.startsWith(':') ? 'left' : 'none');
  return { cells, alignments, original: source, rawLines, originalCells: cells.map(row => [...row]), structural: false };
}

/** Pipes typed into a cell must never become new columns. Keep existing escape sequences. */
function escapeCell(value: string): string {
  const singleLine = value.replace(/[\r\n]+/g, ' ').trim();
  const positions = new Set(pipePositions(singleLine));
  return singleLine.split('').map((ch, index) => positions.has(index) ? '\\|' : ch).join('');
}
function formatRow(row: string[]) {
  return '| ' + row.map(escapeCell).join(' | ') + ' |';
}
const delimiter: Record<Alignment, string> = { left: ':---', right: '---:', center: ':---:', none: '---' };

export function serializeTable(table: EditableTable): string {
  const { cells, alignments, rawLines, originalCells, structural } = table;
  const unchanged = (row: string[], i: number) => !structural && originalCells[i]?.length === row.length &&
    row.every((cell, col) => cell === originalCells[i][col]);
  const rows = cells.map((row, i) => unchanged(row, i) ? rawLines[i === 0 ? 0 : i + 1] : formatRow(row));
  rows.splice(1, 0, structural ? formatRow(alignments.map(a => delimiter[a])) : rawLines[1]);
  return rows.join('\n');
}
