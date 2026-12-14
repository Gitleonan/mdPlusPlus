const DELIMITER = /^---[ \t]*\r?$/;
/** 一行 YAML 键值对：`key:` 或 `key: value` */
const KEY_VALUE = /^([^\s:#][^:]*?):(?:[ \t]+(.*))?$/;

export interface FrontMatter {
  /** YAML 原文（不含首尾分隔线），保留换行与缩进 */
  raw: string;
  /** 去掉 frontmatter 后的正文 */
  body: string;
  /**
   * 正文在规范化源码中的 0-based 起始行号。
   * 等于开头空行 + 开分隔线 + YAML + 闭分隔线所消耗的行数。
   */
  bodyStartLine: number;
}

/**
 * 识别文档开头的 YAML frontmatter。
 *
 * 判定规则：
 * - 开头是 `---` 单独一行（允许前置 BOM 与空行，编辑器里常见）
 * - 找到下一个单独成行的 `---` 作为闭合；没有闭合就不算
 * - 两个分隔线之间**必须至少有一行 `key:`**，否则当普通分割线处理。
 *   这条判据比「首行后不能有空行」可靠：普通文档里的
 *   `---` 空行 `# 标题` `---` 不含键值对，不会被误判；
 *   而真实 frontmatter 即使写成 `---` 空行 `name: x` `---` 也能识别。
 * - 统一按 `\n` 处理，CRLF 输入不影响判定
 *
 * 没有 frontmatter 时返回 null，调用方按普通 Markdown 处理。
 */
export function parseFrontMatter(source: string): FrontMatter | null {
  // 统一换行，避免 CRLF 下闭合校验与分隔线判定各自出现分叉
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

  // 允许开头有空行：编辑器保存的文件偶尔会带一个前导换行
  const opener = /^(?:[ \t]*\n)*---[ \t]*\n/.exec(text);
  if (!opener) return null;

  const rest = text.slice(opener[0].length);
  const lines = rest.split('\n');

  for (let i = 0; i < lines.length; i++) {
    if (!DELIMITER.test(lines[i])) continue;

    const block = lines.slice(0, i);
    // 必须有键值对才认定为 frontmatter；纯分割线/纯文本保持原样
    if (!block.some((line) => KEY_VALUE.test(stripComment(line).trim()))) return null;

    const openerLines = (opener[0].match(/\n/g) ?? []).length;
    return {
      raw: block.join('\n').replace(/^\n+/, '').replace(/\n+$/, ''),
      body: lines.slice(i + 1).join('\n'),
      // 前置空行 + 开分隔线 + 块内行 + 闭合分隔线，之后的正文行号从此偏移
      bodyStartLine: openerLines + i + 1,
    };
  }

  return null;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;',
  );
}

export type FrontMatterValue =
  | { kind: 'text'; value: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'map'; entries: Array<{ key: string; value: FrontMatterValue }> }
  | { kind: 'empty' };

export interface FrontMatterEntry {
  key: string;
  value: FrontMatterValue;
}

/** 去掉 YAML 里不成对出现的引号；引号内的 `#` 不当注释 */
function unquote(raw: string): string {
  const text = raw.trim();
  if (text.length >= 2 && /^(['"]).*\1$/.test(text)) return text.slice(1, -1);
  return text;
}

/** 去掉行尾注释（引号内的 `#` 与没有前置空白的 `#` 保留） */
function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/**
 * 解析 frontmatter 的 YAML。
 *
 * 只覆盖属性面板需要的子集：`key: value`、缩进数组 `- item`、一层嵌套映射，
 * 以及 `|` / `>` 块字符串。解析失败不影响正文，调用方降级为原文展示。
 */
export function parseFrontMatterEntries(raw: string): FrontMatterEntry[] {
  const lines = raw.split('\n');
  const entries: FrontMatterEntry[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = stripComment(line).trim();
    if (!trimmed) { i++; continue; }

    const match = KEY_VALUE.exec(trimmed);
    if (!match) { i++; continue; }

    const key = match[1].trim();
    const inlineValue = (match[2] ?? '').trim();
    const baseIndent = indentOf(line);

    // 块字符串：| 保留换行，> 折叠成空格
    if (inlineValue === '|' || inlineValue === '>') {
      const blockLines: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j];
        if (next.trim() && indentOf(next) <= baseIndent) break;
        blockLines.push(next.slice(Math.min(indentOf(next), baseIndent + 2)));
        j++;
      }
      while (blockLines.length && !blockLines[blockLines.length - 1].trim()) blockLines.pop();
      const value = inlineValue === '|'
        ? blockLines.join('\n')
        : blockLines.map((l) => l.trim()).filter(Boolean).join(' ');
      entries.push({ key, value: { kind: 'text', value } });
      i = j;
      continue;
    }

    if (inlineValue) {
      entries.push({ key, value: { kind: 'text', value: unquote(inlineValue) } });
      i++;
      continue;
    }

    // 无内联值：向后收集缩进更深的行，判断是数组还是嵌套映射
    const children: string[] = [];
    let j = i + 1;
    while (j < lines.length) {
      const next = lines[j];
      if (!next.trim()) { j++; continue; }
      if (indentOf(next) <= baseIndent) break;
      children.push(next);
      j++;
    }

    const meaningful = children.filter((l) => stripComment(l).trim());
    if (meaningful.length === 0) {
      entries.push({ key, value: { kind: 'empty' } });
    } else if (meaningful.every((l) => /^\s*-(\s|$)/.test(l))) {
      // 数组：`- item` 或 `- key: value`（后者按一行文本收下）
      const items = meaningful.map((l) => {
        const item = l.replace(/^\s*-\s*/, '').trim();
        return unquote(item);
      }).filter((item) => item !== '');
      entries.push({ key, value: { kind: 'list', items } });
    } else {
      // 嵌套映射：递归解析更深一层
      const childIndent = Math.min(...meaningful.map(indentOf));
      const dedented = children
        .map((l) => (l.trim() ? l.slice(Math.min(indentOf(l), childIndent)) : l))
        .join('\n');
      entries.push({ key, value: { kind: 'map', entries: parseFrontMatterEntries(dedented) } });
    }
    i = j;
  }

  return entries;
}

function renderValue(value: FrontMatterValue): string {
  switch (value.kind) {
    case 'text':
      return escapeHtml(value.value);
    case 'list':
      return (
        '<ul class="md-props-list">'
        + value.items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')
        + '</ul>'
      );
    case 'map':
      return (
        '<div class="md-props-nested">'
        + value.entries.map((entry) => (
          `<div class="md-props-row">`
          + `<span class="md-props-key">${escapeHtml(entry.key)}</span>`
          + `<span class="md-props-value">${renderValue(entry.value)}</span>`
          + `</div>`
        )).join('')
        + '</div>'
      );
    case 'empty':
      return '<span class="md-props-empty">—</span>';
  }
}

/** 值的类型图标：文本 T、列表 •、映射 {} */
function typeIcon(value: FrontMatterValue): string {
  switch (value.kind) {
    case 'list':
      return '•';
    case 'map':
      return '{}';
    case 'empty':
      return '∅';
    default:
      return 'T';
  }
}

/**
 * 把 frontmatter 渲染成属性表（对齐 VS Code 的 Properties 视图）。
 *
 * 与传统 YAML 折叠块不同，这里把每个键值拆成一行：
 * 左侧类型图标 + 键名，右侧值。所有文本都转义，不经过 Markdown 解析。
 */
export function renderFrontMatterCard(raw: string): string {
  const entries = parseFrontMatterEntries(raw);

  // 解析不出任何键（例如纯注释）时退回原文展示，避免出现空面板
  if (entries.length === 0) {
    return (
      `<div class="md-props">`
      + `<div class="md-props-header"><span class="md-props-title">Properties</span></div>`
      + `<div class="md-props-body"><pre class="md-props-raw"><code>${escapeHtml(raw)}</code></pre></div>`
      + `</div>`
    );
  }

  const rows = entries.map((entry) => (
    `<div class="md-props-row">`
    + `<span class="md-props-key">`
    + `<span class="md-props-icon" aria-hidden="true">${typeIcon(entry.value)}</span>`
    + `${escapeHtml(entry.key)}`
    + `</span>`
    + `<span class="md-props-value">${renderValue(entry.value)}</span>`
    + `</div>`
  )).join('');

  return (
    `<div class="md-props">`
    + `<div class="md-props-header">`
    + `<span class="md-props-toggle" aria-hidden="true">☰</span>`
    + `<span class="md-props-title">Properties</span>`
    + `</div>`
    + `<div class="md-props-body">${rows}</div>`
    + `</div>`
  );
}
