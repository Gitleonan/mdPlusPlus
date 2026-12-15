import { useCallback, useRef } from 'react';
import { Modal } from '../ui/Modal';
import { useTabsStore } from '../../stores/tabsStore';
import { MAX_MAX_TABS, MIN_MAX_TABS, useTabAutoCloseStore } from '../../stores/tabAutoCloseStore';

interface TabAutoCloseModalProps {
  open: boolean;
  onClose: () => void;
}

/** 标签页自动回收设置：开关 + 标签数上限 */
export function TabAutoCloseModal({ open, onClose }: TabAutoCloseModalProps) {
  const enabled = useTabAutoCloseStore((s) => s.enabled);
  const maxTabs = useTabAutoCloseStore((s) => s.maxTabs);
  const setEnabled = useTabAutoCloseStore((s) => s.setEnabled);
  const setMaxTabs = useTabAutoCloseStore((s) => s.setMaxTabs);
  const tabCount = useTabsStore((s) => s.tabs.length);
  const inputRef = useRef<HTMLInputElement>(null);

  // 上限一生效就会关标签，不能边输入边提交：想输入 15 时，先敲下的 1 会把标签几乎全关掉。
  const commitLimit = useCallback(() => {
    const input = inputRef.current;
    if (!input) return;
    const value = Number(input.value);
    if (value >= MIN_MAX_TABS) setMaxTabs(value);
    // 空值或越界时回显实际生效的上限
    input.value = String(useTabAutoCloseStore.getState().maxTabs);
  }, [setMaxTabs]);

  // 按 Esc 关闭时输入框不一定触发 blur，关闭前补一次提交
  const handleClose = useCallback(() => {
    commitLimit();
    onClose();
  }, [commitLimit, onClose]);

  return (
    <Modal open={open} onClose={handleClose} labelledBy="tab-auto-close-title" cardClassName="theme-modal">
      <div className="theme-modal-inner">
        <h3 className="theme-modal-title" id="tab-auto-close-title">标签页自动回收</h3>
        <label className="tab-auto-close-row">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          <span>标签页过多时，自动关闭最久未查看的</span>
        </label>
        <label className="tab-auto-close-row">
          <span>最多保留</span>
          <input
            ref={inputRef}
            className="tab-auto-close-limit"
            type="number"
            min={MIN_MAX_TABS}
            max={MAX_MAX_TABS}
            defaultValue={maxTabs}
            disabled={!enabled}
            onBlur={commitLimit}
            onKeyDown={(e) => { if (e.key === 'Enter') commitLimit(); }}
          />
          <span>个标签页（当前 {tabCount} 个）</span>
        </label>
        <p className="theme-modal-desc">
          超过上限时，从最久没有切换到的标签页开始关闭。正在查看和正在监听修订的标签页不会被关闭。
        </p>
        <div className="theme-modal-footer">
          <button className="about-close" onClick={handleClose}>关闭</button>
        </div>
      </div>
    </Modal>
  );
}
