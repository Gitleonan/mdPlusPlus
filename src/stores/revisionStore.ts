import { create } from 'zustand';
import type { Revision, RevisionHunk } from '../types';
import { computeLineDiff, segmentHunks, groupChangeSegments } from '../utils/diff';
import { writeFile } from '../ipc/files';
import { renderMarkdownDocument } from '../features/markdown/render';
import { detectEol, restoreEol } from '../utils/eol';
import { normalizePathKey } from '../utils/path';
import { normalizeQuote } from '../features/annotations/anchor';
import { useTabsStore } from './tabsStore';
import { useEditStore } from './editStore';
import { useAnnotationStore } from './annotationStore';
import { useToastStore } from './toastStore';

export type HunkDecision = 'pending' | 'accepted' | 'rejected';

interface RevisionState {
  // --- State ---
  isRevisionMode: boolean;
  revisions: Revision[];
  currentRevisionId: string | null;
  /** 当前 revision 内的变更点索引（segment 粒度，从 0 开始） */
  currentSegmentIndex: number;
  snapshotSource: string;

  // --- Actions ---
  enableRevisionMode: (source: string) => void;
  disableRevisionMode: () => void;
  addRevision: (oldSource: string, newSource: string, hunks: RevisionHunk[]) => void;
  /** 下一个变更点：当前 revision 内推进，到末尾则跳到下一条 revision 的首块 */
  navigateNext: () => void;
  /** 上一个变更点：当前 revision 内回退，到开头则跳到上一条 revision 的末块 */
  navigatePrev: () => void;
  setCurrentRevision: (id: string) => void;
  /** 逐块决定：key = `${revisionId}:${groupIndex}` */
  hunkDecisions: Record<string, HunkDecision>;
  /** 保留变更块（默认当前导航块；可指定组索引） */
  acceptSegment: (groupIndex?: number) => void;
  /** 撤回变更块：恢复旧内容、写回文件、按新文件重算 diff（默认当前导航块） */
  rejectSegment: (filePath: string, groupIndex?: number) => Promise<void>;
}

let revSeq = 0;
/** 只保留最近的修订，避免长时间监听外部修改导致内存无限增长。 */
export const MAX_REVISIONS = 50;
const MAX_REVISION_BYTES = 24 * 1024 * 1024;

function revisionBytes(revision: Revision): number {
  return revision.oldSource.length
    + revision.newSource.length
    + revision.hunks.reduce((sum, hunk) => sum + hunk.content.length + 16, 0);
}

function trimRevisions(revisions: Revision[]): Revision[] {
  let start = 0;
  let totalBytes = revisions.reduce((sum, r) => sum + revisionBytes(r), 0);
  while (
    revisions.length - start > 1
    && (revisions.length - start > MAX_REVISIONS || totalBytes > MAX_REVISION_BYTES)
  ) {
    totalBytes -= revisionBytes(revisions[start]);
    start += 1;
  }
  return start === 0 ? revisions : revisions.slice(start);
}

/** 统一计算某条 revision 的变更点总数 */
export function countChangeSegments(hunks: RevisionHunk[]): number {
  return groupChangeSegments(segmentHunks(hunks)).length;
}

/**
 * 按变更组决定重建源码：accepted/pending 保留新内容，rejected 恢复旧内容。
 * 组编号与 groupChangeSegments(segmentHunks(hunks)) 一致。
 * computeLineDiff 的 content 不含换行符，重建时用 \n 拼接；
 * trailingNewline 表示原新文本是否以换行结尾（diff 会丢掉这个信息，由调用方补）。
 */
export function applyHunkDecisions(
  hunks: RevisionHunk[],
  decisions: Record<number, HunkDecision>,
  trailingNewline = false,
): string {
  const parts: string[] = [];
  let groupIndex = 0;
  let inGroup = false;

  for (const hunk of hunks) {
    if (hunk.type === 'unchanged') {
      if (inGroup) {
        inGroup = false;
        groupIndex += 1;
      }
      parts.push(hunk.content);
      continue;
    }
    inGroup = true;
    const decision = decisions[groupIndex] ?? 'accepted';
    if (decision === 'rejected') {
      // 撤回：保留被删除的旧行，丢弃新增行
      if (hunk.type === 'removed') parts.push(hunk.content);
    } else if (hunk.type === 'added') {
      parts.push(hunk.content);
    }
  }
  if (parts.length === 0) return '';
  return parts.join('\n') + (trailingNewline ? '\n' : '');
}

