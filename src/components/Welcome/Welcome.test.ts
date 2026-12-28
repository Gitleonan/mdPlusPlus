import { describe, expect, it } from 'vitest';
import { formatRecentOpenedAt } from './Welcome';

describe('formatRecentOpenedAt', () => {
  // 组件按运行设备的本地时区显示日期，测试也应以本地日期构造样本。
  const now = new Date(2026, 5, 18, 12, 30).getTime();

  it('shows today for files opened today', () => {
    const timestamp = new Date(2026, 5, 18, 9, 5).getTime();
    expect(formatRecentOpenedAt(timestamp, now)).toContain('今天');
  });

  it('shows yesterday for files opened yesterday', () => {
    const timestamp = new Date(2026, 5, 17, 20, 10).getTime();
    expect(formatRecentOpenedAt(timestamp, now)).toContain('昨天');
  });

  it('omits the year for older files in the current year', () => {
    const timestamp = new Date(2026, 4, 3, 8, 0).getTime();
    expect(formatRecentOpenedAt(timestamp, now)).toMatch(/^5\/3 /);
  });

  it('includes the year for files from another year', () => {
    const timestamp = new Date(2025, 11, 31, 23, 59).getTime();
    expect(formatRecentOpenedAt(timestamp, now)).toMatch(/^2025\/12\/31 /);
  });
});
