export interface TocItem {
  id: string;
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
}

export interface Tab {
  id: string;
  filePath: string;
  fileName: string;
  source: string;
  html: string;
  /** 后台高亮全部完成后置为 true；false 时仍有代码块使用普通 <pre> */
  highlightComplete: boolean;
  toc: TocItem[];
  isLoading: boolean;
  /** 会话恢复的占位标签：尚未读取文件，首次激活时才构建 */
  isLazy?: boolean;
  /** 读取失败的原因；此时 source 为空，禁止进入编辑以免覆盖磁盘原文件 */
  loadError?: string;
  /** 钉住标记：自动回收跳过该标签 */
  pinned?: boolean;
}

export interface RecentFile {
  path: string;
  name: string;
  lastOpenedAt: number;
}

export type ThemeMode = 'light' | 'dark' | 'system';

/** 行级 diff 单元 */
export interface RevisionHunk {
  type: 'added' | 'removed' | 'unchanged';
  content: string;       // 该行内容
  oldLineNo?: number;    // 旧文件行号（removed / unchanged）
  newLineNo?: number;    // 新文件行号（added / unchanged）
}

/** 单次修订记录 */
export interface Revision {
  id: string;
  timestamp: number;
  oldSource: string;      // 变更前的完整源码
  newSource: string;      // 变更后的完整源码
  hunks: RevisionHunk[];  // 行级 diff 结果
  /** 与 DOM 中 `#rev-seg-N` 数量对齐的变更组数；缺省时由 countRevisionChanges 现算 */
  changeCount?: number;
}

/** 批注锚点：quote + 前后文 + 行号 + 源码偏移，三级降级重定位用 */
export interface AnnotationAnchor {
  quote: string;               // 选中原文（LF 归一化）
  prefix: string;              // 选区前最多 32 字符
  suffix: string;              // 选区后最多 32 字符
  startLine: number;           // 1-based 起始行号
  endLine: number;             // 1-based 结束行号
  sourceStart: number | null;  // LF 源码起偏移（编辑精确；预览反查命中回填）
  sourceEnd: number | null;    // LF 源码止偏移
  originView: 'preview' | 'editor';
}

export type AnnotationStatus = 'open' | 'resolved';
export type AnchorState = 'anchored' | 'fuzzy' | 'orphaned';

export interface Annotation {
  id: string;
  anchor: AnnotationAnchor;
  comment: string;
  status: AnnotationStatus;
  createdAt: number;
  updatedAt: number;
}

export interface ResolvedAnnotation {
  annotation: Annotation;
  index: number;               // 按文档位置排序后的 1-based 展示序号（#1, #2...）
  anchorState: AnchorState;
  sourceStart: number | null;
  sourceEnd: number | null;
  startLine: number;
  endLine: number;
  linkedRevSegment?: number;   // 修订模式下关联的变更组索引
}

export interface AnnotationFile {
  version: 1;
  filePath: string;
  updatedAt: number;
  items: Annotation[];
}
