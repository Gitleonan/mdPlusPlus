/**
 * 对 Markdown 单行源码做轻量正则着色。
 * 用正则给标题/粗体/斜体/代码/链接/引用加 HTML 颜色标签。
 *
 * 独立成纯函数模块：编辑器组件与 scripts/bench 基准脚本共用，
 * 基准脚本无需加载 React / store 模块图。
 */
export function highlightMarkdownLine(line: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  if (line.length === 0) return '&#8203;';
  if (/^```/.test(line)) return `<span class="ed-fence">${esc(line)}</span>`;

  const headingMatch = line.match(/^(#{1,6}\s)(.*)/);
  if (headingMatch) return `<span class="ed-heading">${esc(headingMatch[1])}${esc(headingMatch[2])}</span>`;
  if (/^>\s?/.test(line)) return `<span class="ed-blockquote">${esc(line)}</span>`;

  const listMatch = line.match(/^(\s*[-*+]\s|\s*\d+\.\s)/);
  if (listMatch) return `<span class="ed-list-marker">${esc(listMatch[0])}</span>${esc(line.slice(listMatch[0].length))}`;
  if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return `<span class="ed-hr">${esc(line)}</span>`;

  if (!/[`!\[\]*_~]/.test(line)) return esc(line);

  let result = esc(line);
  // 内联代码（单反引号）
  result = result.replace(/`([^`]+)`/g, '<span class="ed-inline-code">`$1`</span>');
  // 图片 + 链接（支持含嵌套括号的 URL，如 wiki 链接）
  result = result.replace(/!\[([^\]]*)\]\(([^()]*(?:\([^()]*\)[^()]*?)*)\)/g, '<span class="ed-image">![$1]($2)</span>');
  result = result.replace(/\[([^\]]+)\]\(([^()]*(?:\([^()]*\)[^()]*?)*)\)/g, '<span class="ed-link">[$1]($2)</span>');
  // 粗体
  result = result.replace(/(\*\*|__)(.+?)\1/g, '<span class="ed-bold">$1$2$1</span>');
  // 斜体：lookahead/lookbehind 防止跨越粗体标记，[^<>()]+ 防止跨越 HTML 标签和 URL 括号
  result = result.replace(/(?<!\*)\*(?!\*)([^<>()]+)(?<!\*)\*(?!\*)/g, '<span class="ed-italic">*$1*</span>');
  result = result.replace(/(?<!_)_(?!_)([^<>()]+)(?<!_)_(?!_)/g, '<span class="ed-italic">_$1_</span>');
  // 删除线
  result = result.replace(/~~(.+?)~~/g, '<span class="ed-strikethrough">~~$1~~</span>');
  return result;
}
