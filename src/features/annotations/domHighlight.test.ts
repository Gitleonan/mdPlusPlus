import { describe, expect, it, beforeEach } from 'vitest';
import { paintPreviewAnnotations, editorAnnotationLayerHtml } from './domHighlight';
import type { ResolvedAnnotation } from '../../types';

function fixture(partial: Partial<ResolvedAnnotation['annotation']>, overrides: Partial<ResolvedAnnotation> = {}): ResolvedAnnotation {
  const anchor = {
    quote: 'Hello world',
    prefix: '',
    suffix: '',
    startLine: 1,
    endLine: 1,
    sourceStart: 0,
    sourceEnd: 11,
    originView: 'preview' as const,
  };
  return {
    annotation: {
      id: 'ann-1',
      comment: '改一下',
      status: 'open',
      anchor,
      createdAt: 1,
      updatedAt: 1,
      ...partial,
    },
    index: 1,
    anchorState: 'anchored',
    sourceStart: anchor.sourceStart,
    sourceEnd: anchor.sourceEnd,
    startLine: anchor.startLine,
    endLine: anchor.endLine,
    ...overrides,
  };
}

function renderContainer(): HTMLElement {
  const container = document.createElement('div');
  container.innerHTML = `
    <p data-line-start="1" data-line-end="2">Hello world continued</p>
    <p data-line-start="4" data-line-end="4">Second paragraph</p>
  `;
  document.body.appendChild(container);
  return container;
}

describe('paintPreviewAnnotations', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('在命中块内包出 ann-mark，并生成页边标号', () => {
    const el = renderContainer();
    const painted = paintPreviewAnnotations(el, [fixture({})]);
    expect(painted).toHaveLength(1);
    const mark = el.querySelector('mark.ann-mark');
    expect(mark).not.toBeNull();
    expect(mark?.textContent).toBe('Hello world');
    expect(mark?.getAttribute('data-ann-id')).toBe('ann-1');
    const badge = el.querySelector('.ann-gutter-layer .ann-badge');
    expect(badge?.textContent).toBe('1');
  });

  it('重绘前移除旧 mark，不重复包裹', () => {
    const el = renderContainer();
    paintPreviewAnnotations(el, [fixture({})]);
    paintPreviewAnnotations(el, [fixture({})]);
    expect(el.querySelectorAll('mark.ann-mark')).toHaveLength(1);
    expect(el.querySelectorAll('.ann-gutter-layer')).toHaveLength(1);
    expect(el.textContent).toContain('Hello world continued');
  });

  it('orphaned 批注不画 mark', () => {
    const el = renderContainer();
    const painted = paintPreviewAnnotations(el, [
      fixture({}, { anchorState: 'orphaned' }),
    ]);
    expect(el.querySelector('mark.ann-mark')).toBeNull();
    expect(painted).toHaveLength(0);
  });

  it('已解决批注的标号带 ann-badge-resolved', () => {
    const el = renderContainer();
    paintPreviewAnnotations(el, [fixture({ status: 'resolved' })]);
    expect(el.querySelector('.ann-badge.ann-badge-resolved')).not.toBeNull();
    expect(el.querySelector('mark.ann-mark-resolved')).not.toBeNull();
  });
});

describe('editorAnnotationLayerHtml', () => {
  it('无批注时返回空串', () => {
    expect(editorAnnotationLayerHtml('one\ntwo', [])).toBe('');
  });

  it('命中行生成 ed-ann-bg', () => {
    const html = editorAnnotationLayerHtml('Hello world\nnext line', [
      fixture({}, { startLine: 1, endLine: 1 }),
    ]);
    expect(html).toContain('ed-ann-bg');
    expect(html).toContain('data-ann-id="ann-1"');
  });
});
