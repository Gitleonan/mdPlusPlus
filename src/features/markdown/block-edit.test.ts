import { describe, expect, it } from 'vitest';
import { buildBlockPreview, parseEditableTable, replaceBlock, serializeTable } from './block-edit';

describe('block edit source mapping', () => {
  it('maps only genuine document blocks, including frontmatter offsets', () => {
    const source = '---\ntitle: Test\n---\n\n# Title\n\n| Name | Note |\n| --- | --- |\n| A | old |\n\n```md\n| X | Y |\n| --- | --- |\n```\n\nEnd\n';
    const { blocks, html } = buildBlockPreview(source);
    const table = blocks.filter(b => b.kind === 'table');
    expect(table).toHaveLength(1);
    expect(table[0].source).toBe('| Name | Note |\n| --- | --- |\n| A | old |');
    expect(html).toContain('data-line-start="7"');
    const next = replaceBlock(source, table[0], table[0].source.replace('old', 'new'));
    expect(next).toBe(source.replace('old', 'new'));
    expect(replaceBlock(next, table[0], 'stale')).toBe(next);
  });

  it('preserves references, private-use content, code pipes and raw rows in other blocks', () => {
    const source = '# Title\n\n[A][ref]\n\n| A | B |\n| :--- | ---: |\n| `x|y` | escaped \\| pipe |\n| some |   old  |\n\n[ref]: https://example.com\n';
    const { blocks, html } = buildBlockPreview(source);
    expect(html).toContain('href="https://example.com"');
    const block = blocks.find(b => b.kind === 'table')!;
    const table = parseEditableTable(block.source)!;
    expect(table.cells[1]).toEqual(['`x|y`', 'escaped \\| pipe']);
    expect(table.alignments).toEqual(['left', 'right']);
    expect(serializeTable(table)).toBe(block.source);
    table.cells[2][1] = '新备注 | pass';
    const next = replaceBlock(source, block, serializeTable(table));
    expect(next).toContain('| `x|y` | escaped \\| pipe |');
    expect(next).toContain('| some | 新备注 \\| pass |');
    expect(next.endsWith('\n\n[ref]: https://example.com\n')).toBe(true);
    expect(buildBlockPreview(next).blocks.filter(b => b.kind === 'table')).toHaveLength(1);
  });

  it('supports loose rows, alignment, add and remove columns without dropping data', () => {
    const table = parseEditableTable('Name | Note\n:--- | ---:\nApple | 2')!;
    table.structural = true;
    table.cells.forEach(row => row.push(''));
    table.alignments.push('center');
    const next = serializeTable(table);
    expect(next).toBe('| Name | Note |  |\n| :--- | ---: | :---: |\n| Apple | 2 |  |');
    expect(parseEditableTable(next)?.alignments).toEqual(['left', 'right', 'center']);
  });

  it('falls back to source editing for lossy tables with extra cells or invalid delimiter', () => {
    expect(parseEditableTable('| A | B |\n| --- | --- |\n| 1 | 2 | 3 |')).toBeNull();
    expect(parseEditableTable('| A | B |\n| --- | nope |')).toBeNull();
    expect(parseEditableTable('| A | B |\n| --- | --- |\nno delimiters')).toBeNull();
  });
});
