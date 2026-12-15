import { useEffect, useState } from 'react';
import { X, Copy, Check, Trash2, CornerDownRight, RotateCcw, Pencil } from 'lucide-react';
import { useTabsStore } from '../../stores/tabsStore';
import { useAnnotationStore, selectResolved } from '../../stores/annotationStore';
import { useRevisionStore } from '../../stores/revisionStore';
import { useToastStore } from '../../stores/toastStore';
import { buildAnnotationPrompt } from '../../features/annotations/prompt';
import { segmentHunks, groupChangeSegments } from '../../utils/diff';
import type { ResolvedAnnotation } from '../../types';

/**
 * 右侧批注面板：待处理/全部筛选、定位、编辑意见、解决/重开、删除、复制给 AI。
 * 复制给 AI 时若未开启监听，自动进入修订模式，外部改完回来就能逐块确认。
 */

function stateLabel(item: ResolvedAnnotation): string | null {
  if (item.anchorState === 'orphaned') return '原文已变更';
  if (item.anchorState === 'fuzzy') return '模糊定位';
  return null;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    console.error('[annotations] 复制失败', err);
    useToastStore.getState().push('复制失败，请检查剪贴板权限', 'error');
    return false;
  }
}

/** 复制压缩后的批注提示词；不自动开监听，只提示用户可按需开启 */
async function copyForAi(filePath: string, items: ResolvedAnnotation[]): Promise<void> {
  const text = buildAnnotationPrompt(filePath, items);
  if (!text) {
    useToastStore.getState().push('没有待处理的批注可复制', 'info');
    return;
  }
  if (!(await copyToClipboard(text))) return;
  useToastStore.getState().push('已复制给 AI，开启「监听变更」可追踪它的修改', 'success');
}

function locateInPreview(id: string): boolean {
  const content = document.querySelector('.md-content');
  const mark = content?.querySelector(`[data-ann-id="${id}"]`) as HTMLElement | null;
  if (!mark) return false;
  mark.scrollIntoView({ block: 'center', behavior: 'smooth' });
  return true;
}

