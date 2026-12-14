import { Modal } from '../ui/Modal';
import { useTabAutoCloseStore } from '../../stores/tabAutoCloseStore';

interface TabAutoCloseModalProps {
  open: boolean;
  onClose: () => void;
}

/** 标签页自动回收设置：开关 + 闲置分钟数，改动即时生效并落盘 */
export function TabAutoCloseModal({ open, onClose }: TabAutoCloseModalProps) {
  const enabled = useTabAutoCloseStore((s) => s.enabled);
  const timeoutMinutes = useTabAutoCloseStore((s) => s.timeoutMinutes);
  const setEnabled = useTabAutoCloseStore((s) => s.setEnabled);
  const setTimeoutMinutes = useTabAutoCloseStore((s) => s.setTimeoutMinutes);

  return (
    <Modal open={open} onClose={onClose} labelledBy="tab-auto-close-title" cardClassName="theme-modal">
      <div className="theme-modal-inner">
        <h3 className="theme-modal-title" id="tab-auto-close-title">标签页自动回收</h3>
        <label className="tab-auto-close-row">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          <span>自动关闭长时间未查看的标签页</span>
        </label>
        <label className="tab-auto-close-row">
          <span>闲置超过</span>
          <input
            className="tab-auto-close-minutes"
            type="number"
            min={1}
            max={1440}
            defaultValue={timeoutMinutes}
            disabled={!enabled}
            onChange={(e) => {
              const value = Number(e.target.value);
              if (Number.isFinite(value) && value >= 1) setTimeoutMinutes(value);
            }}
          />
          <span>分钟后关闭</span>
        </label>
        <div className="theme-modal-footer">
          <button className="about-close" onClick={onClose}>关闭</button>
        </div>
      </div>
    </Modal>
  );
}
