import { describe, expect, it } from 'vitest';
import { buildAnnotationPrompt } from './prompt';
import type { Annotation, ResolvedAnnotation } from '../../types';

function resolved(
  id: string,
  startLine: number,
  endLine: number,
  quote: string,
  comment: string,
  overrides: Partial<ResolvedAnnotation> = {},
): ResolvedAnnotation {
  const annotation: Annotation = {
    id,
    anchor: {
      quote,
      prefix: '',
      suffix: '',
      startLine,
      endLine,
      sourceStart: startLine * 10,
      sourceEnd: startLine * 10 + quote.length,
      originView: 'preview',
    },
    comment,
    status: 'open',
    createdAt: startLine,
    updatedAt: startLine,
  };
  return {
    annotation,
    index: startLine,
    anchorState: 'anchored',
    sourceStart: startLine * 10,
    sourceEnd: startLine * 10 + quote.length,
    startLine,
    endLine,
    ...overrides,
  };
}

describe('buildAnnotationPrompt', () => {
  it('按行号升序导出 open 批注，每条压成一行', () => {
    const items = [
      resolved('b', 8, 9, '第二行\n第三行', '这里需要更清楚的描述'),
      resolved('a', 2, 2, '第一段', '补充例子'),
    ];
    expect(buildAnnotationPrompt('E:\\docs\\note.md', items)).toBe(
      '请按以下 2 条批注修改文件 `E:\\docs\\note.md`，只改批注涉及位置，其余内容与格式保持不变：\n'
      + '#1 L2 「第一段」→ 补充例子\n'
      + '#2 L8-9 「第二行\\n第三行」→ 这里需要更清楚的描述\n',
    );
  });

  it('多行意见与连续空白压成单行', () => {
    const prompt = buildAnnotationPrompt('note.md', [
      resolved('a', 1, 1, '  原文  第一行\n第二行  ', '第一句\n  第二句'),
    ]);
    expect(prompt).toContain('#1 L1 「原文 第一行\\n第二行」→ 第一句\\n 第二句');
  });

  it('跳过已解决与锚点失效的批注', () => {
    const items = [
      resolved('a', 1, 1, '保留', '有效意见'),
      resolved('b', 2, 2, '已解决', '已解决', {
        annotation: { ...resolved('b', 2, 2, '已解决', '已解决').annotation, status: 'resolved' },
      }),
      resolved('c', 3, 3, '失效', '失效意见', { anchorState: 'orphaned', sourceStart: null, sourceEnd: null }),
    ];
    const prompt = buildAnnotationPrompt('note.md', items);
    expect(prompt).toContain('保留');
    expect(prompt).not.toContain('已解决');
    expect(prompt).not.toContain('失效');
  });

  it('没有可导出批注时返回空串', () => {
    expect(buildAnnotationPrompt('note.md', [])).toBe('');
    const orphaned = resolved('a', 1, 1, 'x', 'y', { anchorState: 'orphaned' });
    expect(buildAnnotationPrompt('note.md', [orphaned])).toBe('');
  });
});
