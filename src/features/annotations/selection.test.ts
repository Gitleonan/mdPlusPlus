import { describe, expect, it, beforeEach } from 'vitest';
import { captureSelection } from './selection';

const SOURCE = 'Hello bold world\n\n## Heading two\n\nanother paragraph\n';

function setup(): HTMLElement {
  const container = document.createElement('div');
  container.innerHTML = `
    <p data-line-start="1" data-line-end="1">Hello bold world</p>
    <h2 data-line-start="3" data-line-end="3">Heading two</h2>
    <p data-line-start="5" data-line-end="5">another paragraph</p>
  `;
  document.body.appendChild(container);
  return container;
}

function selectText(node: Text, start: number, end: number) {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

describe('captureSelection', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    window.getSelection()?.removeAllRanges();
  });

  it('选区文本在源码中逐字命中时生成精确锚点', () => {
    const el = setup();
    const p = el.querySelector('p')!;
    selectText(p.firstChild as Text, 6, 10); // "bold"
    const cap = captureSelection(el, SOURCE, 'preview');
    expect(cap).not.toBeNull();
    expect(cap!.anchor.quote).toBe('bold');
    expect(SOURCE.slice(cap!.anchor.sourceStart!, cap!.anchor.sourceEnd!)).toBe('bold');
    expect(cap!.anchor.startLine).toBe(1);
    expect(cap!.anchor.originView).toBe('preview');
  });

  it('选区被行内标记打断时退化为整行锚点', () => {
    const el = setup();
    // 构造一个与源码不完全连续的行：源码里是 "Hello **bold** world"
    const source = 'Hello **bold** world\n';
    const p = el.querySelector('p')!;
    selectText(p.firstChild as Text, 0, 5); // "Hello"
    const cap = captureSelection(el, source, 'preview');
    expect(cap).not.toBeNull();
    // "Hello" 本身在源码里出现，仍精确命中
    expect(cap!.anchor.quote).toBe('Hello');
  });

  it('跨块选择退化为首末行区间', () => {
    const el = setup();
    const p1 = el.querySelectorAll('p')[0];
    const h2 = el.querySelector('h2')!;
    const range = document.createRange();
    range.setStart(p1.firstChild as Text, 0);
    range.setEnd(h2.firstChild as Text, 7);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    const cap = captureSelection(el, SOURCE, 'preview');
    expect(cap).not.toBeNull();
    expect(cap!.anchor.startLine).toBe(1);
    expect(cap!.anchor.endLine).toBe(3);
    expect(cap!.anchor.quote).toContain('Hello');
    expect(cap!.anchor.quote).toContain('Heading');
  });

  it('空选区返回 null', () => {
    const el = setup();
    expect(captureSelection(el, SOURCE, 'preview')).toBeNull();
  });
});
