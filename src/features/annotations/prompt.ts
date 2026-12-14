import type { ResolvedAnnotation } from '../../types';

/**
 * 把待处理批注导出为「给 AI 的一段话」。
 * 只导出 open 且未失效（orphaned）的批注，按文档行号升序；
 * 多行原文逐行加 `> ` 前缀，AI 可直接定位并修改原文件。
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
    `请根据以下 ${items.length} 条批注修改文件 \`${filePath}\`（仅修改批注涉及位置，保持其余内容与格式不变）：`,
    '',
  ];

  items.forEach((item, index) => {
    const range = item.endLine > item.startLine
      ? `第 ${item.startLine}-${item.endLine} 行`
      : `第 ${item.startLine} 行`;
    const quoteLines = item.annotation.anchor.quote.replace(/\r\n?/g, '\n').split('\n');
    lines.push(`${index + 1}. [${range}]`);
    lines.push('   > 原文：');
    for (const quoteLine of quoteLines) {
      lines.push(`   > ${quoteLine}`);
    }
    lines.push(`   意见：${item.annotation.comment.replace(/\n/g, '\n   ')}`);
    lines.push('');
  });

  return `${lines.join('\n').trimEnd()}\n`;
}
