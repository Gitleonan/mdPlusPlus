// 纯 JS 微基准：renderMarkdownDocument / computeLineDiff / highlightMarkdownLine。
// 通过 Vite 的 ssrLoadModule 直接加载 TS 源码（与打包配置同一套解析链）。
//
// 用法：node scripts/bench/render-bench.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createServer } from 'vite';
import { SPECS, OUT_DIR, writeFixtures } from './gen-fixtures.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ITERATIONS = 5;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** 运行 fn 若干次（含一次预热），返回中位数毫秒 */
function measure(fn) {
  fn(); // 预热：JIT / 模块内缓存
  const samples = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const start = performance.now();
    fn();
    samples.push(performance.now() - start);
  }
  return median(samples);
}

/** 构造一个"AI 改过"的新版本：删改插混合，模拟真实外部修改的 diff 输入 */
function mutate(source) {
  const lines = source.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (i % 50 === 0) {
      out.push(`修改后的第 ${i + 1} 行：这条内容被 AI 重写过。`);
    } else if (i % 97 === 0) {
      // 删除该行
    } else {
      out.push(lines[i]);
    }
    if (i % 61 === 0) out.push('', `新增的说明段落 ${i}：补充了性能上限与边界情况。`);
  }
  return out.join('\n');
}

if (!existsSync(join(OUT_DIR, 'L.md'))) writeFixtures();

const server = await createServer({
  root: ROOT,
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
});

try {
  const { renderMarkdownDocument } = await server.ssrLoadModule('/src/features/markdown/render.ts');
  const { computeLineDiff } = await server.ssrLoadModule('/src/utils/diff.ts');
  const { highlightMarkdownLine } = await server.ssrLoadModule('/src/components/Editor/highlight.ts');

  const rows = [];
  for (const [name, spec] of Object.entries(SPECS)) {
    const source = readFileSync(join(OUT_DIR, spec.file), 'utf8');
    const changed = mutate(source);
    const lines = source.split('\n');

    const renderMs = measure(() => renderMarkdownDocument(source));
    const diffMs = measure(() => computeLineDiff(source, changed));
    const highlightMs = measure(() => {
      for (const line of lines) highlightMarkdownLine(line);
    });

    rows.push({
      name,
      sizeKB: Math.round((Buffer.byteLength(source, 'utf8') / 1024) * 10) / 10,
      lines: lines.length,
      renderMs: Math.round(renderMs * 10) / 10,
      diffMs: Math.round(diffMs * 10) / 10,
      highlightMs: Math.round(highlightMs * 10) / 10,
    });
  }

  console.log('\n纯 JS 微基准（5 次中位数，单位 ms）');
  console.log('档位  大小     行数    renderMarkdownDocument  computeLineDiff  highlightMarkdownLine');
  for (const r of rows) {
    console.log(
      `${r.name.padEnd(5)} ${String(r.sizeKB + 'KB').padEnd(8)} ${String(r.lines).padEnd(6)} `
      + `${String(r.renderMs).padEnd(23)} ${String(r.diffMs).padEnd(16)} ${r.highlightMs}`,
    );
  }

  const outFile = join(OUT_DIR, 'js-report.json');
  writeFileSync(outFile, JSON.stringify({ iterations: ITERATIONS, rows }, null, 2), 'utf8');
  console.log(`\n结果已写入 ${outFile}`);
} finally {
  await server.close();
}
