import { describe, expect, it } from 'vitest';
import { computeLineDiff } from '../../utils/diff';
import { parseFrontMatter } from './frontmatter';
import { parseMarkdownWithMeta } from './render';
import { buildRevisionPreview, countRevisionChanges } from './revision-render';

function preview(oldSource: string, newSource: string) {
  return buildRevisionPreview(oldSource, newSource, computeLineDiff(oldSource, newSource));
}

function revSegIds(html: string): number[] {
  return [...html.matchAll(/id="rev-seg-(\d+)"/g)].map((m) => Number(m[1]));
}

describe('frontmatter bodyStartLine', () => {
  it('counts opener, yaml and closer as consumed lines', () => {
    const fm = parseFrontMatter('---\ntitle: A\n---\n# Body\n');
    expect(fm?.bodyStartLine).toBe(3);
    expect(fm?.body).toBe('# Body\n');
  });

  it('includes leading blank lines in the consumed count', () => {
    const fm = parseFrontMatter('\n---\nname: x\n---\nHi');
    expect(fm?.bodyStartLine).toBe(4);
    expect(fm?.body).toBe('Hi');
  });
});

describe('parseMarkdownWithMeta', () => {
  it('preserves 1-to-1 line count when collapsing details+summary', () => {
    const source = '<details>\n<summary>DDL</summary>\n\n```sql\nselect 1;\n```\n\n</details>';
    const parsed = parseMarkdownWithMeta(source);
    const fence = parsed.tokens.find((t) => t.type === 'fence');
    expect(fence?.map?.[0]).toBe(3);
    expect(parsed.tokens.some((t) => t.type === 'container_details_open')).toBe(true);
  });
});