function jumpToRevisionGroup(groupIndex: number): boolean {
  const revision = useRevisionStore.getState().revisions.find(
    (r) => r.id === useRevisionStore.getState().currentRevisionId,
  );
  if (!revision) return false;
  const groups = groupChangeSegments(segmentHunks(revision.hunks));
  const firstSegment = groups[groupIndex]?.[0];
  if (firstSegment === undefined) return false;
  document.getElementById(`rev-seg-${firstSegment}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  return true;
}

interface ItemActionsProps {
  item: ResolvedAnnotation;
  filePath: string;
}

function PanelItem({ item, filePath }: ItemActionsProps) {
  const { annotation, index } = item;
  const selectedId = useAnnotationStore((s) => s.selectedId);
  const select = useAnnotationStore((s) => s.select);
  const setStatus = useAnnotationStore((s) => s.setStatus);
  const remove = useAnnotationStore((s) => s.remove);
  const updateComment = useAnnotationStore((s) => s.updateComment);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(annotation.comment);
  const selected = selectedId === annotation.id;
  const chip = stateLabel(item);

  useEffect(() => {
    if (!editing) setDraft(annotation.comment);
  }, [annotation.comment, editing]);

  const saveComment = async () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== annotation.comment) {
      await updateComment(filePath, annotation.id, trimmed);
    }
    setEditing(false);
  };

  return (
    <li
      className={`ann-item${selected ? ' ann-item-selected' : ''}${annotation.status === 'resolved' ? ' ann-item-resolved' : ''}`}
      onClick={() => select(selected ? null : annotation.id)}
    >
      <div className="ann-item-head">
        <span className="ann-item-index">#{index}</span>
        {chip && <span className={`ann-chip${item.anchorState === 'orphaned' ? ' ann-chip-warn' : ''}`}>{chip}</span>}
        {annotation.status === 'resolved' && <span className="ann-chip ann-chip-done">已解决</span>}
        <span className="ann-item-lines">
          {item.startLine === item.endLine ? `第 ${item.startLine} 行` : `第 ${item.startLine}-${item.endLine} 行`}
        </span>
      </div>

      {/* 原文引用：单行省略，便于扫一眼知道批注落在哪 */}
      <p className="ann-item-quote" title={annotation.anchor.quote}>{annotation.anchor.quote}</p>

      {editing ? (
        <div className="ann-item-edit" onClick={(e) => e.stopPropagation()}>
          <textarea
            className="ann-item-edit-input"
            value={draft}
            rows={3}
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(false);
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void saveComment();
            }}
          />
          <div className="ann-item-edit-actions">
            <button type="button" onClick={() => setEditing(false)}>取消</button>
            <button type="button" className="ann-btn-primary" onClick={() => void saveComment()}>保存</button>
          </div>
        </div>
      ) : (
        <p className="ann-item-comment" onDoubleClick={() => setEditing(true)}>{annotation.comment}</p>
      )}

      {item.anchorState === 'orphaned' && item.linkedRevSegment != null && (
        <button
          type="button"
          className="ann-item-link"
          onClick={(e) => {
            e.stopPropagation();
            jumpToRevisionGroup(item.linkedRevSegment as number);
          }}
        >
          <CornerDownRight size={12} strokeWidth={1.6} /> 去核对对应的变更
        </button>
      )}

      <div className="ann-item-actions" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          title="定位"
          onClick={() => {
            select(annotation.id);
            if (!locateInPreview(annotation.id)) {
              window.dispatchEvent(new CustomEvent('ann-locate', { detail: { id: annotation.id } }));
            }
          }}
        >
          <CornerDownRight size={13} strokeWidth={1.6} />
        </button>
        <button type="button" title="编辑意见" onClick={() => setEditing(true)}>
          <Pencil size={13} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          title="复制这条给 AI"
          onClick={() => void copyForAi(filePath, [item])}
        >
          <Copy size={13} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          title={annotation.status === 'resolved' ? '重新打开' : '标记已解决'}
          onClick={() => void setStatus(filePath, annotation.id, annotation.status === 'resolved' ? 'open' : 'resolved')}
        >
          {annotation.status === 'resolved'
            ? <RotateCcw size={13} strokeWidth={1.6} />
            : <Check size={13} strokeWidth={1.6} />}
        </button>
        <button
          type="button"
          className="ann-item-delete"
          title="删除批注"
          onClick={() => void remove(filePath, annotation.id)}
        >
          <Trash2 size={13} strokeWidth={1.6} />
        </button>
      </div>
    </li>
  );
}

export function AnnotationPanel() {
  const activeTab = useTabsStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const filePath = activeTab?.filePath ?? '';
  const resolved = useAnnotationStore(selectResolved(filePath || null));
  const panelOpen = useAnnotationStore((s) => s.panelOpen);
  const filter = useAnnotationStore((s) => s.filter);
  const setFilter = useAnnotationStore((s) => s.setFilter);
  const setPanelOpen = useAnnotationStore((s) => s.setPanelOpen);
  const selectedId = useAnnotationStore((s) => s.selectedId);
  const clearAnnotations = useAnnotationStore((s) => s.clearAnnotations);
  const [confirmingClear, setConfirmingClear] = useState(false);

  useEffect(() => {
    setConfirmingClear(false);
  }, [filePath]);

  useEffect(() => {
    if (!confirmingClear) return;
    const timer = window.setTimeout(() => setConfirmingClear(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmingClear]);

  const items = filter === 'open'
    ? resolved.filter((item) => item.annotation.status === 'open')
    : resolved;

  // 面板里的选中项滚动到视野内（从正文点开面板时也要生效）
  useEffect(() => {
    if (!selectedId || !panelOpen) return;
    document
      .querySelector(`.ann-item.ann-item-selected`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [selectedId, panelOpen]);

  if (!panelOpen || !activeTab) return null;

  const openCount = resolved.filter((item) => item.annotation.status === 'open').length;

  const handleClear = () => {
    if (!confirmingClear) {
      setConfirmingClear(true);
      return;
    }
    setConfirmingClear(false);
    void clearAnnotations(filePath);
  };

  return (
    <aside className="ann-panel" aria-label="批注面板">
      <header className="ann-panel-head">
        <span className="ann-panel-title">批注</span>
        <span className="ann-panel-count">{openCount}</span>
        <div className="ann-panel-filters">
          <button
            type="button"
            className={filter === 'open' ? 'active' : ''}
            onClick={() => setFilter('open')}
          >
            待处理
          </button>
          <button
            type="button"
            className={filter === 'all' ? 'active' : ''}
            onClick={() => setFilter('all')}
          >
            全部
          </button>
        </div>
        <button
          type="button"
          className={`ann-panel-clear${confirmingClear ? ' ann-panel-clear-confirming' : ''}`}
          disabled={resolved.length === 0}
          title={confirmingClear ? '再次点击确认清空' : '清空全部批注'}
          onClick={handleClear}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setConfirmingClear(false);
          }}
        >
          {confirmingClear ? '确认清空' : '清空'}
        </button>
        <button
          type="button"
          className="ann-panel-close"
          title="关闭面板"
          onClick={() => setPanelOpen(false)}
        >
          <X size={14} strokeWidth={1.8} />
        </button>
      </header>

      {items.length === 0 ? (
        <div className="ann-panel-empty">
          <p>选中正文，点「+ 批注」记录修改意见。</p>
          {openCount === 0 && resolved.length > 0 && <p>当前没有待处理的批注。</p>}
        </div>
      ) : (
        <ul className="ann-list">
          {items.map((item) => (
            <PanelItem
              key={item.annotation.id}
              item={item}
              filePath={filePath}
            />
          ))}
        </ul>
      )}

      <footer className="ann-panel-foot">
        <button
          type="button"
          className="ann-copy-all"
          disabled={openCount === 0}
          onClick={() => void copyForAi(filePath, resolved)}
        >
          <Copy size={13} strokeWidth={1.8} /> 复制给 AI
        </button>
        <span className="ann-panel-hint">复制给 AI 后，开启「监听变更」可追踪它的修改</span>
      </footer>
    </aside>
  );
}
