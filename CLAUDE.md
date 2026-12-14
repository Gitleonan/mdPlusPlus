# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

md++ (package name: `mdplusplus`) is a lightweight Markdown viewer and editor for Windows and macOS, built with Tauri v2 (Rust backend + React/TypeScript frontend). Licensed MIT, version 0.5.1.

## Commands

```bash
pnpm install              # Install dependencies
pnpm tauri dev            # Start dev server (Vite on port 14300 + Tauri backend)
pnpm dev                  # Frontend-only dev server
pnpm build                # Frontend build (tsc + vite)
pnpm test                 # Run frontend tests (vitest run)
pnpm test:watch           # Frontend tests in watch mode
pnpm test -- src/stores/tabsStore.test.ts  # Run single test file
cd src-tauri && cargo test  # Run Rust backend tests
pnpm tauri build          # Production build (NSIS installer on Windows, DMG on macOS)
```

First `pnpm tauri dev` compiles Rust dependencies (~5-10 min); subsequent starts are fast.

## CI/CD

- **CI** (`.github/workflows/ci.yml`) — push 到 `dev` 以及指向 `main`/`dev` 的 PR 触发，跑类型检查、前端测试、构建检查与 `cargo test --manifest-path src-tauri/Cargo.toml`
- **Release** (`.github/workflows/release.yml`) — push `v*` tag 触发：`build-windows` 与 `build-macos` **并行**构建，再由 `publish` job 创建 **Draft Release** 并上传全部产物（含 `latest.json`）
- Release 发布流程：改版本号 → `node scripts/sync-version.mjs` → `git tag v0.x.x` → `git push origin v0.x.x` → GitHub Actions 自动构建 → 手动 Publish
- macOS CI 目标为 Apple Silicon `darwin-aarch64`（`macos-latest` 原生构建，不强制 Universal）
- **自动更新**：完全托管在 GitHub Releases，详见 `AUTO_UPDATE.md`。要点：
  - 两个平台先产出 artifact，`publish` 统一写 `latest.json`，避免并发互相覆盖
  - 需要仓库 Secrets：`TAURI_SIGNING_PRIVATE_KEY`（必填）/ `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（可为空）
  - `plugins.updater.pubkey` 为空时，本地构建和运行时更新检查都会失败
  - Draft Release 不对外可见，用户只有在 Publish 后才会收到更新

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Ctrl+O` | Open file |
| `Ctrl+W` | Close current tab |
| `Ctrl+F` | Full-text search |
| `Ctrl+Shift+T` | Toggle light/dark theme |
| `Ctrl+Shift+Z` | Toggle zen (distraction-free) mode |
| `Ctrl+P` | Print / export PDF |
| `Ctrl+Shift+C` | Copy rendered content |
| `Ctrl+Shift+R` | Toggle revision mode (track changes) |
| `Ctrl+E` | Toggle edit mode |
| `Ctrl+S` | Save current file (edit mode) |

macOS will use `⌘` instead of `Ctrl`.

## Architecture

**Tauri v2 separation:** Rust backend handles only file I/O, file watching, and system integration. All rendering, UI, and business logic lives in the React frontend. Platform differences are isolated behind Rust `#[cfg(...)]` — the frontend has zero platform coupling.

### Backend (src-tauri/src/)

- `lib.rs` — Tauri Builder setup, plugin registration, CLI arg parsing, emits `open-on-startup` event
- `commands/files.rs` — `read_text_file` / `write_text_file`（`atomic_write` 同目录临时文件 + `sync_all` + rename）、自定义主题读写（始终落在 `app_data_dir()/themes`，含一次性 `.migrated-v1` 迁移）
- `local_images.rs` — `mdpp-img` 自定义协议；`sync_image_scope` 按当前打开文档同步允许的图片根目录
- `commands/recent.rs` — `list_recent`/`add_recent` persisted to `recent.json` via `atomic_write`
- `commands/opener.rs` — `open_containing_folder`、`open_local_file`（经 canonicalize + 危险扩展名二次校验后打开）；Windows `ShellExecuteW`（带 STA COM 初始化）；macOS 直接 FFI CoreServices/CoreFoundation 做文件关联（无 `swift` CLI）
- `watcher.rs` — 监视**父目录**（`NonRecursive`）+ 300ms debounce，只把已登记文件的 `file-changed` 发给前端

### Frontend (src/)

