import { useEffect, useRef, useState } from 'react';
import { useTabsStore } from '../../stores/tabsStore';
import { useAnnotationStore, selectResolved } from '../../stores/annotationStore';
import { paintPreviewAnnotations } from '../../features/annotations/domHighlight';
import { captureSelection } from '../../features/annotations/selection';
import { AnnotationAddButton, AnnotationComposer, annotateButtonPosition } from '../Annotations/AnnotationComposer';
import type { AnnotationAnchor } from '../../types';

/**
 * 预览视图的批注层：选区 → 「+ 批注」→ 写入 store；批注 mark / 页边标号随渲染与数据重绘。
 * 基准判定红灯，编辑视图暂不开放批注入口（见 docs/plans/annotations-v1-and-benchmark.md）。
 */

interface PreviewAnnotationsProps {
  containerRef: React.RefObject<HTMLElement>;
  enabled: boolean;
}

interface ComposeState {
  anchor: AnnotationAnchor;
  position: { top: number; left: number };
}

const EMPTY_POSITION = { top: 0, left: 0 };

export function PreviewAnnotations({ containerRef, enabled }: PreviewAnnotationsProps) {
  const tabId = useTabsStore((s) => s.activeTabId);
  const tabHtml = useTabsStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.html);
  const tabFilePath = useTabsStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.filePath ?? '');
  const tabSource = useTabsStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.source ?? '');
  const resolved = useAnnotationStore(selectResolved(tabFilePath || null));
  const selectedId = useAnnotationStore((s) => s.selectedId);
  const composeRequest = useAnnotationStore((s) => s.composeRequest);

  const [addPosition, setAddPosition] = useState<{ top: number; left: number } | null>(null);
  const [composer, setComposer] = useState<ComposeState | null>(null);
  const sourceRef = useRef({ filePath: tabFilePath, source: tabSource });
  sourceRef.current = { filePath: tabFilePath, source: tabSource };
  const resolvedRef = useRef(resolved);
  resolvedRef.current = resolved;

  // 重绘 mark 与页边标号。子组件 effect 先于父组件（Content 注入 innerHTML）执行，
  // 因此延后一帧再画，确保块级行号已在 DOM 中。
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !enabled || !tabId) return;
    const frame = requestAnimationFrame(() => {
      paintPreviewAnnotations(el, resolved);
    });
    return () => cancelAnimationFrame(frame);
  }, [containerRef, enabled, tabId, tabHtml, resolved]);

  // 选中态同步到 DOM
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.querySelectorAll('.ann-mark-selected').forEach((m) => m.classList.remove('ann-mark-selected'));
    if (selectedId) {
      el.querySelectorAll(`.ann-mark[data-ann-id="${selectedId}"]`).forEach((m) => {
        m.classList.add('ann-mark-selected');
      });
    }
  }, [containerRef, selectedId, resolved, tabHtml]);

  // 选区变化 → 浮动按钮
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !enabled) return;
    const onSelection = () => {
      const cap = captureSelection(el, sourceRef.current.source, 'preview');
      if (cap && !composer) {
        setAddPosition(annotateButtonPosition(cap.rect));
      } else if (!cap) {
        setAddPosition(null);
      }
    };
    el.addEventListener('mouseup', onSelection);
    el.addEventListener('keyup', onSelection);
    document.addEventListener('selectionchange', onSelection);
    return () => {
      el.removeEventListener('mouseup', onSelection);
      el.removeEventListener('keyup', onSelection);
      document.removeEventListener('selectionchange', onSelection);
    };
  }, [containerRef, enabled, composer, tabId]);

  // 批注 click → 打开面板并定位到对应条目
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      const hit = target?.closest?.('.ann-mark, .ann-badge');
      const id = hit?.getAttribute('data-ann-id');
      if (!id) return;
      const store = useAnnotationStore.getState();
      const item = resolvedRef.current.find((r) => r.annotation.id === id);
      // 已解决的批注在「待处理」筛选下不可见，点开时切到「全部」
      if (item?.annotation.status === 'resolved') store.setFilter('all');
      store.setPanelOpen(true);
      store.select(id);
    };
    const onLocate = (event: Event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id;
      if (!id) return;
      const mark = el.querySelector<HTMLElement>(`.ann-mark[data-ann-id="${id}"]`);
      mark?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    };
    el.addEventListener('click', onClick);
    window.addEventListener('ann-locate', onLocate);
    return () => {
      el.removeEventListener('click', onClick);
      window.removeEventListener('ann-locate', onLocate);
    };
  }, [containerRef, tabId, enabled]);

  // Ctrl+Shift+M：读取当前选区并直接打开批注框
  useEffect(() => {
    if (!enabled || composeRequest === 0) return;
    const el = containerRef.current;
    if (!el) return;
    const cap = captureSelection(el, sourceRef.current.source, 'preview');
    if (cap) {
      setComposer({ anchor: cap.anchor, position: annotateButtonPosition(cap.rect) });
      setAddPosition(null);
    }
  }, [composeRequest, enabled, containerRef]);

  if (!enabled || !tabId) return null;

  const openComposer = () => {
    const el = containerRef.current;
    if (!el) return;
    const cap = captureSelection(el, sourceRef.current.source, 'preview');
    if (!cap) {
      setAddPosition(null);
      return;
    }
    setComposer({ anchor: cap.anchor, position: annotateButtonPosition(cap.rect) });
    setAddPosition(null);
  };

  const submit = async (comment: string) => {
    if (!composer) return;
    const { filePath, source } = sourceRef.current;
    const created = await useAnnotationStore
      .getState()
      .create(filePath, source, composer.anchor, comment);
    window.getSelection()?.removeAllRanges();
    setComposer(null);
    if (created) useAnnotationStore.getState().select(created.id);
  };

  return (
    <>
      {addPosition && !composer && (
        <AnnotationAddButton position={addPosition} onClick={openComposer} />
      )}
      <AnnotationComposer
        open={composer != null}
        anchor={composer?.anchor ?? null}
        position={composer?.position ?? EMPTY_POSITION}
        onSubmit={submit}
        onCancel={() => {
          setComposer(null);
          window.getSelection()?.removeAllRanges();
        }}
      />
    </>
  );
}
