import type MarkdownIt from 'markdown-it';

/**
 * 图片尺寸语法：`![](a.png =300x200)` / `![](a.png =300x)` / `![](a.png =x200)`
 *
 * 来自 Typora / Obsidian 的写法，Markdown 标准里没有，但在用户文档里很常见。
 *
 * markdown-it 解析 link destination 时遇到空格就停，所以 `=300x200` 根本进不了
 * image token。这里分两步：
 * 1. 解析前把 `![](src =WxH)` 改写成 `![](src "=WxH")`（借 title 暂存尺寸）
 * 2. 解析后从 image token 的 title 里取回尺寸，写成 width/height 属性并清掉 title
 *
 * 代码块与行内代码里的相同文本不会被改写。
 */

const FENCE_LINE = /^\s*(```|~~~)/;
const INLINE_CODE = /(`+)[\s\S]*?\1/g;
// 只匹配单行图片；src 里不能有空格（有空格本来就得用 <> 包起来）
const IMAGE_SIZE = /(!\[[^\]]*\]\()([^\s)"']+)[ \t]+=(\d*(?:x\d*)?)\)/g;
const SIZE_TITLE = /^=(\d*)(?:x(\d*))?$/;

/** 把带尺寸后缀的图片改写成 title 形式，跳过代码区域。 */
function encodeSizes(source: string): string {
  if (!source.includes('](')) return source;

  const lines = source.split('\n');
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    if (FENCE_LINE.test(lines[i])) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !lines[i].includes('=')) continue;

    // 行内代码先挖出来占位，避免其中的 `![](a.png =1x1)` 被改写
    const codeSpans: string[] = [];
    const guarded = lines[i].replace(INLINE_CODE, (span) => {
      codeSpans.push(span);
      return `\u0000${codeSpans.length - 1}\u0000`;
    });

    const rewritten = guarded.replace(IMAGE_SIZE, (_m, head: string, src: string, size: string) => {
      // `=` 后面必须真的有数字，否则保持原样
      if (!/\d/.test(size)) return _m;
      return `${head}${src} "=${size}")`;
    });

    lines[i] = rewritten.replace(/\u0000(\d+)\u0000/g, (_m, idx: string) => codeSpans[Number(idx)] ?? '');
  }

  return lines.join('\n');
}

/** 把 title 里暂存的尺寸还原成 width/height 属性。 */
export function setupImageSize(md: MarkdownIt): void {
  md.core.ruler.push('image-size', (state) => {
    for (const token of state.tokens) {
      if (token.type !== 'inline' || !token.children) continue;
      for (const child of token.children) {
        if (child.type !== 'image') continue;
        const title = child.attrGet('title');
        if (!title) continue;

        const match = SIZE_TITLE.exec(title);
        if (!match) continue;

        const [, width, height] = match;
        if (!width && !height) continue;

        // 尺寸已提取，title 只是临时载体，清掉避免输出空 title=""
        child.attrSet('title', '');
        child.attrs = child.attrs?.filter(([name]) => name !== 'title') ?? null;
        if (width) child.attrSet('width', width);
        if (height) child.attrSet('height', height);
      }
    }
  });
}

/** 解析前预处理：源码里改写尺寸写法。 */
export function preprocessImageSize(source: string): string {
  return encodeSizes(source);
}
