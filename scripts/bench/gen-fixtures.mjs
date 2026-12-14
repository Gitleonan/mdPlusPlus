// md++ 性能基准样本生成器：确定性生成 S/M/L 三档 Markdown 长文。
// 输出到 .scratch/bench/（已被 .gitignore 忽略，不提交大文件）。
//
// 用法：node scripts/bench/gen-fixtures.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const OUT_DIR = join(ROOT, '.scratch', 'bench');

export const SPECS = {
  S: { file: 'S.md', seed: 11, targetLines: 400, headings: 10, code: 5, tables: 2, mermaid: 1 },
  M: { file: 'M.md', seed: 22, targetLines: 2500, headings: 40, code: 25, tables: 10, mermaid: 3 },
  L: { file: 'L.md', seed: 33, targetLines: 10000, headings: 120, code: 80, tables: 20, mermaid: 5 },
};

const SENTENCES = [
  '文档渲染的性能瓶颈通常集中在大文件的首次解析与 DOM 注入阶段。',
  'md++ 以预览优先，任何后台任务都不应阻塞首屏。',
  'The quick brown fox jumps over the lazy dog while the benchmark runs.',
  '缓存策略需要在正确性与内存占用之间取得平衡。',
  '长文滚动时，每帧的布局计算都应保持在 16 毫秒以内。',
  '增量更新比整篇重建更贵在设计，便宜在运行时。',
  '代码高亮与图表渲染被拆到首帧之后，用户先看到内容，再看到装饰。',
  'A line-level diff keeps the review focused on what actually changed.',
  '行号与源码偏移的映射是批注锚定能否稳定的关键。',
  '所有基准数据必须在同一台机器、同一构建配置下采集。',
];

const TITLES = ['概述', '架构', '渲染管线', '缓存策略', '性能观测', '边界情况', '测试计划', '迁移说明', '附录', '术语表'];

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function paragraph(rand, index) {
  const sentenceCount = 2 + Math.floor(rand() * 3);
  const lines = [];
  let current = '';
  for (let i = 0; i < sentenceCount; i++) {
    const sentence = SENTENCES[(index + i) % SENTENCES.length];
    if (current && (current + sentence).length > 90) {
      lines.push(current);
      current = '';
    }
    current += sentence;
  }
  if (current) lines.push(current);
  return [...lines, ''];
}

function heading(index) {
  const level = index % 7 === 0 ? '#' : '##';
  const title = TITLES[index % TITLES.length];
  return [`${level} 第 ${index + 1} 节 ${title}`, ''];
}

function list(index) {
  return [
    `- 列表项 ${index}-1：**加粗**、\`inline code\` 与 [链接](https://example.com/${index})`,
    `- 列表项 ${index}-2：_强调_ 与 ~~删除线~~`,
    `  1. 嵌套有序项 ${index}-2.1`,
    `  2. 嵌套有序项 ${index}-2.2`,
    `- 列表项 ${index}-3：emoji :smile: 与上标 19^th^`,
    '',
  ];
}

function codeBlock(index, lang) {
  const lines = ['```' + lang, `// 样本代码块 ${index}`];
  for (let i = 0; i < 10; i++) {
    lines.push(lang === 'ts'
      ? `export function handler${index}_${i}(input: Input${index}): Output${index} {`
      : `const value${i} = compute(${index}, ${i});`);
    if (lang === 'ts') {
      lines.push(`  return { ok: true, value: input.value * ${i + 1} };`);
      lines.push('}');
    }
  }
  lines.push('```', '');
  return lines;
}

function table(index) {
  const lines = [
    '| 指标 | 数值 | 说明 |',
    '| --- | ---: | --- |',
  ];
  for (let r = 0; r < 4; r++) {
    lines.push(`| 指标-${index}-${r} | ${(index * 7 + r * 13) % 997} | 第 ${r + 1} 行说明 |`);
  }
  lines.push('');
  return lines;
}

function mermaid(index) {
  return [
    '```mermaid',
    'flowchart TD',
    `  A${index}[开始] --> B${index}{解析}`,
    `  B${index} -->|成功| C${index}[渲染]`,
    `  B${index} -->|失败| D${index}[回退]`,
    `  C${index} --> E${index}[Shiki 高亮]`,
    `  E${index} --> F${index}[完成]`,
    '```',
    '',
  ];
}

function blockquote(index) {
  return [
    `> 引用 ${index}：性能优化先测量，再动手；没有数据的优化只是猜测。`,
    `> ${SENTENCES[index % SENTENCES.length]}`,
    '',
  ];
}

export function buildFixture(name) {
  const spec = SPECS[name];
  const rand = lcg(spec.seed);
  const lines = [`# md++ benchmark ${name}`, ''];
  const done = { heading: 0, code: 0, table: 0, mermaid: 0 };
  const quota = { heading: spec.headings, code: spec.code, table: spec.tables, mermaid: spec.mermaid };
  const cycle = ['heading', 'paragraph', 'code', 'paragraph', 'table', 'paragraph', 'mermaid', 'paragraph', 'list', 'paragraph', 'blockquote', 'paragraph'];
  let ci = 0;
  let fill = 0;

  const quotaLeft = () => Object.keys(done).some((k) => done[k] < quota[k]);

  while (lines.length < spec.targetLines || quotaLeft()) {
    let kind = cycle[ci++ % cycle.length];
    if (kind !== 'paragraph' && done[kind] >= quota[kind]) kind = 'paragraph';

    switch (kind) {
      case 'heading':
        lines.push(...heading(done.heading++));
        break;
      case 'code':
        lines.push(...codeBlock(done.code, done.code % 3 === 0 ? 'js' : 'ts'));
        done.code += 1;
        break;
      case 'table':
        lines.push(...table(done.table++));
        break;
      case 'mermaid':
        lines.push(...mermaid(done.mermaid++));
        break;
      case 'list':
        lines.push(...list(fill++));
        break;
      case 'blockquote':
        lines.push(...blockquote(fill++));
        break;
      default:
        lines.push(...paragraph(rand, fill++));
    }
  }

  return lines.join('\n');
}

export function writeFixtures() {
  mkdirSync(OUT_DIR, { recursive: true });
  const stats = [];
  for (const [name, spec] of Object.entries(SPECS)) {
    const content = buildFixture(name);
    const target = join(OUT_DIR, spec.file);
    writeFileSync(target, content, 'utf8');
    stats.push({
      name,
      file: target,
      bytes: Buffer.byteLength(content, 'utf8'),
      lines: content.split('\n').length,
    });
  }
  return stats;
}

const invokedDirectly = process.argv[1]
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  for (const stat of writeFixtures()) {
    console.log(`${stat.name}: ${stat.file} (${(stat.bytes / 1024).toFixed(1)} KB, ${stat.lines} 行)`);
  }
}
