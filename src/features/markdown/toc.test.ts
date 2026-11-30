import { describe, it, expect } from 'vitest';
import { extractToc } from './toc';

describe('extractToc', () => {
  it('extracts h1-h6 with level and text', () => {
    const src = '# H1\n## H2\n### H3\ntext\n#### H4';
    const toc = extractToc(src);
    expect(toc).toEqual([
      { id: 'h1', level: 1, text: 'H1' },
      { id: 'h2', level: 2, text: 'H2' },
      { id: 'h3', level: 3, text: 'H3' },
      { id: 'h4', level: 4, text: 'H4' },
    ]);
  });

  it('handles duplicate headings with suffix', () => {
    const toc = extractToc('# A\n# A');
    expect(toc[0].id).toBe('a');
    expect(toc[1].id).toBe('a-1');
  });

  it('ignores headings inside code blocks', () => {
    const src = '# Real\n\n```\n# Fake\n```\n';
    const toc = extractToc(src);
    expect(toc).toHaveLength(1);
    expect(toc[0].text).toBe('Real');
  });

  it('returns empty array for no headings', () => {
    expect(extractToc('just text\n\nmore text')).toEqual([]);
  });

  it('handles special characters in headings', () => {
    const toc = extractToc('# Hello World!');
    expect(toc[0].id).toBe('hello-world');
  });

  it('keeps Chinese heading text addressable', () => {
    const toc = extractToc('# 开发进度记录\n## 项目概况');
    expect(toc[0].id).toBe('开发进度记录');
    expect(toc[1].id).toBe('项目概况');
  });

  it('strips inline Markdown so the sidebar shows plain text', () => {
    const toc = extractToc('# Hello **world** and `code`\n## [Link](https://x.com)');
    expect(toc.map((t) => t.text)).toEqual(['Hello world and code', 'Link']);
  });

  it('does not pick up frontmatter lines as headings', () => {
    const toc = extractToc('---\ntitle: A\n---\n# Real');
    expect(toc.map((t) => t.text)).toEqual(['Real']);
  });
});
