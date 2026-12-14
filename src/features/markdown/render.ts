import type Token from 'markdown-it/lib/token.mjs';
import { md } from './plugins';
import { collectToc } from './toc';
import { parseFrontMatter, renderFrontMatterCard } from './frontmatter';
import { preprocessImageSize } from './image-size';
import type { TocItem } from '../../types';

const FENCE = /^\s*(```|~~~)/;
const DETAILS_OPEN = /^\s*<details(?:\s[^>]*)?>\s*$/i;
const DETAILS_CLOSE = /^\s*<\/details\s*>\s*$/i;
const SUMMARY_LINE = /^\s*<summary(?:\s[^>]*)?>(.*?)<\/summary\s*>\s*$/i;
const DETAILS_INLINE =
  /^\s*<details(?:\s[^>]*)?>\s*<summary(?:\s[^>]*)?>(.*?)<\/summary\s*>\s*$/i;

/**
 * 原生 <details><summary>…</summary></details> 转为已有的 ::: details 容器：
 * 内部内容继续按 Markdown 解析。代码块里的标签原样保留。
 * ponytail: 只认块级写法与 <details><summary>…</summary> 同一行，其余原样转义。
 */
const TABLE_LINE = /^\s*\|/;
/** 无前导竖线的 GFM 表格行：至少含一个 `|`，且不是普通段落里的随手一竖。 */
const LOOSE_TABLE_LINE = /\|/;
const TABLE_DELIMITER = /^\s*\|?[\s:-]*-[\s:|-]*\|[\s:|-]*$/;
const CODE_SPAN = /(`+)([\s\S]*?)\1/g;
// 表格单元格内代码里的 `|` 用私用区字符占位，渲染后再换回 `|`。
// 必须是单个非空字符：空串会让 split/join 失去配对关系，把输出拆成单个字符。
const PIPE = '\uE000';

/**
 * 表格单元格里的行内代码含 `|` 时（如 `MTR:锭号|B:批次号`），
 * markdown-it 会把它当单元格分隔符。先把代码内的 `|` 换成占位符，渲染后再还原。
 *
 * GFM 表格允许不写前导竖线（`a | b` / `--|--`），所以不能只看行首有没有 `|`。
 * 这里先扫出真正的表格行区间（表头行 + 分隔行 + 连续的含竖线行），
 * 只在这些行里做保护，避免误伤正文里的普通反引号。
 */
function protectTablePipes(source: string): string {
  if (!source.includes('|')) return source;

  const lines = source.split('\n');
  const tableRows = new Set<number>();

  for (let i = 0; i < lines.length - 1; i++) {
    // 表头行的下一行必须是分隔行，才认定为表格
    if (!LOOSE_TABLE_LINE.test(lines[i]) || !TABLE_DELIMITER.test(lines[i + 1])) continue;
    tableRows.add(i);
    tableRows.add(i + 1);
    // 表格数据行：紧随其后、含竖线的行
    for (let j = i + 2; j < lines.length; j++) {
      if (!LOOSE_TABLE_LINE.test(lines[j])) break;
      tableRows.add(j);
    }
    i += 1;
  }

  if (tableRows.size === 0) return source;

  return lines
    .map((line, index) =>
      TABLE_LINE.test(line) || tableRows.has(index)
        ? line.replace(CODE_SPAN, (_, ticks: string, body: string) =>
            ticks + body.replace(/\|/g, PIPE) + ticks,
          )
        : line,
    )
    .join('\n');
}

function normalizeDetails(source: string): string {
  if (!/<details/i.test(source)) return source;

  const lines = source.split('\n');
  const out: string[] = [];
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }

    const inline = line.match(DETAILS_INLINE);
    if (inline) {
      out.push(`::: details ${inline[1].trim()}`);
      continue;
    }
    if (DETAILS_CLOSE.test(line)) {
      out.push(':::');
      continue;
    }
    if (DETAILS_OPEN.test(line)) {
      const summary = (lines[i + 1] ?? '').match(SUMMARY_LINE);
      if (summary) {
        // 折叠两行 <details>+<summary> 时补一行空串，保证与原文 1:1 行数，避免修订行号漂移。
        out.push(`::: details ${summary[1].trim()}`);
        out.push('');
        i++;
      } else {
        out.push('::: details Details');
      }
      continue;
    }
    out.push(line);
  }

  return out.join('\n');
}

