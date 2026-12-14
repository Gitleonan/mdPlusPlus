import { describe, it, expect } from 'vitest';
import { renderMarkdown, renderMarkdownDocument } from './render';

describe('renderMarkdown', () => {
  // ── 基础 Markdown ──

  it('renders headings', () => {
    const html = renderMarkdown('# Hello');
    expect(html).toContain('<h1');
    expect(html).toContain('Hello');
  });

  it('does not enable raw HTML in untrusted markdown', () => {
    const html = renderMarkdown('<img src=x onerror="alert(1)"><script>alert(2)</script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;img');
  });

  it('produces the same HTML and TOC in one parse', () => {
    const source = '# Title\n\n## Section\n\nBody\n\n### Deep';
    const document = renderMarkdownDocument(source);
    expect(document.html).toBe(renderMarkdown(source));
    expect(document.toc.map((item) => item.text)).toEqual(['Title', 'Section', 'Deep']);
  });

  it('renders unordered list', () => {
    const html = renderMarkdown('- a\n- b');
    expect(html).toContain('<ul');
    expect(html).toContain('>a</li>');
  });

  it('renders code block with language class', () => {
    const html = renderMarkdown('```ts\nconst x = 1;\n```');
    expect(html).toContain('language-ts');
  });

  it('escapes the fence language so it cannot inject attributes', () => {
    const html = renderMarkdown('```x" onmouseover="alert(1)\ncode\n```');
    // 语言标识只能留在 class 属性内部，不能闭合属性生成事件处理器。
    expect(html).not.toContain('onmouseover=');
    expect(html).toContain('&quot;');
  });

  it('renders inline code', () => {
    const html = renderMarkdown('use `code` here');
    expect(html).toContain('<code>code</code>');
  });

  it('renders task list checkbox', () => {
    const html = renderMarkdown('- [x] done\n- [ ] todo');
    expect(html).toMatch(/checkbox/i);
  });

  it('renders footnote', () => {
    const html = renderMarkdown('Text[^1]\n\n[^1]: note');
    expect(html).toMatch(/footnote/i);
  });

  it('renders highlight mark', () => {
    const html = renderMarkdown('==highlighted==');
    expect(html).toContain('<mark');
  });

  it('renders auto-linkified bare url', () => {
    const html = renderMarkdown('see https://example.com here');
    expect(html).toContain('href="https://example.com"');
  });

  it('renders inline math', () => {
    const html = renderMarkdown('$a + b = c$');
    expect(html).toMatch(/katex/i);
  });

  it('renders ChatGPT-style inline math with \\(...\\)', () => {
    const html = renderMarkdown('行内公式 \\(a^2 + b^2 = c^2\\) 结束');
    expect(html).toContain('katex');
    expect(html).not.toContain('\\(');
    expect(html).not.toContain('\\)');
  });

  it('renders ChatGPT-style display math with a multiline \\[...\\] fence', () => {
    const html = renderMarkdown('\\[\nE = mc^2\n\\]');
    expect(html).toContain('katex-display');
    expect(html).not.toContain('\\[');
    expect(html).not.toContain('\\]');
  });

  it('renders ChatGPT-style display math on a single line', () => {
    const html = renderMarkdown('\\[ \\int_0^1 x^2 \\, dx \\]');
    expect(html).toContain('katex-display');
    expect(html).not.toContain('\\[');
    expect(html).not.toContain('\\]');
  });

  it('keeps dollar math behavior alongside backslash delimiters', () => {
    const inline = renderMarkdown('$a + b$');
    const block = renderMarkdown('$$\nE = mc^2\n$$');
    expect(inline).toContain('katex');
    expect(block).toContain('katex-display');
  });

  it('keeps math delimiters literal inside code', () => {
    const inline = renderMarkdown('`\\(not math\\)`');
    const block = renderMarkdown('```text\n\\[\nnot math\n\\]\n```');
    expect(inline).toContain('<code>\\(not math\\)</code>');
    expect(block).not.toContain('katex');
    expect(block).toContain('\\[');
  });

  it('does not consume a currency-style backslash escape', () => {
    const html = renderMarkdown('价格 \\$5，公式 \\(x + 1\\)');
    expect(html).toContain('价格 $5');
    expect(html).toContain('katex');
  });

  it('renders table', () => {
    const html = renderMarkdown('| a | b |\n|---|---|\n| 1 | 2 |');
    expect(html).toContain('<table');
    expect(html).toContain('<th>a</th>');
  });

  it('renders blockquote', () => {
    const html = renderMarkdown('> quoted');
    expect(html).toContain('<blockquote');
  });

  it('renders display math from test-features without swallowing delimiters', () => {
    const html = renderMarkdown('$$\n\\int_{-\\infty}^{\\infty} e^{-x^2} dx = \\sqrt{\\pi}\n$$');

    expect(html).toContain('katex-display');
    expect(html).not.toContain('$$');
  });

  // ── GitHub Alerts ──

  it('renders GitHub Alert NOTE', () => {
    const html = renderMarkdown('> [!NOTE]\n> This is a note');
    expect(html).toContain('github-alert');
    expect(html).toContain('github-alert-note');
    expect(html).toContain('This is a note');
  });

  it('does not leave a blank line before GitHub Alert content', () => {
    const html = renderMarkdown('> [!NOTE]\n> This is a note');

    expect(html).not.toMatch(/github-alert-title[\s\S]*?<br\s*\/?>/);
  });

  it('renders GitHub Alert WARNING', () => {
    const html = renderMarkdown('> [!WARNING]\n> Be careful');
    expect(html).toContain('github-alert-warning');
    expect(html).toContain('Be careful');
  });

  it('renders GitHub Alert CAUTION', () => {
    const html = renderMarkdown('> [!CAUTION]\n> Danger ahead');
    expect(html).toContain('github-alert-caution');
  });

  // ── Tip 容器 ──

  it('renders tip container', () => {
    const html = renderMarkdown('::: tip My Tip\nContent here\n:::');
    expect(html).toContain('md-container-tip');
    expect(html).toContain('My Tip');
    expect(html).toContain('Content here');
  });

  it('renders warning container', () => {
    const html = renderMarkdown('::: warning\nBe careful\n:::');
    expect(html).toContain('md-container-warning');
  });

  it('renders note container', () => {
    const html = renderMarkdown('::: note\nNote content\n:::');
    expect(html).toContain('md-container-note');
  });

  // ── Details 折叠 ──

  it('renders details container', () => {
    const html = renderMarkdown('::: details Click to expand\nHidden content\n:::');
    expect(html).toContain('<details');
    expect(html).toContain('<summary');
    expect(html).toContain('Click to expand');
    expect(html).toContain('Hidden content');
  });

  it('renders raw <details><summary> block with markdown inside', () => {
    const html = renderMarkdown(
      '<details>\n<summary>DDL</summary>\n\n```sql\nselect 1;\n```\n\n</details>',
    );
    expect(html).toContain('<details class="md-details"');
    expect(html).toContain('<summary class="md-details-summary">DDL</summary>');
    expect(html).toContain('language-sql');
  });

  it('renders raw details when summary is on the same line', () => {
    const html = renderMarkdown('<details><summary>数据库 DDL</summary>\n\n内容\n\n</details>');
    expect(html).toContain('<summary class="md-details-summary">数据库 DDL</summary>');
    expect(html).toMatch(/<p[^>]*>内容<\/p>/);
  });

  it('keeps <details> inside fenced code untouched', () => {
    const html = renderMarkdown('```html\n<details><summary>DDL</summary></details>\n```');
    expect(html).not.toContain('md-details');
    expect(html).toContain('&lt;details&gt;');
  });

  it('keeps pipes inside inline code from splitting table cells', () => {
    const html = renderMarkdown(
      '| 决策 | 键 |\n|---|---|\n| D1 | `MTR:锭号|B:批次号` |',
    );
    expect(html).toContain('<code>MTR:锭号|B:批次号</code>');
    expect((html.match(/<td>/g) ?? []).length).toBe(2);
  });

  it('protects inline-code pipes in tables without a leading pipe', () => {
    const html = renderMarkdown('a | b\n--|--\n`x|y` | z');
    expect(html).toContain('<code>x|y</code>');
    expect((html.match(/<td>/g) ?? []).length).toBe(2);
  });

  it('leaves pipes in ordinary prose untouched', () => {
    const html = renderMarkdown('use `a | b` in prose');
    expect(html).toContain('<code>a | b</code>');
  });

  it('escapes container titles instead of injecting HTML', () => {
    const html = renderMarkdown('::: note <img src=x onerror=alert(1)>\nbody\n:::');
    expect(html).toContain('&lt;img');
    expect(html).not.toContain('<img');
  });

  // ── 代码块标题 ──

  it('renders code block with title', () => {
    const html = renderMarkdown('```js title="example.js"\nconsole.log("hi");\n```');
    expect(html).toContain('code-block-wrapper');
    expect(html).toContain('has-title');
    expect(html).toContain('code-block-title');
    expect(html).toContain('example.js');
  });

  it('renders code block without title', () => {
    const html = renderMarkdown('```js\nconsole.log("hi");\n```');
    expect(html).toContain('code-block-wrapper');
    expect(html).not.toContain('has-title');
  });

  // ── 上标/下标 ──

  it('renders superscript', () => {
    const html = renderMarkdown('19^th^');
    expect(html).toContain('<sup');
    expect(html).toContain('th');
  });

  it('renders subscript', () => {
    const html = renderMarkdown('H~2~O');
    expect(html).toContain('<sub');
    expect(html).toContain('2');
  });

  // ── 缩写 ──

  it('renders abbreviation', () => {
    const html = renderMarkdown('HTML is great.\n\n*[HTML]: Hyper Text Markup Language');
    expect(html).toContain('<abbr');
    expect(html).toContain('Hyper Text Markup Language');
  });

  // ── Emoji ──

  it('renders emoji shortcode', () => {
    const html = renderMarkdown(':smile:');
    // emoji 插件会将 :smile: 替换为对应的 emoji 字符或 HTML
    expect(html).toContain('😄');
  });

  // ── 图片尺寸 ──

  it('applies width and height from the =WxH image suffix', () => {
    expect(renderMarkdown('![](a.png =300x200)')).toContain(
      '<img src="a.png" alt="" width="300" height="200">',
    );
  });

  it('supports width-only and height-only image sizes', () => {
    const widthOnly = renderMarkdown('![](a.png =300)');
    expect(widthOnly).toContain('width="300"');
    expect(widthOnly).not.toContain('height=');

    const heightOnly = renderMarkdown('![](a.png =x200)');
    expect(heightOnly).toContain('height="200"');
    expect(heightOnly).not.toContain('width=');
  });

  it('leaves plain images and code spans untouched', () => {
    expect(renderMarkdown('![](a.png)')).not.toContain('width=');
    expect(renderMarkdown('`![](a.png =1x1)`')).toContain('<code>![](a.png =1x1)</code>');
  });

  // ── 定义列表 ──

  it('renders definition lists', () => {
    const html = renderMarkdown('Term\n: Definition');
    expect(html).toContain('<dl');
    expect(html).toContain('>Term</dt>');
    expect(html).toContain('>Definition</dd>');
  });

  it('supports multiple terms and definitions', () => {
    const html = renderMarkdown('Apple\n: 红\n: 也绿\n\nOrange\n: 橙');
    expect(html.match(/<dt[\s>]/g)).toHaveLength(2);
    expect(html.match(/<dd[\s>]/g)).toHaveLength(3);
  });

  // ── 综合测试：验证 test-features.md 中的关键语法 ──

  it('renders mixed content with multiple extensions', () => {
    const source = `# Test

> [!NOTE]
> Alert content

::: tip Title
Tip content
:::

::: details Click
Hidden
:::

\`\`\`js title="app.js"
const x = 1; // [!code highlight]
\`\`\`

H~2~O and E = mc^2^

:heart: love

HTML is great.

*[HTML]: Hyper Text Markup Language
`;
    const html = renderMarkdown(source);

    // GitHub Alert
    expect(html).toContain('github-alert-note');

    // Tip container
    expect(html).toContain('md-container-tip');
    expect(html).toContain('Title');

    // Details
    expect(html).toContain('<details');
    expect(html).toContain('Click');

    // Code block title
    expect(html).toContain('code-block-title');
    expect(html).toContain('app.js');

    // Subscript
    expect(html).toContain('<sub');

    // Superscript
    expect(html).toContain('<sup');

    // Emoji
    expect(html).toContain('❤');

    // Abbreviation
    expect(html).toContain('<abbr');
    expect(html).toContain('Hyper Text Markup Language');
  });
});

