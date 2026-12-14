import { describe, expect, it } from 'vitest';
import {
  hunkGroupRanges,
  lineRangeOffsets,
  resolveAnchor,
  resolveAnnotations,
} from './anchor';
import type { Annotation, AnnotationAnchor, RevisionHunk } from '../../types';

function makeAnchor(overrides: Partial<AnnotationAnchor> = {}): AnnotationAnchor {
  return {
    quote: '目标句子',
    prefix: '前文',
    suffix: '后文',
    startLine: 2,
    endLine: 2,
    sourceStart: null,
    sourceEnd: null,
    originView: 'editor',
    ...overrides,
  };
}

function makeAnnotation(id: string, anchor: AnnotationAnchor, createdAt = 0): Annotation {
  return { id, anchor, comment: '意见', status: 'open', createdAt, updatedAt: createdAt };
}

describe('resolveAnchor', () => {
  it('L1: 源码偏移仍精确命中时保持 anchored', () => {
    const source = 'a\n目标句子\nb';
    const anchor = makeAnchor({ sourceStart: 2, sourceEnd: 6 });
    expect(resolveAnchor(source, anchor)).toMatchObject({
      state: 'anchored',
      sourceStart: 2,
      sourceEnd: 6,
      startLine: 2,
      endLine: 2,
    });
  });

  it('L2: 偏移失效时全文搜索，行号随内容移动', () => {
    const source = 'x\ny\n目标句子\nz';
    const anchor = makeAnchor({ sourceStart: 0, sourceEnd: 4, startLine: 1 });
    expect(resolveAnchor(source, anchor)).toMatchObject({
      state: 'anchored',
      sourceStart: 4,
      sourceEnd: 8,
      startLine: 3,
      endLine: 3,
    });
  });

  it('L2: 多处命中时用前后文消歧', () => {
    const source = '甲目标句子乙\n丙目标句子丁\n前文目标句子后文';
    const anchor = makeAnchor({ startLine: 1, prefix: '前文', suffix: '后文' });
    const result = resolveAnchor(source, anchor);
    expect(result.state).toBe('anchored');
    expect(result.startLine).toBe(3);
  });

  it('L3a: ±30 行内忽略空白与 Markdown 符号差异', () => {
    const source = '开头\n包含*多个*空格 的文本\n结尾';
    const anchor = makeAnchor({ quote: '包含多个空格 的文本', startLine: 1, endLine: 1, prefix: '', suffix: '' });
    expect(resolveAnchor(source, anchor).state).toBe('fuzzy');
    expect(resolveAnchor(source, anchor).startLine).toBe(2);
  });

  it('L3b: ±50 行内最长公共子串重合率 ≥ 0.75 时 fuzzy', () => {
    const source = ['甲', '乙', '这是一句用于模糊匹配的批注原句', '丙'].join('\n');
    const anchor = makeAnchor({ quote: '这是一句用于模糊匹配的批注原文', startLine: 3, endLine: 3, prefix: '', suffix: '' });
    const result = resolveAnchor(source, anchor);
    expect(result.state).toBe('fuzzy');
    expect(result.startLine).toBe(3);
  });

  it('L4: 完全找不到时 orphaned，保留原行号', () => {
    const source = 'completely\ndifferent\ncontent';
    const anchor = makeAnchor({ quote: ' совершенно не существует ', startLine: 7, endLine: 8 });
    expect(resolveAnchor(source, anchor)).toMatchObject({
      state: 'orphaned',
      sourceStart: null,
      startLine: 7,
      endLine: 8,
    });
  });

  it('空 quote 直接失效，不抛异常', () => {
    expect(resolveAnchor('abc', makeAnchor({ quote: '' })).state).toBe('orphaned');
  });
});

describe('resolveAnnotations', () => {
  it('按文档位置排序并重新编号', () => {
    const source = '前文目标句子后文\n\n前文目标句子后文';
    const first = makeAnnotation('b', makeAnchor({ sourceStart: 14, sourceEnd: 18, startLine: 3 }), 2);
    const second = makeAnnotation('a', makeAnchor({ sourceStart: 0, sourceEnd: 4, startLine: 1 }), 1);
    const resolved = resolveAnnotations([first, second], source);
    expect(resolved.map((item) => item.annotation.id)).toEqual(['a', 'b']);
    expect(resolved.map((item) => item.index)).toEqual([1, 2]);
  });

  it('与修订变更组重叠时挂 linkedRevSegment', () => {
    const source = 'a\nb';
    const hunks: RevisionHunk[] = [
      { type: 'unchanged', content: 'a', oldLineNo: 1, newLineNo: 1 },
      { type: 'added', content: 'b', newLineNo: 2 },
    ];
    const anchor = makeAnchor({ quote: 'b', startLine: 2, endLine: 2, sourceStart: 2, sourceEnd: 3 });
    const resolved = resolveAnnotations([makeAnnotation('a1', anchor)], source, hunks);
    expect(resolved[0].linkedRevSegment).toBe(0);
  });
});

describe('hunkGroupRanges', () => {
  it('把连续变更归组并给出新文件行区间', () => {
    const hunks: RevisionHunk[] = [
      { type: 'unchanged', content: 'a', newLineNo: 1 },
      { type: 'removed', content: 'b', oldLineNo: 2 },
      { type: 'added', content: 'c', newLineNo: 2 },
      { type: 'unchanged', content: 'd', newLineNo: 3 },
      { type: 'added', content: 'e', newLineNo: 4 },
      { type: 'added', content: 'f', newLineNo: 5 },
    ];
    expect(hunkGroupRanges(hunks)).toEqual([
      { index: 0, newStart: 2, newEnd: 2 },
      { index: 1, newStart: 4, newEnd: 5 },
    ]);
  });
});

describe('lineRangeOffsets', () => {
  it('行号区间换算为偏移', () => {
    const source = 'aaa\nbbb\nccc';
    expect(lineRangeOffsets(source, 2, 3)).toEqual({ start: 4, end: 11 });
  });
});