/**
 * 将 markdown 源文本渲染为 HTML。
 *
 * 注意：此函数输出不含 shiki 代码高亮与 mermaid SVG，
 * 二者在渲染后处理阶段（highlight.ts / mermaid.ts）单独执行。
 * 代码块保留为 <pre><code class="language-xxx">，等待 shiki 替换。
 *
 * 已支持的扩展语法：
 * - YAML Frontmatter: 文档开头 --- 包裹的元数据，渲染为属性表面板
 * - GitHub Alerts: > [!NOTE] / [!TIP] / [!IMPORTANT] / [!WARNING] / [!CAUTION]
 * - 容器: ::: note / info / tip / warning / caution / details
 * - 标签页: ::: tabs + @tab
 * - 代码组: ::: code-group
 * - 代码块标题: ```js title="file.js"
 * - 上标/下标: H~2~O / 19^th^
 * - Emoji 短码: :smile: :heart:
 * - 缩写: *[HTML]: Hyper Text Markup Language
 */
export interface ParsedMarkdownMeta {
  frontMatterCard: string;
  /** 1-based 最后一个 frontmatter 行；没有 frontmatter 时为 0 */
  frontMatterEndLine: number;
  /** 正文在源码中的 0-based 起始行 */
  bodyStartLine: number;
  tokens: Token[];
  env: Record<string, unknown>;
  restorePipes: (html: string) => string;
}

/**
 * 解析完整文档：剥离 frontmatter、保护表格竖线，并返回 token / env 供修订对齐复用。
 */
export function parseMarkdownWithMeta(source: string): ParsedMarkdownMeta {
  const frontMatter = parseFrontMatter(source);
  const frontMatterCard = frontMatter ? renderFrontMatterCard(frontMatter.raw) : '';
  const body = frontMatter ? frontMatter.body : source;
  const bodyStartLine = frontMatter ? frontMatter.bodyStartLine : 0;
  // injectSourceLines 依赖该 env 把 token 行号还原成源码行号，否则带 frontmatter 的文档批注会整体错行
  const env: Record<string, unknown> = { frontmatterLines: bodyStartLine };
  const tokens = md.parse(prepareSource(body), env);
  return {
    frontMatterCard,
    frontMatterEndLine: frontMatter ? bodyStartLine : 0,
    bodyStartLine,
    tokens,
    env,
    restorePipes: (html) => html.split(PIPE).join('|'),
  };
}

export function renderMarkdown(source: string): string {
  return renderMarkdownDocument(source).html;
}

export interface RenderedMarkdown {
  html: string;
  toc: TocItem[];
}

/**
 * 一次 parse 同时产出 HTML 与 TOC。
 *
 * markdown-it 的 render 与 parse 都会跑完整解析。普通文档里这点开销不大，
 * 但打开/保存/外部变更三条路径都会调用，合并后能省掉一遍完整解析。
 */
export function renderMarkdownDocument(source: string): RenderedMarkdown {
  const parsed = parseMarkdownWithMeta(source);
  return {
    html: parsed.frontMatterCard + parsed.restorePipes(
      md.renderer.render(parsed.tokens, md.options, parsed.env),
    ),
    toc: collectToc(parsed.tokens),
  };
}

/**
 * 进入 markdown-it 之前的统一预处理。
 *
 * 顺序有讲究：图片尺寸要先改写（它依赖原始单行文本），
 * 再跑表格竖线保护与 details 归一化，最后交给解析器。
 */
function prepareSource(source: string): string {
  return protectTablePipes(normalizeDetails(preprocessImageSize(source)));
}
