import { useEffect, useRef, useState } from 'react';
import type { AnnotationAnchor } from '../../types';

/**
 * 选区 → 「+ 批注」浮动按钮 → 意见输入框。
 * 双视图共用：视图只负责把选区换算成 anchor 和屏幕坐标。
 */

export interface AnnotationRect {
  top: number;
  bottom: number;
  left: number;
  width: number;
}

export function annotateButtonPosition(rect: DOMRect | AnnotationRect): { top: number; left: number } {
  const width = 84;
  const left = Math.min(
    Math.max(8, rect.left + rect.width / 2 - width / 2),
    window.innerWidth - width - 8,
  );
  const top = rect.bottom + 8 + 32 > window.innerHeight - 8 ? rect.top - 36 : rect.bottom + 8;
  return { top, left };
}

interface AddButtonProps {
  position: { top: number; left: number };
  onClick: () => void;
}

export function AnnotationAddButton({ position, onClick }: AddButtonProps) {
  return (
    <button
      className="ann-add-btn"
      type="button"
      style={{ top: position.top, left: position.left }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      + 批注
    </button>
  );
}

interface ComposerProps {
  open: boolean;
  anchor: AnnotationAnchor | null;
  position: { top: number; left: number };
  onSubmit: (comment: string) => Promise<void> | void;
  onCancel: () => void;
}

export function AnnotationComposer({ open, anchor, position, onSubmit, onCancel }: ComposerProps) {
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      setComment('');
      setSaving(false);
      // 等 popover 挂载后再聚焦，避免闪烁
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  }, [open, anchor]);

  if (!open || !anchor) return null;

  const quotePreview = anchor.quote.length > 160 ? `${anchor.quote.slice(0, 160)}…` : anchor.quote;
  const top = Math.min(position.top, Math.max(8, window.innerHeight - 220));
  const left = Math.min(position.left, Math.max(8, window.innerWidth - 320));

  const submit = async () => {
    const trimmed = comment.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    try {
      await onSubmit(trimmed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ann-composer" style={{ top, left }} role="dialog" aria-label="新建批注">
      <div className="ann-composer-quote">{quotePreview}</div>
      <textarea
        ref={textareaRef}
        className="ann-composer-input"
        placeholder="写下你的意见…"
        value={comment}
        rows={3}
        onChange={(e) => setComment(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <div className="ann-composer-actions">
        <button type="button" className="ann-composer-cancel" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="ann-composer-save"
          disabled={!comment.trim() || saving}
          onClick={() => void submit()}
        >
          {saving ? '保存中…' : '保存'}
        </button>
      </div>
    </div>
  );
}
