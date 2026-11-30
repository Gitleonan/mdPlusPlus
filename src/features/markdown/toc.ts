import { md } from './plugins';
import type { TocItem } from '../../types';
import { slugifyHeading } from './slug';
import { parseFrontMatter } from './frontmatter';
import type Token from 'markdown-it/lib/token.mjs';

/**
 * 从 inline token 的 children 里还原标题的纯文本。
 *
 * 不能用 token.content：它是原始 Markdown（`Hello **world**`），
 * 而标题实际渲染成 `Hello <strong>world</strong>`。
 * 侧边栏直接显示 item.text，必须给出去掉标记后的文字。
 */
function inlineText(inline: Token | undefined): string {
  if (!inline) return '';
  if (!inline.children?.length) return inline.content;

  let text = '';
  for (const child of inline.children) {
    if (child.type === 'text' || child.type === 'code_inline') {
      text += child.content;
    } else if (child.type === 'softbreak' || child.type === 'hardbreak') {
      text += ' ';
    } else if (child.type === 'image') {
      // 图片标题用 alt，和浏览器渲染 heading 时的可读文本一致
      text += child.content;
    } else if (child.type === 'emoji') {
      text += child.content;
    }
  }
  return text.trim();
}

/** 从已解析的 token 流收集 heading，返回扁平 TOC */
export function collectToc(tokens: Token[]): TocItem[] {
  const items: TocItem[] = [];
  const seen = new Map<string, number>();

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'heading_open') continue;
    const level = Number(t.tag.slice(1)) as TocItem['level'];
    // 下一个 inline token 是标题内容
    const text = inlineText(tokens[i + 1]);
    const id = slugifyHeading(text, seen);
    items.push({ id, level, text });
  }
  return items;
}

/**
 * 在 markdown-it 解析时收集 heading token，返回扁平 TOC。
 * frontmatter 先剥离，否则 YAML 行会被当成标题混进目录。
 */
export function extractToc(source: string): TocItem[] {
  const body = parseFrontMatter(source)?.body ?? source;
  return collectToc(md.parse(body, {}));
}
