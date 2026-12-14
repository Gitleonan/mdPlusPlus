import type { ResolvedAnnotation } from '../../types';

/** 折成单行：换行用字面量 \n 表示，连续空白压成一个空格，便于 AI 紧凑阅读 */
function compactText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\n+/g, '\\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/**
 * 把待处理批注导出为「给 AI 的一段话」。
 * 只导出 open 且未失效（orphaned）的批注，按文档行号升序；
 * 每条批注压成一行（原文里的换行写成 \n），减少无意义的换行与缩进。
 */
export function buildAnnotationPrompt(filePath: string, annotations: ResolvedAnnotation[]): string {
  const items = annotations
    .filter((item) => item.annotation.status === 'open' && item.anchorState !== 'orphaned')
    .sort((a, b) => {
      const aPos = a.sourceStart ?? Number.MAX_SAFE_INTEGER;
      const bPos = b.sourceStart ?? Number.MAX_SAFE_INTEGER;
      if (aPos !== bPos) return aPos - bPos;
      return a.startLine - b.startLine;
    });

  if (items.length === 0) return '';

  const lines: string[] = [
    `请按以下 ${items.length} 条批注修改文件 \`${filePath}\`，只改批注涉及位置，其余内容与格式保持不变：`,
  ];

  items.forEach((item, index) => {
    const range = item.endLine > item.startLine
      ? `L${item.startLine}-${item.endLine}`
      : `L${item.startLine}`;
    lines.push(
      `#${index + 1} ${range} 「${compactText(item.annotation.anchor.quote)}」→ ${compactText(item.annotation.comment)}`,
    );
  });

  return `${lines.join('\n')}\n`;
}