describe('YAML frontmatter', () => {
  const SOURCE = '---\nname: task-record\ndescription: 测试描述\n---\n# Task\n';

  it('does not render leading delimiters as an hr or setext heading', () => {
    const html = renderMarkdown(SOURCE);
    expect(html).not.toContain('<hr');
    // YAML 行不能被当成 setext h2
    expect(html).not.toMatch(/<h2[^>]*>[^<]*name: task-record/);
  });

  it('renders frontmatter as a properties table before the body', () => {
    const html = renderMarkdown(SOURCE);
    expect(html).toContain('md-props');
    expect(html).toContain('Properties');
    // 每个键独立成行，键与值分列
    expect(html).toContain('md-props-key');
    expect(html).toContain('md-props-value');
    expect(html).toContain('name');
    expect(html).toContain('task-record');
    expect(html).toContain('description');
    expect(html).toContain('测试描述');
    // 正文标题仍然正常渲染，且出现在属性表之后
    expect(html).toContain('<h1');
    expect(html.indexOf('md-props')).toBeLessThan(html.indexOf('<h1'));
  });

  it('renders list and nested values in the properties table', () => {
    const html = renderMarkdown(
      '---\ntags:\n  - a\n  - b\nmeta:\n  author: leo\n---\n# Body',
    );
    expect(html).toContain('md-props-list');
    expect(html).toContain('>a</li>');
    expect(html).toContain('<li>b</li>');
    expect(html).toContain('md-props-nested');
    expect(html).toContain('author');
    expect(html).toContain('leo');
  });

  it('accepts a blank line after the opening delimiter', () => {
    const html = renderMarkdown('---\n\nname: x\n---\n# T');
    expect(html).toContain('md-props');
    expect(html).toContain('name');
  });

  it('accepts leading blank lines before the opening delimiter', () => {
    const html = renderMarkdown('\n\n---\nname: x\n---\n# T');
    expect(html).toContain('md-props');
  });

  it('requires a key-value line between the delimiters', () => {
    // 纯文本块不是 YAML，保持为分割线 + 正文
    const html = renderMarkdown('---\ntext without colon\n---\n# T');
    expect(html).not.toContain('md-props');
    expect(html).toContain('<hr');
  });

  it('escapes YAML instead of parsing it as markdown or HTML', () => {
    const html = renderMarkdown('---\ntitle: <img src=x onerror=alert(1)>\n---\nBody');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  it('keeps TOC free of frontmatter lines', () => {
    const document = renderMarkdownDocument(SOURCE);
    expect(document.toc.map((item) => item.text)).toEqual(['Task']);
  });

  it('handles CRLF and a body-less document', () => {
    const crlf = renderMarkdown('---\r\nname: x\r\n---\r\n# Hello');
    expect(crlf).toContain('md-props');
    expect(crlf).toContain('<h1');

    const onlyMeta = renderMarkdown('---\nname: x\n---');
    expect(onlyMeta).toContain('md-props');
  });

  it('leaves an unclosed leading --- as ordinary markdown', () => {
    const html = renderMarkdown('---\njust text\n');
    expect(html).toContain('<hr');
    expect(html).not.toContain('md-props');
  });

  it('does not treat --- inside the document body as frontmatter', () => {
    const html = renderMarkdown('# Title\n\n---\n\nBody');
    expect(html).not.toContain('md-props');
    expect(html).toContain('<hr');
  });

  it('does not swallow a document whose opening --- is a horizontal rule', () => {
    // 普通水平分割线不含键值对，不能被当成 frontmatter
    const html = renderMarkdown('---\n\n# Title\n\nSome text\n\n---\n\nmore');
    expect(html).not.toContain('md-props');
    expect(html).toContain('<h1');
    expect(html).toContain('Some text');
    expect(html).toContain('more');
  });
});

describe('Obsidian callouts', () => {
  it('keeps GitHub-style alerts working', () => {
    const html = renderMarkdown('> [!NOTE]\n> Alert content');
    expect(html).toContain('github-alert-note');
    expect(html).toContain('<p class="github-alert-title">Note</p>');
    expect(html).toContain('Alert content');
  });

  it('accepts lowercase types', () => {
    expect(renderMarkdown('> [!note]\n> x')).toContain('github-alert-note');
  });

  it('uses a custom title and keeps its inline formatting', () => {
    const html = renderMarkdown('> [!tip] **Read** `this`\n> body');
    expect(html).toContain('github-alert-tip');
    expect(html).toContain('<strong>Read</strong>');
    expect(html).toContain('<code>this</code>');
    // 标题不能重复出现在正文里
    expect(html.match(/Read/g)).toHaveLength(1);
  });

  it('renders foldable callouts as details', () => {
    const collapsed = renderMarkdown('> [!warning]-\n> hidden');
    expect(collapsed).toMatch(/<details[^>]*class="github-alert github-alert-warning"/);
    expect(collapsed).not.toContain('open');
    expect(collapsed).toContain('<summary class="github-alert-title">Warning</summary>');

    const expanded = renderMarkdown('> [!warning]+ Hi\n> shown');
    expect(expanded).toContain('open');
    expect(expanded).toContain('<summary class="github-alert-title">Hi</summary>');
  });

  it('leaves unknown types as a plain blockquote', () => {
    const html = renderMarkdown('> [!foo]\n> x');
    expect(html).toContain('<blockquote');
    expect(html).not.toContain('github-alert');
  });

  it('does not nest the title inside a paragraph', () => {
    expect(renderMarkdown('> [!NOTE]\n> body')).not.toContain('<p>\n<p class="github-alert-title"');
  });
});
