import { create } from 'zustand';
import { normalizePathKey } from '../utils/path';
import { resolveAnnotations } from '../features/annotations/anchor';
import { useEphemeralStore } from './ephemeralStore';
import { useToastStore } from './toastStore';
import {
  createMemoryAnnotationRepository,
  tauriAnnotationRepository,
  type AnnotationRepository,
} from '../ipc/annotations';
import type {
  Annotation,
  AnnotationAnchor,
  AnnotationStatus,
  ResolvedAnnotation,
  RevisionHunk,
} from '../types';

const memoryRepository = createMemoryAnnotationRepository();

function repository(): AnnotationRepository {
  return useEphemeralStore.getState().enabled ? memoryRepository : tauriAnnotationRepository;
}

function fileKey(filePath: string): string {
  return normalizePathKey(filePath);
}

export type AnnotationFilter = 'open' | 'all';

interface AnnotationStoreState {
  /** normalizePathKey(filePath) → 按文档位置升序的解析结果 */
  byFile: Record<string, ResolvedAnnotation[]>;
  /** 最近一次解析批注所依据的源码（完成度判断用） */
  sources: Record<string, string>;
  panelOpen: boolean;
  filter: AnnotationFilter;
  /** 面板/高亮联动：最近选中的批注 id */
  selectedId: string | null;
  /** Ctrl+Shift+M 计数信号：视图监听它来读取当前选区并弹出批注框 */
  composeRequest: number;
  togglePanel: () => void;
  setPanelOpen: (open: boolean) => void;
  setFilter: (filter: AnnotationFilter) => void;
  select: (id: string | null) => void;
  requestCompose: () => void;
  load: (filePath: string, source: string, force?: boolean) => Promise<void>;
  create: (filePath: string, source: string, anchor: AnnotationAnchor, comment: string) => Promise<Annotation | null>;
  updateComment: (filePath: string, id: string, comment: string) => Promise<void>;
  setStatus: (filePath: string, id: string, status: AnnotationStatus) => Promise<void>;
  remove: (filePath: string, id: string) => Promise<void>;
  clearAnnotations: (filePath: string) => Promise<void>;
  reanchor: (filePath: string, source: string, hunks?: RevisionHunk[]) => void;
}

/** 每次 load 自增，异步返回后发现过期就丢弃（快速切标签防竞态） */
const loadVersions = new Map<string, number>();

export const useAnnotationStore = create<AnnotationStoreState>((set, get) => {
  function writeResolved(filePath: string, source: string, items: Annotation[], hunks?: RevisionHunk[]) {
    const key = fileKey(filePath);
    set((state) => ({
      byFile: { ...state.byFile, [key]: resolveAnnotations(items, source, hunks) },
      sources: { ...state.sources, [key]: source },
    }));
  }

  async function persist(filePath: string, source: string, items: Annotation[], hunks?: RevisionHunk[]) {
    writeResolved(filePath, source, items, hunks);
    try {
      await repository().save(filePath, items);
    } catch (err) {
      console.error('[annotations] 保存失败', err);
      useToastStore.getState().push('批注保存失败', 'error');
    }
  }

  function rawItems(filePath: string): Annotation[] {
    return (get().byFile[fileKey(filePath)] ?? []).map((item) => item.annotation);
  }

  return {
    byFile: {},
    sources: {},
    panelOpen: false,
    filter: 'open',
    selectedId: null,
    composeRequest: 0,

    togglePanel: () => set((state) => ({ panelOpen: !state.panelOpen })),
    setPanelOpen: (open) => set({ panelOpen: open }),
    setFilter: (filter) => set({ filter }),
    select: (id) => set({ selectedId: id }),
    requestCompose: () => set((state) => ({ composeRequest: state.composeRequest + 1 })),

    async load(filePath, source, force = false) {
      const key = fileKey(filePath);
      if (!force && get().sources[key] === source && get().byFile[key]) return;
      const version = (loadVersions.get(key) ?? 0) + 1;
      loadVersions.set(key, version);
      try {
        const file = await repository().load(filePath);
        if (loadVersions.get(key) !== version) return;
        writeResolved(filePath, source, file?.items ?? []);
      } catch (err) {
        if (loadVersions.get(key) !== version) return;
        // 读取失败不阻塞阅读：以空列表继续
        console.error('[annotations] 读取失败', err);
        writeResolved(filePath, source, []);
      }
    },

    async create(filePath, source, anchor, comment) {
      const trimmed = comment.trim();
      if (!trimmed) return null;
      const now = Date.now();
      const annotation: Annotation = {
        id: `ann-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        anchor,
        comment: trimmed,
        status: 'open',
        createdAt: now,
        updatedAt: now,
      };
      await persist(filePath, source, [...rawItems(filePath), annotation]);
      return annotation;
    },

    async updateComment(filePath, id, comment) {
      const trimmed = comment.trim();
      if (!trimmed) return;
      const items = rawItems(filePath).map((item) =>
        item.id === id ? { ...item, comment: trimmed, updatedAt: Date.now() } : item,
      );
      await persist(filePath, get().sources[fileKey(filePath)] ?? '', items);
    },

    async setStatus(filePath, id, status) {
      const items = rawItems(filePath).map((item) =>
        item.id === id ? { ...item, status, updatedAt: Date.now() } : item,
      );
      await persist(filePath, get().sources[fileKey(filePath)] ?? '', items);
    },

    async remove(filePath, id) {
      await persist(filePath, get().sources[fileKey(filePath)] ?? '', rawItems(filePath).filter((item) => item.id !== id));
    },

    async clearAnnotations(filePath) {
      const key = fileKey(filePath);
      const items = rawItems(filePath);
      if (items.length === 0) return;
      const removedIds = new Set(items.map((item) => item.id));
      const selectedId = get().selectedId;
      await persist(filePath, get().sources[key] ?? '', []);
      if (selectedId && removedIds.has(selectedId) && get().selectedId === selectedId) {
        set({ selectedId: null });
      }
    },

    reanchor(filePath, source, hunks) {
      const current = get().byFile[fileKey(filePath)];
      if (!current) return;
      writeResolved(filePath, source, current.map((item) => item.annotation), hunks);
    },
  };
});

/** 当前标签的解析结果（含序号/锚点状态），组件选择器用 */
export function selectResolved(filePath: string | null | undefined): (state: AnnotationStoreState) => ResolvedAnnotation[] {
  if (!filePath) return () => EMPTY;
  const key = fileKey(filePath);
  return (state) => state.byFile[key] ?? EMPTY;
}

const EMPTY: ResolvedAnnotation[] = [];
