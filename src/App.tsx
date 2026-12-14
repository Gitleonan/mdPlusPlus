import { useRef, useEffect, useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { listen } from '@tauri-apps/api/event';
import { TitleBar } from './components/TitleBar/TitleBar';
import { Sidebar } from './components/Sidebar/Sidebar';
import { AnnotationPanel } from './components/Annotations/AnnotationPanel';
import { Content } from './components/Content/Content';
import { Editor } from './components/Editor/Editor';
import { Welcome } from './components/Welcome/Welcome';
import { SearchBar } from './components/SearchBar/SearchBar';
import { Lightbox } from './components/Lightbox/Lightbox';
import { ExportPdfModal } from './components/ExportPdfModal/ExportPdfModal';
import { AboutModal } from './components/AboutModal/AboutModal';
import { UpdateDialog } from './components/UpdateDialog/UpdateDialog';
import { ThemeManager } from './components/ThemeManager/ThemeManager';
import { TabAutoCloseModal } from './components/TabAutoCloseModal/TabAutoCloseModal';
import { useTabsStore } from './stores/tabsStore';
import { useEditStore } from './stores/editStore';
import { useZenStore } from './stores/zenStore';
import { useCustomThemeStore } from './stores/customThemeStore';
import { useOpenFile } from './hooks/useOpenFile';
import { useThemeInit } from './features/theme/useThemeInit';
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts';
import { useRevisionShortcuts } from './hooks/useRevisionShortcuts';
import { useUpdater } from './hooks/useUpdater';
import { useUnsavedCloseGuard } from './hooks/useUnsavedCloseGuard';
import { useTabAutoClose } from './hooks/useTabAutoClose';
import { useRevisionStore } from './stores/revisionStore';
import { useAnnotationStore } from './stores/annotationStore';
import { normalizeQuote } from './features/annotations/anchor';
import { useFileWatcher } from './features/fileWatch/useFileWatcher';
import { getStartupFiles } from './ipc/files';
import { useRecentStore } from './stores/recentStore';
import { useThemeStore } from './stores/themeStore';
import { useEphemeralStore } from './stores/ephemeralStore';
import { useToastStore } from './stores/toastStore';
import { ToastHost } from './components/Toast/Toast';
import { DiscardConfirmDialog } from './components/ui/DiscardConfirmDialog';
import { exportDocument, type ExportFormat } from './features/export/export';

export default function App() {
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [themeManagerOpen, setThemeManagerOpen] = useState(false);
  const [tabAutoCloseOpen, setTabAutoCloseOpen] = useState(false);

  useOpenFile();
  useThemeInit();
  useFileWatcher();
  useRevisionShortcuts();
  useUpdater();
  useUnsavedCloseGuard();
  useTabAutoClose();

  const contentRef = useRef<HTMLDivElement>(null);
  const hasTabs = useTabsStore((s) => s.tabs.length > 0);
  const activeTab = useTabsStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const isEditing = useEditStore((s) => s.isEditing);
  const isZen = useZenStore((s) => s.isZen);
  const disableZen = useZenStore((s) => s.disable);
  const record = useRecentStore((s) => s.record);
  const resolvedTheme = useThemeStore((s) => s.resolved);

  const loadRecent = useRecentStore((s) => s.load);
  const restoreSession = useTabsStore((s) => s.restoreSession);
  const loadThemes = useCustomThemeStore((s) => s.loadThemes);

  const requestExport = useCallback(() => {
    if (!contentRef.current) {
      // 编辑模式下 contentRef 未挂载:给出反馈而不是静默无响应
      useToastStore.getState().push('导出需在预览模式下使用,请先退出编辑 (Ctrl+E)', 'info');
      return;
    }
    setExportModalOpen(true);
  }, []);

  const performExport = useCallback(async (format: ExportFormat) => {
    if (!contentRef.current || !activeTab) return;
    await exportDocument({
      element: contentRef.current,
      source: activeTab.source,
      filePath: activeTab.filePath,
      fileName: activeTab.fileName,
      theme: resolvedTheme,
      format,
    });
  }, [activeTab, resolvedTheme]);

  useGlobalShortcuts({ onExportPdf: requestExport });

  // 恢复刷新前打开的标签 + 自定义主题
  useEffect(() => {
    loadRecent();
    restoreSession();
    loadThemes();
  }, [loadRecent, restoreSession, loadThemes]);

  // 命令行参数打开文件
  useEffect(() => {
    const unlisten = listen<string[]>('open-on-startup', async (e) => {
      for (const p of e.payload) await useTabsStore.getState().openTab(p);
    });
    return () => { unlisten.then((u) => u()); };
  }, []);

  // 前端挂载后主动拉取首次启动传入的文件（替代定时 emit，消除事件早于监听注册的竞态）
  useEffect(() => {
    getStartupFiles()
      .then((paths) => {
        for (const p of paths) useTabsStore.getState().openTab(p);
      })
      .catch((err) => console.error('[startup files] fetch failed', err));
  }, []);

  // 记录最近文件（无痕会话下跳过，保持"不留痕迹"语义一致）
  useEffect(() => {
    if (activeTab && !useEphemeralStore.getState().enabled) {
      record(activeTab.filePath, activeTab.fileName);
    }
  }, [activeTab?.id, record]);

  // 切换 tab 时退出编辑模式和修订模式。
  // setActive 已在切换前确认脏内容；这里 reset(true) 只做状态收尾。
  useEffect(() => {
    void useEditStore.getState().reset(true);
    useRevisionStore.getState().disableRevisionMode();
  }, [activeTab?.id]);

  // 当前标签变化（含懒加载补全源码）时载入批注并重定位；源码未变则跳过
  useEffect(() => {
    if (!activeTab) return;
    void useAnnotationStore.getState().load(activeTab.filePath, normalizeQuote(activeTab.source));
  }, [activeTab?.id, activeTab?.filePath, activeTab?.source]);

  // Zen 模式下 ESC 退出
  useEffect(() => {
    if (!isZen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') disableZen();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isZen, disableZen]);

  return (
    <div className={`app ${isZen ? 'app-zen' : ''}`}>
      {!isZen && <TitleBar
        onExport={requestExport}
        onAbout={() => setAboutOpen(true)}
        onThemeManager={() => setThemeManagerOpen(true)}
        onTabAutoClose={() => setTabAutoCloseOpen(true)}
      />}
      {hasTabs && activeTab && !isEditing && !isZen && <SearchBar contentRef={contentRef} />}
      <div className="app-body">
        {hasTabs && activeTab && !isZen && (
          <Sidebar
            toc={activeTab.toc}
            activeId={activeHeadingId}
            onSelectHeading={setActiveHeadingId}
          />
        )}
        <AnimatePresence mode="wait">
          {hasTabs ? (
            isEditing ? (
              <motion.div
                key="editor"
                style={{ flex: 1, display: 'flex', minWidth: 0 }}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
              >
                <Editor />
              </motion.div>
            ) : (
              <motion.div
                key="preview"
                style={{ flex: 1, display: 'flex', minWidth: 0 }}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
              >
                <Content contentRef={contentRef} onActiveHeadingChange={setActiveHeadingId} />
              </motion.div>
            )
          ) : (
            <Welcome />
          )}
        </AnimatePresence>
        <AnnotationPanel />
      </div>
      <Lightbox />
      <ToastHost />
      <DiscardConfirmDialog />
      <ExportPdfModal
        open={exportModalOpen}
        fileName={activeTab?.fileName ?? null}
        onConfirm={performExport}
        onClose={() => setExportModalOpen(false)}
      />
      <AboutModal
        open={aboutOpen}
        onClose={() => setAboutOpen(false)}
      />
      <ThemeManager
        open={themeManagerOpen}
        onClose={() => setThemeManagerOpen(false)}
      />
      <TabAutoCloseModal
        open={tabAutoCloseOpen}
        onClose={() => setTabAutoCloseOpen(false)}
      />
      <UpdateDialog />
    </div>
  );
}