export const useRevisionStore = create<RevisionState>((set, get) => ({
  isRevisionMode: false,
  revisions: [],
  currentRevisionId: null,
  currentSegmentIndex: 0,
  snapshotSource: '',
  hunkDecisions: {},

  enableRevisionMode: (source) => set({
    isRevisionMode: true,
    snapshotSource: source,
    revisions: [],
    currentRevisionId: null,
    currentSegmentIndex: 0,
    hunkDecisions: {},
  }),

  disableRevisionMode: () => set({
    isRevisionMode: false,
    revisions: [],
    currentRevisionId: null,
    currentSegmentIndex: 0,
    snapshotSource: '',
    hunkDecisions: {},
  }),

  addRevision: (oldSource, newSource, hunks) => {
    const id = `rev-${++revSeq}`;
    const revision: Revision = {
      id,
      timestamp: Date.now(),
      oldSource,
      newSource,
      hunks,
    };
    set(state => {
      const revisions = trimRevisions([...state.revisions, revision]);
      return { revisions, currentRevisionId: id, currentSegmentIndex: 0 };
    });
  },

  navigateNext: () => {
    const { currentRevisionId, revisions, currentSegmentIndex } = get();
    const idx = revisions.findIndex(r => r.id === currentRevisionId);
    if (idx < 0) return;
    const cur = revisions[idx];
    const segCount = countChangeSegments(cur.hunks);
    if (currentSegmentIndex < segCount - 1) {
      set({ currentSegmentIndex: currentSegmentIndex + 1 });
    } else if (idx < revisions.length - 1) {
      // 跳到下一条 revision 的第一个变更点
      set({ currentRevisionId: revisions[idx + 1].id, currentSegmentIndex: 0 });
    }
  },

  navigatePrev: () => {
    const { currentRevisionId, revisions, currentSegmentIndex } = get();
    const idx = revisions.findIndex(r => r.id === currentRevisionId);
    if (idx < 0) return;
    if (currentSegmentIndex > 0) {
      set({ currentSegmentIndex: currentSegmentIndex - 1 });
    } else if (idx > 0) {
      // 跳到上一条 revision 的最后一个变更点
      const prev = revisions[idx - 1];
      set({ currentRevisionId: prev.id, currentSegmentIndex: countChangeSegments(prev.hunks) - 1 });
    }
  },

  setCurrentRevision: (id) => set({ currentRevisionId: id, currentSegmentIndex: 0 }),

  acceptSegment: (groupIndex) => {
    const { currentRevisionId, currentSegmentIndex } = get();
    if (!currentRevisionId) return;
    const group = groupIndex ?? currentSegmentIndex;
    set((state) => ({
      hunkDecisions: {
        ...state.hunkDecisions,
        [`${currentRevisionId}:${group}`]: 'accepted',
      },
    }));
  },

  rejectSegment: async (filePath, groupIndex) => {
    const { currentRevisionId, revisions, currentSegmentIndex, hunkDecisions } = get();
    const targetGroup = groupIndex ?? currentSegmentIndex;
    const index = revisions.findIndex((r) => r.id === currentRevisionId);
    if (index < 0) return;
    const revision = revisions[index];
    if (countChangeSegments(revision.hunks) === 0) return;

    // 应用当前决定：当前组撤回，其余组保持原决定（默认保留）
    const decisions: Record<number, HunkDecision> = {};
    for (let group = 0; group < countChangeSegments(revision.hunks); group++) {
      const key = `${revision.id}:${group}`;
      const recorded = hunkDecisions[key];
      if (recorded === 'rejected') decisions[group] = 'rejected';
    }
    decisions[targetGroup] = 'rejected';

    const revertedSource = applyHunkDecisions(
      revision.hunks,
      decisions,
      revision.newSource.endsWith('\n'),
    );
    const nextHunks = computeLineDiff(revision.oldSource, revertedSource);
    const nextRevisions = revisions.map((item, i) =>
      i === index ? { ...item, newSource: revertedSource, hunks: nextHunks } : item,
    );
    const remaining = countChangeSegments(nextHunks);

    set((state) => ({
      revisions: nextRevisions,
      currentSegmentIndex: Math.max(0, Math.min(currentSegmentIndex, remaining - 1)),
      // 组编号随重算变化，旧决定全部作废
      hunkDecisions: Object.fromEntries(
        Object.entries(state.hunkDecisions).filter(([key]) => !key.startsWith(`${revision.id}:`)),
      ),
    }));

    try {
      const eolSource = restoreEol(normalizeQuote(revertedSource), detectEol(revision.oldSource));
      useEditStore.getState().markSaved();
      await writeFile(filePath, eolSource);
      const tab = useTabsStore.getState().tabs.find(
        (item) => normalizePathKey(item.filePath) === normalizePathKey(filePath),
      );
      if (tab) {
        const rendered = renderMarkdownDocument(eolSource);
        useTabsStore.getState().updateSource(tab.id, eolSource, rendered);
      }
      useAnnotationStore.getState().reanchor(filePath, normalizeQuote(revertedSource), nextHunks);
    } catch (err) {
      console.error('reject segment failed', err);
      useToastStore.getState().push('撤回变更失败：无法写回文件', 'error');
    }
  },
}));
