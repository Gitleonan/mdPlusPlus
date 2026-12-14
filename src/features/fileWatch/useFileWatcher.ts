import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useTabsStore } from '../../stores/tabsStore';
import { normalizePathKey } from '../../utils/path';
import { useEditStore } from '../../stores/editStore';
import { useRevisionStore } from '../../stores/revisionStore';
import { readFile } from '../../ipc/files';
import { renderMarkdownDocument } from '../markdown/render';
import { computeLineDiff } from '../../utils/diff';
import { useToastStore } from '../../stores/toastStore';
import { useAnnotationStore } from '../../stores/annotationStore';
import { normalizeQuote } from '../annotations/anchor';

function toastDirtyDraft(fileName: string) {
  useToastStore.getState().push(
    `「${fileName}」在磁盘上已变更；当前未保存草稿已保留`,
    'info',
  );
}

/**
 * 监听 Rust 端 file-changed 事件，自动刷新被外部修改的文件。
 * 同一路径串行处理，跨 await 后重读 Zustand，避免关标签/脏草稿竞态。
 */
export function useFileWatcher() {
  useEffect(() => {
    const queues = new Map<string, Promise<void>>();

    const enqueue = (key: string, task: () => Promise<void>) => {
      const prev = queues.get(key) ?? Promise.resolve();
      const next = prev.then(task, task);
      queues.set(key, next);
      void next.finally(() => {
        if (queues.get(key) === next) queues.delete(key);
      }).catch(() => {});
    };

    const processPath = async (path: string) => {
      const key = normalizePathKey(path);
      const tabsBefore = useTabsStore.getState();
      const tab = tabsBefore.tabs.find((t) => normalizePathKey(t.filePath) === key);
      if (!tab || tab.isLazy) return;

      try {
        const newSource = await readFile(tab.filePath);

        const tabsAfter = useTabsStore.getState();
        const freshTab = tabsAfter.tabs.find((t) => t.id === tab.id);
        if (!freshTab || freshTab.isLazy) return;

        const editAfter = useEditStore.getState();
        // 先判断自身保存回声，避免刚保存完立刻继续输入时误弹“磁盘已变更”提示。
        if (editAfter.isSelfSaveEvent(freshTab.filePath, newSource)) return;
        if (newSource === freshTab.source) return;

        if (editAfter.isEditing && editAfter.isDirty && tabsAfter.activeTabId === freshTab.id) {
          editAfter.setPendingDiskUpdate(freshTab.id, newSource);
          toastDirtyDraft(freshTab.fileName);
          return;
        }

        const rev = useRevisionStore.getState();
        let revisionHunks: ReturnType<typeof computeLineDiff> | null = null;
        if (rev.isRevisionMode && rev.targetTabId === freshTab.id) {
          const lastRev = rev.revisions.length > 0 ? rev.revisions[rev.revisions.length - 1] : null;
          const baseline = lastRev ? lastRev.newSource : rev.snapshotSource;
          if (newSource !== baseline) {
            const hunks = computeLineDiff(baseline, newSource);
            rev.addRevision(baseline, newSource, hunks);
            revisionHunks = hunks;
          }
        }

        // 同步刷新 tab 的源码、HTML 与 TOC：修订预览由 revisionStore 渲染 diff，
        // 但侧边栏目录订阅 tab.toc，必须随最新内容更新；退出修订模式后也能直接显示最新内容
        const rendered = renderMarkdownDocument(newSource);
        tabsAfter.updateSource(freshTab.id, newSource, rendered);
        // 外部改动后重定位批注；修订模式下把批注关联到重叠的变更组
        const quote = normalizeQuote(newSource);
        if (revisionHunks) {
          useAnnotationStore.getState().reanchor(freshTab.filePath, quote, revisionHunks);
        } else {
          useAnnotationStore.getState().reanchor(freshTab.filePath, quote);
        }
      } catch (err) {
        console.error('reload failed', err);
      }
    };

    const unlisten = listen<string[]>('file-changed', async (e) => {
      await Promise.all(
        e.payload.map((changedPath) => {
          const key = normalizePathKey(changedPath);
          enqueue(key, () => processPath(changedPath));
          return queues.get(key) ?? Promise.resolve();
        }),
      );
    });
    return () => { unlisten.then((u) => u()); };
  }, []);
}