describe('buildRevisionPreview', () => {
  it('returns changeCount 0 and no rev-seg ids for an unchanged document', () => {
    const source = '# Hello\n\nWorld';
    const result = preview(source, source);
    expect(result.changeCount).toBe(0);
    expect(revSegIds(result.html)).toEqual([]);
    expect(result.html).toContain('<h1');
    expect(result.html).not.toContain('rev-block');
  });

  it('keeps fenced TypeScript blocks intact when a line inside changes', () => {
    const oldSource = '```ts\nconst a = 1;\nconst b = 2;\n```';
    const newSource = '```ts\nconst a = 1;\nconst b = 3;\n```';
    const result = preview(oldSource, newSource);

    expect(result.html).toContain('code-block-wrapper');
    expect(result.html).toContain('language-ts');
    expect(result.html).not.toContain('```');
    expect(result.html).toContain('rev-block rev-del');
    expect(result.html).toContain('rev-block rev-add');
    expect(result.changeCount).toBe(1);
    expect(revSegIds(result.html)).toEqual([0]);
  });

  it('surfaces pure deletions inside a fence as both rev-del and rev-add', () => {
    const oldSource = '```ts\nconst a = 1;\nconst b = 2;\n```';
    const newSource = '```ts\nconst a = 1;\n```';
    const result = preview(oldSource, newSource);

    expect(result.html).toContain('rev-block rev-del');
    expect(result.html).toContain('rev-block rev-add');
    expect(result.html.match(/language-ts/g)?.length).toBeGreaterThanOrEqual(2);
    expect(result.html).not.toMatch(/```ts/);
    expect(result.changeCount).toBe(1);
  });

  it('keeps Mermaid fences intact when the diagram changes', () => {
    const oldSource = '```mermaid\ngraph TD\nA-->B\n```';
    const newSource = '```mermaid\ngraph TD\nA-->C\n```';
    const result = preview(oldSource, newSource);

    expect(result.html).toContain('language-mermaid');
    expect(result.html).toContain('code-block-wrapper');
    expect(result.html).not.toContain('```mermaid');
    expect(result.changeCount).toBe(1);
  });

  it('renders a whole GFM table when a row changes', () => {
    const oldSource = '| a | b |\n|---|---|\n| 1 | 2 |';
    const newSource = '| a | b |\n|---|---|\n| 1 | 3 |';
    const result = preview(oldSource, newSource);

    expect(result.html).toContain('<table');
    expect(result.html).toContain('rev-block rev-del');
    expect(result.html).toContain('rev-block rev-add');
    expect(result.changeCount).toBe(1);
  });

  it('renders display math blocks when the formula changes', () => {
    const oldSource = '$$\nE = mc^2\n$$';
    const newSource = '$$\nE = mc^3\n$$';
    const result = preview(oldSource, newSource);

    expect(result.html).toContain('katex-display');
    expect(result.html).not.toContain('$$');
    expect(result.changeCount).toBe(1);
  });

  it('renders YAML frontmatter cards when a property changes', () => {
    const oldSource = '---\ntitle: Old\n---\n# Body\n';
    const newSource = '---\ntitle: New\n---\n# Body\n';
    const result = preview(oldSource, newSource);

    expect(result.html).toContain('md-props');
    expect(result.html).toContain('Old');
    expect(result.html).toContain('New');
    expect(result.html).toContain('Body');
    expect(result.changeCount).toBe(1);
    expect(revSegIds(result.html)).toEqual([0]);
  });

  it('resolves footnotes across a changed definition', () => {
    const oldSource = 'Hello[^1]\n\n[^1]: old note';
    const newSource = 'Hello[^1]\n\n[^1]: new note';
    const result = preview(oldSource, newSource);

    expect(result.html.toLowerCase()).toMatch(/footnote/);
    expect(result.html).toContain('new note');
    expect(result.changeCount).toBeGreaterThanOrEqual(1);
  });

  it('resolves reference links using the full-document env', () => {
    const oldSource = 'See [label][ref]\n\n[ref]: https://old.example/path';
    const newSource = 'See [label][ref]\n\n[ref]: https://new.example/path';
    const result = preview(oldSource, newSource);

    expect(result.html).toContain('https://new.example/path');
    expect(result.html).toContain('href=');
    expect(result.html).not.toMatch(/\[label\]\[ref\]/);
  });

  it('highlights only the edited item in a multi-item list', () => {
    const oldSource = '- alpha\n- bravo\n- charlie';
    const newSource = '- alpha\n- bravo-edited\n- charlie';
    const result = preview(oldSource, newSource);

    expect(result.html).toContain('<ul>');
    expect(result.html).toContain('alpha');
    expect(result.html).toContain('charlie');
    expect(result.html).toContain('bravo');
    expect(result.html).toContain('bravo-edited');

    const delItems = result.html.match(/<li[^>]*class="[^"]*rev-del[^"]*"/g) ?? [];
    const addItems = result.html.match(/<li[^>]*class="[^"]*rev-add[^"]*"/g) ?? [];
    expect(delItems.length).toBe(1);
    expect(addItems.length).toBe(1);
    expect(result.html).not.toMatch(/<ul[^>]*rev-block/);
    expect(result.changeCount).toBe(1);
    expect(revSegIds(result.html)).toEqual([0]);
  });

  it('assigns unique rev-seg ids matching changeCount', () => {
    const oldSource = '# A\n\nkeep\n\n## B\n';
    const newSource = '# A2\n\nkeep\n\n## B2\n';
    const result = preview(oldSource, newSource);
    const ids = revSegIds(result.html);

    expect(ids).toEqual([...Array(result.changeCount).keys()]);
    expect(new Set(ids).size).toBe(result.changeCount);
    expect(result.html.match(/id="rev-seg-/g)?.length).toBe(result.changeCount);
  });

  it('infers omitted hunk line numbers', () => {
    const oldSource = 'hello\nold\n';
    const newSource = 'hello\nnew\n';
    const hunks = [
      { type: 'unchanged' as const, content: 'hello' },
      { type: 'removed' as const, content: 'old' },
      { type: 'added' as const, content: 'new' },
    ];
    const result = buildRevisionPreview(oldSource, newSource, hunks);
    expect(result.changeCount).toBe(1);
    expect(result.html).toContain('old');
    expect(result.html).toContain('new');
  });

  it('preserves contains-task-list on <ul> when editing a single task item', () => {
    const oldSource = '- [x] done\n- [ ] todo';
    const newSource = '- [x] done\n- [x] todo';
    const result = preview(oldSource, newSource);

    expect(result.html).toContain('<ul class="contains-task-list">');
    expect(result.changeCount).toBe(1);
  });

  it('detects reference-link-definition-only changes inside a list', () => {
    const oldSource = '- item [doc][r]\n- keep\n\n[r]: https://old.example\n';
    const newSource = '- item [doc][r]\n- keep\n\n[r]: https://new.example\n';
    const result = preview(oldSource, newSource);

    expect(result.changeCount).toBe(1);
    expect(result.html).toContain('https://old.example');
    expect(result.html).toContain('https://new.example');
  });

  it('preserves explicit ordinals on ordered list items when an item is edited or removed', () => {
    const oldSource = '1. first\n2. second\n3. third';
    const newSource = '1. first\n2. second-new\n3. third';
    const result = preview(oldSource, newSource);

    expect(result.html).toContain('<li value="1">first</li>');
    expect(result.html).toContain('<li value="3">third</li>');
  });

  it('pairs footnote definition edits at the end and deduplicates removed footnote IDs', () => {
    const oldSource = 'Body[^1]\n\n[^1]: old note\n\nFollowing paragraph.';
    const newSource = 'Body[^1]\n\n[^1]: new note\n\nFollowing paragraph.';
    const result = preview(oldSource, newSource);

    expect(result.changeCount).toBe(1);
    // 新版 id="fn1" 唯一，旧版被改写成 rev-del-0-fn1
    expect(result.html.match(/id="fn1"/g)?.length).toBe(1);
    expect(result.html).toContain('id="rev-del-0-fn1"');
  });
});

describe('countRevisionChanges', () => {
  it('matches the number of rev-seg anchors in the rendered HTML', () => {
    const oldSource = 'one\n\ntwo\n\nthree';
    const newSource = 'ONE\n\ntwo\n\nTHREE';
    const hunks = computeLineDiff(oldSource, newSource);
    const built = buildRevisionPreview(oldSource, newSource, hunks);
    expect(countRevisionChanges({ oldSource, newSource, hunks })).toBe(built.changeCount);
    expect(revSegIds(built.html)).toHaveLength(built.changeCount);
  });

  it('returns a stored changeCount when present', () => {
    expect(countRevisionChanges({
      oldSource: 'a',
      newSource: 'b',
      hunks: [],
      changeCount: 7,
    })).toBe(7);
  });
});