- `App.tsx` — Root layout orchestrator, wires hooks: `useOpenFile`, `useThemeInit`, `useGlobalShortcuts`, `useFileWatcher`, `useRevisionShortcuts`
- `stores/tabsStore.ts` — Core state: tab CRUD, active tab, scroll memory, lazy session restore, file reading + rendering pipeline
- `stores/revisionStore.ts` — Revision mode state: track changes, navigate between diffs
- `features/markdown/render.ts` — Safe HTML + TOC in one parse; Shiki/Mermaid/image resolution happen later in `Content`
- `features/export/export.ts` — Document export: PDF (via system print), HTML, Markdown
- `utils/diff.ts` — Line-level diff computation using `diff` package
- `ipc/` — Tauri command wrappers (`invoke` calls)

### Markdown Rendering Pipeline

```
Source → markdown-it (katex, task-lists, footnote, mark, linkify, emoji, containers, tabs; raw HTML disabled)
      → first paint with safe, unhighlighted code blocks
      → background shiki highlighting (dynamic import, chunked per code block)
      → mermaid async rendering
      → image resolution (local paths → `mdpp-img://` protocol via one batched IPC)
      → DOM injection + post-processing (anchors, copy buttons, lightbox)
```

### Revision Mode

Revision mode allows users to track and navigate changes in markdown files:

- **Activation**: `Ctrl+Shift+R` or click the revision icon in TitleBar
- **State**: `revisionStore` manages revision history, current revision, and segment navigation
- **Diff computation**: `utils/diff.ts` uses the `diff` package for line-level diffing
- **Rendering**: revision preview uses full-document AST alignment (`features/markdown/revision-render.ts::buildRevisionPreview`); navigation only scrolls, never rebuilds the preview
- **Types**: `RevisionHunk`, `Revision` in `types/index.ts`
- **Navigation**: Navigate between change segments within and across revisions

### State Management (Zustand)

- `tabsStore` — Tab lifecycle, scroll memory, rendering, watcher sync
- `themeStore` — Light/dark/system theme, CSS variables via `data-theme` attribute
- `searchStore` — Full-text search keyword, visibility, match navigation
- `recentStore` — Recent files synced with Rust backend
- `revisionStore` — Revision mode: track changes, navigate between diffs
- `editStore` — Edit mode state management
- `zenStore` — Zen (distraction-free) mode state
- `customThemeStore` — Custom theme management

### Styling

- CSS variables for theming in `themes.css` (applied via `data-theme` on `<html>`)
- TailwindCSS for utilities (custom color tokens map to CSS vars)
- `prose.css` for GitHub-like markdown typography
- Responsive breakpoints at 768px and 600px

## Key Conventions

- **Package manager:** pnpm 11.8.0 with Node 22.13+, not npm/yarn
- **Dev server port:** 14300 (avoids Windows reserved ports 1394-1493 for Hyper-V/WSL)
- **TypeScript types:** Shared types in `src/types/index.ts` (Tab, TocItem, RecentFile, ThemeMode, Revision, RevisionHunk)
- **IPC pattern:** All Tauri commands wrapped in `src/ipc/` files, never called raw from components
- **Test framework:** Vitest with jsdom; setup in `src/test/setup.ts`
- **Test location:** Co-located with source (`*.test.ts` next to implementation)
- **Git 提交注释：** 使用中文撰写 commit message（如 `feat: 添加文件拖拽支持`、`fix: 修复主题切换闪屏`）
- **作者：** leonan
- **仓库：** https://github.com/Gitleonan/mdPlusPlus

## Features

- **Multi-tab interface** — Open multiple markdown files in tabs
- **Edit mode** — Toggle with `Ctrl+E` to edit markdown source
- **Zen mode** — Distraction-free reading mode
- **Revision mode** — Track and navigate changes in documents
- **File association** — Register as default app for `.md`/`.markdown` files
- **Export** — PDF (via system print), HTML, and Markdown formats
- **Custom themes** — Create and manage custom color themes
- **Search** — Full-text search with match navigation
- **Table of Contents** — Sidebar TOC with active heading tracking
- **Lightbox** — Image preview with zoom
- **Syntax highlighting** — Shiki-based, lazily loaded highlighting for the bundled common languages
- **Mermaid diagrams** — Render Mermaid flowcharts, sequence diagrams, etc.
- **KaTeX math** — LaTeX math expressions rendering
- **GitHub Alerts** — Support for `> [!NOTE]`, `> [!TIP]`, etc.
- **Task lists** — GitHub-style checkboxes
- **Footnotes** — Markdown footnote syntax
- **Emoji** — Shortcode emoji support (`:smile:` → 😄)

## Agent skills

### Issue tracker

Local markdown — issues live as files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical roles: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context — `CONTEXT.md` + `docs/adr/` at repo root. See `docs/agents/domain.md`.
