import { getAppDataDir, writeFile } from '../../ipc/files';

/**
 * 性能基准埋点：仅 `VITE_BENCH=1` 构建启用。
 *
 * 生产构建里 BENCH 是编译期常量 false，所有埋点函数体被静态剔除，
 * 不引入任何运行时开销。数据通过 `window.__MDPP_BENCH__` 暴露，
 * 并写入 `app_data_dir/bench/*.json` 供 `scripts/bench/run-bench.ps1` 采集。
 */
export const BENCH = import.meta.env.VITE_BENCH === '1';

interface ScrollStats {
  frames: number;
  p50: number;
  p95: number;
  max: number;
}

const marks: Record<string, number> = {};
const scrollFrames: number[] = [];
const typingLatencies: number[] = [];
let longTaskCount = 0;
let maxLongTaskMs = 0;
let lastScrollAt = 0;
let painted = false;
let asyncDumpScheduled = false;

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}

function collect(): Record<string, unknown> {
  const heap = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  const scroll: ScrollStats | null = scrollFrames.length
    ? {
        frames: scrollFrames.length,
        p50: round(percentile(scrollFrames, 0.5)),
        p95: round(percentile(scrollFrames, 0.95)),
        max: round(Math.max(...scrollFrames)),
      }
    : null;
  return {
    marks: { ...marks },
    scroll,
    longTasks: { count: longTaskCount, maxMs: round(maxLongTaskMs) },
    typing: typingLatencies.length
      ? { samples: typingLatencies.length, p95: round(percentile(typingLatencies, 0.95)) }
      : null,
    jsHeapMB: heap ? round(heap.usedJSHeapSize / 1048576) : null,
    timeOrigin: performance.timeOrigin,
    ua: navigator.userAgent,
  };
}

async function dump(name: string): Promise<void> {
  const data = collect();
  (window as unknown as { __MDPP_BENCH__?: unknown }).__MDPP_BENCH__ = data;
  try {
    const dir = await getAppDataDir();
    await writeFile(`${dir}/bench/${name}.json`, JSON.stringify(data, null, 2));
  } catch (err) {
    console.warn('[bench] dump failed', err);
  }
}

/** 记录一个时间点（毫秒，相对页面 navigationStart）。同名只记第一次。 */
export function benchMark(name: string): void {
  if (!BENCH || name in marks) return;
  marks[name] = round(performance.now());
}

/** 首帧可交互：Content 注入完成后的下一帧，或欢迎页兜底。 */
export function benchFirstPaint(): void {
  if (!BENCH || painted) return;
  painted = true;
  benchMark('t_dom_paint');
  void dump('first-paint');
}

/** 首屏异步任务（Shiki/Mermaid/图片）全部结束；最终数据在滚动/打字采样后再落盘。 */
export function benchAsyncDone(): void {
  if (!BENCH) return;
  benchMark('t_async_done');
  if (asyncDumpScheduled) return;
  asyncDumpScheduled = true;
  // 留出时间让 run-bench.ps1 注入滚动与打字操作，最终快照包含全部采样。
  setTimeout(() => {
    void dump('last-run');
  }, 6000);
}

/** 打字延迟计时起点；非基准构建返回 0。 */
export function benchTypingStart(): number {
  return BENCH ? performance.now() : 0;
}

/** 高亮层更新完成的时刻，记一次打字→渲染延迟。 */
export function benchTypingEnd(start: number): void {
  if (!BENCH || !start) return;
  typingLatencies.push(round(performance.now() - start));
}

if (BENCH && typeof window !== 'undefined') {
  benchMark('t_boot');

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.name === 'first-contentful-paint') {
          marks.t_fcp = round(entry.startTime);
        }
      }
    }).observe({ type: 'paint', buffered: true });
  } catch {
    // 旧版 WebView 不支持 paint observer 时忽略
  }

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        longTaskCount += 1;
        maxLongTaskMs = Math.max(maxLongTaskMs, entry.duration);
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    // 旧版 WebView 不支持 longtask observer 时忽略
  }

  // 滚动帧采样：只统计最近 400ms 内有滚动事件的帧，空闲时不累积噪声。
  window.addEventListener(
    'scroll',
    () => {
      lastScrollAt = performance.now();
    },
    { capture: true, passive: true },
  );
  let prevFrameAt = performance.now();
  const tick = () => {
    const now = performance.now();
    if (now - lastScrollAt < 400) scrollFrames.push(now - prevFrameAt);
    prevFrameAt = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  // 欢迎页没有 Content：启动文件要等 IPC 读盘+解析，load 后两帧太早，
  // 会给欢迎页抢跑。延迟 1.2s 再确认仍无正文，才按欢迎页首帧记录。
  window.addEventListener('load', () => {
    setTimeout(() => {
      if (!painted && !document.querySelector('.md-content')) benchFirstPaint();
    }, 1200);
  });
}
